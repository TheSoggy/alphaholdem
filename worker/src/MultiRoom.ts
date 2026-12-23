/**
 * Cloudflare Durable Object for 2-6 Player Private Online Home Games (PokerNow-style).
 * Full parity with H2H: Shot Clock, Table Chat, Rebuy/Top-Up, Sit Out/Back, Show Hand, Server-Redacted Cards.
 */

import {
  applyMultiAction,
  createMultiHand,
  getMultiwayLegalActions,
} from '../../src/engine/multiway';
import type { MultiHandState } from '../../src/engine/multiway';
import type { PlayerAction } from '../../src/engine/types';

interface MultiSeatInfo {
  seat: number;
  name: string;
  token: string;
  stack: number;
  connected: boolean;
  sittingOut: boolean;
}

interface MultiClientMeta {
  token: string;
  seat: number | null;
  name: string;
}

export interface MultiRoomSnapshot {
  roomCode: string;
  startingBB: number;
  shotClockSec: number;
  turnDeadlineMs: number | null;
  shownSeats: number[];
  yourSeat: number | null;
  yourSittingOut: boolean;
  seats: { seat: number; name: string; stack: number; connected: boolean; sittingOut: boolean }[];
  hand: Omit<MultiHandState, 'deck'> | null;
  chat: { id: number; sender: string; text: string; ts: number }[];
}

export class MultiRoom implements DurableObject {
  private sockets = new Map<WebSocket, MultiClientMeta>();
  private roomCode = 'HOME';
  private startingBB = 100;
  private shotClockSec = 30;
  private turnDeadlineMs: number | null = null;
  private shownSeats: Set<number> = new Set();
  private seats: (MultiSeatInfo | null)[] = [null, null, null, null, null, null];
  private hand: MultiHandState | null = null;
  private handNumber = 0;
  private buttonSeat = 0;
  private chat: { id: number; sender: string; text: string; ts: number }[] = [];

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const code = url.searchParams.get('code');
    if (code) this.roomCode = code.toUpperCase();

    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response(
        JSON.stringify({
          roomCode: this.roomCode,
          players: this.seats.filter(Boolean).length,
          maxSeats: 6,
        }),
        { headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' } },
      );
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();

    const meta: MultiClientMeta = { token: '', seat: null, name: 'Guest' };
    this.sockets.set(server, meta);

    server.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
        this.handleMessage(server, msg);
      } catch {
        // ignore malformed
      }
    });

    server.addEventListener('close', () => {
      this.handleDisconnect(server);
    });

    return new Response(null, { status: 101, webSocket: client });
  }

  private refreshClock(): void {
    if (!this.hand || this.hand.result || this.hand.toAct === null || this.shotClockSec <= 0) {
      this.turnDeadlineMs = null;
    } else {
      this.turnDeadlineMs = Date.now() + this.shotClockSec * 1000;
    }
  }

  private syncStacksFromHand(): void {
    if (!this.hand?.result) return;
    for (const p of this.hand.players) {
      const seatObj = this.seats.find((s) => s && s.name === p.name);
      if (seatObj) seatObj.stack = p.stack;
    }
  }

  private handleMessage(ws: WebSocket, msg: Record<string, unknown>): void {
    const meta = this.sockets.get(ws);
    if (!meta) return;

    if (msg.type === 'join') {
      const name = String(msg.name ?? 'Player').trim().slice(0, 18) || 'Player';
      const token = String(msg.token ?? crypto.randomUUID());
      const reqBB = Number(msg.startingBB);
      if (this.seats.every((s) => s === null) && (reqBB === 50 || reqBB === 100 || reqBB === 200)) {
        this.startingBB = reqBB;
      }

      let seatIdx = this.seats.findIndex((s) => s && s.token === token);
      if (seatIdx === -1) {
        seatIdx = this.seats.findIndex(
          (s) => s && !s.connected && s.name.toLowerCase() === name.toLowerCase(),
        );
        if (seatIdx !== -1 && this.seats[seatIdx]) {
          this.seats[seatIdx]!.token = token;
        }
      }
      if (seatIdx === -1) {
        seatIdx = this.seats.findIndex((s) => s === null);
        if (seatIdx !== -1) {
          this.seats[seatIdx] = {
            seat: seatIdx,
            name,
            token,
            stack: this.startingBB * 2,
            connected: true,
            sittingOut: false,
          };
        }
      }

      if (seatIdx !== -1 && this.seats[seatIdx]) {
        this.seats[seatIdx]!.connected = true;
        this.seats[seatIdx]!.name = name;
        meta.seat = seatIdx;
      } else {
        meta.seat = null;
      }
      meta.token = token;
      meta.name = name;

      const activeCount = this.seats.filter((s) => s !== null && !s.sittingOut).length;
      if (activeCount >= 2 && !this.hand) {
        this.dealNewHand();
      }
      this.broadcast();
      return;
    }

    if (msg.type === 'action' && meta.seat !== null && this.hand && !this.hand.result) {
      const activeIndex = this.hand.players.findIndex(
        (p) => p.name === this.seats[meta.seat!]?.name,
      );
      if (activeIndex !== -1 && this.hand.toAct === activeIndex) {
        this.hand = applyMultiAction(this.hand, msg.action as PlayerAction);
        this.syncStacksFromHand();
        this.refreshClock();
        this.broadcast();
      }
      return;
    }

    if (msg.type === 'check_timeout' && this.hand && !this.hand.result && this.turnDeadlineMs) {
      if (Date.now() >= this.turnDeadlineMs && this.hand.toAct !== null) {
        const leg = getMultiwayLegalActions(this.hand, this.hand.toAct);
        this.hand = applyMultiAction(this.hand, { type: leg.canCheck ? 'check' : 'fold' });
        this.syncStacksFromHand();
        this.refreshClock();
        this.broadcast();
      }
      return;
    }

    if (msg.type === 'next_hand' && meta.seat !== null) {
      if (!this.hand || this.hand.result) {
        this.dealNewHand();
        this.broadcast();
      }
      return;
    }

    if (msg.type === 'rebuy' && meta.seat !== null && this.seats[meta.seat]) {
      const target = this.startingBB * 2;
      if (!this.hand || this.hand.result) {
        this.seats[meta.seat]!.stack = Math.max(this.seats[meta.seat]!.stack, target);
        this.broadcast();
      }
      return;
    }

    if (msg.type === 'toggle_sitout' && meta.seat !== null && this.seats[meta.seat]) {
      this.seats[meta.seat]!.sittingOut = !this.seats[meta.seat]!.sittingOut;
      this.broadcast();
      return;
    }

    if (msg.type === 'show_hand' && meta.seat !== null && this.hand?.result) {
      const idx = this.hand.players.findIndex((p) => p.name === this.seats[meta.seat!]?.name);
      if (idx !== -1) {
        this.shownSeats.add(idx);
        this.broadcast();
      }
      return;
    }

    if (msg.type === 'chat') {
      const text = String(msg.text ?? '').trim().slice(0, 140);
      if (text) {
        this.chat.push({ id: this.chat.length + 1, sender: meta.name, text, ts: Date.now() });
        if (this.chat.length > 40) this.chat.shift();
        this.broadcast();
      }
    }
  }

  private handleDisconnect(ws: WebSocket): void {
    const meta = this.sockets.get(ws);
    this.sockets.delete(ws);
    if (meta && meta.seat !== null && this.seats[meta.seat]) {
      this.seats[meta.seat]!.connected = false;
      this.broadcast();
    }
  }

  private dealNewHand(): void {
    const activeSeats = this.seats.filter(
      (s): s is MultiSeatInfo => s !== null && !s.sittingOut,
    );
    if (activeSeats.length < 2) {
      this.hand = null;
      this.turnDeadlineMs = null;
      return;
    }
    const defaultStack = this.startingBB * 2;
    for (const s of activeSeats) {
      if (s.stack <= 4) s.stack = defaultStack;
    }
    this.handNumber += 1;
    this.buttonSeat = (this.buttonSeat + 1) % activeSeats.length;
    this.shownSeats.clear();
    this.hand = createMultiHand({
      handNumber: this.handNumber,
      smallBlind: 1,
      bigBlind: 2,
      buttonSeat: this.buttonSeat,
      players: activeSeats.map((s) => ({
        name: s.name,
        persona: 'human',
        stack: s.stack,
      })),
    });
    this.refreshClock();
  }

  private broadcast(): void {
    for (const [ws, meta] of this.sockets) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      const yourPlayerIdx =
        this.hand && meta.seat !== null && this.seats[meta.seat]
          ? this.hand.players.findIndex((p) => p.name === this.seats[meta.seat!]!.name)
          : -1;

      const sanitizedHand: Omit<MultiHandState, 'deck'> | null = this.hand
        ? {
            handNumber: this.hand.handNumber,
            smallBlind: this.hand.smallBlind,
            bigBlind: this.hand.bigBlind,
            buttonSeat: this.hand.buttonSeat,
            street: this.hand.street,
            board: this.hand.board,
            pot: this.hand.pot,
            currentBet: this.hand.currentBet,
            lastRaiseSize: this.hand.lastRaiseSize,
            toAct: this.hand.toAct,
            actions: this.hand.actions,
            result: this.hand.result,
            startingStacks: this.hand.startingStacks,
            players: this.hand.players.map((p, idx) => ({
              ...p,
              holeCards:
                idx === yourPlayerIdx ||
                this.shownSeats.has(idx) ||
                (this.hand!.result?.reason === 'showdown' && !p.folded)
                  ? p.holeCards
                  : null,
            })),
          }
        : null;

      const snap: MultiRoomSnapshot = {
        roomCode: this.roomCode,
        startingBB: this.startingBB,
        shotClockSec: this.shotClockSec,
        turnDeadlineMs: this.turnDeadlineMs,
        shownSeats: Array.from(this.shownSeats),
        yourSeat: yourPlayerIdx >= 0 ? yourPlayerIdx : null,
        yourSittingOut: Boolean(meta.seat !== null && this.seats[meta.seat]?.sittingOut),
        seats: this.seats
          .filter((s): s is MultiSeatInfo => s !== null)
          .map((s) => ({
            seat: s.seat,
            name: s.name,
            stack: s.stack,
            connected: s.connected,
            sittingOut: s.sittingOut,
          })),
        hand: sanitizedHand,
        chat: this.chat,
      };
      try {
        ws.send(JSON.stringify({ type: 'snapshot', snapshot: snap }));
      } catch {
        // ignore closed
      }
    }
  }
}
