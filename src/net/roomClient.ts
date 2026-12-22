import type { PlayerAction, SeatIndex, TableConfig } from '../engine/types';
import type { ClientMessage, RoomOptions, RoomSnapshot, ServerMessage } from './protocol';

export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

export function generateRoomCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return code;
}

export function getOrCreateSessionToken(): string {
  try {
    const key = 'alphaholdem_session_token';
    const existing = sessionStorage.getItem(key);
    if (existing) return existing;
    const token =
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `${Date.now()}_${Math.random().toString(36).slice(2)}`;
    sessionStorage.setItem(key, token);
    return token;
  } catch {
    return `${Date.now()}_${Math.random().toString(36).slice(2)}`;
  }
}

export function buildRoomWsUrl(roomCode: string): string {
  const envBase = (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_WS_URL;
  const code = roomCode.trim().toUpperCase();
  if (envBase) {
    const clean = envBase.replace(/\/$/, '');
    return `${clean}/api/room/${code}/ws`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/api/room/${code}/ws`;
}

export class HoldemRoomClient {
  private ws: WebSocket | null = null;
  private pingTimer: number | null = null;
  private reconnectTimer: number | null = null;
  private closedManually = false;
  private joinPayload: Extract<ClientMessage, { type: 'join' }> | null = null;
  private roomCode = '';

  onStatus?: (status: ConnectionStatus, detail?: string) => void;
  onSnapshot?: (snapshot: RoomSnapshot) => void;
  onError?: (message: string) => void;

  connect(options: {
    roomCode: string;
    name: string;
    config?: Partial<TableConfig>;
    roomOptions?: Partial<RoomOptions>;
    preferredSeat?: SeatIndex;
  }): void {
    this.disconnect();
    this.closedManually = false;
    this.roomCode = options.roomCode.trim().toUpperCase();
    this.joinPayload = {
      type: 'join',
      name: options.name,
      token: getOrCreateSessionToken(),
      config: options.config,
      options: options.roomOptions,
      preferredSeat: options.preferredSeat,
    };
    this.openSocket();
  }

  private openSocket(): void {
    const url = buildRoomWsUrl(this.roomCode);
    this.onStatus?.('connecting', url);

    try {
      const ws = new WebSocket(url);
      this.ws = ws;

      ws.onopen = () => {
        this.onStatus?.('connected');
        if (this.joinPayload) {
          this.send(this.joinPayload);
        }
        this.pingTimer = window.setInterval(() => {
          if (this.ws?.readyState === WebSocket.OPEN) {
            this.send({ type: 'ping' });
          }
        }, 20000);
      };

      ws.onmessage = (e) => {
        try {
          const msg = JSON.parse(String(e.data)) as ServerMessage;
          if (msg.type === 'room_state') {
            this.onSnapshot?.(msg.snapshot);
          } else if (msg.type === 'error') {
            this.onError?.(msg.message);
          }
        } catch {
          // ignore invalid frame
        }
      };

      ws.onerror = () => {
        this.onStatus?.(
          'error',
          'Could not connect to room server. Run `pnpm dev:all` locally or deploy with `pnpm deploy` (Cloudflare Workers).',
        );
      };

      ws.onclose = () => {
        if (this.pingTimer) {
          clearInterval(this.pingTimer);
          this.pingTimer = null;
        }
        if (!this.closedManually) {
          this.onStatus?.('disconnected', 'Reconnecting...');
          this.reconnectTimer = window.setTimeout(() => this.openSocket(), 2200);
        } else {
          this.onStatus?.('disconnected');
        }
      };
    } catch {
      this.onStatus?.('error', 'WebSocket unavailable');
    }
  }

  send(msg: ClientMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  sendAction(action: PlayerAction): void {
    this.send({ type: 'action', action });
  }

  nextHand(): void {
    this.send({ type: 'next_hand' });
  }

  resetMatch(config?: Partial<TableConfig>): void {
    this.send({ type: 'reset_match', config });
  }

  sendChat(text: string): void {
    this.send({ type: 'chat', text });
  }

  showHand(): void {
    this.send({ type: 'show_hand' });
  }

  rabbitHunt(): void {
    this.send({ type: 'rabbit_hunt' });
  }

  checkTimeout(): void {
    this.send({ type: 'timeout_check' });
  }

  disconnect(): void {
    this.closedManually = true;
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.pingTimer = null;
    this.reconnectTimer = null;
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }
}
