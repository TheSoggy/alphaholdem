/**
 * Cloudflare SQLite-backed Durable Object for Quick Match Queue + Persistent ELO Leaderboard.
 */

const CORS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
  'access-control-allow-headers': 'Content-Type',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...CORS },
  });
}

interface QueueEntry {
  playerId: string;
  name: string;
  startingBB: number;
  joinedAt: number;
}

interface MatchAssignment {
  roomCode: string;
  opponentName: string;
  startingBB: number;
  createdAt: number;
}

export interface EloRecord {
  name: string;
  elo: number;
  wins: number;
  losses: number;
}

function randomRoomCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = 'QM';
  for (let i = 0; i < 4; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

export class MatchLobby implements DurableObject {
  private state: DurableObjectState;
  private queue: Map<string, QueueEntry> = new Map();
  private assignments: Map<string, MatchAssignment> = new Map();

  constructor(state: DurableObjectState) {
    this.state = state;
  }

  private pruneStale(): void {
    const now = Date.now();
    for (const [id, entry] of this.queue) {
      if (now - entry.joinedAt > 65_000) this.queue.delete(id);
    }
    for (const [id, m] of this.assignments) {
      if (now - m.createdAt > 120_000) this.assignments.delete(id);
    }
  }

  async fetch(request: Request): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS });
    }

    const url = new URL(request.url);
    const path = url.pathname;
    this.pruneStale();

    // Quick Match Queue
    if (path.endsWith('/queue')) {
      if (request.method === 'GET') {
        const playerId = url.searchParams.get('playerId') ?? '';
        const assigned = this.assignments.get(playerId);
        if (assigned) {
          this.assignments.delete(playerId);
          return json({ matched: true, ...assigned });
        }
        const entry = this.queue.get(playerId);
        if (entry) entry.joinedAt = Date.now(); // keep alive
        return json({ matched: false, waitingCount: this.queue.size });
      }

      if (request.method === 'DELETE') {
        const playerId = url.searchParams.get('playerId') ?? '';
        this.queue.delete(playerId);
        this.assignments.delete(playerId);
        return json({ ok: true });
      }

      if (request.method === 'POST') {
        try {
          const body = (await request.json()) as {
            playerId?: string;
            name?: string;
            startingBB?: number;
          };
          const playerId = (body.playerId ?? '').trim();
          const name = (body.name ?? 'Player').trim().slice(0, 18) || 'Player';
          const startingBB = Number(body.startingBB) || 100;
          if (!playerId) return json({ error: 'Missing playerId' }, 400);

          // Check if already assigned
          const existing = this.assignments.get(playerId);
          if (existing) {
            this.assignments.delete(playerId);
            return json({ matched: true, ...existing });
          }

          // Look for another waiting player at matching stack depth (or any after 10s wait)
          let partner: QueueEntry | null = null;
          for (const [id, q] of this.queue) {
            if (id === playerId) continue;
            if (q.startingBB === startingBB || Date.now() - q.joinedAt > 10_000) {
              partner = q;
              break;
            }
          }

          if (partner) {
            this.queue.delete(partner.playerId);
            this.queue.delete(playerId);
            const roomCode = randomRoomCode();
            const now = Date.now();
            this.assignments.set(partner.playerId, {
              roomCode,
              opponentName: name,
              startingBB: partner.startingBB,
              createdAt: now,
            });
            return json({
              matched: true,
              roomCode,
              opponentName: partner.name,
              startingBB: partner.startingBB,
            });
          }

          this.queue.set(playerId, {
            playerId,
            name,
            startingBB,
            joinedAt: Date.now(),
          });
          return json({ matched: false, queued: true, waitingCount: this.queue.size });
        } catch {
          return json({ error: 'Invalid JSON' }, 400);
        }
      }
    }

    // Persistent ELO Leaderboard
    if (path.endsWith('/elo') && request.method === 'GET') {
      const board = (await this.state.storage.get<Record<string, EloRecord>>('elo_board')) ?? {};
      const list = Object.values(board)
        .sort((a, b) => b.elo - a.elo)
        .slice(0, 30);
      return json({ leaderboard: list, waitingCount: this.queue.size });
    }

    if (path.endsWith('/report') && request.method === 'POST') {
      try {
        const body = (await request.json()) as {
          winnerName?: string;
          loserName?: string;
        };
        const wName = (body.winnerName ?? '').trim().slice(0, 18);
        const lName = (body.loserName ?? '').trim().slice(0, 18);
        if (!wName || !lName || wName.toLowerCase() === lName.toLowerCase()) {
          return json({ ok: false, error: 'Invalid player names' }, 400);
        }
        const board = (await this.state.storage.get<Record<string, EloRecord>>('elo_board')) ?? {};
        const wk = wName.toLowerCase();
        const lk = lName.toLowerCase();
        const wRec: EloRecord = board[wk] ?? { name: wName, elo: 1200, wins: 0, losses: 0 };
        const lRec: EloRecord = board[lk] ?? { name: lName, elo: 1200, wins: 0, losses: 0 };

        const expectedW = 1 / (1 + Math.pow(10, (lRec.elo - wRec.elo) / 400));
        const delta = Math.max(4, Math.round(32 * (1 - expectedW)));
        wRec.elo += delta;
        wRec.wins += 1;
        lRec.elo = Math.max(800, lRec.elo - delta);
        lRec.losses += 1;

        board[wk] = wRec;
        board[lk] = lRec;
        await this.state.storage.put('elo_board', board);
        return json({ ok: true, delta, winner: wRec, loser: lRec });
      } catch {
        return json({ error: 'Malformed JSON' }, 400);
      }
    }

    // Daily 5-Spot GTO Challenge Leaderboard (/api/lobby/daily)
    if (path.endsWith('/daily')) {
      const todayKey = new Date().toISOString().slice(0, 10);
      if (request.method === 'GET') {
        const date = (url.searchParams.get('date') ?? todayKey).slice(0, 10);
        const key = `daily_${date}`;
        const entries =
          (await this.state.storage.get<
            { name: string; scorePct: number; evLossBB: number; emojis: string; ts: number }[]
          >(key)) ?? [];
        entries.sort((a, b) => b.scorePct - a.scorePct || a.evLossBB - b.evLossBB);
        return json({ date, leaderboard: entries.slice(0, 25) });
      }
      if (request.method === 'POST') {
        try {
          const body = (await request.json()) as {
            date?: string;
            name?: string;
            scorePct?: number;
            evLossBB?: number;
            emojis?: string;
          };
          const date = (body.date ?? todayKey).slice(0, 10);
          const name = (body.name ?? 'Hero').trim().slice(0, 18) || 'Hero';
          const scorePct = Math.max(0, Math.min(100, Math.round(Number(body.scorePct) || 0)));
          const evLossBB = Math.max(0, Math.round((Number(body.evLossBB) || 0) * 100) / 100);
          const emojis = String(body.emojis ?? '').slice(0, 20);
          const key = `daily_${date}`;
          const entries =
            (await this.state.storage.get<
              { name: string; scorePct: number; evLossBB: number; emojis: string; ts: number }[]
            >(key)) ?? [];
          const existingIdx = entries.findIndex(
            (e) => e.name.toLowerCase() === name.toLowerCase(),
          );
          const rec = { name, scorePct, evLossBB, emojis, ts: Date.now() };
          if (existingIdx >= 0) {
            // Keep player's best run for the day
            if (
              scorePct > entries[existingIdx].scorePct ||
              (scorePct === entries[existingIdx].scorePct &&
                evLossBB < entries[existingIdx].evLossBB)
            ) {
              entries[existingIdx] = rec;
            }
          } else {
            entries.push(rec);
          }
          entries.sort((a, b) => b.scorePct - a.scorePct || a.evLossBB - b.evLossBB);
          await this.state.storage.put(key, entries.slice(0, 60));
          return json({ ok: true, date, leaderboard: entries.slice(0, 25) });
        } catch {
          return json({ error: 'Malformed JSON' }, 400);
        }
      }
    }

    return json({ error: 'Not found' }, 404);
  }
}
