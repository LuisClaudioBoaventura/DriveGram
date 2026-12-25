import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { castService } from '../server/cast.js';

describe('server/cast', () => {
  it('does not allocate ghost TV sessions on read or command', () => {
    const ghostId = `ghost-${Date.now()}`;
    const state = castService.getSessionState(ghostId);
    assert.equal(state.volume, 1);
    assert.equal((castService as any).tvSessions.has(ghostId), false);
    assert.equal(castService.sendSessionCommand(ghostId, { type: 'play' }), false);
    assert.equal((castService as any).tvSessions.has(ghostId), false);
  });

  it('normalizes IPv4-mapped IPv6 client addresses and sets lastSeen', () => {
    const dev = castService.registerConnectedClient('::ffff:192.168.1.77', 'Mozilla/5.0 Android');
    assert.equal(dev.ip, '192.168.1.77');
    assert.equal(dev.type, 'phone');
    assert.ok(typeof dev.lastSeen === 'number' && dev.lastSeen > 0);
  });

  it('rejects loopback manual devices', () => {
    assert.throws(() => castService.addManualDevice('127.0.0.1'));
    assert.throws(() => castService.addManualDevice('::1'));
    assert.throws(() => castService.addManualDevice('not-an-ip'));
  });

  it('prunes mirror signal rooms above the cap', () => {
    for (let i = 0; i < 60; i++) {
      castService.pushMirrorSignal(`test-room-${i}`, 'offer', { i });
    }
    castService.pruneStaleState();
    assert.ok((castService as any).mirrorSignals.size <= 50);
    for (let i = 0; i < 60; i++) {
      castService.clearMirrorSignals(`test-room-${i}`);
    }
  });
});
