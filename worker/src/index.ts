import { HoldemRoom } from './HoldemRoom';
import { SyncVault } from './SyncVault';

export { HoldemRoom, SyncVault };

export interface Env {
  HOLDEM_ROOM: DurableObjectNamespace;
  SYNC_VAULT: DurableObjectNamespace;
  ASSETS: Fetcher;
}

const SYNC_CORS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, PUT, OPTIONS',
  'access-control-allow-headers': 'Content-Type',
};

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/api/health') {
      return new Response(
        JSON.stringify({ ok: true, service: 'alphaholdem', sync: true }),
        {
          headers: {
            'content-type': 'application/json',
            'access-control-allow-origin': '*',
          },
        },
      );
    }

    // Match /api/sync/:key for cross-device Cloud Sync
    const syncMatch = url.pathname.match(/^\/api\/sync\/([A-Za-z0-9_-]{6,40})$/);
    if (syncMatch) {
      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: SYNC_CORS });
      }
      const key = syncMatch[1].toUpperCase();
      const id = env.SYNC_VAULT.idFromName(key);
      const stub = env.SYNC_VAULT.get(id);
      return stub.fetch(request);
    }

    // Match /api/room/:code/ws or /api/room/:code
    const match = url.pathname.match(/^\/api\/room\/([A-Za-z0-9_-]{3,16})(\/ws)?$/);
    if (match) {
      const code = match[1].toUpperCase();
      const id = env.HOLDEM_ROOM.idFromName(code);
      const stub = env.HOLDEM_ROOM.get(id);
      const forwardUrl = new URL(request.url);
      forwardUrl.searchParams.set('code', code);
      return stub.fetch(new Request(forwardUrl.toString(), request));
    }

    // Static assets (built Vite PWA)
    return env.ASSETS.fetch(request);
  },
};
