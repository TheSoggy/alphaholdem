import { handClassOf } from './cards';
import {
  analyzeBoard,
  analyzeHandContext,
  computeEquityVsRange,
  estimateVillainRange,
} from './equity';
import {
  applyBotPersonaBias,
  applyExploitativeAdjustment,
  createEmptyOpponentProfile,
} from './exploiter';
import type { OpponentProfile } from './exploiter';
import { computeAbstractActions, encodeFeatures, NUM_ACTIONS } from './features';
import { getLegalActions, otherSeat, roundChips } from './game';
import { evalModel, getLoadedModel } from './nn';
import { closestStackDepth, getPreflopFacingJamStrategy, getPreflopStrategy } from './ranges';
import type { PreflopSpotId } from './ranges';
import type { BotDifficulty, HandState, PlayerAction } from './types';

function clampBet(target: number, min: number, max: number): number {
  return roundChips(Math.max(min, Math.min(max, target)));
}

function sampleIdx(probs: readonly number[], rng: () => number): number {
  const r = rng();
  let acc = 0;
  let last = 1;
  for (let i = 0; i < probs.length; i++) {
    if (probs[i] > 0) last = i;
    acc += probs[i];
    if (r <= acc) return i;
  }
  return last;
}

function detectPreflopSpot(state: HandState, seat: 0 | 1): PreflopSpotId {
  const isBtn = seat === state.buttonSeat;
  const preActions = state.actions.filter(
    (a) => a.street === 'preflop' && a.type !== 'post_sb' && a.type !== 'post_bb',
  );
  const raises = preActions.filter(
    (a) => a.type === 'raise' || a.type === 'bet' || a.type === 'all_in',
  ).length;

  if (raises === 0) return isBtn ? 'btn_open' : 'bb_vs_limp';
  if (raises === 1) return isBtn ? 'btn_open' : 'bb_vs_open';
  if (raises === 2) return isBtn ? 'btn_vs_3bet' : 'bb_vs_open';
  return isBtn ? 'btn_vs_3bet' : 'bb_vs_4bet';
}

function fallbackHeuristicAction(
  state: HandState,
  difficulty: BotDifficulty,
  rng: () => number,
): PlayerAction {
  const seat = state.toAct!;
  const oppSeat = otherSeat(seat);
  const p = state.players[seat];
  const opp = state.players[oppSeat];
  const legal = getLegalActions(state, seat);
  const hole = p.holeCards!;

  if (state.street === 'preflop') {
    const hc = handClassOf(hole[0], hole[1]);
    const effBB = Math.min(p.stack + p.handBet, opp.stack + opp.handBet) / state.bigBlind;
    const depth = closestStackDepth(effBB);
    const spot = detectPreflopSpot(state, seat);
    const strat = getPreflopStrategy(spot, depth, hc);

    let rFreq = strat.raise;
    let cFreq = strat.call;
    let fFreq = strat.fold;
    if (difficulty === 'nit') {
      rFreq *= 0.65;
      fFreq += 0.25;
    } else if (difficulty === 'station') {
      rFreq *= 0.45;
      cFreq += 0.4;
      fFreq *= 0.25;
    } else if (difficulty === 'maniac') {
      rFreq = Math.min(0.95, rFreq * 1.45 + 0.15);
      fFreq *= 0.45;
    }
    const tot = rFreq + cFreq + fFreq || 1;
    const roll = rng();
    if (roll < rFreq / tot && (legal.canBet || legal.canRaise)) {
      const target =
        spot === 'btn_open'
          ? roundChips(state.bigBlind * 2.5)
          : spot === 'bb_vs_open'
            ? roundChips(state.currentBet * 3.6)
            : roundChips(state.currentBet * 2.5);
      const clamped = clampBet(target, legal.minRaiseTo, legal.maxRaiseTo);
      return { type: clamped >= legal.maxRaiseTo ? 'all_in' : 'raise', amount: clamped };
    }
    if (roll < (rFreq + cFreq) / tot) {
      if (legal.canCheck) return { type: 'check' };
      if (legal.canCall) return { type: 'call' };
    }
    return legal.canCheck ? { type: 'check' } : legal.canFold ? { type: 'fold' } : { type: 'call' };
  }

  const boardTex = analyzeBoard(state.board);
  const handCtx = analyzeHandContext(hole, state.board);
  const villainRange = estimateVillainRange(state, oppSeat);
  const eq = computeEquityVsRange(hole, state.board, villainRange, 280, rng).equity;
  const pot = state.pot;
  const aggBias =
    difficulty === 'maniac' ? 0.22 : difficulty === 'nit' || difficulty === 'station' ? -0.14 : 0;

  if (legal.canCheck) {
    if (!legal.canBet) return { type: 'check' };
    const betProb =
      eq >= 0.65
        ? 0.82
        : handCtx.drawOuts >= 8
          ? 0.68 + aggBias
          : (boardTex.wetness < 0.35 ? 0.35 : 0.18) + aggBias;
    if (rng() < Math.max(0.05, Math.min(0.94, betProb))) {
      const clamped = clampBet(roundChips(pot * (eq >= 0.7 ? 0.7 : 0.42)), legal.minRaiseTo, legal.maxRaiseTo);
      return { type: clamped >= legal.maxRaiseTo ? 'all_in' : 'bet', amount: clamped };
    }
    return { type: 'check' };
  }

  const potOdds = legal.callAmount / Math.max(1, pot + legal.callAmount);
  const callBias = difficulty === 'station' ? 0.16 : difficulty === 'nit' ? -0.1 : 0;
  if (legal.canRaise && (eq >= 0.76 || (difficulty === 'maniac' && rng() < 0.25))) {
    const clamped = clampBet(roundChips(state.currentBet * 2.8), legal.minRaiseTo, legal.maxRaiseTo);
    return { type: clamped >= legal.maxRaiseTo ? 'all_in' : 'raise', amount: clamped };
  }
  if (eq + callBias >= potOdds) return { type: 'call' };
  return { type: 'fold' };
}

export interface BotDecisionOptions {
  difficulty?: BotDifficulty;
  heroProfile?: OpponentProfile;
  exploitStrength?: number;
  rng?: () => number;
}

/**
 * Primary HUNL AI decision engine:
 * - Uses loaded Int8 Deep-CFR Neural Network (`holdem_100bb.bin` or `holdem_25bb.bin`) when available.
 * - For `gto`: samples cleanly from the Neural GTO policy.
 * - For `adaptive`: applies KL-regularized Bayesian Exploitative Best-Response targeting the human's live leaks!
 * - For `nit` / `station` / `maniac`: applies authentic persona bias on top of the neural blueprint so users can practice exploiting them.
 */
export function chooseBotAction(
  state: HandState,
  difficultyOrOpts: BotDifficulty | BotDecisionOptions = 'gto',
  rngArg: () => number = Math.random,
): PlayerAction {
  const opts: BotDecisionOptions =
    typeof difficultyOrOpts === 'string'
      ? { difficulty: difficultyOrOpts, rng: rngArg }
      : difficultyOrOpts;
  const difficulty = opts.difficulty ?? 'gto';
  const rng = opts.rng ?? rngArg;

  const seat = state.toAct;
  if (seat === null || state.result) {
    throw new Error('No legal bot turn');
  }

  const effStartBB =
    Math.min(state.startingStacks[0], state.startingStacks[1]) / state.bigBlind;
  const model = getLoadedModel(effStartBB);

  if (!model) {
    return fallbackHeuristicAction(state, difficulty, rng);
  }

  const legal = getLegalActions(state, seat);
  const specs = computeAbstractActions(state, seat);
  const legalMask = specs.map((s) => s.legal);
  const features = encodeFeatures(state, seat, specs);
  const nnOut = evalModel(model, features, legalMask, 0.92);

  const potBB = Math.max(1, state.pot / state.bigBlind);
  const toCallBB = legal.callAmount / state.bigBlind;
  const foldBase = legalMask[0] ? nnOut.qValuesBB[0] : 0;
  const qValuesBB = nnOut.qValuesBB.map((q, a) => (legalMask[a] ? q - foldBase : 0));

  // Lightly anchor preflop neural probabilities with HUNL GTO chart prior (and jam-aware prior vs huge shoves)
  let probs = [...nnOut.probs];
  if (state.street === 'preflop' && state.players[seat].holeCards) {
    const hole = state.players[seat].holeCards!;
    const hc = handClassOf(hole[0], hole[1]);
    const depth = closestStackDepth(effStartBB);
    const facingAllIn = legal.canCall && !legal.canRaise;
    const isLargeJam =
      legal.canCall &&
      ((facingAllIn && toCallBB >= 10) || toCallBB >= Math.max(18, effStartBB * 0.45));

    const chart = isLargeJam
      ? getPreflopFacingJamStrategy(hc, toCallBB, potBB)
      : getPreflopStrategy(detectPreflopSpot(state, seat), depth, hc);
    const spot = detectPreflopSpot(state, seat);
    const prior = new Array<number>(NUM_ACTIONS).fill(0);
    if (legalMask[0]) prior[0] = chart.fold;
    if (legalMask[1]) prior[1] = chart.call;
    const aggIndices = [2, 3, 4, 5, 6].filter((a) => legalMask[a]);
    if (aggIndices.length > 0 && chart.raise > 0) {
      // Concentrate preflop raise prior on standard sizing slot (2 for open, 3/4 for 3B, 6 for short jam)
      const mainAgg =
        effStartBB <= 18 && legalMask[6]
          ? 6
          : spot === 'btn_open' && legalMask[2]
            ? 2
            : spot === 'bb_vs_open' && legalMask[3]
              ? 3
              : aggIndices[0];
      for (const idx of aggIndices) {
        prior[idx] = idx === mainAgg ? chart.raise * 0.8 : (chart.raise * 0.2) / aggIndices.length;
      }
    }
    const pSum = prior.reduce((a, b) => a + b, 0);
    if (pSum > 1e-6) {
      // When facing a huge deep preflop shove where chart says pure fold (0% call), don't let NN call trash
      const priorWeight = isLargeJam && toCallBB >= 25 ? 0.82 : 0.42;
      const nnWeight = 1 - priorWeight;
      for (let a = 0; a < NUM_ACTIONS; a++) {
        probs[a] = legalMask[a] ? nnWeight * nnOut.probs[a] + priorWeight * (prior[a] / pSum) : 0;
      }
      if (isLargeJam && legalMask[0] && legalMask[1] && chart.call <= 0.01) {
        probs[1] = 0;
        probs[0] = 1;
      }
    }
  }

  // On the river facing a bet, ground Call EV against exact range equity (exact enumeration <= 990 combos, ~0.5 ms)
  if (state.street === 'river' && legal.canCall && legalMask[1] && state.players[seat].holeCards) {
    const oppSeat = otherSeat(seat);
    const hole = state.players[seat].holeCards!;
    const villainRange = estimateVillainRange(state, oppSeat);
    const eq = computeEquityVsRange(hole, state.board, villainRange).equity;
    const exactCallEv = eq * (potBB + toCallBB) - toCallBB;
    qValuesBB[1] = 0.45 * qValuesBB[1] + 0.55 * exactCallEv;
    if (exactCallEv < -Math.max(1.5, potBB * 0.12)) {
      qValuesBB[1] = Math.min(qValuesBB[1], exactCallEv);
    }
  }

  // Coherent EV guardrail: damp/prune actions whose Q-value is massively worse than the best legal action
  // (preserves close mixed GTO frequencies while eliminating catastrophic -EV punts)
  let bestQ = -Infinity;
  for (let a = 0; a < NUM_ACTIONS; a++) {
    if (legalMask[a] && qValuesBB[a] > bestQ) bestQ = qValuesBB[a];
  }
  if (Number.isFinite(bestQ)) {
    const scale = Math.max(0.8, Math.min(8.0, potBB * 0.1));
    let pSum = 0;
    for (let a = 0; a < NUM_ACTIONS; a++) {
      if (!legalMask[a]) continue;
      const gap = bestQ - qValuesBB[a];
      if (gap > scale * 1.5) {
        const damp = Math.exp(-Math.min(18, (gap - scale * 1.5) / scale));
        probs[a] *= damp < 0.004 ? 0 : damp;
      }
      pSum += probs[a];
    }
    if (pSum > 1e-8) {
      for (let a = 0; a < NUM_ACTIONS; a++) probs[a] /= pSum;
    } else {
      let bestIdx = 0;
      for (let a = 0; a < NUM_ACTIONS; a++) {
        if (legalMask[a] && qValuesBB[a] >= bestQ - 1e-6) {
          bestIdx = a;
          break;
        }
      }
      probs = new Array<number>(NUM_ACTIONS).fill(0);
      probs[bestIdx] = 1;
    }
  }

  // Apply exploitative or archetype deviation layer
  if (difficulty === 'adaptive') {
    const profile = opts.heroProfile ?? createEmptyOpponentProfile();
    const exp = applyExploitativeAdjustment(
      state,
      seat,
      probs,
      qValuesBB,
      specs,
      profile,
      opts.exploitStrength ?? 1.0,
    );
    probs = exp.probs;
  } else if (difficulty === 'nit' || difficulty === 'station' || difficulty === 'maniac') {
    probs = applyBotPersonaBias(state, seat, probs, specs, difficulty);
  }

  const chosenIdx = sampleIdx(probs, rng);
  return specs[chosenIdx].action;
}
