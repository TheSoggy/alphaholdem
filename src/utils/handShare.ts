/**
 * Compact URL-safe hand history sharing (`?hand=...`) so players can share any hand link
 * and open it directly in AlphaHoldem's Replayer & Deep-CFR Auditor.
 */

import { cardToString, parseCard } from '../engine/cards';
import { applyAction, createHand, getLegalActions } from '../engine/game';
import type { ActionType, SavedHand, SeatIndex } from '../engine/types';

interface CompactSharePayload {
  v: 1;
  n: number; // handNumber
  sb: number;
  bb: number;
  btn: SeatIndex;
  hs: SeatIndex; // heroSeat
  opp: string;
  st: [number, number]; // startingStacks
  h0: [string, string];
  h1: [string, string];
  b: string[]; // board
  a: [SeatIndex, string, number][]; // [seat, type, streetTotal]
}

function toBase64Url(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(b64: string): string {
  const padded = b64.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64.length + 3) % 4);
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

export function encodeHandToShareParam(h: SavedHand): string {
  const payload: CompactSharePayload = {
    v: 1,
    n: h.handNumber,
    sb: h.smallBlind,
    bb: h.bigBlind,
    btn: h.buttonSeat,
    hs: h.heroSeat,
    opp: h.opponentName.slice(0, 20),
    st: h.startingStacks,
    h0: [cardToString(h.holeCards[0][0]), cardToString(h.holeCards[0][1])],
    h1: [cardToString(h.holeCards[1][0]), cardToString(h.holeCards[1][1])],
    b: h.board.map(cardToString),
    a: h.actions
      .filter((x) => x.type !== 'post_sb' && x.type !== 'post_bb')
      .map((x) => [x.seat, x.type, x.streetTotal]),
  };
  return toBase64Url(JSON.stringify(payload));
}

export function buildShareHandUrl(h: SavedHand): string {
  const encoded = encodeHandToShareParam(h);
  const loc = (globalThis as unknown as { location?: { origin: string; pathname: string } })
    .location;
  const origin = loc ? `${loc.origin}${loc.pathname}` : 'https://alphaholdem.pages.dev/';
  return `${origin}?hand=${encoded}`;
}

export function decodeHandFromShareParam(param: string): SavedHand | null {
  try {
    const raw = JSON.parse(fromBase64Url(param.trim())) as CompactSharePayload;
    if (!raw || raw.v !== 1 || !raw.h0 || !raw.h1) return null;

    const h0: [number, number] = [parseCard(raw.h0[0]), parseCard(raw.h0[1])];
    const h1: [number, number] = [parseCard(raw.h1[0]), parseCard(raw.h1[1])];
    const board = (raw.b ?? []).map((s) => parseCard(s));

    const used = new Set<number>([...h0, ...h1, ...board]);
    const unused: number[] = [];
    for (let c = 0; c < 52; c++) if (!used.has(c)) unused.push(c);

    const dealOrder = [h0[0], h0[1], h1[0], h1[1]];
    const pad = (idx: number) => board[idx] ?? unused.pop()!;
    dealOrder.push(unused.pop()!, pad(0), pad(1), pad(2));
    dealOrder.push(unused.pop()!, pad(3));
    dealOrder.push(unused.pop()!, pad(4));
    const fixedDeck = [...unused, ...dealOrder.reverse()];

    const names: [string, string] =
      raw.hs === 0 ? ['Hero', raw.opp || 'Villain'] : [raw.opp || 'Villain', 'Hero'];

    let state = createHand({
      handNumber: raw.n || 1,
      config: {
        format: 'cash',
        smallBlind: raw.sb || 1,
        bigBlind: raw.bb || 2,
        startingStack: Math.max(raw.st[0], raw.st[1]),
        autoTopUp: false,
        sngHandsPerLevel: 8,
      },
      buttonSeat: raw.btn,
      stacks: raw.st,
      names,
      fixedDeck,
    });

    for (const [, typeStr, amt] of raw.a) {
      if (state.result || state.toAct === null) break;
      state = applyAction(state, { type: typeStr as ActionType, amount: amt });
    }

    let guard = 0;
    while (!state.result && state.toAct !== null && guard++ < 10) {
      const leg = getLegalActions(state, state.toAct);
      state = applyAction(state, { type: leg.canCheck ? 'check' : 'fold' });
    }

    return {
      id: `shared_${Date.now()}_${raw.n}`,
      handNumber: raw.n || 1,
      timestamp: Date.now(),
      mode: 'online',
      opponentName: raw.opp || 'Villain',
      smallBlind: raw.sb || 1,
      bigBlind: raw.bb || 2,
      buttonSeat: raw.btn,
      heroSeat: raw.hs,
      startingStacks: raw.st,
      holeCards: [h0, h1],
      board: state.board,
      actions: state.actions,
      result: state.result!,
    };
  } catch {
    return null;
  }
}
