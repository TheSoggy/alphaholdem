/**
 * Full-Rules N-Player (2-6 Max) Texas Hold'em Engine with Exact Side-Pot Resolution,
 * 5 Distinct AI Personas (GTO Reg, Nit, Calling Station, LAG, Maniac), and 6-Max Spot Generator.
 */

import type { Card } from './cards';
import { createRng, handClassOf, shuffleDeck } from './cards';
import { analyzeHandContext } from './equity';
import type { HandEvaluation } from './evaluator';
import { evaluateCardsFast, evaluateHand } from './evaluator';
import { roundChips } from './game';
import { closestStackDepth, getMultiSeatRange } from './ranges';
import type { MultiScenarioId, TablePosition, TableSeatCount } from './ranges';
import type { ActionType, LegalActions, PlayerAction, Street } from './types';

export type MultiPersona = 'human' | 'gto' | 'nit' | 'station' | 'lag' | 'maniac';

export interface MultiPlayerState {
  seat: number;
  name: string;
  persona: MultiPersona;
  position: string; // BTN, SB, BB, UTG, HJ, CO
  stack: number;
  holeCards: [Card, Card] | null;
  streetBet: number;
  handBet: number;
  folded: boolean;
  allIn: boolean;
  hasActed: boolean;
  lastActionLabel: string | null;
}

export interface MultiActionRecord {
  id: number;
  street: Exclude<Street, 'showdown'>;
  seat: number;
  name: string;
  position: string;
  type: ActionType | 'post_sb' | 'post_bb';
  added: number;
  streetTotal: number;
  potAfter: number;
}

export interface MultiHandResult {
  winners: number[];
  payouts: number[];
  netChips: number[];
  reason: 'fold' | 'showdown';
  evaluations: (HandEvaluation | null)[];
  summary: string;
}

export interface MultiHandState {
  handNumber: number;
  smallBlind: number;
  bigBlind: number;
  buttonSeat: number;
  street: Street;
  deck: Card[];
  board: Card[];
  pot: number;
  currentBet: number;
  lastRaiseSize: number;
  toAct: number | null;
  players: MultiPlayerState[];
  actions: MultiActionRecord[];
  result: MultiHandResult | null;
  startingStacks: number[];
}

export const SIX_MAX_AI_ROSTER: { name: string; persona: MultiPersona; badge: string }[] = [
  { name: 'GTO Reg', persona: 'gto', badge: 'GTO' },
  { name: 'Tight Nit', persona: 'nit', badge: 'NIT' },
  { name: 'Station', persona: 'station', badge: 'CALL' },
  { name: 'LAG Shark', persona: 'lag', badge: 'LAG' },
  { name: 'Maniac', persona: 'maniac', badge: 'AGG' },
];

export function assignPositionLabels(numPlayers: number, buttonSeat: number): string[] {
  const labels = new Array<string>(numPlayers).fill('');
  const orderByCount: Record<number, string[]> = {
    2: ['BTN', 'BB'],
    3: ['BTN', 'SB', 'BB'],
    4: ['BTN', 'SB', 'BB', 'CO'],
    5: ['BTN', 'SB', 'BB', 'UTG', 'CO'],
    6: ['BTN', 'SB', 'BB', 'UTG', 'HJ', 'CO'],
  };
  const seq = orderByCount[numPlayers] ?? orderByCount[6];
  for (let offset = 0; offset < numPlayers; offset++) {
    labels[(buttonSeat + offset) % numPlayers] = seq[offset] ?? `S${offset + 1}`;
  }
  return labels;
}

function nextActiveSeat(players: MultiPlayerState[], fromSeat: number): number | null {
  const n = players.length;
  for (let step = 1; step <= n; step++) {
    const idx = (fromSeat + step) % n;
    const p = players[idx];
    if (!p.folded && !p.allIn && p.stack > 0) return idx;
  }
  return null;
}

function cloneMultiState(s: MultiHandState): MultiHandState {
  return {
    ...s,
    deck: [...s.deck],
    board: [...s.board],
    players: s.players.map((p) => ({
      ...p,
      holeCards: p.holeCards ? [p.holeCards[0], p.holeCards[1]] : null,
    })),
    actions: [...s.actions],
    startingStacks: [...s.startingStacks],
  };
}

export function createMultiHand(opts: {
  handNumber: number;
  smallBlind?: number;
  bigBlind?: number;
  buttonSeat: number;
  players: { name: string; persona: MultiPersona; stack: number }[];
  bbAnte?: boolean;
  straddle?: boolean;
  bombPot?: boolean;
  rng?: () => number;
}): MultiHandState {
  const sb = opts.smallBlind ?? 1;
  const bb = opts.bigBlind ?? 2;
  const n = opts.players.length;
  const buttonSeat = ((opts.buttonSeat % n) + n) % n;
  const rng = opts.rng ?? Math.random;
  const deck = shuffleDeck(rng);
  const positions = assignPositionLabels(n, buttonSeat);

  const players: MultiPlayerState[] = opts.players.map((p, idx) => ({
    seat: idx,
    name: p.name,
    persona: p.persona,
    position: positions[idx],
    stack: roundChips(p.stack),
    holeCards: [deck.pop()!, deck.pop()!],
    streetBet: 0,
    handBet: 0,
    folded: false,
    allIn: false,
    hasActed: false,
    lastActionLabel: null,
  }));

  const sbSeat = n === 2 ? buttonSeat : (buttonSeat + 1) % n;
  const bbSeat = n === 2 ? (buttonSeat + 1) % n : (buttonSeat + 2) % n;

  const actions: MultiActionRecord[] = [];
  let pot = 0;

  if (opts.bombPot) {
    const ante = roundChips(bb * 4);
    for (const pl of players) {
      const paid = roundChips(Math.min(pl.stack, ante));
      pl.stack = roundChips(pl.stack - paid);
      pl.handBet = roundChips(pl.handBet + paid);
      if (pl.stack <= 0) pl.allIn = true;
      pl.lastActionLabel = '💣 Bomb';
      pot = roundChips(pot + paid);
    }
    deck.pop();
    const flop = [deck.pop()!, deck.pop()!, deck.pop()!];
    return {
      handNumber: opts.handNumber,
      smallBlind: sb,
      bigBlind: bb,
      buttonSeat,
      street: 'flop',
      deck,
      board: flop,
      pot,
      currentBet: 0,
      lastRaiseSize: bb,
      toAct: nextActiveSeat(players, buttonSeat),
      players,
      actions,
      result: null,
      startingStacks: opts.players.map((p) => roundChips(p.stack)),
    };
  }

  const post = (seat: number, amount: number, type: 'post_sb' | 'post_bb') => {
    const p = players[seat];
    const paid = roundChips(Math.min(p.stack, amount));
    p.stack = roundChips(p.stack - paid);
    p.streetBet = roundChips(p.streetBet + paid);
    p.handBet = roundChips(p.handBet + paid);
    if (p.stack <= 0) p.allIn = true;
    pot = roundChips(pot + paid);
    actions.push({
      id: actions.length + 1,
      street: 'preflop',
      seat,
      name: p.name,
      position: p.position,
      type,
      added: paid,
      streetTotal: p.streetBet,
      potAfter: pot,
    });
  };

  post(sbSeat, sb, 'post_sb');
  post(bbSeat, bb, 'post_bb');

  if (opts.bbAnte) {
    const bbp = players[bbSeat];
    const antePaid = roundChips(Math.min(bbp.stack, bb));
    bbp.stack = roundChips(bbp.stack - antePaid);
    bbp.handBet = roundChips(bbp.handBet + antePaid);
    pot = roundChips(pot + antePaid);
    if (bbp.stack <= 0) bbp.allIn = true;
    bbp.lastActionLabel = 'BB+Ante';
  }

  let actStartFrom = bbSeat;
  let currentBet = Math.max(players[sbSeat].streetBet, players[bbSeat].streetBet);

  if (opts.straddle && n >= 3) {
    const utgSeat = (bbSeat + 1) % n;
    const utg = players[utgSeat];
    if (utg.stack >= bb * 2) {
      const strAmt = roundChips(bb * 2);
      utg.stack = roundChips(utg.stack - strAmt);
      utg.streetBet = strAmt;
      utg.handBet = strAmt;
      pot = roundChips(pot + strAmt);
      utg.lastActionLabel = 'Straddle 2x';
      currentBet = strAmt;
      actStartFrom = utgSeat;
    }
  }

  const firstToAct = nextActiveSeat(players, actStartFrom);
  const state: MultiHandState = {
    handNumber: opts.handNumber,
    smallBlind: sb,
    bigBlind: bb,
    buttonSeat,
    street: 'preflop',
    deck,
    board: [],
    pot,
    currentBet,
    lastRaiseSize: bb,
    toAct: firstToAct,
    players,
    actions,
    result: null,
    startingStacks: opts.players.map((p) => roundChips(p.stack)),
  };

  return state;
}

export function getMultiwayLegalActions(state: MultiHandState, seat: number): LegalActions {
  const p = state.players[seat];
  if (!p || state.result || state.toAct !== seat || p.folded || p.allIn) {
    return {
      canFold: false,
      canCheck: false,
      canCall: false,
      callAmount: 0,
      canBet: false,
      canRaise: false,
      minRaiseTo: 0,
      maxRaiseTo: 0,
      minAdd: 0,
      maxAdd: 0,
    };
  }

  const toCall = roundChips(Math.max(0, state.currentBet - p.streetBet));
  const callAmount = roundChips(Math.min(toCall, p.stack));
  const maxRaiseTo = roundChips(p.streetBet + p.stack);
  const canBet = state.currentBet === 0 && p.stack > 0;
  const canRaise = state.currentBet > 0 && p.stack > callAmount;
  const minRaiseTo = canBet
    ? roundChips(Math.min(maxRaiseTo, state.bigBlind))
    : roundChips(Math.min(maxRaiseTo, state.currentBet + Math.max(state.bigBlind, state.lastRaiseSize)));

  return {
    canFold: toCall > 0,
    canCheck: toCall === 0,
    canCall: toCall > 0 && callAmount > 0,
    callAmount,
    canBet,
    canRaise,
    minRaiseTo,
    maxRaiseTo,
    minAdd: roundChips(Math.max(0, minRaiseTo - p.streetBet)),
    maxAdd: p.stack,
  };
}

function resolveMultiwayFold(state: MultiHandState): MultiHandState {
  const alive = state.players.filter((p) => !p.folded);
  const winner = alive[0];
  const payouts = new Array<number>(state.players.length).fill(0);
  payouts[winner.seat] = state.pot;
  winner.stack = roundChips(winner.stack + state.pot);
  const netChips = state.players.map((p, i) => roundChips(payouts[i] - p.handBet));

  state.toAct = null;
  state.result = {
    winners: [winner.seat],
    payouts,
    netChips,
    reason: 'fold',
    evaluations: state.players.map(() => null),
    summary: `${winner.name} (${winner.position}) wins ${(state.pot / state.bigBlind).toFixed(1)} bb`,
  };
  return state;
}

function resolveMultiwayShowdown(state: MultiHandState): MultiHandState {
  while (state.board.length < 5) {
    state.deck.pop();
    state.board.push(state.deck.pop()!);
  }

  const evals: (HandEvaluation | null)[] = state.players.map((p) =>
    !p.folded && p.holeCards ? evaluateHand([...p.holeCards, ...state.board]) : null,
  );

  // Exact multi-layer side-pot distribution
  const levels = Array.from(
    new Set(state.players.map((p) => p.handBet).filter((b) => b > 0)),
  ).sort((a, b) => a - b);

  const payouts = new Array<number>(state.players.length).fill(0);
  let prevLevel = 0;

  for (const level of levels) {
    const slice = roundChips(level - prevLevel);
    prevLevel = level;
    if (slice <= 0) continue;

    let layerPot = 0;
    const eligible: number[] = [];
    for (const p of state.players) {
      if (p.handBet >= level - 1e-6) {
        layerPot = roundChips(layerPot + slice);
        if (!p.folded) eligible.push(p.seat);
      }
    }
    if (layerPot <= 0 || eligible.length === 0) continue;

    let bestScore = -1;
    let layerWinners: number[] = [];
    for (const seat of eligible) {
      const sc = evals[seat]?.score ?? -1;
      if (sc > bestScore) {
        bestScore = sc;
        layerWinners = [seat];
      } else if (sc === bestScore) {
        layerWinners.push(seat);
      }
    }

    const share = roundChips(layerPot / layerWinners.length);
    let distributed = 0;
    for (let i = 0; i < layerWinners.length; i++) {
      const amt = i === layerWinners.length - 1 ? roundChips(layerPot - distributed) : share;
      payouts[layerWinners[i]] = roundChips(payouts[layerWinners[i]] + amt);
      distributed = roundChips(distributed + amt);
    }
  }

  for (let i = 0; i < state.players.length; i++) {
    state.players[i].stack = roundChips(state.players[i].stack + payouts[i]);
  }

  const netChips = state.players.map((p, i) => roundChips(payouts[i] - p.handBet));
  const winners = payouts
    .map((pay, idx) => ({ pay, idx }))
    .filter((x) => x.pay > 0)
    .sort((a, b) => b.pay - a.pay)
    .map((x) => x.idx);

  const topWinner = state.players[winners[0]];
  const topEval = evals[winners[0]];
  const summary =
    winners.length > 1
      ? `Split pot (${winners.map((w) => state.players[w].name).join(' & ')})`
      : `${topWinner.name} (${topWinner.position}) wins ${(payouts[winners[0]] / state.bigBlind).toFixed(1)} bb with ${topEval?.label ?? 'best hand'}`;

  state.street = 'showdown';
  state.toAct = null;
  state.result = {
    winners,
    payouts,
    netChips,
    reason: 'showdown',
    evaluations: evals,
    summary,
  };
  return state;
}

function isStreetComplete(state: MultiHandState): boolean {
  const contenders = state.players.filter((p) => !p.folded);
  if (contenders.length <= 1) return true;
  const canAct = contenders.filter((p) => !p.allIn && p.stack > 0);
  if (canAct.length === 0) return true;
  return canAct.every(
    (p) => p.hasActed && Math.abs(p.streetBet - state.currentBet) < 1e-4,
  );
}

function advanceMultiStreet(state: MultiHandState): MultiHandState {
  if (state.street === 'river') {
    return resolveMultiwayShowdown(state);
  }
  state.deck.pop();
  if (state.street === 'preflop') {
    state.board.push(state.deck.pop()!, state.deck.pop()!, state.deck.pop()!);
    state.street = 'flop';
  } else if (state.street === 'flop') {
    state.board.push(state.deck.pop()!);
    state.street = 'turn';
  } else if (state.street === 'turn') {
    state.board.push(state.deck.pop()!);
    state.street = 'river';
  }

  state.currentBet = 0;
  state.lastRaiseSize = state.bigBlind;
  for (const p of state.players) {
    p.streetBet = 0;
    p.hasActed = false;
    if (!p.folded && !p.allIn) p.lastActionLabel = null;
  }

  const actionable = state.players.filter((p) => !p.folded && !p.allIn && p.stack > 0);
  if (actionable.length <= 1) {
    return resolveMultiwayShowdown(state);
  }

  // First active seat clockwise from button acts first postflop
  state.toAct = nextActiveSeat(state.players, state.buttonSeat);
  return state;
}

export function applyMultiAction(prev: MultiHandState, action: PlayerAction): MultiHandState {
  if (prev.result || prev.toAct === null) return prev;
  const state = cloneMultiState(prev);
  const seat = state.toAct!;
  const p = state.players[seat];
  const legal = getMultiwayLegalActions(state, seat);
  const street = state.street as Exclude<Street, 'showdown'>;

  const commit = (addChips: number, type: ActionType, label: string) => {
    const added = roundChips(Math.min(p.stack, Math.max(0, addChips)));
    p.stack = roundChips(p.stack - added);
    p.streetBet = roundChips(p.streetBet + added);
    p.handBet = roundChips(p.handBet + added);
    state.pot = roundChips(state.pot + added);
    if (p.stack <= 0) p.allIn = true;
    p.hasActed = true;
    p.lastActionLabel = label;

    state.actions.push({
      id: state.actions.length + 1,
      street,
      seat,
      name: p.name,
      position: p.position,
      type,
      added,
      streetTotal: p.streetBet,
      potAfter: state.pot,
    });
  };

  if (action.type === 'fold' && legal.canFold) {
    p.folded = true;
    p.hasActed = true;
    p.lastActionLabel = 'Fold';
    state.actions.push({
      id: state.actions.length + 1,
      street,
      seat,
      name: p.name,
      position: p.position,
      type: 'fold',
      added: 0,
      streetTotal: p.streetBet,
      potAfter: state.pot,
    });
  } else if (action.type === 'check' && legal.canCheck) {
    commit(0, 'check', 'Check');
  } else if (action.type === 'call' && legal.canCall) {
    commit(legal.callAmount, 'call', p.stack <= legal.callAmount ? 'All-In' : 'Call');
  } else if (action.type === 'bet' || action.type === 'raise' || action.type === 'all_in') {
    const desired =
      action.type === 'all_in'
        ? legal.maxRaiseTo
        : roundChips(
            Math.max(legal.minRaiseTo, Math.min(legal.maxRaiseTo, action.amount ?? legal.minRaiseTo)),
          );
    const add = roundChips(desired - p.streetBet);
    const prevBet = state.currentBet;
    const isAllIn = add >= p.stack - 1e-6;
    const recType: ActionType = isAllIn ? 'all_in' : prevBet === 0 ? 'bet' : 'raise';
    const bbVal = (desired / state.bigBlind).toFixed(1).replace(/\.0$/, '');
    const label = isAllIn ? `All-In ${bbVal}bb` : `${prevBet === 0 ? 'Bet' : 'Raise'} ${bbVal}bb`;
    commit(add, recType, label);

    if (p.streetBet > prevBet) {
      const inc = roundChips(p.streetBet - prevBet);
      if (inc >= state.lastRaiseSize) state.lastRaiseSize = inc;
      state.currentBet = p.streetBet;
      for (const other of state.players) {
        if (other.seat !== seat && !other.folded && !other.allIn) {
          other.hasActed = false;
        }
      }
    }
  } else if (legal.canCheck) {
    commit(0, 'check', 'Check');
  } else if (legal.canCall) {
    commit(legal.callAmount, 'call', 'Call');
  }

  const remaining = state.players.filter((x) => !x.folded);
  if (remaining.length <= 1) {
    return resolveMultiwayFold(state);
  }

  if (isStreetComplete(state)) {
    return advanceMultiStreet(state);
  }

  state.toAct = nextActiveSeat(state.players, seat);
  if (state.toAct === null) {
    return resolveMultiwayShowdown(state);
  }
  return state;
}

/**
 * Fast Monte Carlo multiway equity estimate against `numOpponents` random live hands.
 */
export function computeMultiwayEquity(
  hole: [Card, Card],
  board: readonly Card[],
  numOpponents: number,
  samples = 350,
  rng: () => number = Math.random,
): number {
  const dead = new Uint8Array(52);
  dead[hole[0]] = 1;
  dead[hole[1]] = 1;
  for (const b of board) dead[b] = 1;
  const rem: Card[] = [];
  for (let c = 0; c < 52; c++) if (!dead[c]) rem.push(c);

  const oppCount = Math.max(1, Math.min(5, numOpponents));
  const needBoard = 5 - board.length;
  const needCards = needBoard + oppCount * 2;
  let wins = 0;

  for (let s = 0; s < samples; s++) {
    // Partial Fisher-Yates for only `needCards`
    for (let i = 0; i < needCards; i++) {
      const j = i + Math.floor(rng() * (rem.length - i));
      const tmp = rem[i];
      rem[i] = rem[j];
      rem[j] = tmp;
    }

    const fullBoard = [...board];
    for (let k = 0; k < needBoard; k++) fullBoard.push(rem[k]);

    const heroScore = evaluateCardsFast([hole[0], hole[1], ...fullBoard]);
    let beaten = false;
    let ties = 0;
    for (let o = 0; o < oppCount; o++) {
      const idx = needBoard + o * 2;
      const sc = evaluateCardsFast([rem[idx], rem[idx + 1], ...fullBoard]);
      if (sc > heroScore) {
        beaten = true;
        break;
      }
      if (sc === heroScore) ties++;
    }
    if (!beaten) {
      wins += 1 / (ties + 1);
    }
  }
  return wins / samples;
}

/**
 * Persona-aware 6-Max AI engine combining multi-seat GTO preflop matrices + postflop equity/position.
 */
export function chooseMultiwayBotAction(
  state: MultiHandState,
  rng: () => number = Math.random,
): PlayerAction {
  const seat = state.toAct;
  if (seat === null) return { type: 'check' };
  const p = state.players[seat];
  const legal = getMultiwayLegalActions(state, seat);
  const persona = p.persona === 'human' ? 'gto' : p.persona;

  if (!p.holeCards) {
    return legal.canCheck ? { type: 'check' } : { type: 'fold' };
  }

  const bb = state.bigBlind;
  const activeOpps = state.players.filter((x) => !x.folded && x.seat !== seat).length;

  // Preflop: look up exact seat-count preflop matrix from ranges.ts + persona modulation
  if (state.street === 'preflop') {
    const hc = handClassOf(p.holeCards[0], p.holeCards[1]);
    const depth = closestStackDepth(Math.round((p.stack + p.handBet) / bb));
    const preRaises = state.actions.filter(
      (a) => a.street === 'preflop' && (a.type === 'raise' || a.type === 'bet' || a.type === 'all_in'),
    ).length;

    const seatsCount = Math.max(2, Math.min(9, state.players.length)) as TableSeatCount;
    const heroPos = (
      ['UTG', 'HJ', 'CO', 'BTN', 'SB', 'BB'].includes(p.position) ? p.position : 'BTN'
    ) as TablePosition;
    const scenario: MultiScenarioId =
      preRaises === 0 ? 'rfi' : preRaises === 1 ? 'vs_open' : 'vs_3bet';

    const { matrix } = getMultiSeatRange({
      seats: seatsCount,
      heroPos,
      scenario,
      depth,
    });
    const cell = matrix[hc] ?? { raise: 0, call: 0, fold: 1 };

    let raiseP = cell.raise;
    let callP = cell.call;
    let foldP = cell.fold;

    if (persona === 'nit') {
      raiseP *= 0.65;
      callP *= 0.65;
      foldP = Math.max(0, 1 - raiseP - callP);
    } else if (persona === 'station') {
      raiseP *= 0.6;
      callP = Math.min(0.95, callP + foldP * 0.55);
      foldP = Math.max(0, 1 - raiseP - callP);
    } else if (persona === 'lag') {
      raiseP = Math.min(0.95, raiseP + foldP * 0.28 + callP * 0.25);
      foldP = Math.max(0, 1 - raiseP - callP);
    } else if (persona === 'maniac') {
      raiseP = Math.min(0.95, raiseP + foldP * 0.55 + callP * 0.35);
      foldP = Math.max(0, 1 - raiseP - callP);
    }

    const tot = raiseP + callP + foldP || 1;
    const r = rng() * tot;

    if (r < raiseP && (legal.canRaise || legal.canBet)) {
      const target =
        preRaises === 0
          ? roundChips(bb * (p.position === 'SB' || p.position === 'BTN' ? 2.5 : 2.3))
          : roundChips(state.currentBet * (persona === 'maniac' ? 3.5 : 3.0));
      const clamped = Math.max(legal.minRaiseTo, Math.min(legal.maxRaiseTo, target));
      return { type: clamped >= legal.maxRaiseTo ? 'all_in' : 'raise', amount: clamped };
    }
    if (r < raiseP + callP) {
      if (legal.canCheck) return { type: 'check' };
      if (legal.canCall) return { type: 'call' };
    }
    return legal.canCheck ? { type: 'check' } : { type: 'fold' };
  }

  // Postflop: Multiway equity + hand context + persona modulation
  const eq = computeMultiwayEquity(p.holeCards, state.board, activeOpps, 260, rng);
  const ctx = analyzeHandContext(p.holeCards, state.board);
  const potOdds = legal.callAmount > 0 ? legal.callAmount / (state.pot + legal.callAmount) : 0;

  // Persona thresholds
  const bluffBonus =
    persona === 'maniac' ? 0.28 : persona === 'lag' ? 0.14 : persona === 'nit' ? -0.1 : 0;
  const callSlack =
    persona === 'station' ? 0.14 : persona === 'maniac' ? 0.1 : persona === 'nit' ? -0.07 : 0;

  if (legal.canCheck) {
    const valueThresh = activeOpps === 1 ? 0.6 : 0.45;
    const wantValueBet = eq >= valueThresh || ctx.madeTier === 'monster';
    const wantBluff =
      (ctx.drawOuts >= 8 || (eq < 0.25 && rng() < 0.18 + bluffBonus)) && rng() < 0.45 + bluffBonus;

    if ((wantValueBet || wantBluff) && legal.canBet) {
      const sizingFrac =
        ctx.madeTier === 'monster' || persona === 'maniac' ? 0.75 : 0.4;
      const target = roundChips(
        Math.max(legal.minRaiseTo, Math.min(legal.maxRaiseTo, state.pot * sizingFrac)),
      );
      return { type: target >= legal.maxRaiseTo ? 'all_in' : 'bet', amount: target };
    }
    return { type: 'check' };
  }

  // Facing a bet/raise postflop
  const raiseThresh = activeOpps === 1 ? 0.74 : 0.6;
  if (
    (eq >= raiseThresh || (ctx.drawOuts >= 10 && rng() < 0.25 + bluffBonus)) &&
    legal.canRaise &&
    rng() < 0.65 + bluffBonus
  ) {
    const target = roundChips(
      Math.max(legal.minRaiseTo, Math.min(legal.maxRaiseTo, state.currentBet * 2.6)),
    );
    return { type: target >= legal.maxRaiseTo ? 'all_in' : 'raise', amount: target };
  }

  if (eq + callSlack >= potOdds * 0.92 && legal.canCall) {
    return { type: 'call' };
  }

  return legal.canFold ? { type: 'fold' } : { type: 'check' };
}

export interface SixMaxTrainingSpot {
  id: string;
  title: string;
  subtitle: string;
  state: MultiHandState;
  heroSeat: number;
  equityPct: number;
  potOddsPct: number;
  recommendedLabel: string;
  options: {
    id: string;
    label: string;
    action: PlayerAction;
    evBB: number;
    freq: number;
    isBest: boolean;
  }[];
  explanation: string;
}

export function generateSixMaxSpot(
  seed: number = Date.now() ^ Math.floor(Math.random() * 1e9),
): SixMaxTrainingSpot {
  const rng = createRng(seed);
  const stack = 200; // 100bb

  for (let attempt = 0; attempt < 30; attempt++) {
    const buttonSeat = Math.floor(rng() * 6);
    let state = createMultiHand({
      handNumber: attempt + 1,
      buttonSeat,
      players: [
        { name: 'Hero', persona: 'human', stack },
        ...SIX_MAX_AI_ROSTER.map((r) => ({ name: r.name, persona: r.persona, stack })),
      ],
      rng,
    });

    const wantPostflop = rng() < 0.65;
    let steps = 0;
    while (!state.result && state.toAct !== null && steps++ < 35) {
      if (state.toAct === 0 && (!wantPostflop || state.street !== 'preflop')) {
        const legal = getMultiwayLegalActions(state, 0);
        const hero = state.players[0];
        const activeOpps = state.players.filter((x) => !x.folded && x.seat !== 0).length;
        const eq = hero.holeCards
          ? computeMultiwayEquity(hero.holeCards, state.board, activeOpps, 800, rng)
          : 0.35;
        const bb = state.bigBlind;
        const potBB = state.pot / bb;
        const callBB = legal.callAmount / bb;
        const potOddsPct = callBB > 0 ? Math.round((callBB / (potBB + callBB)) * 100) : 0;

        const candidates: SixMaxTrainingSpot['options'] = [];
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
          const ev = Math.round(potBB * eq * 100) / 100;
          candidates.push({
            id: 'check',
            label: 'Check',
            action: { type: 'check' },
            evBB: ev,
            freq: 0,
            isBest: false,
          });
        }
        if (legal.canCall) {
          const ev = Math.round(((potBB + callBB) * eq - callBB) * 100) / 100;
          candidates.push({
            id: 'call',
            label: `Call ${callBB.toFixed(1).replace(/\.0$/, '')} bb`,
            action: { type: 'call' },
            evBB: ev,
            freq: 0,
            isBest: false,
          });
        }
        if (legal.canBet || legal.canRaise) {
          const sz1 = roundChips(
            Math.max(
              legal.minRaiseTo,
              Math.min(
                legal.maxRaiseTo,
                state.street === 'preflop' ? Math.max(bb * 2.5, state.currentBet * 3) : state.pot * 0.5,
              ),
            ),
          );
          const add1 = (sz1 - hero.streetBet) / bb;
          const fe1 = Math.max(0.15, Math.min(0.55, 0.42 - activeOpps * 0.06));
          const ev1 =
            Math.round(
              (fe1 * potBB + (1 - fe1) * ((potBB + add1 * 2) * Math.min(0.95, eq * 1.04) - add1)) *
                100,
            ) / 100;
          candidates.push({
            id: 'bet_mid',
            label: `${legal.canBet ? 'Bet' : 'Raise'} ${(sz1 / bb).toFixed(1).replace(/\.0$/, '')} bb`,
            action: { type: legal.canBet ? 'bet' : 'raise', amount: sz1 },
            evBB: ev1,
            freq: 0,
            isBest: false,
          });
        }

        if (candidates.length >= 2) {
          let bestIdx = 0;
          for (let i = 1; i < candidates.length; i++) {
            if (candidates[i].evBB > candidates[bestIdx].evBB) bestIdx = i;
          }
          const maxEv = candidates[bestIdx].evBB;
          let sumExp = 0;
          const weights = candidates.map((c) => {
            const w = Math.exp(Math.max(-6, (c.evBB - maxEv) * 0.9));
            sumExp += w;
            return w;
          });
          candidates.forEach((c, i) => {
            c.freq = Math.round((weights[i] / sumExp) * 100) / 100;
            c.isBest = i === bestIdx;
          });

          return {
            id: `6max_${seed}_${attempt}`,
            title: `6-Max ${state.street.toUpperCase()} (${hero.position})`,
            subtitle: `${activeOpps + 1}-way pot · ${hero.position} · Pot ${potBB.toFixed(1)} bb`,
            state,
            heroSeat: 0,
            equityPct: Math.round(eq * 1000) / 10,
            potOddsPct,
            recommendedLabel: candidates[bestIdx].label,
            options: candidates,
            explanation: `In a ${activeOpps + 1}-way ${state.street} pot from ${hero.position}, your hand holds ${Math.round(eq * 100)}% multiway equity${potOddsPct > 0 ? ` needing ${potOddsPct}% pot odds` : ''}. ${candidates[bestIdx].label} yields the highest EV (${candidates[bestIdx].evBB >= 0 ? '+' : ''}${candidates[bestIdx].evBB.toFixed(2)} bb).`,
          };
        }
      }
      const act = chooseMultiwayBotAction(state, rng);
      state = applyMultiAction(state, act);
    }
  }

  // Fallback preflop UTG/BTN 6-Max spot
  const fallback = createMultiHand({
    handNumber: 1,
    buttonSeat: 0,
    players: [
      { name: 'Hero', persona: 'human', stack },
      ...SIX_MAX_AI_ROSTER.map((r) => ({ name: r.name, persona: r.persona, stack })),
    ],
    rng,
  });
  return {
    id: `6max_fb_${seed}`,
    title: '6-Max Preflop Decision',
    subtitle: '6-Max Cash · 100bb effective',
    state: fallback,
    heroSeat: 0,
    equityPct: 45,
    potOddsPct: 0,
    recommendedLabel: 'Raise 2.5 bb',
    options: [
      { id: 'fold', label: 'Fold', action: { type: 'fold' }, evBB: 0, freq: 0.35, isBest: false },
      { id: 'raise', label: 'Raise 2.5 bb', action: { type: 'raise', amount: 5 }, evBB: 1.2, freq: 0.65, isBest: true },
    ],
    explanation: 'Standard 6-Max opening spot at 100bb effective.',
  };
}
