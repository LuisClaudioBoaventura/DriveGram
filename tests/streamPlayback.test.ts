import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCacheBustedStreamUrl,
  computeSafeResumePosition,
  getStreamRetryDelayMs,
  normalizePendingResume,
} from '../src/utils/streamPlayback.js';

describe('src/utils/streamPlayback', () => {
  it('normalizePendingResume filters invalid and <=5s positions', () => {
    assert.equal(normalizePendingResume(undefined), null);
    assert.equal(normalizePendingResume(null), null);
    assert.equal(normalizePendingResume(NaN), null);
    assert.equal(normalizePendingResume(Infinity), null);
    assert.equal(normalizePendingResume(5), null);
    assert.equal(normalizePendingResume(125), 125);
  });

  it('computeSafeResumePosition resets corrupted or near-end positions to 0', () => {
    assert.equal(computeSafeResumePosition(238353, 7200), 0);
    assert.equal(computeSafeResumePosition(7196, 7200), 0);
    assert.equal(computeSafeResumePosition(120, 7200), 120);
    assert.equal(computeSafeResumePosition(120, NaN), null);
    assert.equal(computeSafeResumePosition(0, 7200), null);
  });

  it('getStreamRetryDelayMs enforces exponential backoff and max retry cap', () => {
    assert.equal(getStreamRetryDelayMs(0), 1500);
    assert.equal(getStreamRetryDelayMs(1), 3000);
    assert.equal(getStreamRetryDelayMs(2), 6000);
    assert.equal(getStreamRetryDelayMs(3), null);
    assert.equal(getStreamRetryDelayMs(-1), null);
  });

  it('buildCacheBustedStreamUrl replaces _t while preserving other query params', () => {
    assert.equal(
      buildCacheBustedStreamUrl('/api/stream/v1', 123),
      '/api/stream/v1?_t=123'
    );
    assert.equal(
      buildCacheBustedStreamUrl('/api/stream/v1?vaultToken=abc&_t=111', 999),
      '/api/stream/v1?vaultToken=abc&_t=999'
    );
    assert.equal(
      buildCacheBustedStreamUrl('/api/stream/v1?_t=111&vaultToken=abc', 999),
      '/api/stream/v1?vaultToken=abc&_t=999'
    );
  });
});
