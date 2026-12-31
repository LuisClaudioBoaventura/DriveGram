import type express from 'express';
import type { EventEmitter } from 'events';
import type { db as dbInstance } from '../database.js';
import type { telegramService as telegramServiceInstance } from '../telegram.js';
import type { DriveItem, OMDbMovieDetail, OMDbSearchResultItem, PersonalVideo, SeriesEpisode, SeriesShow } from '../../src/types/index.js';
import { parseYouTubeUrl, extractYouTubeVideoId, fetchVideoDurationFromWatchPage, type YouTubeVideoItem } from '../youtube-parser.js';
import { getErrorMessage } from '../utils/errors.js';

interface OMDbSearchApiResponse {
  Response?: string;
  Error?: string;
  totalResults?: string;
  Search?: OMDbSearchResultItem[];
}

interface OMDbMovieApiResponse extends OMDbMovieDetail {
  posterBase64?: string;
  telegramPosterMessageId?: number;
}

export interface MediaCatalogsRouteDeps {
  db: typeof dbInstance;
  telegramService: typeof telegramServiceInstance;
  telegramEvents: EventEmitter;
  downloadImageAsBase64: (imageUrl: string) => Promise<string | null>;
  syncExistingMoviePostersToBase64: () => Promise<void>;
}

export function registerMediaCatalogsRoutes(
  app: express.Express,
  {
    db,
    telegramService,
    telegramEvents,
    downloadImageAsBase64,
    syncExistingMoviePostersToBase64
  }: MediaCatalogsRouteDeps
): void {
  // ---------------- FILMES & VÍDEOS ----------------
  app.get('/api/videos', (_req, res) => {
    res.json(db.getVideos());
  });

  app.get('/api/videos/sagas', (_req, res) => {
    res.json(db.getMovieSagas());
  });

  app.get('/api/videos/sagas/covers', (_req, res) => {
    res.json(db.getSagaCovers());
  });

  app.put('/api/videos/sagas/:name/cover', async (req, res) => {
    try {
      const sagaName = decodeURIComponent(req.params.name);
      let { coverImage } = req.body;
      if (!coverImage || typeof coverImage !== 'string') {
        return res.status(400).json({ error: 'coverImage é obrigatório' });
      }
      if (!coverImage.startsWith('data:image/') && !coverImage.includes('images.unsplash.com')) {
        const b64 = await downloadImageAsBase64(coverImage);
        if (b64) coverImage = b64;
      }
      db.setSagaCover(sagaName, coverImage);
      res.json({ success: true, name: sagaName, coverImage });
    } catch (err: unknown) {
      res.status(500).json({ error: getErrorMessage(err, 'Erro ao salvar capa da saga') });
    }
  });

  app.get('/api/videos/:id', (req, res) => {
    const video = db.getVideoById(req.params.id);
    if (!video) return res.status(404).json({ error: 'Vídeo/Filme não encontrado' });
    res.json(video);
  });

  app.post('/api/videos', async (req, res) => {
    try {
      let videoData = { ...req.body };
      if (
        videoData.coverImage && 
        !videoData.coverImage.startsWith('data:image/') && 
        !videoData.coverImage.includes('images.unsplash.com')
      ) {
        const b64 = await downloadImageAsBase64(videoData.coverImage);
        if (b64) {
          videoData.coverImage = b64;
        }
        // Backup para Telegram em segundo plano se conectado
        telegramService.uploadCoverToTelegram(videoData.coverImage, videoData.title || 'Filme', 'movie_poster').catch(() => {});
      }
      const video = db.saveVideo(videoData);
      res.status(201).json(video);
    } catch (err: unknown) {
      res.status(500).json({ error: getErrorMessage(err, 'Erro ao criar vídeo') });
    }
  });

  app.post('/api/videos/from-folder', async (req, res) => {
    try {
      const { 
        folderId, title, titlePt, category, genre, year, director, description, coverImage,
        imdbId, imdbRating, actors, rated, runtime, awards, writer, metascore, country,
        saga, sagaOrder
      } = req.body;
      if (!folderId) return res.status(400).json({ error: 'folderId é obrigatório' });

      const folder = db.getFolderById(folderId);
      if (!folder) return res.status(404).json({ error: 'Pasta não encontrada' });

      const files = db.getFiles(folderId);
      const videoFile = files.find(f => f.type === 'video');

      let finalCover = coverImage || 'https://images.unsplash.com/photo-1536440136628-849c177e76a1?w=800&auto=format&fit=crop&q=60';
      if (
        finalCover && 
        !finalCover.startsWith('data:image/') && 
        !finalCover.includes('images.unsplash.com')
      ) {
        const b64 = await downloadImageAsBase64(finalCover);
        if (b64) {
          finalCover = b64;
        }
        telegramService.uploadCoverToTelegram(finalCover, title || folder.name, 'movie_poster').catch(() => {});
      }

      const newVideo = db.saveVideo({
        title: title || folder.name.replace(/^[🎬🎥🎞️📽️\s]+/, '').trim(),
        titlePt,
        category: category || 'Filmes',
        genre,
        year,
        director,
        description: description || folder.description || '',
        coverImage: finalCover,
        folderId,
        fileId: videoFile?.id,
        timestamps: videoFile?.timestamps || [],
        subtitles: videoFile?.subtitles || [],
        imdbId,
        imdbRating,
        actors,
        rated,
        runtime,
        awards,
        writer,
        metascore,
        country,
        saga,
        sagaOrder
      });

      res.status(201).json(newVideo);
    } catch (e: unknown) {
      console.error('Error creating video from folder:', e);
      res.status(500).json({ error: getErrorMessage(e, 'Erro ao criar vídeo da pasta') });
    }
  });

  app.post('/api/videos/sync-root', (_req, res) => {
    try {
      const result = db.syncVideosFromRootFolder();
      setTimeout(syncExistingMoviePostersToBase64, 1000);
      res.json(result);
    } catch (e: unknown) {
      console.error('Error syncing videos from root folder:', e);
      res.status(500).json({ error: getErrorMessage(e, 'Erro ao sincronizar filmes e vídeos do Drive') });
    }
  });

  app.post('/api/videos/sync-covers', async (_req, res) => {
    try {
      await syncExistingMoviePostersToBase64();
      res.json({ success: true, videos: db.getVideos() });
    } catch (e: unknown) {
      res.status(500).json({ error: getErrorMessage(e, 'Erro ao sincronizar cartazes em base64') });
    }
  });

  app.put('/api/videos/:id', async (req, res) => {
    try {
      let videoData = { ...req.body, id: req.params.id };
      if (
        videoData.coverImage && 
        !videoData.coverImage.startsWith('data:image/') && 
        !videoData.coverImage.includes('images.unsplash.com')
      ) {
        const b64 = await downloadImageAsBase64(videoData.coverImage);
        if (b64) {
          videoData.coverImage = b64;
        }
        telegramService.uploadCoverToTelegram(videoData.coverImage, videoData.title || 'Filme', 'movie_poster').catch(() => {});
      }
      const updated = db.saveVideo(videoData);
      res.json(updated);
    } catch (err: unknown) {
      res.status(500).json({ error: getErrorMessage(err, 'Erro ao atualizar vídeo') });
    }
  });

  app.delete('/api/videos/:id', (req, res) => {
    db.deleteVideo(req.params.id);
    res.status(204).end();
  });

  // ---------------- OMDB API INTEGRATION ----------------
  app.get('/api/omdb/search', async (req, res) => {
    try {
      const query = req.query.query as string;
      const year = req.query.year as string;
      const rawApiKey = typeof req.query.apiKey === 'string' ? req.query.apiKey : '';
      const apiKey = (rawApiKey || process.env.OMDB_API_KEY || '').trim();

      if (!query || !query.trim()) {
        return res.status(400).json({ error: 'Query de busca é obrigatória' });
      }
      if (!apiKey) {
        return res.status(400).json({
          error: 'Chave da API OMDb não configurada. Adicione sua chave nas configurações ou defina OMDB_API_KEY no .env.'
        });
      }

      const omdbUrl = new URL('https://www.omdbapi.com/');
      omdbUrl.searchParams.set('s', query.trim());
      if (year && year.trim()) omdbUrl.searchParams.set('y', year.trim());
      omdbUrl.searchParams.set('type', 'movie');
      omdbUrl.searchParams.set('apikey', apiKey);

      const response = await fetch(omdbUrl.toString());
      const data = (await response.json()) as OMDbSearchApiResponse;

      if (data.Response === 'False') {
        return res.json({ results: [], totalResults: 0, error: data.Error || 'Nenhum filme encontrado' });
      }

      if (data.Search && Array.isArray(data.Search)) {
        const searchItems = data.Search;
        const convertedSearch = await Promise.allSettled(
          searchItems.map(async (item) => {
            if (item.Poster && item.Poster !== 'N/A' && (item.Poster.startsWith('http://') || item.Poster.startsWith('https://'))) {
              const b64 = await downloadImageAsBase64(item.Poster);
              if (b64) item.Poster = b64;
            }
            return item;
          })
        );
        data.Search = convertedSearch.map((r, i) => (r.status === 'fulfilled' ? r.value : searchItems[i]));
      }

      res.json({
        results: data.Search || [],
        totalResults: parseInt(data.totalResults || '0', 10)
      });
    } catch (error: unknown) {
      console.error('Error fetching from OMDb search:', error);
      res.status(500).json({ error: getErrorMessage(error, 'Erro ao consultar API OMDb') });
    }
  });

  app.get('/api/omdb/movie', async (req, res) => {
    try {
      const title = req.query.title as string;
      const year = req.query.year as string;
      const imdbId = req.query.imdbId as string;
      const rawApiKey = typeof req.query.apiKey === 'string' ? req.query.apiKey : '';
      const apiKey = (rawApiKey || process.env.OMDB_API_KEY || '').trim();

      if ((!title || !title.trim()) && (!imdbId || !imdbId.trim())) {
        return res.status(400).json({ error: 'Título ou ID IMDb é obrigatório' });
      }
      if (!apiKey) {
        return res.status(400).json({
          error: 'Chave da API OMDb não configurada. Adicione sua chave nas configurações ou defina OMDB_API_KEY no .env.'
        });
      }

      const omdbUrl = new URL('https://www.omdbapi.com/');
      if (imdbId && imdbId.trim()) {
        omdbUrl.searchParams.set('i', imdbId.trim());
      } else if (title && title.trim()) {
        omdbUrl.searchParams.set('t', title.trim());
        if (year && year.trim()) omdbUrl.searchParams.set('y', year.trim());
      }
      omdbUrl.searchParams.set('plot', 'full');
      omdbUrl.searchParams.set('apikey', apiKey);

      const response = await fetch(omdbUrl.toString());
      const data = (await response.json()) as OMDbMovieApiResponse;

      if (data.Response === 'False') {
        return res.status(404).json({ error: data.Error || 'Filme não encontrado no OMDb' });
      }

      // Salvar o cartaz automaticamente em Base64 para garantir carregamento instantâneo e offline sem erros
      if (data.Poster && data.Poster !== 'N/A' && (data.Poster.startsWith('http://') || data.Poster.startsWith('https://'))) {
        const originalPoster = data.Poster;
        try {
          const base64Poster = await downloadImageAsBase64(originalPoster);
          if (base64Poster) {
            data.Poster = base64Poster;
            data.posterBase64 = base64Poster;
          }
          // Backup para Telegram em segundo plano se conectado
          const movieTitle = data.Title || title || 'Filme';
          telegramService.uploadCoverToTelegram(
            base64Poster || originalPoster,
            movieTitle,
            'movie_poster'
          ).then(coverResult => {
            if (coverResult?.messageId) {
              data.telegramPosterMessageId = coverResult.messageId;
            }
          }).catch(() => {});
        } catch (covErr: unknown) {
          console.warn('[OMDb Poster Base64] Error converting poster:', getErrorMessage(covErr));
        }
      }

      res.json(data);
    } catch (error: unknown) {
      console.error('Error fetching movie from OMDb:', error);
      res.status(500).json({ error: getErrorMessage(error, 'Erro ao obter dados do filme no OMDb') });
    }
  });

  app.get('/api/video-categories', (_req, res) => {
    res.json(db.getVideoCategories());
  });

  app.post('/api/video-categories', (req, res) => {
    const { category } = req.body;
    if (!category) return res.status(400).json({ error: 'Categoria é obrigatória' });
    const updated = db.addVideoCategory(category);
    res.json(updated);
  });

  app.put('/api/video-categories', (req, res) => {
    const { oldCategory, newCategory } = req.body;
    if (!oldCategory || !newCategory) return res.status(400).json({ error: 'Categorias são obrigatórias' });
    const updated = db.updateVideoCategory(oldCategory, newCategory);
    res.json(updated);
  });

  app.delete('/api/video-categories/:category', (req, res) => {
    const updated = db.deleteVideoCategory(decodeURIComponent(req.params.category));
    res.json(updated);
  });

  // ---------------- VÍDEOS & MÍDIAS PESSOAIS ----------------
  app.get('/api/personal-videos', (_req, res) => {
    res.json(db.getPersonalVideos());
  });

  app.get('/api/personal-videos/:id', (req, res) => {
    const video = db.getPersonalVideoById(req.params.id);
    if (!video) return res.status(404).json({ error: 'Vídeo pessoal não encontrado' });
    res.json(video);
  });

  app.post('/api/personal-videos', (req, res) => {
    const video = db.savePersonalVideo(req.body);
    res.status(201).json(video);
  });

  app.post('/api/personal-videos/ensure-folder', (req, res) => {
    try {
      const { subFolderName, parentFolderId } = req.body || {};
      const folder = db.getOrCreatePersonalVideosFolder(subFolderName, parentFolderId);
      res.json(folder);
    } catch (e: unknown) {
      console.error('Error ensuring personal videos folder:', e);
      res.status(500).json({ error: getErrorMessage(e, 'Erro ao preparar pasta de Vídeos e Mídias Pessoais') });
    }
  });

  app.post('/api/personal-videos/from-file', (req, res) => {
    try {
      const { fileId, title, category, date, location, people, description, coverImage, tags } = req.body || {};
      if (!fileId) return res.status(400).json({ error: 'fileId é obrigatório' });

      const file = db.getAllFiles().find(f => f.id === fileId && !f.isTrash);
      if (!file) return res.status(404).json({ error: 'Arquivo não encontrado' });

      const existing = db.getPersonalVideos().find(v => v.fileId === file.id);
      if (existing) {
        return res.json(existing);
      }

      const imageExts = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif', 'heic', 'heif']);
      const isPhoto =
        file.type === 'image' ||
        (file.mimeType?.toLowerCase().startsWith('image/') ?? false) ||
        imageExts.has((file.extension || '').toLowerCase());

      const cleanName = file.name.replace(/\.[^/.]+$/, '').replace(/^[🎬🎥🎞️📽️📹📼📷📸🖼️\s]+/, '').trim();
      const dateMatch = file.name.match(/(\d{4}[-_.]\d{2}[-_.]\d{2})/);
      const inferredDate = date || (dateMatch ? dateMatch[1].replace(/[_.]/g, '-') : undefined);

      const newItem = db.savePersonalVideo({
        title: (title && String(title).trim()) || cleanName,
        mediaType: isPhoto ? 'photo' : 'video',
        category: category || 'Memórias & Momentos',
        date: inferredDate,
        location,
        people,
        tags: Array.isArray(tags) ? tags : [],
        description: description || '',
        coverImage: coverImage || (isPhoto ? `/api/stream/${file.id}` : ''),
        folderId: file.parentId || undefined,
        fileId: file.id,
        duration: isPhoto ? '' : '00:00',
        timestamps: isPhoto ? [] : (file.timestamps || []),
        subtitles: isPhoto ? [] : (file.subtitles || [])
      });

      res.status(201).json(newItem);
    } catch (e: unknown) {
      console.error('Error creating personal media from file:', e);
      res.status(500).json({ error: getErrorMessage(e, 'Erro ao catalogar mídia pessoal') });
    }
  });

  app.post('/api/personal-videos/from-folder', (req, res) => {
    try {
      const { folderId, fileId, title, category, date, location, people, description, coverImage, tags, importAll } = req.body;
      if (!folderId) return res.status(400).json({ error: 'folderId é obrigatório' });

      const folder = db.getFolderById(folderId);
      if (!folder) return res.status(404).json({ error: 'Pasta não encontrada' });

      const files = db.getFiles(folderId);
      const videoExts = new Set(['mp4', 'mkv', 'webm', 'mov', 'avi', 'm4v', 'ts', 'flv', 'wmv']);
      const imageExts = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif', 'heic', 'heif']);
      const isVideoFile = (f: DriveItem) => f.type === 'video' || videoExts.has((f.extension || '').toLowerCase());
      const isImageFile = (f: DriveItem) => f.type === 'image' || imageExts.has((f.extension || '').toLowerCase());

      const mediaFiles = files.filter(f => isVideoFile(f) || isImageFile(f));

      if (!fileId && importAll !== false && mediaFiles.length > 1) {
        const createdOrExisting: PersonalVideo[] = [];
        for (const f of mediaFiles) {
          const existing = db.getPersonalVideos().find(v => v.fileId === f.id);
          if (existing) {
            createdOrExisting.push(existing);
            continue;
          }
          const isPhoto = isImageFile(f);
          const cleanFileTitle = f.name.replace(/\.[^/.]+$/, '').replace(/^[🎬🎥🎞️📽️📹📼📷📸🖼️\s]+/, '').trim();
          const item = db.savePersonalVideo({
            title: cleanFileTitle || folder.name.replace(/^[🎬🎥🎞️📽️📹📼📷📸🖼️\s]+/, '').trim(),
            mediaType: isPhoto ? 'photo' : 'video',
            category: category || 'Memórias & Momentos',
            date,
            location,
            people,
            tags: tags || [],
            description: description || folder.description || '',
            coverImage: isPhoto ? `/api/stream/${f.id}` : (coverImage || ''),
            folderId,
            fileId: f.id,
            duration: isPhoto ? '' : '00:00',
            timestamps: isPhoto ? [] : (f.timestamps || []),
            subtitles: isPhoto ? [] : (f.subtitles || [])
          });
          createdOrExisting.push(item);
        }
        return res.status(201).json(createdOrExisting);
      }

      const targetFile = fileId
        ? mediaFiles.find(f => f.id === fileId) || db.getAllFiles().find(f => f.id === fileId)
        : (mediaFiles.find(isVideoFile) || mediaFiles.find(isImageFile));
      const isPhoto = targetFile ? isImageFile(targetFile) : false;

      const newVideo = db.savePersonalVideo({
        title: title || (targetFile ? targetFile.name.replace(/\.[^/.]+$/, '').replace(/^[🎬🎥🎞️📽️📹📼📷📸🖼️\s]+/, '').trim() : folder.name.replace(/^[🎬🎥🎞️📽️📹📼📷📸🖼️\s]+/, '').trim()),
        mediaType: isPhoto ? 'photo' : 'video',
        category: category || 'Memórias & Momentos',
        date,
        location,
        people,
        tags: tags || [],
        description: description || folder.description || '',
        coverImage: isPhoto && targetFile ? `/api/stream/${targetFile.id}` : (coverImage || ''),
        folderId,
        fileId: targetFile?.id,
        duration: isPhoto ? '' : '00:00',
        timestamps: isPhoto ? [] : (targetFile?.timestamps || []),
        subtitles: isPhoto ? [] : (targetFile?.subtitles || [])
      });

      res.status(201).json(newVideo);
    } catch (e: unknown) {
      console.error('Error creating personal video from folder:', e);
      res.status(500).json({ error: getErrorMessage(e, 'Erro ao criar mídia pessoal da pasta') });
    }
  });

  app.post('/api/personal-videos/sync-root', (_req, res) => {
    try {
      const result = db.syncPersonalVideosFromRootFolder();
      res.json(result);
    } catch (e: unknown) {
      console.error('Error syncing personal videos from root folder:', e);
      res.status(500).json({ error: getErrorMessage(e, 'Erro ao sincronizar vídeos pessoais do Drive') });
    }
  });

  app.put('/api/personal-videos/:id', (req, res) => {
    const updated = db.savePersonalVideo({ ...req.body, id: req.params.id });
    res.json(updated);
  });

  app.delete('/api/personal-videos/:id', (req, res) => {
    db.deletePersonalVideo(req.params.id);
    res.status(204).end();
  });

  app.get('/api/personal-video-categories', (_req, res) => {
    res.json(db.getPersonalVideoCategories());
  });

  app.post('/api/personal-video-categories', (req, res) => {
    const { category } = req.body;
    if (!category) return res.status(400).json({ error: 'Categoria é obrigatória' });
    const updated = db.addPersonalVideoCategory(category);
    res.json(updated);
  });

  app.put('/api/personal-video-categories', (req, res) => {
    const { oldCategory, newCategory } = req.body;
    if (!oldCategory || !newCategory) return res.status(400).json({ error: 'Categorias são obrigatórias' });
    const updated = db.updatePersonalVideoCategory(oldCategory, newCategory);
    res.json(updated);
  });

  app.delete('/api/personal-video-categories/:category', (req, res) => {
    const updated = db.deletePersonalVideoCategory(decodeURIComponent(req.params.category));
    res.json(updated);
  });

  // ---------------- RECEITAS & CULINÁRIA ----------------
  app.get('/api/recipes', (_req, res) => {
    res.json(db.getRecipes());
  });

  app.get('/api/recipes/:id', (req, res) => {
    const recipe = db.getRecipeById(req.params.id);
    if (!recipe) return res.status(404).json({ error: 'Receita não encontrada' });
    res.json(recipe);
  });

  app.post('/api/recipes', (req, res) => {
    const body = req.body || {};
    if (!body.title || !String(body.title).trim()) {
      return res.status(400).json({ error: 'Título da receita é obrigatório' });
    }
    const targetFolder = body.folderId
      ? db.getFolderById(body.folderId) || db.getOrCreateRecipeFolder()
      : db.getOrCreateRecipeFolder();

    const recipe = db.saveRecipe({
      ...body,
      title: String(body.title).trim(),
      folderId: targetFolder.id
    });
    res.status(201).json(recipe);
  });

  app.post('/api/recipes/ensure-folder', (req, res) => {
    try {
      const { subFolderName, parentFolderId } = req.body || {};
      const folder = db.getOrCreateRecipeFolder(subFolderName, parentFolderId);
      res.json(folder);
    } catch (e: unknown) {
      res.status(500).json({ error: getErrorMessage(e, 'Erro ao criar pasta dedicada de receitas') });
    }
  });

  app.post('/api/recipes/from-folder', (req, res) => {
    try {
      const {
        folderId,
        fileId,
        title,
        author,
        sourcePlatform,
        sourceUrl,
        videoUrl,
        embedUrl,
        category,
        prepTime,
        servings,
        difficulty,
        ingredients,
        instructions,
        description,
        coverImage,
        tags
      } = req.body || {};

      if (!folderId && !videoUrl && !sourceUrl && !fileId) {
        return res.status(400).json({ error: 'Informe uma pasta, arquivo ou link de vídeo para a receita' });
      }

      const folder = folderId ? db.getFolderById(folderId) : db.getOrCreateRecipeFolder();
      if (folderId && !folder) return res.status(404).json({ error: 'Pasta não encontrada' });
      const resolvedFolder = folder || db.getOrCreateRecipeFolder();

      const files = db.getFiles(resolvedFolder.id);
      const videoFile = fileId
        ? db.getFiles().find(f => f.id === fileId)
        : files.find(f => f.type === 'video');

      const newRecipe = db.saveRecipe({
        title: (title && String(title).trim()) || resolvedFolder.name.replace(/^[🍳🍲🥘🍰🍝🎬🎥🎞️📽️📹📼\s]+/, '').trim(),
        author,
        sourcePlatform: sourcePlatform || (videoUrl ? 'youtube' : videoFile ? 'local' : 'other'),
        sourceUrl: sourceUrl || videoUrl,
        videoUrl,
        embedUrl,
        category: category || 'Outros',
        prepTime,
        servings,
        difficulty: difficulty || 'facil',
        ingredients: Array.isArray(ingredients) ? ingredients : [],
        instructions: instructions || '',
        tags: Array.isArray(tags) ? tags : [],
        description: description || resolvedFolder.description || '',
        coverImage: coverImage || 'https://images.unsplash.com/photo-1504674900247-0877df9cc836?w=800&auto=format&fit=crop&q=60',
        folderId: resolvedFolder.id,
        fileId: videoFile?.id,
        timestamps: videoFile?.timestamps || [],
        subtitles: videoFile?.subtitles || []
      });

      res.status(201).json(newRecipe);
    } catch (e: unknown) {
      console.error('Error creating recipe:', e);
      res.status(500).json({ error: getErrorMessage(e, 'Erro ao criar receita') });
    }
  });

  app.post('/api/recipes/sync-root', (_req, res) => {
    try {
      const result = db.syncRecipesFromRootFolder();
      res.json(result);
    } catch (e: unknown) {
      console.error('Error syncing recipes from root folder:', e);
      res.status(500).json({ error: getErrorMessage(e, 'Erro ao sincronizar receitas do Drive') });
    }
  });

  app.put('/api/recipes/:id', (req, res) => {
    const existing = db.getRecipeById(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Receita não encontrada' });
    const updated = db.saveRecipe({ ...existing, ...req.body, id: req.params.id });
    res.json(updated);
  });

  app.delete('/api/recipes/:id', (req, res) => {
    const deleted = db.deleteRecipe(req.params.id);
    if (deleted) {
      telegramService.syncMetadataToTelegram({ force: true }).catch(() => {});
    }
    res.status(204).end();
  });

  app.get('/api/recipe-categories', (_req, res) => {
    res.json(db.getRecipeCategories());
  });

  app.post('/api/recipe-categories', (req, res) => {
    const { category } = req.body;
    if (!category) return res.status(400).json({ error: 'Categoria é obrigatória' });
    const updated = db.addRecipeCategory(category);
    res.json(updated);
  });

  app.put('/api/recipe-categories', (req, res) => {
    const { oldCategory, newCategory } = req.body;
    if (!oldCategory || !newCategory) return res.status(400).json({ error: 'Categorias são obrigatórias' });
    const updated = db.updateRecipeCategory(oldCategory, newCategory);
    res.json(updated);
  });

  app.delete('/api/recipe-categories/:category', (req, res) => {
    const updated = db.deleteRecipeCategory(decodeURIComponent(req.params.category));
    res.json(updated);
  });

  // ---------------- SÉRIES & TV SHOWS ----------------
  app.get('/api/series', (_req, res) => {
    res.json(db.getSeries());
  });

  app.get('/api/series/:id', (req, res) => {
    const series = db.getSeriesById(req.params.id);
    if (!series) return res.status(404).json({ error: 'Série não encontrada' });
    res.json(series);
  });

  app.post('/api/series', (req, res) => {
    const series = db.saveSeries(req.body);
    res.status(201).json(series);
  });

  app.post('/api/series/from-folder', (req, res) => {
    try {
      const { folderId, title, category, genre, network, year, description, coverImage, bannerImage } = req.body;
      if (!folderId) return res.status(400).json({ error: 'folderId é obrigatório' });

      const folder = db.getFolderById(folderId);
      if (!folder) return res.status(404).json({ error: 'Pasta não encontrada' });

      const newSeries = db.saveSeries({
        title: title || folder.name.replace(/^[📺🍿🎬\s]+/, '').trim(),
        category: category || 'Séries de TV',
        genre,
        network,
        year,
        description: description || folder.description || '',
        coverImage: coverImage || 'https://images.unsplash.com/photo-1574375927938-d5a98e8ffe85?w=800&auto=format&fit=crop&q=60',
        bannerImage,
        folderId,
        status: 'watching',
        seasons: []
      });

      res.status(201).json(newSeries);
    } catch (e: unknown) {
      console.error('Error creating series from folder:', e);
      res.status(500).json({ error: getErrorMessage(e, 'Erro ao criar série da pasta') });
    }
  });

  app.post('/api/series/sync-root', (_req, res) => {
    try {
      const result = db.syncSeriesFromRootFolder();
      res.json(result);
    } catch (e: unknown) {
      console.error('Error syncing series from root folder:', e);
      res.status(500).json({ error: getErrorMessage(e, 'Erro ao sincronizar séries e animes do Drive') });
    }
  });

  app.put('/api/series/:id', (req, res) => {
    const updated = db.saveSeries({ ...req.body, id: req.params.id });
    res.json(updated);
  });

  app.delete('/api/series/:id', (req, res) => {
    db.deleteSeries(req.params.id);
    res.status(204).end();
  });

  app.get('/api/series-categories', (_req, res) => {
    res.json(db.getSeriesCategories());
  });

  app.post('/api/series-categories', (req, res) => {
    const { category } = req.body;
    if (!category) return res.status(400).json({ error: 'Categoria é obrigatória' });
    const updated = db.addSeriesCategory(category);
    res.json(updated);
  });

  app.put('/api/series-categories', (req, res) => {
    const { oldCategory, newCategory } = req.body;
    if (!oldCategory || !newCategory) return res.status(400).json({ error: 'Categorias são obrigatórias' });
    const updated = db.updateSeriesCategory(oldCategory, newCategory);
    res.json(updated);
  });

  app.delete('/api/series-categories/:category', (req, res) => {
    const updated = db.deleteSeriesCategory(decodeURIComponent(req.params.category));
    res.json(updated);
  });

  // ---------------- ATUALIZAÇÃO AUTOMÁTICA & SINCRONIZAÇÃO DE SÉRIES (YOUTUBE) ----------------
  async function refreshSingleSeriesInternal(series: SeriesShow): Promise<{ series: SeriesShow; newEpisodesCount: number }> {
    if (!series || !series.youtubeUrl) return { series, newEpisodesCount: 0 };

    const beforeSeriesSnapshot = JSON.stringify({
      ...series,
      lastSyncedAt: undefined,
      durationsVerifiedAt: undefined,
    });
    let fetchedVideos: YouTubeVideoItem[] = [];
    try {
      const parsed = await parseYouTubeUrl(series.youtubeUrl);
      if (parsed && Array.isArray(parsed.videos) && parsed.videos.length > 0) {
        fetchedVideos = parsed.videos;
        if (parsed.coverImage && (!series.coverImage || series.coverImage.includes('unsplash'))) {
          series.coverImage = parsed.coverImage;
        }
        if (parsed.description && !series.description) {
          series.description = parsed.description;
        }
      }
    } catch (err: unknown) {
      console.warn(`[AutoSync] YouTube fetch failed for series "${series.title}":`, getErrorMessage(err));
    }

    if (fetchedVideos.length === 0) {
      return { series, newEpisodesCount: 0 };
    }

    const seasons = series.seasons || [];
    let season1 = seasons.find((s) => s.seasonNumber === 1) || seasons[0];
    if (!season1) {
      season1 = {
        id: `season-${Date.now()}-1`,
        seasonNumber: 1,
        title: 'Temporada 1',
        episodes: []
      };
      seasons.push(season1);
    }

    const allEpisodes = seasons.flatMap((s) => s.episodes || []);
    const existingKeys = new Set<string>();
    const existingEpisodeByKey = new Map<string, SeriesEpisode>();
    allEpisodes.forEach((e) => {
      const epVid = (e.videoId || extractYouTubeVideoId(e.videoUrl || e.embedUrl || '') || '').toLowerCase().trim();
      if (epVid) {
        existingKeys.add(epVid);
        existingEpisodeByKey.set(epVid, e);
      }
      if (e.videoUrl) {
        const k = e.videoUrl.toLowerCase().trim();
        existingKeys.add(k);
        existingEpisodeByKey.set(k, e);
      }
      if (e.id) {
        const k = e.id.toLowerCase().trim();
        existingKeys.add(k);
        existingEpisodeByKey.set(k, e);
      }
      if (e.title && e.title.toLowerCase().trim() !== 'vídeo' && e.title.toLowerCase().trim() !== 'video') {
        const k = e.title.toLowerCase().trim();
        existingKeys.add(k);
        existingEpisodeByKey.set(k, e);
      }
    });

    const deletedKeys = new Set<string>(
      (series.deletedEpisodeIds || []).map((id: string) => id.toLowerCase().trim())
    );

    let newEpisodesCount = 0;
    let repairedCount = 0;
    const newEpisodesToAdd: SeriesEpisode[] = [];

    const isPlaceholderEpisodeDuration = (ep: SeriesEpisode): boolean =>
      !ep.duration ||
      !ep.durationSeconds ||
      (ep.duration === '10:00' && ep.durationSeconds === 600) ||
      (ep.duration === '15:00' && ep.durationSeconds === 900);

    for (const v of fetchedVideos) {
      const vid = (v.videoId || extractYouTubeVideoId(v.url) || '').trim();
      const vUrl = (v.url || '').toLowerCase().trim();
      const vTitle = (v.title || '').toLowerCase().trim();
      const vId = (v.id || '').toLowerCase().trim();

      // Skip if in user-deleted episodes blacklist
      if (
        (vid && deletedKeys.has(vid.toLowerCase())) ||
        (vUrl && deletedKeys.has(vUrl)) ||
        (vId && deletedKeys.has(vId)) ||
        (vTitle && deletedKeys.has(vTitle))
      ) {
        continue;
      }

      // Check if already exists; if so, repair placeholder/missing duration with real duration from YouTube
      const isGenericTitle = vTitle === 'vídeo' || vTitle === 'video';
      const matchedEpisode =
        (vid && existingEpisodeByKey.get(vid.toLowerCase())) ||
        (vUrl && existingEpisodeByKey.get(vUrl)) ||
        (vId && existingEpisodeByKey.get(vId)) ||
        (!isGenericTitle && vTitle && existingEpisodeByKey.get(vTitle)) ||
        null;

      if (matchedEpisode) {
        if (isPlaceholderEpisodeDuration(matchedEpisode) && v.durationSeconds > 0 && v.duration) {
          if (matchedEpisode.duration !== v.duration || matchedEpisode.durationSeconds !== v.durationSeconds) {
            matchedEpisode.duration = v.duration;
            matchedEpisode.durationSeconds = v.durationSeconds;
            repairedCount++;
          }
        }
        if (!matchedEpisode.videoId && vid) {
          matchedEpisode.videoId = vid;
        }
        continue;
      }

      const nextNumber = (season1.episodes?.length || 0) + newEpisodesToAdd.length + 1;
      newEpisodesToAdd.push({
        id: `ep-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
        seasonNumber: season1.seasonNumber || 1,
        episodeNumber: nextNumber,
        title: v.title,
        videoId: vid || undefined,
        duration: v.duration || '00:00',
        durationSeconds: v.durationSeconds ?? 0,
        videoUrl: v.url,
        embedUrl: v.embedUrl,
        description: v.description || undefined
      });

      if (vid) existingKeys.add(vid.toLowerCase());
      if (vUrl) existingKeys.add(vUrl);
      if (vTitle) existingKeys.add(vTitle);
      newEpisodesCount++;
    }

    // Enrich any remaining existing episodes with placeholder durations that weren't in the feed
    const remainingPlaceholders = allEpisodes
      .filter((ep) => isPlaceholderEpisodeDuration(ep) && (ep.videoId || extractYouTubeVideoId(ep.videoUrl || ep.embedUrl || '')))
      .slice(0, 40);

    if (remainingPlaceholders.length > 0) {
      const batchSize = 5;
      for (let i = 0; i < remainingPlaceholders.length; i += batchSize) {
        const batch = remainingPlaceholders.slice(i, i + batchSize);
        await Promise.all(
          batch.map(async (ep) => {
            const vid = ep.videoId || extractYouTubeVideoId(ep.videoUrl || ep.embedUrl || '');
            if (!vid) return;
            const info = await fetchVideoDurationFromWatchPage(vid);
            if (info && (ep.duration !== info.duration || ep.durationSeconds !== info.durationSeconds)) {
              ep.duration = info.duration;
              ep.durationSeconds = info.durationSeconds;
              repairedCount++;
            }
            if (!ep.videoId) ep.videoId = vid;
          })
        );
      }
    }

    season1.episodes = [...(season1.episodes || []), ...newEpisodesToAdd];
    series.seasons = seasons;
    const nowIso = new Date().toISOString();
    series.lastSyncedAt = nowIso;
    series.durationsVerifiedAt = nowIso;

    const afterSeriesSnapshot = JSON.stringify({
      ...series,
      lastSyncedAt: undefined,
      durationsVerifiedAt: undefined,
    });
    if (repairedCount === 0 && newEpisodesCount === 0 && afterSeriesSnapshot === beforeSeriesSnapshot) {
      return { series, newEpisodesCount: 0 };
    }

    const savedSeries = db.saveSeries(series);
    if (repairedCount > 0 || newEpisodesCount > 0) {
      console.log(`[YouTube Sync] "${series.title}": +${newEpisodesCount} novo(s), ${repairedCount} duração(ões) corrigida(s).`);
      telegramEvents.emit('metadata-updated', {
        source: 'youtube-sync',
        seriesId: savedSeries.id,
        timestamp: nowIso
      });
    }
    return { series: savedSeries, newEpisodesCount };
  }

  app.post('/api/series/refresh-all', async (_req, res) => {
    try {
      const allSeries = db.getSeries().filter((s) => s.youtubeUrl);
      let totalNewEpisodes = 0;
      const updatedSeriesList: SeriesShow[] = [];

      for (const s of allSeries) {
        try {
          const result = await refreshSingleSeriesInternal(s);
          totalNewEpisodes += result.newEpisodesCount;
          updatedSeriesList.push(result.series);
        } catch (err) {
          console.warn(`[AutoSync] Could not refresh series "${s.title}":`, err);
          updatedSeriesList.push(s);
        }
      }

      res.json({
        success: true,
        refreshedCount: allSeries.length,
        totalNewEpisodes,
        updatedSeries: db.getSeries(),
        lastSyncedAt: new Date().toISOString()
      });
    } catch (error: unknown) {
      console.error('Error refreshing all series:', error);
      res.status(500).json({ error: getErrorMessage(error, 'Erro ao sincronizar séries') });
    }
  });

  app.post('/api/series/:id/refresh', async (req, res) => {
    try {
      const series = db.getSeriesById(req.params.id);
      if (!series) {
        return res.status(404).json({ error: 'Série não encontrada' });
      }
      const result = await refreshSingleSeriesInternal(series);
      res.json({
        success: true,
        series: result.series,
        newEpisodesCount: result.newEpisodesCount,
        lastSyncedAt: new Date().toISOString()
      });
    } catch (error: unknown) {
      console.error('Error refreshing single series:', error);
      res.status(500).json({ error: getErrorMessage(error, 'Erro ao sincronizar série') });
    }
  });

  app.delete('/api/series/:id/episodes/:episodeId', (req, res) => {
    try {
      const result = db.deleteEpisodeFromSeries(req.params.id, req.params.episodeId);
      if (!result) {
        return res.status(404).json({ error: 'Série ou episódio não encontrado' });
      }
      res.json({
        success: true,
        series: result.series,
        deletedEpisode: result.deletedEpisode
      });
    } catch (error: unknown) {
      console.error('Error deleting episode from series:', error);
      res.status(500).json({ error: getErrorMessage(error, 'Erro ao excluir vídeo da série') });
    }
  });

  // Periodic background auto-sync for YouTube series playlists (runs every 1 hour)
  setInterval(async () => {
    try {
      const allSeries = db.getSeries().filter((s) => s.youtubeUrl && s.autoSyncDaily !== false);
      const now = Date.now();
      for (const s of allSeries) {
        const lastSync = s.lastSyncedAt ? new Date(s.lastSyncedAt).getTime() : 0;
        const hoursSinceSync = (now - lastSync) / (1000 * 60 * 60);
        if (hoursSinceSync >= 24) {
          console.log(`[AutoSync] Daily update triggered for YouTube series "${s.title}"...`);
          await refreshSingleSeriesInternal(s).catch(() => {});
        }
      }
    } catch (e) {
      console.warn('[AutoSync] Error in series daily auto-sync interval:', e);
    }
  }, 60 * 60 * 1000);

  // Startup auto-sync check after 6 seconds
  setTimeout(async () => {
    try {
      const allSeries = db.getSeries().filter((s) => s.youtubeUrl && s.autoSyncDaily !== false);
      const now = Date.now();
      for (const s of allSeries) {
        const lastSync = s.lastSyncedAt ? new Date(s.lastSyncedAt).getTime() : 0;
        const hoursSinceSync = (now - lastSync) / (1000 * 60 * 60);
        const episodes = (s.seasons || []).flatMap((sn) => sn.episodes || []);
        const placeholderCount = episodes.filter((ep) => !ep.duration || !ep.durationSeconds || (ep.duration === '10:00' && ep.durationSeconds === 600)).length;
        const needsDurationVerification = !s.durationsVerifiedAt && episodes.length > 0 && placeholderCount > 0;
        const hasManyPlaceholders = episodes.length > 0 && (placeholderCount === episodes.length || placeholderCount >= 3);
        if (hoursSinceSync >= 24 || !s.lastSyncedAt || needsDurationVerification || hasManyPlaceholders) {
          console.log(`[AutoSync] Startup sync check for YouTube series "${s.title}"...`);
          await refreshSingleSeriesInternal(s).catch(() => {});
        }
      }
    } catch (e) {}
  }, 6000);
}
