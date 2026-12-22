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

export type SanitizedHandState = Omit<HandState, 'deck'>;

export interface RoomSnapshot {
  roomCode: string;
  config: TableConfig;
  seats: [RoomSeatInfo | null, RoomSeatInfo | null];
  spectatorCount: number;
  handNumber: number;
  buttonSeat: SeatIndex;
  hand: SanitizedHandState | null;
  yourSeat: SeatIndex | null;
  matchWinner: SeatIndex | null;
  chat: ChatMessage[];
}

export type ClientMessage =
  | {
      type: 'join';
      name: string;
      token: string;
      preferredSeat?: SeatIndex;
      config?: Partial<TableConfig>;
    }
  | { type: 'sit'; seat: SeatIndex }
  | { type: 'start_hand' }
  | { type: 'action'; action: PlayerAction }
  | { type: 'next_hand' }
  | { type: 'reset_match'; config?: Partial<TableConfig> }
  | { type: 'chat'; text: string }
  | { type: 'ping' };

export type ServerMessage =
  | { type: 'room_state'; snapshot: RoomSnapshot }
  | { type: 'error'; message: string }
  | { type: 'pong' };
