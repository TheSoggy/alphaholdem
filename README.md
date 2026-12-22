# AlphaHoldem — Heads-Up No-Limit Texas Hold'em

Responsive phone + desktop web app & installable PWA for **Heads-Up No-Limit Hold'em**:
- **Deep-CFR Neural AI (`100bb` + `25bb` specialists)** — C++20 external-sampling Deep-CFR + PyTorch MPS trainer exporting compact Int8-quantized weights (`public/models/holdem_100bb.bin`, `public/models/holdem_25bb.bin`, ~608 KB each) running inside a Web Worker.
- **Live Bayesian Exploiter + Leak Report** — Tracks your tendencies across sessions (`VPIP`, `PFR`, `Fold to Open/3B/CBet/Turn/River`, `River Aggression`) with GTO shrinkage, tilts the neural policy via KL-regularized best-response to punish leaks, and shows you a concrete Leak Report with fixes.
- **5 AI Opponents** — `AlphaGTO` (pure neural), `Adaptive Shark` (exploits your live leaks), plus fixed biased practice opponents (`Tight Nit`, `Calling Station`, `Hyper Maniac`).
- **Freeform Spot Solver / Hand Lab** — Pick any Hero cards, board texture, position, pot, stack, facing bet, and villain profile for instant Neural GTO vs Exploitative EV & frequency breakdowns.
- **Online H2H Rooms** — Cloudflare Durable Objects + local Node WebSocket rooms with server-redacted hole cards, `?room=CODE` invite links, optional Shot Clock (`Off / 30s / 60s`), `Show Hand` after fold, `Rabbit Hunt`, chat, and rematch.
- **Live Coach, Hand Review, Spot Trainer & 13×13 Preflop Charts** — Full study suite with `Pure GTO` vs `Exploit` toggle, street-by-street EV grading, and TV-style All-In equity runouts.

## Quick Start (Desktop & Phone on Wi-Fi)

```bash
pnpm install
pnpm dev:all
```

## Deep-CFR Training on Apple Silicon (M4 Pro MPS)

```bash
# Resume & deepen 100bb deep-stack Cash specialist:
pnpm train:100bb

# Resume & deepen 25bb shallow/SNG specialist:
pnpm train:25bb
```

## Tests & Deployment

```bash
pnpm test
pnpm build
pnpm deploy
```
