// server/youtube/parserHelpers.ts
// Pure, zero-network YouTube HTML/XML/JSON parsing helpers with strict unknown-based typing.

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

export type JsonRecord = Record<string, unknown>;

const DURATION_TEXT_REGEX = /^\d+(?::\d{1,2}){1,2}$/;
const PRIVATE_OR_DELETED_TITLES = new Set([
  '[vídeo privado]',
  '[vídeo excluído]',
  '[private video]',
  '[deleted video]',
]);

export function asRecord(value: unknown): JsonRecord | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as JsonRecord;
}

export function getPath(root: unknown, ...keys: (string | number)[]): unknown {
  let current: unknown = root;
  for (const key of keys) {
    if (typeof key === 'number') {
      if (!Array.isArray(current)) return undefined;
      current = current[key];
    } else {
      const rec = asRecord(current);
      if (!rec) return undefined;
      current = rec[key];
    }
  }
  return current;
}

export function getString(root: unknown, ...keys: (string | number)[]): string | undefined {
  const val = keys.length > 0 ? getPath(root, ...keys) : root;
  return typeof val === 'string' ? val : undefined;
}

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

export function formatSecondsToDuration(seconds: number): string {
  if (Number.isNaN(seconds) || seconds <= 0) return '00:00';
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  if (hrs > 0) {
    return `${hrs}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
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
    durationSeconds: totalSeconds,
  };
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

export function extractYouTubeVideoId(url: string): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  const match = trimmed.match(/(?:youtu\.be\/|youtube\.com\/(?:embed\/|v\/|watch\?v=|watch\?.+&v=|shorts\/))([a-zA-Z0-9_-]{11})/i);
  return match ? match[1] : null;
}

export function extractYouTubePlaylistId(url: string): string | null {
  if (!url) return null;
  const match = url.match(/[?&]list=([a-zA-Z0-9_-]+)/i);
  return match ? match[1] : null;
}

export function extractInnertubeConfig(html: string): { apiKey: string; clientVersion: string } {
  const apiKeyMatch = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/) || html.match(/innertubeApiKey":"([^"]+)"/);
  const clientVersionMatch = html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/) || html.match(/clientVersion":"([^"]+)"/);
  return {
    apiKey: apiKeyMatch ? apiKeyMatch[1] : '',
    clientVersion: clientVersionMatch ? clientVersionMatch[1] : '2.20260820.08.00',
  };
}

export function parseYouTubeRssXml(xml: string): {
  title?: string;
  author?: string;
  channelId?: string;
  videos: YouTubeVideoItem[];
} {
  const videos: YouTubeVideoItem[] = [];

  const feedTitleMatch = xml.match(/<title>([^<]+)<\/title>/i);
  const feedAuthorMatch = xml.match(/<author>\s*<name>([^<]+)<\/name>/i);
  const feedChannelIdMatch = xml.match(/<yt:channelId>([^<]+)<\/yt:channelId>/i);

  const entryRegex = /<entry>([\s\S]*?)<\/entry>/gi;
  let entryMatch: RegExpExecArray | null;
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
    const author = authorMatch
      ? cleanHtmlText(authorMatch[1])
      : feedAuthorMatch
        ? cleanHtmlText(feedAuthorMatch[1])
        : undefined;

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
      embedUrl: `https://www.youtube.com/embed/${videoId}`,
    });

    index++;
  }

  return {
    title: feedTitleMatch ? cleanHtmlText(feedTitleMatch[1]) : undefined,
    author: feedAuthorMatch ? cleanHtmlText(feedAuthorMatch[1]) : undefined,
    channelId: feedChannelIdMatch ? feedChannelIdMatch[1] : undefined,
    videos,
  };
}

export function extractYtInitialData(html: string): JsonRecord | null {
  try {
    const patterns = [
      /var ytInitialData = ({[\s\S]*?});<\/script>/,
      /window\["ytInitialData"\] = ({[\s\S]*?});<\/script>/,
      /ytInitialData = ({[\s\S]*?});/,
    ];
    for (const pat of patterns) {
      const match = html.match(pat);
      if (match && match[1]) {
        return asRecord(JSON.parse(match[1]));
      }
    }
  } catch (e) {
    console.warn('Failed to parse ytInitialData JSON:', e);
  }
  return null;
}

export function findObjectsWithKey(obj: unknown, key: string, results: unknown[] = []): unknown[] {
  if (!obj || typeof obj !== 'object') return results;
  if (Array.isArray(obj)) {
    for (const item of obj) {
      if (item && typeof item === 'object') {
        findObjectsWithKey(item, key, results);
      }
    }
    return results;
  }

  const rec = obj as JsonRecord;
  if (rec[key]) {
    results.push(rec[key]);
  }
  for (const k of Object.keys(rec)) {
    const child = rec[k];
    if (typeof child === 'object' && child !== null) {
      findObjectsWithKey(child, key, results);
    }
  }
  return results;
}

/**
 * Extracts the "Show unavailable videos" playlist browseEndpoint params (typically wgYCCAA=),
 * explicitly ignoring filter chips inside chipBarViewModel (e.g. Videos / Shorts chips).
 */
export function extractShowUnavailablePlaylistParams(ytData: unknown, playlistId: string): string | null {
  const root = asRecord(ytData);
  if (!root) return null;

  const targetBrowseId = `VL${playlistId}`;
  const candidates: string[] = [];

  const isUnavailableParams = (params: string): boolean => {
    try {
      return decodeURIComponent(params) === 'wgYCCAA=';
    } catch {
      return params === 'wgYCCAA=' || params === 'wgYCCAA%3D';
    }
  };

  const collect = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) collect(item);
      return;
    }

    const rec = node as JsonRecord;
    const browseId = getString(rec, 'browseEndpoint', 'browseId');
    const params = getPath(rec, 'browseEndpoint', 'params');
    if (browseId === targetBrowseId && params) {
      candidates.push(String(params));
    }

    for (const k of Object.keys(rec)) {
      if (k === 'chipBarViewModel' || k === 'chipViewModel') continue;
      const child = rec[k];
      if (typeof child === 'object' && child !== null) {
        collect(child);
      }
    }
  };

  if (root.sidebar) collect(root.sidebar);
  if (root.header) collect(root.header);

  const exactHeaderMatch = candidates.find(isUnavailableParams);
  if (exactHeaderMatch) return exactHeaderMatch;
  if (candidates.length > 0) return candidates[0];

  candidates.length = 0;
  collect(root);
  return candidates.find(isUnavailableParams) || null;
}

function parseCandidateDurationText(candidate: unknown): { duration: string; durationSeconds: number } | null {
  const rawText = typeof candidate === 'string' ? candidate.trim() : '';
  if (!DURATION_TEXT_REGEX.test(rawText)) return null;
  const durationSeconds = parseDurationStringToSeconds(rawText);
  return durationSeconds > 0 ? { duration: rawText, durationSeconds } : null;
}

function extractDurationFromLockup(lockup: unknown): { duration: string; durationSeconds: number } {
  const badgeViewModels = findObjectsWithKey(lockup, 'thumbnailBadgeViewModel');
  for (const badge of badgeViewModels) {
    const parsed = parseCandidateDurationText(getString(badge, 'text'));
    if (parsed) return parsed;
    const labelParsed = parseDurationFromAccessibilityLabel(
      getString(badge, 'rendererContext', 'accessibilityContext', 'label'),
    );
    if (labelParsed) return labelParsed;
  }

  const legacyOverlays = findObjectsWithKey(lockup, 'thumbnailOverlayBadgeViewModel');
  for (const overlay of legacyOverlays) {
    const badges = getPath(overlay, 'thumbnailBadges');
    if (!Array.isArray(badges)) continue;
    for (const tb of badges) {
      const parsed = parseCandidateDurationText(getString(tb, 'thumbnailBadgeViewModel', 'text'));
      if (parsed) return parsed;
    }
  }

  const timeRenderers = findObjectsWithKey(lockup, 'thumbnailOverlayTimeStatusRenderer');
  for (const tr of timeRenderers) {
    const candidate = getString(tr, 'text', 'simpleText') || getString(tr, 'text', 'runs', 0, 'text') || '';
    const parsed = parseCandidateDurationText(candidate);
    if (parsed) return parsed;
  }

  const lengthSec = Number(getPath(lockup, 'lengthSeconds'));
  if (Number.isFinite(lengthSec) && lengthSec > 0) {
    return {
      duration: formatSecondsToDuration(lengthSec),
      durationSeconds: Math.floor(lengthSec),
    };
  }

  const lockupLabel = parseDurationFromAccessibilityLabel(
    getString(lockup, 'rendererContext', 'accessibilityContext', 'label'),
  );
  if (lockupLabel) return lockupLabel;

  return { duration: '00:00', durationSeconds: 0 };
}

function extractDurationFromRenderer(vr: unknown): { duration: string; durationSeconds: number } {
  const overlays = getPath(vr, 'thumbnailOverlays');
  const overlayRenderer = Array.isArray(overlays)
    ? overlays.find(o => Boolean(getPath(o, 'thumbnailOverlayTimeStatusRenderer')))
    : undefined;
  const overlayText = getPath(overlayRenderer, 'thumbnailOverlayTimeStatusRenderer', 'text');

  const rawCandidates = [
    getString(overlayText, 'simpleText'),
    getString(overlayText, 'runs', 0, 'text'),
    getString(vr, 'lengthText', 'simpleText'),
    getString(vr, 'lengthText', 'runs', 0, 'text'),
  ];

  for (const candidate of rawCandidates) {
    const parsed = parseCandidateDurationText(candidate);
    if (parsed) return parsed;
  }

  const lengthSec = Number(getPath(vr, 'lengthSeconds'));
  if (Number.isFinite(lengthSec) && lengthSec > 0) {
    return {
      duration: formatSecondsToDuration(lengthSec),
      durationSeconds: Math.floor(lengthSec),
    };
  }

  const labelParsed =
    parseDurationFromAccessibilityLabel(getString(vr, 'lengthText', 'accessibility', 'accessibilityData', 'label')) ||
    parseDurationFromAccessibilityLabel(getString(vr, 'title', 'accessibility', 'accessibilityData', 'label'));
  if (labelParsed) return labelParsed;

  return { duration: '00:00', durationSeconds: 0 };
}

export function extractVideosFromPayload(
  payload: unknown,
  seenIds: Set<string>,
  defaultAuthor?: string,
  listId?: string,
): YouTubeVideoItem[] {
  const newVideos: YouTubeVideoItem[] = [];

  // 1. Modern lockupViewModel (YouTube 2024-2026 UI)
  const lockups = findObjectsWithKey(payload, 'lockupViewModel');
  for (const l of lockups) {
    const vid =
      getString(l, 'contentId') ||
      getString(l, 'rendererContext', 'commandContext', 'onTap', 'innertubeCommand', 'watchEndpoint', 'videoId');
    if (!vid || seenIds.has(vid)) continue;

    const contentType = getString(l, 'contentType');
    if (contentType && contentType !== 'LOCKUP_CONTENT_TYPE_VIDEO' && contentType !== 'LOCKUP_CONTENT_TYPE_SHORTS') {
      continue;
    }

    const rawTitle =
      getString(l, 'metadata', 'lockupMetadataViewModel', 'title', 'content') ||
      getString(l, 'accessibilityContext', 'label');
    if (!rawTitle || !rawTitle.trim()) continue;

    const title = cleanHtmlText(rawTitle);
    if (PRIVATE_OR_DELETED_TITLES.has(title.toLowerCase())) continue;

    const thumbSources = getPath(l, 'contentImage', 'thumbnailViewModel', 'image', 'sources');
    const lastThumb = Array.isArray(thumbSources) && thumbSources.length > 0
      ? getString(thumbSources[thumbSources.length - 1], 'url')
      : undefined;
    const thumb = lastThumb || `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`;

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
      embedUrl: `https://www.youtube.com/embed/${vid}`,
    });
  }

  // 2-5. Classic YouTube renderers
  const classicRendererKeys = ['videoRenderer', 'gridVideoRenderer', 'playlistVideoRenderer', 'compactVideoRenderer'];
  for (const rendererKey of classicRendererKeys) {
    const renderers = findObjectsWithKey(payload, rendererKey);
    for (const vr of renderers) {
      const vid = getString(vr, 'videoId');
      if (!vid || seenIds.has(vid)) continue;

      const title =
        getString(vr, 'title', 'runs', 0, 'text') ||
        getString(vr, 'title', 'simpleText') ||
        'Vídeo';
      const { duration, durationSeconds } = extractDurationFromRenderer(vr);
      const thumbs = getPath(vr, 'thumbnail', 'thumbnails');
      const thumb = (Array.isArray(thumbs) && thumbs.length > 0 ? getString(thumbs[thumbs.length - 1], 'url') : undefined) ||
        `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`;
      const author =
        getString(vr, 'shortBylineText', 'runs', 0, 'text') ||
        getString(vr, 'ownerText', 'runs', 0, 'text') ||
        defaultAuthor;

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
        embedUrl: `https://www.youtube.com/embed/${vid}`,
      });
    }
  }

  return newVideos;
}

export function extractContinuationToken(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;

  const commands = findObjectsWithKey(payload, 'continuationCommand');
  for (const cmd of commands) {
    const directToken = getString(cmd, 'token');
    if (directToken && directToken.length > 20) return directToken;
    const nestedToken = getString(cmd, 'continuationCommand', 'token');
    if (nestedToken && nestedToken.length > 20) return nestedToken;
  }

  const endpoints = findObjectsWithKey(payload, 'continuationEndpoint');
  for (const ep of endpoints) {
    const token = getString(ep, 'continuationCommand', 'token');
    if (token && token.length > 20) return token;
  }

  const actionItems = findObjectsWithKey(payload, 'continuationItems');
  for (const items of actionItems) {
    if (!Array.isArray(items)) continue;
    for (const item of items) {
      const cmd = getPath(item, 'continuationItemRenderer') || getPath(item, 'continuationItemViewModel');
      if (cmd) {
        const t = extractContinuationToken(cmd);
        if (t) return t;
      }
    }
  }

  const tokenProps = findObjectsWithKey(payload, 'token');
  for (const t of tokenProps) {
    if (typeof t === 'string' && t.length > 20 && (t.startsWith('4qm') || t.includes('%3D') || t.includes('='))) {
      return t;
    }
  }

  return null;
}
