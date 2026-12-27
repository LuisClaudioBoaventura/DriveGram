import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  HASH_COVER_URL_PREFIX,
  isValidHashCoverName,
  resolveHashCoverDiskPath,
  persistDataUrlToHash,
  externalizeCoversInData,
  collectReferencedCoverFiles,
  getMissingLocalCoverFiles,
  pruneOrphanCovers
} from '../server/coversStore.js';

const ONE_PIXEL_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

describe('server/coversStore', () => {
  it('validates SHA-1 cover names and blocks path traversal', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-covers-test-'));
    try {
      const validName = `${'a'.repeat(40)}.jpg`;
      assert.equal(isValidHashCoverName(validName), true);
      assert.equal(isValidHashCoverName('../escape.jpg'), false);
      assert.equal(isValidHashCoverName(`${'a'.repeat(40)}.svg`), false);

      const resolved = resolveHashCoverDiskPath(tmp, validName);
      assert.ok(resolved.startsWith(path.resolve(tmp) + path.sep));
      const sanitized = resolveHashCoverDiskPath(tmp, `../${validName}`);
      assert.equal(sanitized, resolved);
      assert.throws(() => resolveHashCoverDiskPath(tmp, '../escape.jpg'));
      assert.throws(() => resolveHashCoverDiskPath(tmp, 'invalid'));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('deduplicates identical data URLs and externalizes covers in data', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-covers-ext-'));
    try {
      const first = persistDataUrlToHash(tmp, ONE_PIXEL_PNG_DATA_URL);
      const second = persistDataUrlToHash(tmp, ONE_PIXEL_PNG_DATA_URL);
      assert.ok(first && second);
      assert.equal(first.wroteNew, true);
      assert.equal(second.wroteNew, false);
      assert.equal(first.fileName, second.fileName);
      assert.ok(first.url.startsWith(HASH_COVER_URL_PREFIX));

      const data = {
        videos: [{ id: 'v1', coverImage: ONE_PIXEL_PNG_DATA_URL }],
        books: [{ id: 'b1', coverImage: 'https://example.com/keep.jpg' }],
        series: [{ id: 's1', Poster: ONE_PIXEL_PNG_DATA_URL }]
      };
      const result = externalizeCoversInData(data, tmp);
      assert.equal(result.changed, true);
      assert.equal(result.convertedCount, 2);
      assert.ok(data.videos[0].coverImage.startsWith(HASH_COVER_URL_PREFIX));
      assert.ok(data.series[0].Poster.startsWith(HASH_COVER_URL_PREFIX));
      assert.equal(data.books[0].coverImage, 'https://example.com/keep.jpg');

      const refs = collectReferencedCoverFiles(data);
      assert.equal(refs.size, 1);
      assert.ok(refs.has(first.fileName));
      assert.deepEqual(getMissingLocalCoverFiles(tmp, refs), []);

      // Orphan file older than grace period should be pruned
      const orphanName = `${'b'.repeat(40)}.png`;
      const orphanPath = resolveHashCoverDiskPath(tmp, orphanName);
      fs.writeFileSync(orphanPath, Buffer.from('orphan'));
      const oldDate = new Date(Date.now() - 48 * 60 * 60 * 1000);
      fs.utimesSync(orphanPath, oldDate, oldDate);

      const pruned = pruneOrphanCovers(tmp, refs, 24 * 60 * 60 * 1000);
      assert.equal(pruned, 1);
      assert.equal(fs.existsSync(orphanPath), false);
      assert.equal(fs.existsSync(resolveHashCoverDiskPath(tmp, first.fileName)), true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
