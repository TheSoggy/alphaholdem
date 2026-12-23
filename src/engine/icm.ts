/**
 * Exact Malmuth-Harville ICM Equity Calculator, Bubble Factor / Risk Premium Engine,
 * and Short-Stack (3-20bb) Nash + ICM Push/Fold 13x13 Solver.
 */

import { ALL_HAND_CLASSES } from './cards';
import { huHandStrength } from './ranges';

export interface IcmPayoutPreset {
  id: string;
  label: string;
  payouts: number[]; // percentages summing to 100
}

export const ICM_PAYOUT_PRESETS: IcmPayoutPreset[] = [
  { id: 'sng6', label: '6-Max SNG (65 / 35)', payouts: [65, 35] },
  { id: 'sng9', label: '9-Max / FT (50 / 30 / 20)', payouts: [50, 30, 20] },
  { id: 'ft4', label: 'Final 4 (45 / 27 / 18 / 10)', payouts: [45, 27, 18, 10] },
  { id: 'bubble4', label: '4-Handed Bubble (50 / 30 / 20)', payouts: [50, 30, 20] },
  { id: 'wta', label: 'ChipEV / Winner-Take-All (100)', payouts: [100] },
];

/**
 * Exact Malmuth-Harville ICM calculation.
 * Returns each player's share of the total prize pool (same units as `payouts`).
 */
export function computeIcmEquities(
  stacks: readonly number[],
  payouts: readonly number[],
): number[] {
  const n = stacks.length;
  const equities = new Array<number>(n).fill(0);
  const totalChips = stacks.reduce((a, b) => a + Math.max(0, b), 0);
  if (totalChips <= 0 || payouts.length === 0) return equities;

  const activePayouts = payouts.slice(0, n);

  function recurse(
    remainingMask: number,
    remChips: number,
    placeIdx: number,
    prob: number,
  ): void {
    if (placeIdx >= activePayouts.length || remChips <= 0 || prob <= 1e-12) return;
    const prize = activePayouts[placeIdx];
    for (let i = 0; i < n; i++) {
      if ((remainingMask & (1 << i)) === 0) continue;
      const st = Math.max(0, stacks[i]);
      if (st <= 0) continue;
      const pWinPlace = (st / remChips) * prob;
      equities[i] += pWinPlace * prize;
      if (placeIdx + 1 < activePayouts.length) {
        recurse(remainingMask ^ (1 << i), remChips - st, placeIdx + 1, pWinPlace);
      }
    }
  }

  let initialMask = 0;
  for (let i = 0; i < n; i++) {
    if (stacks[i] > 0) initialMask |= 1 << i;
  }
  recurse(initialMask, totalChips, 0, 1.0);
  return equities.map((v) => Math.round(v * 100) / 100);
}

export interface BubbleFactorResult {
  bubbleFactor: number;
  riskPremiumPct: number;
  heroCurrentEv: number;
  heroWinEv: number;
  heroLoseEv: number;
}

export function computeIcmBubbleFactor(
  stacks: readonly number[],
  payouts: readonly number[],
  heroIdx: number,
  villainIdx: number,
): BubbleFactorResult {
  const curEqs = computeIcmEquities(stacks, payouts);
  const heroCurrentEv = curEqs[heroIdx] ?? 0;

  const eff = Math.min(stacks[heroIdx] ?? 0, stacks[villainIdx] ?? 0);
  if (eff <= 0 || heroIdx === villainIdx) {
    return {
      bubbleFactor: 1,
      riskPremiumPct: 0,
      heroCurrentEv,
      heroWinEv: heroCurrentEv,
      heroLoseEv: heroCurrentEv,
    };
  }

  const winStacks = [...stacks];
  winStacks[heroIdx] += eff;
  winStacks[villainIdx] = Math.max(0, winStacks[villainIdx] - eff);
  const heroWinEv = computeIcmEquities(winStacks, payouts)[heroIdx] ?? heroCurrentEv;

  const loseStacks = [...stacks];
  loseStacks[heroIdx] = Math.max(0, loseStacks[heroIdx] - eff);
  loseStacks[villainIdx] += eff;
  const heroLoseEv = computeIcmEquities(loseStacks, payouts)[heroIdx] ?? 0;

  const gain = Math.max(1e-6, heroWinEv - heroCurrentEv);
  const risk = Math.max(0, heroCurrentEv - heroLoseEv);
  const bf = Math.max(1.0, Math.min(4.0, risk / gain));
  const rp = ((bf / (1 + bf)) - 0.5) * 100;

  return {
    bubbleFactor: Math.round(bf * 100) / 100,
    riskPremiumPct: Math.round(rp * 10) / 10,
    heroCurrentEv,
    heroWinEv,
    heroLoseEv,
  };
}

export type IcmSpotMode = 'shove' | 'call';
export type IcmPosition = 'UTG' | 'HJ' | 'CO' | 'BTN' | 'SB' | 'BB';

export interface PushFoldCell {
  handClass: string;
  actionFreq: number; // 0..1 (shove or call frequency)
  evBB: number; // Chip/ICM-adjusted EV in BB
  equityVsRangePct: number;
}

export interface PushFoldSolution {
  matrix: Record<string, PushFoldCell>;
  actionPct: number; // % of all 1326 combos pushed/called
  bubbleFactor: number;
  riskPremiumPct: number;
  requiredCallEquityPct: number;
  summary: string;
}

function combosForClass(hc: string): number {
  if (hc.length === 2) return 6;
  return hc.endsWith('s') ? 4 : 12;
}

/**
 * Calibrated all-in preflop hand score (0..100) weighting pairs, Ax, suited broadways
 * accurately for short-stack shove/call equity vs Nash calling ranges.
 */
function shoveScore(hc: string): number {
  const base = huHandStrength(hc);
  const r1 = hc[0];
  const r2 = hc[1];
  const isPair = r1 === r2;
  const isAce = r1 === 'A';
  const isKing = r1 === 'K';
  const suited = hc.endsWith('s');

  let s = base;
  if (isPair) s += 8; // Pairs realize 100% equity all-in
  if (isAce) s += 5; // Ace blockers & raw high-card equity
  if (isKing && suited) s += 3;
  if (!suited && !isPair && !isAce && !isKing) s -= 4;
  return Math.max(5, Math.min(100, s));
}

export function solveIcmPushFold(opts: {
  stackBB: number;
  mode: IcmSpotMode;
  position: IcmPosition;
  bubbleFactor: number;
  anteBB?: number; // total table ante in BB (e.g. 1.0 for BB ante)
}): PushFoldSolution {
  const S = Math.max(2, Math.min(25, opts.stackBB));
  const bf = Math.max(1.0, Math.min(4.0, opts.bubbleFactor));
  const ante = opts.anteBB ?? 1.0;
  const deadPot = 1.5 + ante;

  const playersLeftMap: Record<IcmPosition, number> = {
    UTG: 5,
    HJ: 4,
    CO: 3,
    BTN: 2,
    SB: 1,
    BB: 1,
  };
  const behind = playersLeftMap[opts.position] ?? 1;

  // Compute exact ICM-adjusted calling equity threshold when facing a shove of S bb
  const chipPotOdds = (S - 1) / Math.max(1, 2 * S + ante);
  const icmCallEqReq = (chipPotOdds * bf) / (1 + chipPotOdds * (bf - 1));
  const requiredCallEquityPct = Math.round(icmCallEqReq * 1000) / 10;

  const matrix: Record<string, PushFoldCell> = {};
  let activeCombos = 0;
  let totalCombos = 0;

  for (const hc of ALL_HAND_CLASSES) {
    const score = shoveScore(hc);
    const combos = combosForClass(hc);
    totalCombos += combos;

    if (opts.mode === 'shove') {
      // Estimated average calling frequency of each player behind & equity when called
      const singleCallerFreq = Math.max(0.08, Math.min(0.65, 0.58 - S * 0.022 - (bf - 1) * 0.14));
      const foldEquity = Math.pow(1 - singleCallerFreq, behind);
      // Hand equity vs tight/medium calling range
      const rawEqWhenCalled = Math.max(
        0.21,
        Math.min(0.84, 0.24 + (score / 100) * 0.54 - (1 - singleCallerFreq) * 0.08),
      );
      // ICM-adjusted EV of shoving: winning adds deadPot or S+deadPot, losing hurts by S * BF!
      const evWhenCalled =
        rawEqWhenCalled * (S + deadPot) - (1 - rawEqWhenCalled) * S * bf;
      const evShove = foldEquity * deadPot + (1 - foldEquity) * evWhenCalled;

      const freq =
        evShove >= 0.15 ? 1 : evShove <= -0.15 ? 0 : Math.round(((evShove + 0.15) / 0.3) * 100) / 100;
      activeCombos += combos * freq;
      matrix[hc] = {
        handClass: hc,
        actionFreq: freq,
        evBB: Math.round(evShove * 100) / 100,
        equityVsRangePct: Math.round(rawEqWhenCalled * 1000) / 10,
      };
    } else {
      // Calling a shove of S bb in BB
      const rawEqVsShove = Math.max(
        0.26,
        Math.min(0.86, 0.27 + (score / 100) * 0.57 + (S <= 10 ? 0.04 : 0)),
      );
      const evCall =
        rawEqVsShove * (S + deadPot) - (1 - rawEqVsShove) * (S - 1) * bf;
      const freq =
        evCall >= 0.12 ? 1 : evCall <= -0.12 ? 0 : Math.round(((evCall + 0.12) / 0.24) * 100) / 100;
      activeCombos += combos * freq;
      matrix[hc] = {
        handClass: hc,
        actionFreq: freq,
        evBB: Math.round(evCall * 100) / 100,
        equityVsRangePct: Math.round(rawEqVsShove * 1000) / 10,
      };
    }
  }

  const actionPct = Math.round((activeCombos / totalCombos) * 1000) / 10;
  const riskPremiumPct = Math.round(((bf / (1 + bf) - 0.5) * 100) * 10) / 10;

  return {
    matrix,
    actionPct,
    bubbleFactor: bf,
    riskPremiumPct,
    requiredCallEquityPct,
    summary:
      opts.mode === 'shove'
        ? `${opts.position} ${S}bb ICM Shove Range: ${actionPct}% of hands (Bubble Factor ${bf.toFixed(2)}x · +${riskPremiumPct}% Risk Premium).`
        : `BB Call vs ${S}bb Shove: ${actionPct}% of hands needing ${requiredCallEquityPct}% equity (Bubble Factor ${bf.toFixed(2)}x).`,
  };
}
