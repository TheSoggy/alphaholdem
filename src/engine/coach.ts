import { ALL_HAND_CLASSES, expandHandClass, handClassOf } from './cards';
import {
  analyzeBoard,
  analyzeHandContext,
  computeEquityVsRange,
  estimateVillainRange,
} from './equity';
import { applyExploitativeAdjustment, posteriorRate } from './exploiter';
import type { OpponentProfile } from './exploiter';
import { computeAbstractActions, encodeFeatures, NUM_ACTIONS } from './features';
import { formatPotChips, getLegalActions, otherSeat, roundChips } from './game';
import { evalModel, getLoadedModel } from './nn';
import { closestStackDepth, getPreflopFacingJamStrategy, getPreflopStrategy } from './ranges';
import type { PreflopSpotId } from './ranges';
import type { ActionType, HandState, PlayerAction, SeatIndex } from './types';

export type CoachMode = 'gto' | 'exploitative';

export interface CoachCandidate {
  id: string;
  label: string;
  action: PlayerAction;
  evBB: number;
  freq: number; // 0..1 recommended frequency
  gtoFreq?: number;
  gtoEvBB?: number;
  isBest: boolean;
}

export interface CoachAnalysis {
  street: HandState['street'];
  heroSeat: SeatIndex;
  mode: CoachMode;
  engineSource: 'neural' | 'mc';
  modelTag: '25bb' | '50bb' | '100bb' | '200bb' | null;
  handClass: string;
  handLabel: string;
  equityPct: number;
  equitySamples: number;
  equityExact: boolean;
  potOddsPct: number;
  mdfPct: number;
  spr: number;
  boardTags: string[];
  drawLabel: string | null;
  exploitNotes: string[];
  candidates: CoachCandidate[];
  recommended: CoachCandidate;
  summary: string;
}

export type ActionGrade = 'Best' | 'Good' | 'Inaccuracy' | 'Mistake' | 'Blunder';

export interface ActionAudit {
  grade: ActionGrade;
  evLossBB: number;
  chosenLabel: string;
  bestLabel: string;
  chosenEvBB: number;
  bestEvBB: number;
}

function detectPreflopSpotForCoach(state: HandState, seat: SeatIndex): PreflopSpotId {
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

function drawLabelOf(draw: string): string | null {
  switch (draw) {
    case 'combo_draw':
      return 'Combo Draw (12–15 outs)';
    case 'nut_flush_draw':
      return 'Nut Flush Draw (9 outs)';
    case 'flush_draw':
      return 'Flush Draw (9 outs)';
    case 'oesd':
      return 'Open-Ended Straight Draw (8 outs)';
    case 'gutshot':
      return 'Gutshot Straight Draw (4 outs)';
    case 'overcards':
      return 'Two Overcards';
    default:
      return null;
  }
}

export interface AnalyzeSpotOptions {
  iterations?: number;
  mode?: CoachMode;
  villainProfile?: OpponentProfile;
}

export function analyzeSpot(
  state: HandState,
  heroSeat: SeatIndex,
  options: AnalyzeSpotOptions = {},
): CoachAnalysis | null {
  if (state.result || state.toAct !== heroSeat) return null;
  const hero = state.players[heroSeat];
  const oppSeat = otherSeat(heroSeat);
  const opp = state.players[oppSeat];
  if (!hero.holeCards) return null;

  const mode: CoachMode = options.mode ?? 'gto';
  const legal = getLegalActions(state, heroSeat);
  const bb = state.bigBlind;
  const potBB = state.pot / bb;
  const toCallBB = legal.callAmount / bb;
  const potOdds = toCallBB > 0 ? toCallBB / (potBB + toCallBB) : 0;
  const mdf = toCallBB > 0 ? potBB / (potBB + toCallBB) : 1;
  const startEff = Math.min(state.startingStacks[0], state.startingStacks[1]);
  const startEffBB = startEff / bb;
  const heroEffChips = Math.min(hero.stack, Math.max(0, startEff - hero.handBet));
  const oppEffChips = Math.min(opp.stack, Math.max(0, startEff - opp.handBet));
  const effStackBB = Math.min(heroEffChips, oppEffChips) / bb;
  const spr = effStackBB / Math.max(0.5, potBB);

  const hc = handClassOf(hero.holeCards[0], hero.holeCards[1]);
  const boardTex = analyzeBoard(state.board);
  const handCtx = analyzeHandContext(hero.holeCards, state.board);
  const villainRange = estimateVillainRange(state, oppSeat);

  // When in Exploitative mode with a known villain profile, tilt villain's estimated range realistically
  // (e.g., Tight Nit bets more value-heavy; Maniac bets wider bluffs) — still 100% deterministic!
  if (mode === 'exploitative' && options.villainProfile && state.board.length >= 3 && toCallBB > 0) {
    const dRiverAgg =
      posteriorRate(options.villainProfile.riverAggression) -
      options.villainProfile.riverAggression.gtoPrior;
    if (Math.abs(dRiverAgg) >= 0.04) {
      const boardSet = new Set(state.board);
      for (const cls of ALL_HAND_CLASSES) {
        if ((villainRange[cls] ?? 0) <= 0.005) continue;
        const combos = expandHandClass(cls).filter(
          ([c1, c2]) => !boardSet.has(c1) && !boardSet.has(c2),
        );
        if (combos.length === 0) continue;
        const ctx = analyzeHandContext(combos[0], state.board);
        if (ctx.madeTier === 'monster' || ctx.madeTier === 'strong_pair') {
          // Nit (dRiverAgg < 0) -> value weighted higher; Maniac (dRiverAgg > 0) -> relatively more bluffs
          villainRange[cls] *= Math.max(0.55, 1 - dRiverAgg * 1.4);
        } else if (ctx.madeTier === 'air' || ctx.madeTier === 'weak_pair') {
          villainRange[cls] *= Math.max(0.2, 1 + dRiverAgg * 2.8);
        }
      }
    }
  }

  const eqRes = computeEquityVsRange(
    hero.holeCards,
    state.board,
    villainRange,
    options.iterations ?? 20000,
  );
  const eq = eqRes.equity;

  const specs = computeAbstractActions(state, heroSeat);
  const legalMask = specs.map((s) => s.legal);
  const model = getLoadedModel(startEffBB);

  // If Int8 Neural Deep-CFR model is loaded, use it for true GTO policy & Q-values (plus optional Exploitative Best-Response!)
  if (model) {
    const feat = encodeFeatures(state, heroSeat, specs);
    const nnOut = evalModel(model, feat, legalMask, 1.0);

    // Blend preflop chart anchor for ultra-crisp preflop ranges
    let gtoProbs = [...nnOut.probs];
    const gtoQ = [...nnOut.qValuesBB];
    // Anchor Fold EV to 0.0 bb relative to current pot decision for clean readability
    const foldBase = legalMask[0] ? gtoQ[0] : 0;
    for (let a = 0; a < NUM_ACTIONS; a++) {
      if (legalMask[a]) gtoQ[a] = roundChips(gtoQ[a] - foldBase);
    }

    // Ground River Call EV mathematically against exact range equity (prevents OOD drift on river calls)
    if (state.street === 'river' && legal.canCall && legalMask[1]) {
      const exactCallEv = roundChips(eq * (potBB + toCallBB) - toCallBB);
      gtoQ[1] = exactCallEv;
      // Also keep river bluff-raise Q bounded cleanly if synthetic SpotLab state lacks prior street history
      if (state.actions.length <= 1 && eq < 0.65) {
        for (let a = 2; a < NUM_ACTIONS; a++) {
          if (!legalMask[a]) continue;
          const addedBB = (specs[a].targetTotal - hero.streetBet) / bb;
          const foldEq = Math.min(0.45, (addedBB / (potBB + addedBB)) * 0.72);
          const eqWhenCalled = Math.max(0.05, eq * 0.45);
          const boundedRaiseEv = roundChips(
            foldEq * potBB + (1 - foldEq) * (eqWhenCalled * (potBB + addedBB * 2) - addedBB),
          );
          gtoQ[a] = roundChips(0.35 * gtoQ[a] + 0.65 * boundedRaiseEv);
        }
      }
      // Keep river probabilities coherent with exact river call EV
      const rTemp = Math.max(1.0, Math.min(8.0, potBB * 0.14));
      const maxQ = Math.max(...gtoQ.filter((_, i) => legalMask[i]));
      if (state.actions.length <= 1 || maxQ - gtoQ[1] > rTemp * 1.5) {
        let pSum = 0;
        for (let a = 0; a < NUM_ACTIONS; a++) {
          gtoProbs[a] = legalMask[a] ? Math.exp(Math.max(-10, (gtoQ[a] - maxQ) / rTemp)) : 0;
          pSum += gtoProbs[a];
        }
        if (pSum > 1e-6) gtoProbs = gtoProbs.map((p) => p / pSum);
      }
    }

    if (state.street === 'preflop') {
      const depth = closestStackDepth(startEffBB);
      const facingAllIn = legal.canCall && !legal.canRaise;
      const isLargeJam =
        legal.canCall &&
        ((facingAllIn && toCallBB >= 10) || toCallBB >= Math.max(18, startEffBB * 0.45));
      const spot = detectPreflopSpotForCoach(state, heroSeat);
      const strat = isLargeJam
        ? getPreflopFacingJamStrategy(hc, toCallBB, potBB)
        : getPreflopStrategy(spot, depth, hc);
      const prior = new Array<number>(NUM_ACTIONS).fill(0);
      if (legalMask[0]) prior[0] = strat.fold;
      if (legalMask[1]) prior[1] = strat.call;
      const aggIndices = [2, 3, 4, 5, 6].filter((a) => legalMask[a]);
      if (aggIndices.length > 0 && strat.raise > 0) {
        const mainAgg =
          startEffBB <= 18 && legalMask[6]
            ? 6
            : spot === 'btn_open' && legalMask[2]
              ? 2
              : spot === 'bb_vs_open' && legalMask[3]
                ? 3
                : aggIndices[0];
        for (const idx of aggIndices) {
          prior[idx] = idx === mainAgg ? strat.raise * 0.8 : (strat.raise * 0.2) / aggIndices.length;
        }
      }
      const pSum = prior.reduce((a, b) => a + b, 0);
      if (pSum > 1e-6) {
        const priorW = isLargeJam && toCallBB >= 25 ? 0.82 : 0.45;
        gtoProbs = gtoProbs.map((p, a) =>
          legalMask[a] ? (1 - priorW) * p + priorW * (prior[a] / pSum) : 0,
        );
        if (isLargeJam && legalMask[0] && legalMask[1] && strat.call <= 0.01) {
          gtoProbs[1] = 0;
          gtoProbs[0] = 1;
        }
      }
    }

    let finalProbs = gtoProbs;
    let finalQ = gtoQ;
    let exploitNotes: string[] = [];

    if (mode === 'exploitative' && options.villainProfile) {
      const exp = applyExploitativeAdjustment(
        state,
        heroSeat,
        gtoProbs,
        gtoQ,
        specs,
        options.villainProfile,
        1.15,
      );
      finalProbs = exp.probs;
      finalQ = exp.qValuesBB.map(roundChips);
      exploitNotes = exp.notes;
    }

    const candidates: CoachCandidate[] = [];
    for (let a = 0; a < NUM_ACTIONS; a++) {
      if (!specs[a].legal) continue;
      candidates.push({
        id: `abs_${a}`,
        label: specs[a].label,
        action: specs[a].action,
        evBB: roundChips(finalQ[a]),
        freq: Math.round(finalProbs[a] * 100) / 100,
        gtoFreq: Math.round(gtoProbs[a] * 100) / 100,
        gtoEvBB: roundChips(gtoQ[a]),
        isBest: false,
      });
    }

    candidates.sort((a, b) => b.freq - a.freq || b.evBB - a.evBB);
    if (candidates.length > 0) candidates[0].isBest = true;
    const best = candidates[0];

    const eqPct = Math.round(eq * 100);
    const poPct = Math.round(potOdds * 100);
    const summary =
      mode === 'exploitative' && exploitNotes.length > 0
        ? `Exploitative adjust: ${best.label} (${Math.round(best.freq * 100)}% vs ${Math.round((best.gtoFreq ?? best.freq) * 100)}% GTO). ${exploitNotes[0]}`
        : legal.canCall
          ? `Deep-CFR (${model.tag}): ${best.label} (${Math.round(best.freq * 100)}% freq, ${best.evBB >= 0 ? '+' : ''}${best.evBB.toFixed(2)} bb). You hold ${eqPct}% equity vs range needing ${poPct}% pot odds.`
          : `Deep-CFR (${model.tag}): ${best.label} (${Math.round(best.freq * 100)}% freq, ${best.evBB >= 0 ? '+' : ''}${best.evBB.toFixed(2)} bb) with ${eqPct}% range equity on a ${boardTex.tags.join(', ').toLowerCase()} board.`;

    return {
      street: state.street,
      heroSeat,
      mode,
      engineSource: 'neural',
      modelTag: model.tag,
      handClass: hc,
      handLabel: handCtx.label,
      equityPct: Math.round(eq * 1000) / 10,
      equitySamples: eqRes.samples,
      equityExact: eqRes.exact,
      potOddsPct: Math.round(potOdds * 1000) / 10,
      mdfPct: Math.round(mdf * 100),
      spr: Math.round(spr * 10) / 10,
      boardTags: state.board.length ? boardTex.tags : ['Preflop', `${Math.round(startEffBB)}bb eff`],
      drawLabel: drawLabelOf(handCtx.drawType),
      exploitNotes,
      candidates,
      recommended: best,
      summary,
    };
  }

  // Fallback MC/EV engine (used in unit tests before binary models are loaded)
  const isIP = heroSeat === state.buttonSeat;
  const realize = state.street === 'river' ? 1.0 : isIP ? 1.03 : 0.95;
  const effEq = Math.min(0.98, Math.max(0.02, eq * realize));
  const candidates: CoachCandidate[] = [];

  if (legal.canFold) {
    candidates.push({
      id: 'fold',
      label: 'Fold',
      action: { type: 'fold' },
      evBB: 0,
      freq: 0,
      isBest: false,
    });
  }
  if (legal.canCheck) {
    candidates.push({
      id: 'check',
      label: 'Check',
      action: { type: 'check' },
      evBB: roundChips(effEq * potBB),
      freq: 0,
      isBest: false,
    });
  } else if (legal.canCall) {
    candidates.push({
      id: 'call',
      label: `Call ${formatPotChips(legal.callAmount, bb)}`,
      action: { type: 'call' },
      evBB: roundChips(effEq * (potBB + toCallBB) - toCallBB),
      freq: 0,
      isBest: false,
    });
  }
  if (legal.canBet || legal.canRaise) {
    const target = roundChips(
      Math.max(
        legal.minRaiseTo,
        Math.min(
          legal.maxRaiseTo,
          legal.canBet ? state.pot * 0.66 : state.currentBet * 2.7,
        ),
      ),
    );
    const addedBB = (target - hero.streetBet) / bb;
    const oppCallBB = Math.max(0, (target - opp.streetBet) / bb);
    const foldEq = Math.min(0.55, oppCallBB / (potBB + oppCallBB));
    const ev = roundChips(
      foldEq * potBB + (1 - foldEq) * (effEq * (potBB + addedBB + oppCallBB) - addedBB),
    );
    candidates.push({
      id: 'agg',
      label:
        target >= legal.maxRaiseTo
          ? `All-In ${formatPotChips(target, bb)}`
          : `${legal.canBet ? 'Bet' : 'Raise'} ${formatPotChips(target, bb)}`,
      action: {
        type: target >= legal.maxRaiseTo ? 'all_in' : legal.canBet ? 'bet' : 'raise',
        amount: target,
      },
      evBB: ev,
      freq: 0,
      isBest: false,
    });
  }

  candidates.sort((a, b) => b.evBB - a.evBB);
  const maxEv = candidates[0]?.evBB ?? 0;
  const temp = Math.max(0.4, potBB * 0.08);
  const exps = candidates.map((c) => Math.exp(Math.max(-6, (c.evBB - maxEv) / temp)));
  const eSum = exps.reduce((a, b) => a + b, 0) || 1;
  candidates.forEach((c, i) => {
    c.freq = Math.round((exps[i] / eSum) * 100) / 100;
  });
  if (candidates.length > 0) candidates[0].isBest = true;

  return {
    street: state.street,
    heroSeat,
    mode,
    engineSource: 'mc',
    modelTag: null,
    handClass: hc,
    handLabel: handCtx.label,
    equityPct: Math.round(eq * 1000) / 10,
    equitySamples: eqRes.samples,
    equityExact: eqRes.exact,
    potOddsPct: Math.round(potOdds * 1000) / 10,
    mdfPct: Math.round(mdf * 100),
    spr: Math.round(spr * 10) / 10,
    boardTags: state.board.length ? boardTex.tags : ['Preflop'],
    drawLabel: drawLabelOf(handCtx.drawType),
    exploitNotes: [],
    candidates,
    recommended: candidates[0],
    summary: `${candidates[0].label} (+${candidates[0].evBB.toFixed(2)} bb EV) with ${Math.round(eq * 100)}% equity vs range.`,
  };
}

export function auditPlayerAction(
  analysis: CoachAnalysis,
  chosen: { type: ActionType; streetTotal?: number },
): ActionAudit {
  const best = analysis.recommended;
  let matched = analysis.candidates.find((c) => c.action.type === chosen.type);

  if (
    (chosen.type === 'bet' || chosen.type === 'raise' || chosen.type === 'all_in') &&
    analysis.candidates.some(
      (c) =>
        c.action.type === 'bet' || c.action.type === 'raise' || c.action.type === 'all_in',
    )
  ) {
    const aggCands = analysis.candidates.filter(
      (c) =>
        c.action.type === 'bet' || c.action.type === 'raise' || c.action.type === 'all_in',
    );
    if (chosen.streetTotal !== undefined) {
      matched = aggCands.reduce((closest, cur) =>
        Math.abs((cur.action.amount ?? 0) - chosen.streetTotal!) <
        Math.abs((closest.action.amount ?? 0) - chosen.streetTotal!)
          ? cur
          : closest,
      );
    } else {
      matched = aggCands[0];
    }
  }

  const chosenEvBB = matched ? matched.evBB : best.evBB - 1.5;
  const evLossBB = Math.max(0, roundChips(best.evBB - chosenEvBB));

  let grade: ActionGrade;
  if (evLossBB <= 0.14 || (matched && matched.freq >= 0.25)) grade = 'Best';
  else if (evLossBB <= 0.48) grade = 'Good';
  else if (evLossBB <= 1.25) grade = 'Inaccuracy';
  else if (evLossBB <= 2.75) grade = 'Mistake';
  else grade = 'Blunder';

  return {
    grade,
    evLossBB,
    chosenLabel: matched?.label ?? chosen.type,
    bestLabel: best.label,
    chosenEvBB,
    bestEvBB: best.evBB,
  };
}
