import { HoldemRoom } from './HoldemRoom';

export { HoldemRoom };

export interface Env {
  HOLDEM_ROOM: DurableObjectNamespace;
  ASSETS: Fetcher;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/api/health') {
      return new Response(JSON.stringify({ ok: true, service: 'alphaholdem' }), {
        headers: {
          'content-type': 'application/json',
          'access-control-allow-origin': '*',
        },
      });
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
