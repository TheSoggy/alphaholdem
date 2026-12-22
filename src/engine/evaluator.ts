import type { Card } from './cards';
import { RANK_NAMES, RANK_PLURALS, rankOf, suitOf } from './cards';

export const HAND_CATEGORIES = [
  'High Card',
  'One Pair',
  'Two Pair',
  'Three of a Kind',
  'Straight',
  'Flush',
  'Full House',
  'Four of a Kind',
  'Straight Flush',
  'Royal Flush',
] as const;

export type HandCategory = (typeof HAND_CATEGORIES)[number];

export interface HandEvaluation {
  score: number;
  category: number; // 0..9
  categoryName: HandCategory;
  label: string;
  bestFive: Card[];
}

// Precomputed straight high-rank lookup for 13-bit rank bitmask (bit 0 = 2 ... bit 12 = A)
// Returns highest rank index (3 = 5-high wheel, ..., 12 = A-high broadway) or -1 if no straight.
const STRAIGHT_HIGH = new Int8Array(1 << 13).fill(-1);
(() => {
  for (let mask = 0; mask < 1 << 13; mask++) {
    let best = -1;
    // Check A-high down to 6-high
    for (let hi = 12; hi >= 4; hi--) {
      const pattern = 0x1f << (hi - 4);
      if ((mask & pattern) === pattern) {
        best = hi;
        break;
      }
    }
    // Check wheel A-2-3-4-5: bits 12, 0, 1, 2, 3 = 0x100f
    if (best === -1 && (mask & 0x100f) === 0x100f) {
      best = 3;
    }
    STRAIGHT_HIGH[mask] = best;
  }
})();

// Precomputed top-5 rank kickers packed into 20 bits (4 bits per rank) for any 13-bit mask with >=5 bits
const TOP5_PACKED = new Int32Array(1 << 13);
(() => {
  for (let mask = 0; mask < 1 << 13; mask++) {
    let packed = 0;
    let taken = 0;
    for (let r = 12; r >= 0 && taken < 5; r--) {
      if (mask & (1 << r)) {
        packed = (packed << 4) | r;
        taken++;
      }
    }
    TOP5_PACKED[mask] = packed;
  }
})();

function packScore(cat: number, r0: number, r1 = 0, r2 = 0, r3 = 0, r4 = 0): number {
  return (cat << 20) | (r0 << 16) | (r1 << 12) | (r2 << 8) | (r3 << 4) | r4;
}

/**
 * Ultra-fast score-only evaluator for 5, 6, or 7 cards (zero heap allocations).
 * Suitable for high-throughput Monte Carlo equity simulations.
 */
export function evaluateCardsFast(cards: readonly Card[]): number {
  const n = cards.length;
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  let s3 = 0;
  let c0 = 0;
  let c1 = 0;
  let c2 = 0;
  let c3 = 0;
  let allMask = 0;

  // Pack rank counts into two 32-bit integers (3 bits per rank: r 0..9 in lo, r 10..12 in hi)
  let cntLo = 0;
  let cntHi = 0;

  for (let i = 0; i < n; i++) {
    const c = cards[i];
    const r = c >> 2;
    const s = c & 3;
    const bit = 1 << r;
    allMask |= bit;
    if (s === 0) {
      s0 |= bit;
      c0++;
    } else if (s === 1) {
      s1 |= bit;
      c1++;
    } else if (s === 2) {
      s2 |= bit;
      c2++;
    } else {
      s3 |= bit;
      c3++;
    }
    if (r < 10) {
      cntLo += 1 << (r * 3);
    } else {
      cntHi += 1 << ((r - 10) * 3);
    }
  }

  // Check Flush & Straight Flush
  let flushMask = 0;
  if (c0 >= 5) flushMask = s0;
  else if (c1 >= 5) flushMask = s1;
  else if (c2 >= 5) flushMask = s2;
  else if (c3 >= 5) flushMask = s3;

  if (flushMask !== 0) {
    const sfHi = STRAIGHT_HIGH[flushMask];
    if (sfHi >= 0) {
      const cat = sfHi === 12 ? 9 : 8;
      return (cat << 20) | (sfHi << 16);
    }
  }

  // Classify ranks by multiplicity (quads, trips, pairs, singles) descending
  let quad = -1;
  let trip1 = -1;
  let trip2 = -1;
  let pair1 = -1;
  let pair2 = -1;

  for (let r = 12; r >= 0; r--) {
    const count = r < 10 ? (cntLo >>> (r * 3)) & 7 : (cntHi >>> ((r - 10) * 3)) & 7;
    if (count === 4) {
      quad = r;
    } else if (count === 3) {
      if (trip1 < 0) trip1 = r;
      else if (trip2 < 0) trip2 = r;
    } else if (count === 2) {
      if (pair1 < 0) pair1 = r;
      else if (pair2 < 0) pair2 = r;
    }
  }

  // 7: Four of a Kind
  if (quad >= 0) {
    let kicker = 0;
    for (let r = 12; r >= 0; r--) {
      if (r !== quad && (allMask & (1 << r))) {
        kicker = r;
        break;
      }
    }
    return packScore(7, quad, kicker);
  }

  // 6: Full House
  if (trip1 >= 0 && (trip2 >= 0 || pair1 >= 0)) {
    const fhPair = trip2 > pair1 ? trip2 : pair1;
    return packScore(6, trip1, fhPair);
  }

  // 5: Flush
  if (flushMask !== 0) {
    return (5 << 20) | TOP5_PACKED[flushMask];
  }

  // 4: Straight
  const stHi = STRAIGHT_HIGH[allMask];
  if (stHi >= 0) {
    return packScore(4, stHi);
  }

  // 3: Three of a Kind
  if (trip1 >= 0) {
    let k1 = 0;
    let k2 = 0;
    let found = 0;
    for (let r = 12; r >= 0; r--) {
      if (r !== trip1 && (allMask & (1 << r))) {
        if (found === 0) k1 = r;
        else {
          k2 = r;
          break;
        }
        found++;
      }
    }
    return packScore(3, trip1, k1, k2);
  }

  // 2: Two Pair
  if (pair1 >= 0 && pair2 >= 0) {
    let kicker = 0;
    for (let r = 12; r >= 0; r--) {
      if (r !== pair1 && r !== pair2 && (allMask & (1 << r))) {
        kicker = r;
        break;
      }
    }
    return packScore(2, pair1, pair2, kicker);
  }

  // 1: One Pair
  if (pair1 >= 0) {
    let k1 = 0;
    let k2 = 0;
    let k3 = 0;
    let found = 0;
    for (let r = 12; r >= 0; r--) {
      if (r !== pair1 && (allMask & (1 << r))) {
        if (found === 0) k1 = r;
        else if (found === 1) k2 = r;
        else {
          k3 = r;
          break;
        }
        found++;
      }
    }
    return packScore(1, pair1, k1, k2, k3);
  }

  // 0: High Card
  return TOP5_PACKED[allMask];
}

/**
 * Full evaluation returning score, category, human label, and exact best 5 cards.
 */
export function evaluateHand(cards: readonly Card[]): HandEvaluation {
  if (cards.length < 5) {
    // Preflop or <5 cards fallback description
    const sorted = [...cards].sort((a, b) => rankOf(b) - rankOf(a));
    if (sorted.length === 2 && rankOf(sorted[0]) === rankOf(sorted[1])) {
      const r = rankOf(sorted[0]);
      return {
        score: packScore(1, r),
        category: 1,
        categoryName: 'One Pair',
        label: `Pocket ${RANK_PLURALS[r]}`,
        bestFive: sorted,
      };
    }
    const hi = sorted.length > 0 ? rankOf(sorted[0]) : 0;
    return {
      score: packScore(0, hi),
      category: 0,
      categoryName: 'High Card',
      label: sorted.length > 0 ? `${RANK_NAMES[hi]} High` : 'High Card',
      bestFive: sorted,
    };
  }

  const score = evaluateCardsFast(cards);
  const category = score >>> 20;
  const r0 = (score >>> 16) & 0xf;
  const r1 = (score >>> 12) & 0xf;
  const r2 = (score >>> 8) & 0xf;
  const r3 = (score >>> 4) & 0xf;
  const r4 = score & 0xf;

  const sortedDesc = [...cards].sort((a, b) => rankOf(b) - rankOf(a));
  const pickByRank = (r: number, count: number, suitFilter = -1): Card[] => {
    const out: Card[] = [];
    for (const c of sortedDesc) {
      if (rankOf(c) === r && (suitFilter < 0 || suitOf(c) === suitFilter)) {
        out.push(c);
        if (out.length === count) break;
      }
    }
    return out;
  };

  let bestFive: Card[] = [];
  let label: string;

  if (category === 9 || category === 8) {
    // Find flush suit
    let flushSuit = 0;
    for (let s = 0; s < 4; s++) {
      if (sortedDesc.filter((c) => suitOf(c) === s).length >= 5) {
        flushSuit = s;
        break;
      }
    }
    const ranks =
      r0 === 3 ? [3, 2, 1, 0, 12] : [r0, r0 - 1, r0 - 2, r0 - 3, r0 - 4];
    bestFive = ranks.flatMap((r) => pickByRank(r, 1, flushSuit));
    label = category === 9 ? 'Royal Flush' : `Straight Flush, ${RANK_NAMES[r0]} High`;
  } else if (category === 7) {
    bestFive = [...pickByRank(r0, 4), ...pickByRank(r1, 1)];
    label = `Four of a Kind, ${RANK_PLURALS[r0]}`;
  } else if (category === 6) {
    bestFive = [...pickByRank(r0, 3), ...pickByRank(r1, 2)];
    label = `Full House, ${RANK_PLURALS[r0]} full of ${RANK_PLURALS[r1]}`;
  } else if (category === 5) {
    let flushSuit = 0;
    for (let s = 0; s < 4; s++) {
      if (sortedDesc.filter((c) => suitOf(c) === s).length >= 5) {
        flushSuit = s;
        break;
      }
    }
    bestFive = sortedDesc.filter((c) => suitOf(c) === flushSuit).slice(0, 5);
    label = `Flush, ${RANK_NAMES[r0]} High`;
  } else if (category === 4) {
    const ranks =
      r0 === 3 ? [3, 2, 1, 0, 12] : [r0, r0 - 1, r0 - 2, r0 - 3, r0 - 4];
    bestFive = ranks.flatMap((r) => pickByRank(r, 1));
    label = `Straight, ${RANK_NAMES[r0]} High`;
  } else if (category === 3) {
    bestFive = [...pickByRank(r0, 3), ...pickByRank(r1, 1), ...pickByRank(r2, 1)];
    label = `Three of a Kind, ${RANK_PLURALS[r0]}`;
  } else if (category === 2) {
    bestFive = [...pickByRank(r0, 2), ...pickByRank(r1, 2), ...pickByRank(r2, 1)];
    label = `Two Pair, ${RANK_PLURALS[r0]} & ${RANK_PLURALS[r1]}`;
  } else if (category === 1) {
    bestFive = [
      ...pickByRank(r0, 2),
      ...pickByRank(r1, 1),
      ...pickByRank(r2, 1),
      ...pickByRank(r3, 1),
    ];
    label = `Pair of ${RANK_PLURALS[r0]}`;
  } else {
    bestFive = [r0, r1, r2, r3, r4].flatMap((r) => pickByRank(r, 1));
    label = `${RANK_NAMES[r0]} High`;
  }

  return {
    score,
    category,
    categoryName: HAND_CATEGORIES[category],
    label,
    bestFive,
  };
}
