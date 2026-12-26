import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { StreamChunkCache } from '../server/telegram/streamChunkCache.js';

describe('server/telegram/StreamChunkCache', () => {
  it('evicts the least recently used chunk in O(1) order', () => {
    const cache = new StreamChunkCache(2, 60_000);
    const k1 = StreamChunkCache.key(1, 0);
    const k2 = StreamChunkCache.key(1, 512);
    const k3 = StreamChunkCache.key(1, 1024);

    cache.set(k1, Buffer.from('A'), 1, 0, 100);
    cache.set(k2, Buffer.from('B'), 1, 0, 101);
    // Access k1 so k2 becomes the oldest (LRU)
    assert.equal(cache.get(k1, 102)?.toString(), 'A');

    cache.set(k3, Buffer.from('C'), 1, 0, 103);
    assert.equal(cache.size, 2);
    assert.equal(cache.get(k2, 104), null);
    assert.equal(cache.get(k1, 104)?.toString(), 'A');
    assert.equal(cache.get(k3, 104)?.toString(), 'C');
  });

  it('expires entries past TTL on get and has', () => {
    const cache = new StreamChunkCache(5, 1000);
    const k = StreamChunkCache.key(9, 0);
    cache.set(k, Buffer.from('DATA'), 9, 0, 1000);
    assert.equal(cache.has(k, 1500), true);
    assert.equal(cache.has(k, 2500), false);
    assert.equal(cache.size, 0);
  });

  it('blocks stale writes after evictMessage bumps the message epoch', () => {
    const cache = new StreamChunkCache(5, 60_000);
    const k1 = StreamChunkCache.key(42, 0);
    const kOther = StreamChunkCache.key(99, 0);
    const epochAtStart = cache.getEpoch(42);

    cache.set(k1, Buffer.from('OLD'), 42, epochAtStart, 100);
    cache.set(kOther, Buffer.from('KEEP'), 99, cache.getEpoch(99), 100);

    const p1 = Promise.resolve(Buffer.from('inflight'));
    cache.setInFlight(k1, p1);
    cache.evictMessage(42);

    assert.equal(cache.get(k1, 110), null);
    assert.equal(cache.hasInFlight(k1), false);
    assert.equal(cache.get(kOther, 110)?.toString(), 'KEEP');

    // Late write carrying stale epoch must be ignored
    assert.equal(cache.set(k1, Buffer.from('STALE'), 42, epochAtStart, 120), false);
    assert.equal(cache.get(k1, 120), null);

    // Fresh write with new epoch succeeds
    assert.equal(cache.set(k1, Buffer.from('FRESH'), 42, cache.getEpoch(42), 130), true);
    assert.equal(cache.get(k1, 130)?.toString(), 'FRESH');
  });
});
