import struct
from pathlib import Path
import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

NN_MAGIC = 0x43444841  # "AHDC" (AlphaHoldem Deep-CFR) little-endian
NN_VERSION = 1
NN_VALUE_SCALE = 25.0
FEATURE_DIM = 224
NUM_ACTIONS = 7
HEAD_DIM = 15  # [0..6] policy logits, [7..13] Q-values/25, [14] state value/25
DEFAULT_HIDDEN_DIM = 256
DEFAULT_NUM_BLOCKS = 4


class ResBlock(nn.Module):
    def __init__(self, dim: int):
        super().__init__()
        self.fc1 = nn.Linear(dim, dim)
        self.ln1 = nn.LayerNorm(dim, eps=1e-5)
        self.fc2 = nn.Linear(dim, dim)
        self.ln2 = nn.LayerNorm(dim, eps=1e-5)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        h = F.relu(self.ln1(self.fc1(x)))
        h = F.relu(self.ln2(self.fc2(h)) + x)
        return h


class AlphaHoldemNet(nn.Module):
    def __init__(
        self,
        input_dim: int = FEATURE_DIM,
        hidden_dim: int = DEFAULT_HIDDEN_DIM,
        num_blocks: int = DEFAULT_NUM_BLOCKS,
    ):
        super().__init__()
        self.input_dim = input_dim
        self.hidden_dim = hidden_dim
        self.num_blocks = num_blocks
        self.fc_in = nn.Linear(input_dim, hidden_dim)
        self.ln_in = nn.LayerNorm(hidden_dim, eps=1e-5)
        self.blocks = nn.ModuleList([ResBlock(hidden_dim) for _ in range(num_blocks)])
        self.fc_head = nn.Linear(hidden_dim, HEAD_DIM)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        h = F.relu(self.ln_in(self.fc_in(x)))
        for blk in self.blocks:
            h = blk(h)
        return self.fc_head(h)


def _write_quantized_linear(buf: bytearray, layer: nn.Linear) -> None:
    w = layer.weight.detach().cpu().float().numpy()
    b = layer.bias.detach().cpu().float().numpy().astype(np.float32)
    max_abs = np.max(np.abs(w), axis=1)
    scales = np.where(max_abs > 1e-8, max_abs / 127.0, 1.0).astype(np.float32)
    q = np.clip(np.round(w / scales[:, None]), -127, 127).astype(np.int8)
    buf.extend(q.tobytes())
    buf.extend(scales.tobytes())
    buf.extend(b.tobytes())


def _write_layernorm(buf: bytearray, ln: nn.LayerNorm) -> None:
    gamma = ln.weight.detach().cpu().float().numpy().astype(np.float32)
    beta = ln.bias.detach().cpu().float().numpy().astype(np.float32)
    buf.extend(gamma.tobytes())
    buf.extend(beta.tobytes())


def export_quantized_bin(model: AlphaHoldemNet, out_path: str | Path) -> Path:
    out = Path(out_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    buf = bytearray()
    buf.extend(
        struct.pack(
            "<5I",
            NN_MAGIC,
            NN_VERSION,
            model.input_dim,
            model.hidden_dim,
            model.num_blocks,
        )
    )
    _write_quantized_linear(buf, model.fc_in)
    _write_layernorm(buf, model.ln_in)
    for blk in model.blocks:
        _write_quantized_linear(buf, blk.fc1)
        _write_layernorm(buf, blk.ln1)
        _write_quantized_linear(buf, blk.fc2)
        _write_layernorm(buf, blk.ln2)
    _write_quantized_linear(buf, model.fc_head)
    out.write_bytes(bytes(buf))
    return out


def eval_quantized_bin_numpy(bin_path: str | Path, x: np.ndarray) -> np.ndarray:
    """Reference quantized NumPy forward pass matching C++20 and Browser TS bit-for-bit."""
    data = Path(bin_path).read_bytes()
    off = 0
    magic, ver, in_dim, hid_dim, n_blk = struct.unpack_from("<5I", data, off)
    off += 20
    assert magic == NN_MAGIC and ver == NN_VERSION

    def read_lin(out_f: int, in_f: int):
        nonlocal off
        w = np.frombuffer(data, dtype=np.int8, count=out_f * in_f, offset=off).reshape(out_f, in_f)
        off += out_f * in_f
        s = np.frombuffer(data, dtype=np.float32, count=out_f, offset=off)
        off += out_f * 4
        b = np.frombuffer(data, dtype=np.float32, count=out_f, offset=off)
        off += out_f * 4
        return w.astype(np.float32) * s[:, None], b

    def read_ln(dim: int):
        nonlocal off
        g = np.frombuffer(data, dtype=np.float32, count=dim, offset=off)
        off += dim * 4
        b = np.frombuffer(data, dtype=np.float32, count=dim, offset=off)
        off += dim * 4
        return g, b

    def apply_ln(v: np.ndarray, g: np.ndarray, b: np.ndarray) -> np.ndarray:
        mean = v.mean(dtype=np.float32)
        var = ((v - mean) ** 2).mean(dtype=np.float32)
        return (v - mean) / np.sqrt(var + np.float32(1e-5)) * g + b

    w_in, b_in = read_lin(hid_dim, in_dim)
    g_in, be_in = read_ln(hid_dim)
    h = np.maximum(0.0, apply_ln(w_in @ x.astype(np.float32) + b_in, g_in, be_in))

    for _ in range(n_blk):
        w1, b1 = read_lin(hid_dim, hid_dim)
        g1, be1 = read_ln(hid_dim)
        w2, b2 = read_lin(hid_dim, hid_dim)
        g2, be2 = read_ln(hid_dim)
        u = np.maximum(0.0, apply_ln(w1 @ h + b1, g1, be1))
        h = np.maximum(0.0, apply_ln(w2 @ u + b2, g2, be2) + h)

    w_out, b_out = read_lin(HEAD_DIM, hid_dim)
    return (w_out @ h + b_out).astype(np.float32)
