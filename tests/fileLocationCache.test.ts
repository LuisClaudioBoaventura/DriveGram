import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FileLocationCache } from '../server/telegram/fileLocationCache.js';

describe('server/telegram/FileLocationCache', () => {
  it('enforces maxEntries with O(1) LRU eviction', () => {
    const cache = new FileLocationCache(2, 60_000);
    cache.set(1, { fileLocation: 'loc1', dcId: 1, fileSize: 100 }, 1000);
    cache.set(2, { fileLocation: 'loc2', dcId: 2, fileSize: 200 }, 1001);
    // Touch 1 so 2 becomes LRU
    assert.equal(cache.get(1, 1002)?.fileLocation, 'loc1');

    cache.set(3, { fileLocation: 'loc3', dcId: 3, fileSize: 300 }, 1003);
    assert.equal(cache.size, 2);
    assert.equal(cache.get(2, 1004), null);
    assert.equal(cache.get(1, 1004)?.fileLocation, 'loc1');
    assert.equal(cache.get(3, 1004)?.fileLocation, 'loc3');
  });

  it('expires entries after TTL and supports delete/clear', () => {
    const cache = new FileLocationCache(10, 5000);
    cache.set(10, { fileLocation: 'loc10', dcId: 1, fileSize: 1024 }, 1000);
    assert.equal(cache.get(10, 5999)?.fileSize, 1024);
    assert.equal(cache.get(10, 6001), null);
    assert.equal(cache.size, 0);

    cache.set(11, { fileLocation: 'loc11', dcId: 1, fileSize: 50 }, 7000);
    cache.delete(11);
    assert.equal(cache.size, 0);

    cache.set(12, { fileLocation: 'loc12', dcId: 1, fileSize: 60 }, 7000);
    cache.clear();
    assert.equal(cache.size, 0);
  });
});
