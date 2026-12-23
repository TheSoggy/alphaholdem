/**
 * Cross-Device Cloud Sync Client backed by Cloudflare Durable Object `SyncVault`.
 * Works identically on both `alphaholdem.pages.dev` (via VITE_WS_URL -> https://...)
 * and `alphaholdem.bryanyang2000.workers.dev` (same origin).
 */

import type { OpponentProfile } from '../engine/exploiter';
import type { SavedHand, SessionStats } from '../engine/types';
import type { AppSettings } from '../utils/storage';

export interface CloudSyncPayload {
  version: number;
  updatedAt: number;
  stats: SessionStats;
  heroProfile: OpponentProfile;
  savedHands: SavedHand[];
  settings: Partial<AppSettings>;
}

const KEY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function generateSyncKey(): string {
  const seg = (len: number) => {
    let out = '';
    for (let i = 0; i < len; i++) {
      out += KEY_ALPHABET[Math.floor(Math.random() * KEY_ALPHABET.length)];
    }
    return out;
  };
  return `ALPHA-${seg(4)}-${seg(4)}`;
}

export function normalizeSyncKey(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '');
}

export function isValidSyncKey(key: string): boolean {
  return /^[A-Z0-9_-]{6,40}$/.test(normalizeSyncKey(key));
}

export function getSyncApiBase(): string {
  const wsEnv = import.meta.env.VITE_WS_URL as string | undefined;
  if (wsEnv && wsEnv.trim()) {
    return wsEnv
      .trim()
      .replace(/^wss:\/\//i, 'https://')
      .replace(/^ws:\/\//i, 'http://')
      .replace(/\/+$/, '');
  }
  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin;
  }
  return '';
}

export async function pushCloudSync(
  rawKey: string,
  payload: Omit<CloudSyncPayload, 'version' | 'updatedAt'>,
): Promise<{ ok: boolean; updatedAt?: number; error?: string }> {
  const key = normalizeSyncKey(rawKey);
  if (!isValidSyncKey(key)) {
    return { ok: false, error: 'Sync key must be 6-40 letters, numbers, or dashes.' };
  }
  try {
    const res = await fetch(`${getSyncApiBase()}/api/sync/${encodeURIComponent(key)}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        stats: payload.stats,
        heroProfile: payload.heroProfile,
        savedHands: payload.savedHands.slice(0, 80),
        settings: payload.settings,
      }),
    });
    const json = (await res.json()) as { ok?: boolean; updatedAt?: number; error?: string };
    if (!res.ok || !json.ok) {
      return { ok: false, error: json.error ?? `HTTP ${res.status}` };
    }
    return { ok: true, updatedAt: json.updatedAt };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error' };
  }
}

export async function pullCloudSync(
  rawKey: string,
): Promise<{ ok: boolean; found?: boolean; data?: CloudSyncPayload; error?: string }> {
  const key = normalizeSyncKey(rawKey);
  if (!isValidSyncKey(key)) {
    return { ok: false, error: 'Sync key must be 6-40 letters, numbers, or dashes.' };
  }
  try {
    const res = await fetch(`${getSyncApiBase()}/api/sync/${encodeURIComponent(key)}`, {
      method: 'GET',
      cache: 'no-store',
    });
    if (res.status === 404) {
      return { ok: true, found: false };
    }
    const json = (await res.json()) as { found?: boolean; data?: CloudSyncPayload; error?: string };
    if (!res.ok || !json.found || !json.data) {
      return { ok: false, error: json.error ?? `HTTP ${res.status}` };
    }
    return { ok: true, found: true, data: json.data };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error' };
  }
}
