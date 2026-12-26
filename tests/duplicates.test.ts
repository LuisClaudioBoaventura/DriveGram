import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DriveItem } from '../src/types/index.js';
import { findDuplicateGroups, checkFileDuplicate } from '../server/db/duplicates.js';

function makeFile(overrides: Partial<DriveItem>): DriveItem {
  return {
    id: overrides.id || 'f1',
    name: overrides.name || 'file.mp4',
    isFolder: false,
    parentId: overrides.parentId ?? null,
    size: overrides.size ?? 1024,
    createdAt: overrides.createdAt || '2026-01-01T00:00:00.000Z',
    updatedAt: overrides.updatedAt || '2026-01-01T00:00:00.000Z',
    type: overrides.type || 'video',
    extension: overrides.extension || 'mp4',
    mimeType: overrides.mimeType || 'video/mp4',
    isFavorite: false,
    ...overrides,
  };
}

describe('server/db/duplicates', () => {
  it('groups duplicate files by folder and size picking oldest as original', () => {
    const files = [
      makeFile({ id: 'new', name: 'movie (1).mp4', size: 2_000_000, createdAt: '2026-02-01T00:00:00.000Z' }),
      makeFile({ id: 'old', name: 'movie.mp4', size: 2_000_000, createdAt: '2026-01-01T00:00:00.000Z' }),
      makeFile({ id: 'trash', name: 'movie.mp4', size: 2_000_000, isTrash: true }),
      makeFile({ id: 'other-folder', name: 'movie.mp4', size: 2_000_000, parentId: 'folder-a' }),
      makeFile({ id: 'zero', name: 'empty.mp4', size: 0 }),
      makeFile({ id: 'zero-2', name: 'empty.mp4', size: 0 }),
    ];

    const groups = findDuplicateGroups(files);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].original.id, 'old');
    assert.deepEqual(groups[0].duplicates.map(d => d.id), ['new']);
    assert.equal(groups[0].totalWastedBytes, 2_000_000);
  });

  it('filters duplicate groups by parentId when provided', () => {
    const files = [
      makeFile({ id: 'a1', name: 'doc.pdf', size: 5000, parentId: 'folder-a', createdAt: '2026-01-01T00:00:00.000Z' }),
      makeFile({ id: 'a2', name: 'doc.pdf', size: 5000, parentId: 'folder-a', createdAt: '2026-01-02T00:00:00.000Z' }),
      makeFile({ id: 'r1', name: 'doc.pdf', size: 5000, parentId: null }),
    ];

    assert.equal(findDuplicateGroups(files, 'folder-a').length, 1);
    assert.equal(findDuplicateGroups(files, 'folder-b').length, 0);
  });

  it('checkFileDuplicate matches exact name+size or same non-zero size in same folder', () => {
    const files = [
      makeFile({ id: 'e1', name: 'Report.PDF', size: 1024 * 1024, parentId: 'p1' }),
      makeFile({ id: 't1', name: 'Trashed.pdf', size: 9999, parentId: 'p1', isTrash: true }),
    ];

    const exact = checkFileDuplicate(files, 'report.pdf', 1024 * 1024, 'p1');
    assert.equal(exact.isDuplicate, true);
    assert.equal(exact.existingFile?.id, 'e1');

    const sameSize = checkFileDuplicate(files, 'copy.pdf', 1024 * 1024, 'p1');
    assert.equal(sameSize.isDuplicate, true);
    assert.equal(sameSize.existingFile?.id, 'e1');

    assert.equal(checkFileDuplicate(files, 'Trashed.pdf', 9999, 'p1').isDuplicate, false);
    assert.equal(checkFileDuplicate(files, 'Report.PDF', 1024 * 1024, 'other').isDuplicate, false);
  });
});
