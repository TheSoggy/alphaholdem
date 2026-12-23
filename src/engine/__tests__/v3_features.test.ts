import { describe, expect, it } from 'vitest';
import { parseCard } from '../cards';
import { applyAction, createHand, DEFAULT_CASH_CONFIG } from '../game';
import {
  computeIcmBubbleFactor,
  computeIcmEquities,
  solveIcmPushFold,
} from '../icm';
import { solvePostflopSubgame } from '../subgameCfr';
import { EMPTY_STATS } from '../types';
import { updateStatsWithHand } from '../../utils/storage';

describe('Tournament ICM & Push-Fold Solver', () => {
  it('computes exact Malmuth-Harville ICM equities summing to 100% of prize pool', () => {
    const eq = computeIcmEquities([15, 30, 20, 10], [50, 30, 20]);
    expect(eq.length).toBe(4);
    const total = eq.reduce((a, b) => a + b, 0);
    expect(total).toBeCloseTo(100, 0);
    // Bigger stack always has strictly higher ICM equity
    expect(eq[1]).toBeGreaterThan(eq[2]);
    expect(eq[2]).toBeGreaterThan(eq[0]);
    expect(eq[0]).toBeGreaterThan(eq[3]);
  });

  it('computes Bubble Factor == 1.0 in ChipEV WTA and > 1.25 on a 4-handed bubble', () => {
    const wta = computeIcmBubbleFactor([12, 28, 22, 10], [100], 0, 1);
    expect(wta.bubbleFactor).toBeCloseTo(1.0, 2);

    const bubble = computeIcmBubbleFactor([12, 28, 22, 10], [50, 30, 20], 0, 1);
    expect(bubble.bubbleFactor).toBeGreaterThan(1.25);
    expect(bubble.riskPremiumPct).toBeGreaterThan(5);
  });

  it('strictly tightens push/fold ranges under higher ICM bubble pressure', () => {
    const chipEv = solveIcmPushFold({
      stackBB: 10,
      mode: 'shove',
      position: 'BTN',
      bubbleFactor: 1.0,
    });
    const heavyBubble = solveIcmPushFold({
      stackBB: 10,
      mode: 'shove',
      position: 'BTN',
      bubbleFactor: 2.0,
    });
    expect(chipEv.actionPct).toBeGreaterThan(heavyBubble.actionPct + 10);
    expect(chipEv.matrix['AA'].actionFreq).toBe(1);
    expect(heavyBubble.matrix['72o'].actionFreq).toBe(0);
  });
});

describe('Combo-Level Suit Breakdown in CFR+ Subgame Solver', () => {
  it('splits suited hand classes into distinct suit groups (Flush Draw vs No FD) on two-tone flops', () => {
    const sol = solvePostflopSubgame({
      heroCards: [parseCard('Ah'), parseCard('Qh')],
      board: [parseCard('Kh'), parseCard('9h'), parseCard('4c')],
      heroIsBtn: true,
      effStackBB: 100,
      potBB: 6,
      facingBetBB: 0,
      iterations: 90,
    });

    const aqs = sol.matrix['AQs'];
    expect(aqs).toBeDefined();
    expect(aqs.combos.length).toBeGreaterThanOrEqual(2);
    const fd = aqs.combos.find((c) => c.suitTag === 'Flush Draw');
    const noFd = aqs.combos.find((c) => c.suitTag !== 'Flush Draw');
    expect(fd).toBeDefined();
    expect(noFd).toBeDefined();
    expect(fd!.equityPct).toBeGreaterThan(noFd!.equityPct + 10);
  });
});

describe('All-In EV Adjusted Yellow Line & Positional Breakdown', () => {
  it('tracks All-In EV adjusted BB and positional/pot-type splits', () => {
    let state = createHand({
      handNumber: 1,
      config: DEFAULT_CASH_CONFIG,
      buttonSeat: 0,
      stacks: [200, 200],
      names: ['Hero', 'Villain'],
    });
    // Preflop all-in showdown
    state = applyAction(state, { type: 'all_in', amount: 200 });
    state = applyAction(state, { type: 'call' });
    expect(state.result).not.toBeNull();

    const next = updateStatsWithHand(EMPTY_STATS, state, 0);
    expect(next.hands).toBe(1);
    expect(next.btnHands).toBe(1);
    expect(next.srpHands).toBe(1);
    expect(next.evHistory.length).toBe(2);
    expect(Number.isFinite(next.evAdjustedBB)).toBe(true);
  });
});
