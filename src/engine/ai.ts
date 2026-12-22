import { handClassOf } from './cards';
import {
  analyzeBoard,
  analyzeHandContext,
  computeEquityVsRange,
  estimateVillainRange,
} from './equity';
import { getLegalActions, otherSeat, roundChips } from './game';
import { closestStackDepth, getPreflopStrategy } from './ranges';
import type { PreflopSpotId } from './ranges';
import type { BotDifficulty, HandState, PlayerAction } from './types';

function clampBet(target: number, min: number, max: number): number {
  return roundChips(Math.max(min, Math.min(max, target)));
}

function detectPreflopSpot(state: HandState, seat: 0 | 1): PreflopSpotId {
  const isBtn = seat === state.buttonSeat;
  const preActions = state.actions.filter(
    (a) => a.street === 'preflop' && a.type !== 'post_sb' && a.type !== 'post_bb',
  );
  const raises = preActions.filter(
    (a) => a.type === 'raise' || a.type === 'bet' || a.type === 'all_in',
  ).length;

  if (raises === 0) {
    return isBtn ? 'btn_open' : 'bb_vs_limp';
  }
  if (raises === 1) {
    return isBtn ? 'btn_open' : 'bb_vs_open';
  }
  if (raises === 2) {
    return isBtn ? 'btn_vs_3bet' : 'bb_vs_open';
  }
  return isBtn ? 'btn_vs_3bet' : 'bb_vs_4bet';
}

function choosePreflopAction(
  state: HandState,
  difficulty: BotDifficulty,
  rng: () => number,
): PlayerAction {
  const seat = state.toAct!;
  const p = state.players[seat];
  const opp = state.players[otherSeat(seat)];
  const legal = getLegalActions(state, seat);
  const hole = p.holeCards!;
  const hc = handClassOf(hole[0], hole[1]);
  const effBB = Math.min(p.stack + p.handBet, opp.stack + opp.handBet) / state.bigBlind;
  const depth = closestStackDepth(effBB);
  const spot = detectPreflopSpot(state, seat);
  const strat = getPreflopStrategy(spot, depth, hc);

  // Adjust frequencies by bot persona
  let rFreq = strat.raise;
  let cFreq = strat.call;
  let fFreq = strat.fold;

  if (difficulty === 'reg') {
    // Slightly tighter, slightly less 3B/4B bluffing
    rFreq *= 0.85;
    if (spot !== 'bb_vs_limp') fFreq += 0.08;
  } else if (difficulty === 'lag') {
    // Wider opens, more 3-bets & pressure
    rFreq = Math.min(0.98, rFreq * 1.32 + 0.08);
    fFreq *= 0.65;
  }

  // Normalize
  const total = rFreq + cFreq + fFreq || 1;
  rFreq /= total;
  cFreq /= total;

  // Adjust vs oversized bets (e.g., if facing huge shove preflop)
  const toCallBB = legal.callAmount / state.bigBlind;
  if (toCallBB >= 14 && spot === 'bb_vs_open') {
    // Facing a big shove/overbet: tighten calling range using btn_vs_3bet / bb_vs_4bet threshold
    const tightStrat = getPreflopStrategy('bb_vs_4bet', depth, hc);
    rFreq = tightStrat.raise;
    cFreq = tightStrat.call;
  }

  const roll = rng();

  if (roll < rFreq && (legal.canBet || legal.canRaise)) {
    // Pick realistic HUNL preflop sizing
    let targetTotal: number;
    if (effBB <= 15 && spot !== 'btn_open') {
      targetTotal = legal.maxRaiseTo;
    } else if (spot === 'btn_open') {
      const mult = effBB <= 30 ? 2.1 : difficulty === 'lag' ? 2.75 : 2.5;
      targetTotal = roundChips(state.bigBlind * mult);
    } else if (spot === 'bb_vs_limp') {
      targetTotal = roundChips(state.bigBlind * 3.5);
    } else if (spot === 'bb_vs_open') {
      targetTotal = roundChips(state.currentBet * (effBB <= 35 ? 3.2 : 3.8));
    } else if (spot === 'btn_vs_3bet') {
      targetTotal = effBB <= 45 ? legal.maxRaiseTo : roundChips(state.currentBet * 2.35);
    } else {
      targetTotal = legal.maxRaiseTo;
    }

    // If raise commits > 45% of remaining effective stack, just jam
    const effStack = Math.min(p.stack + p.streetBet, opp.stack + opp.streetBet);
    if (targetTotal >= effStack * 0.48) {
      return { type: 'all_in', amount: legal.maxRaiseTo };
    }

    const clamped = clampBet(targetTotal, legal.minRaiseTo, legal.maxRaiseTo);
    return {
      type: clamped >= legal.maxRaiseTo ? 'all_in' : 'raise',
      amount: clamped,
    };
  }

  if (roll < rFreq + cFreq) {
    if (legal.canCheck) return { type: 'check' };
    if (legal.canCall) return { type: 'call' };
  }

  if (legal.canCheck) return { type: 'check' };
  if (legal.canFold) return { type: 'fold' };
  return { type: 'call' };
}

export function chooseBotAction(
  state: HandState,
  difficulty: BotDifficulty = 'shark',
  rng: () => number = Math.random,
): PlayerAction {
  const seat = state.toAct;
  if (seat === null || state.result) {
    throw new Error('No legal bot turn');
  }

  if (state.street === 'preflop') {
    return choosePreflopAction(state, difficulty, rng);
  }

  const oppSeat = otherSeat(seat);
  const p = state.players[seat];
  const opp = state.players[oppSeat];
  const legal = getLegalActions(state, seat);
  const hole = p.holeCards!;

  const boardTex = analyzeBoard(state.board);
  const handCtx = analyzeHandContext(hole, state.board);
  const villainRange = estimateVillainRange(state, oppSeat);
  const iters = difficulty === 'shark' ? 420 : 240;
  const eqRes = computeEquityVsRange(hole, state.board, villainRange, iters, rng);
  const eq = eqRes.equity;

  const effStack = Math.min(p.stack, opp.stack);
  const pot = state.pot;
  const spr = effStack / Math.max(1, pot);
  const isIP = seat === state.buttonSeat;
  const street = state.street;

  const aggBias = difficulty === 'lag' ? 0.14 : difficulty === 'reg' ? -0.06 : 0;

  // CASE A: Checked to us (can check or bet)
  if (legal.canCheck) {
    if (!legal.canBet) return { type: 'check' };

    // Decide bet vs check probability using equity, texture, draw/blocker profile & IP advantage
    let betProb = 0;
    let sizeFrac = 0.5;

    if (street === 'river') {
      // Polarized river strategy: bet value (eq >= 0.64) + thin value (0.58 IP) + blocker bluffs (eq < 0.25)
      if (eq >= 0.78) {
        betProb = 0.92;
        sizeFrac = rng() < 0.4 ? 1.15 : 0.75; // Mix overbet & 75% pot
      } else if (eq >= 0.63) {
        betProb = 0.72;
        sizeFrac = 0.55;
      } else if (eq >= 0.54 && isIP) {
        betProb = 0.42;
        sizeFrac = 0.35;
      } else if (eq < 0.26) {
        // River bluff frequency tuned to ~30% of betting range, heavily favoring flush/nut blockers
        const blockerBonus = handCtx.hasFlushBlocker ? 0.24 : handCtx.hasNutBlocker ? 0.12 : 0;
        betProb = Math.max(0, 0.16 + blockerBonus + aggBias);
        sizeFrac = rng() < 0.45 ? 1.0 : 0.66;
      } else {
        // Medium showdown value: check back / bluff-catch
        betProb = 0.08;
        sizeFrac = 0.33;
      }
    } else {
      // Flop / Turn strategy
      const isDry = boardTex.wetness < 0.36;
      if (handCtx.madeTier === 'monster') {
        // Mostly bet, occasional slowplay on bone-dry boards
        betProb = isDry && street === 'flop' ? 0.72 : 0.9;
        sizeFrac = isDry ? 0.35 : 0.72;
      } else if (handCtx.madeTier === 'strong_pair' || eq >= 0.66) {
        betProb = 0.8 + aggBias * 0.5;
        sizeFrac = isDry ? 0.38 : 0.66;
      } else if (handCtx.drawType === 'combo_draw' || handCtx.drawType === 'nut_flush_draw') {
        betProb = 0.78 + aggBias;
        sizeFrac = 0.7;
      } else if (handCtx.drawType === 'flush_draw' || handCtx.drawType === 'oesd') {
        betProb = 0.62 + aggBias;
        sizeFrac = 0.62;
      } else if (handCtx.madeTier === 'medium_pair') {
        // Mix small c-bet / check for pot control
        betProb = isIP && isDry && street === 'flop' ? 0.48 : 0.22;
        sizeFrac = 0.33;
      } else if (handCtx.drawType === 'gutshot' || handCtx.drawType === 'overcards') {
        betProb = (isIP ? 0.42 : 0.26) + aggBias;
        sizeFrac = isDry ? 0.33 : 0.55;
      } else {
        // Pure air c-bet on dry boards IP or occasional stab
        betProb = (isIP && isDry && street === 'flop' ? 0.44 : 0.14) + aggBias;
        sizeFrac = isDry ? 0.33 : 0.55;
      }
    }

    if (rng() < Math.max(0, Math.min(0.96, betProb))) {
      let target = roundChips(pot * sizeFrac);
      // Geometric jam if SPR is low and we're betting big
      if (spr <= 0.85 && target >= effStack * 0.55) {
        return { type: 'all_in', amount: legal.maxRaiseTo };
      }
      target = clampBet(target, legal.minRaiseTo, legal.maxRaiseTo);
      return {
        type: target >= legal.maxRaiseTo ? 'all_in' : 'bet',
        amount: target,
      };
    }

    return { type: 'check' };
  }

  // CASE B: Facing a bet or raise
  const toCall = legal.callAmount;
  const potOdds = toCall / Math.max(1, pot + toCall);
  // Realization discount when OOP on earlier streets with marginal hands
  const realizationAdj = street === 'river' ? 0 : isIP ? 0.02 : -0.03;
  const effectiveEq = eq + realizationAdj;

  // Check if raising (value raise or semi-bluff check-raise) makes sense
  if (legal.canRaise) {
    let raiseProb = 0;
    if (handCtx.madeTier === 'monster' && eq >= 0.74) {
      raiseProb = street === 'river' ? 0.82 : 0.65;
    } else if (
      street !== 'river' &&
      (handCtx.drawType === 'combo_draw' || handCtx.drawType === 'nut_flush_draw')
    ) {
      raiseProb = 0.42 + aggBias;
    } else if (
      street === 'flop' &&
      (handCtx.drawType === 'oesd' || handCtx.drawType === 'flush_draw')
    ) {
      raiseProb = 0.24 + aggBias;
    } else if (street === 'river' && eq < 0.2 && handCtx.hasFlushBlocker) {
      // Rare polarized river check-raise bluff with nut blocker
      raiseProb = 0.12 + aggBias * 0.6;
    }

    if (rng() < Math.max(0, Math.min(0.92, raiseProb))) {
      const raiseTarget = roundChips(state.currentBet * 2.75 + pot * 0.22);
      if (raiseTarget >= legal.maxRaiseTo * 0.68) {
        return { type: 'all_in', amount: legal.maxRaiseTo };
      }
      const clamped = clampBet(raiseTarget, legal.minRaiseTo, legal.maxRaiseTo);
      return {
        type: clamped >= legal.maxRaiseTo ? 'all_in' : 'raise',
        amount: clamped,
      };
    }
  }

  // Call vs Fold decision using pot odds + implied odds + blocker bluff-catching
  const impliedBonus =
    street !== 'river' && handCtx.drawOuts >= 8
      ? 0.06
      : street !== 'river' && handCtx.drawOuts >= 4
        ? 0.03
        : 0;
  const blockerCallBonus = street === 'river' && handCtx.hasFlushBlocker ? 0.035 : 0;
  const callThreshold = potOdds - impliedBonus - blockerCallBonus - (difficulty === 'lag' ? 0.03 : 0);

  if (effectiveEq >= callThreshold + 0.04) {
    return { type: 'call' };
  }
  if (effectiveEq >= callThreshold - 0.04) {
    // Mixed indifference zone (GTO bluff-catcher frequency)
    const callProb = Math.max(0.15, Math.min(0.85, 0.5 + (effectiveEq - callThreshold) * 8));
    if (rng() < callProb) return { type: 'call' };
  }

  return { type: 'fold' };
}
