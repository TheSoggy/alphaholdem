import { describe, expect, it } from 'vitest';
import { HoldemRoomCore } from '../../../worker/src/roomCore';

describe('HoldemRoomCore online H2H state machine', () => {
  it('auto-deals when two players sit and strictly redacts opponent hole cards until showdown', () => {
    const room = new HoldemRoomCore('TEST99');
    room.handleJoin('p1', { type: 'join', name: 'Alice', token: 'tok1' });
    expect(room.hand).toBeNull();

    room.handleJoin('p2', { type: 'join', name: 'Bob', token: 'tok2' });
    expect(room.hand).not.toBeNull();
    expect(room.handNumber).toBe(1);

    const snap1 = room.getSnapshotFor('p1');
    const snap2 = room.getSnapshotFor('p2');
    expect(snap1.yourSeat).toBe(0);
    expect(snap2.yourSeat).toBe(1);
    expect(snap1.hand!.players[0].holeCards).not.toBeNull();
    expect(snap1.hand!.players[1].holeCards).toBeNull(); // Strictly hidden!
    expect(snap2.hand!.players[1].holeCards).not.toBeNull();
    expect(snap2.hand!.players[0].holeCards).toBeNull(); // Strictly hidden!

    // Out-of-turn action rejected
    const wrongTurn = room.handleMessage('p2', { type: 'action', action: { type: 'fold' } });
    expect(wrongTurn.ok).toBe(false);

    // Valid fold by BTN (p1) resolves hand
    const foldRes = room.handleMessage('p1', { type: 'action', action: { type: 'fold' } });
    expect(foldRes.ok).toBe(true);
    expect(room.hand!.result?.reason).toBe('fold');
    // On fold, opponent cards stay hidden until voluntary show_hand!
    const snap1AfterFold = room.getSnapshotFor('p1');
    expect(snap1AfterFold.hand!.players[1].holeCards).toBeNull();

    // Winner (p2) clicks Show Hand -> reveals cards to p1!
    const showRes = room.handleMessage('p2', { type: 'show_hand' });
    expect(showRes.ok).toBe(true);
    expect(room.getSnapshotFor('p1').hand!.players[1].holeCards).not.toBeNull();

    // Rabbit Hunt reveals remaining 5 community cards after preflop fold
    const rabRes = room.handleMessage('p1', { type: 'rabbit_hunt' });
    expect(rabRes.ok).toBe(true);
    expect(room.getSnapshotFor('p1').rabbitCards?.length).toBe(5);

    // Next hand rotates button
    const next = room.handleMessage('p2', { type: 'next_hand' });
    expect(next.ok).toBe(true);
    expect(room.handNumber).toBe(2);
    expect(room.buttonSeat).toBe(1);
    expect(room.rabbitCards).toBeNull();
  });

  it('auto-folds on shot clock timeout', () => {
    const room = new HoldemRoomCore('CLOCK1');
    room.handleJoin('p1', {
      type: 'join',
      name: 'A',
      token: 'ta',
      options: { shotClockSec: 30, rabbitHuntEnabled: true },
    });
    room.handleJoin('p2', { type: 'join', name: 'B', token: 'tb' });
    expect(room.turnDeadlineMs).not.toBeNull();
    const expired = room.checkTurnTimeout(room.turnDeadlineMs! + 1000);
    expect(expired).toBe(true);
    expect(room.hand!.result?.reason).toBe('fold');
  });

  it('reclaims a disconnected seat on reload and keeps cards visible to seated players', () => {
    const room = new HoldemRoomCore('RECLM1');
    room.handleJoin('p1', { type: 'join', name: 'Alice', token: 't1' });
    room.handleJoin('p2', { type: 'join', name: 'Bob', token: 't2' });
    expect(room.getSnapshotFor('p1').hand!.players[0].holeCards).not.toBeNull();

    // Seat 1 disconnects (e.g. tab refresh -> new token) and rejoins
    room.handleDisconnect('p1');
    room.handleJoin('p1_new', { type: 'join', name: 'Alice', token: 't1_fresh' });
    const snap = room.getSnapshotFor('p1_new');
    expect(snap.yourSeat).toBe(0);
    expect(snap.hand!.players[0].holeCards).not.toBeNull();
    expect(snap.hand!.players[1].holeCards).toBeNull();

    // 3rd live connection becomes spectator with yourSeat = null and both hands hidden
    room.handleJoin('p3', { type: 'join', name: 'Watcher', token: 't3' });
    const spec = room.getSnapshotFor('p3');
    expect(spec.yourSeat).toBeNull();
    expect(spec.hand!.players[0].holeCards).toBeNull();
    expect(spec.hand!.players[1].holeCards).toBeNull();
  });
});
