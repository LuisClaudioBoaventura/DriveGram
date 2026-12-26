import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { formatBytes, formatTime } from '../src/utils/formatters.js';

describe('src/utils/formatters', () => {
  it('formats zero, negative, NaN, and undefined values using zeroLabel', () => {
    assert.equal(formatBytes(0), '0 B');
    assert.equal(formatBytes(undefined), '0 B');
    assert.equal(formatBytes(-50), '0 B');
    assert.equal(formatBytes(NaN), '0 B');
    assert.equal(formatBytes(0, 1, '0 MB'), '0 MB');
  });

  it('formats bytes across units with clamped index and decimals', () => {
    assert.equal(formatBytes(512), '512 B');
    assert.equal(formatBytes(1024), '1 KB');
    assert.equal(formatBytes(1536, 1), '1.5 KB');
    assert.equal(formatBytes(1024 * 1024 * 2.345, 2), '2.35 MB');
    assert.equal(formatBytes(1024 ** 4 * 1.25, 2), '1.25 TB');
    assert.equal(formatBytes(1024 ** 6, 1), '1048576 TB');
    assert.equal(formatBytes(0.5, 2), '0.5 B');
  });

  it('formats media timestamps with hour/padding options and invalid guards', () => {
    assert.equal(formatTime(NaN), '0:00');
    assert.equal(formatTime(-10, { padMinutes: true }), '00:00');
    assert.equal(formatTime(65), '1:05');
    assert.equal(formatTime(65, { showHours: false, padMinutes: true }), '01:05');
    assert.equal(formatTime(3665), '1:01:05');
    assert.equal(formatTime(3665, { showHours: false, padMinutes: true }), '61:05');
  });
});
