import type { Card } from './cards';
import type { HandEvaluation } from './evaluator';

export type SeatIndex = 0 | 1;
export type Street = 'preflop' | 'flop' | 'turn' | 'river' | 'showdown';
export type GameFormat = 'cash' | 'sng';
export type BotDifficulty = 'gto' | 'adaptive' | 'nit' | 'station' | 'maniac';

export type ActionType = 'fold' | 'check' | 'call' | 'bet' | 'raise' | 'all_in';

export interface PlayerAction {
  type: ActionType;
  /** Total chips put into the current street by this player after the action (for bet/raise/all_in) */
  amount?: number;
}

export interface ActionRecord {
  id: number;
  street: Exclude<Street, 'showdown'>;
  seat: SeatIndex;
  type: ActionType | 'post_sb' | 'post_bb';
  /** Chips added by this action */
  added: number;
  /** Player's total street commitment after this action */
  streetTotal: number;
  /** Pot size after this action */
  potAfter: number;
  /** Player's stack after this action */
  stackAfter: number;
  timestamp: number;
}

export interface PlayerState {
  seat: SeatIndex;
  name: string;
  stack: number;
  holeCards: [Card, Card] | null;
  /** Total chips committed on the current street */
  streetBet: number;
  /** Total chips committed across the entire hand */
  handBet: number;
  folded: boolean;
  allIn: boolean;
  /** Whether this player has acted since the last full bet/raise on this street */
  hasActed: boolean;
  /** Whether this player is allowed to raise on this street (false if reopened only by a short all-in) */
  canRaise: boolean;
  lastActionLabel: string | null;
}

export interface LegalActions {
  canFold: boolean;
  canCheck: boolean;
  canCall: boolean;
  callAmount: number;
  canBet: boolean;
  canRaise: boolean;
  /** Minimum total street commitment for a bet or raise (not counting short all-in) */
  minRaiseTo: number;
  /** Maximum total street commitment (player's streetBet + stack) */
  maxRaiseTo: number;
  /** Minimum chips to add for a legal bet/raise */
  minAdd: number;
  /** Maximum chips to add (all-in) */
  maxAdd: number;
}

export interface HandResult {
  winners: SeatIndex[];
  /** Net chip delta for each seat (won - committed) */
  netChips: [number, number];
  /** Total chips awarded from pot to each seat */
  payouts: [number, number];
  reason: 'fold' | 'showdown';
  evaluations: [HandEvaluation | null, HandEvaluation | null];
  winningCards: Card[];
  summary: string;
  /** Optional second runout board when Run It Twice triggers on an all-in before River */
  secondBoard?: Card[];
  runItTwiceSummary?: string;
}

export interface TableConfig {
  format: GameFormat;
  smallBlind: number;
  bigBlind: number;
  startingStack: number;
  autoTopUp: boolean;
  /** For SNG: hands per blind level before doubling/escalating */
  sngHandsPerLevel: number;
  /** Live cash realism options */
  runItTwice?: boolean;
  bbAnte?: boolean;
  straddle?: boolean;
  bombPot?: boolean;
}

export interface HandState {
  handNumber: number;
  config: TableConfig;
  smallBlind: number;
  bigBlind: number;
  /** In Heads-Up, button === smallBlind seat */
  buttonSeat: SeatIndex;
  street: Street;
  deck: Card[];
  board: Card[];
  pot: number;
  /** Highest streetBet on current street */
  currentBet: number;
  /** Size of the last full bet/raise increment (min = bigBlind) */
  lastRaiseSize: number;
  /** Seat whose turn it is, or null if hand is finished / running out */
  toAct: SeatIndex | null;
  players: [PlayerState, PlayerState];
  actions: ActionRecord[];
  result: HandResult | null;
  /** Snapshot of starting stacks before blinds were posted */
  startingStacks: [number, number];
}

export interface SavedHand {
  id: string;
  handNumber: number;
  timestamp: number;
  mode: 'ai' | 'online';
  opponentName: string;
  smallBlind: number;
  bigBlind: number;
  buttonSeat: SeatIndex;
  heroSeat: SeatIndex;
  startingStacks: [number, number];
  holeCards: [[Card, Card], [Card, Card]];
  board: Card[];
  actions: ActionRecord[];
  result: HandResult;
}

export interface SessionStats {
  hands: number;
  netBB: number;
  evAdjustedBB: number;
  vpipHands: number;
  pfrHands: number;
  threeBetOpps: number;
  threeBetHands: number;
  cbetOpps: number;
  cbetHands: number;
  wentToShowdown: number;
  wonAtShowdown: number;
  bbHistory: number[];
  evHistory: number[];
  btnHands: number;
  btnNetBB: number;
  bbHands: number;
  bbNetBB: number;
  srpHands: number;
  srpNetBB: number;
  threeBetPotHands: number;
  threeBetPotNetBB: number;
  gtoDecisions: number;
  gtoOptimal: number;
  evLossByStreet: { preflop: number; flop: number; turn: number; river: number };
}

export const EMPTY_STATS: SessionStats = {
  hands: 0,
  netBB: 0,
  evAdjustedBB: 0,
  vpipHands: 0,
  pfrHands: 0,
  threeBetOpps: 0,
  threeBetHands: 0,
  cbetOpps: 0,
  cbetHands: 0,
  wentToShowdown: 0,
  wonAtShowdown: 0,
  bbHistory: [0],
  evHistory: [0],
  btnHands: 0,
  btnNetBB: 0,
  bbHands: 0,
  bbNetBB: 0,
  srpHands: 0,
  srpNetBB: 0,
  threeBetPotHands: 0,
  threeBetPotNetBB: 0,
  gtoDecisions: 0,
  gtoOptimal: 0,
  evLossByStreet: { preflop: 0, flop: 0, turn: 0, river: 0 },
};

export const SNG_BLIND_SCHEDULE: readonly [number, number][] = [
  [1, 2],
  [1.5, 3],
  [2, 4],
  [3, 6],
  [4, 8],
  [6, 12],
  [8, 16],
  [12, 24],
  [16, 32],
  [25, 50],
];
