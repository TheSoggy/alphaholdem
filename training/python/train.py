import argparse
import math
import re
import shutil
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
RECORD_FLOATS = FEATURE_DIM + NUM_ACTIONS * 3 + 2  # 247 floats


def ensure_cpp_binary() -> Path:
    BIN_PATH.parent.mkdir(parents=True, exist_ok=True)
    need_build = (
        not BIN_PATH.exists()
        or CPP_SRC.stat().st_mtime > BIN_PATH.stat().st_mtime
        or (TRAINING_DIR / "cpp" / "nn_infer.hpp").stat().st_mtime > BIN_PATH.stat().st_mtime
    )
    if need_build:
        print(f"[build] Compiling C++20 Deep-CFR engine -> {BIN_PATH}", flush=True)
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
    iter_idx: int,
    policy_weight: float = 0.0,
) -> tuple[float, float, float]:
    model.train()
    n = data.shape[0]
    perm = np.random.permutation(n)
    total_pol = 0.0
    total_q = 0.0
    total_v = 0.0
    batches = 0

    # Decay anchor to old rollout policy so bad early actions decay cleanly to 0%
    old_anchor = max(0.03, 0.16 / math.sqrt(max(1, iter_idx)))

    for start in range(0, n, batch_size):
        idx = perm[start : start + batch_size]
        batch = torch.from_numpy(data[idx]).to(device, non_blocking=True)

        x = batch[:, :FEATURE_DIM]
        legal = batch[:, FEATURE_DIM : FEATURE_DIM + NUM_ACTIONS]
        target_pi = batch[:, FEATURE_DIM + NUM_ACTIONS : FEATURE_DIM + NUM_ACTIONS * 2]
        target_q = batch[:, FEATURE_DIM + NUM_ACTIONS * 2 : FEATURE_DIM + NUM_ACTIONS * 3] / NN_VALUE_SCALE
        target_v = batch[:, FEATURE_DIM + NUM_ACTIONS * 3] / NN_VALUE_SCALE
        weights = batch[:, FEATURE_DIM + NUM_ACTIONS * 3 + 1]
        # Upweight sparser Turn & River decisions so late-street play gets crisp gradient signal
        street_mult = (
            1.0 * x[:, 121]
            + 1.35 * x[:, 122]
            + 2.0 * x[:, 123]
            + 2.8 * x[:, 124]
        ).clamp(min=1.0)
        weights = weights * street_mult
        weights = weights / (weights.mean() + 1e-6)

        out = model(x)
        logits = out[:, :NUM_ACTIONS]
        pred_q = out[:, NUM_ACTIONS : NUM_ACTIONS * 2]
        pred_v = out[:, NUM_ACTIONS * 2]

        # 1) Unbiased Q-value & State Value regression (averages out MC noise cleanly)
        q_err = F.smooth_l1_loss(pred_q, target_q, reduction="none") * legal
        q_loss = ((q_err.sum(dim=-1) / legal.sum(dim=-1).clamp(min=1.0)) * weights).mean()
        v_loss = (F.smooth_l1_loss(pred_v, target_v, reduction="none") * weights).mean()

        # 2) Pot-scaled Sharp Deep-CFR+ Policy Improvement from unbiased remaining-game Q-values!
        # Since Fold is ALWAYS 0.00 bb in remaining-game EV, clamp Fold Q to 0 when legal!
        with torch.no_grad():
            pot_bb = torch.expm1(x[:, 145].clamp(min=0.0, max=1.5) * 5.0).unsqueeze(-1)
            temp = (pot_bb * 0.12).clamp(min=0.28, max=3.2)
            q_bb = pred_q.detach() * NN_VALUE_SCALE
            # Exact anchor: Fold remaining-game EV is identically 0.00 bb
            q_bb = q_bb.clone()
            q_bb[:, 0] = 0.0
            q_masked = q_bb.masked_fill(legal < 0.5, -1e9)
            max_q = q_masked.max(dim=-1, keepdim=True).values

            # Pot-scaled Boltzmann policy: crushes -EV punts while preserving close mixed strategies
            boltz_pi = F.softmax((q_masked - max_q) / temp, dim=-1) * legal
            boltz_pi = boltz_pi / boltz_pi.sum(dim=-1, keepdim=True).clamp(min=1e-6)

            # CFR+ Regret Matching against clean baseline
            v_clean = (boltz_pi * q_bb).sum(dim=-1, keepdim=True) - 0.10 * temp
            adv = (q_bb - v_clean).clamp(min=0.0) * legal
            adv_sum = adv.sum(dim=-1, keepdim=True)
            rm_pi = torch.where(adv_sum > 1e-4, adv / adv_sum.clamp(min=1e-4), boltz_pi)

            # Smooth online-mirror-descent style policy update (prevents cycling in zero-sum games!)
            # Damp clearly dominated -EV actions (gap > 2.5*temp) in old target_pi so punts decay rapidly
            # while keeping full mirror-descent smoothing on competitive mixed actions.
            br_pi = 0.55 * rm_pi + 0.45 * boltz_pi
            dom_mask = torch.exp(((q_masked - max_q + 2.5 * temp) / (temp * 1.5)).clamp(min=-20.0, max=0.0)) * legal
            filt_target = target_pi * dom_mask
            ft_sum = filt_target.sum(dim=-1, keepdim=True)
            filt_target = torch.where(ft_sum > 1e-4, filt_target / ft_sum.clamp(min=1e-4), br_pi)

            step_eta = max(0.20, 0.42 / math.sqrt(max(1, iter_idx)))
            improved_pi = step_eta * br_pi + (1.0 - step_eta) * filt_target
            improved_pi = improved_pi * legal
            improved_pi = improved_pi / improved_pi.sum(dim=-1, keepdim=True).clamp(min=1e-6)

        masked_logits = logits.masked_fill(legal < 0.5, -1e9)
        log_probs = F.log_softmax(masked_logits, dim=-1)
        pol_loss_per = -(improved_pi * log_probs.clamp(min=-20.0)).sum(dim=-1)
        pol_loss = (pol_loss_per * weights).mean()

        # Policy improvement targets from self-predicted Q are too noisy at deep stacks and
        # corrupt the shared trunk; keep this weight configurable (default 0 = Q/value-only).
        loss = policy_weight * pol_loss + 2.5 * q_loss + 1.0 * v_loss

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


def run_league_benchmark(bin_exe: Path, model_path: Path, depth: int, pairs: int, seed: int) -> dict[str, tuple[float, float]]:
    results: dict[str, tuple[float, float]] = {}
    for idx, opp in enumerate(["heuristic", "nit", "station", "maniac"]):
        results[opp] = run_arena(bin_exe, model_path, opp, depth, pairs, seed + idx * 10007)
    return results


def main() -> None:
    parser = argparse.ArgumentParser(description="AlphaHoldem Deep-CFR Trainer (M4 Pro MPS)")
    parser.add_argument("--depth", type=int, choices=[25, 50, 100, 200], default=100)
    parser.add_argument("--iters", type=int, default=16)
    parser.add_argument("--traversals", type=int, default=20000)
    parser.add_argument("--branch", type=int, default=0)
    parser.add_argument("--epochs", type=int, default=4)
    parser.add_argument("--batch-size", type=int, default=512)
    parser.add_argument("--window", type=int, default=5)
    parser.add_argument("--max-samples", type=int, default=320000)
    parser.add_argument("--lr", type=float, default=1.2e-3)
    parser.add_argument("--policy-weight", type=float, default=0.0)
    parser.add_argument("--hidden-dim", type=int, default=DEFAULT_HIDDEN_DIM)
    parser.add_argument("--num-blocks", type=int, default=DEFAULT_NUM_BLOCKS)
    parser.add_argument("--gate-every", type=int, default=4)
    parser.add_argument("--arena-pairs", type=int, default=1000)
    parser.add_argument("--resume", action="store_true")
    parser.add_argument("--fresh", action="store_true")
    parser.add_argument("--warm-start", type=str, default="")
    args = parser.parse_args()

    bin_exe = ensure_cpp_binary()
    device = get_device()
    print(
        f"[init] Depth={args.depth}bb | Device={device} | Net={args.hidden_dim}x{args.num_blocks} | "
        f"Iters={args.iters} | Traversals={args.traversals}",
        flush=True,
    )

    tag = f"holdem_{args.depth}bb"
    shards_dir = TRAINING_DIR / "shards" / tag
    ckpt_dir = TRAINING_DIR / "checkpoints" / tag
    if args.fresh:
        shutil.rmtree(shards_dir, ignore_errors=True)
        shutil.rmtree(ckpt_dir, ignore_errors=True)
    shards_dir.mkdir(parents=True, exist_ok=True)
    ckpt_dir.mkdir(parents=True, exist_ok=True)

    public_model_path = ROOT / "public" / "models" / f"{tag}.bin"
    ckpt_path = ckpt_dir / "latest.pt"
    best_bin = ckpt_dir / "best.bin"
    cur_bin = ckpt_dir / "current.bin"

    model = AlphaHoldemNet(FEATURE_DIM, args.hidden_dim, args.num_blocks).to(device)
    optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=1e-4)
    start_iter = 1
    best_score_mbb = -1e9

    if args.warm_start and Path(args.warm_start).exists():
        ws = torch.load(args.warm_start, map_location=device, weights_only=False)
        model.load_state_dict(ws["model"])
        export_quantized_bin(model, best_bin)
        export_quantized_bin(model, cur_bin)
        best_score_mbb, _ = run_arena(
            bin_exe, best_bin, "heuristic", args.depth, args.arena_pairs, 4000 + args.depth
        )
        print(
            f"[warm-start] Initialized weights from {args.warm_start} "
            f"(baseline vs heuristic: {best_score_mbb:+.1f} mBB)",
            flush=True,
        )
    elif args.resume and not args.fresh and ckpt_path.exists():
        ckpt = torch.load(ckpt_path, map_location=device, weights_only=False)
        if (
            ckpt.get("hidden_dim", args.hidden_dim) == args.hidden_dim
            and ckpt.get("num_blocks", args.num_blocks) == args.num_blocks
        ):
            model.load_state_dict(ckpt["model"])
            optimizer.load_state_dict(ckpt["optimizer"])
            start_iter = int(ckpt["iter"]) + 1
            best_score_mbb = float(ckpt.get("best_score_mbb", -1e9))
            print(f"[resume] Loaded checkpoint at iter {start_iter - 1} (best={best_score_mbb:+.1f} mBB)", flush=True)
        else:
            print("[resume] Architecture changed; starting fresh weights.", flush=True)

    end_iter = start_iter + args.iters - 1
    for it in range(start_iter, end_iter + 1):
        t_iter = time.time()
        # Cosine LR decay across the run
        progress = (it - start_iter) / max(1, args.iters - 1)
        cur_lr = args.lr * (0.18 + 0.82 * 0.5 * (1.0 + math.cos(math.pi * progress)))
        for pg in optimizer.param_groups:
            pg["lr"] = cur_lr

        shard_path = shards_dir / f"iter_{it:04d}.bin"
        sp_args = [
            str(bin_exe),
            "--depth",
            str(args.depth),
            "--traversals",
            str(args.traversals),
            "--branch",
            str(args.branch),
            "--weight",
            str(float(it)),  # Linear CFR iteration weighting
            "--eps",
            str(max(0.025, 0.12 - 0.008 * it)),
            "--seed",
            str(20000 * args.depth + it * 131),
            "--out",
            str(shard_path),
        ]
        # Self-play uses best gated model if available, else current model
        play_model = cur_bin if cur_bin.exists() else (best_bin if best_bin.exists() else None)
        if it > 1 and play_model is not None:
            sp_args += ["--model", str(play_model)]

        sp_out = subprocess.check_output(sp_args, text=True).strip()
        print(f"[iter {it}/{end_iter}] {sp_out}", flush=True)

        # Load sliding reservoir window of recent shards
        all_shards = sorted(shards_dir.glob("iter_*.bin"))[-args.window :]
        chunks = [load_shard(p) for p in all_shards]
        data = np.concatenate(chunks, axis=0)
        if data.shape[0] > args.max_samples:
            # Preferentially keep higher-weight recent samples via stratified sampling
            keep = np.random.choice(data.shape[0], size=args.max_samples, replace=False)
            data = data[keep]

        pol_l = q_l = v_l = 0.0
        for _ in range(args.epochs):
            pol_l, q_l, v_l = train_epoch(
                model, optimizer, data, args.batch_size, device, it, policy_weight=args.policy_weight
            )

        export_quantized_bin(model, cur_bin)

        sample_x = data[0, :FEATURE_DIM]
        with torch.no_grad():
            torch_out = model(torch.from_numpy(sample_x).unsqueeze(0).to(device)).cpu().numpy()[0]
        np_out = eval_quantized_bin_numpy(cur_bin, sample_x)
        max_diff = float(np.max(np.abs(torch_out - np_out)))

        elapsed = time.time() - t_iter
        print(
            f"[iter {it}/{end_iter}] samples={data.shape[0]} lr={cur_lr:.5f} "
            f"pol={pol_l:.4f} q={q_l:.4f} v={v_l:.4f} qdiff={max_diff:.4f} time={elapsed:.1f}s",
            flush=True,
        )

        # Periodic & Final Arena Gating
        is_gate = (it % args.gate_every == 0) or (it == end_iter)
        if is_gate:
            heur_mbb, heur_se = run_arena(
                bin_exe, cur_bin, "heuristic", args.depth, args.arena_pairs, 5000 + it * 31
            )
            vs_best_str = ""
            promoted = False
            if best_bin.exists():
                b_mbb, b_se = run_arena(
                    bin_exe, cur_bin, str(best_bin), args.depth, args.arena_pairs, 9000 + it * 37
                )
                vs_best_str = f" | vs Best: {b_mbb:+.1f} ± {b_se:.1f} mBB"
                # Promote only if head-to-head beats best OR heuristic score improves clearly,
                # and never accept a candidate that regressed against the heuristic baseline.
                heur_regressed = heur_mbb < best_score_mbb - 50.0
                if not heur_regressed and (b_mbb > 0.0 or heur_mbb > best_score_mbb + 120.0):
                    promoted = True
            else:
                promoted = True

            if promoted:
                shutil.copy2(cur_bin, best_bin)
                shutil.copy2(cur_bin, public_model_path)
                best_score_mbb = max(best_score_mbb, heur_mbb)
                tag_msg = "PROMOTED"
            else:
                tag_msg = "KEPT_BEST"

            print(
                f"[gate {it}] vs Heuristic: {heur_mbb:+.1f} ± {heur_se:.1f} mBB{vs_best_str} -> {tag_msg}",
                flush=True,
            )

        torch.save(
            {
                "iter": it,
                "hidden_dim": args.hidden_dim,
                "num_blocks": args.num_blocks,
                "best_score_mbb": best_score_mbb,
                "model": model.state_dict(),
                "optimizer": optimizer.state_dict(),
            },
            ckpt_path,
        )

    # Final 4-Opponent League Evaluation on the Gated Best Model
    final_bin = best_bin if best_bin.exists() else cur_bin
    shutil.copy2(final_bin, public_model_path)
    size_kb = public_model_path.stat().st_size / 1024.0
    league = run_league_benchmark(bin_exe, public_model_path, args.depth, args.arena_pairs, 31337 + args.depth)
    league_summary = " | ".join(
        f"{k}:{m:+.0f}±{s:.0f}" for k, (m, s) in league.items()
    )
    print(
        f"[done] Exported {public_model_path.relative_to(ROOT)} ({size_kb:.1f} KB) | "
        f"League ({args.arena_pairs} pairs each, mBB/hand): {league_summary}",
        flush=True,
    )


if __name__ == "__main__":
    main()
