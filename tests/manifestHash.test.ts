import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { computeManifestHash } from '../server/utils/manifestHash.js';

describe('server/utils/manifestHash', () => {
  it('ignores volatile sync and local cache timestamps', () => {
    const base = {
      version: '1.0.0',
      exportedAt: '2026-12-30T00:00:00.000Z',
      folders: [{ id: 'f1', name: 'HQs' }],
      files: [{ id: 'file-1', name: 'HQ.cbr', size: 123, cachedAt: '2026-12-30T00:00:00.000Z' }],
      series: [{ id: 's1', title: 'Série', lastSyncedAt: '2026-12-30T00:00:00.000Z', durationsVerifiedAt: '2026-12-30T00:00:00.000Z' }],
      audioShows: [{ id: 'a1', title: 'Podcast', lastSyncedAt: '2026-12-30T00:00:00.000Z' }],
    };

    const mutated = {
      ...base,
      exportedAt: '2026-12-31T23:59:59.000Z',
      files: [{ ...base.files[0], cachedAt: '2026-12-31T10:00:00.000Z' }],
      series: [{ ...base.series[0], lastSyncedAt: '2026-12-31T11:00:00.000Z', durationsVerifiedAt: '2026-12-31T12:00:00.000Z' }],
      audioShows: [{ ...base.audioShows[0], lastSyncedAt: '2026-12-31T13:00:00.000Z' }],
    };

    assert.equal(computeManifestHash(base), computeManifestHash(mutated));
  });

  it('changes hash when real catalog or file metadata changes', () => {
    const a = {
      version: '1.0.0',
      exportedAt: '2026-12-30T00:00:00.000Z',
      files: [{ id: 'file-1', name: 'HQ.cbr', size: 123 }],
    };
    const b = {
      ...a,
      files: [{ id: 'file-1', name: 'HQ.cbr', size: 456 }],
    };

    assert.notEqual(computeManifestHash(a), computeManifestHash(b));
  });
});
