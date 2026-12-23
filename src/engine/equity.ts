import type { Card } from './cards';
import {
  ALL_HAND_CLASSES,
  createRng,
  expandHandClass,
  handClassOf,
  rankOf,
  suitOf,
} from './cards';
import { evaluateCardsFast, evaluateHand } from './evaluator';
import { closestStackDepth, getSpotMatrix } from './ranges';
import type { HandState, SeatIndex } from './types';

export interface BoardTexture {
  monotone: boolean;
  twoTone: boolean;
  rainbow: boolean;
  flushPossible: boolean;
  fourFlush: boolean;
  paired: boolean;
  tripsOnBoard: boolean;
  straightPossible: boolean;
  highCardRank: number;
  wetness: number; // 0 (bone dry) .. 1 (super wet)
  tags: string[];
}

export type MadeTier =
  | 'monster' // Two pair+ (or overpair/set/straight/flush/FH)
  | 'strong_pair' // Overpair or Top pair good kicker
  | 'medium_pair' // Top pair weak kicker, second pair, pocket pair below top
  | 'weak_pair' // Bottom pair / underpair
  | 'air';

export type DrawType =
  | 'combo_draw'
  | 'nut_flush_draw'
  | 'flush_draw'
  | 'oesd'
  | 'gutshot'
  | 'overcards'
  | 'none';

export interface HandContext {
  category: number;
  madeTier: MadeTier;
  drawType: DrawType;
  drawOuts: number;
  hasFlushBlocker: boolean;
  hasNutBlocker: boolean;
  label: string;
}

export interface EquityResult {
  equity: number; // 0..1
  winPct: number;
  tiePct: number;
  samples: number;
  exact: boolean;
}

export function analyzeBoard(board: readonly Card[]): BoardTexture {
  if (board.length === 0) {
    return {
      monotone: false,
      twoTone: false,
      rainbow: false,
      flushPossible: false,
      fourFlush: false,
      paired: false,
      tripsOnBoard: false,
      straightPossible: false,
      highCardRank: -1,
      wetness: 0,
      tags: ['Preflop'],
    };
  }

  const suitCounts = [0, 0, 0, 0];
  const rankCounts = new Int8Array(13);
  let highCardRank = -1;
  let rankMask = 0;

  for (const c of board) {
    const r = rankOf(c);
    const s = suitOf(c);
    suitCounts[s]++;
    rankCounts[r]++;
    if (r > highCardRank) highCardRank = r;
    rankMask |= 1 << r;
  }

  const maxSuit = Math.max(...suitCounts);
  const maxRankCount = Math.max(...rankCounts);

  const monotone = board.length === 3 && maxSuit === 3;
  const flushPossible = maxSuit >= 3;
  const fourFlush = maxSuit >= 4;
  const twoTone = !flushPossible && maxSuit === 2;
  const rainbow = maxSuit === 1;
  const paired = maxRankCount >= 2;
  const tripsOnBoard = maxRankCount >= 3;

  // Check connectedness: any 5-rank window containing >= 3 board ranks
  let maxWindow = 0;
  for (let start = 0; start <= 8; start++) {
    let cnt = 0;
    for (let r = start; r < start + 5; r++) {
      if (rankMask & (1 << r)) cnt++;
    }
    if (cnt > maxWindow) maxWindow = cnt;
  }
  // Wheel window A-2-3-4-5
  let wheelCnt = (rankMask & (1 << 12)) ? 1 : 0;
  for (let r = 0; r <= 3; r++) {
    if (rankMask & (1 << r)) wheelCnt++;
  }
  if (wheelCnt > maxWindow) maxWindow = wheelCnt;

  const straightPossible = maxWindow >= 3;
  const fourStraight = maxWindow >= 4;

  let wetness = 0.15;
  if (flushPossible) wetness += 0.35;
  else if (twoTone) wetness += 0.15;
  if (fourFlush) wetness += 0.2;
  if (straightPossible) wetness += 0.25;
  if (fourStraight) wetness += 0.2;
  if (paired) wetness -= 0.15;
  wetness = Math.max(0.05, Math.min(1, wetness));

  const tags: string[] = [];
  if (monotone) tags.push('Monotone');
  else if (fourFlush) tags.push('4-Flush');
  else if (flushPossible) tags.push('Flush Possible');
  else if (twoTone) tags.push('Two-Tone');
  else if (rainbow) tags.push('Rainbow');

  if (tripsOnBoard) tags.push('Trips Board');
  else if (paired) tags.push('Paired');

  if (fourStraight) tags.push('4-Straight');
  else if (straightPossible) tags.push('Connected');
  else if (wetness < 0.32) tags.push('Dry');

  if (highCardRank === 12) tags.push('A-High');
  else if (highCardRank === 11) tags.push('K-High');
  else if (highCardRank <= 7) tags.push('Low Board');

  return {
    monotone,
    twoTone,
    rainbow,
    flushPossible,
    fourFlush,
    paired,
    tripsOnBoard,
    straightPossible,
    highCardRank,
    wetness,
    tags,
  };
}

export function analyzeHandContext(
  hole: readonly [Card, Card],
  board: readonly Card[],
): HandContext {
  const all = [...hole, ...board];
  const evalRes = evaluateHand(all);
  if (board.length === 0) {
    const r0 = rankOf(hole[0]);
    const r1 = rankOf(hole[1]);
    return {
      category: evalRes.category,
      madeTier: r0 === r1 && r0 >= 8 ? 'strong_pair' : r0 === r1 ? 'medium_pair' : 'air',
      drawType: 'none',
      drawOuts: 0,
      hasFlushBlocker: false,
      hasNutBlocker: r0 === 12 || r1 === 12,
      label: evalRes.label,
    };
  }

  const boardRanksDesc = [...board].map(rankOf).sort((a, b) => b - a);
  const topBoardRank = boardRanksDesc[0];
  const secondBoardRank = boardRanksDesc[1] ?? -1;
  const h0 = rankOf(hole[0]);
  const h1 = rankOf(hole[1]);
  const holeHi = Math.max(h0, h1);
  const holeLo = Math.min(h0, h1);
  const isPocketPair = h0 === h1;

  // Board rank counts to detect if pair is purely on board
  const boardRankCounts = new Int8Array(13);
  const boardSuitCounts = [0, 0, 0, 0];
  for (const c of board) {
    boardRankCounts[rankOf(c)]++;
    boardSuitCounts[suitOf(c)]++;
  }
  const boardPaired = Math.max(...boardRankCounts) >= 2;

  let madeTier: MadeTier = 'air';
  if (evalRes.category >= 3) {
    madeTier = 'monster';
  } else if (evalRes.category === 2) {
    // If board is paired, our "two pair" might just be one pair + board pair
    if (boardPaired) {
      const holeHitsTop = h0 === topBoardRank || h1 === topBoardRank;
      const isOverpair = isPocketPair && h0 > topBoardRank;
      madeTier = isOverpair || holeHitsTop ? 'strong_pair' : 'medium_pair';
    } else {
      madeTier = 'monster';
    }
  } else if (evalRes.category === 1) {
    if (boardPaired && h0 !== h1 && boardRankCounts[h0] === 0 && boardRankCounts[h1] === 0) {
      // Only board pair -> effectively air/high card
      madeTier = 'air';
    } else if (isPocketPair && h0 > topBoardRank) {
      madeTier = 'strong_pair';
    } else if (h0 === topBoardRank || h1 === topBoardRank) {
      const kicker = h0 === topBoardRank ? h1 : h0;
      madeTier = kicker >= 9 ? 'strong_pair' : 'medium_pair';
    } else if (
      (isPocketPair && h0 > secondBoardRank) ||
      h0 === secondBoardRank ||
      h1 === secondBoardRank
    ) {
      madeTier = 'medium_pair';
    } else {
      madeTier = 'weak_pair';
    }
  }

  // Draw detection (only relevant on flop/turn)
  let drawType: DrawType = 'none';
  let drawOuts = 0;
  let hasFlushDraw = false;
  let hasNutFlushDraw = false;
  let hasFlushBlocker = false;

  const totalSuitCounts = [0, 0, 0, 0];
  for (const c of all) totalSuitCounts[suitOf(c)]++;

  let dominantBoardSuit = -1;
  for (let s = 0; s < 4; s++) {
    if (boardSuitCounts[s] >= 3) dominantBoardSuit = s;
  }
  if (dominantBoardSuit >= 0) {
    const holeInSuit = hole.filter((c) => suitOf(c) === dominantBoardSuit);
    if (holeInSuit.length > 0 && holeInSuit.some((c) => rankOf(c) >= 11)) {
      hasFlushBlocker = true;
    }
  }

  if (board.length < 5 && evalRes.category < 5) {
    for (let s = 0; s < 4; s++) {
      if (totalSuitCounts[s] === 4 && boardSuitCounts[s] < 4) {
        hasFlushDraw = true;
        const holeSuitCards = hole.filter((c) => suitOf(c) === s);
        if (holeSuitCards.some((c) => rankOf(c) === 12)) {
          hasNutFlushDraw = true;
        }
      }
    }

    // Straight draw check via 13-bit mask (using at least one hole card)
    let mask = 0;
    for (const c of all) mask |= 1 << rankOf(c);
    let oesd = false;
    let gutshot = false;
    if (evalRes.category < 4) {
      let straightOuts = 0;
      for (let missing = 0; missing < 13; missing++) {
        if (mask & (1 << missing)) continue;
        const test = mask | (1 << missing);
        let completes = false;
        for (let hi = 12; hi >= 4; hi--) {
          const pat = 0x1f << (hi - 4);
          if ((test & pat) === pat) {
            completes = true;
            break;
          }
        }
        if (!completes && (test & 0x100f) === 0x100f) completes = true;
        if (completes) straightOuts++;
      }
      if (straightOuts >= 2) oesd = true;
      else if (straightOuts === 1) gutshot = true;
    }

    if (hasFlushDraw && (oesd || gutshot)) {
      drawType = 'combo_draw';
      drawOuts = oesd ? 15 : 12;
    } else if (hasNutFlushDraw) {
      drawType = 'nut_flush_draw';
      drawOuts = 9;
    } else if (hasFlushDraw) {
      drawType = 'flush_draw';
      drawOuts = 9;
    } else if (oesd) {
      drawType = 'oesd';
      drawOuts = 8;
    } else if (gutshot) {
      drawType = 'gutshot';
      drawOuts = 4;
    } else if (madeTier === 'air' && holeLo > topBoardRank) {
      drawType = 'overcards';
      drawOuts = 6;
    }
  }

  return {
    category: evalRes.category,
    madeTier,
    drawType,
    drawOuts,
    hasFlushBlocker,
    hasNutBlocker: hasFlushBlocker || holeHi === 12,
    label: evalRes.label,
  };
}

/**
 * Builds a weighted opponent range map (handClass -> weight 0..1) from the hand's action history.
 */
export function estimateVillainRange(
  state: HandState,
  villainSeat: SeatIndex,
): Record<string, number> {
  const effBB = Math.min(state.startingStacks[0], state.startingStacks[1]) / state.bigBlind;
  const depth = closestStackDepth(effBB);
  const villainIsBtn = villainSeat === state.buttonSeat;

  // Inspect preflop aggressive actions to determine villain's preflop range shape
  const preActions = state.actions.filter(
    (a) => a.street === 'preflop' && a.type !== 'post_sb' && a.type !== 'post_bb',
  );

  let preRaises = 0;
  let villainPreflopAction: 'open' | 'limp' | 'call_open' | '3bet' | 'call_3bet' | '4bet' | 'any' =
    'any';

  for (const a of preActions) {
    const isAgg = a.type === 'raise' || a.type === 'bet' || a.type === 'all_in';
    if (isAgg) {
      preRaises++;
      if (a.seat === villainSeat) {
        if (preRaises === 1) villainPreflopAction = 'open';
        else if (preRaises === 2) villainPreflopAction = '3bet';
        else villainPreflopAction = '4bet';
      }
    } else if (a.seat === villainSeat && a.type === 'call') {
      if (preRaises === 0 && villainIsBtn) villainPreflopAction = 'limp';
      else if (preRaises === 1) villainPreflopAction = 'call_open';
      else if (preRaises >= 2) villainPreflopAction = 'call_3bet';
    }
  }

  const weights: Record<string, number> = {};
  if (villainPreflopAction === 'open') {
    const m = getSpotMatrix('btn_open', depth);
    for (const hc of ALL_HAND_CLASSES) weights[hc] = Math.max(0.03, m[hc].raise);
  } else if (villainPreflopAction === 'limp') {
    const m = getSpotMatrix('btn_open', depth);
    for (const hc of ALL_HAND_CLASSES) weights[hc] = Math.max(0.05, m[hc].call + 0.12);
  } else if (villainPreflopAction === 'call_open') {
    const m = getSpotMatrix('bb_vs_open', depth);
    for (const hc of ALL_HAND_CLASSES) weights[hc] = Math.max(0.04, m[hc].call);
  } else if (villainPreflopAction === '3bet') {
    const m = getSpotMatrix('bb_vs_open', depth);
    for (const hc of ALL_HAND_CLASSES) weights[hc] = Math.max(0.02, m[hc].raise);
  } else if (villainPreflopAction === 'call_3bet') {
    const m = getSpotMatrix('btn_vs_3bet', depth);
    for (const hc of ALL_HAND_CLASSES) weights[hc] = Math.max(0.02, m[hc].call);
  } else if (villainPreflopAction === '4bet') {
    const m = getSpotMatrix('btn_vs_3bet', depth);
    for (const hc of ALL_HAND_CLASSES) weights[hc] = Math.max(0.01, m[hc].raise);
  } else {
    for (const hc of ALL_HAND_CLASSES) weights[hc] = 1;
  }

  // Postflop Bayesian narrowing: if villain has shown aggression on postflop streets, weight stronger combos higher
  const postVillainAgg = state.actions.filter(
    (a) =>
      a.street !== 'preflop' &&
      a.seat === villainSeat &&
      (a.type === 'bet' || a.type === 'raise' || a.type === 'all_in'),
  ).length;

  const postVillainCalls = state.actions.filter(
    (a) => a.street !== 'preflop' && a.seat === villainSeat && a.type === 'call',
  ).length;

  if (state.board.length >= 3 && (postVillainAgg > 0 || postVillainCalls > 0)) {
    const boardSet = new Set(state.board);
    for (const hc of ALL_HAND_CLASSES) {
      if (weights[hc] <= 0.01) continue;
      // Sample one representative unblocked combo to estimate how well this class connects with board
      const combos = expandHandClass(hc).filter(
        ([c1, c2]) => !boardSet.has(c1) && !boardSet.has(c2),
      );
      if (combos.length === 0) {
        weights[hc] = 0;
        continue;
      }
      const ctx = analyzeHandContext(combos[0], state.board);
      let mult = 1;
      if (postVillainAgg >= 2) {
        // Double/triple barrel -> polarized (strong made hands + good draws + some bluffs)
        if (ctx.madeTier === 'monster') mult = 2.4;
        else if (ctx.madeTier === 'strong_pair') mult = 1.65;
        else if (ctx.drawType !== 'none') mult = 1.3;
        else if (ctx.madeTier === 'medium_pair') mult = 0.55;
        else mult = 0.32;
      } else if (postVillainAgg === 1) {
        if (ctx.madeTier === 'monster' || ctx.madeTier === 'strong_pair') mult = 1.7;
        else if (ctx.drawType !== 'none') mult = 1.25;
        else if (ctx.madeTier === 'air') mult = 0.55;
      } else if (postVillainCalls >= 1) {
        // Calling range tends to be capped/medium pairs + draws
        if (ctx.madeTier === 'strong_pair' || ctx.madeTier === 'medium_pair') mult = 1.5;
        else if (ctx.drawType !== 'none') mult = 1.35;
        else if (ctx.madeTier === 'weak_pair') mult = 0.9;
        else if (ctx.madeTier === 'air') mult = 0.25;
      }
      weights[hc] = Math.max(0.01, weights[hc] * mult);
    }
  }

  return weights;
}

/**
 * Exact (on 5-card River & 4-card Turn) or high-sample deterministic Monte Carlo equity
 * of `hole` vs a weighted villain range on `board`.
 */
export function computeEquityVsRange(
  hole: readonly [Card, Card],
  board: readonly Card[],
  rangeWeights: Record<string, number>,
  iterations = 20000,
  rng?: () => number,
): EquityResult {
  const dead = new Uint8Array(52);
  dead[hole[0]] = 1;
  dead[hole[1]] = 1;
  for (const b of board) dead[b] = 1;

  // Build weighted list of all unblocked concrete villain combos
  const combos: [Card, Card][] = [];
  const comboWeights: number[] = [];
  const cumWeights: number[] = [];
  let totalW = 0;

  for (const hc of ALL_HAND_CLASSES) {
    const w = rangeWeights[hc] ?? 0;
    if (w <= 0.001) continue;
    for (const [c1, c2] of expandHandClass(hc)) {
      if (dead[c1] || dead[c2]) continue;
      totalW += w;
      combos.push([c1, c2]);
      comboWeights.push(w);
      cumWeights.push(totalW);
    }
  }

  if (combos.length === 0) {
    return { equity: 0.5, winPct: 50, tiePct: 0, samples: 0, exact: true };
  }

  const heroSeven = new Array<Card>(7);
  const vilSeven = new Array<Card>(7);
  heroSeven[0] = hole[0];
  heroSeven[1] = hole[1];
  for (let i = 0; i < board.length; i++) {
    heroSeven[2 + i] = board[i];
    vilSeven[2 + i] = board[i];
  }

  // Remaining deck cards (excluding hero + known board)
  const baseRemaining: Card[] = [];
  for (let c = 0; c < 52; c++) {
    if (!dead[c]) baseRemaining.push(c);
  }

  // 1) Exact enumeration on 5-card river (<= 990 combos, ~1 ms, 0% noise)
  if (board.length === 5) {
    const hs = evaluateCardsFast(heroSeven);
    let winW = 0;
    let tieW = 0;
    for (let i = 0; i < combos.length; i++) {
      vilSeven[0] = combos[i][0];
      vilSeven[1] = combos[i][1];
      const vs = evaluateCardsFast(vilSeven);
      if (hs > vs) winW += comboWeights[i];
      else if (hs === vs) tieW += comboWeights[i];
    }
    const equity = (winW + tieW * 0.5) / totalW;
    return {
      equity,
      winPct: (winW / totalW) * 100,
      tiePct: (tieW / totalW) * 100,
      samples: combos.length,
      exact: true,
    };
  }

  // 2) Exact enumeration on 4-card turn (<= 43,560 combo×river pairs, ~18 ms, 0% noise!)
  if (board.length === 4) {
    let winW = 0;
    let tieW = 0;
    let denomW = 0;
    let evalCount = 0;
    for (let rIdx = 0; rIdx < baseRemaining.length; rIdx++) {
      const riverCard = baseRemaining[rIdx];
      heroSeven[6] = riverCard;
      vilSeven[6] = riverCard;
      const hs = evaluateCardsFast(heroSeven);
      for (let i = 0; i < combos.length; i++) {
        const v0 = combos[i][0];
        const v1 = combos[i][1];
        if (v0 === riverCard || v1 === riverCard) continue;
        vilSeven[0] = v0;
        vilSeven[1] = v1;
        const vs = evaluateCardsFast(vilSeven);
        const w = comboWeights[i];
        denomW += w;
        evalCount++;
        if (hs > vs) winW += w;
        else if (hs === vs) tieW += w;
      }
    }
    const equity = denomW > 0 ? (winW + tieW * 0.5) / denomW : 0.5;
    return {
      equity,
      winPct: denomW > 0 ? (winW / denomW) * 100 : 50,
      tiePct: denomW > 0 ? (tieW / denomW) * 100 : 0,
      samples: evalCount,
      exact: true,
    };
  }

  // 3) High-sample deterministic seeded MC on Flop & Preflop (20,000+ hands, ~10-15 ms)
  let rand = rng;
  if (!rand) {
    let h = 2166136261 >>> 0;
    const mix = (v: number) => {
      h = Math.imul(h ^ (v >>> 0), 16777619) >>> 0;
    };
    mix(Math.min(hole[0], hole[1]));
    mix(Math.max(hole[0], hole[1]));
    for (const b of board) mix(b);
    mix(Math.round(totalW * 1000));
    rand = createRng(h);
  }

  const needBoard = 5 - board.length;
  let wins = 0;
  let ties = 0;

  for (let iter = 0; iter < iterations; iter++) {
    const target = rand() * totalW;
    let lo = 0;
    let hi = cumWeights.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (cumWeights[mid] < target) lo = mid + 1;
      else hi = mid;
    }
    const [v0, v1] = combos[lo];
    vilSeven[0] = v0;
    vilSeven[1] = v1;

    if (needBoard > 0) {
      let picked = 0;
      const chosen: Card[] = [];
      while (picked < needBoard) {
        const cand = baseRemaining[(rand() * baseRemaining.length) | 0];
        if (cand === v0 || cand === v1) continue;
        let dup = false;
        for (let k = 0; k < picked; k++) {
          if (chosen[k] === cand) {
            dup = true;
            break;
          }
        }
        if (dup) continue;
        chosen.push(cand);
        heroSeven[2 + board.length + picked] = cand;
        vilSeven[2 + board.length + picked] = cand;
        picked++;
      }
    }

    const hs = evaluateCardsFast(heroSeven);
    const vs = evaluateCardsFast(vilSeven);
    if (hs > vs) wins++;
    else if (hs === vs) ties++;
  }

  const equity = (wins + ties * 0.5) / iterations;
  return {
    equity,
    winPct: (wins / iterations) * 100,
    tiePct: (ties / iterations) * 100,
    samples: iterations,
    exact: false,
  };
}

/**
 * Exact (on Flop, Turn, River) or 10,000-hand deterministic preflop hand-vs-hand equity.
 */
export function computeHandVsHandEquity(
  holeA: readonly [Card, Card],
  holeB: readonly [Card, Card],
  board: readonly Card[],
  iterations = 10000,
  rng?: () => number,
): [number, number] {
  if (board.length === 5) {
    const sa = evaluateCardsFast([...holeA, ...board]);
    const sb = evaluateCardsFast([...holeB, ...board]);
    if (sa > sb) return [1, 0];
    if (sb > sa) return [0, 1];
    return [0.5, 0.5];
  }
  const dead = new Uint8Array(52);
  dead[holeA[0]] = 1;
  dead[holeA[1]] = 1;
  dead[holeB[0]] = 1;
  dead[holeB[1]] = 1;
  for (const b of board) dead[b] = 1;

  const rem: Card[] = [];
  for (let c = 0; c < 52; c++) if (!dead[c]) rem.push(c);

  const sevenA = [holeA[0], holeA[1], ...board, 0, 0, 0, 0, 0].slice(0, 7);
  const sevenB = [holeB[0], holeB[1], ...board, 0, 0, 0, 0, 0].slice(0, 7);

  // Exact turn enumeration (44 river cards)
  if (board.length === 4) {
    let eqA = 0;
    for (let i = 0; i < rem.length; i++) {
      sevenA[6] = rem[i];
      sevenB[6] = rem[i];
      const sa = evaluateCardsFast(sevenA);
      const sb = evaluateCardsFast(sevenB);
      if (sa > sb) eqA += 1;
      else if (sa === sb) eqA += 0.5;
    }
    const a = eqA / rem.length;
    return [a, 1 - a];
  }

  // Exact flop enumeration (990 turn×river pairs)
  if (board.length === 3) {
    let eqA = 0;
    let total = 0;
    for (let i = 0; i < rem.length; i++) {
      sevenA[5] = rem[i];
      sevenB[5] = rem[i];
      for (let j = i + 1; j < rem.length; j++) {
        sevenA[6] = rem[j];
        sevenB[6] = rem[j];
        const sa = evaluateCardsFast(sevenA);
        const sb = evaluateCardsFast(sevenB);
        if (sa > sb) eqA += 1;
        else if (sa === sb) eqA += 0.5;
        total++;
      }
    }
    const a = eqA / total;
    return [a, 1 - a];
  }

  // Preflop: deterministic high-sample MC
  let rand = rng;
  if (!rand) {
    let h = 2166136261 >>> 0;
    for (const c of [holeA[0], holeA[1], holeB[0], holeB[1]]) {
      h = Math.imul(h ^ (c >>> 0), 16777619) >>> 0;
    }
    rand = createRng(h);
  }

  const need = 5 - board.length;
  let eqA = 0;
  for (let i = 0; i < iterations; i++) {
    for (let k = 0; k < need; k++) {
      const j = k + ((rand() * (rem.length - k)) | 0);
      const tmp = rem[k];
      rem[k] = rem[j];
      rem[j] = tmp;
      sevenA[2 + board.length + k] = rem[k];
      sevenB[2 + board.length + k] = rem[k];
    }
    const sa = evaluateCardsFast(sevenA);
    const sb = evaluateCardsFast(sevenB);
    if (sa > sb) eqA += 1;
    else if (sa === sb) eqA += 0.5;
  }
  const a = eqA / iterations;
  return [a, 1 - a];
}

export function handClassFromCards(hole: readonly [Card, Card]): string {
  return handClassOf(hole[0], hole[1]);
}
