import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DriveItem, FolderItem } from '../src/types/index.js';
import type { DatabaseSchema } from '../server/db/schema.js';
import {
  markUpdatedIfChanged,
  naturalSortByName,
  stripFileExtension,
  syncAllLibraries,
  syncComicsWithFolders,
  syncSeriesWithFolders,
  syncVideosWithFolders,
  syncRecipesWithFolders,
} from '../server/db/librarySync.js';

const BASE_TIME = '2026-01-01T00:00:00.000Z';

function makeFolder(id: string, name: string, parentId: string | null = null): FolderItem {
  return {
    id,
    name,
    parentId,
    color: '#6366f1',
    createdAt: BASE_TIME,
    updatedAt: BASE_TIME,
  };
}

function makeFile(overrides: Partial<DriveItem> & Pick<DriveItem, 'id' | 'name' | 'parentId' | 'type'>): DriveItem {
  return {
    size: 1024,
    mimeType: 'application/octet-stream',
    extension: '',
    createdAt: BASE_TIME,
    updatedAt: BASE_TIME,
    ...overrides,
  };
}

function makeEmptySchema(): DatabaseSchema {
  return {
    folders: [],
    files: [],
    courses: [],
    books: [],
    bookCategories: [],
    comics: [],
    comicCategories: [],
    videos: [],
    videoCategories: [],
    personalVideos: [],
    personalVideoCategories: [],
    recipes: [],
    recipeCategories: [],
    series: [],
    seriesCategories: [],
    audioShows: [],
    audioCategories: [],
    adultVideos: [],
    adultPerformers: [],
    adultCategories: [],
    adultVaultSettings: { isEnabled: false, autoLockMinutes: 15 },
    settings: {
      theme: 'dark',
      autoSyncTelegram: false,
      streamingMode: 'proxy',
    },
  } as DatabaseSchema;
}

describe('server/db/librarySync', () => {
  it('strips file extensions and performs natural name sorting', () => {
    assert.equal(stripFileExtension('01 - Episode.mp4'), '01 - Episode');
    assert.equal(stripFileExtension('noext'), 'noext');

    const sorted = naturalSortByName([{ name: 'ep10.mp4' }, { name: 'ep2.mp4' }, { name: 'ep1.mp4' }]);
    assert.deepEqual(
      sorted.map(x => x.name),
      ['ep1.mp4', 'ep2.mp4', 'ep10.mp4'],
    );
  });

  it('only bumps updatedAt when markUpdatedIfChanged detects a real diff', () => {
    const item = { title: 'Test', updatedAt: BASE_TIME };
    const unchanged = markUpdatedIfChanged(item, () => {
      item.title = 'Test';
    });
    assert.equal(unchanged, false);
    assert.equal(item.updatedAt, BASE_TIME);

    const changed = markUpdatedIfChanged(item, () => {
      item.title = 'Updated';
    });
    assert.equal(changed, true);
    assert.notEqual(item.updatedAt, BASE_TIME);
  });

  it('handles comics with undefined extension without throwing', () => {
    const data = makeEmptySchema();
    data.folders.push(makeFolder('f-comic', 'HQ'));
    data.files.push(
      makeFile({
        id: 'file-hq-1',
        name: 'Issue 01.cbz',
        parentId: 'f-comic',
        type: 'comic',
        extension: undefined as unknown as string,
      }),
    );
    data.comics.push({
      id: 'comic-1',
      title: 'HQ',
      description: '',
      coverImage: '',
      category: 'HQ',
      folderId: 'f-comic',
      issues: [],
      createdAt: BASE_TIME,
      updatedAt: BASE_TIME,
    } as DatabaseSchema['comics'][number]);

    syncComicsWithFolders(data);
    assert.equal(data.comics[0].issues.length, 1);
    assert.equal(data.comics[0].issues[0].fileId, 'file-hq-1');
  });

  it('preserves remote YouTube episodes in multi-season and single-season series', () => {
    const data = makeEmptySchema();
    data.folders.push(makeFolder('s-root', 'My Series'));
    data.files.push(makeFile({ id: 'v2', name: 'Ep 10.mp4', parentId: 's-root', type: 'video' }));
    data.files.push(makeFile({ id: 'v1', name: 'Ep 2.mp4', parentId: 's-root', type: 'video' }));
    data.series.push({
      id: 'series-1',
      title: 'My Series',
      description: '',
      coverImage: '',
      category: 'Séries',
      folderId: 's-root',
      seasons: [
        {
          id: 'season-1',
          title: 'Temporada 1',
          seasonNumber: 1,
          episodes: [
            {
              id: 'yt-ep-1',
              title: 'Remote Episode',
              episodeNumber: 1,
              seasonNumber: 1,
              duration: '10:00',
              durationSeconds: 600,
              embedUrl: 'https://www.youtube.com/embed/abc123',
              isCompleted: false,
              lastPositionSeconds: 0,
            },
          ],
        },
      ],
      createdAt: BASE_TIME,
      updatedAt: BASE_TIME,
    } as DatabaseSchema['series'][number]);

    syncSeriesWithFolders(data);
    const eps = data.series[0].seasons[0].episodes;
    assert.equal(eps.length, 3);
    assert.equal(eps[0].fileId, 'v1');
    assert.equal(eps[1].fileId, 'v2');
    assert.equal(eps[2].id, 'yt-ep-1');

    // Second run with no changes must keep updatedAt identical
    const afterFirstRun = data.series[0].updatedAt;
    syncSeriesWithFolders(data);
    assert.equal(data.series[0].updatedAt, afterFirstRun);
  });

  it('respects allowFolderFallback for videos vs embed-only recipes and runs syncAllLibraries cleanly', () => {
    const data = makeEmptySchema();
    data.folders.push(makeFolder('fv', 'Movies'), makeFolder('fr', 'Recipes'));
    data.files.push(
      makeFile({ id: 'mv-1', name: 'Matrix.mp4', parentId: 'fv', type: 'video' }),
      makeFile({ id: 'rc-1', name: 'Pasta.mp4', parentId: 'fr', type: 'video' }),
    );
    data.videos.push({
      id: 'vid-1',
      title: '',
      description: '',
      coverImage: '',
      category: 'Filmes',
      folderId: 'fv',
      createdAt: BASE_TIME,
      updatedAt: BASE_TIME,
    } as DatabaseSchema['videos'][number]);
    data.recipes.push({
      id: 'rec-1',
      title: 'Embed Recipe',
      description: '',
      coverImage: '',
      category: 'Massas',
      folderId: 'fr',
      embedUrl: 'https://www.youtube.com/embed/xyz',
      createdAt: BASE_TIME,
      updatedAt: BASE_TIME,
    } as DatabaseSchema['recipes'][number]);

    syncVideosWithFolders(data);
    syncRecipesWithFolders(data);
    assert.equal(data.videos[0].fileId, 'mv-1');
    assert.equal(data.recipes[0].fileId, undefined);

    syncAllLibraries(data);
    const stableTime = data.videos[0].updatedAt;
    syncAllLibraries(data);
    assert.equal(data.videos[0].updatedAt, stableTime);
  });
});
