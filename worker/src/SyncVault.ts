/**
 * Cloudflare SQLite-backed Durable Object for zero-password cross-device Cloud Sync.
 * Each Sync Key maps deterministically to one SyncVault instance storing the player's
 * stats, Bayesian leak profile, saved hands, and table settings.
 */

const CORS_HEADERS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, PUT, OPTIONS',
  'access-control-allow-headers': 'Content-Type',
};

const MAX_PAYLOAD_BYTES = 512 * 1024; // 512 KB cap per vault

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json',
      ...CORS_HEADERS,
    },
  });
}

export class SyncVault implements DurableObject {
  private state: DurableObjectState;

  constructor(state: DurableObjectState) {
    this.state = state;
  }

  async fetch(request: Request): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (request.method === 'GET') {
      const stored = await this.state.storage.get<Record<string, unknown>>('vault');
      if (!stored) {
        return jsonResponse({ found: false }, 404);
      }
      return jsonResponse({ found: true, data: stored }, 200);
    }

    if (request.method === 'PUT') {
      try {
        const raw = await request.text();
        if (raw.length > MAX_PAYLOAD_BYTES) {
          return jsonResponse({ ok: false, error: 'Payload exceeds 512 KB limit' }, 413);
        }
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        if (!parsed || typeof parsed !== 'object') {
          return jsonResponse({ ok: false, error: 'Invalid JSON payload' }, 400);
        }
        const updatedAt = Date.now();
        const record = {
          version: 1,
          updatedAt,
          stats: parsed.stats ?? null,
          heroProfile: parsed.heroProfile ?? null,
          savedHands: Array.isArray(parsed.savedHands) ? parsed.savedHands.slice(0, 80) : [],
          settings: parsed.settings ?? null,
        };
        await this.state.storage.put('vault', record);
        return jsonResponse({ ok: true, updatedAt }, 200);
      } catch {
        return jsonResponse({ ok: false, error: 'Malformed JSON body' }, 400);
      }
    }

    return jsonResponse({ ok: false, error: 'Method not allowed' }, 405);
  }
}
