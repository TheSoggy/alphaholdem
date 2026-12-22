import {
  applyAction,
  createHand,
  DEFAULT_CASH_CONFIG,
  otherSeat,
} from '../../src/engine/game';
import type { HandState, SeatIndex, TableConfig } from '../../src/engine/types';
import type {
  ChatMessage,
  ClientMessage,
  RoomSeatInfo,
  RoomSnapshot,
  SanitizedHandState,
} from '../../src/net/protocol';

export interface PeerSession {
  id: string;
  token: string;
  name: string;
  seat: SeatIndex | null;
  connected: boolean;
}

export class HoldemRoomCore {
  roomCode: string;
  config: TableConfig = { ...DEFAULT_CASH_CONFIG };
  seats: [PeerSession | null, PeerSession | null] = [null, null];
  peers = new Map<string, PeerSession>(); // peerId -> session
  stacks: [number, number] = [DEFAULT_CASH_CONFIG.startingStack, DEFAULT_CASH_CONFIG.startingStack];
  handNumber = 0;
  buttonSeat: SeatIndex = 0;
  hand: HandState | null = null;
  matchWinner: SeatIndex | null = null;
  chat: ChatMessage[] = [];

  constructor(roomCode: string) {
    this.roomCode = roomCode;
  }

  private pushSystemChat(text: string): void {
    this.chat.push({
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      sender: 'Table',
      text,
      timestamp: Date.now(),
      system: true,
    });
    if (this.chat.length > 60) this.chat = this.chat.slice(-60);
  }

  handleJoin(
    peerId: string,
    msg: Extract<ClientMessage, { type: 'join' }>,
  ): { ok: true } | { ok: false; error: string } {
    const cleanName = (msg.name || 'Player').trim().slice(0, 18) || 'Player';

    // Apply initial config if room has no hands dealt yet and this is first seat
    if (msg.config && this.handNumber === 0 && !this.seats[0] && !this.seats[1]) {
      this.config = { ...this.config, ...msg.config };
      this.stacks = [this.config.startingStack, this.config.startingStack];
    }

    // Reconnect existing seat by token
    for (let s = 0; s < 2; s++) {
      const existing = this.seats[s as SeatIndex];
      if (existing && existing.token === msg.token) {
        existing.id = peerId;
        existing.name = cleanName;
        existing.connected = true;
        this.peers.set(peerId, existing);
        if (this.hand) this.hand.players[s as SeatIndex].name = cleanName;
        this.pushSystemChat(`${cleanName} reconnected to Seat ${s + 1}.`);
        return { ok: true };
      }
    }

    // Assign open seat if available
    let assignedSeat: SeatIndex | null = null;
    if (msg.preferredSeat !== undefined && !this.seats[msg.preferredSeat]) {
      assignedSeat = msg.preferredSeat;
    } else if (!this.seats[0]) {
      assignedSeat = 0;
    } else if (!this.seats[1]) {
      assignedSeat = 1;
    }

    const session: PeerSession = {
      id: peerId,
      token: msg.token || peerId,
      name: cleanName,
      seat: assignedSeat,
      connected: true,
    };
    this.peers.set(peerId, session);

    if (assignedSeat !== null) {
      this.seats[assignedSeat] = session;
      this.pushSystemChat(`${cleanName} joined Seat ${assignedSeat + 1}.`);
      // Auto-deal first hand once both seats are filled!
      if (this.seats[0] && this.seats[1] && !this.hand) {
        this.dealNewHand();
      }
    } else {
      this.pushSystemChat(`${cleanName} joined as spectator.`);
    }

    return { ok: true };
  }

  handleDisconnect(peerId: string): void {
    const peer = this.peers.get(peerId);
    if (!peer) return;
    peer.connected = false;
    this.peers.delete(peerId);
    this.pushSystemChat(`${peer.name} disconnected.`);
  }

  handleMessage(
    peerId: string,
    msg: ClientMessage,
  ): { ok: true } | { ok: false; error: string } {
    if (msg.type === 'join') return this.handleJoin(peerId, msg);

    const peer = this.peers.get(peerId);
    if (!peer) return { ok: false, error: 'Join room first' };

    if (msg.type === 'chat') {
      const text = msg.text.trim().slice(0, 180);
      if (text) {
        this.chat.push({
          id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          sender: peer.name,
          text,
          timestamp: Date.now(),
        });
        if (this.chat.length > 60) this.chat = this.chat.slice(-60);
      }
      return { ok: true };
    }

    if (msg.type === 'sit') {
      if (this.seats[msg.seat] && this.seats[msg.seat]!.connected) {
        return { ok: false, error: 'Seat is already occupied' };
      }
      if (peer.seat !== null) this.seats[peer.seat] = null;
      peer.seat = msg.seat;
      this.seats[msg.seat] = peer;
      this.pushSystemChat(`${peer.name} took Seat ${msg.seat + 1}.`);
      if (this.seats[0] && this.seats[1] && !this.hand) this.dealNewHand();
      return { ok: true };
    }

    if (msg.type === 'start_hand' || msg.type === 'next_hand') {
      if (!this.seats[0] || !this.seats[1]) {
        return { ok: false, error: 'Waiting for opponent to join' };
      }
      if (this.hand && !this.hand.result) {
        return { ok: false, error: 'Current hand is still in progress' };
      }
      if (this.matchWinner !== null) {
        return { ok: false, error: 'Match finished — click Rematch' };
      }
      this.dealNewHand();
      return { ok: true };
    }

    if (msg.type === 'reset_match') {
      if (msg.config) {
        this.config = { ...this.config, ...msg.config };
      }
      this.stacks = [this.config.startingStack, this.config.startingStack];
      this.handNumber = 0;
      this.matchWinner = null;
      this.hand = null;
      this.pushSystemChat(`${peer.name} started a fresh match.`);
      if (this.seats[0] && this.seats[1]) {
        this.dealNewHand();
      }
      return { ok: true };
    }

    if (msg.type === 'action') {
      if (peer.seat === null) return { ok: false, error: 'Spectators cannot act' };
      if (!this.hand || this.hand.result) return { ok: false, error: 'No active hand' };
      if (this.hand.toAct !== peer.seat) return { ok: false, error: 'Not your turn' };

      try {
        this.hand = applyAction(this.hand, msg.action);
        if (this.hand.result) {
          this.stacks = [this.hand.players[0].stack, this.hand.players[1].stack];
          if (this.config.format === 'sng') {
            if (this.stacks[0] <= 0) this.matchWinner = 1;
            else if (this.stacks[1] <= 0) this.matchWinner = 0;
          } else {
            // Cash game: if someone busts and autoTopUp is off, auto rebuy them to starting stack
            if (this.stacks[0] <= 0) this.stacks[0] = this.config.startingStack;
            if (this.stacks[1] <= 0) this.stacks[1] = this.config.startingStack;
          }
        }
        return { ok: true };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : 'Illegal action' };
      }
    }

    return { ok: true };
  }

  private dealNewHand(): void {
    if (!this.seats[0] || !this.seats[1]) return;
    this.handNumber += 1;
    if (this.handNumber > 1) {
      this.buttonSeat = otherSeat(this.buttonSeat);
    }
    this.hand = createHand({
      handNumber: this.handNumber,
      config: this.config,
      buttonSeat: this.buttonSeat,
      stacks: this.stacks,
      names: [this.seats[0].name, this.seats[1].name],
    });
  }

  /**
   * Produces a strictly sanitized snapshot for a specific recipient seat (redacting opponent's hole cards!).
   */
  getSnapshotFor(peerId: string): RoomSnapshot {
    const peer = this.peers.get(peerId);
    const viewerSeat = peer?.seat ?? null;
    const revealAll = this.hand?.result?.reason === 'showdown';

    let sanitizedHand: SanitizedHandState | null = null;
    if (this.hand) {
      const { deck: _deck, ...rest } = this.hand;
      sanitizedHand = {
        ...rest,
        players: [
          {
            ...rest.players[0],
            holeCards: revealAll || viewerSeat === 0 ? rest.players[0].holeCards : null,
          },
          {
            ...rest.players[1],
            holeCards: revealAll || viewerSeat === 1 ? rest.players[1].holeCards : null,
          },
        ],
      };
    }

    const seatInfo = (s: SeatIndex): RoomSeatInfo | null => {
      const p = this.seats[s];
      if (!p) return null;
      return {
        seat: s,
        name: p.name,
        connected: p.connected,
        stack: this.hand ? this.hand.players[s].stack : this.stacks[s],
      };
    };

    const spectators = Array.from(this.peers.values()).filter((p) => p.seat === null).length;

    return {
      roomCode: this.roomCode,
      config: this.config,
      seats: [seatInfo(0), seatInfo(1)],
      spectatorCount: spectators,
      handNumber: this.handNumber,
      buttonSeat: this.buttonSeat,
      hand: sanitizedHand,
      yourSeat: viewerSeat,
      matchWinner: this.matchWinner,
      chat: this.chat,
    };
  }
}
