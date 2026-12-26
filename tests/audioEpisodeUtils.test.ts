import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { AudioShow, AudioTrack } from '../src/types/index.js';
import {
  parseEpisodePublicationDate,
  formatEpisodeFullDate,
  formatEpisodeBadgeDate,
  formatEpisodeDescription,
} from '../src/utils/audioEpisodeUtils.js';

function makeTrack(overrides: Partial<AudioTrack>): AudioTrack {
  return {
    id: overrides.id || 't1',
    title: overrides.title || 'Ep 1',
    ...overrides,
  } as AudioTrack;
}

describe('src/utils/audioEpisodeUtils', () => {
  it('parses releaseDate ISO, RFC2822, Unix timestamps, and title dates', () => {
    const dIso = parseEpisodePublicationDate(makeTrack({ releaseDate: '2026-05-10T12:00:00Z' }));
    assert.equal(dIso?.getUTCFullYear(), 2026);

    const dRfc = parseEpisodePublicationDate(makeTrack({ releaseDate: 'Mon, 15 Jan 2024 08:00:00 GMT' }));
    assert.equal(dRfc?.getUTCFullYear(), 2024);

    const dTs = parseEpisodePublicationDate(makeTrack({ releaseDate: '1700000000' }));
    assert.equal(dTs?.getUTCFullYear(), 2023);

    const dTitleIso = parseEpisodePublicationDate(makeTrack({ title: 'Live 2025-11-03 Special' }));
    assert.equal(dTitleIso?.getUTCFullYear(), 2025);

    const dTitleBr = parseEpisodePublicationDate(makeTrack({ title: 'Episódio 20/08/2022' }));
    assert.equal(dTitleBr?.getUTCFullYear(), 2022);
  });

  it('falls back to show createdAt spacing for podcasts when index < 5', () => {
    const show = { showType: 'podcast', createdAt: '2026-06-10T00:00:00.000Z' } as AudioShow;
    const d0 = parseEpisodePublicationDate(makeTrack({ title: 'No date' }), show, 0);
    const d1 = parseEpisodePublicationDate(makeTrack({ title: 'No date' }), show, 1);
    const d6 = parseEpisodePublicationDate(makeTrack({ title: 'No date' }), show, 6);
    assert.ok(d0 && d1);
    assert.equal(d0.getTime() - d1.getTime(), 3 * 24 * 60 * 60 * 1000);
    assert.equal(d6, null);
  });

  it('formats dates and strips HTML/entities safely from episode descriptions', () => {
    const d = new Date('2026-05-10T12:00:00Z');
    assert.ok(formatEpisodeFullDate(d).includes('2026'));
    assert.ok(formatEpisodeBadgeDate(d).length > 0);
    assert.equal(formatEpisodeFullDate(null), '');
    assert.equal(formatEpisodeBadgeDate(null), '');

    const raw = '<p>Intro &amp; news<br/>Second line</p><ul><li>Item 1</li><li>Item 2</li></ul><p>End&nbsp;&#39;ok&#39;</p>';
    const clean = formatEpisodeDescription(raw);
    assert.ok(clean.includes('Intro & news\nSecond line'));
    assert.ok(clean.includes('• Item 1'));
    assert.ok(clean.includes("End 'ok'"));
    assert.equal(clean.includes('<'), false);
  });
});
