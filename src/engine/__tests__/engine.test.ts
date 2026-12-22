import { describe, expect, it } from 'vitest';
import {
  ALL_HAND_CLASSES,
  cardToString,
  createRng,
  expandHandClass,
  handClassOf,
  parseCard,
  parseCards,
} from '../cards';
import { evaluateCardsFast, evaluateHand } from '../evaluator';
import {
  applyAction,
  createHand,
  DEFAULT_CASH_CONFIG,
  DEFAULT_SNG_CONFIG,
  getLegalActions,
  replayHandToAction,
} from '../game';

describe('cards utilities', () => {
  it('parses and formats cards accurately', () => {
    const as = parseCard('As');
    const tc = parseCard('Tc');
    expect(cardToString(as)).toBe('As');
    expect(cardToString(tc)).toBe('Tc');
    expect(handClassOf(parseCard('Ah'), parseCard('Kh'))).toBe('AKs');
    expect(handClassOf(parseCard('Kd'), parseCard('As'))).toBe('AKo');
    expect(handClassOf(parseCard('9c'), parseCard('9d'))).toBe('99');
  });

  it('expands all 169 hand classes into 1326 unique combos', () => {
    expect(ALL_HAND_CLASSES.length).toBe(169);
    let total = 0;
    for (const hc of ALL_HAND_CLASSES) {
      total += expandHandClass(hc).length;
    }
    expect(total).toBe(1326);
  });
});

describe('7-card Holdem evaluator', () => {
  it('ranks every hand category in strict monotonic order', () => {
    const hands = [
      'As Kd Qc Jh 9s 4d 2c', // High card
      'As Ad Kc Qh 9s 4d 2c', // One pair
      'As Ad Kc Kh 9s 4d 2c', // Two pair
      'As Ad Ac Qh 9s 4d 2c', // Trips
      'As 2d 3c 4h 5s 9d Kc', // Wheel straight (5-high)
      'Ts Jd Qc Kh As 4d 2c', // Broadway straight
      '2h 5h 7h 9h Kh Ad 3c', // Flush
      'Ks Kd Kc 9h 9s 4d 2c', // Full house
      'Js Jd Jc Jh As 4d 2c', // Quads
      '5s 6s 7s 8s 9s Ad Kc', // Straight flush
      'Ts Js Qs Ks As 2d 3c', // Royal flush
    ];

    const scores = hands.map((h) => {
      const cards = parseCards(h);
      const fast = evaluateCardsFast(cards);
      const full = evaluateHand(cards);
      expect(fast).toBe(full.score);
      expect(full.bestFive.length).toBe(5);
      return fast;
    });

    for (let i = 1; i < scores.length; i++) {
      expect(scores[i]).toBeGreaterThan(scores[i - 1]);
    }
  });

  it('breaks ties properly on kickers and trips-plus-trips full houses', () => {
    const fh1 = evaluateHand(parseCards('As Ad Ac Ks Kd Kc 2h'));
    const fh2 = evaluateHand(parseCards('As Ad Ac Qs Qd 7c 2h'));
    expect(fh1.categoryName).toBe('Full House');
    expect(fh1.score).toBeGreaterThan(fh2.score);

    const k1 = evaluateHand(parseCards('As Ad Kc Qh Js 4d 2c'));
    const k2 = evaluateHand(parseCards('As Ad Kc Qh Ts 4d 2c'));
    expect(k1.score).toBeGreaterThan(k2.score);

    // Wheel straight flush < 6-high straight flush
    const wheelSF = evaluateHand(parseCards('As 2s 3s 4s 5s Kd Qc'));
    const sixSF = evaluateHand(parseCards('2s 3s 4s 5s 6s Kd Qc'));
    expect(wheelSF.categoryName).toBe('Straight Flush');
    expect(sixSF.score).toBeGreaterThan(wheelSF.score);
  });
});

describe('HUNL game engine', () => {
  it('enforces HU turn order: BTN/SB acts first preflop, BB acts first postflop', () => {
    const rng = createRng(42);
    let state = createHand({
      handNumber: 1,
      config: DEFAULT_CASH_CONFIG,
      buttonSeat: 0,
      stacks: [200, 200],
      names: ['Hero', 'Bot'],
      rng,
    });

    expect(state.street).toBe('preflop');
    expect(state.toAct).toBe(0); // BTN = SB acts first preflop
    expect(state.players[0].streetBet).toBe(1);
    expect(state.players[1].streetBet).toBe(2);
    expect(state.pot).toBe(3);

    // SB limps (calls 1) -> BB gets option to check or raise
    state = applyAction(state, { type: 'call' });
    expect(state.street).toBe('preflop');
    expect(state.toAct).toBe(1);
    const bbLegal = getLegalActions(state, 1);
    expect(bbLegal.canCheck).toBe(true);
    expect(bbLegal.canRaise).toBe(true);

    // BB checks -> Flop dealt, BB (seat 1) acts first postflop!
    state = applyAction(state, { type: 'check' });
    expect(state.street).toBe('flop');
    expect(state.board.length).toBe(3);
    expect(state.toAct).toBe(1);
  });

  it('conserves chips strictly across folds, all-ins, uncalled refunds, and split pots', () => {
    const rng = createRng(1337);
    let stacks: [number, number] = [200, 200];

    for (let h = 1; h <= 40; h++) {
      const startTotal = stacks[0] + stacks[1];
      let state = createHand({
        handNumber: h,
        config: { ...DEFAULT_CASH_CONFIG, autoTopUp: false },
        buttonSeat: (h % 2) as 0 | 1,
        stacks,
        names: ['P0', 'P1'],
        rng,
      });

      let guard = 0;
      while (!state.result && guard++ < 50) {
        const legal = getLegalActions(state);
        const r = rng();
        if (legal.canFold && r < 0.15) {
          state = applyAction(state, { type: 'fold' });
        } else if (legal.canCheck && r < 0.55) {
          state = applyAction(state, { type: 'check' });
        } else if (legal.canCall && r < 0.65) {
          state = applyAction(state, { type: 'call' });
        } else if (legal.canBet || legal.canRaise) {
          const amt =
            r > 0.92
              ? legal.maxRaiseTo
              : Math.round(
                  legal.minRaiseTo + (legal.maxRaiseTo - legal.minRaiseTo) * (rng() * 0.4),
                );
          state = applyAction(state, {
            type: legal.canBet ? 'bet' : 'raise',
            amount: amt,
          });
        } else if (legal.canCall) {
          state = applyAction(state, { type: 'call' });
        } else {
          state = applyAction(state, { type: 'check' });
        }
      }

      expect(state.result).not.toBeNull();
      const endTotal = state.players[0].stack + state.players[1].stack;
      expect(endTotal).toBeCloseTo(startTotal, 5);
      expect(state.result!.netChips[0] + state.result!.netChips[1]).toBeCloseTo(0, 5);

      stacks = [state.players[0].stack, state.players[1].stack];
      if (stacks[0] < 4 || stacks[1] < 4) stacks = [200, 200];
    }
  });

  it('handles short all-in non-reopening rule correctly', () => {
    let state = createHand({
      handNumber: 1,
      config: { ...DEFAULT_CASH_CONFIG, autoTopUp: false },
      buttonSeat: 0,
      stacks: [200, 14], // BB only has 14 chips total
      names: ['Hero', 'Shorty'],
      rng: createRng(7),
    });

    // Hero raises to 10 (increment = 8, so full min re-raise would be 18)
    state = applyAction(state, { type: 'raise', amount: 10 });
    expect(state.toAct).toBe(1);

    // Shorty shoves all-in to 14 (increment = 4 < 8 -> short all-in!)
    state = applyAction(state, { type: 'all_in' });
    expect(state.toAct).toBe(0);
    const heroLegal = getLegalActions(state, 0);
    expect(heroLegal.canCall).toBe(true);
    expect(heroLegal.callAmount).toBe(4);
    expect(heroLegal.canRaise).toBe(false); // Cannot reopen!
  });

  it('escalates SNG blinds and replays saved hands identically', () => {
    let state = createHand({
      handNumber: 9, // Level 2 in SNG (sngHandsPerLevel = 8)
      config: DEFAULT_SNG_CONFIG,
      buttonSeat: 0,
      stacks: [100, 100],
      names: ['Hero', 'Bot'],
      rng: createRng(99),
    });
    expect(state.bigBlind).toBe(3);

    const holeCards: [[number, number], [number, number]] = [
      state.players[0].holeCards!,
      state.players[1].holeCards!,
    ];

    state = applyAction(state, { type: 'raise', amount: 7 });
    state = applyAction(state, { type: 'call' });
    state = applyAction(state, { type: 'check' });
    state = applyAction(state, { type: 'bet', amount: 5 });
    state = applyAction(state, { type: 'call' });

    const replayed = replayHandToAction(
      {
        handNumber: state.handNumber,
        smallBlind: state.smallBlind,
        bigBlind: state.bigBlind,
        buttonSeat: state.buttonSeat,
        startingStacks: state.startingStacks,
        holeCards,
        board: state.board,
        actions: state.actions,
      },
      5,
    );
    expect(replayed.street).toBe(state.street);
    expect(replayed.pot).toBe(state.pot);
    expect(replayed.board).toEqual(state.board);
  });
});
