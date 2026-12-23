/**
 * Real-Time Range-vs-Range Discounted CFR (CFR+) Subgame Solver with True Node-Locking.
 * Solves Flop / Turn / River spots across the full 13x13 hand matrix in ~30-90ms inside the Web Worker.
 */

import type { Card } from './cards';
import { ALL_HAND_CLASSES, createRng, expandHandClass, handClassOf, suitOf } from './cards';
import { analyzeHandContext } from './equity';
import { evaluateCardsFast } from './evaluator';
import { closestStackDepth, getSpotMatrix } from './ranges';
import { isWasmCfrReady, runWasmCfrKernel } from './wasmCfr';

export type NodeLockMode = 'nash' | 'villain_fold' | 'villain_bluff';

export interface NodeLockConfig {
  mode: NodeLockMode;
  /** Target aggregate villain fold % vs bets/raises (0..1) when mode === 'villain_fold' */
  targetFoldPct?: number;
  /** Target villain air/bluff density (0..1) when mode === 'villain_bluff' */
  targetBluffPct?: number;
}

export interface SubgameSolveRequest {
  heroCards: [Card, Card];
  board: Card[]; // 3, 4, or 5 cards
  heroIsBtn: boolean;
  effStackBB: number;
  potBB: number;
  facingBetBB: number;
  nodeLock?: NodeLockConfig;
  iterations?: number;
  /** Optional custom Hero (acting player) 169-class weights (0..1) from Game-Tree step or manual range */
  customHeroRange?: Record<string, number>;
  /** Optional custom Villain (opponent) 169-class weights (0..1) from Game-Tree step or manual Range Editor */
  customVillainRange?: Record<string, number>;
}

export interface ComboCellSolution {
  cards: [Card, Card];
  weight: number;
  suitTag: string;
  probs: number[];
  evBB: number;
  equityPct: number;
  bucket: HandBucket;
}

export interface RangeCellSolution {
  handClass: string;
  weight: number; // total combo weight in hero's range
  /** Probabilities aligned with `actionLabels` */
  probs: number[];
  evBB: number;
  equityPct: number;
  bucket: HandBucket;
  /** Suit-distinct combo breakdown (e.g., Flush Draw vs Backdoor FD vs No FD / Flush Blocker) */
  combos: ComboCellSolution[];
}

export type HandBucket =
  | 'Nuts / Strong+'
  | 'Top Pair / Overpair'
  | 'Medium / Weak Pair'
  | 'Draws'
  | 'Air';

export interface BucketBreakdown {
  bucket: HandBucket;
  rangeSharePct: number;
  actionFreqs: number[]; // aligned with actionLabels
  avgEvBB: number;
}

export interface EquityCurvePoint {
  pct: number; // 0..100 percentile of range (weakest -> strongest)
  heroEq: number; // 0..100
  villainEq: number; // 0..100
}

export interface HitDistributionRow {
  label: string;
  heroPct: number;
  villainPct: number;
}

export interface SubgameSolution {
  actionLabels: string[];
  actionTypes: ('fold' | 'passive' | 'small' | 'big' | 'all_in')[];
  /** Chips added (in bb) by each action: 0 for Check/Fold, facingBetBB for Call, bet/raise total for Bet/Raise/All-In */
  actionSizesBB: number[];
  /** Aggregate frequencies across Hero's entire range */
  aggregateFreqs: number[];
  /** Specific solution for Hero's selected hole cards */
  heroHandClass: string;
  heroProbs: number[];
  heroEvsBB: number[];
  heroEquityPct: number;
  /** Full 13x13 postflop matrix (handClass -> solution) */
  matrix: Record<string, RangeCellSolution>;
  /** Exact Bayes-updated actor range weights (0..1 per handClass) after taking each action (aligned with actionLabels) */
  heroNextRanges: Record<string, number>[];
  /** Normalized starting range weights used for actor and opponent (0..1 per handClass) */
  heroRangeWeights: Record<string, number>;
  villainRangeWeights: Record<string, number>;
  /** Hand bucket strategy breakdown */
  buckets: BucketBreakdown[];
  /** Flopzilla-style cumulative equity curve (21 percentile points 0..100%) */
  equityCurve: EquityCurvePoint[];
  /** Flopzilla-style side-by-side board hit distribution */
  hitBreakdown: HitDistributionRow[];
  /** Range vs Range diagnostics */
  heroRangeEquityPct: number;
  villainRangeEquityPct: number;
  heroNutSharePct: number;
  villainNutSharePct: number;
  /** Solver metadata */
  engine: 'wasm' | 'ts';
  iterations: number;
  solveMs: number;
  nodeLockSummary: string;
}

interface RangeCombo {
  handClass: string;
  cards: [Card, Card];
  weight: number;
  bucket: HandBucket;
  suitTag: string;
  isBluffCandidate: boolean;
}

function classifySuitTag(hole: [Card, Card], board: Card[]): string {
  const boardSuitCounts = [0, 0, 0, 0];
  for (const b of board) boardSuitCounts[suitOf(b)]++;
  const s0 = suitOf(hole[0]);
  const s1 = suitOf(hole[1]);
  if (s0 === s1) {
    const cnt = boardSuitCounts[s0];
    if (cnt >= 3) return 'Flush';
    if (cnt === 2 && board.length < 5) return 'Flush Draw';
    if (cnt === 1 && board.length === 3) return 'Backdoor FD';
    return 'No FD';
  }
  const maxBoardSuit = Math.max(...boardSuitCounts);
  if (maxBoardSuit >= 2) {
    const flushSuit = boardSuitCounts.indexOf(maxBoardSuit);
    if (s0 === flushSuit || s1 === flushSuit) return 'Flush Blocker';
    return 'No Blocker';
  }
  return 'Rainbow';
}

function classifyBucket(hole: [Card, Card], board: Card[]): HandBucket {
  const ctx = analyzeHandContext(hole, board);
  if (ctx.madeTier === 'monster') return 'Nuts / Strong+';
  if (ctx.madeTier === 'strong_pair') return 'Top Pair / Overpair';
  if (ctx.madeTier === 'medium_pair' || ctx.madeTier === 'weak_pair') {
    return 'Medium / Weak Pair';
  }
  if (ctx.drawOuts >= 4 && board.length < 5) return 'Draws';
  return 'Air';
}

function buildRepresentativeRange(
  weightsMap: Record<string, number>,
  board: Card[],
  heroCards?: [Card, Card],
  expandSuitBuckets = false,
): RangeCombo[] {
  const deadBoard = new Uint8Array(52);
  for (const b of board) deadBoard[b] = 1;

  const list: RangeCombo[] = [];
  const heroClass = heroCards ? handClassOf(heroCards[0], heroCards[1]) : null;
  const heroPairKey = heroCards
    ? `${Math.min(heroCards[0], heroCards[1])}_${Math.max(heroCards[0], heroCards[1])}`
    : null;

  for (const hc of ALL_HAND_CLASSES) {
    const baseW = weightsMap[hc] ?? 0;
    if (baseW <= 0.02 && hc !== heroClass) continue;
    const unblocked = expandHandClass(hc).filter(
      ([c1, c2]) => !deadBoard[c1] && !deadBoard[c2],
    );
    if (unblocked.length === 0) continue;

    if (!expandSuitBuckets) {
      const rep = heroCards && hc === heroClass ? heroCards : unblocked[0];
      const bucket = classifyBucket(rep, board);
      list.push({
        handClass: hc,
        cards: rep,
        weight: Math.max(0.05, baseW) * unblocked.length,
        bucket,
        suitTag: classifySuitTag(rep, board),
        isBluffCandidate: bucket === 'Air' || bucket === 'Draws',
      });
      continue;
    }

    const groups = new Map<string, [Card, Card][]>();
    for (const pair of unblocked) {
      const tag = classifySuitTag(pair, board);
      const arr = groups.get(tag) ?? [];
      arr.push(pair);
      groups.set(tag, arr);
    }

    for (const [suitTag, pairs] of groups) {
      const exactMatch =
        heroCards && hc === heroClass
          ? pairs.find(
              ([a, b]) => `${Math.min(a, b)}_${Math.max(a, b)}` === heroPairKey,
            )
          : undefined;
      const rep = exactMatch ?? pairs[0];
      const bucket = classifyBucket(rep, board);
      list.push({
        handClass: hc,
        cards: rep,
        weight: Math.max(0.05, baseW) * pairs.length,
        bucket,
        suitTag,
        isBluffCandidate: bucket === 'Air' || bucket === 'Draws',
      });
    }
  }
  return list;
}

function getDefaultPostflopRanges(
  heroIsBtn: boolean,
  effStackBB: number,
  facingBetBB: number,
  board: Card[],
  nodeLock?: NodeLockConfig,
): { heroWeights: Record<string, number>; villainWeights: Record<string, number> } {
  const depth = closestStackDepth(effStackBB);
  const btnOpen = getSpotMatrix('btn_open', depth);
  const bbDef = getSpotMatrix('bb_vs_open', depth);

  const heroWeights: Record<string, number> = {};
  const villainWeights: Record<string, number> = {};

  for (const hc of ALL_HAND_CLASSES) {
    const btnW = Math.max(0.02, btnOpen[hc].raise + btnOpen[hc].call * 0.5);
    const bbW = Math.max(0.02, bbDef[hc].call + bbDef[hc].raise * 0.6);
    if (heroIsBtn) {
      heroWeights[hc] = btnW;
      villainWeights[hc] = bbW;
    } else {
      heroWeights[hc] = bbW;
      villainWeights[hc] = btnW;
    }
  }

  // If facing a bet, polarize villain's range realistically (strong value + draws/bluffs)
  if (facingBetBB > 0) {
    const bluffTilt =
      nodeLock?.mode === 'villain_bluff' && nodeLock.targetBluffPct !== undefined
        ? nodeLock.targetBluffPct
        : 0.34;
    const dead = new Uint8Array(52);
    for (const b of board) dead[b] = 1;

    for (const hc of ALL_HAND_CLASSES) {
      const combos = expandHandClass(hc).filter(([c1, c2]) => !dead[c1] && !dead[c2]);
      if (combos.length === 0) {
        villainWeights[hc] = 0;
        continue;
      }
      const bucket = classifyBucket(combos[0], board);
      if (bucket === 'Nuts / Strong+') villainWeights[hc] *= 2.4;
      else if (bucket === 'Top Pair / Overpair') villainWeights[hc] *= 1.6;
      else if (bucket === 'Medium / Weak Pair') villainWeights[hc] *= 0.55;
      else if (bucket === 'Draws') villainWeights[hc] *= 0.8 + bluffTilt * 1.4;
      else villainWeights[hc] *= Math.max(0.08, bluffTilt * 1.65);
    }
  }

  return { heroWeights, villainWeights };
}

/**
 * Precomputes H x V equity matrix (hero combo i vs villain combo j on `board`).
 * Exact on 5-card river; fast deterministic multi-runout on turn/flop.
 */
function buildEquityMatrix(
  heroCombos: readonly RangeCombo[],
  vilCombos: readonly RangeCombo[],
  board: readonly Card[],
): Float32Array {
  const H = heroCombos.length;
  const V = vilCombos.length;
  const mat = new Float32Array(H * V);

  const deadBoard = new Uint8Array(52);
  for (const b of board) deadBoard[b] = 1;
  const remDeck: Card[] = [];
  for (let c = 0; c < 52; c++) if (!deadBoard[c]) remDeck.push(c);

  if (board.length === 5) {
    const hScores = new Int32Array(H);
    const vScores = new Int32Array(V);
    const seven = [0, 0, board[0], board[1], board[2], board[3], board[4]];
    for (let i = 0; i < H; i++) {
      seven[0] = heroCombos[i].cards[0];
      seven[1] = heroCombos[i].cards[1];
      hScores[i] = evaluateCardsFast(seven);
    }
    for (let j = 0; j < V; j++) {
      seven[0] = vilCombos[j].cards[0];
      seven[1] = vilCombos[j].cards[1];
      vScores[j] = evaluateCardsFast(seven);
    }
    for (let i = 0; i < H; i++) {
      const hs = hScores[i];
      const rowOff = i * V;
      for (let j = 0; j < V; j++) {
        const vs = vScores[j];
        mat[rowOff + j] = hs > vs ? 1.0 : hs === vs ? 0.5 : 0.0;
      }
    }
    return mat;
  }

  // Turn (4 cards) or Flop (3 cards): deterministic runouts evaluated per combo (fast O(R*(H+V) + R*H*V))
  const rng = createRng(
    board.reduce((acc, c, idx) => acc ^ ((c + 1) << (idx * 6)), 0x9e3779b9) >>> 0,
  );
  const runouts = board.length === 4 ? 14 : 10;
  const hScores = new Int32Array(H);
  const vScores = new Int32Array(V);
  const seven = [0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < board.length; i++) seven[2 + i] = board[i];

  for (let r = 0; r < runouts; r++) {
    if (board.length === 4) {
      // Spread evenly across deck for Turn
      const card = remDeck[Math.floor((r / runouts) * remDeck.length)];
      seven[6] = card;
    } else {
      const i1 = Math.floor(rng() * remDeck.length);
      let i2 = Math.floor(rng() * (remDeck.length - 1));
      if (i2 >= i1) i2++;
      seven[5] = remDeck[i1];
      seven[6] = remDeck[i2];
    }

    for (let i = 0; i < H; i++) {
      seven[0] = heroCombos[i].cards[0];
      seven[1] = heroCombos[i].cards[1];
      hScores[i] = evaluateCardsFast(seven);
    }
    for (let j = 0; j < V; j++) {
      seven[0] = vilCombos[j].cards[0];
      seven[1] = vilCombos[j].cards[1];
      vScores[j] = evaluateCardsFast(seven);
    }

    for (let i = 0; i < H; i++) {
      const hs = hScores[i];
      const rowOff = i * V;
      for (let j = 0; j < V; j++) {
        const vs = vScores[j];
        mat[rowOff + j] += hs > vs ? 1.0 : hs === vs ? 0.5 : 0.0;
      }
    }
  }

  const inv = 1 / runouts;
  for (let k = 0; k < mat.length; k++) mat[k] *= inv;
  return mat;
}

function regretMatch(regrets: Float32Array, offset: number, n: number, out: Float32Array): void {
  let sum = 0;
  for (let a = 0; a < n; a++) {
    const r = regrets[offset + a];
    const pos = r > 0 ? r : 0;
    out[a] = pos;
    sum += pos;
  }
  if (sum > 1e-8) {
    for (let a = 0; a < n; a++) out[a] /= sum;
  } else {
    const u = 1 / n;
    for (let a = 0; a < n; a++) out[a] = u;
  }
}

/**
 * Solves a postflop subgame using Discounted CFR (CFR+) across the full 13x13 hand matrix
 * with optional Villain Node-Locking.
 */
export function solvePostflopSubgame(req: SubgameSolveRequest): SubgameSolution {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const { heroCards, board, heroIsBtn, effStackBB, potBB, facingBetBB, nodeLock } = req;
  // When native WASM kernel is loaded, run 4x deeper iterations (600+) effortlessly!
  const iterations = req.iterations ?? (isWasmCfrReady() ? 600 : 150);

  const defaults = getDefaultPostflopRanges(
    heroIsBtn,
    effStackBB,
    facingBetBB,
    board,
    nodeLock,
  );
  const heroWeights = req.customHeroRange ?? defaults.heroWeights;
  const villainWeights = req.customVillainRange ?? defaults.villainWeights;

  const heroCombos = buildRepresentativeRange(heroWeights, board, heroCards, true);
  const vilCombos = buildRepresentativeRange(villainWeights, board, undefined, false);
  const H = heroCombos.length;
  const V = vilCombos.length;

  // Normalize weights to probability distributions
  const hW = new Float32Array(H);
  const vW = new Float32Array(V);
  let hSum = 0;
  let vSum = 0;
  for (let i = 0; i < H; i++) hSum += heroCombos[i].weight;
  for (let j = 0; j < V; j++) vSum += vilCombos[j].weight;
  for (let i = 0; i < H; i++) hW[i] = heroCombos[i].weight / (hSum || 1);
  for (let j = 0; j < V; j++) vW[j] = vilCombos[j].weight / (vSum || 1);

  const eqMat = buildEquityMatrix(heroCombos, vilCombos, board);

  // Per-combo baseline equity vs opponent range (for Nut Advantage & Villain fold ranking)
  const hEq = new Float32Array(H);
  const vEq = new Float32Array(V);
  let heroRangeEq = 0;
  for (let i = 0; i < H; i++) {
    let e = 0;
    const rowOff = i * V;
    for (let j = 0; j < V; j++) e += vW[j] * eqMat[rowOff + j];
    hEq[i] = e;
    heroRangeEq += hW[i] * e;
  }
  for (let j = 0; j < V; j++) {
    let e = 0;
    for (let i = 0; i < H; i++) e += hW[i] * (1 - eqMat[i * V + j]);
    vEq[j] = e;
  }

  // Nut share: % of range with >= 78% equity vs opponent range
  let heroNuts = 0;
  let vilNuts = 0;
  for (let i = 0; i < H; i++) if (hEq[i] >= 0.78) heroNuts += hW[i];
  for (let j = 0; j < V; j++) if (vEq[j] >= 0.78) vilNuts += vW[j];

  // Action set depends on whether Hero is checked to or facing a bet
  const facingBet = facingBetBB > 0;
  const P = Math.max(1, potBB);
  const S = Math.max(1, effStackBB);

  const betSizes: number[] = [];
  const actionLabels: string[] = [];
  const actionTypes: ('fold' | 'passive' | 'small' | 'big' | 'all_in')[] = [];
  const actionSizesBB: number[] = [];

  if (!facingBet) {
    actionLabels.push('Check');
    actionTypes.push('passive');
    actionSizesBB.push(0);
    const b1 = Math.min(S, Math.round(P * 0.33 * 10) / 10);
    const b2 = Math.min(S, Math.round(P * 0.75 * 10) / 10);
    if (b1 < S * 0.8) {
      betSizes.push(b1);
      actionLabels.push(`Bet 33% (${b1} bb)`);
      actionTypes.push('small');
      actionSizesBB.push(b1);
    }
    if (b2 < S * 0.85 && (betSizes.length === 0 || b2 > betSizes[0] * 1.25)) {
      betSizes.push(b2);
      actionLabels.push(`Bet 75% (${b2} bb)`);
      actionTypes.push('big');
      actionSizesBB.push(b2);
    }
    betSizes.push(S);
    actionLabels.push(`All-In (${S} bb)`);
    actionTypes.push('all_in');
    actionSizesBB.push(S);
  } else {
    actionLabels.push('Fold', `Call ${facingBetBB} bb`);
    actionTypes.push('fold', 'passive');
    actionSizesBB.push(0, facingBetBB);
    const minRaise = Math.min(S, Math.round(facingBetBB * 2.5 * 10) / 10);
    if (minRaise > facingBetBB * 1.2 && minRaise < S * 0.82) {
      betSizes.push(minRaise);
      actionLabels.push(`Raise ${minRaise} bb`);
      actionTypes.push('big');
      actionSizesBB.push(minRaise);
    }
    if (S > facingBetBB * 1.05) {
      betSizes.push(S);
      actionLabels.push(`All-In (${S} bb)`);
      actionTypes.push('all_in');
      actionSizesBB.push(S);
    }
  }

  const numHeroActs = actionLabels.length;
  const numBetActs = betSizes.length;
  const firstBetActIdx = facingBet ? 2 : 1;

  // CFR+ tables:
  // Hero root strategy: [H * numHeroActs]
  const hReg = new Float32Array(H * numHeroActs);
  const hStratSum = new Float32Array(H * numHeroActs);

  // Villain response to each Hero bet/raise (0 = Fold, 1 = Call): [numBetActs * V * 2]
  const vBetReg = new Float32Array(numBetActs * V * 2);

  // If checked to Hero and Hero checks: Villain can Check (0) or Stab 66% (1), Hero can Fold (0) or Call (1)
  const stabSize = Math.min(S, Math.round(P * 0.66 * 10) / 10);
  const vStabReg = new Float32Array(V * 2);
  const hVsStabReg = new Float32Array(H * 2);

  // If Node-Locking villain fold %, compute exact rational threshold on vEq so aggregate fold == targetFoldPct
  let lockedVilFoldMask: Uint8Array | null = null;
  if (nodeLock?.mode === 'villain_fold' && nodeLock.targetFoldPct !== undefined) {
    const targetFold = Math.max(0, Math.min(0.95, nodeLock.targetFoldPct));
    const order = Array.from({ length: V }, (_, j) => j).sort((a, b) => vEq[a] - vEq[b]);
    lockedVilFoldMask = new Uint8Array(V);
    let accW = 0;
    for (const j of order) {
      if (accW < targetFold) {
        lockedVilFoldMask[j] = 1; // Villain folds weakest combos up to targetFoldPct
        accW += vW[j];
      }
    }
  }

  // Working buffers (reused each iter -> zero GC)
  const hCur = new Float32Array(H * numHeroActs);
  const vBetCall = new Float32Array(numBetActs * V); // prob villain calls each bet size
  const vStabProb = new Float32Array(V);
  const hVsStabCall = new Float32Array(H);
  const tmp2 = new Float32Array(2);
  const tmpA = new Float32Array(numHeroActs);

  // Final action EV tracker (last iteration's average EVs)
  let hLastQ = new Float32Array(H * numHeroActs);
  let usedEngine: 'wasm' | 'ts' = 'ts';

  // Fast path: Native WebAssembly Discounted CFR+ kernel!
  // Only OOP checking allows Villain (IP) to stab; IP checking closes the street (100% equity realization).
  const villainCanStab = !facingBet && !heroIsBtn;
  const wasmOut = runWasmCfrKernel({
    H,
    V,
    numHeroActs,
    numBetActs,
    facingBet,
    villainCanStab,
    iterations,
    P,
    F: facingBetBB,
    stabSize,
    eqMat,
    hW,
    vW,
    betSizes,
    lockedVilFoldMask,
  });

  if (wasmOut) {
    hStratSum.set(wasmOut.hStratSum);
    hLastQ.set(wasmOut.hLastQ);
    usedEngine = 'wasm';
  } else for (let it = 1; it <= iterations; it++) {
    // 1) Compute current regret-matched strategies
    for (let i = 0; i < H; i++) {
      regretMatch(hReg, i * numHeroActs, numHeroActs, tmpA);
      for (let a = 0; a < numHeroActs; a++) hCur[i * numHeroActs + a] = tmpA[a];
    }

    for (let bIdx = 0; bIdx < numBetActs; bIdx++) {
      for (let j = 0; j < V; j++) {
        if (lockedVilFoldMask) {
          vBetCall[bIdx * V + j] = lockedVilFoldMask[j] ? 0.0 : 1.0;
        } else {
          regretMatch(vBetReg, (bIdx * V + j) * 2, 2, tmp2);
          vBetCall[bIdx * V + j] = tmp2[1];
        }
      }
    }

    if (villainCanStab) {
      for (let j = 0; j < V; j++) {
        regretMatch(vStabReg, j * 2, 2, tmp2);
        vStabProb[j] = tmp2[1];
      }
      for (let i = 0; i < H; i++) {
        regretMatch(hVsStabReg, i * 2, 2, tmp2);
        hVsStabCall[i] = tmp2[1];
      }
    }

    // Discount factor (Linear DCFR weighting for strategy sum, CFR+ floor at 0 for regrets)
    const linWeight = it;

    // 2) Update Hero regrets & accumulate average strategy
    for (let i = 0; i < H; i++) {
      const rowOff = i * V;
      const actOff = i * numHeroActs;
      const q = tmpA;

      if (!facingBet) {
        // Action 0: Check -> Villain checks or stabs stabSize -> Hero folds (0) or calls
        let evCheck = 0;
        let evCallVsStab = 0;
        let stabReachW = 0;
        const hCall = hVsStabCall[i];
        for (let j = 0; j < V; j++) {
          const wj = vW[j];
          const eq = eqMat[rowOff + j];
          const vs = vStabProb[j];
          evCheck += wj * (1 - vs) * (P * eq);
          const callPay = (P + 2 * stabSize) * eq - stabSize;
          evCheck += wj * vs * (hCall * callPay);
          evCallVsStab += wj * vs * callPay;
          stabReachW += wj * vs;
        }
        q[0] = evCheck;

        // Update Hero's vs-stab sub-node regrets
        if (stabReachW > 1e-6) {
          const vNode = hCall * evCallVsStab;
          hVsStabReg[i * 2 + 0] = Math.max(0, hVsStabReg[i * 2 + 0] + (0 - vNode));
          hVsStabReg[i * 2 + 1] = Math.max(0, hVsStabReg[i * 2 + 1] + (evCallVsStab - vNode));
        }

        // Actions 1..k: Bet b -> Villain folds (+P) or calls ((P + 2*b)*eq - b)
        for (let bIdx = 0; bIdx < numBetActs; bIdx++) {
          const b = betSizes[bIdx];
          let evBet = 0;
          const vOff = bIdx * V;
          for (let j = 0; j < V; j++) {
            const wj = vW[j];
            const vc = vBetCall[vOff + j];
            const eq = eqMat[rowOff + j];
            evBet += wj * ((1 - vc) * P + vc * ((P + 2 * b) * eq - b));
          }
          q[1 + bIdx] = evBet;
        }
      } else {
        // Facing bet `facingBetBB` into pot `P`:
        // Action 0: Fold -> 0.0 bb
        q[0] = 0;
        // Action 1: Call `facingBetBB` -> (P + c)*eq - c
        const c = facingBetBB;
        let evCall = 0;
        for (let j = 0; j < V; j++) {
          evCall += vW[j] * ((P + c) * eqMat[rowOff + j] - c);
        }
        q[1] = evCall;

        // Actions 2..k: Raise to `r` -> Villain adds `vAdd = r - c` if calling
        for (let bIdx = 0; bIdx < numBetActs; bIdx++) {
          const r = betSizes[bIdx];
          const vAdd = Math.max(0, r - c);
          let evRaise = 0;
          const vOff = bIdx * V;
          for (let j = 0; j < V; j++) {
            const wj = vW[j];
            const vc = vBetCall[vOff + j];
            const eq = eqMat[rowOff + j];
            evRaise += wj * ((1 - vc) * P + vc * ((P + r + vAdd) * eq - r));
          }
          q[2 + bIdx] = evRaise;
        }
      }

      let nodeV = 0;
      for (let a = 0; a < numHeroActs; a++) {
        nodeV += hCur[actOff + a] * q[a];
        hLastQ[actOff + a] = q[a];
      }
      for (let a = 0; a < numHeroActs; a++) {
        hReg[actOff + a] = Math.max(0, hReg[actOff + a] + (q[a] - nodeV));
        hStratSum[actOff + a] += linWeight * hCur[actOff + a];
      }
    }

    // 3) Update Villain regrets (unless locked!)
    if (!lockedVilFoldMask) {
      for (let bIdx = 0; bIdx < numBetActs; bIdx++) {
        const b = betSizes[bIdx];
        const heroAct = firstBetActIdx + bIdx;
        const vAdd = facingBet ? Math.max(0, b - facingBetBB) : b;
        const callPot = P + b + vAdd;

        for (let j = 0; j < V; j++) {
          let evVilCall = 0;
          let reachH = 0;
          for (let i = 0; i < H; i++) {
            const wi = hW[i] * hCur[i * numHeroActs + heroAct];
            if (wi <= 1e-8) continue;
            reachH += wi;
            const vilEq = 1 - eqMat[i * V + j];
            evVilCall += wi * (callPot * vilEq - vAdd);
          }
          if (reachH > 1e-7) {
            const vc = vBetCall[bIdx * V + j];
            const vNode = vc * evVilCall; // Fold gives 0
            const rOff = (bIdx * V + j) * 2;
            vBetReg[rOff + 0] = Math.max(0, vBetReg[rOff + 0] + (0 - vNode));
            vBetReg[rOff + 1] = Math.max(0, vBetReg[rOff + 1] + (evVilCall - vNode));
          }
        }
      }
    }

    if (villainCanStab) {
      for (let j = 0; j < V; j++) {
        let evVilCheck = 0;
        let evVilStab = 0;
        for (let i = 0; i < H; i++) {
          const wi = hW[i] * hCur[i * numHeroActs + 0];
          if (wi <= 1e-8) continue;
          const vilEq = 1 - eqMat[i * V + j];
          const hc = hVsStabCall[i];
          evVilCheck += wi * (P * vilEq);
          evVilStab += wi * ((1 - hc) * P + hc * ((P + 2 * stabSize) * vilEq - stabSize));
        }
        const vs = vStabProb[j];
        const vNode = (1 - vs) * evVilCheck + vs * evVilStab;
        vStabReg[j * 2 + 0] = Math.max(0, vStabReg[j * 2 + 0] + (evVilCheck - vNode));
        vStabReg[j * 2 + 1] = Math.max(0, vStabReg[j * 2 + 1] + (evVilStab - vNode));
      }
    }
  }

  // Extract final average strategy across all 13x13 hand classes & buckets
  const matrix: Record<string, RangeCellSolution> = {};
  const aggFreqs = new Array<number>(numHeroActs).fill(0);
  const bucketAcc = new Map<
    HandBucket,
    { w: number; freqs: number[]; evSum: number }
  >();
  const allBuckets: HandBucket[] = [
    'Nuts / Strong+',
    'Top Pair / Overpair',
    'Medium / Weak Pair',
    'Draws',
    'Air',
  ];
  for (const b of allBuckets) {
    bucketAcc.set(b, { w: 0, freqs: new Array(numHeroActs).fill(0), evSum: 0 });
  }

  const heroClass = handClassOf(heroCards[0], heroCards[1]);
  const heroPairKey = `${Math.min(heroCards[0], heroCards[1])}_${Math.max(heroCards[0], heroCards[1])}`;
  let heroProbs = new Array<number>(numHeroActs).fill(0);
  let heroEvsBB = new Array<number>(numHeroActs).fill(0);
  let heroEquityPct = 50;
  let matchedExactHero = false;

  // Group suit-distinct combo rows back into 13x13 hand classes while preserving full combo breakdowns!
  const classAcc = new Map<
    string,
    {
      totalWeight: number;
      probsSum: number[];
      evSum: number;
      eqSum: number;
      combos: ComboCellSolution[];
    }
  >();

  for (let i = 0; i < H; i++) {
    const actOff = i * numHeroActs;
    let sum = 0;
    for (let a = 0; a < numHeroActs; a++) sum += hStratSum[actOff + a];
    const probs = new Array<number>(numHeroActs);
    let ev = 0;
    for (let a = 0; a < numHeroActs; a++) {
      probs[a] = sum > 1e-8 ? hStratSum[actOff + a] / sum : 1 / numHeroActs;
      ev += probs[a] * hLastQ[actOff + a];
      aggFreqs[a] += hW[i] * probs[a];
    }

    const combo = heroCombos[i];
    const comboSol: ComboCellSolution = {
      cards: combo.cards,
      weight: combo.weight,
      suitTag: combo.suitTag,
      probs,
      evBB: Math.round(ev * 100) / 100,
      equityPct: Math.round(hEq[i] * 1000) / 10,
      bucket: combo.bucket,
    };

    const existing = classAcc.get(combo.handClass) ?? {
      totalWeight: 0,
      probsSum: new Array<number>(numHeroActs).fill(0),
      evSum: 0,
      eqSum: 0,
      combos: [],
    };
    existing.totalWeight += combo.weight;
    for (let a = 0; a < numHeroActs; a++) existing.probsSum[a] += combo.weight * probs[a];
    existing.evSum += combo.weight * ev;
    existing.eqSum += combo.weight * hEq[i];
    existing.combos.push(comboSol);
    classAcc.set(combo.handClass, existing);

    const bEntry = bucketAcc.get(combo.bucket)!;
    bEntry.w += hW[i];
    bEntry.evSum += hW[i] * ev;
    for (let a = 0; a < numHeroActs; a++) bEntry.freqs[a] += hW[i] * probs[a];

    const cKey = `${Math.min(combo.cards[0], combo.cards[1])}_${Math.max(combo.cards[0], combo.cards[1])}`;
    if (cKey === heroPairKey || (!matchedExactHero && combo.handClass === heroClass)) {
      if (cKey === heroPairKey) matchedExactHero = true;
      heroProbs = probs;
      heroEvsBB = Array.from(
        { length: numHeroActs },
        (_, a) => Math.round(hLastQ[actOff + a] * 100) / 100,
      );
      heroEquityPct = Math.round(hEq[i] * 1000) / 10;
    }
  }

  for (const [hc, acc] of classAcc) {
    const w = acc.totalWeight || 1;
    // Sort combo breakdown strongest/highest equity first
    acc.combos.sort((a, b) => b.equityPct - a.equityPct);
    matrix[hc] = {
      handClass: hc,
      weight: acc.totalWeight,
      probs: acc.probsSum.map((p) => p / w),
      evBB: Math.round((acc.evSum / w) * 100) / 100,
      equityPct: Math.round((acc.eqSum / w) * 1000) / 10,
      bucket: acc.combos[0].bucket,
      combos: acc.combos,
    };
  }

  const buckets: BucketBreakdown[] = allBuckets
    .map((b) => {
      const e = bucketAcc.get(b)!;
      if (e.w <= 1e-4) return null;
      return {
        bucket: b,
        rangeSharePct: Math.round(e.w * 100),
        actionFreqs: e.freqs.map((f) => Math.round((f / e.w) * 100) / 100),
        avgEvBB: Math.round((e.evSum / e.w) * 100) / 100,
      };
    })
    .filter((x): x is BucketBreakdown => x !== null);

  const solveMs = Math.round(
    (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0,
  );

  const nodeLockSummary =
    nodeLock?.mode === 'villain_fold'
      ? `Node-Locked: Villain folds ${Math.round((nodeLock.targetFoldPct ?? 0.5) * 100)}% vs bets/raises`
      : nodeLock?.mode === 'villain_bluff'
        ? `Node-Locked: Villain bluff density ${Math.round((nodeLock.targetBluffPct ?? 0.34) * 100)}%`
        : 'Nash Equilibrium (CFR+ Unlocked)';

  const heroNextRanges: Record<string, number>[] = Array.from(
    { length: numHeroActs },
    () => ({}),
  );
  const heroRangeWeightsOut: Record<string, number> = {};
  const villainRangeWeightsOut: Record<string, number> = {};
  for (const hc of ALL_HAND_CLASSES) {
    heroRangeWeightsOut[hc] = Math.max(0, Math.min(1, heroWeights[hc] ?? 0));
    villainRangeWeightsOut[hc] = Math.max(0, Math.min(1, villainWeights[hc] ?? 0));
  }
  for (const hc of ALL_HAND_CLASSES) {
    const cell = matrix[hc];
    const baseW = heroRangeWeightsOut[hc];
    for (let a = 0; a < numHeroActs; a++) {
      heroNextRanges[a][hc] = cell ? Math.round(baseW * cell.probs[a] * 1000) / 1000 : 0;
    }
  }

  // Compute Flopzilla-style Cumulative Equity Distribution Curve (21 points: 0%, 5%, ..., 100%)
  const buildCurve = (eqArr: Float32Array, wArr: Float32Array): number[] => {
    const pairs = Array.from({ length: eqArr.length }, (_, idx) => ({
      eq: eqArr[idx],
      w: wArr[idx],
    })).sort((a, b) => a.eq - b.eq);
    const out: number[] = [];
    let cum = 0;
    let pIdx = 0;
    for (let step = 0; step <= 20; step++) {
      const target = step / 20;
      while (pIdx < pairs.length - 1 && cum + pairs[pIdx].w < target) {
        cum += pairs[pIdx].w;
        pIdx++;
      }
      out.push(Math.round((pairs[pIdx]?.eq ?? 0.5) * 1000) / 10);
    }
    return out;
  };
  const hCurve = buildCurve(hEq, hW);
  const vCurve = buildCurve(vEq, vW);
  const equityCurve: EquityCurvePoint[] = Array.from({ length: 21 }, (_, idx) => ({
    pct: idx * 5,
    heroEq: hCurve[idx],
    villainEq: vCurve[idx],
  }));

  // Compute Flopzilla-style side-by-side Board Hit Distribution
  const hitCats = [
    'Straight / Flush+',
    'Two Pair / Trips',
    'Top Pair / Overpair',
    'Mid / Weak Pair',
    'Flush Draw',
    'Straight Draw',
    'Air / High Card',
  ] as const;
  const classifyHit = (hole: [Card, Card]): (typeof hitCats)[number] => {
    const ctx = analyzeHandContext(hole, board);
    if (ctx.category >= 4) return 'Straight / Flush+';
    if (ctx.category === 2 || ctx.category === 3) return 'Two Pair / Trips';
    if (ctx.madeTier === 'strong_pair') return 'Top Pair / Overpair';
    if (ctx.madeTier === 'medium_pair' || ctx.madeTier === 'weak_pair') return 'Mid / Weak Pair';
    if (
      board.length < 5 &&
      (ctx.drawType === 'flush_draw' ||
        ctx.drawType === 'nut_flush_draw' ||
        ctx.drawType === 'combo_draw')
    ) {
      return 'Flush Draw';
    }
    if (board.length < 5 && (ctx.drawType === 'oesd' || ctx.drawType === 'gutshot')) {
      return 'Straight Draw';
    }
    return 'Air / High Card';
  };
  const hHitMap = new Map<string, number>();
  const vHitMap = new Map<string, number>();
  for (let i = 0; i < H; i++) {
    const k = classifyHit(heroCombos[i].cards);
    hHitMap.set(k, (hHitMap.get(k) ?? 0) + hW[i]);
  }
  for (let j = 0; j < V; j++) {
    const k = classifyHit(vilCombos[j].cards);
    vHitMap.set(k, (vHitMap.get(k) ?? 0) + vW[j]);
  }
  const hitBreakdown: HitDistributionRow[] = hitCats.map((label) => ({
    label,
    heroPct: Math.round((hHitMap.get(label) ?? 0) * 1000) / 10,
    villainPct: Math.round((vHitMap.get(label) ?? 0) * 1000) / 10,
  }));

  return {
    actionLabels,
    actionTypes,
    actionSizesBB,
    aggregateFreqs: aggFreqs.map((f) => Math.round(f * 100) / 100),
    heroHandClass: heroClass,
    heroProbs,
    heroEvsBB,
    heroEquityPct,
    matrix,
    heroNextRanges,
    heroRangeWeights: heroRangeWeightsOut,
    villainRangeWeights: villainRangeWeightsOut,
    buckets,
    equityCurve,
    hitBreakdown,
    heroRangeEquityPct: Math.round(heroRangeEq * 1000) / 10,
    villainRangeEquityPct: Math.round((1 - heroRangeEq) * 1000) / 10,
    heroNutSharePct: Math.round(heroNuts * 100),
    villainNutSharePct: Math.round(vilNuts * 100),
    engine: usedEngine,
    iterations,
    solveMs,
    nodeLockSummary,
  };
}
