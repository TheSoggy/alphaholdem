import { describe, expect, it } from 'vitest';
import { parseCard } from '../cards';
import { analyzeBoard } from '../equity';
import { createHand, DEFAULT_CASH_CONFIG, replayHandToAction } from '../game';
import { parseImportedHands, SAMPLE_POKERSTARS_HAND } from '../handImport';
import { computeRunoutHeatmap } from '../runouts';
import { generateTrainingSpot } from '../spots';
import { solvePostflopSubgame } from '../subgameCfr';

describe('Real-Time CFR+ Subgame Solver & Node-Locking', () => {
  it('produces valid Nash 13x13 strategy and buckets on a flop spot', () => {
    const sol = solvePostflopSubgame({
      heroCards: [parseCard('As'), parseCard('Kh')],
      board: [parseCard('Kd'), parseCard('9h'), parseCard('4h')],
      heroIsBtn: true,
      effStackBB: 100,
      potBB: 6,
      facingBetBB: 0,
      nodeLock: { mode: 'nash' },
      iterations: 120,
    });

    expect(sol.actionLabels.length).toBeGreaterThanOrEqual(3);
    const aggSum = sol.aggregateFreqs.reduce((a, b) => a + b, 0);
    expect(aggSum).toBeCloseTo(1, 2);
    const heroSum = sol.heroProbs.reduce((a, b) => a + b, 0);
    expect(heroSum).toBeCloseTo(1, 2);
    expect(sol.matrix['AKo']).toBeDefined();
    expect(sol.heroRangeEquityPct).toBeGreaterThan(20);
    expect(sol.heroRangeEquityPct).toBeLessThan(85);
    expect(sol.buckets.length).toBeGreaterThan(0);
  });

  it('increases Hero betting frequency when Villain is node-locked to over-fold vs station', () => {
    const baseReq = {
      heroCards: [parseCard('7c'), parseCard('6c')] as [number, number],
      board: [parseCard('Kd'), parseCard('9s'), parseCard('2h')],
      heroIsBtn: true,
      effStackBB: 100,
      potBB: 6,
      facingBetBB: 0,
      iterations: 120,
    };

    const vsOverFold = solvePostflopSubgame({
      ...baseReq,
      nodeLock: { mode: 'villain_fold', targetFoldPct: 0.85 },
    });
    const vsStation = solvePostflopSubgame({
      ...baseReq,
      nodeLock: { mode: 'villain_fold', targetFoldPct: 0.10 },
    });

    // index 0 is Check when facingBetBB === 0, so 1 - freq[0] is total bet frequency
    const betFreqOverFold = 1 - vsOverFold.aggregateFreqs[0];
    const betFreqStation = 1 - vsStation.aggregateFreqs[0];
    expect(betFreqOverFold).toBeGreaterThan(betFreqStation + 0.08);
  });

  it('defends wider when Villain is node-locked to over-bluff vs under-bluff', () => {
    const baseReq = {
      heroCards: [parseCard('Qd'), parseCard('9d')] as [number, number],
      board: [parseCard('As'), parseCard('9c'), parseCard('4h'), parseCard('2s'), parseCard('7c')],
      heroIsBtn: true,
      effStackBB: 100,
      potBB: 20,
      facingBetBB: 12,
      iterations: 120,
    };

    const vsManiac = solvePostflopSubgame({
      ...baseReq,
      nodeLock: { mode: 'villain_bluff', targetBluffPct: 0.75 },
    });
    const vsNit = solvePostflopSubgame({
      ...baseReq,
      nodeLock: { mode: 'villain_bluff', targetBluffPct: 0.05 },
    });

    // index 0 is Fold when facing a bet
    const foldFreqManiac = vsManiac.aggregateFreqs[0];
    const foldFreqNit = vsNit.aggregateFreqs[0];
    expect(foldFreqManiac).toBeLessThan(foldFreqNit);
  });
});

describe('52-Card Runout Heatmap', () => {
  it('computes exact River runout heatmap from Turn and ranks flush completions at top', () => {
    const state = createHand({
      handNumber: 1,
      config: DEFAULT_CASH_CONFIG,
      buttonSeat: 0,
      stacks: [200, 200],
      names: ['Hero', 'Villain'],
    });
    state.players[0].holeCards = [parseCard('Ah'), parseCard('Jh')];
    state.board = [parseCard('Kh'), parseCard('9h'), parseCard('4c'), parseCard('2d')];
    state.street = 'turn';

    const map = computeRunoutHeatmap(state, 0);
    expect(map).not.toBeNull();
    expect(map!.street).toBe('river');
    expect(map!.cells.length).toBe(52);
    const deadCount = map!.cells.filter((c) => c.dead).length;
    expect(deadCount).toBe(6); // 2 hero + 4 board
    expect(map!.bestCards.length).toBe(5);
    expect(map!.worstCards.length).toBe(5);
    // Nut flush completing heart should dramatically jump equity
    const heartCell = map!.cells[parseCard('5h')];
    expect(heartCell.deltaPct).toBeGreaterThan(25);
  });

  it('computes Flop -> Turn runout heatmap with 5 dead cards', () => {
    const state = createHand({
      handNumber: 1,
      config: DEFAULT_CASH_CONFIG,
      buttonSeat: 0,
      stacks: [200, 200],
      names: ['Hero', 'Villain'],
    });
    state.players[0].holeCards = [parseCard('As'), parseCard('Kd')];
    state.board = [parseCard('Qs'), parseCard('Jh'), parseCard('3c')];
    state.street = 'flop';

    const map = computeRunoutHeatmap(state, 0);
    expect(map).not.toBeNull();
    expect(map!.street).toBe('turn');
    expect(map!.cells.filter((c) => c.dead).length).toBe(5);
  });
});

describe('External Hand History Importer', () => {
  it('imports PokerStars HU hand and replays cleanly', () => {
    const res = parseImportedHands(SAMPLE_POKERSTARS_HAND);
    expect(res.format).toBe('PokerStars / GG');
    expect(res.hands.length).toBe(1);
    const h = res.hands[0];
    expect(h.board.length).toBe(5);
    expect(h.result.winners).toContain(h.heroSeat);
    const replayed = replayHandToAction(h, 4);
    expect(replayed.pot).toBeGreaterThan(0);
  });

  it('imports PokerNow CSV log (newest-first) with unicode suits', () => {
    const csv = [
      'entry,at,order',
      '"-- ending hand #42 --",2026-04-12T20:01:00Z,10',
      '"Hero @ p1" collected 12 from pot,2026-04-12T20:00:55Z,9',
      '"Villain @ p2" folds,2026-04-12T20:00:50Z,8',
      '"Hero @ p1" bets 6,2026-04-12T20:00:45Z,7',
      '"Villain @ p2" checks,2026-04-12T20:00:40Z,6',
      '"Flop: [K♦, 9♥, 4♣]",2026-04-12T20:00:35Z,5',
      '"Villain @ p2" calls 6,2026-04-12T20:00:30Z,4',
      '"Hero @ p1" raises to 6,2026-04-12T20:00:25Z,3',
      '"Your hand is A♠, K♥",2026-04-12T20:00:20Z,2',
      '"Villain @ p2" posts a big blind of 2,2026-04-12T20:00:15Z,1',
      '"Hero @ p1" posts a small blind of 1,2026-04-12T20:00:10Z,0',
      '"Player stacks: #1 ""Hero @ p1"" (200) | #2 ""Villain @ p2"" (200)",2026-04-12T20:00:05Z,-1',
      '"-- starting hand #42 (No Limit Texas Hold\'em) --",2026-04-12T20:00:00Z,-2',
    ].join('\n');

    const res = parseImportedHands(csv);
    expect(res.format).toBe('PokerNow');
    expect(res.hands.length).toBe(1);
    expect(res.hands[0].handNumber).toBe(42);
    expect(res.hands[0].board.length).toBe(3);
  });

  it('imports AlphaHoldem exported hand format', () => {
    const exported = `AlphaHoldem Hand #7 (1/2 HUNL)
Hero (BTN): As Kh
Shark AI: Qd Jd
Board: Kd 9h 4c
Actions:
  [preflop] Hero: raise 2.5 bb
  [preflop] Shark AI: call 2.5 bb
  [flop] Shark AI: check 
  [flop] Hero: bet 2 bb
  [flop] Shark AI: fold 
Result: Hero wins 5 bb`;

    const res = parseImportedHands(exported);
    expect(res.format).toBe('AlphaHoldem');
    expect(res.hands.length).toBe(1);
    expect(res.hands[0].handNumber).toBe(7);
  });
});

describe('Granular Spot Trainer Filters', () => {
  it('generates a filtered Flop 3-Bet Pot IP 50bb Paired spot', () => {
    const spot = generateTrainingSpot(
      {
        street: 'flop',
        potType: '3bp',
        position: 'ip',
        stackDepth: 50,
        texture: 'paired',
      },
      123456,
    );

    expect(spot.category).toBe('flop');
    expect(spot.state.buttonSeat).toBe(0); // Hero is BTN (IP)
    expect(spot.state.startingStacks[0]).toBe(100); // 50bb * 2
    expect(analyzeBoard(spot.state.board).paired).toBe(true);
    expect(spot.tags).toContain('3BP');
    expect(spot.tags).toContain('Paired');
  });

  it('generates a filtered OOP 25bb Monotone spot', () => {
    const spot = generateTrainingSpot(
      {
        street: 'flop',
        potType: 'srp',
        position: 'oop',
        stackDepth: 25,
        texture: 'monotone',
      },
      987654,
    );

    expect(spot.category).toBe('flop');
    expect(spot.state.buttonSeat).toBe(1); // Hero is BB (OOP)
    expect(spot.state.startingStacks[0]).toBe(50); // 25bb * 2
    expect(analyzeBoard(spot.state.board).monotone).toBe(true);
    expect(spot.tags).toContain('Monotone');
  });
});
