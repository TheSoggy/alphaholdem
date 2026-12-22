import { handClassOf } from './cards';
import {
  analyzeBoard,
  analyzeHandContext,
  computeEquityVsRange,
  estimateVillainRange,
} from './equity';
import { formatPotChips, getLegalActions, otherSeat, roundChips } from './game';
import { closestStackDepth, getPreflopStrategy } from './ranges';
import type { PreflopSpotId } from './ranges';
import type { ActionType, HandState, PlayerAction, SeatIndex } from './types';

export interface CoachCandidate {
  id: string;
  label: string;
  action: PlayerAction;
  evBB: number;
  freq: number; // 0..1 recommended GTO frequency
  isBest: boolean;
}

export interface CoachAnalysis {
  street: HandState['street'];
  heroSeat: SeatIndex;
  handClass: string;
  handLabel: string;
  equityPct: number;
  potOddsPct: number;
  mdfPct: number;
  spr: number;
  boardTags: string[];
  drawLabel: string | null;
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

export function analyzeSpot(
  state: HandState,
  heroSeat: SeatIndex,
  options: { iterations?: number } = {},
): CoachAnalysis | null {
  if (state.result || state.toAct !== heroSeat) return null;
  const hero = state.players[heroSeat];
  const oppSeat = otherSeat(heroSeat);
  const opp = state.players[oppSeat];
  if (!hero.holeCards) return null;

  const legal = getLegalActions(state, heroSeat);
  const bb = state.bigBlind;
  const potBB = state.pot / bb;
  const toCallBB = legal.callAmount / bb;
  const potOdds = toCallBB > 0 ? toCallBB / (potBB + toCallBB) : 0;
  const mdf = toCallBB > 0 ? potBB / (potBB + toCallBB) : 1;
  const effStackBB = Math.min(hero.stack, opp.stack) / bb;
  const spr = effStackBB / Math.max(0.5, potBB);

  const hc = handClassOf(hero.holeCards[0], hero.holeCards[1]);
  const boardTex = analyzeBoard(state.board);
  const handCtx = analyzeHandContext(hero.holeCards, state.board);
  const villainRange = estimateVillainRange(state, oppSeat);
  const eqRes = computeEquityVsRange(
    hero.holeCards,
    state.board,
    villainRange,
    options.iterations ?? 550,
  );
  const eq = eqRes.equity;
  const isIP = heroSeat === state.buttonSeat;

  const candidates: CoachCandidate[] = [];

  if (state.street === 'preflop') {
    const startEffBB = Math.min(hero.stack + hero.handBet, opp.stack + opp.handBet) / bb;
    const depth = closestStackDepth(startEffBB);
    const spot = detectPreflopSpotForCoach(state, heroSeat);
    const strat = getPreflopStrategy(spot, depth, hc);

    // Compute approximate BB EVs grounded in GTO strategy + equity vs range
    const realizeFactor = isIP ? 1.04 : 0.94;
    const effEq = Math.min(0.95, eq * realizeFactor);

    if (legal.canFold) {
      candidates.push({
        id: 'fold',
        label: 'Fold',
        action: { type: 'fold' },
        evBB: 0,
        freq: strat.fold,
        isBest: false,
      });
    }

    if (legal.canCheck) {
      const checkEv = roundChips(effEq * potBB);
      candidates.push({
        id: 'check',
        label: 'Check',
        action: { type: 'check' },
        evBB: checkEv,
        freq: strat.call,
        isBest: false,
      });
    } else if (legal.canCall) {
      const callEv = roundChips(effEq * (potBB + toCallBB) - toCallBB);
      candidates.push({
        id: 'call',
        label: spot === 'btn_open' ? `Limp (${formatPotChips(legal.callAmount, bb)})` : `Call ${formatPotChips(legal.callAmount, bb)}`,
        action: { type: 'call' },
        evBB: callEv,
        freq: strat.call,
        isBest: false,
      });
    }

    if (legal.canRaise || legal.canBet) {
      const stdTarget =
        spot === 'btn_open'
          ? roundChips(bb * (depth === 25 ? 2.1 : 2.5))
          : spot === 'bb_vs_limp'
            ? roundChips(bb * 3.5)
            : spot === 'bb_vs_open'
              ? roundChips(state.currentBet * 3.6)
              : spot === 'btn_vs_3bet'
                ? roundChips(state.currentBet * 2.35)
                : legal.maxRaiseTo;
      const clamped = roundChips(
        Math.max(legal.minRaiseTo, Math.min(legal.maxRaiseTo, stdTarget)),
      );
      const addedBB = (clamped - hero.streetBet) / bb;
      // Fold equity estimate in HU preflop
      const foldEq =
        spot === 'btn_open'
          ? 0.28
          : spot === 'bb_vs_limp'
            ? 0.36
            : spot === 'bb_vs_open'
              ? 0.44
              : 0.48;
      // Blend equity-based EV with GTO preference bonus so chart best move aligns cleanly
      const calledPotBB = potBB + addedBB + Math.max(0, clamped - opp.streetBet) / bb;
      const eqWhenCalled = Math.max(0.24, effEq - 0.05);
      const rawRaiseEv =
        foldEq * potBB + (1 - foldEq) * (eqWhenCalled * calledPotBB - addedBB);
      const gtoAlign = (strat.raise - Math.max(strat.call, strat.fold)) * 0.9;
      const raiseEv = roundChips(rawRaiseEv + gtoAlign);

      candidates.push({
        id: 'raise',
        label:
          clamped >= legal.maxRaiseTo
            ? `All-In ${formatPotChips(clamped, bb)}`
            : `Raise to ${formatPotChips(clamped, bb)}`,
        action: {
          type: clamped >= legal.maxRaiseTo ? 'all_in' : 'raise',
          amount: clamped,
        },
        evBB: raiseEv,
        freq: strat.raise,
        isBest: false,
      });
    }

    // Mark best candidate (prefer highest GTO frequency, break ties by EV)
    candidates.sort((a, b) => b.freq - a.freq || b.evBB - a.evBB);
    if (candidates.length > 0) candidates[0].isBest = true;

    const best = candidates[0];
    return {
      street: state.street,
      heroSeat,
      handClass: hc,
      handLabel: handCtx.label,
      equityPct: Math.round(eq * 1000) / 10,
      potOddsPct: Math.round(potOdds * 1000) / 10,
      mdfPct: Math.round(mdf * 100),
      spr: Math.round(spr * 10) / 10,
      boardTags: ['Preflop', `${Math.round(startEffBB)}bb eff`],
      drawLabel: null,
      candidates,
      recommended: best,
      summary: `${hc} (${Math.round(eq * 100)}% eq vs range): ${strat.note}`,
    };
  }

  // POSTFLOP EV MODEL
  const realize = state.street === 'river' ? 1.0 : isIP ? 1.03 : 0.95;
  const effEq = Math.min(0.98, Math.max(0.02, eq * realize));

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
    const checkEv = roundChips(effEq * potBB);
    candidates.push({
      id: 'check',
      label: 'Check',
      action: { type: 'check' },
      evBB: checkEv,
      freq: 0,
      isBest: false,
    });
  } else if (legal.canCall) {
    const impliedBB =
      state.street !== 'river' && handCtx.drawOuts >= 8
        ? Math.min(effStackBB, potBB * 0.35) * 0.16
        : 0;
    const callEv = roundChips(effEq * (potBB + toCallBB) - toCallBB + impliedBB);
    candidates.push({
      id: 'call',
      label: `Call ${formatPotChips(legal.callAmount, bb)}`,
      action: { type: 'call' },
      evBB: callEv,
      freq: 0,
      isBest: false,
    });
  }

  if (legal.canBet || legal.canRaise) {
    const sizingFracs = legal.canBet ? [0.33, 0.7, 1.1] : [0.75];
    const seenTargets = new Set<number>();

    for (const frac of sizingFracs) {
      const rawTarget = legal.canBet
        ? roundChips(state.pot * frac)
        : roundChips(state.currentBet * 2.6 + state.pot * 0.2);
      const target = roundChips(
        Math.max(legal.minRaiseTo, Math.min(legal.maxRaiseTo, rawTarget)),
      );
      if (seenTargets.has(target)) continue;
      seenTargets.add(target);

      const addedBB = (target - hero.streetBet) / bb;
      const oppCallBB = Math.max(0, (target - opp.streetBet) / bb);
      // Estimate villain fold frequency via alpha = bet / (pot + bet), adjusted by texture & blockers
      const baseAlpha = oppCallBB / (potBB + oppCallBB);
      const blockerBoost = handCtx.hasFlushBlocker ? 0.05 : 0;
      const wetDiscount = boardTex.wetness > 0.6 ? -0.04 : 0.04;
      const foldEq = Math.max(0.12, Math.min(0.68, baseAlpha * 0.88 + blockerBoost + wetDiscount));

      // Villain's continuing range is stronger than their full range -> our equity drops slightly when called
      const eqDrop = state.street === 'river'
        ? Math.min(0.28, foldEq * 0.55)
        : Math.min(0.18, foldEq * 0.32);
      const eqWhenCalled = Math.max(0.05, effEq - eqDrop * (1 - effEq * 0.65));

      const evBet = roundChips(
        foldEq * potBB + (1 - foldEq) * (eqWhenCalled * (potBB + addedBB + oppCallBB) - addedBB),
      );

      const pctLabel = Math.round((target / Math.max(1, state.pot)) * 100);
      const isJam = target >= legal.maxRaiseTo;
      const label = isJam
        ? `All-In ${formatPotChips(target, bb)}`
        : legal.canBet
          ? `Bet ${pctLabel}% (${formatPotChips(target, bb)})`
          : `Raise to ${formatPotChips(target, bb)}`;

      candidates.push({
        id: isJam ? 'all_in' : `agg_${target}`,
        label,
        action: {
          type: isJam ? 'all_in' : legal.canBet ? 'bet' : 'raise',
          amount: target,
        },
        evBB: evBet,
        freq: 0,
        isBest: false,
      });
    }
  }

  // Softmax over EV (temperature scales with pot size) to produce GTO-like mixed frequencies
  candidates.sort((a, b) => b.evBB - a.evBB);
  const maxEv = candidates[0]?.evBB ?? 0;
  const temp = Math.max(0.35, potBB * 0.075);
  const exps = candidates.map((c) => {
    const diff = c.evBB - maxEv;
    return diff < -temp * 3.5 ? 0 : Math.exp(diff / temp);
  });
  const expSum = exps.reduce((a, b) => a + b, 0) || 1;
  candidates.forEach((c, i) => {
    c.freq = Math.round((exps[i] / expSum) * 100) / 100;
  });
  if (candidates.length > 0) candidates[0].isBest = true;

  const best = candidates[0];
  let summary = '';
  if (legal.canCall) {
    const eqPct = Math.round(eq * 100);
    const poPct = Math.round(potOdds * 100);
    if (best.action.type === 'fold') {
      summary = `Fold (${eqPct}% equity vs range; need ${poPct}% pot odds). Continuing loses ${Math.abs(candidates.find((c) => c.action.type === 'call')?.evBB ?? 0).toFixed(2)} bb.`;
    } else if (best.action.type === 'call') {
      summary = `Call is best (+${best.evBB.toFixed(2)} bb EV). You hold ${eqPct}% equity needing ${poPct}% pot odds${handCtx.drawType !== 'none' ? ` with a ${drawLabelOf(handCtx.drawType)}` : ''}.`;
    } else {
      summary = `${best.label} maximizes EV (+${best.evBB.toFixed(2)} bb) with ${eqPct}% equity and strong fold equity.`;
    }
  } else {
    const eqPct = Math.round(eq * 100);
    if (best.action.type === 'check') {
      summary = `Check (${eqPct}% equity vs range) — protects your checking range and controls pot size on a ${boardTex.tags.join(', ').toLowerCase()} board.`;
    } else {
      summary = `${best.label} (+${best.evBB.toFixed(2)} bb EV) — ${eq >= 0.6 ? 'extracts strong value' : 'leverages fold equity & draw/blocker playability'} (${eqPct}% equity).`;
    }
  }

  return {
    street: state.street,
    heroSeat,
    handClass: hc,
    handLabel: handCtx.label,
    equityPct: Math.round(eq * 1000) / 10,
    potOddsPct: Math.round(potOdds * 1000) / 10,
    mdfPct: Math.round(mdf * 100),
    spr: Math.round(spr * 10) / 10,
    boardTags: boardTex.tags,
    drawLabel: drawLabelOf(handCtx.drawType),
    candidates,
    recommended: best,
    summary,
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
  if (evLossBB <= 0.12 || (matched && matched.freq >= 0.28)) grade = 'Best';
  else if (evLossBB <= 0.45) grade = 'Good';
  else if (evLossBB <= 1.2) grade = 'Inaccuracy';
  else if (evLossBB <= 2.6) grade = 'Mistake';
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
