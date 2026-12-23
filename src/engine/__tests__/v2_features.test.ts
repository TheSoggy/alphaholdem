import { describe, expect, it } from 'vitest';
import { parseCard } from '../cards';
import { parseImportedHands, SAMPLE_POKERSTARS_HAND } from '../handImport';
import {
  applyMultiAction,
  assignPositionLabels,
  chooseMultiwayBotAction,
  createMultiHand,
  generateSixMaxSpot,
  SIX_MAX_AI_ROSTER,
} from '../multiway';
import { solvePostflopSubgame } from '../subgameCfr';
import { decodeHandFromShareParam, encodeHandToShareParam } from '../../utils/handShare';

describe('6-Max Multiway Engine & Side-Pot Resolution', () => {
  it('assigns clockwise 6-Max position labels properly', () => {
    const labels = assignPositionLabels(6, 2);
    expect(labels[2]).toBe('BTN');
    expect(labels[3]).toBe('SB');
    expect(labels[4]).toBe('BB');
    expect(labels[5]).toBe('UTG');
    expect(labels[0]).toBe('HJ');
    expect(labels[1]).toBe('CO');
  });

  it('plays a complete 6-Max hand across all 5 AI personas while conserving total chips', () => {
    let state = createMultiHand({
      handNumber: 1,
      smallBlind: 1,
      bigBlind: 2,
      buttonSeat: 0,
      players: [
        { name: 'Hero', persona: 'gto', stack: 200 },
        ...SIX_MAX_AI_ROSTER.map((r) => ({ name: r.name, persona: r.persona, stack: 200 })),
      ],
    });

    const initialTotal = state.players.reduce((a, p) => a + p.stack + p.handBet, 0);
    let guard = 0;
    while (!state.result && state.toAct !== null && guard++ < 80) {
      const act = chooseMultiwayBotAction(state);
      state = applyMultiAction(state, act);
    }

    expect(state.result).not.toBeNull();
    const finalTotal = state.players.reduce((a, p) => a + p.stack, 0);
    expect(finalTotal).toBeCloseTo(initialTotal, 2);
  });

  it('resolves multi-way all-in side pots accurately with unequal stacks', () => {
    let state = createMultiHand({
      handNumber: 2,
      smallBlind: 1,
      bigBlind: 2,
      buttonSeat: 0,
      players: [
        { name: 'Short', persona: 'human', stack: 40 },
        { name: 'Mid', persona: 'human', stack: 100 },
        { name: 'Deep', persona: 'human', stack: 200 },
      ],
    });
    // Everyone goes all-in preflop
    while (!state.result && state.toAct !== null) {
      state = applyMultiAction(state, { type: 'all_in' });
    }
    expect(state.result).not.toBeNull();
    expect(state.result!.reason).toBe('showdown');
    const totalAfter = state.players.reduce((a, p) => a + p.stack, 0);
    expect(totalAfter).toBeCloseTo(340, 2);
  });

  it('generates valid 6-Max multiway training spots', () => {
    const spot = generateSixMaxSpot(424242);
    expect(spot.state.players.length).toBe(6);
    expect(spot.options.length).toBeGreaterThanOrEqual(2);
    expect(spot.options.some((o) => o.isBest)).toBe(true);
  });
});

describe('Game-Tree Narrowing, Custom Villain Range, & Shareable Hand Links', () => {
  it('returns Bayes-updated heroNextRanges and respects customVillainRange override', () => {
    const tightVil: Record<string, number> = { AA: 1, KK: 1, QQ: 1, AKs: 1, AKo: 1 };
    const wideVil: Record<string, number> = {
      '72o': 1,
      '83o': 1,
      '94o': 1,
      '62o': 1,
      '73o': 1,
      '82o': 1,
    };

    const vsTight = solvePostflopSubgame({
      heroCards: [parseCard('Ah'), parseCard('Qh')],
      board: [parseCard('Qd'), parseCard('8c'), parseCard('3s')],
      heroIsBtn: true,
      effStackBB: 100,
      potBB: 10,
      facingBetBB: 0,
      customVillainRange: tightVil,
      iterations: 90,
    });
    const vsWide = solvePostflopSubgame({
      heroCards: [parseCard('Ah'), parseCard('Qh')],
      board: [parseCard('Qd'), parseCard('8c'), parseCard('3s')],
      heroIsBtn: true,
      effStackBB: 100,
      potBB: 10,
      facingBetBB: 0,
      customVillainRange: wideVil,
      iterations: 90,
    });

    expect(vsTight.heroNextRanges.length).toBe(vsTight.actionLabels.length);
    expect(vsTight.actionSizesBB.length).toBe(vsTight.actionLabels.length);
    expect(vsWide.heroRangeEquityPct).toBeGreaterThan(vsTight.heroRangeEquityPct + 20);
  });

  it('round-trips a SavedHand through compact ?hand= URL encoding', () => {
    const imported = parseImportedHands(SAMPLE_POKERSTARS_HAND).hands[0];
    const token = encodeHandToShareParam(imported);
    expect(token.length).toBeGreaterThan(20);
    const decoded = decodeHandFromShareParam(token);
    expect(decoded).not.toBeNull();
    expect(decoded!.handNumber).toBe(imported.handNumber);
    expect(decoded!.board).toEqual(imported.board);
    expect(decoded!.holeCards[decoded!.heroSeat]).toEqual(imported.holeCards[imported.heroSeat]);
  });
});
