import type { Card } from './cards';
import { shuffleDeck } from './cards';
import { evaluateHand } from './evaluator';
import type {
  ActionRecord,
  ActionType,
  HandResult,
  HandState,
  LegalActions,
  PlayerAction,
  PlayerState,
  SeatIndex,
  Street,
  TableConfig,
} from './types';
import { SNG_BLIND_SCHEDULE } from './types';

export const DEFAULT_CASH_CONFIG: TableConfig = {
  format: 'cash',
  smallBlind: 1,
  bigBlind: 2,
  startingStack: 200, // 100bb
  autoTopUp: true,
  sngHandsPerLevel: 8,
};

export const DEFAULT_SNG_CONFIG: TableConfig = {
  format: 'sng',
  smallBlind: 1,
  bigBlind: 2,
  startingStack: 100, // 50bb
  autoTopUp: false,
  sngHandsPerLevel: 8,
};

export function otherSeat(seat: SeatIndex): SeatIndex {
  return seat === 0 ? 1 : 0;
}

export function roundChips(val: number): number {
  return Math.round(val * 100) / 100;
}

export function getBlindsForHand(config: TableConfig, handNumber: number): [number, number] {
  if (config.format === 'cash') {
    return [config.smallBlind, config.bigBlind];
  }
  const lvl = Math.min(
    SNG_BLIND_SCHEDULE.length - 1,
    Math.floor(Math.max(0, handNumber - 1) / Math.max(1, config.sngHandsPerLevel)),
  );
  const scale = config.bigBlind / 2;
  const [sb, bb] = SNG_BLIND_SCHEDULE[lvl];
  return [roundChips(sb * scale), roundChips(bb * scale)];
}

export function createHand(options: {
  handNumber: number;
  config: TableConfig;
  buttonSeat: SeatIndex;
  stacks: [number, number];
  names: [string, string];
  rng?: () => number;
  fixedDeck?: Card[];
}): HandState {
  const { handNumber, config, buttonSeat, names, rng, fixedDeck } = options;
  const [sb, bb] = getBlindsForHand(config, handNumber);

  // Cash auto top-up if configured
  const startStacks: [number, number] = [
    config.format === 'cash' && config.autoTopUp && options.stacks[0] < config.startingStack
      ? config.startingStack
      : roundChips(options.stacks[0]),
    config.format === 'cash' && config.autoTopUp && options.stacks[1] < config.startingStack
      ? config.startingStack
      : roundChips(options.stacks[1]),
  ];

  const deck = fixedDeck ? [...fixedDeck] : shuffleDeck(rng);
  const sbSeat = buttonSeat;
  const bbSeat = otherSeat(buttonSeat);

  // Deal 2 hole cards each (alternating SB, BB, SB, BB)
  const hole0: [Card, Card] =
    sbSeat === 0 ? [deck.pop()!, deck.pop()!] : [deck.pop()!, deck.pop()!];
  const hole1: [Card, Card] = [deck.pop()!, deck.pop()!];

  const players: [PlayerState, PlayerState] = [
    {
      seat: 0,
      name: names[0],
      stack: startStacks[0],
      holeCards: hole0,
      streetBet: 0,
      handBet: 0,
      folded: false,
      allIn: false,
      hasActed: false,
      canRaise: true,
      lastActionLabel: null,
    },
    {
      seat: 1,
      name: names[1],
      stack: startStacks[1],
      holeCards: hole1,
      streetBet: 0,
      handBet: 0,
      folded: false,
      allIn: false,
      hasActed: false,
      canRaise: true,
      lastActionLabel: null,
    },
  ];

  const actions: ActionRecord[] = [];
  let pot = 0;
  let actionId = 1;

  // Optional Bomb Pot mode: both players post 5bb ante and skip straight to the Flop!
  if (config.bombPot && startStacks[0] > bb * 2 && startStacks[1] > bb * 2) {
    const anteAmt = roundChips(bb * 5);
    for (const seat of [sbSeat, bbSeat] as const) {
      const pl = players[seat];
      const paid = Math.min(anteAmt, pl.stack);
      pl.stack = roundChips(pl.stack - paid);
      pl.handBet = roundChips(pl.handBet + paid);
      if (pl.stack === 0) pl.allIn = true;
      pl.lastActionLabel = '💣 Bomb';
      pot = roundChips(pot + paid);
    }
    deck.pop(); // burn
    const flop = [deck.pop()!, deck.pop()!, deck.pop()!];
    const bombState: HandState = {
      handNumber,
      config,
      smallBlind: sb,
      bigBlind: bb,
      buttonSeat,
      street: 'flop',
      deck,
      board: flop,
      pot,
      currentBet: 0,
      lastRaiseSize: bb,
      toAct: bbSeat, // OOP acts first postflop
      players,
      actions,
      result: null,
      startingStacks: startStacks,
    };
    if (players[0].allIn || players[1].allIn) {
      return finishAllInRunout(bombState);
    }
    return bombState;
  }

  // Post Small Blind (Button in Heads-Up)
  const sbPlayer = players[sbSeat];
  const sbPosted = Math.min(sb, sbPlayer.stack);
  sbPlayer.stack = roundChips(sbPlayer.stack - sbPosted);
  sbPlayer.streetBet = roundChips(sbPosted);
  sbPlayer.handBet = roundChips(sbPosted);
  if (sbPlayer.stack === 0) sbPlayer.allIn = true;
  sbPlayer.lastActionLabel = sbPlayer.allIn ? 'All-In SB' : 'SB';
  pot = roundChips(pot + sbPosted);
  actions.push({
    id: actionId++,
    street: 'preflop',
    seat: sbSeat,
    type: 'post_sb',
    added: sbPosted,
    streetTotal: sbPlayer.streetBet,
    potAfter: pot,
    stackAfter: sbPlayer.stack,
    timestamp: Date.now(),
  });

  // Post Big Blind (+ optional BB Ante dead into pot)
  const bbPlayer = players[bbSeat];
  const bbPosted = Math.min(bb, bbPlayer.stack);
  bbPlayer.stack = roundChips(bbPlayer.stack - bbPosted);
  bbPlayer.streetBet = roundChips(bbPosted);
  bbPlayer.handBet = roundChips(bbPosted);
  if (bbPlayer.stack === 0) bbPlayer.allIn = true;
  bbPlayer.lastActionLabel = bbPlayer.allIn ? 'All-In BB' : 'BB';
  pot = roundChips(pot + bbPosted);

  if (config.bbAnte && bbPlayer.stack > 0) {
    const antePaid = roundChips(Math.min(bb * 0.5, bbPlayer.stack));
    bbPlayer.stack = roundChips(bbPlayer.stack - antePaid);
    bbPlayer.handBet = roundChips(bbPlayer.handBet + antePaid);
    pot = roundChips(pot + antePaid);
    if (bbPlayer.stack === 0) bbPlayer.allIn = true;
    bbPlayer.lastActionLabel = 'BB+Ante';
  }

  actions.push({
    id: actionId++,
    street: 'preflop',
    seat: bbSeat,
    type: 'post_bb',
    added: bbPosted,
    streetTotal: bbPlayer.streetBet,
    potAfter: pot,
    stackAfter: bbPlayer.stack,
    timestamp: Date.now(),
  });

  // Optional Live Straddle (2x BB posted by BTN in HU, shifting preflop action to BB!)
  let preToAct: SeatIndex = sbSeat;
  if (config.straddle && !sbPlayer.allIn && sbPlayer.stack >= bb * 1.5) {
    const straddleAdd = roundChips(Math.min(bb * 2 - sbPlayer.streetBet, sbPlayer.stack));
    sbPlayer.stack = roundChips(sbPlayer.stack - straddleAdd);
    sbPlayer.streetBet = roundChips(sbPlayer.streetBet + straddleAdd);
    sbPlayer.handBet = roundChips(sbPlayer.handBet + straddleAdd);
    pot = roundChips(pot + straddleAdd);
    sbPlayer.lastActionLabel = 'Straddle 2x';
    if (sbPlayer.stack === 0) sbPlayer.allIn = true;
    preToAct = bbSeat;
  }

  const currentBet = Math.max(sbPlayer.streetBet, bbPlayer.streetBet);

  const state: HandState = {
    handNumber,
    config,
    smallBlind: sb,
    bigBlind: bb,
    buttonSeat,
    street: 'preflop',
    deck,
    board: [],
    pot,
    currentBet,
    lastRaiseSize: bb,
    toAct: preToAct,
    players,
    actions,
    result: null,
    startingStacks: startStacks,
  };

  // Edge case: someone is already all-in from posting blinds
  if (sbPlayer.allIn || bbPlayer.allIn) {
    if (sbPlayer.allIn && bbPlayer.allIn) {
      return finishAllInRunout(state);
    }
    if (sbPlayer.allIn && sbPlayer.streetBet <= bbPlayer.streetBet) {
      // SB posted all-in <= BB -> refund uncalled BB excess and run out
      return finishAllInRunout(state);
    }
    if (bbPlayer.allIn && sbPlayer.streetBet >= bbPlayer.streetBet) {
      // BB posted all-in <= SB -> run out
      return finishAllInRunout(state);
    }
    // Otherwise non-all-in player still has to call or fold
    state.toAct = sbPlayer.allIn ? bbSeat : sbSeat;
  }

  return state;
}

export function getLegalActions(state: HandState, seat?: SeatIndex): LegalActions {
  const empty: LegalActions = {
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
  if (state.result || state.toAct === null) return empty;
  const actorSeat = seat ?? state.toAct;
  if (actorSeat !== state.toAct) return empty;

  const p = state.players[actorSeat];
  const opp = state.players[otherSeat(actorSeat)];
  if (p.folded || p.allIn) return empty;

  const toCall = roundChips(Math.max(0, state.currentBet - p.streetBet));
  const effectiveCall = roundChips(Math.min(toCall, p.stack));
  const canFold = toCall > 0;
  const canCheck = toCall === 0;
  const canCall = toCall > 0 && p.stack > 0;

  // Can only bet/raise if opponent still has chips behind AND actor has chips beyond calling AND actor canRaise
  const maxTotal = roundChips(p.streetBet + p.stack);
  const oppMaxTotal = roundChips(opp.streetBet + opp.stack);
  const cappedMaxTotal = roundChips(Math.min(maxTotal, oppMaxTotal));

  const facingBet = state.currentBet > 0;
  const minLegalTotal = facingBet
    ? roundChips(state.currentBet + Math.max(state.bigBlind, state.lastRaiseSize))
    : roundChips(state.bigBlind);

  const hasChipsBeyondCall = p.stack > toCall && opp.stack > 0;
  const allowAggressive = hasChipsBeyondCall && p.canRaise;

  const minRaiseTo = allowAggressive ? roundChips(Math.min(minLegalTotal, cappedMaxTotal)) : 0;
  const maxRaiseTo = allowAggressive ? cappedMaxTotal : 0;

  return {
    canFold,
    canCheck,
    canCall,
    callAmount: effectiveCall,
    canBet: allowAggressive && !facingBet,
    canRaise: allowAggressive && facingBet,
    minRaiseTo,
    maxRaiseTo,
    minAdd: allowAggressive ? roundChips(minRaiseTo - p.streetBet) : 0,
    maxAdd: allowAggressive ? roundChips(maxRaiseTo - p.streetBet) : 0,
  };
}

function cloneState(state: HandState): HandState {
  return {
    ...state,
    deck: [...state.deck],
    board: [...state.board],
    players: [{ ...state.players[0] }, { ...state.players[1] }],
    actions: [...state.actions],
    startingStacks: [...state.startingStacks] as [number, number],
  };
}

function refundUncalledBet(state: HandState): void {
  const p0 = state.players[0];
  const p1 = state.players[1];
  if (p0.handBet === p1.handBet) return;
  const overSeat: SeatIndex = p0.handBet > p1.handBet ? 0 : 1;
  const underSeat = otherSeat(overSeat);
  const excess = roundChips(state.players[overSeat].handBet - state.players[underSeat].handBet);
  if (excess > 0) {
    state.players[overSeat].stack = roundChips(state.players[overSeat].stack + excess);
    state.players[overSeat].handBet = roundChips(state.players[overSeat].handBet - excess);
    state.players[overSeat].streetBet = roundChips(
      Math.max(0, state.players[overSeat].streetBet - excess),
    );
    state.pot = roundChips(state.pot - excess);
  }
}

function resolveFold(state: HandState, folder: SeatIndex): HandState {
  const winner = otherSeat(folder);
  // Refund any uncalled portion first so net math is always exact
  refundUncalledBet(state);
  const potWon = state.pot;
  state.players[winner].stack = roundChips(state.players[winner].stack + potWon);

  const payouts: [number, number] = [0, 0];
  payouts[winner] = potWon;
  const netChips: [number, number] = [
    roundChips(payouts[0] - state.players[0].handBet),
    roundChips(payouts[1] - state.players[1].handBet),
  ];

  state.street = 'showdown';
  state.toAct = null;
  state.result = {
    winners: [winner],
    payouts,
    netChips,
    reason: 'fold',
    evaluations: [null, null],
    winningCards: [],
    summary: `${state.players[winner].name} wins ${formatPotChips(potWon, state.bigBlind)} (opponent folded)`,
  };
  return state;
}

function resolveShowdown(state: HandState): HandState {
  refundUncalledBet(state);
  const p0 = state.players[0];
  const p1 = state.players[1];

  const eval0 = evaluateHand([...(p0.holeCards ?? []), ...state.board]);
  const eval1 = evaluateHand([...(p1.holeCards ?? []), ...state.board]);

  const payouts: [number, number] = [0, 0];
  let winners: SeatIndex[];
  let winningCards: Card[];
  let summary: string;

  if (eval0.score > eval1.score) {
    winners = [0];
    payouts[0] = state.pot;
    winningCards = eval0.bestFive;
    summary = `${p0.name} wins ${formatPotChips(state.pot, state.bigBlind)} with ${eval0.label}`;
  } else if (eval1.score > eval0.score) {
    winners = [1];
    payouts[1] = state.pot;
    winningCards = eval1.bestFive;
    summary = `${p1.name} wins ${formatPotChips(state.pot, state.bigBlind)} with ${eval1.label}`;
  } else {
    winners = [0, 1];
    // Split pot cleanly; odd cent/chip goes to out-of-position player (BB)
    const half = Math.floor((state.pot * 100) / 2) / 100;
    const rem = roundChips(state.pot - half * 2);
    const oop = otherSeat(state.buttonSeat);
    payouts[0] = roundChips(half + (oop === 0 ? rem : 0));
    payouts[1] = roundChips(half + (oop === 1 ? rem : 0));
    winningCards = eval0.bestFive;
    summary = `Split pot (${formatPotChips(state.pot, state.bigBlind)}) — both have ${eval0.label}`;
  }

  p0.stack = roundChips(p0.stack + payouts[0]);
  p1.stack = roundChips(p1.stack + payouts[1]);

  const netChips: [number, number] = [
    roundChips(payouts[0] - p0.handBet),
    roundChips(payouts[1] - p1.handBet),
  ];

  state.street = 'showdown';
  state.toAct = null;
  state.result = {
    winners,
    payouts,
    netChips,
    reason: 'showdown',
    evaluations: [eval0, eval1],
    winningCards,
    summary,
  };
  return state;
}

function dealNextStreet(state: HandState): void {
  // Burn 1 card before flop/turn/river just like live poker
  if (state.street === 'preflop') {
    state.deck.pop();
    state.board.push(state.deck.pop()!, state.deck.pop()!, state.deck.pop()!);
    state.street = 'flop';
  } else if (state.street === 'flop') {
    state.deck.pop();
    state.board.push(state.deck.pop()!);
    state.street = 'turn';
  } else if (state.street === 'turn') {
    state.deck.pop();
    state.board.push(state.deck.pop()!);
    state.street = 'river';
  }

  state.currentBet = 0;
  state.lastRaiseSize = state.bigBlind;
  for (const p of state.players) {
    p.streetBet = 0;
    p.hasActed = false;
    p.canRaise = true;
    p.lastActionLabel = p.allIn ? 'All-In' : null;
  }
  // Postflop in Heads-Up: Big Blind (non-button) acts first
  state.toAct = otherSeat(state.buttonSeat);
}

function finishAllInRunout(state: HandState): HandState {
  refundUncalledBet(state);
  const startBoard = [...state.board];
  const need = 5 - startBoard.length;

  // Run It Twice: deal 2 independent remaining boards and split pot 50/50 across both runouts!
  if (state.config.runItTwice && need > 0 && state.deck.length >= need * 2 + 2) {
    const board1 = [...startBoard];
    while (board1.length < 5) {
      if (board1.length === 0) {
        state.deck.pop();
        board1.push(state.deck.pop()!, state.deck.pop()!, state.deck.pop()!);
      } else {
        state.deck.pop();
        board1.push(state.deck.pop()!);
      }
    }
    const board2 = [...startBoard];
    while (board2.length < 5) {
      board2.push(state.deck.pop()!);
    }

    state.board = board1;
    const p0 = state.players[0];
    const p1 = state.players[1];
    const eval0A = evaluateHand([...p0.holeCards!, ...board1]);
    const eval1A = evaluateHand([...p1.holeCards!, ...board1]);
    const eval0B = evaluateHand([...p0.holeCards!, ...board2]);
    const eval1B = evaluateHand([...p1.holeCards!, ...board2]);

    const halfA = roundChips(state.pot / 2);
    const halfB = roundChips(state.pot - halfA);
    const payouts: [number, number] = [0, 0];

    let labelA = 'Split';
    if (eval0A.score > eval1A.score) {
      payouts[0] = roundChips(payouts[0] + halfA);
      labelA = `${p0.name} (${eval0A.label})`;
    } else if (eval1A.score > eval0A.score) {
      payouts[1] = roundChips(payouts[1] + halfA);
      labelA = `${p1.name} (${eval1A.label})`;
    } else {
      const h = roundChips(halfA / 2);
      payouts[0] = roundChips(payouts[0] + h);
      payouts[1] = roundChips(payouts[1] + roundChips(halfA - h));
    }

    let labelB = 'Split';
    if (eval0B.score > eval1B.score) {
      payouts[0] = roundChips(payouts[0] + halfB);
      labelB = `${p0.name} (${eval0B.label})`;
    } else if (eval1B.score > eval0B.score) {
      payouts[1] = roundChips(payouts[1] + halfB);
      labelB = `${p1.name} (${eval1B.label})`;
    } else {
      const h = roundChips(halfB / 2);
      payouts[0] = roundChips(payouts[0] + h);
      payouts[1] = roundChips(payouts[1] + roundChips(halfB - h));
    }

    p0.stack = roundChips(p0.stack + payouts[0]);
    p1.stack = roundChips(p1.stack + payouts[1]);
    const netChips: [number, number] = [
      roundChips(payouts[0] - p0.handBet),
      roundChips(payouts[1] - p1.handBet),
    ];
    const winners: SeatIndex[] =
      payouts[0] > payouts[1] ? [0] : payouts[1] > payouts[0] ? [1] : [0, 1];
    const summary =
      winners.length === 2
        ? `Run It Twice: Chopped Pot (${labelA} / ${labelB})`
        : `Run It Twice: ${state.players[winners[0]].name} sweeps ${formatPotChips(state.pot, state.bigBlind)}!`;

    state.street = 'showdown';
    state.toAct = null;
    state.result = {
      winners,
      payouts,
      netChips,
      reason: 'showdown',
      evaluations: [eval0A, eval1A],
      winningCards: eval0A.score >= eval1A.score ? eval0A.bestFive : eval1A.bestFive,
      summary,
      secondBoard: board2,
      runItTwiceSummary: `Run 1: ${labelA} · Run 2: ${labelB}`,
    };
    return state;
  }

  while (state.board.length < 5) {
    if (state.board.length === 0) {
      state.deck.pop();
      state.board.push(state.deck.pop()!, state.deck.pop()!, state.deck.pop()!);
      state.street = 'flop';
    } else if (state.board.length === 3) {
      state.deck.pop();
      state.board.push(state.deck.pop()!);
      state.street = 'turn';
    } else if (state.board.length === 4) {
      state.deck.pop();
      state.board.push(state.deck.pop()!);
      state.street = 'river';
    }
  }
  return resolveShowdown(state);
}

export function formatPotChips(chips: number, bigBlind: number): string {
  const bb = chips / bigBlind;
  const bbStr = Number.isInteger(bb) ? String(bb) : bb.toFixed(1).replace(/\.0$/, '');
  return `${bbStr} bb`;
}

export function applyAction(prev: HandState, action: PlayerAction): HandState {
  if (prev.result || prev.toAct === null) {
    throw new Error('Hand is already complete');
  }

  const state = cloneState(prev);
  const seat = state.toAct!;
  const oppSeat = otherSeat(seat);
  const p = state.players[seat];
  const opp = state.players[oppSeat];
  const legal = getLegalActions(state, seat);
  const street = state.street as Exclude<Street, 'showdown'>;
  const nextId = state.actions.length + 1;

  const commit = (chipsToAdd: number, recordType: ActionType, label: string): void => {
    const added = roundChips(Math.min(chipsToAdd, p.stack));
    p.stack = roundChips(p.stack - added);
    p.streetBet = roundChips(p.streetBet + added);
    p.handBet = roundChips(p.handBet + added);
    state.pot = roundChips(state.pot + added);
    if (p.stack === 0) p.allIn = true;
    p.hasActed = true;
    p.lastActionLabel = label;

    state.actions.push({
      id: nextId,
      street,
      seat,
      type: recordType,
      added,
      streetTotal: p.streetBet,
      potAfter: state.pot,
      stackAfter: p.stack,
      timestamp: Date.now(),
    });
  };

  if (action.type === 'fold') {
    if (!legal.canFold) {
      // Treat illegal fold when check is free as check? No — throw so caller/UI respects rules.
      throw new Error('Cannot fold when facing no bet');
    }
    p.folded = true;
    p.hasActed = true;
    p.lastActionLabel = 'Fold';
    state.actions.push({
      id: nextId,
      street,
      seat,
      type: 'fold',
      added: 0,
      streetTotal: p.streetBet,
      potAfter: state.pot,
      stackAfter: p.stack,
      timestamp: Date.now(),
    });
    return resolveFold(state, seat);
  }

  if (action.type === 'check') {
    if (!legal.canCheck) throw new Error('Cannot check facing a bet');
    commit(0, 'check', 'Check');
  } else if (action.type === 'call') {
    if (!legal.canCall) throw new Error('Nothing to call');
    const isAllIn = legal.callAmount >= p.stack;
    commit(
      legal.callAmount,
      isAllIn ? 'all_in' : 'call',
      isAllIn ? 'All-In Call' : `Call ${formatPotChips(legal.callAmount, state.bigBlind)}`,
    );
  } else if (action.type === 'bet' || action.type === 'raise' || action.type === 'all_in') {
    const isAllInReq = action.type === 'all_in';
    const targetTotal = isAllInReq
      ? legal.maxRaiseTo || roundChips(p.streetBet + p.stack)
      : roundChips(action.amount ?? legal.minRaiseTo);

    if (!legal.canBet && !legal.canRaise) {
      // Allow all_in when player can only call all-in
      if (isAllInReq && legal.canCall) {
        commit(legal.callAmount, 'all_in', 'All-In Call');
      } else {
        throw new Error('Betting/raising is not allowed');
      }
    } else {
      const clampedTotal = roundChips(
        Math.max(legal.minRaiseTo, Math.min(legal.maxRaiseTo, targetTotal)),
      );
      const added = roundChips(clampedTotal - p.streetBet);
      const isAllIn = added >= p.stack || clampedTotal >= roundChips(opp.streetBet + opp.stack);
      const raiseIncrement = roundChips(clampedTotal - state.currentBet);
      const isFullRaise = raiseIncrement >= Math.max(state.bigBlind, state.lastRaiseSize);

      const recType: ActionType = isAllIn
        ? 'all_in'
        : state.currentBet === 0
          ? 'bet'
          : 'raise';
      const label = isAllIn
        ? `All-In ${formatPotChips(clampedTotal, state.bigBlind)}`
        : state.currentBet === 0
          ? `Bet ${formatPotChips(clampedTotal, state.bigBlind)}`
          : `Raise ${formatPotChips(clampedTotal, state.bigBlind)}`;

      commit(added, recType, label);

      if (clampedTotal > state.currentBet) {
        state.currentBet = clampedTotal;
        if (isFullRaise) {
          state.lastRaiseSize = raiseIncrement;
          opp.canRaise = true;
          opp.hasActed = false;
        } else {
          // Short all-in raise: opponent can call/fold, cannot re-raise if they already acted
          opp.canRaise = !opp.hasActed;
          opp.hasActed = false;
        }
      }
    }
  } else {
    throw new Error(`Unknown action: ${String(action.type)}`);
  }

  // Check if betting round is complete
  const betsMatched = p.streetBet === opp.streetBet;
  const someoneAllIn = p.allIn || opp.allIn;

  // If both players are all-in, or one is all-in and bets are matched (or non-all-in player already covered)
  if (
    (p.allIn && opp.allIn) ||
    (someoneAllIn && betsMatched) ||
    (p.allIn && p.streetBet <= opp.streetBet && opp.hasActed) ||
    (opp.allIn && opp.streetBet <= p.streetBet && p.hasActed)
  ) {
    return finishAllInRunout(state);
  }

  // If both have acted and bets are matched -> move to next street or showdown
  if (p.hasActed && opp.hasActed && betsMatched) {
    if (state.street === 'river') {
      return resolveShowdown(state);
    }
    dealNextStreet(state);
    return state;
  }

  // Otherwise turn passes to opponent
  state.toAct = oppSeat;
  return state;
}

/**
 * Reconstruct a HandState at any action index (for Hand Review & Coach audit).
 */
export function replayHandToAction(
  saved: {
    handNumber: number;
    smallBlind: number;
    bigBlind: number;
    buttonSeat: SeatIndex;
    startingStacks: [number, number];
    holeCards: [[Card, Card], [Card, Card]];
    board: Card[];
    actions: ActionRecord[];
  },
  upToActionCount: number,
  names: [string, string] = ['Hero', 'Villain'],
): HandState {
  // Build deterministic deck so createHand + dealNextStreet deal the exact recorded cards
  const used = new Set<Card>([
    ...saved.holeCards[0],
    ...saved.holeCards[1],
    ...saved.board,
  ]);
  const dummyCards: Card[] = [];
  for (let c = 0; c < 52; c++) {
    if (!used.has(c)) dummyCards.push(c);
  }

  // Stack pops from the END of deck:
  // createHand pops hole0[0], hole0[1], hole1[0], hole1[1]
  // flop pops burn, board[0], board[1], board[2]
  // turn pops burn, board[3]
  // river pops burn, board[4]
  const dealOrder: Card[] = [
    saved.holeCards[0][0],
    saved.holeCards[0][1],
    saved.holeCards[1][0],
    saved.holeCards[1][1],
  ];
  const pad = (idx: number) => saved.board[idx] ?? dummyCards.pop()!;
  dealOrder.push(dummyCards.pop()!, pad(0), pad(1), pad(2)); // flop
  dealOrder.push(dummyCards.pop()!, pad(3)); // turn
  dealOrder.push(dummyCards.pop()!, pad(4)); // river

  const fixedDeck = [...dummyCards, ...dealOrder.reverse()];

  let state = createHand({
    handNumber: saved.handNumber,
    config: {
      format: 'cash',
      smallBlind: saved.smallBlind,
      bigBlind: saved.bigBlind,
      startingStack: Math.max(saved.startingStacks[0], saved.startingStacks[1]),
      autoTopUp: false,
      sngHandsPerLevel: 8,
    },
    buttonSeat: saved.buttonSeat,
    stacks: saved.startingStacks,
    names,
    fixedDeck,
  });

  // Skip initial post_sb / post_bb actions (already applied by createHand)
  const decisionActions = saved.actions.filter(
    (a) => a.type !== 'post_sb' && a.type !== 'post_bb',
  );
  const count = Math.min(upToActionCount, decisionActions.length);
  for (let i = 0; i < count; i++) {
    const rec = decisionActions[i];
    if (state.result) break;
    state = applyAction(state, {
      type: rec.type as ActionType,
      amount: rec.streetTotal,
    });
  }
  return state;
}
