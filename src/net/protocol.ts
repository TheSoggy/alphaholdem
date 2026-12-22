import type { Card } from '../engine/cards';
import type { HandState, PlayerAction, SeatIndex, TableConfig } from '../engine/types';

export interface RoomSeatInfo {
  seat: SeatIndex;
  name: string;
  connected: boolean;
  stack: number;
}

export interface ChatMessage {
  id: string;
  sender: string;
  text: string;
  timestamp: number;
  system?: boolean;
}

export interface RoomOptions {
  shotClockSec: 0 | 30 | 60;
  rabbitHuntEnabled: boolean;
}

export type SanitizedHandState = Omit<HandState, 'deck'>;

export interface RoomSnapshot {
  roomCode: string;
  config: TableConfig;
  options: RoomOptions;
  seats: [RoomSeatInfo | null, RoomSeatInfo | null];
  spectatorCount: number;
  handNumber: number;
  buttonSeat: SeatIndex;
  hand: SanitizedHandState | null;
  yourSeat: SeatIndex | null;
  matchWinner: SeatIndex | null;
  turnDeadlineMs: number | null;
  /** Seats that voluntarily clicked "Show Hand" after winning by fold */
  shownSeats: SeatIndex[];
  /** Undealt cards revealed when a player triggers Rabbit Hunt after a pre-river fold */
  rabbitCards: Card[] | null;
  chat: ChatMessage[];
}

export type ClientMessage =
  | {
      type: 'join';
      name: string;
      token: string;
      preferredSeat?: SeatIndex;
      config?: Partial<TableConfig>;
      options?: Partial<RoomOptions>;
    }
  | { type: 'sit'; seat: SeatIndex }
  | { type: 'start_hand' }
  | { type: 'action'; action: PlayerAction }
  | { type: 'next_hand' }
  | { type: 'reset_match'; config?: Partial<TableConfig>; options?: Partial<RoomOptions> }
  | { type: 'show_hand' }
  | { type: 'rabbit_hunt' }
  | { type: 'timeout_check' }
  | { type: 'chat'; text: string }
  | { type: 'ping' };

export type ServerMessage =
  | { type: 'room_state'; snapshot: RoomSnapshot }
  | { type: 'error'; message: string }
  | { type: 'pong' };
