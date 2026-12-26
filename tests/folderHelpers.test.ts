import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { FolderItem } from '../src/types/index.js';
import {
  getFolderHierarchyFromList,
  getFolderPathStringFromList,
  getFolderPathArrayFromList,
  buildTelegramFileCaption,
  buildTelegramFolderCaptionFromList,
} from '../server/db/folderHelpers.js';

function makeFolder(id: string, name: string, parentId: string | null = null, color = '#0284c7'): FolderItem {
  return {
    id,
    name,
    parentId,
    color,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

describe('server/db/folderHelpers', () => {
  it('builds folder hierarchy and breaks circular parentId cycles', () => {
    const folders = [
      makeFolder('root', 'Cursos'),
      makeFolder('sub', 'TypeScript', 'root'),
      makeFolder('c1', 'Cycle A', 'c2'),
      makeFolder('c2', 'Cycle B', 'c1'),
    ];

    assert.deepEqual(getFolderPathArrayFromList(folders, 'sub'), ['Cursos', 'TypeScript']);
    assert.equal(getFolderPathStringFromList(folders, 'sub'), 'Cursos / TypeScript');
    assert.equal(getFolderPathStringFromList(folders, null), 'Raiz');
    assert.equal(getFolderHierarchyFromList(folders, 'c1').length, 2);
  });

  it('formats Telegram file captions with metadata tag and enforces 1020-char cap', () => {
    const folders = [makeFolder('f1', 'Filmes')];
    const shortCaption = buildTelegramFileCaption(folders, {
      id: 'file-1',
      name: 'Matrix.mp4',
      size: 1024 * 1024 * 10,
      parentId: 'f1',
      type: 'video',
      mimeType: 'video/mp4',
      tags: ['sci-fi'],
    });
    assert.ok(shortCaption.includes('📂 Caminho: Filmes'));
    assert.ok(shortCaption.includes('#drivegram_meta:'));

    const longCaption = buildTelegramFileCaption(folders, {
      id: 'file-long',
      name: 'A'.repeat(1050),
      size: 100,
      parentId: 'f1',
    });
    assert.equal(longCaption.includes('#drivegram_meta:'), false);
  });

  it('formats Telegram folder captions and returns empty string for unknown folder', () => {
    const folders = [makeFolder('f1', 'Livros', null, '#ff0000')];
    const caption = buildTelegramFolderCaptionFromList(folders, 'f1');
    assert.ok(caption.includes('#drivegram_folder_meta:'));
    assert.ok(caption.includes('Livros'));
    assert.equal(buildTelegramFolderCaptionFromList(folders, 'missing'), '');
  });
});
