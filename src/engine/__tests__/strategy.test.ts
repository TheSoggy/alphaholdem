import { describe, expect, it } from 'vitest';
import { createRng, parseCards } from '../cards';
import { chooseBotAction } from '../ai';
import { analyzeSpot, auditPlayerAction } from '../coach';
import {
  analyzeBoard,
  analyzeHandContext,
  computeEquityVsRange,
  computeHandVsHandEquity,
} from '../equity';
import { applyAction, createHand, DEFAULT_CASH_CONFIG } from '../game';
import {
  getMultiSeatRange,
  getPositionsForSeats,
  getPreflopStrategy,
  getSpotSummaryFreqs,
} from '../ranges';
import { generateTrainingSpot } from '../spots';

describe('preflop ranges', () => {
  it('opens wide on BTN at 100bb and mixes limps heavily at 25bb', () => {
    const btn100 = getSpotSummaryFreqs('btn_open', 100);
    expect(btn100.raisePct).toBeGreaterThan(60);
    expect(btn100.foldPct).toBeLessThan(30);

    const btn25 = getSpotSummaryFreqs('btn_open', 25);
    expect(btn25.callPct).toBeGreaterThan(30); // Heavy limp mix at 25bb

    const aa = getPreflopStrategy('btn_open', 100, 'AA');
    expect(aa.raise).toBe(1);
    const trash = getPreflopStrategy('btn_open', 100, '72o');
    expect(trash.fold).toBeGreaterThan(0.8);
  });

  it('lists exact positions for 2-max through 9-max and scales RFI/defense monotonically', () => {
    expect(getPositionsForSeats(2)).toEqual(['BTN', 'BB']);
    expect(getPositionsForSeats(6)).toEqual(['UTG', 'HJ', 'CO', 'BTN', 'SB', 'BB']);
    expect(getPositionsForSeats(9)).toEqual([
      'UTG',
      'UTG+1',
      'UTG+2',
      'LJ',
      'HJ',
      'CO',
      'BTN',
      'SB',
      'BB',
    ]);

    const utg9 = getMultiSeatRange({ seats: 9, heroPos: 'UTG', scenario: 'rfi', depth: 100 });
    const utg6 = getMultiSeatRange({ seats: 6, heroPos: 'UTG', scenario: 'rfi', depth: 100 });
    const co6 = getMultiSeatRange({ seats: 6, heroPos: 'CO', scenario: 'rfi', depth: 100 });
    const btn6 = getMultiSeatRange({ seats: 6, heroPos: 'BTN', scenario: 'rfi', depth: 100 });
    const btn2 = getMultiSeatRange({ seats: 2, heroPos: 'BTN', scenario: 'rfi', depth: 100 });

    expect(utg9.summary.raisePct).toBeLessThan(utg6.summary.raisePct);
    expect(utg6.summary.raisePct).toBeLessThan(co6.summary.raisePct);
    expect(co6.summary.raisePct).toBeLessThan(btn6.summary.raisePct);
    expect(btn6.summary.raisePct).toBeLessThan(btn2.summary.raisePct);

    const bbVsUtg = getMultiSeatRange({
      seats: 6,
      heroPos: 'BB',
      scenario: 'vs_open',
      openerPos: 'UTG',
      depth: 100,
    });
    const bbVsBtn = getMultiSeatRange({
      seats: 6,
      heroPos: 'BB',
      scenario: 'vs_open',
      openerPos: 'BTN',
      depth: 100,
    });
    expect(bbVsUtg.summary.foldPct).toBeGreaterThan(bbVsBtn.summary.foldPct);
  });
});

describe('equity and board analysis', () => {
  it('computes accurate AA vs KK preflop equity (~82%)', () => {
    const rng = createRng(123);
    const [aaEq, kkEq] = computeHandVsHandEquity(
      parseCards('As Ah') as [number, number],
      parseCards('Ks Kh') as [number, number],
      [],
      1500,
      rng,
    );
    expect(aaEq).toBeGreaterThan(0.76);
    expect(aaEq).toBeLessThan(0.88);
    expect(aaEq + kkEq).toBeCloseTo(1, 5);
  });

  it('detects board texture and flush/combo draws', () => {
    const board = parseCards('Kh 9h 4h');
    const tex = analyzeBoard(board);
    expect(tex.monotone).toBe(true);
    expect(tex.flushPossible).toBe(true);

    const ctx = analyzeHandContext(
      parseCards('Ah Jd') as [number, number],
      parseCards('Kh 9h 2c'),
    );
    expect(ctx.hasFlushBlocker).toBe(false); // Only 2 hearts on board
    const ctx2 = analyzeHandContext(
      parseCards('Ah Ts') as [number, number],
      parseCards('Kh 9h 2h'),
    );
    expect(ctx2.hasFlushBlocker).toBe(true);

    const combo = analyzeHandContext(
      parseCards('Jh Th') as [number, number],
      parseCards('9h 8h 2c'),
    );
    expect(combo.drawType).toBe('combo_draw');

    const eq = computeEquityVsRange(
      parseCards('As Ah') as [number, number],
      parseCards('7c 4d 2s'),
      { KK: 1, QQ: 1, AKs: 1 },
      400,
      createRng(7),
    );
    expect(eq.equity).toBeGreaterThan(0.75);

    // Exact river enumeration + deterministic flop seeding: repeated calls must be identical
    const river1 = computeEquityVsRange(
      parseCards('Jc Th') as [number, number],
      parseCards('Jd Qd 2d 2h 5c'),
      { QKs: 1, KQs: 1, AQo: 1, AJo: 1, T9s: 1, '87s': 1 },
    );
    const river2 = computeEquityVsRange(
      parseCards('Jc Th') as [number, number],
      parseCards('Jd Qd 2d 2h 5c'),
      { QKs: 1, KQs: 1, AQo: 1, AJo: 1, T9s: 1, '87s': 1 },
    );
    expect(river1.equity).toBe(river2.equity);

    const flop1 = computeEquityVsRange(
      parseCards('As Kh') as [number, number],
      parseCards('Kd 9h 4h'),
      { QQ: 1, JJ: 1, KQs: 1, AJs: 1, T9s: 1 },
    );
    const flop2 = computeEquityVsRange(
      parseCards('As Kh') as [number, number],
      parseCards('Kd 9h 4h'),
      { QQ: 1, JJ: 1, KQs: 1, AJs: 1, T9s: 1 },
    );
    expect(flop1.equity).toBe(flop2.equity);
  });
});

describe('AI, Coach, and Spot Trainer', () => {
  it('plays full bot-vs-bot games cleanly without illegal moves', () => {
    const rng = createRng(2026);
    for (let h = 1; h <= 15; h++) {
      let state = createHand({
        handNumber: h,
        config: DEFAULT_CASH_CONFIG,
        buttonSeat: (h % 2) as 0 | 1,
        stacks: [200, 200],
        names: ['Shark', 'LAG'],
        rng,
      });
      let guard = 0;
      while (!state.result && guard++ < 40) {
        const diff = state.toAct === 0 ? 'gto' : 'maniac';
        const act = chooseBotAction(state, diff, rng);
        state = applyAction(state, act);
      }
      expect(state.result).not.toBeNull();
    }
  });

  it('produces coherent Coach EV analysis and Spot Trainer drills', () => {
    const spot = generateTrainingSpot('flop', 555);
    expect(spot.category).toBe('flop');
    expect(spot.analysis.candidates.length).toBeGreaterThanOrEqual(2);
    expect(spot.analysis.equityPct).toBeGreaterThanOrEqual(0);
    expect(spot.analysis.equityPct).toBeLessThanOrEqual(100);

    const audit = auditPlayerAction(spot.analysis, {
      type: spot.analysis.recommended.action.type,
      streetTotal: spot.analysis.recommended.action.amount,
    });
    expect(audit.grade).toBe('Best');
    expect(audit.evLossBB).toBe(0);

    // Direct spot analysis check
    const s = createHand({
      handNumber: 1,
      config: DEFAULT_CASH_CONFIG,
      buttonSeat: 0,
      stacks: [200, 200],
      names: ['Hero', 'Bot'],
      rng: createRng(10),
    });
    const res = analyzeSpot(s, 0, { iterations: 200 });
    expect(res).not.toBeNull();
    expect(res!.candidates.length).toBeGreaterThanOrEqual(2);
  });
});
