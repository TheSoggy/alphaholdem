/**
 * Client helpers for Quick Match Queue, ELO Leaderboard, and 2-6 Player Online MultiRoom WebSocket.
 */

import { getSyncApiBase } from './syncClient';
import type { MultiHandState } from '../engine/multiway';
import type { PlayerAction } from '../engine/types';

export interface EloEntry {
  name: string;
  elo: number;
  wins: number;
  losses: number;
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

export interface DailyScoreEntry {
  name: string;
  scorePct: number;
  evLossBB: number;
  emojis: string;
  ts: number;
}

export async function fetchDailyLeaderboard(date: string): Promise<DailyScoreEntry[]> {
  try {
    const res = await fetch(
      `${getSyncApiBase()}/api/lobby/daily?date=${encodeURIComponent(date)}`,
      { cache: 'no-store' },
    );
    if (!res.ok) return [];
    const json = (await res.json()) as { leaderboard?: DailyScoreEntry[] };
    return json.leaderboard ?? [];
  } catch {
    return [];
  }
}

export async function submitDailyScore(payload: {
  date: string;
  name: string;
  scorePct: number;
  evLossBB: number;
  emojis: string;
}): Promise<DailyScoreEntry[]> {
  try {
    const res = await fetch(`${getSyncApiBase()}/api/lobby/daily`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) return [];
    const json = (await res.json()) as { leaderboard?: DailyScoreEntry[] };
    return json.leaderboard ?? [];
  } catch {
    return [];
  }
}

export async function fetchEloLeaderboard(): Promise<{
  leaderboard: EloEntry[];
  waitingCount: number;
}> {
  try {
    const res = await fetch(`${getSyncApiBase()}/api/lobby/elo`, { cache: 'no-store' });
    if (!res.ok) return { leaderboard: [], waitingCount: 0 };
    return (await res.json()) as { leaderboard: EloEntry[]; waitingCount: number };
  } catch {
    return { leaderboard: [], waitingCount: 0 };
  }
}

export async function reportEloResult(winnerName: string, loserName: string): Promise<void> {
  try {
    await fetch(`${getSyncApiBase()}/api/lobby/report`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ winnerName, loserName }),
    });
  } catch {
    // non-fatal
  }
}

export async function joinQuickMatchQueue(
  playerId: string,
  name: string,
  startingBB: number,
): Promise<{ matched: boolean; roomCode?: string; opponentName?: string; waitingCount?: number }> {
  const res = await fetch(`${getSyncApiBase()}/api/lobby/queue`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ playerId, name, startingBB }),
  });
  return (await res.json()) as {
    matched: boolean;
    roomCode?: string;
    opponentName?: string;
    waitingCount?: number;
  };
}

export async function pollQuickMatchQueue(
  playerId: string,
): Promise<{ matched: boolean; roomCode?: string; opponentName?: string; waitingCount?: number }> {
  const res = await fetch(
    `${getSyncApiBase()}/api/lobby/queue?playerId=${encodeURIComponent(playerId)}`,
    { cache: 'no-store' },
  );
  return (await res.json()) as {
    matched: boolean;
    roomCode?: string;
    opponentName?: string;
    waitingCount?: number;
  };
}

export async function leaveQuickMatchQueue(playerId: string): Promise<void> {
  try {
    await fetch(`${getSyncApiBase()}/api/lobby/queue?playerId=${encodeURIComponent(playerId)}`, {
      method: 'DELETE',
    });
  } catch {
    // ignore
  }
}

export function getMultiRoomWsUrl(code: string): string {
  const base = getSyncApiBase();
  const wsBase = base.replace(/^https:\/\//i, 'wss://').replace(/^http:\/\//i, 'ws://');
  return `${wsBase}/api/multi/${encodeURIComponent(code.toUpperCase())}/ws`;
}

export class MultiRoomClient {
  private ws: WebSocket | null = null;
  private token = `mt_${Math.random().toString(36).slice(2, 10)}`;
  public onSnapshot: ((snap: MultiRoomSnapshot) => void) | null = null;
  public onStatus: ((connected: boolean) => void) | null = null;

  connect(code: string, name: string, startingBB: number): void {
    this.disconnect();
    const ws = new WebSocket(getMultiRoomWsUrl(code));
    this.ws = ws;
    ws.onopen = () => {
      this.onStatus?.(true);
      ws.send(JSON.stringify({ type: 'join', name, token: this.token, startingBB }));
    };
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as {
          type?: string;
          snapshot?: MultiRoomSnapshot;
        };
        if (msg.type === 'snapshot' && msg.snapshot) {
          this.onSnapshot?.(msg.snapshot);
        }
      } catch {
        // ignore
      }
    };
    ws.onclose = () => {
      this.onStatus?.(false);
    };
  }

  sendAction(action: PlayerAction): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'action', action }));
    }
  }

  nextHand(): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'next_hand' }));
    }
  }

  sendChat(text: string): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'chat', text }));
    }
  }

  rebuy(): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'rebuy' }));
    }
  }

  toggleSitOut(): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'toggle_sitout' }));
    }
  }

  showHand(): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'show_hand' }));
    }
  }

  checkTimeout(): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'check_timeout' }));
    }
  }

  disconnect(): void {
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }
}
