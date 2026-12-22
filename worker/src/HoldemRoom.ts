import type { ClientMessage, ServerMessage } from '../../src/net/protocol';
import { HoldemRoomCore } from './roomCore';

interface Env {
  HOLDEM_ROOM: DurableObjectNamespace;
}

export class HoldemRoom implements DurableObject {
  private core: HoldemRoomCore | null = null;
  private sockets = new Map<string, WebSocket>();

  constructor(
    private state: DurableObjectState,
    private env: Env,
  ) {}

  private ensureCore(roomCode: string): HoldemRoomCore {
    if (!this.core) {
      this.core = new HoldemRoomCore(roomCode);
    }
    return this.core;
  }

  private broadcast(): void {
    if (!this.core) return;
    if (this.core.turnDeadlineMs) {
      this.state.storage.setAlarm(this.core.turnDeadlineMs).catch(() => {});
    }
    for (const [peerId, ws] of this.sockets.entries()) {
      try {
        const msg: ServerMessage = {
          type: 'room_state',
          snapshot: this.core.getSnapshotFor(peerId),
        };
        ws.send(JSON.stringify(msg));
      } catch {
        this.sockets.delete(peerId);
      }
    }
  }

  async alarm(): Promise<void> {
    if (this.core && this.core.checkTurnTimeout(Date.now())) {
      this.broadcast();
    }
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const roomCode = url.searchParams.get('code') || 'ROOM';
    const core = this.ensureCore(roomCode);

    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response(
        JSON.stringify({
          roomCode: core.roomCode,
          players: core.seats.filter(Boolean).length,
          handNumber: core.handNumber,
        }),
        { headers: { 'content-type': 'application/json' } },
      );
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();

    const peerId = crypto.randomUUID();
    this.sockets.set(peerId, server);

    server.addEventListener('message', (event) => {
      try {
        const msg = JSON.parse(String(event.data)) as ClientMessage;
        if (msg.type === 'ping') {
          server.send(JSON.stringify({ type: 'pong' } satisfies ServerMessage));
          return;
        }
        const res = core.handleMessage(peerId, msg);
        if (!res.ok) {
          server.send(
            JSON.stringify({ type: 'error', message: res.error } satisfies ServerMessage),
          );
          return;
        }
        this.broadcast();
      } catch {
        server.send(
          JSON.stringify({
            type: 'error',
            message: 'Malformed message',
          } satisfies ServerMessage),
        );
      }
    });

    server.addEventListener('close', () => {
      this.sockets.delete(peerId);
      core.handleDisconnect(peerId);
      this.broadcast();
    });

    server.addEventListener('error', () => {
      this.sockets.delete(peerId);
      core.handleDisconnect(peerId);
      this.broadcast();
    });

    return new Response(null, { status: 101, webSocket: client });
  }
}
