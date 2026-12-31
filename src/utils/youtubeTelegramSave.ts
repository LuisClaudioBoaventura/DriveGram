import { resolveApiUrl } from './mobileBridge.js';
import type { Course, DriveItem, MovieVideo, RecipeVideo, SeriesShow } from '../types/index.js';

export interface YouTubeSaveProgress {
  progress: number;
  stageLabel: string;
  speed?: string;
}

export interface YouTubeSaveResult<TVideo = MovieVideo | RecipeVideo> {
  success: boolean;
  alreadySaved?: boolean;
  file?: DriveItem;
  series?: SeriesShow;
  course?: Course;
  video?: TVideo;
}

export interface SaveYouTubeToTelegramParams {
  videoUrl: string;
  title?: string;
  targetType: 'series_episode' | 'course_lesson' | 'movie_video' | 'recipe' | 'standalone';
  parentId?: string;
  episodeId?: string;
  lessonId?: string;
  videoId?: string;
  folderId?: string;
}

export function isYouTubeVideoUrl(url?: string | null): boolean {
  if (!url) return false;
  return /(?:youtu\.be\/|youtube\.com\/(?:embed\/|v\/|watch\?v=|watch\?.+&v=|shorts\/))([a-zA-Z0-9_-]{11})/i.test(url);
}

export function saveYouTubeVideoToTelegram(
  params: SaveYouTubeToTelegramParams & { targetType: 'recipe' },
  onProgress?: (info: YouTubeSaveProgress) => void
): Promise<YouTubeSaveResult<RecipeVideo>>;
export function saveYouTubeVideoToTelegram(
  params: SaveYouTubeToTelegramParams & { targetType: 'movie_video' },
  onProgress?: (info: YouTubeSaveProgress) => void
): Promise<YouTubeSaveResult<MovieVideo>>;
export function saveYouTubeVideoToTelegram(
  params: SaveYouTubeToTelegramParams,
  onProgress?: (info: YouTubeSaveProgress) => void
): Promise<YouTubeSaveResult<MovieVideo | RecipeVideo>>;
export async function saveYouTubeVideoToTelegram(
  params: SaveYouTubeToTelegramParams,
  onProgress?: (info: YouTubeSaveProgress) => void
): Promise<YouTubeSaveResult<MovieVideo | RecipeVideo>> {
  const uploadId = `yt-save-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
  let stopped = false;

  const pollInterval = onProgress
    ? setInterval(async () => {
        if (stopped) return;
        try {
          const res = await fetch(resolveApiUrl(`/api/uploads/progress/${uploadId}`));
          if (res.ok) {
            const data = await res.json();
            if (data && typeof data.progress === 'number') {
              onProgress({
                progress: data.progress,
                stageLabel: data.stageLabel || 'Processando...',
                speed: data.speed
              });
            }
          }
        } catch {
          // Ignore transient poll errors
        }
      }, 650)
    : null;

  try {
    onProgress?.({
      progress: 2,
      stageLabel: 'Iniciando download do YouTube...'
    });

    const response = await fetch(resolveApiUrl('/api/youtube/save-to-telegram'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...params, uploadId })
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data?.error || 'Falha ao salvar vídeo no Telegram');
    }

    onProgress?.({
      progress: 100,
      stageLabel: 'Salvo no Telegram!'
    });

    return data;
  } finally {
    stopped = true;
    if (pollInterval) clearInterval(pollInterval);
  }
}
