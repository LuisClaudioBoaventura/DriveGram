import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanHtmlText,
  extractContinuationToken,
  extractInnertubeConfig,
  extractShowUnavailablePlaylistParams,
  extractVideosFromPayload,
  extractYouTubePlaylistId,
  extractYouTubeVideoId,
  formatSecondsToDuration,
  parseDurationStringToSeconds,
  parseYouTubeRssXml,
} from '../server/youtube/parserHelpers.js';

describe('server/youtube/parserHelpers', () => {
  it('parses and formats durations cleanly', () => {
    assert.equal(parseDurationStringToSeconds('1:02:03'), 3723);
    assert.equal(parseDurationStringToSeconds('05:30'), 330);
    assert.equal(parseDurationStringToSeconds('45'), 45);
    assert.equal(parseDurationStringToSeconds('invalid'), 0);
    assert.equal(formatSecondsToDuration(3723), '1:02:03');
    assert.equal(formatSecondsToDuration(330), '05:30');
    assert.equal(formatSecondsToDuration(0), '00:00');
  });

  it('extracts YouTube video IDs, playlist IDs, and Innertube config', () => {
    assert.equal(extractYouTubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
    assert.equal(extractYouTubeVideoId('https://youtu.be/dQw4w9WgXcQ?t=10'), 'dQw4w9WgXcQ');
    assert.equal(extractYouTubeVideoId('https://www.youtube.com/shorts/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
    assert.equal(extractYouTubeVideoId('https://www.youtube.com/embed/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
    assert.equal(extractYouTubeVideoId('https://example.com/nope'), null);

    assert.equal(extractYouTubePlaylistId('https://www.youtube.com/playlist?list=PL123abc_-'), 'PL123abc_-');
    assert.deepEqual(extractInnertubeConfig('"INNERTUBE_API_KEY":"key123","INNERTUBE_CLIENT_VERSION":"2.999"'), {
      apiKey: 'key123',
      clientVersion: '2.999',
    });
  });

  it('parses RSS XML entries and decodes HTML entities', () => {
    const xml = `
      <feed>
        <title>Canal &amp; Teste</title>
        <author><name>Autor</name></author>
        <yt:channelId>UC123</yt:channelId>
        <entry>
          <yt:videoId>vid00000001</yt:videoId>
          <title>Ep 1 &quot;Pilot&quot;</title>
          <media:description>Desc &lt;ok&gt;</media:description>
          <media:thumbnail url="https://i.ytimg.com/vi/vid00000001/max.jpg" />
        </entry>
      </feed>
    `;
    const parsed = parseYouTubeRssXml(xml);
    assert.equal(parsed.title, 'Canal & Teste');
    assert.equal(parsed.author, 'Autor');
    assert.equal(parsed.channelId, 'UC123');
    assert.equal(parsed.videos.length, 1);
    assert.equal(parsed.videos[0].title, 'Ep 1 "Pilot"');
    assert.equal(parsed.videos[0].description, 'Desc <ok>');
    assert.equal(parsed.videos[0].thumbnail, 'https://i.ytimg.com/vi/vid00000001/max.jpg');
    assert.equal(cleanHtmlText('A  &amp;  B'), 'A & B');
  });

  it('picks unavailable-videos params from header/sidebar and ignores filter chips', () => {
    const ytData = {
      header: {
        chipBarViewModel: {
          chips: [
            { chipViewModel: { browseEndpoint: { browseId: 'PLxyz', params: 'WRONG_CHIP' } } },
          ],
        },
      },
      sidebar: {
        menu: {
          browseEndpoint: { browseId: 'VLPLxyz', params: 'wgYCCAA=' },
        },
      },
    };
    assert.equal(extractShowUnavailablePlaylistParams(ytData, 'PLxyz'), 'wgYCCAA=');

    const chipsOnly = {
      contents: {
        chipBarViewModel: {
          browseEndpoint: { browseId: 'VLPLxyz', params: 'wgYCCAA=' },
        },
      },
    };
    assert.equal(extractShowUnavailablePlaylistParams(chipsOnly, 'PLxyz'), null);
  });

  it('extracts lockupViewModel and classic videoRenderer while skipping private videos and duplicates', () => {
    const payload = {
      items: [
        {
          lockupViewModel: {
            contentId: 'vidA0000001',
            contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
            metadata: { lockupMetadataViewModel: { title: { content: 'Modern Video' } } },
            overlays: [{ thumbnailBadgeViewModel: { text: '12:34' } }],
          },
        },
        {
          lockupViewModel: {
            contentId: 'vidPriv0002',
            contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
            metadata: { lockupMetadataViewModel: { title: { content: '[Private video]' } } },
          },
        },
        {
          videoRenderer: {
            videoId: 'vidA0000001',
            title: { simpleText: 'Duplicate Video' },
          },
        },
        {
          videoRenderer: {
            videoId: 'vidB0000002',
            title: { runs: [{ text: 'Classic Video' }] },
            lengthText: { simpleText: '01:05' },
          },
        },
      ],
    };

    const seen = new Set<string>();
    const videos = extractVideosFromPayload(payload, seen, 'DefaultAuthor', 'PL1');
    assert.equal(videos.length, 2);
    assert.equal(videos[0].videoId, 'vidA0000001');
    assert.equal(videos[0].durationSeconds, 754);
    assert.equal(videos[0].url, 'https://www.youtube.com/watch?v=vidA0000001&list=PL1');
    assert.equal(videos[1].videoId, 'vidB0000002');
    assert.equal(videos[1].durationSeconds, 65);
  });

  it('extracts continuation tokens from commands, endpoints, and continuationItems', () => {
    const longToken = '4qmFsgIUEhhWTFBMMTIzNDU2Nzg5MDEyMzQ1Njc4OTA%3D';
    assert.equal(extractContinuationToken({ continuationCommand: { token: longToken } }), longToken);
    assert.equal(extractContinuationToken({ continuationEndpoint: { continuationCommand: { token: longToken } } }), longToken);
    assert.equal(
      extractContinuationToken({
        continuationItems: [{ continuationItemRenderer: { continuationCommand: { token: longToken } } }],
      }),
      longToken,
    );
    assert.equal(extractContinuationToken({ continuationCommand: { token: 'short' } }), null);
  });
});
