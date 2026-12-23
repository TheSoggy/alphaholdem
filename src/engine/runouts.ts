/**
 * 52-Card Runout Heatmap Engine:
 * Supports both:
 *  - `mode: 'hero'`  -> Hero's exact/high-precision hand equity shift on every Turn/River card
 *  - `mode: 'range'` -> Full Range-vs-Range equity shift (IP vs OOP) on every Turn/River card
 */

import type { Card } from './cards';
import { createRng, handClassOf } from './cards';
import { computeEquityVsRange, estimateVillainRange } from './equity';
import { evaluateCardsFast } from './evaluator';
import { otherSeat } from './game';
import type { HandState, SeatIndex } from './types';

export type RunoutHeatmapMode = 'hero' | 'range';

export interface RunoutCardCell {
  card: Card;
  dead: boolean;
  equityPct: number;
  deltaPct: number; // change vs current board equity
}

export interface RunoutHeatmapResult {
  mode: RunoutHeatmapMode;
  street: 'turn' | 'river';
  baseEquityPct: number;
  cells: RunoutCardCell[]; // indexed 0..51 by Card
  bestCards: RunoutCardCell[];
  worstCards: RunoutCardCell[];
}

function expandRangeToCombos(
  weights: Record<string, number>,
): { cards: [Card, Card]; weight: number }[] {
  const combos: { cards: [Card, Card]; weight: number }[] = [];
  for (let c1 = 0; c1 < 51; c1++) {
    for (let c2 = c1 + 1; c2 < 52; c2++) {
      const w = weights[handClassOf(c1, c2)] ?? 0;
      if (w > 0.02) {
        combos.push({ cards: [c1, c2], weight: w });
      }
    }
  }
  return combos;
}

function buildCdf(combos: { weight: number }[]): Float64Array {
  const cdf = new Float64Array(combos.length);
  let sum = 0;
  for (let i = 0; i < combos.length; i++) {
    sum += combos[i].weight;
    cdf[i] = sum;
  }
  return cdf;
}

function sampleFromCdf<T>(arr: T[], cdf: Float64Array, r: number): T {
  const target = r * cdf[cdf.length - 1];
  let lo = 0;
  let hi = cdf.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (cdf[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return arr[lo];
}

function estimateRangeVsRangeEquity(
  heroRange: { cards: [Card, Card]; weight: number }[],
  vilRange: { cards: [Card, Card]; weight: number }[],
  board: Card[],
  samples: number,
  seed: number,
): number {
  const rng = createRng(seed);
  const deadBoard = new Uint8Array(52);
  for (const b of board) deadBoard[b] = 1;

  const hValid = heroRange.filter((x) => !deadBoard[x.cards[0]] && !deadBoard[x.cards[1]]);
  const vValid = vilRange.filter((x) => !deadBoard[x.cards[0]] && !deadBoard[x.cards[1]]);
  if (hValid.length === 0 || vValid.length === 0) return 0.5;

  const hCdf = buildCdf(hValid);
  const vCdf = buildCdf(vValid);

  const remDeck: Card[] = [];
  for (let c = 0; c < 52; c++) if (!deadBoard[c]) remDeck.push(c);

  const needRunout = 5 - board.length;
  let wins = 0;
  let count = 0;

  for (let s = 0; s < samples; s++) {
    const h = sampleFromCdf(hValid, hCdf, rng()).cards;
    const v = sampleFromCdf(vValid, vCdf, rng()).cards;
    if (h[0] === v[0] || h[0] === v[1] || h[1] === v[0] || h[1] === v[1]) continue;

    let extra1: Card = -1;
    let extra2: Card = -1;
    if (needRunout >= 1) {
      for (let t = 0; t < 10; t++) {
        const cand = remDeck[Math.floor(rng() * remDeck.length)];
        if (cand !== h[0] && cand !== h[1] && cand !== v[0] && cand !== v[1]) {
          extra1 = cand;
          break;
        }
      }
      if (extra1 === -1) continue;
    }
    if (needRunout === 2) {
      for (let t = 0; t < 10; t++) {
        const cand = remDeck[Math.floor(rng() * remDeck.length)];
        if (
          cand !== extra1 &&
          cand !== h[0] &&
          cand !== h[1] &&
          cand !== v[0] &&
          cand !== v[1]
        ) {
          extra2 = cand;
          break;
        }
      }
      if (extra2 === -1) continue;
    }

    const fullBoard =
      needRunout === 0
        ? board
        : needRunout === 1
          ? [...board, extra1]
          : [...board, extra1, extra2];
    const hs = evaluateCardsFast([h[0], h[1], ...fullBoard]);
    const vs = evaluateCardsFast([v[0], v[1], ...fullBoard]);
    if (hs > vs) wins += 1;
    else if (hs === vs) wins += 0.5;
    count++;
  }
  return count > 0 ? wins / count : 0.5;
}

export function computeRunoutHeatmap(
  state: HandState,
  heroSeat: SeatIndex,
  mode: RunoutHeatmapMode = 'hero',
): RunoutHeatmapResult | null {
  const hero = state.players[heroSeat];
  if (!hero.holeCards && mode === 'hero') return null;
  if (state.board.length !== 3 && state.board.length !== 4) return null;

  const oppSeat = otherSeat(heroSeat);
  const villainRange = estimateVillainRange(state, oppSeat);
  const villainCombos = mode === 'range' ? expandRangeToCombos(villainRange) : [];
  const heroCombos = mode === 'range' ? expandRangeToCombos(estimateVillainRange(state, heroSeat)) : [];

  const dead = new Uint8Array(52);
  if (mode === 'hero' && hero.holeCards) {
    dead[hero.holeCards[0]] = 1;
    dead[hero.holeCards[1]] = 1;
  }
  for (const b of state.board) dead[b] = 1;

  const baseEq =
    mode === 'hero'
      ? computeEquityVsRange(hero.holeCards!, state.board, villainRange, 4000).equity
      : estimateRangeVsRangeEquity(heroCombos, villainCombos, state.board, 1200, 1337);
  const baseEquityPct = Math.round(baseEq * 1000) / 10;

  const cells: RunoutCardCell[] = new Array(52);
  const live: RunoutCardCell[] = [];

  for (let c = 0; c < 52; c++) {
    if (dead[c]) {
      cells[c] = { card: c, dead: true, equityPct: baseEquityPct, deltaPct: 0 };
      continue;
    }
    const nextBoard = [...state.board, c];
    let eq = 0.5;
    if (mode === 'hero') {
      const eqRes =
        nextBoard.length === 5
          ? computeEquityVsRange(hero.holeCards!, nextBoard, villainRange)
          : computeEquityVsRange(hero.holeCards!, nextBoard, villainRange, 1200);
      eq = eqRes.equity;
    } else {
      eq = estimateRangeVsRangeEquity(heroCombos, villainCombos, nextBoard, 480, 9001 + c * 37);
    }

    const equityPct = Math.round(eq * 1000) / 10;
    const deltaPct = Math.round((equityPct - baseEquityPct) * 10) / 10;
    const cell: RunoutCardCell = { card: c, dead: false, equityPct, deltaPct };
    cells[c] = cell;
    live.push(cell);
  }

  const sortedDesc = [...live].sort((a, b) => b.deltaPct - a.deltaPct);
  return {
    mode,
    street: state.board.length === 3 ? 'turn' : 'river',
    baseEquityPct,
    cells,
    bestCards: sortedDesc.slice(0, 5),
    worstCards: sortedDesc.slice(-5).reverse(),
  };
}
