import http from 'node:http';
import crypto from 'node:crypto';
import { WebSocketServer } from 'ws';
import type { WebSocket } from 'ws';
import { HoldemRoomCore } from '../worker/src/roomCore';
import type { ClientMessage } from '../src/net/protocol';

const PORT = Number(process.env.WS_PORT || 8788);
const rooms = new Map<string, { core: HoldemRoomCore; sockets: Map<string, WebSocket> }>();

function getRoom(code: string) {
  let entry = rooms.get(code);
  if (!entry) {
    entry = { core: new HoldemRoomCore(code), sockets: new Map() };
    rooms.set(code, entry);
  }
  return entry;
}

function broadcast(entry: { core: HoldemRoomCore; sockets: Map<string, WebSocket> }) {
  for (const [peerId, ws] of entry.sockets.entries()) {
    if (ws.readyState === 1) {
      ws.send(
        JSON.stringify({
          type: 'room_state',
          snapshot: entry.core.getSnapshotFor(peerId),
        }),
      );
    }
  }
}

const server = http.createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ ok: true, mode: 'local-ws', rooms: rooms.size }));
});

const wss = new WebSocketServer({ server });

wss.on('connection', (ws, req) => {
  const url = new URL(req.url || '/', `http://localhost:${PORT}`);
  const match = url.pathname.match(/^\/api\/room\/([A-Za-z0-9_-]{3,16})/);
  const code = (match?.[1] || 'LOCAL1').toUpperCase();
  const entry = getRoom(code);
  const peerId = crypto.randomUUID();
  entry.sockets.set(peerId, ws);

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString()) as ClientMessage;
      if (msg.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong' }));
        return;
      }
      const result = entry.core.handleMessage(peerId, msg);
      if (!result.ok) {
        ws.send(JSON.stringify({ type: 'error', message: result.error }));
        return;
      }
      broadcast(entry);
    } catch {
      ws.send(JSON.stringify({ type: 'error', message: 'Malformed message' }));
    }
  });

  ws.on('close', () => {
    entry.sockets.delete(peerId);
    entry.core.handleDisconnect(peerId);
    broadcast(entry);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[AlphaHoldem WS] Local H2H server listening on ws://0.0.0.0:${PORT}`);
});
