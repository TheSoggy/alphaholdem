import { HoldemRoom } from './HoldemRoom';
import { MatchLobby } from './MatchLobby';
import { MultiRoom } from './MultiRoom';
import { SyncVault } from './SyncVault';

export { HoldemRoom, MatchLobby, MultiRoom, SyncVault };

export interface Env {
  HOLDEM_ROOM: DurableObjectNamespace;
  SYNC_VAULT: DurableObjectNamespace;
  MATCH_LOBBY: DurableObjectNamespace;
  MULTI_ROOM: DurableObjectNamespace;
  ASSETS: Fetcher;
}

const API_CORS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'access-control-allow-headers': 'Content-Type',
};

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/api/health') {
      return new Response(
        JSON.stringify({
          ok: true,
          service: 'alphaholdem',
          sync: true,
          lobby: true,
          multiway: true,
        }),
        {
          headers: {
            'content-type': 'application/json',
            'access-control-allow-origin': '*',
          },
        },
      );
    }

    // Cross-Device Cloud Sync (/api/sync/:key)
    const syncMatch = url.pathname.match(/^\/api\/sync\/([A-Za-z0-9_-]{6,40})$/);
    if (syncMatch) {
      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: API_CORS });
      }
      const key = syncMatch[1].toUpperCase();
      const id = env.SYNC_VAULT.idFromName(key);
      return env.SYNC_VAULT.get(id).fetch(request);
    }

    // Quick Match Queue & ELO Leaderboard (/api/lobby/queue | /api/lobby/elo | /api/lobby/report)
    if (url.pathname.startsWith('/api/lobby/')) {
      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: API_CORS });
      }
      const id = env.MATCH_LOBBY.idFromName('GLOBAL');
      return env.MATCH_LOBBY.get(id).fetch(request);
    }

    // 2-6 Player Online Home Games (/api/multi/:code/ws)
    const multiMatch = url.pathname.match(/^\/api\/multi\/([A-Za-z0-9_-]{3,16})(\/ws)?$/);
    if (multiMatch) {
      const code = multiMatch[1].toUpperCase();
      const id = env.MULTI_ROOM.idFromName(code);
      const forwardUrl = new URL(request.url);
      forwardUrl.searchParams.set('code', code);
      return env.MULTI_ROOM.get(id).fetch(new Request(forwardUrl.toString(), request));
    }

    // Heads-Up Online Rooms (/api/room/:code/ws)
    const match = url.pathname.match(/^\/api\/room\/([A-Za-z0-9_-]{3,16})(\/ws)?$/);
    if (match) {
      const code = match[1].toUpperCase();
      const id = env.HOLDEM_ROOM.idFromName(code);
      const forwardUrl = new URL(request.url);
      forwardUrl.searchParams.set('code', code);
      return env.HOLDEM_ROOM.get(id).fetch(new Request(forwardUrl.toString(), request));
    }

    // Static assets (built Vite PWA)
    return env.ASSETS.fetch(request);
  },
};
