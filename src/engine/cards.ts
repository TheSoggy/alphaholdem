export type Card = number; // 0..51: rank = c >> 2 (0=2..12=A), suit = c & 3 (0=c,1=d,2=h,3=s)

export const RANK_CHARS = ['2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A'] as const;
export const RANK_NAMES = [
  'Deuce',
  'Three',
  'Four',
  'Five',
  'Six',
  'Seven',
  'Eight',
  'Nine',
  'Ten',
  'Jack',
  'Queen',
  'King',
  'Ace',
] as const;
export const RANK_PLURALS = [
  'Deuces',
  'Threes',
  'Fours',
  'Fives',
  'Sixes',
  'Sevens',
  'Eights',
  'Nines',
  'Tens',
  'Jacks',
  'Queens',
  'Kings',
  'Aces',
] as const;

export const SUIT_CHARS = ['c', 'd', 'h', 's'] as const;
export const SUIT_SYMBOLS = ['♣', '♦', '♥', '♠'] as const;

export function makeCard(rank: number, suit: number): Card {
  return (rank << 2) | suit;
}

export function rankOf(card: Card): number {
  return card >> 2;
}

export function suitOf(card: Card): number {
  return card & 3;
}

export function cardToString(card: Card): string {
  return `${RANK_CHARS[rankOf(card)]}${SUIT_CHARS[suitOf(card)]}`;
}

export function cardToPretty(card: Card): string {
  return `${RANK_CHARS[rankOf(card)]}${SUIT_SYMBOLS[suitOf(card)]}`;
}

export function parseCard(str: string): Card {
  const s = str.trim();
  if (s.length !== 2) throw new Error(`Invalid card: ${str}`);
  const r = RANK_CHARS.indexOf(s[0].toUpperCase() as (typeof RANK_CHARS)[number]);
  const suit = SUIT_CHARS.indexOf(s[1].toLowerCase() as (typeof SUIT_CHARS)[number]);
  if (r < 0 || suit < 0) throw new Error(`Invalid card: ${str}`);
  return makeCard(r, suit);
}

export function parseCards(str: string): Card[] {
  const cleaned = str.trim();
  if (!cleaned) return [];
  const tokens = cleaned.includes(' ')
    ? cleaned.split(/\s+/)
    : (cleaned.match(/.{1,2}/g) ?? []);
  return tokens.map(parseCard);
}

export function createDeck(): Card[] {
  const deck: Card[] = new Array(52);
  for (let i = 0; i < 52; i++) deck[i] = i;
  return deck;
}

export function shuffleDeck(rng: () => number = Math.random): Card[] {
  const deck = createDeck();
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = deck[i];
    deck[i] = deck[j];
    deck[j] = tmp;
  }
  return deck;
}

export function createRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Canonical 169-hand notation: "AA", "AKs", "AKo", etc.
 */
export function handClassOf(c1: Card, c2: Card): string {
  const r1 = rankOf(c1);
  const r2 = rankOf(c2);
  const hi = Math.max(r1, r2);
  const lo = Math.min(r1, r2);
  const hiChar = RANK_CHARS[hi];
  const loChar = RANK_CHARS[lo];
  if (hi === lo) return `${hiChar}${loChar}`;
  return suitOf(c1) === suitOf(c2) ? `${hiChar}${loChar}s` : `${hiChar}${loChar}o`;
}

/** Grid label at (row, col) where 0=A, 12=2. Upper triangle = suited, lower = offsuit. */
export function matrixCellLabel(row: number, col: number): string {
  const r1 = 12 - row;
  const r2 = 12 - col;
  if (row === col) return `${RANK_CHARS[r1]}${RANK_CHARS[r2]}`;
  if (row < col) return `${RANK_CHARS[r1]}${RANK_CHARS[r2]}s`;
  return `${RANK_CHARS[r2]}${RANK_CHARS[r1]}o`;
}

/** Returns all concrete 2-card combos belonging to a hand class like "AKs", "QQ", "T9o". */
export function expandHandClass(handClass: string): [Card, Card][] {
  const hi = RANK_CHARS.indexOf(handClass[0] as (typeof RANK_CHARS)[number]);
  const lo = RANK_CHARS.indexOf(handClass[1] as (typeof RANK_CHARS)[number]);
  const suffix = handClass[2] ?? '';
  const combos: [Card, Card][] = [];
  if (hi === lo) {
    for (let s1 = 0; s1 < 4; s1++) {
      for (let s2 = s1 + 1; s2 < 4; s2++) {
        combos.push([makeCard(hi, s1), makeCard(lo, s2)]);
      }
    }
  } else if (suffix === 's') {
    for (let s = 0; s < 4; s++) {
      combos.push([makeCard(hi, s), makeCard(lo, s)]);
    }
  } else {
    for (let s1 = 0; s1 < 4; s1++) {
      for (let s2 = 0; s2 < 4; s2++) {
        if (s1 !== s2) combos.push([makeCard(hi, s1), makeCard(lo, s2)]);
      }
    }
  }
  return combos;
}

export const ALL_HAND_CLASSES: string[] = (() => {
  const res: string[] = [];
  for (let r = 0; r < 13; r++) {
    for (let c = 0; c < 13; c++) {
      res.push(matrixCellLabel(r, c));
    }
  }
  return res;
})();
