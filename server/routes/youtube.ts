import fs from 'fs';
import path from 'path';
import type express from 'express';
import type { db as dbInstance } from '../database.js';
import type { telegramService as telegramServiceInstance } from '../telegram.js';
import type { ServerUploadProgress } from '../index.js';
import type { AudioShow, Course, DriveItem, MovieVideo, RecipeVideo, SeriesShow } from '../../src/types/index.js';
import { parseYouTubeUrl, extractYouTubeVideoId, type YouTubeVideoItem } from '../youtube-parser.js';
import { downloadYouTubeVideoToFile } from '../youtube-downloader.js';
import { getErrorMessage } from '../utils/errors.js';

type YouTubeImportResponse =
  | { success: true; targetType: 'course'; item: Course }
  | { success: true; targetType: 'podcast'; item: AudioShow }
  | { success: true; targetType: 'series'; item: SeriesShow }
  | { success: true; targetType: 'recipe'; item: RecipeVideo | undefined; items: RecipeVideo[] }
  | { success: true; targetType: 'video'; items: MovieVideo[] };

interface YouTubeSaveTaskResult {
  success: true;
  alreadySaved?: boolean;
  file: DriveItem;
  series?: SeriesShow;
  course?: Course;
  video?: MovieVideo | RecipeVideo;
}

export interface YouTubeRouteDeps {
  db: typeof dbInstance;
  telegramService: typeof telegramServiceInstance;
  activeUploadsMap: Map<string, ServerUploadProgress>;
  uploadsDir: string;
}

export function registerYouTubeRoutes(
  app: express.Express,
  { db, telegramService, activeUploadsMap, uploadsDir }: YouTubeRouteDeps
): void {
  // ==========================================
  // YOUTUBE PARSER & IMPORTER ENDPOINTS
  // ==========================================
  app.post('/api/youtube/parse', async (req, res) => {
    try {
      const url = (req.body?.url || req.query?.url) as string;
      if (!url) {
        return res.status(400).json({ error: 'URL do YouTube é obrigatória' });
      }
      const result = await parseYouTubeUrl(url);
      res.json(result);
    } catch (error: unknown) {
      console.error('Error parsing YouTube URL:', error);
      res.status(500).json({ error: getErrorMessage(error, 'Falha ao processar link do YouTube') });
    }
  });

  app.post('/api/youtube/import', async (req, res) => {
    const uploadId = req.body.uploadId;
    try {
      const {
        url,
        targetType, // 'course' | 'podcast' | 'series' | 'video'
        title,
        author,
        description,
        coverImage,
        folderId,
        category,
        selectedVideos
      } = req.body;

      if (!title || !title.trim()) {
        return res.status(400).json({ error: 'Título é obrigatório' });
      }
      const videos: YouTubeVideoItem[] = Array.isArray(selectedVideos) && selectedVideos.length > 0 ? selectedVideos : [];
      if (videos.length === 0) {
        return res.status(400).json({ error: 'Selecione ao menos um vídeo para importar' });
      }

      if (uploadId) {
        activeUploadsMap.set(uploadId, {
          uploadId,
          fileName: `[YouTube] ${title.trim()}`,
          size: videos.length,
          transferred: 0,
          progress: 15,
          speed: 'Conectando...',
          stage: 'local',
          stageLabel: '1/3 • Obtendo metadados e miniaturas...',
          updatedAt: Date.now()
        });
      }

      // Use raw cover URL immediately so import completes fast; upload cover to Telegram in background
      const rawCoverUrl = coverImage || videos[0]?.thumbnail || 'https://images.unsplash.com/photo-1516321318423-f06f85e504b3?w=800&auto=format&fit=crop&q=60';
      const finalCoverUrl = rawCoverUrl;

      if (uploadId) {
        activeUploadsMap.set(uploadId, {
          uploadId,
          fileName: `[YouTube] ${title.trim()}`,
          size: videos.length,
          transferred: Math.round(videos.length * 0.7),
          progress: 75,
          speed: 'Organizando...',
          stage: 'cloud',
          stageLabel: '2/2 • Criando biblioteca e itens no DriveGram...',
          updatedAt: Date.now()
        });
      }

      let responseData: YouTubeImportResponse;

      // 1. IMPORT AS COURSE
      if (targetType === 'course') {
        const courseFolder = db.getOrCreateCourseFolder(title, folderId || undefined);
        const finalFolderId = courseFolder.id;

        const newCourse = db.saveCourse({
          title: title.trim(),
          instructor: author || 'YouTube',
          category: category || 'Tecnologia & Programação',
          description: description || '',
          coverImage: finalCoverUrl,
          folderId: finalFolderId,
          modules: [
            {
              id: `mod-${Date.now()}-1`,
              title: 'Aulas do Conteúdo',
              order: 1,
              lessons: videos.map((v, idx) => ({
                id: `les-${Date.now()}-${idx}`,
                title: v.title,
                duration: v.duration || '00:00',
                durationSeconds: v.durationSeconds ?? 0,
                videoUrl: v.url,
                embedUrl: v.embedUrl,
                order: idx + 1,
                isCompleted: false
              }))
            }
          ]
        });

        responseData = { success: true, targetType: 'course', item: newCourse };
      } else if (targetType === 'podcast' || targetType === 'audio') {
        // 2. IMPORT AS PODCAST / AUDIO SHOW
        const podcastFolder = db.getOrCreatePodcastFolder(
          { id: '', title: title.trim(), showType: 'podcast', tracks: [], createdAt: '', updatedAt: '' },
          folderId || undefined
        );
        const finalFolderId = podcastFolder.id;

        const newShow = db.saveAudioShow({
          title: title.trim(),
          artist: author || 'YouTube',
          host: author || 'YouTube',
          showType: 'podcast',
          category: category || 'Podcasts',
          genre: 'YouTube Podcast',
          description: description || '',
          coverImage: finalCoverUrl,
          folderId: finalFolderId,
          tracks: videos.map((v, idx) => ({
            id: `track-${Date.now()}-${idx}`,
            title: v.title,
            artist: author || 'YouTube',
            duration: v.duration || '00:00',
            durationSeconds: v.durationSeconds ?? 0,
            audioUrl: v.url,
            embedUrl: v.embedUrl,
            order: idx + 1,
            trackNumber: idx + 1,
            releaseDate: v.publishedAt || new Date().toISOString()
          }))
        });

        responseData = { success: true, targetType: 'podcast', item: newShow };
      } else if (targetType === 'series') {
        // 3. IMPORT AS SERIES / TV SHOW
        const seriesFolder = db.getOrCreateSeriesFolder(title, folderId || undefined);
        const finalFolderId = seriesFolder.id;

        const newSeries = db.saveSeries({
          title: title.trim(),
          network: author || 'YouTube',
          genre: 'Web Série',
          category: category || 'Séries',
          description: description || '',
          coverImage: finalCoverUrl,
          folderId: finalFolderId,
          youtubeUrl: url,
          lastSyncedAt: new Date().toISOString(),
          autoSyncDaily: true,
          deletedEpisodeIds: [],
          seasons: [
            {
              id: `season-${Date.now()}-1`,
              seasonNumber: 1,
              title: 'Temporada 1',
              episodes: videos.map((v, idx) => ({
                id: `ep-${Date.now()}-${idx}`,
                seasonNumber: 1,
                episodeNumber: idx + 1,
                title: v.title,
                videoId: v.videoId || extractYouTubeVideoId(v.url) || undefined,
                duration: v.duration || '00:00',
                durationSeconds: v.durationSeconds ?? 0,
                videoUrl: v.url,
                embedUrl: v.embedUrl,
                description: v.description || undefined
              }))
            }
          ]
        });

        responseData = { success: true, targetType: 'series', item: newSeries };
      } else if (targetType === 'recipe') {
        // 4. IMPORT AS RECIPES
        const recipeFolder = db.getOrCreateRecipeFolder(category || undefined, folderId || undefined);
        const finalFolderId = recipeFolder.id;

        const savedRecipes = [];
        for (const v of videos) {
          let itemCover = finalCoverUrl;
          if (videos.length > 1 && v.thumbnail) {
            itemCover = v.thumbnail;
          }
          const newRecipe = db.saveRecipe({
            title: videos.length === 1 ? title.trim() : v.title,
            author: v.author || author || 'YouTube',
            sourcePlatform: 'youtube',
            sourceUrl: v.url,
            videoUrl: v.url,
            embedUrl: v.embedUrl,
            category: category || 'Outros',
            description: v.description || description || '',
            coverImage: itemCover,
            folderId: finalFolderId,
            duration: v.duration,
            durationSeconds: v.durationSeconds,
            difficulty: 'facil',
            tags: ['YouTube']
          }, true);
          savedRecipes.push(newRecipe);
        }
        if (savedRecipes.length > 0) {
          db.saveDatabase();
        }
        responseData = {
          success: true,
          targetType: 'recipe',
          item: savedRecipes[0],
          items: savedRecipes
        };
      } else {
        // 5. IMPORT AS MOVIE VIDEOS
        const videoFolder = db.getOrCreateVideoFolder(videos.length > 1 ? title : undefined, folderId || undefined);
        const finalFolderId = videoFolder.id;

        const savedVideos = [];
        for (const v of videos) {
          const newVid = db.saveVideo({
            title: v.title,
            director: author || 'YouTube',
            category: category || 'Vídeos',
            genre: 'YouTube',
            description: v.description || description || '',
            coverImage: v.thumbnail || finalCoverUrl,
            folderId: finalFolderId,
            videoUrl: v.url,
            embedUrl: v.embedUrl,
            duration: v.duration
          }, true);
          savedVideos.push(newVid);
        }
        if (savedVideos.length > 0) {
          db.saveDatabase();
        }
        responseData = { success: true, targetType: 'video', items: savedVideos };
      }

      // Upload cover to Telegram in the background without blocking import response
      if (rawCoverUrl && /^https?:\/\//i.test(rawCoverUrl)) {
        const capturedResponse = responseData;
        const capturedTitle = title.trim();
        const capturedType = targetType;
        (async () => {
          try {
            const coverResult = await telegramService.uploadCoverToTelegram(rawCoverUrl, capturedTitle, 'youtube_' + capturedType);
            const telegramCoverUrl = coverResult.messageId
              ? `/api/covers/telegram/${coverResult.messageId}?fallback=${encodeURIComponent(rawCoverUrl)}`
              : coverResult.filePath
                ? `/api/covers/local/${coverResult.filePath}?fallback=${encodeURIComponent(rawCoverUrl)}`
                : null;

            if (!telegramCoverUrl || telegramCoverUrl === rawCoverUrl) return;

            if (capturedResponse.targetType === 'course' && capturedResponse.item?.id) {
              const existing = db.getCourseById(capturedResponse.item.id);
              if (existing) db.saveCourse({ ...existing, coverImage: telegramCoverUrl });
            } else if (capturedResponse.targetType === 'podcast' && capturedResponse.item?.id) {
              const existing = db.getAudioShowById(capturedResponse.item.id);
              if (existing) db.saveAudioShow({ ...existing, coverImage: telegramCoverUrl });
            } else if (capturedResponse.targetType === 'series' && capturedResponse.item?.id) {
              const existing = db.getSeriesById(capturedResponse.item.id);
              if (existing) db.saveSeries({ ...existing, coverImage: telegramCoverUrl });
            } else if (capturedResponse.targetType === 'recipe') {
              let changed = false;
              for (const item of capturedResponse.items) {
                const existing = db.getRecipeById(item.id);
                if (existing && existing.coverImage === rawCoverUrl) {
                  db.saveRecipe({ ...existing, coverImage: telegramCoverUrl }, true);
                  changed = true;
                }
              }
              if (changed) db.saveDatabase();
            } else if (capturedResponse.targetType === 'video') {
              let changed = false;
              for (const item of capturedResponse.items) {
                const existing = db.getVideos().find((v) => v.id === item.id);
                if (existing && existing.coverImage === rawCoverUrl) {
                  db.saveVideo({ ...existing, coverImage: telegramCoverUrl }, true);
                  changed = true;
                }
              }
              if (changed) db.saveDatabase();
            }
          } catch (covErr) {
            console.warn('Background YouTube cover sync failed:', covErr);
          }
        })();
      }

      if (uploadId) {
        activeUploadsMap.set(uploadId, {
          uploadId,
          fileName: `[YouTube] ${title.trim()}`,
          size: videos.length,
          transferred: videos.length,
          progress: 100,
          speed: 'Concluído',
          stage: 'completed',
          stageLabel: 'Salvo com sucesso no DriveGram!',
          updatedAt: Date.now()
        });
        setTimeout(() => activeUploadsMap.delete(uploadId), 8000);
      }

      return res.json(responseData);
    } catch (error: unknown) {
      const message = getErrorMessage(error, 'Falha ao importar conteúdo do YouTube');
      if (uploadId) {
        activeUploadsMap.set(uploadId, {
          uploadId,
          fileName: 'Importação YouTube',
          size: 0,
          transferred: 0,
          progress: 0,
          speed: 'Erro',
          stage: 'error',
          stageLabel: message,
          updatedAt: Date.now()
        });
        setTimeout(() => activeUploadsMap.delete(uploadId), 8000);
      }
      console.error('Error importing YouTube content:', error);
      res.status(500).json({ error: message });
    }
  });

  const inFlightYouTubeSavesMap = new Map<string, Promise<YouTubeSaveTaskResult>>();

  app.post('/api/youtube/save-to-telegram', async (req, res) => {
    const {
      videoUrl,
      title,
      targetType, // 'series_episode' | 'course_lesson' | 'movie_video' | 'standalone'
      parentId,   // seriesId or courseId
      episodeId,
      lessonId,
      videoId,    // MovieVideo.id
      folderId,
      uploadId: providedUploadId
    } = req.body || {};

    const ytId = videoUrl ? extractYouTubeVideoId(String(videoUrl)) : null;
    if (!videoUrl || !ytId) {
      return res.status(400).json({ error: 'URL ou ID do YouTube inválido ou não informado.' });
    }

    const dedupeKey = `${targetType || 'standalone'}:${episodeId || lessonId || videoId || ytId}`;
    const existingTask = inFlightYouTubeSavesMap.get(dedupeKey);
    if (existingTask) {
      try {
        const result = await existingTask;
        return res.json(result);
      } catch (err: unknown) {
        return res.status(500).json({ error: getErrorMessage(err, 'Falha ao salvar vídeo no Telegram') });
      }
    }

    const uploadId = providedUploadId || `yt-save-${ytId}-${Date.now()}`;
    const displayTitle = (title || `YouTube-${ytId}`).trim();

    const runSaveTask = async (): Promise<YouTubeSaveTaskResult> => {
      // 1. Check if already saved in DB
      const allNonTrashFiles = db.getAllFiles().filter((f) => !f.isTrash);
      if (targetType === 'series_episode' && parentId && episodeId) {
        const s = db.getSeries().find((x) => x.id === parentId);
        const ep = s?.seasons?.flatMap((sn) => sn.episodes || []).find((e) => e.id === episodeId);
        if (ep?.fileId) {
          const existingFile = allNonTrashFiles.find((f) => f.id === ep.fileId);
          if (existingFile) {
            return { success: true, alreadySaved: true, file: existingFile, series: s };
          }
        }
      } else if (targetType === 'course_lesson' && parentId && lessonId) {
        const c = db.getCourses().find((x) => x.id === parentId);
        const lesson = c?.modules?.flatMap((m) => m.lessons || []).find((l) => l.id === lessonId);
        if (lesson?.fileId) {
          const existingFile = allNonTrashFiles.find((f) => f.id === lesson.fileId);
          if (existingFile) {
            return { success: true, alreadySaved: true, file: existingFile, course: c };
          }
        }
      } else if (targetType === 'movie_video' && videoId) {
        const v = db.getVideos().find((x) => x.id === videoId);
        if (v?.fileId) {
          const existingFile = allNonTrashFiles.find((f) => f.id === v.fileId);
          if (existingFile) {
            return { success: true, alreadySaved: true, file: existingFile, video: v };
          }
        }
      } else if (targetType === 'recipe' && videoId) {
        const r = db.getRecipeById(videoId);
        if (r?.fileId) {
          const existingFile = allNonTrashFiles.find((f) => f.id === r.fileId);
          if (existingFile) {
            return { success: true, alreadySaved: true, file: existingFile, video: r };
          }
        }
      }

      // 2. Verify Telegram connection before downloading large video (unless in demo mode)
      const settings = db.getData().settings;
      if (settings.telegramSession) {
        const client = await telegramService.ensureClient();
        if (!client) {
          throw new Error('Telegram não conectado. Conecte sua conta nas Configurações antes de salvar vídeos.');
        }
      }

      activeUploadsMap.set(uploadId, {
        uploadId,
        fileName: displayTitle,
        size: 0,
        transferred: 0,
        progress: 3,
        speed: 'Conectando...',
        stage: 'local',
        stageLabel: '1/2 • Baixando vídeo do YouTube...',
        updatedAt: Date.now()
      });

      // 3. Download video from YouTube to uploadsDir
      const dlResult = await downloadYouTubeVideoToFile(String(videoUrl), uploadsDir, {
        titleOverride: displayTitle,
        onProgress: (info) => {
          const mappedProgress = Math.max(5, Math.min(48, Math.round(info.percent * 0.48)));
          activeUploadsMap.set(uploadId, {
            uploadId,
            fileName: `${displayTitle}.mp4`,
            size: info.totalBytes,
            transferred: info.downloadedBytes,
            progress: mappedProgress,
            speed: info.speedLabel,
            stage: 'local',
            stageLabel: `1/2 • Baixando do YouTube (${info.percent}%)...`,
            updatedAt: Date.now()
          });
        }
      });

      // 4. Resolve target folderId
      let targetFolderId: string | null = folderId || null;
      let targetSeries: SeriesShow | undefined = undefined;
      let targetCourse: Course | undefined = undefined;
      let targetVideo: MovieVideo | undefined = undefined;
      let targetRecipe: RecipeVideo | undefined = undefined;

      if (targetType === 'series_episode' && parentId) {
        targetSeries = db.getSeries().find((x) => x.id === parentId);
        if (targetSeries) {
          targetFolderId = targetSeries.folderId || db.getOrCreateSeriesFolder(targetSeries.title).id;
          if (!targetSeries.folderId && targetFolderId) {
            targetSeries.folderId = targetFolderId;
          }
        }
      } else if (targetType === 'course_lesson' && parentId) {
        targetCourse = db.getCourses().find((x) => x.id === parentId);
        if (targetCourse) {
          targetFolderId = targetCourse.folderId || db.getOrCreateCourseFolder(targetCourse.title).id;
          if (!targetCourse.folderId && targetFolderId) {
            targetCourse.folderId = targetFolderId;
          }
        }
      } else if (targetType === 'movie_video' && videoId) {
        targetVideo = db.getVideos().find((x) => x.id === videoId);
        if (targetVideo) {
          targetFolderId = targetVideo.folderId || null;
        }
      } else if (targetType === 'recipe' && videoId) {
        targetRecipe = db.getRecipeById(videoId);
        if (targetRecipe) {
          const existingFolder = targetRecipe.folderId ? db.getFolderById(targetRecipe.folderId) : null;
          targetFolderId = (existingFolder && !existingFolder.isTrash)
            ? existingFolder.id
            : db.getOrCreateRecipeFolder().id;
        }
      }

      // 5. Upload to Telegram Saved Messages
      activeUploadsMap.set(uploadId, {
        uploadId,
        fileName: dlResult.fileName,
        size: dlResult.size,
        transferred: 0,
        progress: 50,
        speed: 'Conectando ao Telegram...',
        stage: 'cloud',
        stageLabel: '2/2 • Enviando para o Telegram (0%)...',
        updatedAt: Date.now()
      });

      const caption = db.buildTelegramCaption({
        name: dlResult.fileName,
        size: dlResult.size,
        parentId: targetFolderId,
        type: 'video',
        mimeType: dlResult.mimeType
      });

      const uploadStart = Date.now();
      const telegramResult = await telegramService.uploadToSavedMessages(
        dlResult.filePath,
        dlResult.fileName,
        caption,
        (percent: number) => {
          const transferred = Math.round((percent / 100) * dlResult.size);
          const elapsedSec = (Date.now() - uploadStart) / 1000;
          const speedMBs = elapsedSec > 0 ? ((transferred / (1024 * 1024)) / elapsedSec).toFixed(1) : '1.0';
          const mappedProgress = 50 + Math.round(percent * 0.49);

          activeUploadsMap.set(uploadId, {
            uploadId,
            fileName: dlResult.fileName,
            size: dlResult.size,
            transferred,
            progress: mappedProgress,
            speed: `${speedMBs} MB/s`,
            stage: 'cloud',
            stageLabel: `2/2 • Enviando para o Telegram (${percent}%)...`,
            updatedAt: Date.now()
          });
        }
      );

      if (!telegramResult.success) {
        try { if (fs.existsSync(dlResult.filePath)) fs.unlinkSync(dlResult.filePath); } catch {}
        throw new Error(telegramResult.error || 'Falha ao enviar vídeo para o Telegram.');
      }

      // 6. Register DriveItem in database (skip redundant DB write when linking to a library entity next)
      const willSaveLinkedEntity =
        (targetType === 'series_episode' && Boolean(targetSeries && episodeId)) ||
        (targetType === 'course_lesson' && Boolean(targetCourse && lessonId)) ||
        (targetType === 'movie_video' && Boolean(targetVideo)) ||
        (targetType === 'recipe' && Boolean(targetRecipe));

      const newFile = db.createFile({
        name: dlResult.fileName,
        parentId: targetFolderId,
        size: dlResult.size,
        mimeType: dlResult.mimeType,
        extension: 'mp4',
        type: 'video',
        telegramMeta: {
          messageId: telegramResult.messageId,
          chatId: 'me',
          fileSize: dlResult.size,
          mimeType: dlResult.mimeType,
          telegramFileName: dlResult.diskFileName,
          uploadDate: new Date().toISOString(),
          isUploadedToTelegram: telegramResult.success
        },
        courseId: targetType === 'course_lesson' ? parentId : undefined,
        lessonId: targetType === 'course_lesson' ? lessonId : undefined
      }, willSaveLinkedEntity);

      // 7. Link fileId to the corresponding SeriesEpisode / Lesson / MovieVideo
      let updatedSeries: SeriesShow | undefined = undefined;
      let updatedCourse: Course | undefined = undefined;
      let updatedVideo: MovieVideo | RecipeVideo | undefined = undefined;

      if (targetType === 'series_episode' && targetSeries && episodeId) {
        for (const season of targetSeries.seasons || []) {
          const ep = (season.episodes || []).find((e) => e.id === episodeId);
          if (ep) {
            ep.fileId = newFile.id;
            if (dlResult.durationSeconds && !ep.durationSeconds) {
              ep.durationSeconds = dlResult.durationSeconds;
            }
            break;
          }
        }
        updatedSeries = db.saveSeries(targetSeries);
      } else if (targetType === 'course_lesson' && targetCourse && lessonId) {
        for (const mod of targetCourse.modules || []) {
          const lesson = (mod.lessons || []).find((l) => l.id === lessonId);
          if (lesson) {
            lesson.fileId = newFile.id;
            if (dlResult.durationSeconds && !lesson.durationSeconds) {
              lesson.durationSeconds = dlResult.durationSeconds;
            }
            break;
          }
        }
        updatedCourse = db.saveCourse(targetCourse);
      } else if (targetType === 'movie_video' && targetVideo) {
        targetVideo.fileId = newFile.id;
        if (dlResult.durationSeconds && !targetVideo.durationSeconds) {
          targetVideo.durationSeconds = dlResult.durationSeconds;
        }
        updatedVideo = db.saveVideo(targetVideo);
      } else if (targetType === 'recipe' && targetRecipe) {
        targetRecipe.fileId = newFile.id;
        if (targetFolderId && targetRecipe.folderId !== targetFolderId) {
          targetRecipe.folderId = targetFolderId;
        }
        if (dlResult.durationSeconds && !targetRecipe.durationSeconds) {
          targetRecipe.durationSeconds = dlResult.durationSeconds;
        }
        updatedVideo = db.saveRecipe(targetRecipe);
      }

      // 8. Sync metadata manifest to Telegram in background
      telegramService.syncMetadataToTelegram().catch(() => {});

      activeUploadsMap.set(uploadId, {
        uploadId,
        fileName: dlResult.fileName,
        size: dlResult.size,
        transferred: dlResult.size,
        progress: 100,
        speed: 'Concluído',
        stage: 'completed',
        stageLabel: 'Salvo no Telegram com sucesso!',
        updatedAt: Date.now()
      });
      setTimeout(() => activeUploadsMap.delete(uploadId), 8000);

      return {
        success: true,
        file: newFile,
        series: updatedSeries,
        course: updatedCourse,
        video: updatedVideo
      };
    };

    const taskPromise = runSaveTask().catch((error: unknown) => {
      activeUploadsMap.set(uploadId, {
        uploadId,
        fileName: displayTitle,
        size: 0,
        transferred: 0,
        progress: 0,
        speed: 'Erro',
        stage: 'error',
        stageLabel: getErrorMessage(error, 'Falha ao salvar no Telegram'),
        updatedAt: Date.now()
      });
      setTimeout(() => activeUploadsMap.delete(uploadId), 8000);
      throw error;
    }).finally(() => {
      inFlightYouTubeSavesMap.delete(dedupeKey);
    });

    inFlightYouTubeSavesMap.set(dedupeKey, taskPromise);

    try {
      const result = await taskPromise;
      return res.json(result);
    } catch (error: unknown) {
      console.error('[YouTube SaveToTelegram] Error:', error);
      return res.status(500).json({ error: getErrorMessage(error, 'Falha ao salvar vídeo do YouTube no Telegram') });
    }
  });
}
