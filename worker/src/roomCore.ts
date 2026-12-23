import type { Card } from '../../src/engine/cards';
import { cardToPretty } from '../../src/engine/cards';
import {
  applyAction,
  createHand,
  DEFAULT_CASH_CONFIG,
  getLegalActions,
  otherSeat,
} from '../../src/engine/game';
import type { HandState, SeatIndex, TableConfig } from '../../src/engine/types';
import type {
  ChatMessage,
  ClientMessage,
  RoomOptions,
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
  options: RoomOptions = { shotClockSec: 0, rabbitHuntEnabled: true };
  seats: [PeerSession | null, PeerSession | null] = [null, null];
  peers = new Map<string, PeerSession>();
  stacks: [number, number] = [DEFAULT_CASH_CONFIG.startingStack, DEFAULT_CASH_CONFIG.startingStack];
  handNumber = 0;
  buttonSeat: SeatIndex = 0;
  hand: HandState | null = null;
  matchWinner: SeatIndex | null = null;
  turnDeadlineMs: number | null = null;
  shownSeats = new Set<SeatIndex>();
  rabbitCards: Card[] | null = null;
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

  private refreshTurnDeadline(): void {
    if (this.hand && !this.hand.result && this.hand.toAct !== null && this.options.shotClockSec > 0) {
      this.turnDeadlineMs = Date.now() + this.options.shotClockSec * 1000;
    } else {
      this.turnDeadlineMs = null;
    }
  }

  /** Checks if shot clock expired and applies safe auto-check/auto-fold. Returns true if state changed. */
  checkTurnTimeout(now: number = Date.now()): boolean {
    if (!this.hand || this.hand.result || this.hand.toAct === null) return false;
    if (!this.turnDeadlineMs || now < this.turnDeadlineMs) return false;

    const actor = this.hand.toAct;
    const legal = getLegalActions(this.hand, actor);
    const autoAction = legal.canCheck ? ({ type: 'check' } as const) : ({ type: 'fold' } as const);
    const actorName = this.hand.players[actor].name;
    this.hand = applyAction(this.hand, autoAction);
    this.pushSystemChat(
      `${actorName} timed out — auto-${autoAction.type}.`,
    );
    this.onAfterAction();
    return true;
  }

  private onAfterAction(): void {
    if (!this.hand) return;
    if (this.hand.result) {
      this.turnDeadlineMs = null;
      this.stacks = [this.hand.players[0].stack, this.hand.players[1].stack];
      if (this.config.format === 'sng') {
        if (this.stacks[0] <= 0) this.matchWinner = 1;
        else if (this.stacks[1] <= 0) this.matchWinner = 0;
      } else {
        if (this.stacks[0] <= 0) this.stacks[0] = this.config.startingStack;
        if (this.stacks[1] <= 0) this.stacks[1] = this.config.startingStack;
      }
    } else {
      this.refreshTurnDeadline();
    }
  }

  handleJoin(
    peerId: string,
    msg: Extract<ClientMessage, { type: 'join' }>,
  ): { ok: true } | { ok: false; error: string } {
    const cleanName = (msg.name || 'Player').trim().slice(0, 18) || 'Player';

    if (this.handNumber === 0 && !this.seats[0] && !this.seats[1]) {
      if (msg.config) {
        this.config = { ...this.config, ...msg.config };
        this.stacks = [this.config.startingStack, this.config.startingStack];
      }
      if (msg.options) {
        this.options = { ...this.options, ...msg.options };
      }
    }

    for (let s = 0; s < 2; s++) {
      const existing = this.seats[s as SeatIndex];
      if (existing && existing.token === msg.token) {
        if (existing.id !== peerId) {
          this.peers.delete(existing.id);
        }
        existing.id = peerId;
        existing.name = cleanName;
        existing.connected = true;
        this.peers.set(peerId, existing);
        if (this.hand) this.hand.players[s as SeatIndex].name = cleanName;
        this.pushSystemChat(`${cleanName} reconnected to Seat ${s + 1}.`);
        return { ok: true };
      }
    }

    let assignedSeat: SeatIndex | null = null;
    const isSeatOpen = (s: SeatIndex) => !this.seats[s] || !this.seats[s]!.connected;
    if (msg.preferredSeat !== undefined && isSeatOpen(msg.preferredSeat)) {
      assignedSeat = msg.preferredSeat;
    } else if (isSeatOpen(0)) {
      assignedSeat = 0;
    } else if (isSeatOpen(1)) {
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
      if (this.hand) this.hand.players[assignedSeat].name = cleanName;
      this.pushSystemChat(`${cleanName} joined Seat ${assignedSeat + 1}.`);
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
    this.peers.delete(peerId);
    // Only mark seat disconnected if this socket is still the active owner of that seat
    if (peer.id === peerId) {
      peer.connected = false;
      this.pushSystemChat(`${peer.name} disconnected.`);
    }
  }

  handleMessage(
    peerId: string,
    msg: ClientMessage,
  ): { ok: true } | { ok: false; error: string } {
    if (msg.type === 'join') return this.handleJoin(peerId, msg);
    if (msg.type === 'timeout_check') {
      this.checkTurnTimeout();
      return { ok: true };
    }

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

    if (msg.type === 'show_hand') {
      if (peer.seat === null || !this.hand || !this.hand.result) {
        return { ok: false, error: 'Can only show hand after the hand ends' };
      }
      if (!this.shownSeats.has(peer.seat)) {
        this.shownSeats.add(peer.seat);
        const cards = this.hand.players[peer.seat].holeCards;
        if (cards) {
          this.pushSystemChat(
            `${peer.name} showed ${cardToPretty(cards[0])} ${cardToPretty(cards[1])}.`,
          );
        }
      }
      return { ok: true };
    }

    if (msg.type === 'rabbit_hunt') {
      if (!this.options.rabbitHuntEnabled) {
        return { ok: false, error: 'Rabbit Hunt is disabled for this room' };
      }
      if (!this.hand || !this.hand.result || this.hand.result.reason !== 'fold') {
        return { ok: false, error: 'Rabbit Hunt is only available after a fold' };
      }
      if (this.hand.board.length >= 5) {
        return { ok: false, error: 'All 5 community cards were already dealt' };
      }
      if (!this.rabbitCards) {
        // Peek remaining cards from server deck without mutating board
        const copyDeck = [...this.hand.deck];
        const preview: Card[] = [];
        let curLen = this.hand.board.length;
        while (curLen < 5 && copyDeck.length >= 2) {
          copyDeck.pop(); // burn
          if (curLen === 0) {
            preview.push(copyDeck.pop()!, copyDeck.pop()!, copyDeck.pop()!);
            curLen = 3;
          } else {
            preview.push(copyDeck.pop()!);
            curLen++;
          }
        }
        this.rabbitCards = preview;
        this.pushSystemChat(
          `${peer.name} rabbit hunted: ${preview.map(cardToPretty).join(' ')}.`,
        );
      }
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
      if (msg.config) this.config = { ...this.config, ...msg.config };
      if (msg.options) this.options = { ...this.options, ...msg.options };
      this.stacks = [this.config.startingStack, this.config.startingStack];
      this.handNumber = 0;
      this.matchWinner = null;
      this.hand = null;
      this.turnDeadlineMs = null;
      this.shownSeats.clear();
      this.rabbitCards = null;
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
        this.onAfterAction();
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
    this.shownSeats.clear();
    this.rabbitCards = null;
    this.hand = createHand({
      handNumber: this.handNumber,
      config: this.config,
      buttonSeat: this.buttonSeat,
      stacks: this.stacks,
      names: [this.seats[0].name, this.seats[1].name],
    });
    this.refreshTurnDeadline();
  }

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
            holeCards:
              revealAll || viewerSeat === 0 || this.shownSeats.has(0)
                ? rest.players[0].holeCards
                : null,
          },
          {
            ...rest.players[1],
            holeCards:
              revealAll || viewerSeat === 1 || this.shownSeats.has(1)
                ? rest.players[1].holeCards
                : null,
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
      options: this.options,
      seats: [seatInfo(0), seatInfo(1)],
      spectatorCount: spectators,
      handNumber: this.handNumber,
      buttonSeat: this.buttonSeat,
      hand: sanitizedHand,
      yourSeat: viewerSeat,
      matchWinner: this.matchWinner,
      turnDeadlineMs: this.turnDeadlineMs,
      shownSeats: Array.from(this.shownSeats),
      rabbitCards: this.rabbitCards,
      chat: this.chat,
    };
  }
}
