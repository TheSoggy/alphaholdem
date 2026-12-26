import { handClassOf, rankOf, suitOf } from './cards';
import { evaluateCardsFast } from './evaluator';
import { formatPotChips, getLegalActions, otherSeat, roundChips } from './game';
import { huHandStrength } from './ranges';
import type { HandState, PlayerAction, SeatIndex, Street } from './types';

export const FEATURE_DIM = 224;
export const NUM_ACTIONS = 7;
export const HEAD_DIM = 15;

const STRAIGHT_HIGH = new Int8Array(1 << 13).fill(-1);
(() => {
  for (let mask = 0; mask < 1 << 13; mask++) {
    let best = -1;
    for (let hi = 12; hi >= 4; hi--) {
      const pat = 0x1f << (hi - 4);
      if ((mask & pat) === pat) {
        best = hi;
        break;
      }
    }
    if (best === -1 && (mask & 0x100f) === 0x100f) best = 3;
    STRAIGHT_HIGH[mask] = best;
  }
})();

export interface AbstractActionSpec {
  index: number;
  legal: boolean;
  /** Target street total in chips */
  targetTotal: number;
  label: string;
  action: PlayerAction;
}

function streetIndex(street: Street): number {
  if (street === 'preflop') return 0;
  if (street === 'flop') return 1;
  if (street === 'turn') return 2;
  if (street === 'river') return 3;
  return 4;
}

/**
 * Computes the exact 7-action abstraction matching training/cpp/holdem_cfr.cpp identically.
 */
export function computeAbstractActions(
  state: HandState,
  seat: SeatIndex,
): AbstractActionSpec[] {
  const bb = state.bigBlind;
  const p = state.players[seat];
  const o = state.players[otherSeat(seat)];
  const legalInfo = getLegalActions(state, seat);

  const specs: AbstractActionSpec[] = Array.from({ length: NUM_ACTIONS }, (_, i) => ({
    index: i,
    legal: false,
    targetTotal: 0,
    label: '',
    action: { type: 'check' },
  }));

  if (state.result || state.toAct !== seat) return specs;

  const toCall = Math.max(0, state.currentBet - p.streetBet);
  if (legalInfo.canFold) {
    specs[0] = {
      index: 0,
      legal: true,
      targetTotal: p.streetBet,
      label: 'Fold',
      action: { type: 'fold' },
    };
  }

  if (legalInfo.canCheck) {
    specs[1] = {
      index: 1,
      legal: true,
      targetTotal: p.streetBet,
      label: 'Check',
      action: { type: 'check' },
    };
  } else if (legalInfo.canCall) {
    const isLimp = state.street === 'preflop' && state.currentBet <= bb + 1e-5;
    specs[1] = {
      index: 1,
      legal: true,
      targetTotal: roundChips(p.streetBet + legalInfo.callAmount),
      label: isLimp
        ? `Limp (${formatPotChips(legalInfo.callAmount, bb)})`
        : `Call ${formatPotChips(legalInfo.callAmount, bb)}`,
      action: { type: 'call' },
    };
  }

  if (!legalInfo.canBet && !legalInfo.canRaise) return specs;

  const maxTotal = legalInfo.maxRaiseTo;
  const minTotal = legalInfo.minRaiseTo;
  const raisesThisStreet = state.actions.filter(
    (a) =>
      a.street === state.street &&
      (a.type === 'bet' || a.type === 'raise' || a.type === 'all_in'),
  ).length;

  let raw: number[];
  if (state.street === 'preflop') {
    if (state.currentBet <= bb + 1e-5) {
      raw = [bb * 2.2, bb * 2.8, bb * 3.8, bb * 5.5];
    } else {
      raw = [minTotal, state.currentBet * 2.8, state.currentBet * 3.8, state.currentBet * 5.0];
    }
  } else if (state.currentBet <= 1e-5) {
    raw = [state.pot * 0.33, state.pot * 0.66, state.pot * 1.0, state.pot * 1.4];
  } else {
    raw = [
      minTotal,
      state.currentBet * 2.5 + state.pot * 0.15,
      state.currentBet * 3.2 + state.pot * 0.45,
      state.currentBet * 4.2 + state.pot * 0.85,
    ];
  }

  const aggType = legalInfo.canBet ? 'bet' : 'raise';

  for (let i = 0; i < 4; i++) {
    const t = roundChips(Math.max(minTotal, Math.min(maxTotal, raw[i])));
    if (t >= maxTotal * 0.82) continue;
    let dup = false;
    for (let prev = 2; prev < 2 + i; prev++) {
      if (specs[prev].legal && Math.abs(specs[prev].targetTotal - t) < Math.max(0.4 * bb, t * 0.12)) {
        dup = true;
        break;
      }
    }
    if (!dup && raisesThisStreet < 4) {
      const pct = Math.round((t / Math.max(1, state.pot)) * 100);
      const label =
        state.street === 'preflop'
          ? `Raise ${formatPotChips(t, bb)}`
          : legalInfo.canBet
            ? `Bet ${pct}% (${formatPotChips(t, bb)})`
            : `Raise ${formatPotChips(t, bb)}`;
      specs[2 + i] = {
        index: 2 + i,
        legal: true,
        targetTotal: t,
        label,
        action: { type: aggType, amount: t },
      };
    }
  }

  // Action 6: All-In
  const effMax = roundChips(Math.min(p.streetBet + p.stack, o.streetBet + o.stack));
  specs[6] = {
    index: 6,
    legal: true,
    targetTotal: effMax,
    label: `All-In ${formatPotChips(effMax, bb)}`,
    action: { type: 'all_in', amount: effMax },
  };

  return specs;
}

/**
 * Exact 224-float feature vector matching training/cpp/holdem_cfr.cpp bit-for-bit.
 */
export function encodeFeatures(
  state: HandState,
  heroSeat: SeatIndex,
  specs?: AbstractActionSpec[],
): Float32Array {
  const out = new Float32Array(FEATURE_DIM);
  const hero = state.players[heroSeat];
  const opp = state.players[otherSeat(heroSeat)];
  const hole = hero.holeCards;
  if (!hole) return out;

  const actions = specs ?? computeAbstractActions(state, heroSeat);
  const h0 = hole[0];
  const h1 = hole[1];

  // [0..51] Hero hole cards
  out[h0] = 1.0;
  out[h1] = 1.0;

  // [52..103] Board cards + [104..116] board ranks + [117..120] board suits
  const boardRCnt = new Int32Array(13);
  const boardSCnt = new Int32Array(4);
  let boardRMask = 0;
  for (let i = 0; i < state.board.length; i++) {
    const c = state.board[i];
    out[52 + c] = 1.0;
    const r = rankOf(c);
    const s = suitOf(c);
    boardRCnt[r]++;
    boardSCnt[s]++;
    boardRMask |= 1 << r;
  }
  for (let r = 0; r < 13; r++) out[104 + r] = boardRCnt[r] / 4.0;
  for (let s = 0; s < 4; s++) out[117 + s] = boardSCnt[s] / 5.0;

  // [121..124] Street 1-hot
  const stIdx = streetIndex(state.street);
  if (stIdx >= 0 && stIdx < 4) out[121 + stIdx] = 1.0;

  // [125..134] Made hand category 1-hot
  let cat = 0;
  if (state.board.length >= 3) {
    const sc = evaluateCardsFast([h0, h1, ...state.board]);
    cat = (sc >>> 20) & 0xf;
  } else {
    cat = rankOf(h0) === rankOf(h1) ? 1 : 0;
  }
  if (cat >= 0 && cat < 10) out[125 + cat] = 1.0;

  // [135..144] Tactical signals
  out[135] = heroSeat === state.buttonSeat ? 1.0 : 0.0;
  out[136] = huHandStrength(handClassOf(h0, h1)) / 100.0;
  out[137] = rankOf(h0) === rankOf(h1) ? 1.0 : 0.0;
  out[138] = suitOf(h0) === suitOf(h1) ? 1.0 : 0.0;

  let flushDraw = 0.0;
  let straightDraw = 0.0;
  let flushBlocker = 0.0;
  const maxBoardSuit = Math.max(boardSCnt[0], boardSCnt[1], boardSCnt[2], boardSCnt[3]);
  let maxBoardRankCnt = 0;
  for (let r = 0; r < 13; r++) {
    if (boardRCnt[r] > maxBoardRankCnt) maxBoardRankCnt = boardRCnt[r];
  }

  if (state.board.length >= 3) {
    const totalS = [boardSCnt[0], boardSCnt[1], boardSCnt[2], boardSCnt[3]];
    totalS[suitOf(h0)]++;
    totalS[suitOf(h1)]++;
    if (state.board.length < 5 && cat < 5) {
      for (let su = 0; su < 4; su++) {
        if (totalS[su] === 4 && boardSCnt[su] < 4) {
          const nut =
            (suitOf(h0) === su && rankOf(h0) === 12) ||
            (suitOf(h1) === su && rankOf(h1) === 12);
          flushDraw = nut ? 1.0 : 0.7;
        }
      }
      if (cat < 4) {
        const mask = boardRMask | (1 << rankOf(h0)) | (1 << rankOf(h1));
        let sOuts = 0;
        for (let m = 0; m < 13; m++) {
          if (mask & (1 << m)) continue;
          if (STRAIGHT_HIGH[mask | (1 << m)] >= 0) sOuts++;
        }
        if (sOuts >= 2) straightDraw = 1.0;
        else if (sOuts === 1) straightDraw = 0.5;
      }
    }
    for (let su = 0; su < 4; su++) {
      if (boardSCnt[su] >= 3) {
        if (
          (suitOf(h0) === su && rankOf(h0) >= 11) ||
          (suitOf(h1) === su && rankOf(h1) >= 11)
        ) {
          flushBlocker = 1.0;
        }
      }
    }
  }

  let wetness = 0.0;
  if (state.board.length >= 3) {
    let maxWin = 0;
    for (let st = 0; st <= 8; st++) {
      let cnt = 0;
      for (let r = st; r < st + 5; r++) if (boardRMask & (1 << r)) cnt++;
      if (cnt > maxWin) maxWin = cnt;
    }
    let wCnt = boardRMask & (1 << 12) ? 1 : 0;
    for (let r = 0; r <= 3; r++) if (boardRMask & (1 << r)) wCnt++;
    if (wCnt > maxWin) maxWin = wCnt;

    wetness = 0.15;
    if (maxBoardSuit >= 3) wetness += 0.35;
    else if (maxBoardSuit === 2) wetness += 0.15;
    if (maxBoardSuit >= 4) wetness += 0.2;
    if (maxWin >= 3) wetness += 0.25;
    if (maxWin >= 4) wetness += 0.2;
    if (maxBoardRankCnt >= 2) wetness -= 0.15;
    wetness = Math.max(0.05, Math.min(1.0, wetness));
  }

  out[139] = flushDraw;
  out[140] = straightDraw;
  out[141] = flushBlocker;
  out[142] = maxBoardRankCnt >= 2 ? 1.0 : 0.0;
  out[143] = maxBoardSuit >= 3 ? 1.0 : 0.0;
  out[144] = wetness;

  // [145..159] Geometry & pot odds (normalized to effective starting stack so deep asymmetric cash stacks stay in-distribution)
  const bb = state.bigBlind;
  const startEff = Math.min(state.startingStacks[0], state.startingStacks[1]);
  const potBB = state.pot / bb;
  const hEffChips = Math.min(hero.stack, Math.max(0, startEff - hero.handBet));
  const oEffChips = Math.min(opp.stack, Math.max(0, startEff - opp.handBet));
  const hStk = hEffChips / bb;
  const oStk = oEffChips / bb;
  const effStk = Math.min(hStk, oStk);
  const toCall = Math.max(0, state.currentBet - hero.streetBet);
  const toCallBB = Math.min(hStk, toCall / bb);
  const spr = effStk / Math.max(0.5, potBB);
  const raisesThisStreet = state.actions.filter(
    (a) =>
      a.street === state.street &&
      (a.type === 'bet' || a.type === 'raise' || a.type === 'all_in'),
  ).length;

  out[145] = Math.log1p(Math.max(0, potBB)) / 5.0;
  out[146] = Math.log1p(Math.max(0, hStk)) / 5.0;
  out[147] = Math.log1p(Math.max(0, oStk)) / 5.0;
  out[148] = Math.log1p(Math.max(0, effStk)) / 5.0;
  out[149] = Math.min(1.0, toCallBB / Math.max(1.0, potBB));
  out[150] = toCallBB > 0 ? toCallBB / Math.max(1.0, potBB + toCallBB) : 0.0;
  out[151] = toCallBB > 0 ? potBB / Math.max(1.0, potBB + toCallBB) : 1.0;
  out[152] = Math.min(1.0, spr / 12.0);
  out[153] = Math.min(2.0, hero.streetBet / Math.max(1.0, state.pot));
  out[154] = Math.min(2.0, opp.streetBet / Math.max(1.0, state.pot));
  out[155] = Math.min(1.0, hero.handBet / Math.max(1.0, startEff));
  out[156] = Math.min(1.0, opp.handBet / Math.max(1.0, startEff));
  out[157] = toCall > 1e-5 ? 1.0 : 0.0;
  out[158] = actions[6].legal ? 1.0 : 0.0;
  out[159] = Math.min(1.0, raisesThisStreet / 4.0);

  // [160..215] Last 8 decision actions * 7 floats
  const decisions = state.actions.filter(
    (a) => a.type !== 'post_sb' && a.type !== 'post_bb',
  );
  const start = Math.max(0, decisions.length - 8);
  for (let idx = 0; idx < 8; idx++) {
    const hi = start + idx;
    if (hi >= decisions.length) break;
    const e = decisions[hi];
    const base = 160 + idx * 7;
    out[base + 0] = e.seat === heroSeat ? 1.0 : 0.0;
    out[base + 1] = streetIndex(e.street) / 3.0;
    if (e.type === 'check') out[base + 2] = 1.0;
    else if (e.type === 'call') out[base + 3] = 1.0;
    else if (e.type === 'bet' || e.type === 'raise') out[base + 4] = 1.0;
    else if (e.type === 'all_in') out[base + 5] = 1.0;
    const potBefore = Math.max(1.0, e.potAfter - e.added);
    out[base + 6] = Math.min(1.0, e.added / potBefore);
  }

  // [216..222] Legal action mask
  for (let a = 0; a < NUM_ACTIONS; a++) out[216 + a] = actions[a].legal ? 1.0 : 0.0;

  // [223] Normalized effective stack depth
  out[223] = Math.max(0.0, Math.min(2.0, startEff / bb / 100.0));

  return out;
}
