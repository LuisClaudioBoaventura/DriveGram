// server/youtube-parser.ts
// Robust YouTube Channel, Playlist, and Video Parser with Deep Pagination Support (0 API key costs).

export interface YouTubeVideoItem {
  id: string;
  videoId: string;
  title: string;
  description?: string;
  duration: string;
  durationSeconds: number;
  thumbnail: string;
  author?: string;
  channelId?: string;
  publishedAt?: string;
  url: string;
  embedUrl: string;
}

export interface YouTubeParsedResult {
  type: 'playlist' | 'channel' | 'video';
  id: string;
  title: string;
  description: string;
  author: string;
  channelId?: string;
  coverImage: string;
  bannerImage?: string;
  videoCount: number;
  totalDurationSeconds: number;
  videos: YouTubeVideoItem[];
}

const DURATION_TEXT_REGEX = /^\d+(?::\d{1,2}){1,2}$/;

export function parseDurationStringToSeconds(durationStr: string): number {
  if (!durationStr) return 0;
  const trimmed = durationStr.trim();
  if (!/^\d+(?::\d{1,2}){0,2}$/.test(trimmed)) return 0;
  const parts = trimmed.split(':').map(p => parseInt(p, 10));
  if (parts.some(n => Number.isNaN(n))) return 0;
  if (parts.length === 3) {
    return parts[0] * 3600 + parts[1] * 60 + parts[2];
  }
  if (parts.length === 2) {
    return parts[0] * 60 + parts[1];
  }
  if (parts.length === 1) {
    return parts[0];
  }
  return 0;
}

function parseDurationFromAccessibilityLabel(label?: string): { duration: string; durationSeconds: number } | null {
  if (!label) return null;
  const text = label.toLowerCase();
  const hoursMatch = text.match(/(\d+)\s*(?:hora|horas|hour|hours|hr|hrs)\b/);
  const minsMatch = text.match(/(\d+)\s*(?:minuto|minutos|minute|minutes|min|mins)\b/);
  const secsMatch = text.match(/(\d+)\s*(?:segundo|segundos|second|seconds|sec|secs)\b/);

  if (!hoursMatch && !minsMatch && !secsMatch) return null;

  const hrs = hoursMatch ? parseInt(hoursMatch[1], 10) : 0;
  const mins = minsMatch ? parseInt(minsMatch[1], 10) : 0;
  const secs = secsMatch ? parseInt(secsMatch[1], 10) : 0;
  const totalSeconds = hrs * 3600 + mins * 60 + secs;

  if (totalSeconds <= 0) return null;
  return {
    duration: formatSecondsToDuration(totalSeconds),
    durationSeconds: totalSeconds
  };
}

export function formatSecondsToDuration(seconds: number): string {
  if (isNaN(seconds) || seconds <= 0) return '00:00';
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  if (hrs > 0) {
    return `${hrs}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

export function cleanHtmlText(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extracts YouTube video ID from various URL formats
 */
export function extractYouTubeVideoId(url: string): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  const match = trimmed.match(/(?:youtu\.be\/|youtube\.com\/(?:embed\/|v\/|watch\?v=|watch\?.+&v=|shorts\/))([a-zA-Z0-9_-]{11})/i);
  return match ? match[1] : null;
}

/**
 * Extracts YouTube Playlist ID
 */
export function extractYouTubePlaylistId(url: string): string | null {
  if (!url) return null;
  const match = url.match(/[?&]list=([a-zA-Z0-9_-]+)/i);
  return match ? match[1] : null;
}

/**
 * Parses a YouTube RSS XML feed into videos
 */
export function parseYouTubeRssXml(xml: string): { title?: string; author?: string; channelId?: string; videos: YouTubeVideoItem[] } {
  const videos: YouTubeVideoItem[] = [];
  
  const feedTitleMatch = xml.match(/<title>([^<]+)<\/title>/i);
  const feedAuthorMatch = xml.match(/<author>\s*<name>([^<]+)<\/name>/i);
  const feedChannelIdMatch = xml.match(/<yt:channelId>([^<]+)<\/yt:channelId>/i);

  const entryRegex = /<entry>([\s\S]*?)<\/entry>/gi;
  let entryMatch;
  let index = 1;

  while ((entryMatch = entryRegex.exec(xml)) !== null) {
    const entryXml = entryMatch[1];
    const videoIdMatch = entryXml.match(/<yt:videoId>([^<]+)<\/yt:videoId>/i);
    if (!videoIdMatch) continue;
    const videoId = videoIdMatch[1];

    const titleMatch = entryXml.match(/<title>([^<]+)<\/title>/i);
    const title = titleMatch ? cleanHtmlText(titleMatch[1]) : `Vídeo ${index}`;

    const descMatch = entryXml.match(/<media:description>([\s\S]*?)<\/media:description>/i);
    const description = descMatch ? cleanHtmlText(descMatch[1]) : '';

    const pubDateMatch = entryXml.match(/<published>([^<]+)<\/published>/i);
    const publishedAt = pubDateMatch ? pubDateMatch[1] : undefined;

    const authorMatch = entryXml.match(/<author>\s*<name>([^<]+)<\/name>/i);
    const author = authorMatch ? cleanHtmlText(authorMatch[1]) : (feedAuthorMatch ? cleanHtmlText(feedAuthorMatch[1]) : undefined);

    const thumbMatch = entryXml.match(/<media:thumbnail\s+[^>]*url="([^"]+)"/i);
    const thumbnail = thumbMatch ? thumbMatch[1] : `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

    videos.push({
      id: `yt-${videoId}`,
      videoId,
      title,
      description,
      duration: '00:00',
      durationSeconds: 0,
      thumbnail,
      author,
      channelId: feedChannelIdMatch ? feedChannelIdMatch[1] : undefined,
      publishedAt,
      url: `https://www.youtube.com/watch?v=${videoId}`,
      embedUrl: `https://www.youtube.com/embed/${videoId}`
    });

    index++;
  }

  return {
    title: feedTitleMatch ? cleanHtmlText(feedTitleMatch[1]) : undefined,
    author: feedAuthorMatch ? cleanHtmlText(feedAuthorMatch[1]) : undefined,
    channelId: feedChannelIdMatch ? feedChannelIdMatch[1] : undefined,
    videos
  };
}

/**
 * Extracts ytInitialData JSON object from YouTube HTML page
 */
function extractYtInitialData(html: string): any | null {
  try {
    const patterns = [
      /var ytInitialData = ({[\s\S]*?});<\/script>/,
      /window\["ytInitialData"\] = ({[\s\S]*?});<\/script>/,
      /ytInitialData = ({[\s\S]*?});/
    ];
    for (const pat of patterns) {
      const match = html.match(pat);
      if (match && match[1]) {
        return JSON.parse(match[1]);
      }
    }
  } catch (e) {
    console.warn('Failed to parse ytInitialData JSON:', e);
  }
  return null;
}

/**
 * Recursively searches for objects matching a key in JSON
 */
function findObjectsWithKey(obj: any, key: string, results: any[] = []): any[] {
  if (!obj || typeof obj !== 'object') return results;
  if (obj[key]) {
    results.push(obj[key]);
  }
  for (const k of Object.keys(obj)) {
    if (typeof obj[k] === 'object' && obj[k] !== null) {
      findObjectsWithKey(obj[k], key, results);
    }
  }
  return results;
}

/**
 * Extracts the "Show unavailable videos" playlist browseEndpoint params (typically wgYCCAA=),
 * explicitly ignoring filter chips inside chipBarViewModel (e.g. Videos / Shorts chips).
 */
export function extractShowUnavailablePlaylistParams(ytData: any, playlistId: string): string | null {
  if (!ytData || typeof ytData !== 'object') return null;

  const targetBrowseId = `VL${playlistId}`;
  const candidates: string[] = [];

  const isUnavailableParams = (params: string): boolean => {
    try {
      return decodeURIComponent(params) === 'wgYCCAA=';
    } catch {
      return params === 'wgYCCAA=' || params === 'wgYCCAA%3D';
    }
  };

  const collect = (node: any) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) collect(item);
      return;
    }

    if (node.browseEndpoint && node.browseEndpoint.browseId === targetBrowseId && node.browseEndpoint.params) {
      candidates.push(String(node.browseEndpoint.params));
    }

    for (const k of Object.keys(node)) {
      // Never pick playlist filter chips ("Tudo", "Vídeos", "Shorts") as the unavailable-videos endpoint
      if (k === 'chipBarViewModel' || k === 'chipViewModel') continue;
      if (typeof node[k] === 'object' && node[k] !== null) {
        collect(node[k]);
      }
    }
  };

  // Prefer header/sidebar menu items ("Show unavailable videos")
  if (ytData.sidebar) collect(ytData.sidebar);
  if (ytData.header) collect(ytData.header);

  const exactHeaderMatch = candidates.find(isUnavailableParams);
  if (exactHeaderMatch) return exactHeaderMatch;
  if (candidates.length > 0) return candidates[0];

  // Fallback across the rest of ytData (still skipping filter chips), accepting only explicit unavailable param
  candidates.length = 0;
  collect(ytData);
  return candidates.find(isUnavailableParams) || null;
}

/**
 * Extracts duration from modern lockupViewModel objects (supports both thumbnailBottomOverlayViewModel and legacy thumbnailOverlayBadgeViewModel)
 */
function extractDurationFromLockup(l: any): { duration: string; durationSeconds: number } {
  const badgeViewModels = findObjectsWithKey(l, 'thumbnailBadgeViewModel');
  for (const badge of badgeViewModels) {
    const rawText = typeof badge?.text === 'string' ? badge.text.trim() : '';
    if (DURATION_TEXT_REGEX.test(rawText)) {
      const durationSeconds = parseDurationStringToSeconds(rawText);
      if (durationSeconds > 0) {
        return { duration: rawText, durationSeconds };
      }
    }
    const labelParsed = parseDurationFromAccessibilityLabel(badge?.rendererContext?.accessibilityContext?.label);
    if (labelParsed) return labelParsed;
  }

  const legacyOverlays = findObjectsWithKey(l, 'thumbnailOverlayBadgeViewModel');
  for (const overlay of legacyOverlays) {
    for (const tb of overlay?.thumbnailBadges || []) {
      const rawText = typeof tb?.thumbnailBadgeViewModel?.text === 'string' ? tb.thumbnailBadgeViewModel.text.trim() : '';
      if (DURATION_TEXT_REGEX.test(rawText)) {
        const durationSeconds = parseDurationStringToSeconds(rawText);
        if (durationSeconds > 0) {
          return { duration: rawText, durationSeconds };
        }
      }
    }
  }

  const timeRenderers = findObjectsWithKey(l, 'thumbnailOverlayTimeStatusRenderer');
  for (const tr of timeRenderers) {
    const rawText = (tr?.text?.simpleText || tr?.text?.runs?.[0]?.text || '').trim();
    if (DURATION_TEXT_REGEX.test(rawText)) {
      const durationSeconds = parseDurationStringToSeconds(rawText);
      if (durationSeconds > 0) {
        return { duration: rawText, durationSeconds };
      }
    }
  }

  const lengthSec = Number(l?.lengthSeconds);
  if (Number.isFinite(lengthSec) && lengthSec > 0) {
    return {
      duration: formatSecondsToDuration(lengthSec),
      durationSeconds: Math.floor(lengthSec)
    };
  }

  const lockupLabel = parseDurationFromAccessibilityLabel(l?.rendererContext?.accessibilityContext?.label);
  if (lockupLabel) return lockupLabel;

  return { duration: '00:00', durationSeconds: 0 };
}

/**
 * Extracts duration from classic YouTube video renderers (videoRenderer, gridVideoRenderer, playlistVideoRenderer, compactVideoRenderer)
 */
function extractDurationFromRenderer(vr: any): { duration: string; durationSeconds: number } {
  const overlayText = vr?.thumbnailOverlays
    ?.find((o: any) => o.thumbnailOverlayTimeStatusRenderer)
    ?.thumbnailOverlayTimeStatusRenderer?.text;
  const rawCandidates = [
    overlayText?.simpleText,
    overlayText?.runs?.[0]?.text,
    vr?.lengthText?.simpleText,
    vr?.lengthText?.runs?.[0]?.text
  ];

  for (const candidate of rawCandidates) {
    const rawText = typeof candidate === 'string' ? candidate.trim() : '';
    if (DURATION_TEXT_REGEX.test(rawText)) {
      const durationSeconds = parseDurationStringToSeconds(rawText);
      if (durationSeconds > 0) {
        return { duration: rawText, durationSeconds };
      }
    }
  }

  const lengthSec = Number(vr?.lengthSeconds);
  if (Number.isFinite(lengthSec) && lengthSec > 0) {
    return {
      duration: formatSecondsToDuration(lengthSec),
      durationSeconds: Math.floor(lengthSec)
    };
  }

  const labelParsed =
    parseDurationFromAccessibilityLabel(vr?.lengthText?.accessibility?.accessibilityData?.label) ||
    parseDurationFromAccessibilityLabel(vr?.title?.accessibility?.accessibilityData?.label);
  if (labelParsed) return labelParsed;

  return { duration: '00:00', durationSeconds: 0 };
}

/**
 * Extracts all video objects from any YouTube JSON payload (InitialData or Browse response)
 */
function extractVideosFromPayload(
  payload: any, 
  seenIds: Set<string>, 
  defaultAuthor?: string, 
  listId?: string
): YouTubeVideoItem[] {
  const newVideos: YouTubeVideoItem[] = [];

  // 1. Modern lockupViewModel (YouTube 2024-2026 UI)
  const lockups = findObjectsWithKey(payload, 'lockupViewModel');
  for (const l of lockups) {
    const vid = l.contentId || l.rendererContext?.commandContext?.onTap?.innertubeCommand?.watchEndpoint?.videoId;
    if (!vid || seenIds.has(vid)) continue;
    if (l.contentType && l.contentType !== 'LOCKUP_CONTENT_TYPE_VIDEO' && l.contentType !== 'LOCKUP_CONTENT_TYPE_SHORTS') continue;

    const rawTitle = l.metadata?.lockupMetadataViewModel?.title?.content ||
                     l.accessibilityContext?.label;
    if (!rawTitle || !rawTitle.trim()) {
      // Skip private, deleted, or unavailable videos that have no title/content on YouTube
      continue;
    }
    const title = cleanHtmlText(rawTitle);
    if (title.toLowerCase() === '[vídeo privado]' || title.toLowerCase() === '[vídeo excluído]' || title.toLowerCase() === '[private video]' || title.toLowerCase() === '[deleted video]') {
      continue;
    }

    const thumbSources = l.contentImage?.thumbnailViewModel?.image?.sources;
    const thumb = thumbSources && thumbSources.length > 0 
      ? thumbSources[thumbSources.length - 1].url 
      : `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`;

    const { duration, durationSeconds } = extractDurationFromLockup(l);

    seenIds.add(vid);
    newVideos.push({
      id: `yt-${vid}`,
      videoId: vid,
      title,
      duration,
      durationSeconds,
      thumbnail: thumb,
      author: defaultAuthor,
      url: listId ? `https://www.youtube.com/watch?v=${vid}&list=${listId}` : `https://www.youtube.com/watch?v=${vid}`,
      embedUrl: `https://www.youtube.com/embed/${vid}`
    });
  }

  // 2-5. Classic YouTube renderers (videoRenderer, gridVideoRenderer, playlistVideoRenderer, compactVideoRenderer)
  const classicRendererKeys = ['videoRenderer', 'gridVideoRenderer', 'playlistVideoRenderer', 'compactVideoRenderer'];
  for (const rendererKey of classicRendererKeys) {
    const renderers = findObjectsWithKey(payload, rendererKey);
    for (const vr of renderers) {
      const vid = vr.videoId;
      if (!vid || seenIds.has(vid)) continue;

      const title = vr.title?.runs?.[0]?.text || vr.title?.simpleText || 'Vídeo';
      const { duration, durationSeconds } = extractDurationFromRenderer(vr);
      const thumb = vr.thumbnail?.thumbnails?.slice(-1)[0]?.url || `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`;
      const author = vr.shortBylineText?.runs?.[0]?.text || vr.ownerText?.runs?.[0]?.text || defaultAuthor;

      seenIds.add(vid);
      newVideos.push({
        id: `yt-${vid}`,
        videoId: vid,
        title: cleanHtmlText(title),
        duration,
        durationSeconds,
        thumbnail: thumb,
        author: cleanHtmlText(author || ''),
        url: listId ? `https://www.youtube.com/watch?v=${vid}&list=${listId}` : `https://www.youtube.com/watch?v=${vid}`,
        embedUrl: `https://www.youtube.com/embed/${vid}`
      });
    }
  }

  return newVideos;
}

/**
 * Recursively extracts a valid YouTube continuation token from any payload or action
 */
export function extractContinuationToken(payload: any): string | null {
  if (!payload || typeof payload !== 'object') return null;

  // 1. Direct continuationCommand or continuationItemViewModel
  const commands = findObjectsWithKey(payload, 'continuationCommand');
  for (const cmd of commands) {
    if (typeof cmd?.token === 'string' && cmd.token.length > 20) {
      return cmd.token;
    }
    if (typeof cmd?.continuationCommand?.token === 'string' && cmd.continuationCommand.token.length > 20) {
      return cmd.continuationCommand.token;
    }
  }

  // 2. Older continuationEndpoint
  const endpoints = findObjectsWithKey(payload, 'continuationEndpoint');
  for (const ep of endpoints) {
    if (typeof ep?.continuationCommand?.token === 'string' && ep.continuationCommand.token.length > 20) {
      return ep.continuationCommand.token;
    }
  }

  // 3. Check appendContinuationItemsAction / reloadContinuationItemsCommand
  const actionItems = findObjectsWithKey(payload, 'continuationItems');
  for (const items of actionItems) {
    if (Array.isArray(items)) {
      for (const item of items) {
        const cmd = item?.continuationItemRenderer || item?.continuationItemViewModel;
        if (cmd) {
          const t = extractContinuationToken(cmd);
          if (t) return t;
        }
      }
    }
  }

  // 4. Fallback search for any string property named 'token' matching continuation pattern
  const tokenProps = findObjectsWithKey(payload, 'token');
  for (const t of tokenProps) {
    if (typeof t === 'string' && t.length > 20 && (t.startsWith('4qm') || t.includes('%3D') || t.includes('='))) {
      return t;
    }
  }

  return null;
}

/**
 * Paginates through YouTube continuation tokens via public Innertube browse API
 */
async function paginateYouTubeContinuations(
  initialPayload: any,
  apiKey: string,
  clientVersion: string,
  fetchHeaders: any,
  seenIds: Set<string>,
  maxPages = 80,
  maxVideos = 5000,
  defaultAuthor?: string,
  listId?: string
): Promise<YouTubeVideoItem[]> {
  const allVideos: YouTubeVideoItem[] = [];
  let token = extractContinuationToken(initialPayload);
  let page = 1;

  while (token && page < maxPages && seenIds.size < maxVideos) {
    page++;

    // Polite delay between pagination requests to avoid triggering YouTube rate-limiting / socket resets
    await new Promise(r => setTimeout(r, 250));

    let bData: any = null;
    let pageVideos: YouTubeVideoItem[] = [];
    const maxRetries = 2;
    let lastError: any = null;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (attempt > 0) {
        // Exponential backoff on transient network error (e.g. ECONNRESET, timeout)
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
            'X-YouTube-Client-Version': clientVersion
          },
          body: JSON.stringify({
            context: {
              client: {
                clientName: 'WEB',
                clientVersion: clientVersion,
                hl: 'pt-BR',
                gl: 'BR'
              }
            },
            continuation: token
          }),
          signal: controller.signal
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
        break; // Sucesso na requisição
      } catch (err: any) {
        lastError = err;
        const isNetworkError =
          err?.name === 'AbortError' ||
          err?.code === 'ECONNRESET' ||
          err?.cause?.code === 'ECONNRESET' ||
          err?.cause?.code === 'ETIMEDOUT' ||
          err?.cause?.code === 'ECONNREFUSED' ||
          err?.message?.includes('fetch failed') ||
          err?.message?.includes('network') ||
          err?.message?.includes('socket') ||
          err?.message?.includes('reset');

        if (isNetworkError && attempt < maxRetries) {
          continue;
        }
        break;
      }
    }

    if (lastError) {
      const errDetail = lastError?.cause?.code || lastError?.code || lastError?.message || 'conexão instável';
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

const DEFAULT_YOUTUBE_HEADERS: Record<string, string> = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
};

/**
 * Fetches a single video's exact duration in seconds from its YouTube watch page
 */
export async function fetchVideoDurationFromWatchPage(
  videoId: string,
  fetchHeaders: Record<string, string> = DEFAULT_YOUTUBE_HEADERS
): Promise<{ duration: string; durationSeconds: number } | null> {
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(`https://www.youtube.com/watch?v=${videoId}`, {
      headers: fetchHeaders,
      signal: controller.signal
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
  maxEnrich = 25
): Promise<void> {
  const missing = videos.filter(v => !v.durationSeconds || v.durationSeconds <= 0).slice(0, maxEnrich);
  if (missing.length === 0) return;

  const batchSize = 5;
  for (let i = 0; i < missing.length; i += batchSize) {
    const batch = missing.slice(i, i + batchSize);
    await Promise.all(
      batch.map(async (v) => {
        const info = await fetchVideoDurationFromWatchPage(v.videoId, fetchHeaders);
        if (info) {
          v.duration = info.duration;
          v.durationSeconds = info.durationSeconds;
        }
      })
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

  const fetchHeaders = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
  };

  // ==========================================
  // CASE 1: PLAYLIST
  // ==========================================
  if (playlistId && (!url.includes('/watch?v=') || url.includes('/playlist'))) {
    try {
      const playlistPageUrl = `https://www.youtube.com/playlist?list=${playlistId}`;
      const pageRes = await fetch(playlistPageUrl, { headers: fetchHeaders });
      const html = await pageRes.text();

      let apiKey = '';
      const apiKeyMatch = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/) || html.match(/innertubeApiKey":"([^"]+)"/);
      if (apiKeyMatch) apiKey = apiKeyMatch[1];

      const clientVersionMatch = html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/) || html.match(/clientVersion":"([^"]+)"/);
      const clientVersion = clientVersionMatch ? clientVersionMatch[1] : '2.20260820.08.00';

      const ytData = extractYtInitialData(html);
      let playlistTitle = 'Playlist do YouTube';
      let playlistAuthor = 'YouTube';
      let playlistDesc = '';
      let playlistCover = `https://i.ytimg.com/vi/${videoId || 'default'}/maxresdefault.jpg`;
      const seenIds = new Set<string>();
      const videos: YouTubeVideoItem[] = [];

      // Extract metadata from page
      const titleMatch = html.match(/<meta property="og:title" content="([^"]+)"/i) || html.match(/<title>([^<]+)<\/title>/i);
      if (titleMatch) {
        playlistTitle = cleanHtmlText(titleMatch[1].replace('- YouTube', ''));
      }

      const imageMatch = html.match(/<meta property="og:image" content="([^"]+)"/i);
      if (imageMatch) {
        playlistCover = imageMatch[1];
      }

      if (ytData) {
        const microformat = ytData.microformat?.microformatDataRenderer;
        if (microformat?.title) playlistTitle = cleanHtmlText(microformat.title);
        if (microformat?.description) playlistDesc = cleanHtmlText(microformat.description);
        if (microformat?.thumbnail?.thumbnails?.[0]?.url) {
          playlistCover = microformat.thumbnail.thumbnails.slice(-1)[0].url;
        }

        // Check if playlist contains hidden/unavailable videos endpoint with params (e.g. wgYCCAA=)
        // When unavailable videos are hidden, YouTube default continuation token dies early (~170 items).
        // Fetching with the unhidden browse endpoint unveils the full 500+ playlist, while explicitly
        // ignoring Videos/Shorts filter chips (chipBarViewModel) that would otherwise drop Shorts!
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
                'X-YouTube-Client-Version': clientVersion
              },
              body: JSON.stringify({
                context: { client: { clientName: 'WEB', clientVersion, hl: 'pt-BR', gl: 'BR' } },
                browseId: `VL${playlistId}`,
                params: showUnavailableParams
              })
            });

            if (unavailRes.ok) {
              const unavailData = await unavailRes.json();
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
                  playlistId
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

        // Fallback/safety net: extract from initial html + its continuations whenever the unhidden endpoint
        // failed or returned fewer videos than ytInitialData already contains
        if (videos.length === 0) {
          const initialVideos = extractVideosFromPayload(ytData, seenIds, playlistAuthor, playlistId);
          videos.push(...initialVideos);

          // Paginate all remaining pages in the playlist
          const paginatedVideos = await paginateYouTubeContinuations(
            ytData,
            apiKey,
            clientVersion,
            fetchHeaders,
            seenIds,
            80,
            5000,
            playlistAuthor,
            playlistId
          );
          videos.push(...paginatedVideos);

          // Merge any extra items found only via the unhidden browse endpoint
          for (const v of unavailVideosAll) {
            if (!seenIds.has(v.videoId)) {
              seenIds.add(v.videoId);
              videos.push(v);
            }
          }
        }
      }

      // If scraping ytInitialData yielded 0 items, try playlist RSS fallback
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
        } catch (e) {}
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
          videos
        };
      }
    } catch (e: any) {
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
    const hasChannelPath = candidate.pathname.includes('/@') || candidate.pathname.includes('/channel/') || candidate.pathname.includes('/c/') || candidate.pathname.includes('/user/');
    if ((candidate.protocol === 'https:' || candidate.protocol === 'http:') && isYtHost && hasChannelPath) {
      isSafeYouTubeChannelUrl = true;
      parsedChannelUrl = candidate;
    }
  } catch {}
  if (isSafeYouTubeChannelUrl && parsedChannelUrl) {
    try {
      // Fetch channel videos tab
      parsedChannelUrl.pathname = parsedChannelUrl.pathname.endsWith('/videos')
        ? parsedChannelUrl.pathname
        : `${parsedChannelUrl.pathname.replace(/\/$/, '')}/videos`;
      const targetUrl = parsedChannelUrl.toString();
      const res = await fetch(targetUrl, { headers: fetchHeaders, signal: AbortSignal.timeout(15000) });
      const html = await res.text();

      let apiKey = '';
      const apiKeyMatch = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/) || html.match(/innertubeApiKey":"([^"]+)"/);
      if (apiKeyMatch) apiKey = apiKeyMatch[1];

      const clientVersionMatch = html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/) || html.match(/clientVersion":"([^"]+)"/);
      const clientVersion = clientVersionMatch ? clientVersionMatch[1] : '2.20260820.08.00';

      let channelId = '';
      const channelIdMatch = html.match(/<meta itemprop="channelId" content="([^"]+)"/i) ||
                             html.match(/<link rel="alternate" type="application\/rss\+xml" title="RSS" href="https:\/\/www\.youtube\.com\/feeds\/videos\.xml\?channel_id=([^"]+)"/i) ||
                             html.match(/"channelId":"(UC[a-zA-Z0-9_-]{22})"/);

      if (channelIdMatch) {
        channelId = channelIdMatch[1];
      }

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
        const header = ytData.header?.c4TabbedHeaderRenderer || ytData.header?.pageHeaderRenderer;
        if (header?.title?.runs?.[0]?.text || header?.title?.simpleText) {
          channelTitle = cleanHtmlText(header.title.runs?.[0]?.text || header.title.simpleText);
        }
        if (header?.avatar?.thumbnails?.length > 0) {
          channelAvatar = header.avatar.thumbnails.slice(-1)[0].url;
        }
        if (header?.banner?.thumbnails?.length > 0) {
          channelBanner = header.banner.thumbnails.slice(-1)[0].url;
        }

        // Extract initial page of videos
        const initialVideos = extractVideosFromPayload(ytData, seenIds, channelTitle);
        videos.push(...initialVideos);

        // Paginate through all channel videos (up to 2500)
        const paginatedVideos = await paginateYouTubeContinuations(
          ytData,
          apiKey,
          clientVersion,
          fetchHeaders,
          seenIds,
          60,
          2500,
          channelTitle
        );
        videos.push(...paginatedVideos);
      }

      // If ytInitialData gave 0 videos, fallback to official channel RSS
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
        } catch (e) {}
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
          videos
        };
      }
    } catch (e: any) {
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
        fetchVideoDurationFromWatchPage(videoId, fetchHeaders)
      ]);
      
      let videoTitle = `Vídeo ${videoId}`;
      let authorName = 'YouTube';
      let thumbnail = `https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg`;

      if (oembedRes.ok) {
        const oembedData: any = await oembedRes.json();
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
        embedUrl: `https://www.youtube.com/embed/${videoId}`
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
        videos: [singleVideo]
      };
    } catch (e: any) {
      throw new Error(`Falha ao obter metadados do vídeo do YouTube: ${e.message}`);
    }
  }

  throw new Error('Não foi possível identificar o link do YouTube. Certifique-se de que o link é de uma Playlist, Canal ou Vídeo.');
}
