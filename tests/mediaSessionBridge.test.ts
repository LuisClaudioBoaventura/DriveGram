import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { safeArtworkUrlForAndroid } from '../src/utils/mediaSessionBridge.js';

describe('src/utils/mediaSessionBridge', () => {
  it('allows only local DriveGram server and HTTPS artwork URLs', () => {
    assert.equal(safeArtworkUrlForAndroid('http://127.0.0.1:5000/api/covers/hash/abc.jpg'), 'http://127.0.0.1:5000/api/covers/hash/abc.jpg');
    assert.equal(safeArtworkUrlForAndroid('http://localhost:5000/api/covers/telegram/123'), 'http://localhost:5000/api/covers/telegram/123');
    assert.equal(safeArtworkUrlForAndroid('https://i.ytimg.com/vi/abc/hqdefault.jpg'), 'https://i.ytimg.com/vi/abc/hqdefault.jpg');

    assert.equal(safeArtworkUrlForAndroid('http://evil.example.com/a.jpg'), '');
    assert.equal(safeArtworkUrlForAndroid('javascript:alert(1)'), '');
    assert.equal(safeArtworkUrlForAndroid('data:image/png;base64,AAA'), '');
    assert.equal(safeArtworkUrlForAndroid('file:///sdcard/a.jpg'), '');
    assert.equal(safeArtworkUrlForAndroid(undefined), '');
  });
});
