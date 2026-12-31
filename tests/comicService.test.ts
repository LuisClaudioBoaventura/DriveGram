import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { comicService } from '../server/comicService.js';

describe('server/comicService', () => {
  let tmpDir = '';
  let cbzPath = '';

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-comic-test-'));
    cbzPath = path.join(tmpDir, 'sample.cbz');

    const zip = new JSZip();
    zip.folder('pages');
    zip.file('pages/10.webp', Buffer.from('WEBP-10'));
    zip.file('pages/2.png', Buffer.from('PNG-2'));
    zip.file('pages/1.jpg', Buffer.from('JPG-1'));
    zip.file('__MACOSX/._1.jpg', Buffer.from('junk'));
    zip.file('pages/.hidden.jpg', Buffer.from('junk'));
    zip.file('notes.txt', Buffer.from('ignored'));

    const buf = await zip.generateAsync({ type: 'nodebuffer' });
    fs.writeFileSync(cbzPath, buf);
  });

  after(() => {
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('builds a naturally sorted manifest filtering junk files', async () => {
    const manifest = await comicService.getManifest('comic-test-1', cbzPath, 'sample.cbz');
    assert.equal(manifest.format, 'cbz');
    assert.equal(manifest.totalPages, 3);
    assert.deepEqual(manifest.pages, ['pages/1.jpg', 'pages/2.png', 'pages/10.webp']);
  });

  it('extracts pages with correct MIME types and rejects out-of-bounds indices', async () => {
    const p0 = await comicService.getPage('comic-test-1', cbzPath, 'sample.cbz', 0);
    assert.equal(p0.mimeType, 'image/jpeg');
    assert.equal(p0.buffer.toString('utf8'), 'JPG-1');

    const p1 = await comicService.getPage('comic-test-1', cbzPath, 'sample.cbz', 1);
    assert.equal(p1.mimeType, 'image/png');
    assert.equal(p1.buffer.toString('utf8'), 'PNG-2');

    const p2 = await comicService.getPage('comic-test-1', cbzPath, 'sample.cbz', 2);
    assert.equal(p2.mimeType, 'image/webp');
    assert.equal(p2.buffer.toString('utf8'), 'WEBP-10');

    await assert.rejects(
      () => comicService.getPage('comic-test-1', cbzPath, 'sample.cbz', -1),
      /fora do intervalo/i
    );
    await assert.rejects(
      () => comicService.getPage('comic-test-1', cbzPath, 'sample.cbz', 3),
      /fora do intervalo/i
    );
  });

  it('throws clear error for missing comic file', async () => {
    await assert.rejects(
      () => comicService.getManifest('comic-missing', path.join(tmpDir, 'nope.cbz'), 'nope.cbz'),
      /não encontrado/i
    );
  });

  it('bounds comicCache via LRU eviction and tracks cached bytes', async () => {
    comicService.clearCache();
    for (let i = 0; i < 8; i++) {
      await comicService.getPage(`lru-comic-${i}`, cbzPath, 'sample.cbz', 0);
    }
    const stats = comicService.getCacheStats();
    assert.ok(stats.comicCount <= 6, `expected <= 6 cached comics, got ${stats.comicCount}`);
    assert.ok(stats.cachedBytes > 0);
    comicService.clearCache();
    assert.deepEqual(comicService.getCacheStats(), { comicCount: 0, cachedBytes: 0 });
  });

  it('reads traversal-named CBZ entries in memory without writing outside target dir', async () => {
    const evilCbzPath = path.join(tmpDir, 'traversal.cbz');
    const escapedPath = path.resolve(tmpDir, '..', 'dg-comic-should-not-exist.jpg');
    const zip = new JSZip();
    zip.file('../../dg-comic-should-not-exist.jpg', Buffer.from('FAKE-JPG'));
    fs.writeFileSync(evilCbzPath, await zip.generateAsync({ type: 'nodebuffer' }));

    const manifest = await comicService.getManifest('comic-traversal', evilCbzPath, 'traversal.cbz');
    assert.equal(manifest.totalPages, 1);
    const page = await comicService.getPage('comic-traversal', evilCbzPath, 'traversal.cbz', 0);
    assert.equal(page.buffer.toString('utf8'), 'FAKE-JPG');
    assert.equal(fs.existsSync(escapedPath), false, 'Zip entry must never be written to disk');
    comicService.clearCache();
  });
});
