/**
 * External Hand History Importer for AlphaHoldem.
 * Supports:
 *  - PokerStars / GGPoker / ACR / Ignition standard `.txt` hand histories
 *  - PokerNow `.txt` logs and exported `.csv` logs (newest-first or chronological)
 *  - AlphaHoldem native exported hand text
 */

import type { Card } from './cards';
import { parseCard } from './cards';
import { applyAction, createHand, getLegalActions, roundChips } from './game';
import type { ActionType, SavedHand, SeatIndex } from './types';

export interface ImportResult {
  hands: SavedHand[];
  errors: string[];
  format: 'PokerStars / GG' | 'PokerNow' | 'AlphaHoldem' | 'Unknown';
}

export const SAMPLE_POKERSTARS_HAND = `PokerStars Hand #24981042101: Hold'em No Limit ($1/$2 USD) - 2026/04/12 20:14:05 ET
Table 'AlphaHU' 2-max Seat #1 is the button
Seat 1: Hero ($200 in chips)
Seat 2: Villain ($200 in chips)
Hero: posts small blind $1
Villain: posts big blind $2
*** HOLE CARDS ***
Dealt to Hero [As Kd]
Hero: raises $3 to $5
Villain: raises $13 to $18
Hero: calls $13
*** FLOP *** [Ks 9h 4d]
Villain: bets $12
Hero: calls $12
*** TURN *** [Ks 9h 4d] [2c]
Villain: bets $36
Hero: calls $36
*** RIVER *** [Ks 9h 4d 2c] [7s]
Villain: bets $64
Hero: calls $64
*** SHOW DOWN ***
Villain: shows [Qs Js] (high card King)
Hero: shows [As Kd] (a pair of Kings)
Hero collected $260 from pot`;

const SUIT_MAP: Record<string, string> = {
  '♣': 'c',
  '♦': 'd',
  '♥': 'h',
  '♠': 's',
};

function parseFlexibleCard(raw: string): Card | null {
  let s = raw.trim().replace(/[,[\]()]/g, '');
  if (!s) return null;
  for (const [sym, ch] of Object.entries(SUIT_MAP)) {
    s = s.replace(sym, ch);
  }
  if (s.startsWith('10') && s.length === 3) {
    s = `T${s[2]}`;
  }
  if (s.length !== 2) return null;
  try {
    return parseCard(s[0].toUpperCase() + s[1].toLowerCase());
  } catch {
    return null;
  }
}

function parseCardsFromBracket(str: string): Card[] {
  const tokens = str
    .replace(/[[\],]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const out: Card[] = [];
  for (const t of tokens) {
    const c = parseFlexibleCard(t);
    if (c !== null) out.push(c);
  }
  return out;
}

function parseAmount(raw: string): number {
  const cleaned = raw.replace(/[$,€£,\s]/g, '');
  const n = Number.parseFloat(cleaned);
  return Number.isFinite(n) ? n : 0;
}

interface ParsedActionStep {
  actor: string;
  type: ActionType;
  /** For raises/bets: target streetTotal (if known); for calls: ignored (engine computes) */
  streetTotal?: number;
  /** For raises/bets where only added chips were logged */
  addedAmount?: number;
}

interface ParsedRawHand {
  handNumber: number;
  smallBlind: number;
  bigBlind: number;
  players: [string, string]; // seat 0, seat 1
  stacks: [number, number];
  buttonSeat: SeatIndex;
  heroSeat: SeatIndex;
  heroCards: [Card, Card];
  villainCards: [Card, Card] | null;
  board: Card[];
  actions: ParsedActionStep[];
}

function buildValidatedSavedHand(raw: ParsedRawHand, index: number): SavedHand {
  const used = new Set<Card>([...raw.heroCards, ...raw.board]);
  if (raw.villainCards) {
    used.add(raw.villainCards[0]);
    used.add(raw.villainCards[1]);
  }
  const unused: Card[] = [];
  for (let c = 0; c < 52; c++) {
    if (!used.has(c)) unused.push(c);
  }

  const villainCards: [Card, Card] = raw.villainCards ?? [unused.pop()!, unused.pop()!];
  const hole0: [Card, Card] = raw.heroSeat === 0 ? raw.heroCards : villainCards;
  const hole1: [Card, Card] = raw.heroSeat === 1 ? raw.heroCards : villainCards;

  const dealOrder: Card[] = [hole0[0], hole0[1], hole1[0], hole1[1]];
  const pad = (idx: number) => raw.board[idx] ?? unused.pop()!;
  dealOrder.push(unused.pop()!, pad(0), pad(1), pad(2));
  dealOrder.push(unused.pop()!, pad(3));
  dealOrder.push(unused.pop()!, pad(4));
  const fixedDeck = [...unused, ...dealOrder.reverse()];

  const bb = Math.max(0.01, raw.bigBlind);
  const sb = Math.max(0.01, raw.smallBlind);
  const s0 = Math.max(bb * 2, raw.stacks[0]);
  const s1 = Math.max(bb * 2, raw.stacks[1]);

  let state = createHand({
    handNumber: raw.handNumber,
    config: {
      format: 'cash',
      smallBlind: sb,
      bigBlind: bb,
      startingStack: Math.max(s0, s1),
      autoTopUp: false,
      sngHandsPerLevel: 8,
    },
    buttonSeat: raw.buttonSeat,
    stacks: [s0, s1],
    names: raw.players,
    fixedDeck,
  });

  for (const step of raw.actions) {
    if (state.result || state.toAct === null) break;
    const seat = state.toAct;
    const legal = getLegalActions(state, seat);

    try {
      if (step.type === 'fold') {
        if (legal.canFold) state = applyAction(state, { type: 'fold' });
        else if (legal.canCheck) state = applyAction(state, { type: 'check' });
      } else if (step.type === 'check') {
        if (legal.canCheck) state = applyAction(state, { type: 'check' });
        else if (legal.canCall) state = applyAction(state, { type: 'call' });
      } else if (step.type === 'call') {
        if (legal.canCall) state = applyAction(state, { type: 'call' });
        else if (legal.canCheck) state = applyAction(state, { type: 'check' });
      } else if (step.type === 'all_in') {
        if (legal.maxAdd > 0) {
          state = applyAction(state, { type: 'all_in', amount: legal.maxRaiseTo });
        } else if (legal.canCall) {
          state = applyAction(state, { type: 'call' });
        }
      } else if (step.type === 'bet' || step.type === 'raise') {
        const p = state.players[seat];
        let targetTotal =
          step.streetTotal !== undefined
            ? step.streetTotal
            : roundChips(p.streetBet + (step.addedAmount ?? bb));
        if (targetTotal >= legal.maxRaiseTo - 1e-6) {
          state = applyAction(state, { type: 'all_in', amount: legal.maxRaiseTo });
        } else if (legal.canBet || legal.canRaise) {
          targetTotal = Math.max(legal.minRaiseTo, Math.min(legal.maxRaiseTo, roundChips(targetTotal)));
          state = applyAction(state, {
            type: legal.canBet ? 'bet' : 'raise',
            amount: targetTotal,
          });
        } else if (legal.canCall) {
          state = applyAction(state, { type: 'call' });
        }
      }
    } catch {
      // Gracefully skip malformed step while keeping earlier valid actions
    }
  }

  // Ensure hand finishes cleanly so SavedHand always has a valid HandResult
  let guard = 0;
  while (!state.result && state.toAct !== null && guard++ < 12) {
    const leg = getLegalActions(state, state.toAct);
    if (leg.canCheck) state = applyAction(state, { type: 'check' });
    else if (leg.canFold) state = applyAction(state, { type: 'fold' });
    else state = applyAction(state, { type: 'call' });
  }

  const oppSeat: SeatIndex = raw.heroSeat === 0 ? 1 : 0;
  return {
    id: `imp_${Date.now()}_${index}_${raw.handNumber}`,
    handNumber: raw.handNumber,
    timestamp: Date.now() - index * 1000,
    mode: 'online',
    opponentName: raw.players[oppSeat],
    smallBlind: sb,
    bigBlind: bb,
    buttonSeat: raw.buttonSeat,
    heroSeat: raw.heroSeat,
    startingStacks: [s0, s1],
    holeCards: [hole0, hole1],
    board: state.board,
    actions: state.actions,
    result: state.result!,
  };
}

function parsePokerStarsBlock(block: string, handIdx: number, heroNameHint?: string): ParsedRawHand | null {
  const lines = block
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 5) return null;

  const header = lines[0];
  const numMatch = header.match(/#(?:HD|RC|TM|SG)?(\d+)/i);
  const handNumber = numMatch ? Number.parseInt(numMatch[1].slice(-6), 10) : handIdx + 1;

  const blindsMatch = header.match(/\((?:[$€£]?)([\d.]+)\/(?:[$€£]?)([\d.]+)/);
  let smallBlind = blindsMatch ? parseAmount(blindsMatch[1]) : 1;
  let bigBlind = blindsMatch ? parseAmount(blindsMatch[2]) : 2;

  let buttonSeatNum = -1;
  const seats: { seatNum: number; name: string; stack: number }[] = [];

  for (const line of lines) {
    const btnM = line.match(/Seat #(\d+) is the button/i);
    if (btnM) buttonSeatNum = Number.parseInt(btnM[1], 10);

    const seatM = line.match(/^Seat (\d+):\s+(.+?)\s+\((?:[$€£]?)([\d.,]+)\s+in chips/i);
    if (seatM) {
      seats.push({
        seatNum: Number.parseInt(seatM[1], 10),
        name: seatM[2].trim(),
        stack: parseAmount(seatM[3]),
      });
    }
  }

  if (seats.length < 2) return null;

  let heroName = heroNameHint ?? '';
  let heroCards: [Card, Card] | null = null;
  let villainCards: [Card, Card] | null = null;
  const board: Card[] = [];
  const actions: ParsedActionStep[] = [];
  let sbPoster = '';

  for (const line of lines) {
    const dealtM = line.match(/^Dealt to (.+?)\s+\[([^\]]+)\]/i);
    if (dealtM) {
      heroName = dealtM[1].trim();
      const cards = parseCardsFromBracket(dealtM[2]);
      if (cards.length === 2) heroCards = [cards[0], cards[1]];
      continue;
    }

    const flopM = line.match(/^\*\*\* FLOP \*\*\*\s+\[([^\]]+)\]/i);
    if (flopM) {
      const c = parseCardsFromBracket(flopM[1]);
      if (c.length === 3) board.push(...c);
      continue;
    }
    const turnM = line.match(/^\*\*\* TURN \*\*\*\s+\[[^\]]+\]\s+\[([^\]]+)\]/i);
    if (turnM) {
      const c = parseCardsFromBracket(turnM[1]);
      if (c.length >= 1) board.push(c[0]);
      continue;
    }
    const riverM = line.match(/^\*\*\* RIVER \*\*\*\s+\[[^\]]+\]\s+\[([^\]]+)\]/i);
    if (riverM) {
      const c = parseCardsFromBracket(riverM[1]);
      if (c.length >= 1) board.push(c[0]);
      continue;
    }

    const sbM = line.match(/^(.+?):\s+posts small blind\s+([$€£]?[\d.,]+)/i);
    if (sbM) {
      sbPoster = sbM[1].trim();
      smallBlind = parseAmount(sbM[2]) || smallBlind;
      continue;
    }
    const bbM = line.match(/^(.+?):\s+posts big blind\s+([$€£]?[\d.,]+)/i);
    if (bbM) {
      bigBlind = parseAmount(bbM[2]) || bigBlind;
      continue;
    }

    const showM = line.match(/^(.+?):\s+shows\s+\[([^\]]+)\]/i);
    if (showM) {
      const actor = showM[1].trim();
      const cards = parseCardsFromBracket(showM[2]);
      if (cards.length === 2) {
        if (actor === heroName) heroCards = [cards[0], cards[1]];
        else villainCards = [cards[0], cards[1]];
      }
      continue;
    }

    // Parse actions (ignore summary/showdown lines)
    const actM = line.match(/^([^:]+):\s+(folds|checks|calls|bets|raises)(.*)$/i);
    if (actM) {
      const actor = actM[1].trim();
      const verb = actM[2].toLowerCase();
      const rest = actM[3] ?? '';
      const isAllIn = /all-in/i.test(rest);

      if (verb === 'folds') {
        actions.push({ actor, type: 'fold' });
      } else if (verb === 'checks') {
        actions.push({ actor, type: 'check' });
      } else if (verb === 'calls') {
        actions.push({ actor, type: 'call' });
      } else if (verb === 'bets') {
        const amtM = rest.match(/([$€£]?[\d.,]+)/);
        const amt = amtM ? parseAmount(amtM[1]) : bigBlind;
        actions.push({ actor, type: isAllIn ? 'all_in' : 'bet', streetTotal: amt });
      } else if (verb === 'raises') {
        const toM = rest.match(/to\s+([$€£]?[\d.,]+)/i);
        const firstM = rest.match(/([$€£]?[\d.,]+)/);
        const total = toM ? parseAmount(toM[1]) : firstM ? parseAmount(firstM[1]) : bigBlind * 2;
        actions.push({ actor, type: isAllIn ? 'all_in' : 'raise', streetTotal: total });
      }
    }
  }

  if (!heroCards) return null;

  // Find the 2 HU active players (Hero + primary opponent)
  const heroSeatObj =
    seats.find((s) => s.name === heroName) ?? seats[0];
  const oppSeatObj =
    seats.find((s) => s.name !== heroSeatObj.name && actions.some((a) => a.actor === s.name)) ??
    seats.find((s) => s.name !== heroSeatObj.name);
  if (!oppSeatObj) return null;

  const players: [string, string] = [heroSeatObj.name, oppSeatObj.name];
  const stacks: [number, number] = [heroSeatObj.stack, oppSeatObj.stack];
  const heroSeat: SeatIndex = 0;

  // In HUNL, SB poster === button
  let buttonSeat: SeatIndex = 0;
  if (sbPoster) {
    buttonSeat = sbPoster === players[0] ? 0 : 1;
  } else if (buttonSeatNum === oppSeatObj.seatNum) {
    buttonSeat = 1;
  }

  const validActors = new Set(players);
  return {
    handNumber,
    smallBlind,
    bigBlind,
    players,
    stacks,
    buttonSeat,
    heroSeat,
    heroCards,
    villainCards,
    board,
    actions: actions.filter((a) => validActors.has(a.actor)),
  };
}

function parseCsvLines(text: string): string[] {
  const rawLines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (rawLines.length < 2 || !/^"?entry"?\s*,/i.test(rawLines[0])) {
    return rawLines;
  }
  const rows: { entry: string; order: number }[] = [];
  for (let i = 1; i < rawLines.length; i++) {
    const line = rawLines[i];
    // Strip trailing ,<timestamp>,<order> from PokerNow CSV rows
    const tailM = line.match(/,([^,]*),(-?\d+)\s*$/);
    const order = tailM ? Number.parseInt(tailM[2], 10) : i;
    let entry = tailM ? line.slice(0, tailM.index).trim() : line.trim();
    // Unwrap outer RFC-4180 quotes if the entire entry field is quoted
    if (entry.startsWith('"') && entry.endsWith('"') && entry.length >= 2) {
      entry = entry.slice(1, -1).replace(/""/g, '"');
    } else {
      entry = entry.replace(/""/g, '"');
    }
    if (entry) rows.push({ entry, order });
  }
  rows.sort((a, b) => a.order - b.order);
  return rows.map((r) => r.entry);
}

function parsePokerNowHands(text: string): ParsedRawHand[] {
  const lines = parseCsvLines(text);
  const blocks: string[][] = [];
  let current: string[] = [];

  for (const line of lines) {
    if (/^--\s*starting hand/i.test(line)) {
      if (current.length > 0) blocks.push(current);
      current = [line];
    } else if (current.length > 0) {
      current.push(line);
    }
  }
  if (current.length > 0) blocks.push(current);

  const results: ParsedRawHand[] = [];
  for (let idx = 0; idx < blocks.length; idx++) {
    const block = blocks[idx];
    const headerM = block[0].match(/#(\d+)/);
    const handNumber = headerM ? Number.parseInt(headerM[1], 10) : idx + 1;

    const seatMap = new Map<string, number>();
    let sbPoster = '';
    let sb = 1;
    let bb = 2;
    let heroCards: [Card, Card] | null = null;
    let heroName = '';
    let villainCards: [Card, Card] | null = null;
    const board: Card[] = [];
    const actions: ParsedActionStep[] = [];

    for (const line of block) {
      if (/^Player stacks:/i.test(line)) {
        const matches = line.matchAll(/#\d+\s+"([^"]+)"\s+\(([\d.]+)\)/g);
        for (const m of matches) {
          seatMap.set(m[1].trim(), parseAmount(m[2]));
        }
        continue;
      }

      const yourM = line.match(/^Your hand is\s+(.+)$/i);
      if (yourM) {
        const c = parseCardsFromBracket(yourM[1]);
        if (c.length === 2) heroCards = [c[0], c[1]];
        continue;
      }

      const sbM = line.match(/^"([^"]+)"\s+posts a small blind of\s+([\d.]+)/i);
      if (sbM) {
        sbPoster = sbM[1].trim();
        sb = parseAmount(sbM[2]) || 1;
        continue;
      }
      const bbM = line.match(/^"([^"]+)"\s+posts a big blind of\s+([\d.]+)/i);
      if (bbM) {
        bb = parseAmount(bbM[2]) || 2;
        continue;
      }

      const flopM = line.match(/^Flop:\s+\[([^\]]+)\]/i);
      if (flopM) {
        const c = parseCardsFromBracket(flopM[1]);
        if (c.length === 3) board.push(...c);
        continue;
      }
      const turnM = line.match(/^Turn:\s+.*\[([^\]]+)\]\s*$/i);
      if (turnM) {
        const c = parseCardsFromBracket(turnM[1]);
        if (c.length >= 1) board.push(c[c.length - 1]);
        continue;
      }
      const riverM = line.match(/^River:\s+.*\[([^\]]+)\]\s*$/i);
      if (riverM) {
        const c = parseCardsFromBracket(riverM[1]);
        if (c.length >= 1) board.push(c[c.length - 1]);
        continue;
      }

      const showM = line.match(/^"([^"]+)"\s+shows a\s+(.+?)\.?$/i);
      if (showM) {
        const c = parseCardsFromBracket(showM[2]);
        if (c.length === 2) {
          if (heroCards && c[0] === heroCards[0] && c[1] === heroCards[1]) {
            heroName = showM[1].trim();
          } else {
            villainCards = [c[0], c[1]];
          }
        }
        continue;
      }

      const actM = line.match(/^"([^"]+)"\s+(folds|checks|calls|bets|raises)(.*)$/i);
      if (actM) {
        const actor = actM[1].trim();
        const verb = actM[2].toLowerCase();
        const rest = actM[3] ?? '';
        const isAllIn = /all in/i.test(rest);
        if (verb === 'folds') actions.push({ actor, type: 'fold' });
        else if (verb === 'checks') actions.push({ actor, type: 'check' });
        else if (verb === 'calls') actions.push({ actor, type: 'call' });
        else if (verb === 'bets') {
          const amtM = rest.match(/([\d.]+)/);
          actions.push({
            actor,
            type: isAllIn ? 'all_in' : 'bet',
            streetTotal: amtM ? parseAmount(amtM[1]) : bb,
          });
        } else if (verb === 'raises') {
          const amtM = rest.match(/to\s+([\d.]+)/i) ?? rest.match(/([\d.]+)/);
          actions.push({
            actor,
            type: isAllIn ? 'all_in' : 'raise',
            streetTotal: amtM ? parseAmount(amtM[1]) : bb * 2,
          });
        }
      }
    }

    if (!heroCards || seatMap.size < 2) continue;
    const entries = Array.from(seatMap.entries());
    const p0Name = heroName && seatMap.has(heroName) ? heroName : entries[0][0];
    const p1Entry = entries.find(([n]) => n !== p0Name);
    if (!p1Entry) continue;

    const cleanName = (n: string) => n.split('@')[0].trim() || n;
    const rawNames: [string, string] = [p0Name, p1Entry[0]];
    const displayNames: [string, string] = [cleanName(p0Name), cleanName(p1Entry[0])];

    results.push({
      handNumber,
      smallBlind: sb,
      bigBlind: bb,
      players: displayNames,
      stacks: [seatMap.get(p0Name) ?? bb * 100, p1Entry[1]],
      buttonSeat: sbPoster === rawNames[1] ? 1 : 0,
      heroSeat: 0,
      heroCards,
      villainCards,
      board,
      actions: actions
        .filter((a) => a.actor === rawNames[0] || a.actor === rawNames[1])
        .map((a) => ({
          ...a,
          actor: a.actor === rawNames[0] ? displayNames[0] : displayNames[1],
        })),
    });
  }
  return results;
}

function parseAlphaHoldemBlock(block: string, idx: number): ParsedRawHand | null {
  const lines = block
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const headM = lines[0]?.match(/AlphaHoldem Hand #(\d+)\s+\(([\d.]+)\/([\d.]+)/i);
  if (!headM) return null;

  const handNumber = Number.parseInt(headM[1], 10) || idx + 1;
  const sb = parseAmount(headM[2]) || 1;
  const bb = parseAmount(headM[3]) || 2;

  let heroIsBtn = true;
  let heroCards: [Card, Card] | null = null;
  let oppName = 'Villain';
  let villainCards: [Card, Card] | null = null;
  let board: Card[] = [];
  const actions: ParsedActionStep[] = [];

  for (const line of lines.slice(1)) {
    const heroM = line.match(/^Hero\s+\((BTN|BB)\):\s+(.+)$/i);
    if (heroM) {
      heroIsBtn = heroM[1].toUpperCase() === 'BTN';
      const c = parseCardsFromBracket(heroM[2]);
      if (c.length === 2) heroCards = [c[0], c[1]];
      continue;
    }
    const boardM = line.match(/^Board:\s+(.+)$/i);
    if (boardM) {
      if (!/none/i.test(boardM[1])) board = parseCardsFromBracket(boardM[1]);
      continue;
    }
    const actM = line.match(/^\[[^\]]+\]\s+([^:]+):\s+(fold|check|call|bet|raise|all_in)(?:\s+([\d.]+)\s*bb)?/i);
    if (actM) {
      const actor = actM[1].trim();
      const type = actM[2].toLowerCase() as ActionType;
      const bbAmt = actM[3] ? parseAmount(actM[3]) : undefined;
      actions.push({
        actor,
        type,
        streetTotal: bbAmt !== undefined ? roundChips(bbAmt * bb) : undefined,
      });
      continue;
    }
    const oppM = line.match(/^([^:]+):\s+([2-9TJQKA][cdhs♠♥♦♣]\s+[2-9TJQKA][cdhs♠♥♦♣])$/i);
    if (oppM && !/^Hero/i.test(oppM[1]) && !/^Board/i.test(oppM[1])) {
      oppName = oppM[1].trim();
      const c = parseCardsFromBracket(oppM[2]);
      if (c.length === 2) villainCards = [c[0], c[1]];
    }
  }

  if (!heroCards) return null;
  return {
    handNumber,
    smallBlind: sb,
    bigBlind: bb,
    players: ['Hero', oppName],
    stacks: [bb * 100, bb * 100],
    buttonSeat: heroIsBtn ? 0 : 1,
    heroSeat: 0,
    heroCards,
    villainCards,
    board,
    actions,
  };
}

export function parseImportedHands(text: string, heroNameHint?: string): ImportResult {
  const trimmed = text.trim();
  if (!trimmed) {
    return { hands: [], errors: ['Paste hand history text or choose a file first.'], format: 'Unknown' };
  }

  const errors: string[] = [];
  let rawHands: ParsedRawHand[] = [];
  let format: ImportResult['format'] = 'Unknown';

  if (/AlphaHoldem Hand #/i.test(trimmed)) {
    format = 'AlphaHoldem';
    const blocks = trimmed.split(/(?=AlphaHoldem Hand #)/i).filter((b) => b.trim());
    blocks.forEach((b, i) => {
      const parsed = parseAlphaHoldemBlock(b, i);
      if (parsed) rawHands.push(parsed);
      else errors.push(`Could not parse AlphaHoldem hand block #${i + 1}`);
    });
  } else if (/--\s*starting hand/i.test(trimmed) || /^"?entry"?\s*,/i.test(trimmed)) {
    format = 'PokerNow';
    rawHands = parsePokerNowHands(trimmed);
    if (rawHands.length === 0) {
      errors.push('Found PokerNow log, but no 2-player hands with visible Hero cards ("Your hand is ...").');
    }
  } else if (/(?:PokerStars|Poker Hand #|Game #|Winning Poker|GGPoker|Ignition)/i.test(trimmed)) {
    format = 'PokerStars / GG';
    const blocks = trimmed
      .split(/(?=(?:PokerStars|Poker Hand #|Game #|Winning Poker|GGPoker|Ignition))/i)
      .filter((b) => b.trim());
    blocks.forEach((b, i) => {
      const parsed = parsePokerStarsBlock(b, i, heroNameHint);
      if (parsed) rawHands.push(parsed);
      else errors.push(`Skipped hand #${i + 1} (missing Hero cards or <2 seats)`);
    });
  } else {
    errors.push(
      'Unrecognized format. Supported: PokerStars / GGPoker / ACR (.txt), PokerNow (.txt / .csv), or AlphaHoldem exports.',
    );
  }

  const hands: SavedHand[] = [];
  rawHands.forEach((rh, i) => {
    try {
      hands.push(buildValidatedSavedHand(rh, i));
    } catch (e) {
      errors.push(`Hand #${rh.handNumber} replay error: ${e instanceof Error ? e.message : 'invalid sequence'}`);
    }
  });

  return { hands, errors, format };
}
