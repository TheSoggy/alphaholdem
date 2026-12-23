import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createRng, parseCard } from '../cards';
import { applyAction, createHand, DEFAULT_CASH_CONFIG } from '../game';
import { createMultiHand, SIX_MAX_AI_ROSTER } from '../multiway';
import { computeRunoutHeatmap } from '../runouts';
import { solvePostflopSubgame } from '../subgameCfr';
import { EMPTY_STATS } from '../types';
import { isWasmCfrReady, loadWasmCfrFromBuffer } from '../wasmCfr';
import { recordLiveDecisionGrade } from '../../utils/storage';

describe('AlphaHoldem v4 Upgrades (WASM CFR+, Flopzilla Analytics, Live Cash Realism & Grading)', () => {
  it('loads native WebAssembly CFR+ kernel and solves with equity curve, hit breakdown & node-locking', async () => {
    const wasmPath = resolve(process.cwd(), 'public/wasm/cfr_kernel.wasm');
    const bytes = readFileSync(wasmPath);
    const loaded = await loadWasmCfrFromBuffer(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    expect(loaded).toBe(true);
    expect(isWasmCfrReady()).toBe(true);

    const board = [parseCard('As'), parseCard('Kd'), parseCard('7c')];
    const heroCards: [number, number] = [parseCard('Ah'), parseCard('Qh')];
    const sol = solvePostflopSubgame({
      heroCards,
      board,
      heroIsBtn: true,
      effStackBB: 100,
      potBB: 6,
      facingBetBB: 0,
      iterations: 600,
    });

    expect(sol.engine).toBe('wasm');
    expect(Object.keys(sol.matrix).length).toBeGreaterThan(100);
    expect(sol.equityCurve).toHaveLength(21);
    expect(sol.equityCurve[0].pct).toBe(0);
    expect(sol.equityCurve[20].pct).toBe(100);
    expect(sol.equityCurve[20].heroEq).toBeGreaterThanOrEqual(sol.equityCurve[0].heroEq);

    expect(sol.hitBreakdown).toHaveLength(7);
    const heroHitSum = sol.hitBreakdown.reduce((a, b) => a + b.heroPct, 0);
    expect(heroHitSum).toBeGreaterThan(95);
    expect(heroHitSum).toBeLessThan(105);

    // Verify Node-Locking changes Hero strategy in WASM kernel
    const locked = solvePostflopSubgame({
      heroCards,
      board,
      heroIsBtn: true,
      effStackBB: 100,
      potBB: 6,
      facingBetBB: 0,
      iterations: 600,
      nodeLock: { mode: 'villain_fold', targetFoldPct: 0.78 },
    });
    expect(locked.engine).toBe('wasm');
    // Baseline should have a balanced mix (not 100% check), and over-folding Villain makes Hero bet far more!
    expect(sol.aggregateFreqs[0]).toBeLessThan(0.95);
    expect(locked.aggregateFreqs[0]).toBeLessThan(sol.aggregateFreqs[0]);
  });

  it('computes Range-vs-Range Runout Shift Heatmap on flop', () => {
    let hand = createHand({
      handNumber: 1,
      config: DEFAULT_CASH_CONFIG,
      buttonSeat: 0,
      stacks: [200, 200],
      names: ['Hero', 'Villain'],
      rng: createRng(42),
    });
    hand = applyAction(hand, { type: 'call' });
    hand = applyAction(hand, { type: 'check' });
    expect(hand.street).toBe('flop');

    const rangeMap = computeRunoutHeatmap(hand, 0, 'range');
    expect(rangeMap).not.toBeNull();
    expect(rangeMap!.mode).toBe('range');
    expect(rangeMap!.cells).toHaveLength(52);
    expect(rangeMap!.baseEquityPct).toBeGreaterThan(15);
    expect(rangeMap!.baseEquityPct).toBeLessThan(85);
    expect(rangeMap!.bestCards.length).toBeGreaterThan(0);
  });

  it('supports Bomb Pots, BB Ante, Live Straddle & Run It Twice (2-board 50/50 split) with exact chip conservation', () => {
    // 1. Bomb Pot starts directly on flop with 10bb pot (20 chips)
    const bombHand = createHand({
      handNumber: 5,
      config: { ...DEFAULT_CASH_CONFIG, bombPot: true },
      buttonSeat: 0,
      stacks: [200, 200],
      names: ['Hero', 'Villain'],
      rng: createRng(7),
    });
    expect(bombHand.street).toBe('flop');
    expect(bombHand.board).toHaveLength(3);
    expect(bombHand.pot).toBe(20);
    expect(bombHand.players[0].stack + bombHand.players[1].stack + bombHand.pot).toBe(400);

    // 2. BB Ante adds 0.5bb (1 chip) dead ante from BB in HU -> pot = 1 + 2 + 1 = 4
    const anteHand = createHand({
      handNumber: 2,
      config: { ...DEFAULT_CASH_CONFIG, bbAnte: true },
      buttonSeat: 0,
      stacks: [200, 200],
      names: ['Hero', 'Villain'],
      rng: createRng(8),
    });
    expect(anteHand.pot).toBe(4);
    expect(anteHand.players[0].stack + anteHand.players[1].stack + anteHand.pot).toBe(400);

    // 3. Straddle puts BTN to 2x BB (4 chips), pot = 6
    const straddleHand = createHand({
      handNumber: 3,
      config: { ...DEFAULT_CASH_CONFIG, straddle: true },
      buttonSeat: 0,
      stacks: [200, 200],
      names: ['Hero', 'Villain'],
      rng: createRng(9),
    });
    expect(straddleHand.currentBet).toBe(4);
    expect(straddleHand.pot).toBe(6);
    expect(straddleHand.players[0].stack + straddleHand.players[1].stack + straddleHand.pot).toBe(400);

    // 4. Run It Twice all-in preflop deals two distinct 5-card boards & conserves exact 400 chips
    let rit = createHand({
      handNumber: 4,
      config: { ...DEFAULT_CASH_CONFIG, runItTwice: true },
      buttonSeat: 0,
      stacks: [200, 200],
      names: ['Hero', 'Villain'],
      rng: createRng(101),
    });
    rit = applyAction(rit, { type: 'all_in', amount: 200 });
    rit = applyAction(rit, { type: 'call' });
    expect(rit.result).not.toBeNull();
    expect(rit.board).toHaveLength(5);
    expect(rit.result!.secondBoard).toHaveLength(5);
    expect(rit.result!.runItTwiceSummary).toContain('Run 1:');
    expect(rit.result!.runItTwiceSummary).toContain('Run 2:');
    // No duplicate cards across hole cards, board 1, and board 2 (all-in preflop)
    const allDealt = [
      ...rit.players[0].holeCards!,
      ...rit.players[1].holeCards!,
      ...rit.board,
      ...rit.result!.secondBoard!,
    ];
    expect(new Set(allDealt).size).toBe(14);
    expect(rit.players[0].stack + rit.players[1].stack).toBe(400);

    // 5. 6-Max Bomb Pot & Straddle
    const sixBomb = createMultiHand({
      handNumber: 5,
      buttonSeat: 0,
      bombPot: true,
      players: [
        { name: 'Hero', persona: 'human', stack: 200 },
        ...SIX_MAX_AI_ROSTER.map((r) => ({ name: r.name, persona: r.persona, stack: 200 })),
      ],
      rng: createRng(11),
    });
    expect(sixBomb.street).toBe('flop');
    expect(sixBomb.board).toHaveLength(3);
    expect(sixBomb.pot).toBe(48); // 6 players * 4bb * 2 chips
  });

  it('tracks Live GTO Score and EV Loss by Street in SessionStats', () => {
    let stats = EMPTY_STATS;
    stats = recordLiveDecisionGrade(stats, 'preflop', true, 0);
    stats = recordLiveDecisionGrade(stats, 'flop', false, 0.45);
    stats = recordLiveDecisionGrade(stats, 'river', false, 1.2);
    expect(stats.gtoDecisions).toBe(3);
    expect(stats.gtoOptimal).toBe(1);
    expect(stats.evLossByStreet?.flop).toBe(0.45);
    expect(stats.evLossByStreet?.river).toBe(1.2);
  });
});
