import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DriveItem } from '../src/types/index.js';
import {
  areTelegramFilesDivergent,
  findTelegramMessageIdCollisions,
  wouldCauseTelegramMessageIdCollision,
} from '../server/utils/integrity.js';

function makeFile(overrides: Partial<DriveItem>): DriveItem {
  return {
    id: overrides.id || 'f1',
    name: overrides.name || 'file.mp4',
    isFolder: false,
    parentId: null,
    size: overrides.size ?? 1000,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    type: overrides.type || 'video',
    extension: overrides.extension || 'mp4',
    mimeType: overrides.mimeType || 'video/mp4',
    isFavorite: false,
    ...overrides,
  };
}

describe('server/utils/integrity', () => {
  it('flags divergent messageId collision by type mismatch (movie vs audiobook)', () => {
    const audiobook = makeFile({
      id: 'f-audio',
      name: '004 - Antifragil.mp3',
      type: 'audio',
      extension: 'mp3',
      mimeType: 'audio/mpeg',
      size: 15_100_122,
      telegramMeta: { isUploadedToTelegram: true, messageId: 129 },
    });
    const movie = makeFile({
      id: 'f-movie',
      name: 'Riddick.mp4',
      type: 'video',
      extension: 'mp4',
      mimeType: 'video/mp4',
      size: 1_900_000_000,
      telegramMeta: { isUploadedToTelegram: true, messageId: 129 },
    });

    assert.equal(areTelegramFilesDivergent(audiobook, movie), 'type_mismatch');
    const collisions = findTelegramMessageIdCollisions([audiobook, movie]);
    assert.equal(collisions.length, 1);
    assert.equal(collisions[0].messageId, 129);
    assert.equal(collisions[0].reason, 'type_mismatch');
    assert.equal(collisions[0].files.length, 2);
  });

  it('flags divergent messageId collision by size mismatch for same type', () => {
    const v1 = makeFile({
      id: 'v1',
      name: 'Episode1.mp4',
      size: 500_000_000,
      telegramMeta: { isUploadedToTelegram: true, messageId: 42 },
    });
    const v2 = makeFile({
      id: 'v2',
      name: 'Episode2.mp4',
      size: 800_000_000,
      telegramMeta: { isUploadedToTelegram: true, messageId: 42 },
    });

    assert.equal(areTelegramFilesDivergent(v1, v2), 'size_mismatch');
    const collisions = findTelegramMessageIdCollisions([v1, v2]);
    assert.equal(collisions.length, 1);
    assert.equal(collisions[0].reason, 'size_mismatch');
  });

  it('ignores identical copies and trashed files', () => {
    const copyA = makeFile({
      id: 'a',
      name: 'Doc.pdf',
      type: 'pdf',
      size: 100_000,
      telegramMeta: { isUploadedToTelegram: true, messageId: 7 },
    });
    const copyB = makeFile({
      id: 'b',
      name: 'Doc.pdf',
      type: 'pdf',
      size: 100_500, // <= 1 KB tolerance
      telegramMeta: { isUploadedToTelegram: true, messageId: 7 },
    });
    const trashed = makeFile({
      id: 't',
      name: 'Other.mp4',
      type: 'video',
      size: 9_999_999,
      isTrash: true,
      telegramMeta: { isUploadedToTelegram: true, messageId: 7 },
    });

    assert.deepEqual(findTelegramMessageIdCollisions([copyA, copyB, trashed]), []);
  });

  it('detects conflict in wouldCauseTelegramMessageIdCollision before linking', () => {
    const existing = makeFile({
      id: 'existing-audio',
      name: 'Track.mp3',
      type: 'audio',
      size: 15_000_000,
      telegramMeta: { isUploadedToTelegram: true, messageId: 129 },
    });
    const candidate = makeFile({
      id: 'candidate-video',
      name: 'Movie.mp4',
      type: 'video',
      size: 1_500_000_000,
    });
    const sameCopy = makeFile({
      id: 'same-audio',
      name: 'Track Copy.mp3',
      type: 'audio',
      size: 15_000_000,
    });

    assert.equal(
      wouldCauseTelegramMessageIdCollision([existing], candidate, 129)?.id,
      'existing-audio'
    );
    assert.equal(
      wouldCauseTelegramMessageIdCollision([existing], sameCopy, 129),
      null
    );
    assert.equal(
      wouldCauseTelegramMessageIdCollision([existing], existing, 129),
      null
    );
  });
});
