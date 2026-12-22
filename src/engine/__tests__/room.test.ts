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
    // On fold, opponent cards stay hidden!
    const snap1AfterFold = room.getSnapshotFor('p1');
    expect(snap1AfterFold.hand!.players[1].holeCards).toBeNull();

    // Next hand rotates button
    const next = room.handleMessage('p2', { type: 'next_hand' });
    expect(next.ok).toBe(true);
    expect(room.handNumber).toBe(2);
    expect(room.buttonSeat).toBe(1);
  });
});
