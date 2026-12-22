import argparse
import re
import subprocess
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F

from model import (
    AlphaHoldemNet,
    DEFAULT_HIDDEN_DIM,
    DEFAULT_NUM_BLOCKS,
    FEATURE_DIM,
    NN_VALUE_SCALE,
    NUM_ACTIONS,
    eval_quantized_bin_numpy,
    export_quantized_bin,
)

ROOT = Path(__file__).resolve().parents[2]
TRAINING_DIR = ROOT / "training"
CPP_SRC = TRAINING_DIR / "cpp" / "holdem_cfr.cpp"
BIN_PATH = TRAINING_DIR / "bin" / "holdem_cfr"
RECORD_FLOATS = FEATURE_DIM + NUM_ACTIONS * 3 + 2  # 224 + 21 + 2 = 247 floats


def ensure_cpp_binary() -> Path:
    BIN_PATH.parent.mkdir(parents=True, exist_ok=True)
    need_build = (
        not BIN_PATH.exists()
        or CPP_SRC.stat().st_mtime > BIN_PATH.stat().st_mtime
        or (TRAINING_DIR / "cpp" / "nn_infer.hpp").stat().st_mtime > BIN_PATH.stat().st_mtime
    )
    if need_build:
        print(f"[build] Compiling C++20 Deep-CFR engine -> {BIN_PATH}")
        cmd = [
            "clang++",
            "-O3",
            "-std=c++20",
            "-pthread",
            "-march=native",
            "-I",
            str(TRAINING_DIR / "cpp"),
            str(CPP_SRC),
            "-o",
            str(BIN_PATH),
        ]
        subprocess.run(cmd, check=True)
    return BIN_PATH


def get_device() -> torch.device:
    if torch.backends.mps.is_available():
        return torch.device("mps")
    if torch.cuda.is_available():
        return torch.device("cuda")
    return torch.device("cpu")


def load_shard(path: Path) -> np.ndarray:
    arr = np.fromfile(path, dtype=np.float32)
    n = arr.size // RECORD_FLOATS
    return arr[: n * RECORD_FLOATS].reshape(n, RECORD_FLOATS)


def run_arena(bin_exe: Path, cand: Path, base: str, depth: int, pairs: int, seed: int) -> tuple[float, float]:
    out = subprocess.check_output(
        [
            str(bin_exe),
            "--arena",
            "--model",
            str(cand),
            "--base",
            base,
            "--depth",
            str(depth),
            "--pairs",
            str(pairs),
            "--seed",
            str(seed),
        ],
        text=True,
    )
    m = re.search(r"mean_mbb=([-\d.]+)\s+se_mbb=([-\d.]+)", out)
    if not m:
        return 0.0, 0.0
    return float(m.group(1)), float(m.group(2))


def train_epoch(
    model: AlphaHoldemNet,
    optimizer: torch.optim.Optimizer,
    data: np.ndarray,
    batch_size: int,
    device: torch.device,
) -> tuple[float, float, float]:
    model.train()
    n = data.shape[0]
    perm = np.random.permutation(n)
    total_pol = 0.0
    total_q = 0.0
    total_v = 0.0
    batches = 0

    for start in range(0, n, batch_size):
        idx = perm[start : start + batch_size]
        batch = torch.from_numpy(data[idx]).to(device, non_blocking=True)

        x = batch[:, :FEATURE_DIM]
        legal = batch[:, FEATURE_DIM : FEATURE_DIM + NUM_ACTIONS]
        target_pi = batch[:, FEATURE_DIM + NUM_ACTIONS : FEATURE_DIM + NUM_ACTIONS * 2]
        target_q = batch[:, FEATURE_DIM + NUM_ACTIONS * 2 : FEATURE_DIM + NUM_ACTIONS * 3] / NN_VALUE_SCALE
        target_v = batch[:, FEATURE_DIM + NUM_ACTIONS * 3] / NN_VALUE_SCALE
        weights = batch[:, FEATURE_DIM + NUM_ACTIONS * 3 + 1]
        weights = weights / (weights.mean() + 1e-6)

        out = model(x)
        logits = out[:, :NUM_ACTIONS]
        pred_q = out[:, NUM_ACTIONS : NUM_ACTIONS * 2]
        pred_v = out[:, NUM_ACTIONS * 2]

        # 1) Unbiased Q-value & State Value regression (MSE/SmoothL1 averages out MC noise!)
        q_err = F.smooth_l1_loss(pred_q, target_q, reduction="none") * legal
        q_loss = ((q_err.sum(dim=-1) / legal.sum(dim=-1).clamp(min=1.0)) * weights).mean()
        v_loss = (F.smooth_l1_loss(pred_v, target_v, reduction="none") * weights).mean()

        # 2) Denoised Deep-CFR Policy Improvement (Regret-Matching / Boltzmann over denoised pred_q!)
        with torch.no_grad():
            q_bb = pred_q.detach() * NN_VALUE_SCALE
            v_bb = (target_pi * q_bb).sum(dim=-1, keepdim=True)
            adv = (q_bb - v_bb).clamp(min=0.0) * legal
            adv_sum = adv.sum(dim=-1, keepdim=True)
            # Smoothly blend denoised CFR regret-matched policy with previous policy (prevents oscillation)
            rm_pi = torch.where(adv_sum > 1e-4, adv / adv_sum.clamp(min=1e-4), target_pi)
            # Also softly anchor with Boltzmann Q distribution for smooth tie-breaking
            q_masked = q_bb.masked_fill(legal < 0.5, -1e9)
            boltz_pi = F.softmax(q_masked / 2.2, dim=-1) * legal
            boltz_pi = boltz_pi / boltz_pi.sum(dim=-1, keepdim=True).clamp(min=1e-6)
            improved_pi = 0.45 * rm_pi + 0.25 * boltz_pi + 0.30 * target_pi
            improved_pi = (improved_pi * legal)
            improved_pi = improved_pi / improved_pi.sum(dim=-1, keepdim=True).clamp(min=1e-6)

        masked_logits = logits.masked_fill(legal < 0.5, -1e9)
        log_probs = F.log_softmax(masked_logits, dim=-1)
        pol_loss_per = -(improved_pi * log_probs.clamp(min=-20.0)).sum(dim=-1)
        pol_loss = (pol_loss_per * weights).mean()

        loss = pol_loss + 2.0 * q_loss + 1.0 * v_loss

        optimizer.zero_grad(set_to_none=True)
        loss.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), 2.0)
        optimizer.step()

        total_pol += float(pol_loss.item())
        total_q += float(q_loss.item())
        total_v += float(v_loss.item())
        batches += 1

    denom = max(1, batches)
    return total_pol / denom, total_q / denom, total_v / denom


def main() -> None:
    parser = argparse.ArgumentParser(description="AlphaHoldem Deep-CFR Trainer (M4 Pro MPS)")
    parser.add_argument("--depth", type=int, choices=[25, 100], default=100)
    parser.add_argument("--iters", type=int, default=6)
    parser.add_argument("--traversals", type=int, default=5000)
    parser.add_argument("--branch", type=int, default=2)
    parser.add_argument("--epochs", type=int, default=3)
    parser.add_argument("--batch-size", type=int, default=512)
    parser.add_argument("--window", type=int, default=6)
    parser.add_argument("--max-samples", type=int, default=220000)
    parser.add_argument("--lr", type=float, default=1.2e-3)
    parser.add_argument("--hidden-dim", type=int, default=DEFAULT_HIDDEN_DIM)
    parser.add_argument("--num-blocks", type=int, default=DEFAULT_NUM_BLOCKS)
    parser.add_argument("--arena-pairs", type=int, default=400)
    parser.add_argument("--resume", action="store_true")
    args = parser.parse_args()

    bin_exe = ensure_cpp_binary()
    device = get_device()
    print(f"[init] Depth={args.depth}bb | Device={device} | Hidden={args.hidden_dim}x{args.num_blocks}")

    tag = f"holdem_{args.depth}bb"
    shards_dir = TRAINING_DIR / "shards" / tag
    ckpt_dir = TRAINING_DIR / "checkpoints" / tag
    shards_dir.mkdir(parents=True, exist_ok=True)
    ckpt_dir.mkdir(parents=True, exist_ok=True)

    public_model_path = ROOT / "public" / "models" / f"{tag}.bin"
    ckpt_path = ckpt_dir / "latest.pt"

    model = AlphaHoldemNet(FEATURE_DIM, args.hidden_dim, args.num_blocks).to(device)
    optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=1e-4)
    start_iter = 1

    if args.resume and ckpt_path.exists():
        ckpt = torch.load(ckpt_path, map_location=device, weights_only=False)
        model.load_state_dict(ckpt["model"])
        optimizer.load_state_dict(ckpt["optimizer"])
        start_iter = int(ckpt["iter"]) + 1
        print(f"[resume] Loaded checkpoint at iter {start_iter - 1}")

    for it in range(start_iter, start_iter + args.iters):
        t_iter = time.time()
        shard_path = shards_dir / f"iter_{it:04d}.bin"
        cur_bin = ckpt_dir / "current.bin"

        # Export current model for C++ self-play if iter > 1 or resumed
        sp_args = [
            str(bin_exe),
            "--depth",
            str(args.depth),
            "--traversals",
            str(args.traversals),
            "--branch",
            str(args.branch),
            "--weight",
            str(float(it)),  # Linear CFR iteration weighting!
            "--eps",
            str(max(0.03, 0.14 - 0.015 * it)),
            "--seed",
            str(10000 * args.depth + it * 97),
            "--out",
            str(shard_path),
        ]
        if it > 1 and cur_bin.exists():
            sp_args += ["--model", str(cur_bin)]
        elif public_model_path.exists() and args.resume:
            sp_args += ["--model", str(public_model_path)]

        sp_out = subprocess.check_output(sp_args, text=True).strip()
        print(f"[iter {it}] {sp_out}")

        # Load sliding reservoir window of recent shards
        all_shards = sorted(shards_dir.glob("iter_*.bin"))[-args.window :]
        chunks = [load_shard(p) for p in all_shards]
        data = np.concatenate(chunks, axis=0)
        if data.shape[0] > args.max_samples:
            keep = np.random.choice(data.shape[0], size=args.max_samples, replace=False)
            data = data[keep]

        pol_l = q_l = v_l = 0.0
        for ep in range(args.epochs):
            pol_l, q_l, v_l = train_epoch(model, optimizer, data, args.batch_size, device)

        # Save checkpoint & quantized candidate binary
        torch.save({"iter": it, "model": model.state_dict(), "optimizer": optimizer.state_dict()}, ckpt_path)
        export_quantized_bin(model, cur_bin)

        # Quick NumPy parity sanity check
        sample_x = data[0, :FEATURE_DIM]
        with torch.no_grad():
            torch_out = model(torch.from_numpy(sample_x).unsqueeze(0).to(device)).cpu().numpy()[0]
        np_out = eval_quantized_bin_numpy(cur_bin, sample_x)
        max_diff = float(np.max(np.abs(torch_out - np_out)))

        elapsed = time.time() - t_iter
        print(
            f"[iter {it}] samples={data.shape[0]} pol={pol_l:.4f} q={q_l:.4f} v={v_l:.4f} "
            f"quant_max_diff={max_diff:.4f} time={elapsed:.1f}s"
        )

    # Export final model to public/models/ and benchmark vs heuristic baseline in duplicate-deck arena
    export_quantized_bin(model, public_model_path)
    size_kb = public_model_path.stat().st_size / 1024.0
    mbb, se = run_arena(bin_exe, public_model_path, "heuristic", args.depth, args.arena_pairs, 777 + args.depth)
    print(
        f"[done] Exported {public_model_path.relative_to(ROOT)} ({size_kb:.1f} KB) | "
        f"Arena vs Heuristic: {mbb:+.1f} ± {se:.1f} mBB/hand ({args.arena_pairs} duplicate pairs)"
    )


if __name__ == "__main__":
    main()
