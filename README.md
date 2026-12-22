# AlphaHoldem — Heads-Up No-Limit Texas Hold'em

Responsive phone + desktop web app & installable PWA for **Heads-Up No-Limit Hold'em**:
- **Play vs AI** — 3 opponent profiles (`Club Reg`, `AlphaShark GTO`, `HyperLAG`) running in a Web Worker, Cash (auto-top-up) & Sit & Go (escalating blinds) modes.
- **Online H2H Rooms** — Server-authoritative WebSocket rooms (Cloudflare Durable Objects + local Node dev server) with private hole-card redaction, shareable invite links (`?room=CODE`), chat, and rematch.
- **GTO Live Coach & Hand Review** — Real-time hand-vs-range Monte Carlo equity, pot odds, MDF, SPR, EV breakdown per candidate sizing, and street-by-street Hand History grading.
- **Spot Trainer** — Infinite procedural HUNL drills across Preflop, Flop, Turn, and River with streak, accuracy, and EV-loss tracking.
- **Preflop Range Charts** — Interactive 13×13 mixed-strategy matrix across 5 HU spots and 3 stack depths (`100bb`, `50bb`, `25bb`).

## Quick Start (Desktop & Phone on Local Wi-Fi)

```bash
pnpm install
# Run frontend + local H2H WebSocket server together:
pnpm dev:all
```

Open the Network URL printed by Vite (e.g. `http://192.168.x.x:5174`) on your phone to play or test two-device H2H over Wi-Fi.

## Tests & Production Build

```bash
pnpm test
pnpm build
```

## Deploy to Cloudflare (Web App + Real-Time Online H2H)

```bash
# Single command deploys both static PWA assets and Durable Object WebSocket rooms:
pnpm deploy
```

To deploy static frontend only (AI + Trainer + Ranges + Review) to Cloudflare Pages:
```bash
pnpm deploy:pages
```
