/**
 * 52-Card Runout Heatmap Engine:
 * Evaluates Hero's exact/high-precision equity on every possible next Turn (from Flop)
 * or River (from Turn) card against Villain's weighted range.
 */

import type { Card } from './cards';
import { computeEquityVsRange, estimateVillainRange } from './equity';
import { otherSeat } from './game';
import type { HandState, SeatIndex } from './types';

export interface RunoutCardCell {
  card: Card;
  dead: boolean;
  equityPct: number;
  deltaPct: number; // change vs current board equity
}

export interface RunoutHeatmapResult {
  street: 'turn' | 'river';
  baseEquityPct: number;
  cells: RunoutCardCell[]; // indexed 0..51 by Card
  bestCards: RunoutCardCell[];
  worstCards: RunoutCardCell[];
}

export function computeRunoutHeatmap(
  state: HandState,
  heroSeat: SeatIndex,
): RunoutHeatmapResult | null {
  const hero = state.players[heroSeat];
  if (!hero.holeCards) return null;
  if (state.board.length !== 3 && state.board.length !== 4) return null;

  const oppSeat = otherSeat(heroSeat);
  const villainRange = estimateVillainRange(state, oppSeat);
  const baseEq = computeEquityVsRange(hero.holeCards, state.board, villainRange, 4000).equity;
  const baseEquityPct = Math.round(baseEq * 1000) / 10;

  const dead = new Uint8Array(52);
  dead[hero.holeCards[0]] = 1;
  dead[hero.holeCards[1]] = 1;
  for (const b of state.board) dead[b] = 1;

  const cells: RunoutCardCell[] = new Array(52);
  const live: RunoutCardCell[] = [];

  for (let c = 0; c < 52; c++) {
    if (dead[c]) {
      cells[c] = { card: c, dead: true, equityPct: baseEquityPct, deltaPct: 0 };
      continue;
    }
    const nextBoard = [...state.board, c];
    // On Turn -> River (5 cards), computeEquityVsRange does 100% EXACT enumeration (<1ms)!
    // On Flop -> Turn (4 cards), run fast 1,200-sample deterministic MC per card (~0.6ms each -> ~28ms total!)
    const eqRes =
      nextBoard.length === 5
        ? computeEquityVsRange(hero.holeCards, nextBoard, villainRange)
        : computeEquityVsRange(hero.holeCards, nextBoard, villainRange, 1200);
    const equityPct = Math.round(eqRes.equity * 1000) / 10;
    const deltaPct = Math.round((equityPct - baseEquityPct) * 10) / 10;
    const cell: RunoutCardCell = { card: c, dead: false, equityPct, deltaPct };
    cells[c] = cell;
    live.push(cell);
  }

  const sortedDesc = [...live].sort((a, b) => b.deltaPct - a.deltaPct);
  return {
    street: state.board.length === 3 ? 'turn' : 'river',
    baseEquityPct,
    cells,
    bestCards: sortedDesc.slice(0, 5),
    worstCards: sortedDesc.slice(-5).reverse(),
  };
}
