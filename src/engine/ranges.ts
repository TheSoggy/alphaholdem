import { ALL_HAND_CLASSES, RANK_CHARS } from './cards';

export type PreflopSpotId =
  | 'btn_open'
  | 'bb_vs_open'
  | 'btn_vs_3bet'
  | 'bb_vs_limp'
  | 'bb_vs_4bet';

export type StackDepthBB = 100 | 50 | 25;

export interface StrategyFreqs {
  /** Primary aggressive action: Raise / 3-Bet / 4-Bet / Iso / 5-Bet Jam */
  raise: number;
  /** Passive continue: Limp / Call / Check */
  call: number;
  /** Fold (0 for bb_vs_limp) */
  fold: number;
  /** Short tactical rationale for this hand in this spot */
  note: string;
}

export interface SpotMeta {
  id: PreflopSpotId;
  title: string;
  shortTitle: string;
  heroPos: 'BTN (SB)' | 'BB';
  raiseLabel: string;
  callLabel: string;
  foldLabel: string;
  description: string;
}

export const PREFLOP_SPOTS: Record<PreflopSpotId, SpotMeta> = {
  btn_open: {
    id: 'btn_open',
    title: 'BTN Open (First In)',
    shortTitle: 'BTN Open',
    heroPos: 'BTN (SB)',
    raiseLabel: 'Raise',
    callLabel: 'Limp',
    foldLabel: 'Fold',
    description:
      'Heads-up Button/Small Blind first-in strategy. Wide opens at 100bb; heavy limp/trap & jam mix at 25bb.',
  },
  bb_vs_open: {
    id: 'bb_vs_open',
    title: 'BB vs BTN 2.5x Open',
    shortTitle: 'BB vs Open',
    heroPos: 'BB',
    raiseLabel: '3-Bet',
    callLabel: 'Call',
    foldLabel: 'Fold',
    description:
      'Defend wide with great pot odds. Polarized 3-betting: strong linear value + suited wheel Aces, suited connectors & offsuit blockers.',
  },
  btn_vs_3bet: {
    id: 'btn_vs_3bet',
    title: 'BTN vs BB 3-Bet',
    shortTitle: 'BTN vs 3B',
    heroPos: 'BTN (SB)',
    raiseLabel: '4-Bet',
    callLabel: 'Call',
    foldLabel: 'Fold',
    description:
      'In-position defense vs BB 3-bet. Call suited playability & medium pairs; 4-bet premiums balanced with suited Ace/King blockers.',
  },
  bb_vs_limp: {
    id: 'bb_vs_limp',
    title: 'BB vs BTN Limp',
    shortTitle: 'BB vs Limp',
    heroPos: 'BB',
    raiseLabel: 'Iso-Raise',
    callLabel: 'Check',
    foldLabel: 'Fold',
    description:
      'Punish limps with polarized iso-raises (3.5x–4x): strong value + weak offsuit trash/low suited blockers that realize poorly OOP.',
  },
  bb_vs_4bet: {
    id: 'bb_vs_4bet',
    title: 'BB vs BTN 4-Bet',
    shortTitle: 'BB vs 4B',
    heroPos: 'BB',
    raiseLabel: '5B / Jam',
    callLabel: 'Call',
    foldLabel: 'Fold',
    description:
      'Facing a 4-bet out of position: jam premiums & A5s/AK blockers; call playable suited broadways & medium pairs at 100bb.',
  },
};

interface ParsedClass {
  hi: number; // 0..12 (0=2, 12=A)
  lo: number; // 0..12
  pair: boolean;
  suited: boolean;
  gap: number;
}

function parseHandClass(hc: string): ParsedClass {
  const hi = RANK_CHARS.indexOf(hc[0] as (typeof RANK_CHARS)[number]);
  const lo = RANK_CHARS.indexOf(hc[1] as (typeof RANK_CHARS)[number]);
  const pair = hi === lo;
  const suited = hc.endsWith('s');
  return { hi, lo, pair, suited, gap: hi - lo };
}

/**
 * Heads-Up playability & equity score in [0..100] (approximates HU all-in equity + postflop playability).
 */
export function huHandStrength(hc: string): number {
  const { hi, lo, pair, suited, gap } = parseHandClass(hc);
  if (pair) {
    // 22 -> 56, 77 -> 76, TT -> 88, AA -> 100
    return Math.min(100, 56 + hi * 3.7);
  }

  let score = hi * 3.8 + lo * 2.15;
  if (suited) score += 9.5;
  // Connectedness bonus
  if (gap === 1 && lo >= 2) score += suited ? 7 : 3.5;
  else if (gap === 2 && lo >= 2) score += suited ? 4.5 : 1.5;
  else if (gap === 3 && lo >= 3 && suited) score += 2.2;
  // Broadway synergy
  if (hi >= 8 && lo >= 8) score += 6;
  // Wheel Ace suited bonus
  if (hi === 12 && lo <= 3 && suited) score += 5.5;
  // High-card HU bonus (Ax, Kx, Qx play very strong HU)
  if (hi === 12) score += 8;
  else if (hi === 11) score += 4;
  else if (hi === 10) score += 1.5;

  return Math.max(8, Math.min(97, score));
}

function normalize(raise: number, call: number, fold: number, note: string): StrategyFreqs {
  const r = Math.max(0, raise);
  const c = Math.max(0, call);
  const f = Math.max(0, fold);
  const sum = r + c + f || 1;
  return {
    raise: Math.round((r / sum) * 100) / 100,
    call: Math.round((c / sum) * 100) / 100,
    fold: Math.round((f / sum) * 100) / 100,
    note,
  };
}

function computeStrategy(
  spot: PreflopSpotId,
  depth: StackDepthBB,
  hc: string,
): StrategyFreqs {
  const p = parseHandClass(hc);
  const str = huHandStrength(hc);
  const isWheelAceSuited = p.hi === 12 && p.lo >= 1 && p.lo <= 3 && p.suited;
  const isSuitedConn = p.suited && p.gap <= 2 && p.lo >= 2 && p.hi <= 9;
  const isBroadway = p.hi >= 8 && p.lo >= 8;

  if (spot === 'btn_open') {
    if (depth === 100) {
      if (str >= 54 || p.pair || p.hi === 12 || (p.suited && p.hi >= 7)) {
        return normalize(1, 0, 0, 'Standard 2.5x open IP — strong equity & playability.');
      }
      if (str >= 40) {
        return normalize(0.85, 0.1, 0.05, 'Profitable IP open; occasional limp mix at 100bb.');
      }
      if (str >= 31) {
        return normalize(0.55, 0.15, 0.3, 'Borderline BTN hand — mix raise and fold vs active BB.');
      }
      if (str >= 24) {
        return normalize(0.2, 0.1, 0.7, 'Low offsuit hand — mostly fold, rare steal.');
      }
      return normalize(0, 0, 1, 'Bottom ~14% offsuit trash — pure fold even HU.');
    }

    if (depth === 50) {
      if (p.pair && p.hi >= 8) return normalize(0.9, 0.1, 0, 'Premium pair — raise for value, rare trap limp.');
      if (str >= 58) return normalize(0.85, 0.15, 0, 'Strong open; mix occasional limp to protect limp range.');
      if (str >= 40) return normalize(0.6, 0.35, 0.05, 'Good playability — mix min-raise and limp at 50bb.');
      if (str >= 28) return normalize(0.25, 0.5, 0.25, 'Medium/weak hand — favors limping to see cheap flop IP.');
      return normalize(0.05, 0.2, 0.75, 'Weakest offsuit hands — mostly fold at 50bb.');
    }

    // 25bb HUNL GTO: heavy limp strategy + polarized raises/traps
    if (p.pair && p.hi >= 10) return normalize(0.55, 0.45, 0, 'Monster pair at 25bb — split min-raise & trap limp.');
    if (p.pair && p.hi >= 5) return normalize(0.75, 0.25, 0, 'Medium pair — raise/jam value at 25bb.');
    if (p.pair) return normalize(0.35, 0.65, 0, 'Small pair — limp-call/jam plays cleanly at 25bb.');
    if (p.hi === 12 && p.lo >= 8) return normalize(0.8, 0.2, 0, 'Strong Ace — min-raise or trap limp at 25bb.');
    if (p.hi === 12) return normalize(0.45, 0.55, 0, 'Ax at 25bb — mix raise and limp to defend vs iso.');
    if (str >= 44) return normalize(0.4, 0.6, 0, 'Playable suited/broadway — heavy limp frequency at 25bb.');
    if (str >= 26) return normalize(0.15, 0.65, 0.2, 'Speculative hand — cheap limp IP realizes well at 25bb.');
    return normalize(0, 0.25, 0.75, 'Weakest offsuit trash — mostly fold.');
  }

  if (spot === 'bb_vs_open') {
    const isValue3Bet =
      (p.pair && p.hi >= 6) ||
      (p.hi === 12 && (p.lo >= 8 || (p.suited && p.lo >= 6))) ||
      (p.hi === 11 && p.lo >= 9 && p.suited) ||
      (p.hi === 11 && p.lo === 10);

    const isBluff3Bet =
      isWheelAceSuited ||
      (p.suited && p.hi === 11 && p.lo >= 3 && p.lo <= 6) ||
      (p.suited && p.hi === 10 && p.lo >= 4 && p.lo <= 7) ||
      (isSuitedConn && p.lo >= 3 && p.lo <= 6) ||
      (!p.suited && p.hi === 11 && p.lo === 6) ||
      (!p.suited && p.hi === 10 && p.lo === 7);

    if (isValue3Bet) {
      if ((p.pair && p.hi >= 9) || (p.hi === 12 && p.lo >= 10)) {
        return normalize(0.95, 0.05, 0, 'Core linear 3-bet for value OOP.');
      }
      return normalize(0.7, 0.3, 0, 'Strong value 3-bet; mix calls to protect flatting range.');
    }
    if (isBluff3Bet) {
      const rFreq = depth === 25 ? 0.3 : 0.45;
      return normalize(rFreq, 1 - rFreq - 0.05, 0.05, 'Polarized 3-bet bluff (blocker/playability) mixed with call.');
    }
    if (p.pair) {
      const rFreq = depth === 25 ? 0.45 : 0.2;
      return normalize(rFreq, 1 - rFreq, 0, 'Small/medium pair — mainly defend by calling; occasional 3B/jam.');
    }
    if (str >= 40 || (p.suited && str >= 30)) {
      return normalize(0.08, 0.92, 0, 'Clear BB call with strong HU pot odds and flop equity.');
    }
    if (str >= 29) {
      return normalize(0.05, 0.65, 0.3, 'Marginal offsuit defend — call vs small opens, fold vs large opens.');
    }
    if (str >= 22) {
      return normalize(0.1, 0.25, 0.65, 'Weak offsuit hand — mostly fold OOP, occasional blocker 3-bet.');
    }
    return normalize(0, 0.05, 0.95, 'Bottom offsuit trash — dominated OOP, fold.');
  }

  if (spot === 'btn_vs_3bet') {
    const isValue4Bet =
      (p.pair && p.hi >= 9) ||
      (p.hi === 12 && p.lo === 11) ||
      (p.hi === 12 && p.lo === 10 && p.suited);
    const isBluff4Bet =
      isWheelAceSuited ||
      (p.suited && p.hi === 11 && p.lo >= 7 && p.lo <= 8) ||
      (!p.suited && p.hi === 12 && p.lo === 8) ||
      (!p.suited && p.hi === 11 && p.lo === 9);

    if (isValue4Bet) {
      const r = depth === 25 ? 0.9 : 0.8;
      return normalize(r, 1 - r, 0, 'Premium value 4-bet; slow-play call occasionally IP.');
    }
    if (isBluff4Bet) {
      const r = depth === 25 ? 0.35 : 0.45;
      return normalize(r, 0.35, 0.65 - r, 'Blocker 4-bet bluff — blocks AA/KK/AK while folding cleanly to 5-bet.');
    }
    if (p.pair && p.hi >= 4) {
      return normalize(depth === 25 ? 0.45 : 0.1, depth === 25 ? 0.55 : 0.9, 0, 'Medium pair — profitable call IP (jam mix at 25bb).');
    }
    if (p.pair || (isBroadway && p.suited) || (p.hi === 12 && p.suited) || isSuitedConn) {
      return normalize(0.05, 0.85, 0.1, 'High playability IP — call 3-bet and realize equity.');
    }
    if (str >= 52) {
      return normalize(0.05, 0.7, 0.25, 'Good offsuit broadway/Ace — call most often IP.');
    }
    if (str >= 42) {
      return normalize(0, 0.35, 0.65, 'Borderline vs 3-bet — call occasionally vs aggressive 3-bettors.');
    }
    return normalize(0, 0.05, 0.95, 'Fold bottom of opening range vs 3-bet.');
  }

  if (spot === 'bb_vs_limp') {
    const isValueIso =
      (p.pair && p.hi >= 5) ||
      (p.hi === 12 && (p.lo >= 7 || p.suited)) ||
      (p.hi === 11 && p.lo >= 8) ||
      (p.hi === 10 && p.lo >= 9 && p.suited);
    const isPolarBluffIso =
      (!p.suited && p.hi >= 7 && p.hi <= 10 && p.lo <= 3) ||
      (p.suited && p.hi <= 7 && p.gap >= 3);

    if (isValueIso) {
      const r = p.pair && p.hi >= 9 ? 0.92 : 0.78;
      return normalize(r, 1 - r, 0, 'Value iso-raise (3.5x–4x) to build pot against capped limp range.');
    }
    if (isPolarBluffIso) {
      const r = depth === 25 ? 0.35 : 0.45;
      return normalize(r, 1 - r, 0, 'Polarized iso-bluff — weak equity realization OOP; takes pot down preflop.');
    }
    if (str >= 40) {
      return normalize(0.15, 0.85, 0, 'Medium showdown/playable hand — check behind to see a free flop.');
    }
    return normalize(0.1, 0.9, 0, 'Check behind and see a free flop.');
  }

  // bb_vs_4bet
  const isPremiumJam =
    (p.pair && p.hi >= 10) || (p.hi === 12 && p.lo === 11);
  const isBlockerJam = (p.hi === 12 && p.lo === 3 && p.suited) || (p.hi === 12 && p.lo === 2 && p.suited);
  if (isPremiumJam) {
    return normalize(0.85, 0.15, 0, 'Core 5-bet jam for value; occasional trap call with AA/KK.');
  }
  if (p.pair && p.hi >= 7) {
    return normalize(depth <= 50 ? 0.8 : 0.45, depth <= 50 ? 0.2 : 0.45, depth <= 50 ? 0 : 0.1, 'Strong pocket pair — jam or call 4-bet depending on depth.');
  }
  if (isBlockerJam) {
    return normalize(0.55, 0.1, 0.35, 'Classic A5s/A4s 5-bet bluff — Ace blocker + wheel equity when called.');
  }
  if ((p.hi === 12 && p.lo >= 9 && p.suited) || (p.hi === 11 && p.lo === 10 && p.suited)) {
    return normalize(0.2, 0.65, 0.15, 'Suited broadway — defends well vs 4-bet at 100bb.');
  }
  if (p.pair && p.hi >= 4) {
    return normalize(0.15, 0.45, 0.4, 'Medium-small pair — mixed call/fold vs 4-bet.');
  }
  return normalize(0, 0.05, 0.95, 'Fold 3-bet bluffs and dominated offsuit hands vs 4-bet.');
}

// Memoized cache for instant UI rendering & worker lookups
const STRATEGY_CACHE = new Map<string, Record<string, StrategyFreqs>>();

export function getSpotMatrix(
  spot: PreflopSpotId,
  depth: StackDepthBB,
): Record<string, StrategyFreqs> {
  const key = `${spot}:${depth}`;
  const cached = STRATEGY_CACHE.get(key);
  if (cached) return cached;

  const map: Record<string, StrategyFreqs> = {};
  for (const hc of ALL_HAND_CLASSES) {
    map[hc] = computeStrategy(spot, depth, hc);
  }
  STRATEGY_CACHE.set(key, map);
  return map;
}

export function getPreflopStrategy(
  spot: PreflopSpotId,
  depth: StackDepthBB,
  handClass: string,
): StrategyFreqs {
  return getSpotMatrix(spot, depth)[handClass] ?? { raise: 0, call: 0, fold: 1, note: '' };
}

export function closestStackDepth(effectiveBB: number): StackDepthBB {
  if (effectiveBB <= 36) return 25;
  if (effectiveBB <= 72) return 50;
  return 100;
}

/**
 * Returns aggregate frequencies (combo-weighted across all 1326 combos) for a spot chart.
 */
export function getSpotSummaryFreqs(
  spot: PreflopSpotId,
  depth: StackDepthBB,
): { raisePct: number; callPct: number; foldPct: number } {
  const mat = getSpotMatrix(spot, depth);
  let rCombos = 0;
  let cCombos = 0;
  let fCombos = 0;
  let total = 0;

  for (const hc of ALL_HAND_CLASSES) {
    const combos = hc.length === 2 ? 6 : hc.endsWith('s') ? 4 : 12;
    const s = mat[hc];
    rCombos += s.raise * combos;
    cCombos += s.call * combos;
    fCombos += s.fold * combos;
    total += combos;
  }

  return {
    raisePct: Math.round((rCombos / total) * 100),
    callPct: Math.round((cCombos / total) * 100),
    foldPct: Math.round((fCombos / total) * 100),
  };
}
