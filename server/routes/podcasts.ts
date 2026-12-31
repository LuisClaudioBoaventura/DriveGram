import fs from 'fs';
import path from 'path';
import type express from 'express';
import type { db as dbInstance } from '../database.js';
import type { telegramService as telegramServiceInstance } from '../telegram.js';
import type { ServerUploadProgress } from '../index.js';
import type { AudioShow, AudioTrack } from '../../src/types/index.js';
import { persistBufferToHash, HASH_COVER_URL_PREFIX } from '../coversStore.js';
import { safeFetch } from '../utils/security.js';
import { getErrorMessage } from '../utils/errors.js';

interface ITunesSearchItem {
  collectionId?: number;
  trackId?: number;
  collectionName?: string;
  trackName?: string;
  artistName?: string;
  artworkUrl600?: string;
  artworkUrl100?: string;
  artworkUrl60?: string;
  primaryGenreName?: string;
  feedUrl?: string;
  trackCount?: number;
  releaseDate?: string;
  country?: string;
}

interface ITunesSearchResponse {
  results?: ITunesSearchItem[];
}

interface ITunesEpisodeItem {
  trackId?: number;
  trackName?: string;
  trackNumber?: number;
  trackTimeMillis?: number;
  episodeUrl?: string;
  previewUrl?: string;
  releaseDate?: string;
  description?: string;
  shortDescription?: string;
  artworkUrl600?: string;
  artworkUrl160?: string;
  artworkUrl60?: string;
}

interface ITunesLookupResponse {
  results?: ITunesEpisodeItem[];
}

export interface PodcastsRouteDeps {
  db: typeof dbInstance;
  telegramService: typeof telegramServiceInstance;
  activeUploadsMap: Map<string, ServerUploadProgress>;
  uploadsDir: string;
}

export function registerPodcastsRoutes(
  app: express.Express,
  { db, telegramService, activeUploadsMap, uploadsDir }: PodcastsRouteDeps
): void {
  // ---------------- MÚSICAS & PODCASTS ----------------
  app.get('/api/audio-shows', (_req, res) => {
    res.json(db.getAudioShows());
  });

  app.get('/api/audio-shows/:id', (req, res) => {
    const show = db.getAudioShowById(req.params.id);
    if (!show) return res.status(404).json({ error: 'Álbum/Podcast não encontrado' });
    res.json(show);
  });


  // ---------------- UTILITÁRIO DE CONVERSÃO DE CAPAS DE PODCASTS PARA BASE64 NO JSON ----------------
  const imageBase64Cache = new Map<string, string>();
  const MAX_IMAGE_BASE64_CACHE_ENTRIES = 100;

  async function convertImageUrlToBase64(url?: string, timeoutMs = 8000): Promise<string | undefined> {
    if (!url || typeof url !== 'string') return undefined;
    const trimmed = url.trim();
    if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://')) {
      return trimmed; // Já está em formato Base64 ou local
    }

    if (imageBase64Cache.has(trimmed)) {
      return imageBase64Cache.get(trimmed);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      let fetchUrl = trimmed;
      // Otimiza URLs da Apple/iTunes para resolução adequada e tamanho leve no JSON (~25KB)
      if (fetchUrl.includes('mzstatic.com') || fetchUrl.includes('itunes.apple.com')) {
        fetchUrl = fetchUrl.replace(/\/\d+x\d+bb\./, '/300x300bb.');
      }

      const resp = await safeFetch(fetchUrl, {
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) DriveGram/1.0',
          'Accept': 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8'
        }
      });

      if (!resp.ok) {
        return trimmed;
      }

      const contentType = resp.headers.get('content-type') || 'image/jpeg';
      const mime = contentType.split(';')[0].trim();
      const arrayBuffer = await resp.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);

      // Evita armazenar payloads gigantes (> 3MB)
      if (buffer.length > 3 * 1024 * 1024) {
        return trimmed;
      }

      // Grava diretamente no store deduplicado por SHA-1 (Opção 3: zero Base64 no JSON)
      const persisted = persistBufferToHash(uploadsDir, buffer, mime);
      const resultRef = persisted ? persisted.url : `data:${mime};base64,${buffer.toString('base64')}`;
      if (imageBase64Cache.size >= MAX_IMAGE_BASE64_CACHE_ENTRIES) {
        const oldestKey = imageBase64Cache.keys().next().value;
        if (oldestKey !== undefined) imageBase64Cache.delete(oldestKey);
      }
      imageBase64Cache.set(trimmed, resultRef);
      return resultRef;
    } catch {
      return trimmed;
    } finally {
      clearTimeout(timer);
    }
  }

  async function convertEpisodeCoversToBase64(episodes: AudioTrack[], defaultCoverUrl?: string): Promise<AudioTrack[]> {
    if (!episodes || !Array.isArray(episodes)) return [];
    // Converte a capa principal do podcast (que será herdada por todos os episódios que não possuem capa própria)
    if (defaultCoverUrl) {
      await convertImageUrlToBase64(defaultCoverUrl);
    }
    
    // Limita a conversão para no máximo 30 episódios mais recentes se possuírem capa individual diferente
    const maxIndividualCovers = 30;
    let individualConvertedCount = 0;

    const result: AudioTrack[] = [];
    for (let i = 0; i < episodes.length; i++) {
      const ep = episodes[i];
      // Se o episódio tiver uma capa individual específica DIFERENTE da capa do show
      if (ep.coverImage && ep.coverImage !== defaultCoverUrl && individualConvertedCount < maxIndividualCovers) {
        const base64 = await convertImageUrlToBase64(ep.coverImage);
        if (base64 && (base64.startsWith('data:image') || base64.startsWith(HASH_COVER_URL_PREFIX))) {
          individualConvertedCount++;
          result.push({ ...ep, coverImage: base64 });
          continue;
        }
      }
      // Se não tem capa individual específica, deixa sem campo para herdar show.coverImage (Base64) sem duplicar megabytes
      result.push({
        ...ep,
        coverImage: ep.coverImage && ep.coverImage !== defaultCoverUrl ? ep.coverImage : undefined
      });
    }

    return result;
  }

  app.post('/api/audio-shows', async (req, res) => {
    let data = req.body;
    if (data && data.showType === 'podcast' && Array.isArray(data.tracks)) {
      data.tracks = await convertEpisodeCoversToBase64(data.tracks, data.coverImage);
      if (data.coverImage) data.coverImage = await convertImageUrlToBase64(data.coverImage);
    }
    const show = db.saveAudioShow(data);
    res.status(201).json(show);
  });

  app.post('/api/audio-shows/from-folder', (req, res) => {
    try {
      const { folderId, title, artist, host, showType, category, genre, description, coverImage } = req.body;
      if (!folderId) return res.status(400).json({ error: 'folderId é obrigatório' });

      const folder = db.getFolderById(folderId);
      if (!folder) return res.status(404).json({ error: 'Pasta não encontrada' });

      const newShow = db.saveAudioShow({
        title: title || folder.name.replace(/^[🎧🎵🎙️📻\s]+/, '').trim(),
        artist,
        host,
        showType: showType || 'music_album',
        category: category || 'Álbuns de Música',
        genre,
        description: description || folder.description || '',
        coverImage: coverImage || 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=800&auto=format&fit=crop&q=60',
        folderId,
        tracks: []
      });

      res.status(201).json(newShow);
    } catch (e: unknown) {
      console.error('Error creating audio show from folder:', e);
      res.status(500).json({ error: getErrorMessage(e, 'Erro ao criar álbum/podcast da pasta') });
    }
  });

  app.post('/api/audio-shows/sync-root', (_req, res) => {
    try {
      const result = db.syncAudioShowsFromRootFolder();
      res.json(result);
    } catch (e: unknown) {
      console.error('Error syncing audio shows from root folder:', e);
      res.status(500).json({ error: getErrorMessage(e, 'Erro ao sincronizar músicas e álbuns do Drive') });
    }
  });

  app.put('/api/audio-shows/:id', async (req, res) => {
    let data = req.body;
    if (data && data.showType === 'podcast' && Array.isArray(data.tracks)) {
      data.tracks = await convertEpisodeCoversToBase64(data.tracks, data.coverImage);
      if (data.coverImage) data.coverImage = await convertImageUrlToBase64(data.coverImage);
    }
    const updated = db.saveAudioShow({ ...data, id: req.params.id });
    res.json(updated);
  });

  app.delete('/api/audio-shows/:id', (req, res) => {
    db.deleteAudioShow(req.params.id);
    res.status(204).end();
  });

  // ---------------- BUSCA & IMPORTAÇÃO DE PODCASTS (ITUNES / APPLE PODCASTS) ----------------
  app.get('/api/podcasts/search', async (req, res) => {
    try {
      const query = req.query.q as string;
      if (!query || !query.trim()) {
        return res.status(400).json({ error: 'Termo de busca é obrigatório' });
      }

      const searchUrl = new URL('https://itunes.apple.com/search');
      searchUrl.searchParams.set('term', query.trim());
      searchUrl.searchParams.set('media', 'podcast');
      searchUrl.searchParams.set('entity', 'podcast');
      searchUrl.searchParams.set('limit', '30');

      const response = await fetch(searchUrl.toString());
      const data = (await response.json()) as ITunesSearchResponse;

      const results = (data.results || []).map((item) => ({
        id: String(item.collectionId || item.trackId),
        title: item.collectionName || item.trackName,
        artist: item.artistName,
        host: item.artistName,
        coverImage: item.artworkUrl600 || item.artworkUrl100 || item.artworkUrl60,
        genre: item.primaryGenreName,
        category: item.primaryGenreName || 'Podcasts',
        feedUrl: item.feedUrl,
        trackCount: item.trackCount || 0,
        releaseDate: item.releaseDate,
        country: item.country
      }));

      res.json({ results });
    } catch (error: unknown) {
      console.error('Error searching podcasts from iTunes:', error);
      res.status(500).json({ error: getErrorMessage(error, 'Erro ao buscar podcasts') });
    }
  });

  app.get('/api/podcasts/episodes', async (req, res) => {
    try {
      const podcastId = req.query.id as string;
      if (!podcastId) {
        return res.status(400).json({ error: 'ID do podcast é obrigatório' });
      }

      const lookupUrl = new URL('https://itunes.apple.com/lookup');
      lookupUrl.searchParams.set('id', podcastId);
      lookupUrl.searchParams.set('entity', 'podcastEpisode');
      lookupUrl.searchParams.set('limit', '50');

      const response = await fetch(lookupUrl.toString());
      const data = (await response.json()) as ITunesLookupResponse;

      if (data.results && data.results.length > 1) {
        const totalEps = data.results.length - 1;
        const episodes = data.results.slice(1).map((ep, index) => {
          const durationSeconds = ep.trackTimeMillis ? Math.round(ep.trackTimeMillis / 1000) : 0;
          const mins = Math.floor(durationSeconds / 60);
          const secs = durationSeconds % 60;
          const durationStr = durationSeconds > 0 ? `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}` : '45:00';
          const epNum = ep.trackNumber || (totalEps - index);

          return {
            id: `ep-${ep.trackId || Date.now() + '-' + index}`,
            title: ep.trackName || `Episódio ${epNum}`,
            duration: durationStr,
            durationSeconds,
            audioUrl: ep.episodeUrl || ep.previewUrl,
            order: epNum,
            trackNumber: epNum,
            releaseDate: ep.releaseDate,
            description: ep.description || ep.shortDescription || '',
            coverImage: ep.artworkUrl600 || ep.artworkUrl160 || ep.artworkUrl60 || undefined
          };
        });

        return res.json({ episodes });
      }

      res.json({ episodes: [] });
    } catch (error: unknown) {
      console.error('Error fetching podcast episodes:', error);
      res.status(500).json({ error: getErrorMessage(error, 'Erro ao buscar episódios do podcast') });
    }
  });

  function decodeXmlEntities(text: string): string {
    if (!text) return '';
    return text
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gi, '$1')
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&#0*39;/g, "'")
      .replace(/&apos;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&#(\d+);/g, (_, dec) => {
        const code = parseInt(dec, 10);
        return !isNaN(code) ? String.fromCharCode(code) : '';
      })
      .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
        const code = parseInt(hex, 16);
        return !isNaN(code) ? String.fromCharCode(code) : '';
      })
      .trim();
  }

  function parsePodcastRssXml(xmlText: string) {
    const getTag = (xml: string, tag: string): string => {
      const match = xml.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'));
      if (!match) return '';
      return decodeXmlEntities(match[1]);
    };

    const getAttr = (xml: string, tag: string, attr: string): string => {
      const match = xml.match(new RegExp(`<${tag}[^>]*\\b${attr}=["']([^"']+)["'][^>]*>`, 'i'));
      return match ? decodeXmlEntities(match[1]) : '';
    };

    const channelMatch = xmlText.match(/<channel[^>]*>([\s\S]*?)<\/channel>/i);
    const channelXml = channelMatch ? channelMatch[1] : xmlText;

    const title = getTag(channelXml, 'title') || 'Podcast Importado via RSS';
    const author = getTag(channelXml, 'itunes:author') || getTag(channelXml, 'author') || getTag(channelXml, 'dc:creator') || '';
    const description = getTag(channelXml, 'description') || getTag(channelXml, 'itunes:summary') || '';
    
    let coverImage = getAttr(channelXml, 'itunes:image', 'href');
    if (!coverImage) {
      const imageBlock = channelXml.match(/<image[^>]*>([\s\S]*?)<\/image>/i);
      if (imageBlock) {
        coverImage = getTag(imageBlock[1], 'url');
      }
    }
    if (!coverImage) {
      coverImage = 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=800&auto=format&fit=crop&q=60';
    }

    const category = getAttr(channelXml, 'itunes:category', 'text') || 'Podcasts';

    const itemMatches = [...channelXml.matchAll(/<item[^>]*>([\s\S]*?)<\/item>/gi)];
    const episodes: AudioTrack[] = [];

    itemMatches.forEach((match, index) => {
      const itemXml = match[1];
      const itunesEpRaw = getTag(itemXml, 'itunes:episode');
      const parsedItunesEp = itunesEpRaw ? parseInt(itunesEpRaw, 10) : NaN;
      const chronologicalEpNum = itemMatches.length - index;
      const epNum = (!isNaN(parsedItunesEp) && parsedItunesEp > 0) ? parsedItunesEp : chronologicalEpNum;
      const epTitle = getTag(itemXml, 'title') || `Episódio ${epNum}`;
      const epAudio = getAttr(itemXml, 'enclosure', 'url') || getAttr(itemXml, 'media:content', 'url');
      
      if (!epAudio) return;

      const epDurationRaw = getTag(itemXml, 'itunes:duration');
      let durationSeconds = 0;
      let durationStr = '45:00';

      if (epDurationRaw) {
        if (epDurationRaw.includes(':')) {
          const parts = epDurationRaw.split(':').map(Number);
          if (parts.length === 3) {
            durationSeconds = parts[0] * 3600 + parts[1] * 60 + parts[2];
            durationStr = `${parts[1].toString().padStart(2, '0')}:${parts[2].toString().padStart(2, '0')}`;
          } else if (parts.length === 2) {
            durationSeconds = parts[0] * 60 + parts[1];
            durationStr = `${parts[0].toString().padStart(2, '0')}:${parts[1].toString().padStart(2, '0')}`;
          }
        } else {
          const parsed = parseInt(epDurationRaw, 10);
          if (!isNaN(parsed) && parsed > 0) {
            durationSeconds = parsed;
            const mins = Math.floor(parsed / 60);
            const secs = parsed % 60;
            durationStr = `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
          }
        }
      }

      const uniqueId = `ep-${index + 1}-${Date.now().toString(36)}-${Math.random().toString(36).substring(2, 6)}`;

      episodes.push({
        id: uniqueId,
        title: epTitle,
        artist: author || undefined,
        duration: durationStr,
        durationSeconds,
        audioUrl: epAudio,
        order: epNum,
        trackNumber: epNum,
        releaseDate: getTag(itemXml, 'pubDate'),
        description: getTag(itemXml, 'description') || getTag(itemXml, 'itunes:summary') || '',
        coverImage: getAttr(itemXml, 'itunes:image', 'href') || getAttr(itemXml, 'media:thumbnail', 'url') || undefined
      });
    });

    return {
      title,
      artist: author,
      host: author,
      description,
      coverImage,
      category,
      genre: category,
      trackCount: episodes.length,
      episodes
    };
  }

  const handleParseRssRequest = async (url: string, res: express.Response) => {
    if (!url || !url.trim()) {
      return res.status(400).json({ error: 'URL do Feed RSS é obrigatória' });
    }

    const response = await safeFetch(url.trim(), {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) DriveGramPodcastClient/1.0',
        'Accept': 'application/rss+xml, application/xml, text/xml, */*'
      },
      signal: AbortSignal.timeout(15000)
    });

    if (!response.ok) {
      return res.status(400).json({ error: `Erro ao baixar Feed RSS (HTTP ${response.status})` });
    }

    const xmlText = await response.text();
    const parsed = parsePodcastRssXml(xmlText);

    res.json({
      podcast: {
        id: `rss-${Date.now()}`,
        title: parsed.title,
        artist: parsed.artist,
        host: parsed.host,
        coverImage: parsed.coverImage,
        genre: parsed.genre,
        category: parsed.category,
        description: parsed.description,
        feedUrl: url.trim(),
        trackCount: parsed.trackCount
      },
      episodes: parsed.episodes
    });
  };

  app.get('/api/podcasts/parse-rss', async (req, res) => {
    try {
      const url = req.query.url as string;
      await handleParseRssRequest(url, res);
    } catch (error: unknown) {
      console.error('Error parsing podcast RSS feed (GET):', error);
      res.status(500).json({ error: getErrorMessage(error, 'Erro ao processar Feed RSS do podcast') });
    }
  });

  app.post('/api/podcasts/parse-rss', async (req, res) => {
    try {
      const url = (req.body?.url || req.query?.url) as string;
      await handleParseRssRequest(url, res);
    } catch (error: unknown) {
      console.error('Error parsing podcast RSS feed (POST):', error);
      res.status(500).json({ error: getErrorMessage(error, 'Erro ao processar Feed RSS do podcast') });
    }
  });

  // ---------------- IMPORTAÇÃO DE PODCASTS ----------------
  app.post('/api/audio-shows/import-podcast', async (req, res) => {
    try {
      const {
        podcastId,
        title,
        artist,
        host,
        category,
        genre,
        description,
        coverImage,
        feedUrl,
        folderId,
        episodes: initialEpisodes
      } = req.body;

      if (!title || !title.trim()) {
        return res.status(400).json({ error: 'Título do podcast é obrigatório' });
      }

      let episodes: AudioTrack[] = Array.isArray(initialEpisodes) ? (initialEpisodes as AudioTrack[]) : [];

      // Strictly parse only from feedUrl if available
      if (episodes.length === 0 && feedUrl) {
        try {
          const feedRes = await safeFetch(feedUrl, {
            headers: {
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) DriveGramPodcastClient/1.0',
              'Accept': 'application/rss+xml, application/xml, text/xml, */*'
            },
            signal: AbortSignal.timeout(15000)
          });
          if (feedRes.ok) {
            const xmlText = await feedRes.text();
            const parsed = parsePodcastRssXml(xmlText);
            if (parsed.episodes && parsed.episodes.length > 0) {
              episodes = parsed.episodes;
            }
          }
        } catch (e) {
          console.warn('Could not fetch RSS feed episodes for import:', e);
        }
      }

      let finalFolderId = folderId;
      if (!finalFolderId) {
        const podcastFolder = db.getOrCreatePodcastFolder({
          id: '',
          title: title.trim(),
          showType: 'podcast',
          tracks: [],
          createdAt: '',
          updatedAt: ''
        });
        finalFolderId = podcastFolder.id;
      }

      // Converte as capas de cada episódio e a capa principal para Base64 no JSON
      const finalShowCover = coverImage ? (await convertImageUrlToBase64(coverImage)) : coverImage;
      const episodesWithBase64Covers = await convertEpisodeCoversToBase64(episodes, finalShowCover || coverImage);

      const newShow = db.saveAudioShow({
        title: title.trim(),
        artist: artist || host,
        host: host || artist,
        showType: 'podcast',
        category: category || 'Podcasts',
        genre: genre || 'Podcast',
        description: description || '',
        coverImage: finalShowCover || 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=800&auto=format&fit=crop&q=60',
        folderId: finalFolderId,
        feedUrl: feedUrl || undefined,
        podcastId: podcastId ? String(podcastId) : undefined,
        lastSyncedAt: new Date().toISOString(),
        tracks: episodesWithBase64Covers
      });

      res.status(201).json(newShow);
    } catch (error: unknown) {
      console.error('Error importing podcast:', error);
      res.status(500).json({ error: getErrorMessage(error, 'Erro ao importar podcast') });
    }
  });

  // ---------------- ATUALIZAÇÃO AUTOMÁTICA DE PODCASTS (ESTRITAMENTE DENTRO DO RSS) ----------------
  async function refreshSinglePodcastInternal(show: AudioShow): Promise<{ show: AudioShow; newEpisodesCount: number }> {
    if (show.showType !== 'podcast') return { show, newEpisodesCount: 0 };

    const beforeShowSnapshot = JSON.stringify({ ...show, lastSyncedAt: undefined });
    let fetchedEpisodes: AudioTrack[] = [];
    const feedUrlToUse = show.feedUrl;

    // STRICT RULE: Only fetch episodes from the podcast's own RSS feedUrl
    if (feedUrlToUse) {
      try {
        const feedRes = await fetch(feedUrlToUse, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) DriveGramPodcastClient/1.0',
            'Accept': 'application/rss+xml, application/xml, text/xml, */*'
          }
        });
        if (feedRes.ok) {
          const xml = await feedRes.text();
          const parsed = parsePodcastRssXml(xml);
          if (parsed.episodes && parsed.episodes.length > 0) {
            fetchedEpisodes = parsed.episodes;
            if (parsed.coverImage && (!show.coverImage || show.coverImage.includes('unsplash'))) {
              show.coverImage = parsed.coverImage;
            }
            if (parsed.description && !show.description) {
              show.description = parsed.description;
            }
          }
        }
      } catch (e) {
        console.warn(`[AutoSync] RSS fetch failed for podcast "${show.title}":`, e);
      }
    }

    if (fetchedEpisodes.length === 0) {
      show.lastSyncedAt = new Date().toISOString();
      if (JSON.stringify({ ...show, lastSyncedAt: undefined }) === beforeShowSnapshot) {
        return { show, newEpisodesCount: 0 };
      }
      return { show: db.saveAudioShow(show), newEpisodesCount: 0 };
    }

    // Merge new episodes with existing tracks without losing saved metadata/completion/telegram backups
    const existingTracks = show.tracks || [];
    const existingTrackKeys = new Set(
      existingTracks.map((t) => (t.audioUrl || t.title.toLowerCase().trim()))
    );

    let newEpisodesCount = 0;
    const newTracksToAdd: AudioTrack[] = [];

    for (const ep of fetchedEpisodes) {
      const key = (ep.audioUrl || ep.title.toLowerCase().trim());
      if (!existingTrackKeys.has(key)) {
        newTracksToAdd.push({
          id: ep.id || `ep-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
          title: ep.title,
          artist: ep.artist || show.artist || show.host,
          duration: ep.duration,
          durationSeconds: ep.durationSeconds,
          audioUrl: ep.audioUrl,
          order: 0,
          trackNumber: 0,
          releaseDate: ep.releaseDate,
          description: ep.description,
          coverImage: ep.coverImage || undefined
        });
        existingTrackKeys.add(key);
        newEpisodesCount++;
      } else {
        // Update releaseDate or duration if it was missing in existing track
        const existing = existingTracks.find((t) => (t.audioUrl && t.audioUrl === ep.audioUrl) || t.title.toLowerCase().trim() === ep.title.toLowerCase().trim());
        if (existing) {
          if (!existing.releaseDate && ep.releaseDate) existing.releaseDate = ep.releaseDate;
          if (!existing.duration && ep.duration) existing.duration = ep.duration;
          if (!existing.durationSeconds && ep.durationSeconds) existing.durationSeconds = ep.durationSeconds;
          if (!existing.coverImage && ep.coverImage) {
            existing.coverImage = ep.coverImage;
          }
        }
      }
    }

    // Converte as capas das novas faixas para Base64 no JSON
    if (newTracksToAdd.length > 0) {
      const convertedNewTracks = await convertEpisodeCoversToBase64(newTracksToAdd, show.coverImage);
      for (let i = 0; i < newTracksToAdd.length; i++) {
        newTracksToAdd[i].coverImage = convertedNewTracks[i]?.coverImage || newTracksToAdd[i].coverImage;
      }
    }

    // Combine and strictly deduplicate tracks
    const finalTracks: AudioTrack[] = [];
    const finalSeenKeys = new Set<string>();

    for (const t of [...newTracksToAdd, ...existingTracks]) {
      if (!t || !t.title) continue;
      const cleanTitle = t.title.toLowerCase().replace(/[/\\?%*:|"<>_.\-\s]/g, '').trim();
      const key = t.audioUrl ? t.audioUrl.trim().toLowerCase() : cleanTitle;
      if (!finalSeenKeys.has(key) && (!cleanTitle || !finalSeenKeys.has(cleanTitle))) {
        finalSeenKeys.add(key);
        if (cleanTitle) finalSeenKeys.add(cleanTitle);
        finalTracks.push(t);
      }
    }

    show.tracks = finalTracks.map((t, idx) => ({
      ...t,
      order: finalTracks.length - idx,
      trackNumber: finalTracks.length - idx
    }));

    show.lastSyncedAt = new Date().toISOString();
    const afterShowSnapshot = JSON.stringify({ ...show, lastSyncedAt: undefined });
    if (newEpisodesCount === 0 && afterShowSnapshot === beforeShowSnapshot) {
      return { show, newEpisodesCount: 0 };
    }
    const savedShow = db.saveAudioShow(show);

    return { show: savedShow, newEpisodesCount };
  }

  app.post(['/api/podcasts/refresh-all', '/api/audio-shows/refresh-all'], async (_req, res) => {
    try {
      const shows = db.getAudioShows().filter((s) => s.showType === 'podcast');
      let totalNewEpisodes = 0;
      const updatedShows: AudioShow[] = [];

      for (const show of shows) {
        try {
          const result = await refreshSinglePodcastInternal(show);
          totalNewEpisodes += result.newEpisodesCount;
          updatedShows.push(result.show);
        } catch (err) {
          console.warn(`[AutoSync] Could not refresh podcast "${show.title}":`, err);
          updatedShows.push(show);
        }
      }

      res.json({
        success: true,
        refreshedCount: shows.length,
        totalNewEpisodes,
        updatedShows: db.getAudioShows(),
        lastSyncedAt: new Date().toISOString()
      });
    } catch (error: unknown) {
      console.error('Error refreshing podcasts:', error);
      res.status(500).json({ error: getErrorMessage(error, 'Erro ao sincronizar podcasts') });
    }
  });

  app.post(['/api/podcasts/:id/refresh', '/api/audio-shows/:id/refresh'], async (req, res) => {
    try {
      let show = db.getAudioShowById(req.params.id);
      if (!show) {
        const allShows = db.getAudioShows();
        show = allShows.find((s) => s.id === req.params.id || s.title?.toLowerCase().trim() === req.params.id.toLowerCase().trim() || s.podcastId === req.params.id);
      }
      if (!show) {
        return res.status(404).json({ error: 'Podcast não encontrado' });
      }
      const result = await refreshSinglePodcastInternal(show);
      res.json({
        success: true,
        show: result.show,
        newEpisodesCount: result.newEpisodesCount,
        lastSyncedAt: new Date().toISOString()
      });
    } catch (error: unknown) {
      console.error('Error refreshing single podcast:', error);
      res.status(500).json({ error: getErrorMessage(error, 'Erro ao sincronizar podcast') });
    }
  });

  // Run auto-repair on startup after 2 seconds to restore any missing podcast episodes
  setTimeout(async () => {
    try {
      const shows = db.getAudioShows().filter((s) => s.showType === 'podcast');
      for (const show of shows) {
        if (!show.tracks || show.tracks.length <= 1 || !show.tracks.some((t) => t.audioUrl)) {
          console.log(`[AutoRepair] Restoring full episode list for podcast "${show.title}"...`);
          await refreshSinglePodcastInternal(show).catch(() => {});
        }
      }
    } catch (err) {
      console.warn('[AutoRepair] Error restoring podcast episodes:', err);
    }
  }, 2000);

  // Periodic Automatic Background Refresh (Runs every 2 hours)
  setInterval(async () => {
    try {
      const shows = db.getAudioShows().filter((s) => s.showType === 'podcast');
      if (shows.length > 0) {
        console.log(`[AutoSync] Background checking ${shows.length} podcasts for new episodes...`);
        for (const show of shows) {
          await refreshSinglePodcastInternal(show).catch(() => {});
        }
      }
    } catch (bgErr) {
      console.warn('[AutoSync] Background update error:', bgErr);
    }
  }, 1000 * 60 * 60 * 2);

  // Helper to download remote audio streams with live chunk progress
  async function downloadStreamWithProgress(
    url: string,
    destPath: string,
    uploadId: string,
    fileName: string,
    stagePrefix: string = '1/2'
  ): Promise<number> {
    const startTime = Date.now();
    activeUploadsMap.set(uploadId, {
      uploadId,
      fileName,
      size: 0,
      transferred: 0,
      progress: 0,
      speed: 'Conectando ao servidor...',
      stage: 'local',
      stageLabel: `${stagePrefix} • Conectando ao servidor do podcast...`,
      updatedAt: Date.now()
    });

    const res = await safeFetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) DriveGramPodcastClient/1.0',
        'Accept': '*/*'
      },
      signal: AbortSignal.timeout(120000)
    });

    if (!res.ok || !res.body) {
      throw new Error(`Erro ao baixar áudio (HTTP ${res.status})`);
    }

    const contentLength = parseInt(res.headers.get('content-length') || '0', 10);
    const totalDownloadSize = contentLength > 0 ? contentLength : 0;

    const fileStream = fs.createWriteStream(destPath);
    let downloadedBytes = 0;
    let lastProgressUpdate = Date.now();

    const reader = res.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        fileStream.write(Buffer.from(value));
        downloadedBytes += value.length;

        const now = Date.now();
        if (now - lastProgressUpdate > 100 || (totalDownloadSize > 0 && downloadedBytes === totalDownloadSize)) {
          lastProgressUpdate = now;
          const elapsedSec = (now - startTime) / 1000;
          const speedMBs = elapsedSec > 0 ? ((downloadedBytes / (1024 * 1024)) / elapsedSec).toFixed(1) : '1.0';
          const pct = totalDownloadSize > 0 
            ? Math.min(Math.round((downloadedBytes / totalDownloadSize) * 100), 99) 
            : Math.min(Math.round((downloadedBytes / (20 * 1024 * 1024)) * 100), 90);

          const currentMB = (downloadedBytes / (1024 * 1024)).toFixed(1);
          const totalMB = totalDownloadSize > 0 ? ` de ${(totalDownloadSize / (1024 * 1024)).toFixed(1)} MB` : '';

          activeUploadsMap.set(uploadId, {
            uploadId,
            fileName,
            size: totalDownloadSize || downloadedBytes,
            transferred: downloadedBytes,
            progress: pct,
            speed: `${speedMBs} MB/s`,
            stage: 'local',
            stageLabel: `${stagePrefix} • Baixando áudio (${currentMB} MB${totalMB})...`,
            updatedAt: Date.now()
          });
        }
      }
    }

    await new Promise<void>((resolve, reject) => {
      fileStream.end((err?: Error | null) => {
        if (err) reject(err);
        else resolve();
      });
    });

    return fs.statSync(destPath).size;
  }

  // ---------------- BACKUP DE EPISÓDIOS NO TELEGRAM ----------------
  const handlePodcastBackup = async (req: express.Request, res: express.Response) => {
    const uploadId = req.body.uploadId || `backup-${req.body.trackId || Date.now()}-${Date.now()}`;
    try {
      const { showId, trackId, audioUrl, title, artist, showTitle, coverImage, folderId } = req.body;

      let show: AudioShow | undefined = undefined;
      const allShows = db.getAudioShows();

      if (showId && showId !== 'recent-episodes-playlist') {
        show = db.getAudioShowById(showId);
        if (!show) {
          show = allShows.find((s) => 
            s.id === showId || 
            (s.title && showId && s.title.toLowerCase().trim() === showId.toLowerCase().trim()) || 
            s.podcastId === showId
          );
        }
      }

      // Try finding by trackId, audioUrl, showTitle or artist across all shows
      if (!show) {
        show = allShows.find((s) => 
          (showTitle && s.title && s.title.toLowerCase().trim() === showTitle.toLowerCase().trim()) ||
          (artist && s.artist && s.artist.toLowerCase().trim() === artist.toLowerCase().trim()) ||
          s.tracks?.some((t) => (trackId && t.id === trackId) || (audioUrl && t.audioUrl === audioUrl))
        );
      }

      // If still not found, automatically create or resolve the show entity
      if (!show) {
        const finalTitle = showTitle || artist || title || 'Podcast';
        show = db.saveAudioShow({
          title: finalTitle,
          artist: artist || 'Podcast',
          host: artist || 'Podcast',
          genre: 'Podcast',
          category: 'Podcasts',
          description: 'Podcast importado',
          coverImage: coverImage || 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=800&auto=format&fit=crop&q=60',
          showType: 'podcast',
          tracks: []
        });
      }

      let trackIndex = (show.tracks || []).findIndex((t) => 
        (trackId && t.id === trackId) || 
        (t.audioUrl && audioUrl && t.audioUrl === audioUrl) ||
        (t.title && title && t.title.toLowerCase().trim() === title.toLowerCase().trim())
      );

      let track = trackIndex >= 0 ? show.tracks[trackIndex] : null;
      if (!track) {
        track = {
          id: trackId || `ep-${Date.now()}`,
          title: title || 'Episódio',
          audioUrl: audioUrl,
          order: (show.tracks?.length || 0) + 1,
          trackNumber: (show.tracks?.length || 0) + 1
        };
        if (!show.tracks) show.tracks = [];
        show.tracks.push(track);
        trackIndex = show.tracks.length - 1;
      }

      const streamUrl = audioUrl || track.audioUrl;
      if (!streamUrl) {
        return res.status(400).json({ error: 'Este episódio não possui URL de áudio para download.' });
      }

      if (!fs.existsSync(uploadsDir)) {
        fs.mkdirSync(uploadsDir, { recursive: true });
      }

      const cleanTitle = (track.title || title || 'episodio').replace(/[/\\?%*:|"<>]/g, '_').trim();
      const diskFileName = `podcast_${Date.now()}_${Math.random().toString(36).substring(2, 6)}.mp3`;
      const tempFilePath = path.join(uploadsDir, diskFileName);

      // 1. Download stream chunks with live progress
      const fileSize = await downloadStreamWithProgress(
        streamUrl,
        tempFilePath,
        uploadId,
        `${cleanTitle}.mp3`,
        '1/2'
      );

      // Ensure podcast folder in "Meu Drive" exists
      const targetFolder = db.getOrCreatePodcastFolder(show, folderId || undefined);
      const targetFolderId = targetFolder.id;

      // 2. Upload to Telegram Cloud with live progress
      activeUploadsMap.set(uploadId, {
        uploadId,
        fileName: `${cleanTitle}.mp3`,
        size: fileSize,
        transferred: 0,
        progress: 0,
        speed: 'Conectando ao Telegram...',
        stage: 'cloud',
        stageLabel: '2/2 • Enviando ao Telegram Cloud...',
        updatedAt: Date.now()
      });

      const uploadStartTime = Date.now();
      const telegramResult = await telegramService.uploadToSavedMessages(
        tempFilePath,
        `${cleanTitle}.mp3`,
        `🎙️ Podcast: ${show.title} | ${track.title}`,
        (progressPct) => {
          const transferred = Math.round((fileSize * progressPct) / 100);
          const elapsedSec = (Date.now() - uploadStartTime) / 1000;
          const speedMBs = elapsedSec > 0 ? ((transferred / (1024 * 1024)) / elapsedSec).toFixed(1) : '2.0';
          activeUploadsMap.set(uploadId, {
            uploadId,
            fileName: `${cleanTitle}.mp3`,
            size: fileSize,
            transferred,
            progress: progressPct,
            speed: `${speedMBs} MB/s`,
            stage: progressPct >= 100 ? 'completed' : 'cloud',
            stageLabel: progressPct >= 100 ? 'Salvo no Telegram!' : '2/2 • Enviando ao Telegram Cloud...',
            updatedAt: Date.now()
          });
        }
      );

      const newDriveItem = db.createFile({
        name: `${cleanTitle}.mp3`,
        parentId: targetFolderId,
        size: fileSize,
        mimeType: 'audio/mpeg',
        extension: 'mp3',
        type: 'audio',
        telegramMeta: {
          messageId: telegramResult.messageId,
          chatId: 'me',
          fileSize: fileSize,
          mimeType: 'audio/mpeg',
          telegramFileName: diskFileName,
          uploadDate: new Date().toISOString(),
          isUploadedToTelegram: telegramResult.success
        }
      });

      const latestShow = db.getAudioShowById(show.id) || show;
      const currentTrackIdx = (latestShow.tracks || []).findIndex((t) => 
        (track.id && t.id === track.id) || 
        (t.audioUrl && track.audioUrl && t.audioUrl === track.audioUrl) ||
        (t.title && track.title && t.title.toLowerCase().trim() === track.title.toLowerCase().trim())
      );

      if (currentTrackIdx >= 0) {
        latestShow.tracks[currentTrackIdx] = {
          ...latestShow.tracks[currentTrackIdx],
          fileId: newDriveItem.id
        };
      } else {
        latestShow.tracks.push({
          ...track,
          fileId: newDriveItem.id
        });
      }

      const updatedShow = db.saveAudioShow(latestShow);

      activeUploadsMap.set(uploadId, {
        uploadId,
        fileName: `${cleanTitle}.mp3`,
        size: fileSize,
        transferred: fileSize,
        progress: 100,
        speed: 'Concluído',
        stage: 'completed',
        stageLabel: 'Salvo com sucesso no Telegram!',
        updatedAt: Date.now()
      });
      setTimeout(() => activeUploadsMap.delete(uploadId), 8000);

      res.json({
        success: true,
        file: newDriveItem,
        updatedShow,
        updatedTrack: show.tracks[trackIndex]
      });
    } catch (error: unknown) {
      const message = getErrorMessage(error, 'Erro ao realizar backup do episódio no Telegram');
      activeUploadsMap.set(uploadId, {
        uploadId,
        fileName: 'Episódio de Podcast',
        size: 0,
        transferred: 0,
        progress: 0,
        speed: 'Erro',
        stage: 'error',
        stageLabel: message,
        updatedAt: Date.now()
      });
      setTimeout(() => activeUploadsMap.delete(uploadId), 8000);
      console.error('Error backing up podcast episode to Telegram:', error);
      res.status(500).json({ error: message });
    }
  };

  const handlePodcastBackupAll = async (req: express.Request, res: express.Response) => {
    try {
      const { showId } = req.body;
      if (!showId) {
        return res.status(400).json({ error: 'showId é obrigatório' });
      }

      let show = db.getAudioShowById(showId);
      if (!show) {
        const allShows = db.getAudioShows();
        show = allShows.find((s) => s.id === showId || s.title?.toLowerCase().trim() === showId.toLowerCase().trim() || s.podcastId === showId);
      }
      if (!show) {
        return res.status(404).json({ error: 'Álbum/Podcast não encontrado' });
      }

      const tracksToBackup = (show.tracks || []).filter((t) => t.audioUrl && !t.fileId);
      if (tracksToBackup.length === 0) {
        return res.json({ success: true, message: 'Todos os episódios já estão salvos no Telegram!', updatedShow: show });
      }

      if (!fs.existsSync(uploadsDir)) {
        fs.mkdirSync(uploadsDir, { recursive: true });
      }

      // Ensure podcast folder in "Meu Drive" exists
      const targetFolder = db.getOrCreatePodcastFolder(show);
      const targetFolderId = targetFolder.id;

      let backedUpCount = 0;
      const totalToBackup = tracksToBackup.length;

      for (let i = 0; i < show.tracks.length; i++) {
        const track = show.tracks[i];
        if (!track.audioUrl || track.fileId) continue;

        const trackUploadId = `backup-${track.id}-${Date.now()}`;
        try {
          const cleanTitle = (track.title || `episodio_${i + 1}`).replace(/[/\\?%*:|"<>]/g, '_').trim();
          const diskFileName = `podcast_${Date.now()}_${i}.mp3`;
          const tempFilePath = path.join(uploadsDir, diskFileName);

          const currentEpIdx = backedUpCount + 1;
          const fileSize = await downloadStreamWithProgress(
            track.audioUrl,
            tempFilePath,
            trackUploadId,
            `${cleanTitle}.mp3`,
            `Episódio ${currentEpIdx}/${totalToBackup} (1/2)`
          );

          activeUploadsMap.set(trackUploadId, {
            uploadId: trackUploadId,
            fileName: `${cleanTitle}.mp3`,
            size: fileSize,
            transferred: 0,
            progress: 0,
            speed: 'Conectando ao Telegram...',
            stage: 'cloud',
            stageLabel: `Episódio ${currentEpIdx}/${totalToBackup} (2/2) • Enviando ao Telegram...`,
            updatedAt: Date.now()
          });

          const uploadStartTime = Date.now();
          const telegramResult = await telegramService.uploadToSavedMessages(
            tempFilePath,
            `${cleanTitle}.mp3`,
            `🎙️ Podcast: ${show.title} | ${track.title}`,
            (progressPct) => {
              const transferred = Math.round((fileSize * progressPct) / 100);
              const elapsedSec = (Date.now() - uploadStartTime) / 1000;
              const speedMBs = elapsedSec > 0 ? ((transferred / (1024 * 1024)) / elapsedSec).toFixed(1) : '2.0';
              activeUploadsMap.set(trackUploadId, {
                uploadId: trackUploadId,
                fileName: `${cleanTitle}.mp3`,
                size: fileSize,
                transferred,
                progress: progressPct,
                speed: `${speedMBs} MB/s`,
                stage: progressPct === 100 ? 'completed' : 'cloud',
                stageLabel: progressPct === 100 ? 'Salvo no Telegram!' : `Episódio ${currentEpIdx}/${totalToBackup} • Enviando ao Telegram...`,
                updatedAt: Date.now()
              });
            }
          );

          const newDriveItem = db.createFile({
            name: `${cleanTitle}.mp3`,
            parentId: targetFolderId,
            size: fileSize,
            mimeType: 'audio/mpeg',
            extension: 'mp3',
            type: 'audio',
            telegramMeta: {
              messageId: telegramResult.messageId,
              chatId: 'me',
              fileSize: fileSize,
              mimeType: 'audio/mpeg',
              telegramFileName: diskFileName,
              uploadDate: new Date().toISOString(),
              isUploadedToTelegram: telegramResult.success
            }
          });

          show.tracks[i] = {
            ...track,
            fileId: newDriveItem.id
          };

          backedUpCount++;
          activeUploadsMap.set(trackUploadId, {
            uploadId: trackUploadId,
            fileName: `${cleanTitle}.mp3`,
            size: fileSize,
            transferred: fileSize,
            progress: 100,
            speed: 'Concluído',
            stage: 'completed',
            stageLabel: 'Salvo com sucesso no Telegram!',
            updatedAt: Date.now()
          });
          setTimeout(() => activeUploadsMap.delete(trackUploadId), 6000);
        } catch (err: unknown) {
          console.error(`Error backing up track ${track.title}:`, err);
          activeUploadsMap.set(trackUploadId, {
            uploadId: trackUploadId,
            fileName: `${track.title || 'Episódio'}.mp3`,
            size: 0,
            transferred: 0,
            progress: 0,
            speed: 'Erro',
            stage: 'error',
            stageLabel: getErrorMessage(err, 'Falha no backup do episódio'),
            updatedAt: Date.now()
          });
          setTimeout(() => activeUploadsMap.delete(trackUploadId), 8000);
        }
      }

      const updatedShow = db.saveAudioShow(show);
      res.json({
        success: true,
        backedUpCount,
        updatedShow
      });
    } catch (error: unknown) {
      console.error('Error backing up all podcast episodes to Telegram:', error);
      res.status(500).json({ error: getErrorMessage(error, 'Erro ao realizar backup dos episódios no Telegram') });
    }
  };

  app.post('/api/podcasts/backup-telegram', handlePodcastBackup);
  app.post('/api/audio-shows/backup-telegram', handlePodcastBackup);

  app.post('/api/podcasts/backup-all-telegram', handlePodcastBackupAll);
  app.post('/api/audio-shows/backup-all-telegram', handlePodcastBackupAll);

  app.get('/api/audio-categories', (_req, res) => {
    res.json(db.getAudioCategories());
  });

  app.post('/api/audio-categories', (req, res) => {
    const { category } = req.body;
    if (!category) return res.status(400).json({ error: 'Categoria é obrigatória' });
    const updated = db.addAudioCategory(category);
    res.json(updated);
  });

  app.put('/api/audio-categories', (req, res) => {
    const { oldCategory, newCategory } = req.body;
    if (!oldCategory || !newCategory) return res.status(400).json({ error: 'Categorias são obrigatórias' });
    const updated = db.updateAudioCategory(oldCategory, newCategory);
    res.json(updated);
  });

  app.delete('/api/audio-categories/:category', (req, res) => {
    const updated = db.deleteAudioCategory(decodeURIComponent(req.params.category));
    res.json(updated);
  });
}
