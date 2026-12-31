import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { compressManifest, decompressManifest } from '../server/utils/manifestGzip.js';

describe('server/utils/manifestGzip', () => {
  it('roundtrips gzip manifests and passes plain JSON buffers through', async () => {
    const original = Buffer.from(JSON.stringify({ version: '1.0.0', files: [{ id: '1', name: 'A.mp4' }] }), 'utf8');
    const gz = await compressManifest(original);
    assert.ok(gz.length > 0);

    const decoded = await decompressManifest(gz);
    assert.equal(decoded.isGzip, true);
    assert.equal(decoded.buffer.toString('utf8'), original.toString('utf8'));

    const plain = await decompressManifest(original);
    assert.equal(plain.isGzip, false);
    assert.equal(plain.buffer.toString('utf8'), original.toString('utf8'));
  });

  it('rejects gzip decompression exceeding maxOutputLength (bomb guard)', async () => {
    const big = Buffer.alloc(1024 * 64, 'A');
    const gz = await compressManifest(big);
    assert.ok(gz.length < 1024, 'Highly compressible payload should shrink sharply');

    await assert.rejects(
      () => decompressManifest(gz, 4096),
      /Cannot create a Buffer larger than|maxOutputLength|ERR_BUFFER_TOO_LARGE/i
    );
  });
});
