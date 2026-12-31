// server/youtube-parser.ts
// Robust YouTube Channel, Playlist, and Video Parser with Deep Pagination Support (0 API key costs).

import { getErrorMessage } from './utils/errors.js';
import {
  cleanHtmlText,
  extractContinuationToken,
  extractInnertubeConfig,
  extractShowUnavailablePlaylistParams,
  extractVideosFromPayload,
  extractYouTubePlaylistId,
  extractYouTubeVideoId,
  extractYtInitialData,
  formatSecondsToDuration,
  getPath,
  getString,
  parseDurationStringToSeconds,
  parseYouTubeRssXml,
  type YouTubeParsedResult,
  type YouTubeVideoItem,
} from './youtube/parserHelpers.js';

export {
  cleanHtmlText,
  extractContinuationToken,
  extractShowUnavailablePlaylistParams,
  extractYouTubePlaylistId,
  extractYouTubeVideoId,
  formatSecondsToDuration,
  parseDurationStringToSeconds,
  parseYouTubeRssXml,
  type YouTubeParsedResult,
  type YouTubeVideoItem,
};

interface NetworkErrorLike {
  name?: string;
  code?: string;
  message?: string;
  cause?: { code?: string };
}

interface OEmbedResponse {
  title?: string;
  author_name?: string;
  thumbnail_url?: string;
}

const DEFAULT_YOUTUBE_HEADERS: Record<string, string> = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
};

function isTransientNetworkError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as NetworkErrorLike;
  const message = typeof e.message === 'string' ? e.message : '';
  return (
    e.name === 'AbortError' ||
    e.code === 'ECONNRESET' ||
    e.cause?.code === 'ECONNRESET' ||
    e.cause?.code === 'ETIMEDOUT' ||
    e.cause?.code === 'ECONNREFUSED' ||
    message.includes('fetch failed') ||
    message.includes('network') ||
    message.includes('socket') ||
    message.includes('reset')
  );
}

/**
 * Paginates through YouTube continuation tokens via public Innertube browse API
 */
async function paginateYouTubeContinuations(
  initialPayload: unknown,
  apiKey: string,
  clientVersion: string,
  fetchHeaders: Record<string, string>,
  seenIds: Set<string>,
  maxPages = 80,
  maxVideos = 5000,
  defaultAuthor?: string,
  listId?: string,
): Promise<YouTubeVideoItem[]> {
  const allVideos: YouTubeVideoItem[] = [];
  let token = extractContinuationToken(initialPayload);
  let page = 1;

  while (token && page < maxPages && seenIds.size < maxVideos) {
    page++;

    // Polite delay between pagination requests to avoid triggering YouTube rate-limiting / socket resets
    await new Promise(r => setTimeout(r, 250));

    let bData: unknown = null;
    let pageVideos: YouTubeVideoItem[] = [];
    const maxRetries = 2;
    let lastError: unknown = null;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (attempt > 0) {
        await new Promise(r => setTimeout(r, 800 * attempt));
      }

      try {
        const browseUrl = apiKey
          ? `https://www.youtube.com/youtubei/v1/browse?key=${apiKey}`
          : 'https://www.youtube.com/youtubei/v1/browse';

        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 15000);

        const bRes = await fetch(browseUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': fetchHeaders['User-Agent'],
            'X-YouTube-Client-Name': '1',
            'X-YouTube-Client-Version': clientVersion,
          },
          body: JSON.stringify({
            context: {
              client: {
                clientName: 'WEB',
                clientVersion,
                hl: 'pt-BR',
                gl: 'BR',
              },
            },
            continuation: token,
          }),
          signal: controller.signal,
        });

        clearTimeout(timeoutId);

        if (!bRes.ok) {
          if ((bRes.status === 429 || bRes.status >= 500) && attempt < maxRetries) {
            continue;
          }
          break;
        }

        bData = await bRes.json();
        pageVideos = extractVideosFromPayload(bData, seenIds, defaultAuthor, listId);
        lastError = null;
        break;
      } catch (err: unknown) {
        lastError = err;
        if (isTransientNetworkError(err) && attempt < maxRetries) {
          continue;
        }
        break;
      }
    }

    if (lastError) {
      const e = lastError as NetworkErrorLike;
      const errDetail = e?.cause?.code || e?.code || getErrorMessage(lastError, 'conexão instável');
      console.log(`[YouTube Parser] Paginação de vídeos encerrada na página ${page} (${errDetail}). Prosseguindo com ${allVideos.length} vídeos já indexados.`);
      break;
    }

    if (!bData || pageVideos.length === 0) {
      break;
    }

    allVideos.push(...pageVideos);
    token = extractContinuationToken(bData);
  }

  return allVideos;
}

/**
 * Fetches a single video's exact duration in seconds from its YouTube watch page
 */
export async function fetchVideoDurationFromWatchPage(
  videoId: string,
  fetchHeaders: Record<string, string> = DEFAULT_YOUTUBE_HEADERS,
): Promise<{ duration: string; durationSeconds: number } | null> {
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(`https://www.youtube.com/watch?v=${videoId}`, {
      headers: fetchHeaders,
      signal: controller.signal,
    });
    clearTimeout(timeoutId);
    if (!res.ok) return null;
    const html = await res.text();
    const lengthMatch = html.match(/"lengthSeconds":"(\d+)"/);
    if (lengthMatch) {
      const secs = parseInt(lengthMatch[1], 10);
      if (Number.isFinite(secs) && secs > 0) {
        return { duration: formatSecondsToDuration(secs), durationSeconds: secs };
      }
    }
    const approxMatch = html.match(/"approxDurationMs":"(\d+)"/);
    if (approxMatch) {
      const secs = Math.round(parseInt(approxMatch[1], 10) / 1000);
      if (Number.isFinite(secs) && secs > 0) {
        return { duration: formatSecondsToDuration(secs), durationSeconds: secs };
      }
    }
  } catch {
    // Ignore transient errors during optional duration enrichment
  }
  return null;
}

/**
 * Enriches videos that have missing duration (durationSeconds <= 0), e.g. from RSS fallback
 */
async function enrichMissingVideoDurations(
  videos: YouTubeVideoItem[],
  fetchHeaders: Record<string, string>,
  maxEnrich = 25,
): Promise<void> {
  const missing = videos.filter(v => !v.durationSeconds || v.durationSeconds <= 0).slice(0, maxEnrich);
  if (missing.length === 0) return;

  const batchSize = 5;
  for (let i = 0; i < missing.length; i += batchSize) {
    const batch = missing.slice(i, i + batchSize);
    await Promise.all(
      batch.map(async v => {
        const info = await fetchVideoDurationFromWatchPage(v.videoId, fetchHeaders);
        if (info) {
          v.duration = info.duration;
          v.durationSeconds = info.durationSeconds;
        }
      }),
    );
  }
}

/**
 * Main parser function: accepts a URL, detects its type, and parses the metadata and all videos
 */
export async function parseYouTubeUrl(rawUrl: string): Promise<YouTubeParsedResult> {
  const url = rawUrl.trim();
  if (!url) {
    throw new Error('URL do YouTube inválida ou vazia.');
  }

  const playlistId = extractYouTubePlaylistId(url);
  const videoId = extractYouTubeVideoId(url);
  const fetchHeaders = DEFAULT_YOUTUBE_HEADERS;

  // ==========================================
  // CASE 1: PLAYLIST
  // ==========================================
  if (playlistId && (!url.includes('/watch?v=') || url.includes('/playlist'))) {
    try {
      const playlistPageUrl = `https://www.youtube.com/playlist?list=${playlistId}`;
      const pageRes = await fetch(playlistPageUrl, { headers: fetchHeaders });
      const html = await pageRes.text();
      const { apiKey, clientVersion } = extractInnertubeConfig(html);

      const ytData = extractYtInitialData(html);
      let playlistTitle = 'Playlist do YouTube';
      let playlistAuthor = 'YouTube';
      let playlistDesc = '';
      let playlistCover = `https://i.ytimg.com/vi/${videoId || 'default'}/maxresdefault.jpg`;
      const seenIds = new Set<string>();
      const videos: YouTubeVideoItem[] = [];

      const titleMatch = html.match(/<meta property="og:title" content="([^"]+)"/i) || html.match(/<title>([^<]+)<\/title>/i);
      if (titleMatch) {
        playlistTitle = cleanHtmlText(titleMatch[1].replace('- YouTube', ''));
      }

      const imageMatch = html.match(/<meta property="og:image" content="([^"]+)"/i);
      if (imageMatch) {
        playlistCover = imageMatch[1];
      }

      if (ytData) {
        const microformat = getPath(ytData, 'microformat', 'microformatDataRenderer');
        const mfTitle = getString(microformat, 'title');
        const mfDesc = getString(microformat, 'description');
        const mfThumbs = getPath(microformat, 'thumbnail', 'thumbnails');
        if (mfTitle) playlistTitle = cleanHtmlText(mfTitle);
        if (mfDesc) playlistDesc = cleanHtmlText(mfDesc);
        if (Array.isArray(mfThumbs) && mfThumbs.length > 0) {
          const thumbUrl = getString(mfThumbs[mfThumbs.length - 1], 'url');
          if (thumbUrl) playlistCover = thumbUrl;
        }

        const ytInitialVideos = extractVideosFromPayload(ytData, new Set<string>(), playlistAuthor, playlistId);
        const showUnavailableParams = extractShowUnavailablePlaylistParams(ytData, playlistId);
        let unavailVideosAll: YouTubeVideoItem[] = [];

        if (showUnavailableParams && apiKey) {
          try {
            const unavailBrowseUrl = `https://www.youtube.com/youtubei/v1/browse?key=${apiKey}`;
            const unavailRes = await fetch(unavailBrowseUrl, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'User-Agent': fetchHeaders['User-Agent'],
                'X-YouTube-Client-Name': '1',
                'X-YouTube-Client-Version': clientVersion,
              },
              body: JSON.stringify({
                context: { client: { clientName: 'WEB', clientVersion, hl: 'pt-BR', gl: 'BR' } },
                browseId: `VL${playlistId}`,
                params: showUnavailableParams,
              }),
            });

            if (unavailRes.ok) {
              const unavailData: unknown = await unavailRes.json();
              const unavailSeenIds = new Set<string>();
              const firstPage = extractVideosFromPayload(unavailData, unavailSeenIds, playlistAuthor, playlistId);
              if (firstPage.length > 0) {
                unavailVideosAll = [...firstPage];
                const paginated = await paginateYouTubeContinuations(
                  unavailData,
                  apiKey,
                  clientVersion,
                  fetchHeaders,
                  unavailSeenIds,
                  80,
                  5000,
                  playlistAuthor,
                  playlistId,
                );
                unavailVideosAll.push(...paginated);
              }
            }
          } catch (err) {
            console.warn('Unhidden playlist browse failed, falling back to standard initial data:', err);
          }
        }

        if (unavailVideosAll.length >= ytInitialVideos.length && unavailVideosAll.length > 0) {
          for (const v of unavailVideosAll) {
            if (!seenIds.has(v.videoId)) {
              seenIds.add(v.videoId);
              videos.push(v);
            }
          }
        }

        if (videos.length === 0) {
          const initialVideos = extractVideosFromPayload(ytData, seenIds, playlistAuthor, playlistId);
          videos.push(...initialVideos);

          const paginatedVideos = await paginateYouTubeContinuations(
            ytData,
            apiKey,
            clientVersion,
            fetchHeaders,
            seenIds,
            80,
            5000,
            playlistAuthor,
            playlistId,
          );
          videos.push(...paginatedVideos);

          for (const v of unavailVideosAll) {
            if (!seenIds.has(v.videoId)) {
              seenIds.add(v.videoId);
              videos.push(v);
            }
          }
        }
      }

      if (videos.length === 0) {
        try {
          const rssUrl = `https://www.youtube.com/feeds/videos.xml?playlist_id=${playlistId}`;
          const rssRes = await fetch(rssUrl, { headers: fetchHeaders });
          if (rssRes.ok) {
            const xml = await rssRes.text();
            const parsedRss = parseYouTubeRssXml(xml);
            if (parsedRss.videos.length > 0) {
              videos.push(...parsedRss.videos);
              if (parsedRss.title) playlistTitle = parsedRss.title;
              if (parsedRss.author) playlistAuthor = parsedRss.author;
            }
          }
        } catch {
          // Ignore RSS fallback failure
        }
      }

      if (videos.length > 0) {
        await enrichMissingVideoDurations(videos, fetchHeaders);
        if (!playlistCover && videos[0].thumbnail) {
          playlistCover = videos[0].thumbnail;
        }
        const totalDurationSeconds = videos.reduce((acc, v) => acc + v.durationSeconds, 0);

        return {
          type: 'playlist',
          id: playlistId,
          title: playlistTitle,
          description: playlistDesc,
          author: playlistAuthor,
          coverImage: playlistCover,
          videoCount: videos.length,
          totalDurationSeconds,
          videos,
        };
      }
    } catch (e: unknown) {
      console.warn('Playlist extraction error, falling back to video/rss:', e);
    }
  }

  // ==========================================
  // CASE 2: CHANNEL / USER
  // ==========================================
  let isSafeYouTubeChannelUrl = false;
  let parsedChannelUrl: URL | null = null;
  try {
    const candidate = new URL(url);
    const host = candidate.hostname.toLowerCase();
    const isYtHost = host === 'youtube.com' || host === 'www.youtube.com' || host === 'm.youtube.com';
    const hasChannelPath =
      candidate.pathname.includes('/@') ||
      candidate.pathname.includes('/channel/') ||
      candidate.pathname.includes('/c/') ||
      candidate.pathname.includes('/user/');
    if ((candidate.protocol === 'https:' || candidate.protocol === 'http:') && isYtHost && hasChannelPath) {
      isSafeYouTubeChannelUrl = true;
      parsedChannelUrl = candidate;
    }
  } catch {
    // Not a valid URL
  }

  if (isSafeYouTubeChannelUrl && parsedChannelUrl) {
    try {
      parsedChannelUrl.pathname = parsedChannelUrl.pathname.endsWith('/videos')
        ? parsedChannelUrl.pathname
        : `${parsedChannelUrl.pathname.replace(/\/$/, '')}/videos`;
      const targetUrl = parsedChannelUrl.toString();
      const res = await fetch(targetUrl, { headers: fetchHeaders, signal: AbortSignal.timeout(15000) });
      const html = await res.text();
      const { apiKey, clientVersion } = extractInnertubeConfig(html);

      let channelId = '';
      const channelIdMatch =
        html.match(/<meta itemprop="channelId" content="([^"]+)"/i) ||
        html.match(/<link rel="alternate" type="application\/rss\+xml" title="RSS" href="https:\/\/www\.youtube\.com\/feeds\/videos\.xml\?channel_id=([^"]+)"/i) ||
        html.match(/"channelId":"(UC[a-zA-Z0-9_-]{22})"/);
      if (channelIdMatch) channelId = channelIdMatch[1];

      let channelTitle = 'Canal do YouTube';
      let channelDesc = '';
      let channelAvatar = 'https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?w=800&auto=format&fit=crop&q=60';
      let channelBanner = '';
      const seenIds = new Set<string>();
      const videos: YouTubeVideoItem[] = [];

      const titleMatch = html.match(/<meta property="og:title" content="([^"]+)"/i);
      if (titleMatch) channelTitle = cleanHtmlText(titleMatch[1]);

      const imageMatch = html.match(/<meta property="og:image" content="([^"]+)"/i);
      if (imageMatch) channelAvatar = imageMatch[1];

      const ytData = extractYtInitialData(html);
      if (ytData) {
        const header = getPath(ytData, 'header', 'c4TabbedHeaderRenderer') || getPath(ytData, 'header', 'pageHeaderRenderer');
        const headerTitle = getString(header, 'title', 'runs', 0, 'text') || getString(header, 'title', 'simpleText');
        if (headerTitle) channelTitle = cleanHtmlText(headerTitle);

        const avatars = getPath(header, 'avatar', 'thumbnails');
        if (Array.isArray(avatars) && avatars.length > 0) {
          const avatarUrl = getString(avatars[avatars.length - 1], 'url');
          if (avatarUrl) channelAvatar = avatarUrl;
        }
        const banners = getPath(header, 'banner', 'thumbnails');
        if (Array.isArray(banners) && banners.length > 0) {
          const bannerUrl = getString(banners[banners.length - 1], 'url');
          if (bannerUrl) channelBanner = bannerUrl;
        }

        const initialVideos = extractVideosFromPayload(ytData, seenIds, channelTitle);
        videos.push(...initialVideos);

        const paginatedVideos = await paginateYouTubeContinuations(
          ytData,
          apiKey,
          clientVersion,
          fetchHeaders,
          seenIds,
          60,
          2500,
          channelTitle,
        );
        videos.push(...paginatedVideos);
      }

      if (channelId && videos.length === 0) {
        try {
          const rssUrl = `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`;
          const rssRes = await fetch(rssUrl, { headers: fetchHeaders });
          if (rssRes.ok) {
            const xml = await rssRes.text();
            const parsedRss = parseYouTubeRssXml(xml);
            for (const v of parsedRss.videos) {
              if (!seenIds.has(v.videoId)) {
                seenIds.add(v.videoId);
                videos.push(v);
              }
            }
          }
        } catch {
          // Ignore RSS fallback failure
        }
      }

      if (videos.length > 0) {
        await enrichMissingVideoDurations(videos, fetchHeaders);
        const totalDurationSeconds = videos.reduce((acc, v) => acc + v.durationSeconds, 0);

        return {
          type: 'channel',
          id: channelId || url,
          title: channelTitle,
          description: channelDesc,
          author: channelTitle,
          channelId,
          coverImage: channelAvatar,
          bannerImage: channelBanner,
          videoCount: videos.length,
          totalDurationSeconds,
          videos,
        };
      }
    } catch (e: unknown) {
      console.warn('Channel parsing error:', e);
    }
  }

  // ==========================================
  // CASE 3: SINGLE VIDEO (OR EMBED)
  // ==========================================
  if (videoId) {
    try {
      const oembedUrl = `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${videoId}&format=json`;
      const [oembedRes, durationInfo] = await Promise.all([
        fetch(oembedUrl),
        fetchVideoDurationFromWatchPage(videoId, fetchHeaders),
      ]);

      let videoTitle = `Vídeo ${videoId}`;
      let authorName = 'YouTube';
      let thumbnail = `https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg`;

      if (oembedRes.ok) {
        const oembedData = (await oembedRes.json()) as OEmbedResponse;
        videoTitle = oembedData.title || videoTitle;
        authorName = oembedData.author_name || authorName;
        thumbnail = oembedData.thumbnail_url || thumbnail;
      }

      const duration = durationInfo?.duration || '00:00';
      const durationSeconds = durationInfo?.durationSeconds || 0;

      const singleVideo: YouTubeVideoItem = {
        id: `yt-${videoId}`,
        videoId,
        title: cleanHtmlText(videoTitle),
        duration,
        durationSeconds,
        thumbnail,
        author: cleanHtmlText(authorName),
        url: `https://www.youtube.com/watch?v=${videoId}`,
        embedUrl: `https://www.youtube.com/embed/${videoId}`,
      };

      return {
        type: 'video',
        id: videoId,
        title: cleanHtmlText(videoTitle),
        description: '',
        author: cleanHtmlText(authorName),
        coverImage: thumbnail,
        videoCount: 1,
        totalDurationSeconds: durationSeconds,
        videos: [singleVideo],
      };
    } catch (e: unknown) {
      throw new Error(`Falha ao obter metadados do vídeo do YouTube: ${getErrorMessage(e)}`);
    }
  }

  throw new Error('Não foi possível identificar o link do YouTube. Certifique-se de que o link é de uma Playlist, Canal ou Vídeo.');
}
