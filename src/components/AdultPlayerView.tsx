import React, { useRef, useState, useEffect } from 'react';
import { 
  ArrowLeft, 
  Play, 
  Pause, 
  Volume2, 
  VolumeX, 
  Maximize, 
  RotateCcw, 
  FastForward, 
  Download, 
  Edit3, 
  Bookmark, 
  Lock, 
  Flame, 
  Film, 
  LockKeyhole,
  Star,
  SkipBack,
  SkipForward,
  ListMusic,
  CheckCircle2,
  Shuffle,
  User,
  UserPlus,
  Plus,
  X,
  Camera,
  Check,
  Cast,
  Search
} from 'lucide-react';
import { AdultVideo, AdultPerformer, DriveItem } from '../types/index.js';
import { PerformerDetailModal } from './PerformerDetailModal.js';
import { VideoDownloadModal } from './VideoDownloadModal.js';
import { CastModal } from './CastModal.js';
import { MarqueeTitle } from './MarqueeTitle.js';
import { resolveApiUrl } from '../utils/mobileBridge.js';
import {
  MAX_STREAM_RETRY_ATTEMPTS,
  buildCacheBustedStreamUrl,
  computeSafeResumePosition,
  getStreamRetryDelayMs,
  normalizePendingResume,
} from '../utils/streamPlayback.js';
import { captureVideoMidFrame } from '../utils/videoFrameCapture.js';
import { appendAdultVaultToken } from '../hooks/useAdultVault.js';

interface AdultPlayerViewProps {
  video: AdultVideo;
  playlist?: AdultVideo[];
  allFiles: DriveItem[];
  performers?: AdultPerformer[];
  allVideos?: AdultVideo[];
  onBackToCatalog: () => void;
  onUpdateProgress: (videoId: string, seconds: number, isCompleted?: boolean) => Promise<void>;
  onToggleFavorite?: (videoId: string) => Promise<boolean>;
  onSelectVideoInPlaylist?: (video: AdultVideo) => void;
  onOpenEditModal?: () => void;
  onLockVault?: () => void;
  onAddPerformerToVideo?: (videoId: string, performerName: string) => Promise<void>;
  onRemovePerformerFromVideo?: (videoId: string, performerName: string) => Promise<void>;
  onOpenNewPerformerModal?: () => void;
  onTogglePerformerFavorite?: (id: string) => Promise<boolean>;
  onUpdateCoverImage?: (videoId: string, coverDataUrl: string) => Promise<void>;
}

export const AdultPlayerView: React.FC<AdultPlayerViewProps> = ({
  video,
  playlist = [],
  allFiles,
  performers = [],
  allVideos = [],
  onBackToCatalog,
  onUpdateProgress,
  onToggleFavorite,
  onSelectVideoInPlaylist,
  onOpenEditModal,
  onLockVault,
  onAddPerformerToVideo,
  onRemovePerformerFromVideo,
  onOpenNewPerformerModal,
  onTogglePerformerFavorite,
  onUpdateCoverImage
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [isBuffering, setIsBuffering] = useState(false);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [duration, setDuration] = useState<number>(0);
  const hasPlayedRef = useRef(false);
  const isLockingRef = useRef(false);
  const retryCountRef = useRef(0);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingResumeRef = useRef<number | null>(null);
  const [showPlaylistDrawer, setShowPlaylistDrawer] = useState<boolean>(false);
  const [isFav, setIsFav] = useState<boolean>(!!video.isFavorite);
  const [isAddPerformerOpen, setIsAddPerformerOpen] = useState<boolean>(false);
  const [performerSearchQuery, setPerformerSearchQuery] = useState<string>('');
  const [selectedPerformerForDetail, setSelectedPerformerForDetail] = useState<AdultPerformer | null>(null);
  const [justCapturedCover, setJustCapturedCover] = useState<boolean>(false);
  const [isDownloadModalOpen, setIsDownloadModalOpen] = useState<boolean>(false);
  const [isCastModalOpen, setIsCastModalOpen] = useState<boolean>(false);
  const addPerformerPopoverRef = useRef<HTMLDivElement>(null);

  const [localPerformers, setLocalPerformers] = useState<string[]>(() => {
    return video.performers ? video.performers.split(',').map(s => s.trim()).filter(Boolean) : [];
  });

  useEffect(() => {
    setIsFav(!!video.isFavorite);
  }, [video.id, video.isFavorite]);

  useEffect(() => {
    setLocalPerformers(
      video.performers ? video.performers.split(',').map(s => s.trim()).filter(Boolean) : []
    );
  }, [video.id, video.performers]);

  useEffect(() => {
    if (!isAddPerformerOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (addPerformerPopoverRef.current && !addPerformerPopoverRef.current.contains(e.target as Node)) {
        setIsAddPerformerOpen(false);
        setPerformerSearchQuery('');
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isAddPerformerOpen]);

  const currentIndex = playlist.findIndex(v => v.id === video.id);
  const hasPrev = currentIndex > 0;
  const hasNext = currentIndex >= 0 && currentIndex < playlist.length - 1;

  const videoFile = video.fileId ? allFiles.find(f => f.id === video.fileId) : null;
  const activeMediaId = videoFile?.id || video.fileId || '';
  const streamUrl = activeMediaId
    ? appendAdultVaultToken(resolveApiUrl(`/api/stream/${activeMediaId}`))
    : '';

  useEffect(() => {
    hasPlayedRef.current = false;
    retryCountRef.current = 0;
    setStreamError(null);
    pendingResumeRef.current = normalizePendingResume(video.lastPositionSeconds);

    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }

    if (videoRef.current && pendingResumeRef.current && videoRef.current.readyState >= 1) {
      const safePos = computeSafeResumePosition(pendingResumeRef.current, videoRef.current.duration);
      if (safePos !== null) {
        videoRef.current.currentTime = safePos;
      }
      pendingResumeRef.current = null;
    }

    return () => {
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
    };
  }, [video.id, video.fileId]);

  const handleTimeUpdate = () => {
    if (!videoRef.current) return;
    const curr = videoRef.current.currentTime;
    setCurrentTime(curr);
    if (videoRef.current.duration) {
      setDuration(videoRef.current.duration);
    }
  };

  const handlePauseOrEnded = async (isEnded = false, force = false): Promise<void> => {
    if (!videoRef.current) return;
    if (isLockingRef.current && !force) return;
    const curr = Math.floor(videoRef.current.currentTime);
    const dur = videoRef.current.duration || 0;
    const isFinished = isEnded || (dur > 0 && curr >= dur - 15);
    await onUpdateProgress(video.id, curr, isFinished);
  };

  const handleToggleFav = async () => {
    if (!onToggleFavorite) return;
    const nextState = !isFav;
    setIsFav(nextState);
    await onToggleFavorite(video.id);
  };

  const handleSpeedChange = (speed: number) => {
    setPlaybackRate(speed);
    if (videoRef.current) {
      videoRef.current.playbackRate = speed;
    }
  };

  const handleSelectPerformer = async (performerOrName: AdultPerformer | string) => {
    const name = typeof performerOrName === 'string' ? performerOrName.trim() : performerOrName.name.trim();
    if (!name) return;
    if (!localPerformers.some(p => p.toLowerCase() === name.toLowerCase())) {
      setLocalPerformers(prev => [...prev, name]);
    }
    setPerformerSearchQuery('');
    setIsAddPerformerOpen(false);
    if (onAddPerformerToVideo) {
      await onAddPerformerToVideo(video.id, name);
    }
  };

  // Performers registered in vault that can be linked to this video
  const availablePerformers = performers.filter(p => {
    const isAlreadyLinked = localPerformers.some(
      lp => lp.toLowerCase() === p.name.toLowerCase() || (p.aka && lp.toLowerCase() === p.aka.toLowerCase())
    );
    if (isAlreadyLinked) return false;

    const q = performerSearchQuery.trim().toLowerCase();
    if (!q) return true;

    return (
      p.name.toLowerCase().includes(q) ||
      (p.aka && p.aka.toLowerCase().includes(q)) ||
      (p.nationality && p.nationality.toLowerCase().includes(q))
    );
  });

  const handleCaptureFrameAsCover = async () => {
    if (!onUpdateCoverImage) return;
    try {
      const captureUrl = activeMediaId
        ? appendAdultVaultToken(resolveApiUrl(`/api/stream/${activeMediaId}`))
        : '';
      let dataUrl: string | null = null;

      // 1. Tenta capturar diretamente do elemento <video> em reprodução se estiver disponível
      if (videoRef.current) {
        try {
          const v = videoRef.current;
          const canvas = document.createElement('canvas');
          canvas.width = v.videoWidth || 640;
          canvas.height = v.videoHeight || 360;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
            dataUrl = canvas.toDataURL('image/jpeg', 0.92);
          }
        } catch (canvasErr) {
          console.warn('[AdultPlayerView] Direct canvas capture was tainted, attempting fallback capture:', canvasErr);
        }
      }

      // 2. Se a captura direta falhou por política de segurança de canvas, usa captureVideoMidFrame com crossOrigin explícito
      if (!dataUrl && captureUrl) {
        const currentProgressPct = videoRef.current?.duration 
          ? (videoRef.current.currentTime / videoRef.current.duration) 
          : 0.5;
        dataUrl = await captureVideoMidFrame(captureUrl, currentProgressPct);
      }

      if (dataUrl) {
        await onUpdateCoverImage(video.id, dataUrl);
        setJustCapturedCover(true);
        setTimeout(() => setJustCapturedCover(false), 3000);
      }
    } catch (err) {
      console.error('Error capturing video frame as cover:', err);
    }
  };

  const handleRemovePerformer = async (e: React.MouseEvent, name: string) => {
    e.stopPropagation();
    const trimmed = name.trim();
    setLocalPerformers(prev => prev.filter(p => p.toLowerCase() !== trimmed.toLowerCase()));
    if (onRemovePerformerFromVideo) {
      await onRemovePerformerFromVideo(video.id, trimmed);
    }
  };

  return (
    <div className="flex-1 flex flex-col h-full bg-gray-50 dark:bg-black text-gray-900 dark:text-gray-100 overflow-y-auto select-none">
      {/* Slim Top Navbar with Icon-Only Actions */}
      <div className="sticky top-0 z-30 flex items-center justify-between px-3 sm:px-4 py-1.5 bg-white/95 dark:bg-gray-950/95 backdrop-blur-md border-b border-gray-200/80 dark:border-gray-800/80 shrink-0 h-11">
        {/* Back Button (Icon Only) */}
        <button
          onClick={() => {
            handlePauseOrEnded(false);
            onBackToCatalog();
          }}
          className="p-2 rounded-xl bg-gray-100 hover:bg-gray-200 dark:bg-gray-900/90 dark:hover:bg-gray-800 text-gray-700 dark:text-gray-300 hover:text-rose-600 dark:hover:text-rose-400 border border-gray-200 dark:border-gray-800 hover:border-gray-300 dark:hover:border-gray-700 shadow-sm transition-all active:scale-95 shrink-0"
          title="Voltar para o Red Locker"
        >
          <ArrowLeft className="w-4 h-4" />
        </button>

        {/* Video Title & Category Badge */}
        <div className="flex items-center gap-2 overflow-hidden px-2 flex-1 min-w-0 max-w-[50vw] sm:max-w-md md:max-w-lg">
          <span className="px-2 py-0.5 rounded-lg bg-rose-600/90 text-white text-[10px] font-black uppercase shrink-0 flex items-center gap-1 shadow-sm">
            <LockKeyhole className="w-3 h-3" />
            <span>{video.category || 'Red Locker'}</span>
          </span>
          <div className="min-w-0 flex-1 overflow-hidden">
            <MarqueeTitle
              text={video.title}
              as="h2"
              className="text-xs sm:text-sm font-bold text-gray-900 dark:text-white"
            />
          </div>
        </div>

        {/* Action Controls (Icons Only) */}
        <div className="flex items-center gap-1.5 shrink-0">
          {/* Quick Capture Frame As Cover Button (Icon Only) */}
          {videoFile && onUpdateCoverImage && (
            <button
              onClick={handleCaptureFrameAsCover}
              className={`p-2 rounded-xl border transition-all active:scale-95 shadow-sm ${
                justCapturedCover
                  ? 'bg-emerald-600 text-white border-emerald-500 shadow-emerald-600/30 animate-in zoom-in-95'
                  : 'bg-gray-100 hover:bg-rose-50 dark:bg-gray-900/90 dark:hover:bg-rose-600 text-gray-700 dark:text-gray-300 hover:text-rose-600 dark:hover:text-white border-gray-200 dark:border-gray-800 hover:border-rose-300 dark:hover:border-rose-500'
              }`}
              title="Capturar frame atual da cena como foto de capa no Red Locker"
            >
              {justCapturedCover ? (
                <Check className="w-4 h-4 text-white animate-bounce" />
              ) : (
                <Camera className="w-4 h-4 text-rose-500 dark:text-rose-400 hover:text-white" />
              )}
            </button>
          )}

          {/* Favorite Toggle Button (Icon Only) */}
          {onToggleFavorite && (
            <button
              onClick={handleToggleFav}
              className={`p-2 rounded-xl border transition-all active:scale-95 shadow-sm ${
                isFav
                  ? 'bg-amber-500 text-black border-amber-400 shadow-amber-500/20'
                  : 'bg-gray-100 hover:bg-gray-200 dark:bg-gray-900/90 dark:hover:bg-gray-800 text-gray-700 dark:text-gray-300 hover:text-amber-500 dark:hover:text-amber-400 border-gray-200 dark:border-gray-800 hover:border-gray-300 dark:hover:border-gray-700'
              }`}
              title={isFav ? 'Remover dos Favoritos' : 'Adicionar à Playlist de Favoritos'}
            >
              <Star className={`w-4 h-4 ${isFav ? 'fill-black' : ''}`} />
            </button>
          )}

          {/* Playlist Drawer Toggle Button (Icon Only) */}
          {playlist.length > 1 && (
            <button
              onClick={() => setShowPlaylistDrawer(!showPlaylistDrawer)}
              className={`p-2 rounded-xl border transition-all active:scale-95 shadow-sm relative ${
                showPlaylistDrawer
                  ? 'bg-rose-600 text-white border-rose-500 shadow-rose-600/30'
                  : 'bg-gray-100 hover:bg-gray-200 dark:bg-gray-900/90 dark:hover:bg-gray-800 text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white border-gray-200 dark:border-gray-800 hover:border-gray-300 dark:hover:border-gray-700'
              }`}
              title={`Fila de Reprodução (${currentIndex + 1}/${playlist.length})`}
            >
              <ListMusic className="w-4 h-4" />
              <span className="absolute -top-1 -right-1 w-4 h-4 bg-rose-600 text-white text-[9px] font-black rounded-full flex items-center justify-center border border-white dark:border-gray-900">
                {playlist.length}
              </span>
            </button>
          )}

          {/* Cast to Smart TV */}
          {(videoFile || video.fileId) && (
            <button
              onClick={() => setIsCastModalOpen(true)}
              className="p-2 rounded-xl bg-gray-100 hover:bg-gray-200 dark:bg-gray-900/90 dark:hover:bg-gray-800 text-sky-600 dark:text-sky-400 hover:text-sky-700 dark:hover:text-sky-300 border border-gray-200 dark:border-gray-800 hover:border-gray-300 dark:hover:border-gray-700 shadow-sm transition-all active:scale-95"
              title="Transmitir para Smart TV / Cast"
            >
              <Cast className="w-4 h-4" />
            </button>
          )}

          {/* Download Button (Icon Only) */}
          {videoFile && (
            <button
              onClick={() => setIsDownloadModalOpen(true)}
              className="p-2 rounded-xl bg-gray-100 hover:bg-gray-200 dark:bg-gray-900/90 dark:hover:bg-gray-800 text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white border border-gray-200 dark:border-gray-800 hover:border-gray-300 dark:hover:border-gray-700 shadow-sm transition-all active:scale-95"
              title="Baixar Vídeo para Cache Local"
            >
              <Download className="w-4 h-4" />
            </button>
          )}

          {/* Edit Button (Icon Only) */}
          {onOpenEditModal && (
            <button
              onClick={onOpenEditModal}
              className="p-2 rounded-xl bg-gray-100 hover:bg-gray-200 dark:bg-gray-900/90 dark:hover:bg-gray-800 text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white border border-gray-200 dark:border-gray-800 hover:border-gray-300 dark:hover:border-gray-700 shadow-sm transition-all active:scale-95"
              title="Editar Obra / Capa / Elenco"
            >
              <Edit3 className="w-4 h-4" />
            </button>
          )}

          {/* Lock Button (Icon Only) */}
          {onLockVault && (
            <button
              onClick={async () => {
                if (isLockingRef.current) return;
                isLockingRef.current = true;
                try {
                  videoRef.current?.pause();
                  await handlePauseOrEnded(false, true);
                } finally {
                  onLockVault();
                }
              }}
              className="p-2 rounded-xl bg-rose-50 hover:bg-rose-100 dark:bg-rose-600/20 dark:hover:bg-rose-600 border border-rose-200 dark:border-rose-500/30 text-rose-700 dark:text-rose-300 hover:text-rose-900 dark:hover:text-white shadow-sm transition-all active:scale-95"
              title="Trancar Red Locker"
            >
              <LockKeyhole className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Main Container with Video & Optional Playlist Sidebar */}
      <div className="flex-1 flex flex-col lg:flex-row p-2 sm:p-4 gap-4 max-w-6xl w-full mx-auto justify-center items-start">
        {/* Cinema Video Player Container */}
        <div className="flex-1 w-full flex flex-col items-center">
          <div className="relative w-full max-h-[70vh] aspect-video bg-black rounded-2xl overflow-hidden shadow-2xl border border-gray-200 dark:border-gray-800/90 flex items-center justify-center group">
            {(videoFile || video.fileId) ? (
              <>
                <video
                  ref={videoRef}
                  key={activeMediaId}
                  data-adult-vault-video="true"
                  src={streamUrl}
                  crossOrigin="anonymous"
                  controls
                  autoPlay
                  preload="auto"
                  playsInline
                  onLoadedMetadata={() => {
                    const el = videoRef.current;
                    if (!el) return;
                    const target = pendingResumeRef.current;
                    pendingResumeRef.current = null;
                    const safePos = computeSafeResumePosition(target, el.duration);
                    if (safePos !== null) {
                      if (safePos === 0 && target && target > 0) {
                        console.warn(`[AdultPlayer] Posição salva (${target}s) excede a duração (${Math.round(el.duration)}s). Iniciando do início.`);
                      }
                      el.currentTime = safePos;
                    }
                  }}
                  onTimeUpdate={handleTimeUpdate}
                  onPause={() => {
                    setIsBuffering(false);
                    handlePauseOrEnded(false);
                  }}
                  onEnded={() => {
                    setIsBuffering(false);
                    handlePauseOrEnded(true);
                  }}
                  onWaiting={() => setIsBuffering(true)}
                  onPlaying={() => {
                    hasPlayedRef.current = true;
                    retryCountRef.current = 0;
                    setStreamError(null);
                    setIsBuffering(false);
                  }}
                  onCanPlay={() => {
                    setStreamError(null);
                    setIsBuffering(false);
                  }}
                  onError={() => {
                    setIsBuffering(false);
                    if (retryTimerRef.current) {
                      clearTimeout(retryTimerRef.current);
                      retryTimerRef.current = null;
                    }

                    const videoEl = videoRef.current;
                    if (!videoEl) return;

                    // Só reconecta automaticamente se o stream realmente já estava tocando
                    // e com limite de tentativas + backoff exponencial para evitar loop infinito
                    const delayMs = hasPlayedRef.current
                      ? getStreamRetryDelayMs(retryCountRef.current, MAX_STREAM_RETRY_ATTEMPTS)
                      : null;
                    if (delayMs !== null) {
                      const attempt = retryCountRef.current;
                      retryCountRef.current += 1;
                      const savedTime = videoEl.currentTime;
                      console.warn(`[AdultPlayer] Stream interrompido (tentativa ${attempt + 1}/${MAX_STREAM_RETRY_ATTEMPTS}), reconectando em ${delayMs}ms...`);
                      retryTimerRef.current = setTimeout(() => {
                        const el = videoRef.current;
                        if (!el) return;
                        pendingResumeRef.current = savedTime > 0 ? savedTime : null;
                        el.src = buildCacheBustedStreamUrl(streamUrl);
                        el.load();
                        el.play().catch(() => {});
                      }, delayMs);
                    } else {
                      setStreamError('Não foi possível reproduzir este vídeo. Verifique se o Red Locker ainda está desbloqueado ou tente novamente.');
                    }
                  }}
                  className="w-full h-full max-h-[70vh] object-contain"
                />

                {/* Stream Error Overlay (evita loop infinito e informa o usuário) */}
                {streamError && (
                  <div className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-black/85 p-6 text-center gap-3">
                    <LockKeyhole className="w-10 h-10 text-rose-500" />
                    <p className="text-sm font-semibold text-white max-w-md">{streamError}</p>
                    <button
                      type="button"
                      onClick={() => {
                        retryCountRef.current = 0;
                        hasPlayedRef.current = false;
                        setStreamError(null);
                        const el = videoRef.current;
                        if (el && streamUrl) {
                          const baseSrc = streamUrl.split(/[?&]_t=/)[0];
                          const sep = baseSrc.includes('?') ? '&' : '?';
                          el.src = `${baseSrc}${sep}_t=${Date.now()}`;
                          el.load();
                          el.play().catch(() => {});
                        }
                      }}
                      className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold transition-colors"
                    >
                      Tentar novamente
                    </button>
                  </div>
                )}

                {/* Buffering Indicator Overlay */}
                {isBuffering && (
                  <div className="absolute inset-0 z-20 pointer-events-none flex flex-col items-center justify-center bg-black/40 backdrop-blur-[2px] transition-all animate-in fade-in duration-200">
                    <div className="flex items-center gap-2.5 bg-gray-950/85 px-4 py-2 rounded-full border border-rose-500/40 shadow-2xl text-white text-xs font-semibold">
                      <div className="w-3.5 h-3.5 border-2 border-rose-500 border-t-transparent rounded-full animate-spin" />
                      <span className="text-gray-200">Carregando buffer...</span>
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div className="flex flex-col items-center justify-center p-8 text-center text-gray-400">
                <Film className="w-16 h-16 text-gray-600 mb-3" />
                <h3 className="text-base font-bold text-gray-800 dark:text-gray-200">Arquivo de vídeo não localizado</h3>
                <p className="text-xs text-gray-500 mt-1 max-w-sm">
                  O arquivo de vídeo original não foi encontrado nesta pasta do Drive.
                </p>
              </div>
            )}
          </div>

          {/* Quick Playlist Controls & Speed selector */}
          <div className="w-full mt-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 px-2">
            {/* Details & Prev/Next */}
            <div className="flex items-center gap-3 w-full sm:w-auto">
              {/* Prev Video Button */}
              {playlist.length > 1 && (
                <button
                  disabled={!hasPrev}
                  onClick={() => {
                    handlePauseOrEnded(false);
                    if (hasPrev && onSelectVideoInPlaylist) {
                      onSelectVideoInPlaylist(playlist[currentIndex - 1]);
                    }
                  }}
                  className={`p-2.5 rounded-2xl border transition-all ${
                    hasPrev
                      ? 'bg-white dark:bg-gray-900 border-gray-200 dark:border-gray-700 hover:bg-gray-100 dark:hover:bg-gray-800 text-gray-800 dark:text-white shadow-sm active:scale-95'
                      : 'opacity-30 border-transparent text-gray-400 dark:text-gray-600 cursor-not-allowed'
                  }`}
                  title="Vídeo Anterior"
                >
                  <SkipBack className="w-4 h-4" />
                </button>
              )}

              {/* Next Video Button */}
              {playlist.length > 1 && (
                <button
                  disabled={!hasNext}
                  onClick={() => {
                    handlePauseOrEnded(false);
                    if (hasNext && onSelectVideoInPlaylist) {
                      onSelectVideoInPlaylist(playlist[currentIndex + 1]);
                    }
                  }}
                  className={`p-2.5 rounded-2xl border transition-all ${
                    hasNext
                      ? 'bg-white dark:bg-gray-900 border-gray-200 dark:border-gray-700 hover:bg-gray-100 dark:hover:bg-gray-800 text-gray-800 dark:text-white shadow-sm active:scale-95'
                      : 'opacity-30 border-transparent text-gray-400 dark:text-gray-600 cursor-not-allowed'
                  }`}
                  title="Próximo Vídeo da Playlist"
                >
                  <SkipForward className="w-4 h-4" />
                </button>
              )}

              <div className="flex-1">
                <h1 className="text-base sm:text-lg font-bold text-gray-900 dark:text-white flex items-center gap-2">
                  <span>{video.title}</span>
                  {isFav && <Star className="w-4 h-4 fill-amber-400 text-amber-400 shrink-0" />}
                </h1>
                <div className="flex flex-wrap items-center gap-2.5 text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                  {video.studio && <span>Estúdio: <strong className="text-gray-800 dark:text-gray-200">{video.studio}</strong></span>}
                  {video.aka && <span>• AKA: <strong className="text-rose-600 dark:text-rose-300 font-normal">({video.aka})</strong></span>}
                  {video.year && <span>• Ano: {video.year}</span>}
                </div>
              </div>
            </div>

            {/* Speed selector */}
            <div className="flex items-center gap-1.5 bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 p-1 rounded-2xl shrink-0 shadow-xs">
              <span className="text-[10px] font-bold text-gray-500 dark:text-gray-400 px-2 uppercase">Velocidade:</span>
              {[0.75, 1, 1.25, 1.5, 2].map(speed => (
                <button
                  key={speed}
                  onClick={() => handleSpeedChange(speed)}
                  className={`px-2.5 py-1 rounded-xl text-xs font-mono font-bold transition-colors ${
                    playbackRate === speed
                      ? 'bg-rose-600 text-white shadow'
                      : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-gray-800'
                  }`}
                >
                  {speed}x
                </button>
              ))}
            </div>
          </div>

          {/* Performers Interactive Hub in Player */}
          <div className="w-full mt-4 p-4 rounded-3xl bg-white dark:bg-gray-900/60 border border-gray-200 dark:border-gray-800/80 shadow-sm flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2 flex-wrap flex-1">
              <span className="text-xs font-bold text-rose-600 dark:text-rose-400 flex items-center gap-1 shrink-0">
                <User className="w-3.5 h-3.5" />
                <span>Elenco / Atores:</span>
              </span>

              {localPerformers.length > 0 ? (
                localPerformers.map((pName, idx) => {
                  const matchedPerformer = performers.find(
                    p => p.name.toLowerCase() === pName.toLowerCase() || (p.aka && p.aka.toLowerCase() === pName.toLowerCase())
                  );
                  return (
                    <div
                      key={idx}
                      className="group flex items-center gap-1.5 pl-2 pr-1.5 py-1 rounded-2xl bg-gray-100 hover:bg-rose-50 dark:bg-gray-800 dark:hover:bg-rose-600/20 border border-gray-200 dark:border-gray-700 hover:border-rose-300 dark:hover:border-rose-500/50 text-gray-800 hover:text-rose-700 dark:text-gray-200 dark:hover:text-white text-xs font-bold transition-all shadow-sm"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          if (matchedPerformer) {
                            setSelectedPerformerForDetail(matchedPerformer);
                          } else {
                            setSelectedPerformerForDetail({
                              id: 'temp-' + idx,
                              name: pName,
                              gender: 'female',
                              createdAt: '',
                              updatedAt: ''
                            });
                          }
                        }}
                        className="flex items-center gap-1.5 hover:underline"
                        title={`Ver ficha e galeria de vídeos de ${pName}`}
                      >
                        {matchedPerformer?.photoUrl ? (
                          <img
                            src={matchedPerformer.photoUrl}
                            alt={pName}
                            className="w-4 h-4 rounded-full object-cover"
                          />
                        ) : (
                          <User className="w-3 h-3 text-rose-500 dark:text-rose-400" />
                        )}
                        <span>{pName}</span>
                        {matchedPerformer?.isFavorite && (
                          <Star className="w-2.5 h-2.5 fill-amber-400 text-amber-400" />
                        )}
                      </button>

                      {/* Remove button */}
                      <button
                        type="button"
                        onClick={(e) => handleRemovePerformer(e, pName)}
                        className="p-0.5 rounded-full hover:bg-rose-600 text-gray-400 hover:text-white transition-colors"
                        title={`Remover ${pName} deste vídeo`}
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  );
                })
              ) : (
                <span className="text-xs text-gray-400 dark:text-gray-500 italic">
                  Nenhum ator vinculado a este vídeo ainda.
                </span>
              )}
            </div>

            {/* Add/Link Performer Button */}
            <div className="relative shrink-0" ref={addPerformerPopoverRef}>
              <button
                onClick={() => {
                  setIsAddPerformerOpen(!isAddPerformerOpen);
                  setPerformerSearchQuery('');
                }}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-2xl bg-rose-50 hover:bg-rose-100 dark:bg-rose-600/20 dark:hover:bg-rose-600 text-rose-700 dark:text-rose-300 hover:text-rose-900 dark:hover:text-white border border-rose-200 dark:border-rose-500/30 text-xs font-bold transition-all active:scale-95 shadow-sm"
                title="Buscar ator já cadastrado para vincular a este vídeo"
              >
                <UserPlus className="w-3.5 h-3.5" />
                <span>+ Vincular Performer</span>
              </button>

              {/* Search & Select Performer Popover */}
              {isAddPerformerOpen && (
                <div className="absolute right-0 bottom-full mb-2 w-80 bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-3xl p-3.5 shadow-2xl z-40 space-y-3 animate-in fade-in zoom-in-95 duration-150">
                  <div className="flex items-center justify-between border-b border-gray-100 dark:border-gray-800 pb-2">
                    <span className="text-xs font-bold text-gray-900 dark:text-white flex items-center gap-1.5">
                      <Search className="w-3.5 h-3.5 text-rose-500" />
                      <span>Vincular Performer</span>
                    </span>
                    <button
                      onClick={() => {
                        setIsAddPerformerOpen(false);
                        setPerformerSearchQuery('');
                      }}
                      className="text-gray-400 hover:text-gray-900 dark:hover:text-white p-1 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
                      title="Fechar"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {/* Search input to look up registered performers */}
                  <div className="relative">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-400" />
                    <input
                      type="text"
                      value={performerSearchQuery}
                      onChange={(e) => setPerformerSearchQuery(e.target.value)}
                      placeholder="Buscar ator cadastrado..."
                      autoFocus
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && availablePerformers.length > 0) {
                          e.preventDefault();
                          handleSelectPerformer(availablePerformers[0]);
                        } else if (e.key === 'Escape') {
                          setIsAddPerformerOpen(false);
                          setPerformerSearchQuery('');
                        }
                      }}
                      className="w-full pl-9 pr-8 py-2 rounded-xl bg-gray-50 dark:bg-black border border-gray-200 dark:border-gray-700 text-xs text-gray-900 dark:text-white placeholder-gray-400 dark:placeholder-gray-500 focus:outline-none focus:border-rose-500 transition-colors"
                    />
                    {performerSearchQuery && (
                      <button
                        type="button"
                        onClick={() => setPerformerSearchQuery('')}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 p-0.5"
                        title="Limpar busca"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </div>

                  {/* List of registered performers */}
                  <div className="space-y-1 max-h-56 overflow-y-auto pr-1">
                    <span className="text-[10px] uppercase tracking-wider font-bold text-gray-400 dark:text-gray-500 block px-1">
                      {performerSearchQuery.trim() ? `Resultados (${availablePerformers.length}):` : `Atores Cadastrados (${availablePerformers.length}):`}
                    </span>

                    {availablePerformers.length > 0 ? (
                      availablePerformers.map(p => (
                        <div
                          key={p.id}
                          onClick={() => handleSelectPerformer(p)}
                          className="flex items-center gap-2.5 p-2 rounded-2xl hover:bg-rose-50 dark:hover:bg-rose-600/20 hover:text-rose-700 dark:hover:text-white cursor-pointer transition-colors text-xs text-gray-700 dark:text-gray-300 group select-none"
                          title={`Vincular ${p.name} a este vídeo`}
                        >
                          <img
                            src={p.photoUrl || 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=400&auto=format&fit=crop&q=80'}
                            alt={p.name}
                            className="w-7 h-7 rounded-full object-cover shrink-0 border border-gray-200 dark:border-gray-700 group-hover:border-rose-400"
                          />
                          <div className="flex-1 min-w-0">
                            <span className="font-bold truncate block group-hover:text-rose-600 dark:group-hover:text-white">
                              {p.name}
                            </span>
                            {p.aka && (
                              <span className="text-[10px] text-gray-400 dark:text-gray-500 truncate block">
                                ({p.aka})
                              </span>
                            )}
                          </div>
                          {p.isFavorite && (
                            <Star className="w-3 h-3 fill-amber-400 text-amber-400 shrink-0" />
                          )}
                        </div>
                      ))
                    ) : (
                      <div className="py-4 text-center text-xs text-gray-400 dark:text-gray-500 space-y-1">
                        {performers.length === 0 ? (
                          <>
                            <p className="font-semibold text-gray-500 dark:text-gray-400">Nenhum ator cadastrado</p>
                            <p className="text-[10px]">Cadastre atores no catálogo do Red Locker para vinculá-los.</p>
                          </>
                        ) : performerSearchQuery.trim() ? (
                          <>
                            <p className="font-semibold text-gray-500 dark:text-gray-400">Nenhum ator encontrado</p>
                            <p className="text-[10px]">Nenhum ator cadastrado corresponde à busca.</p>
                          </>
                        ) : (
                          <p className="text-[11px] py-1">Todos os atores cadastrados já estão vinculados a este vídeo.</p>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Playlist Queue Sidebar / Drawer */}
        {showPlaylistDrawer && playlist.length > 0 && (
          <div className="w-full lg:w-80 bg-white/95 dark:bg-gray-900/90 border border-gray-200 dark:border-gray-800 rounded-3xl p-4 flex flex-col space-y-3 shrink-0 shadow-2xl animate-in slide-in-from-right duration-200">
            <div className="flex items-center justify-between border-b border-gray-100 dark:border-gray-800 pb-2.5">
              <div className="flex items-center gap-2">
                <ListMusic className="w-4 h-4 text-rose-500" />
                <h3 className="text-xs font-bold text-gray-900 dark:text-white uppercase tracking-wider">
                  Fila de Reprodução ({playlist.length})
                </h3>
              </div>
              <button
                onClick={() => setShowPlaylistDrawer(false)}
                className="text-gray-400 hover:text-gray-900 dark:hover:text-white text-xs font-bold"
              >
                ✕
              </button>
            </div>

            <div className="space-y-2 max-h-[500px] overflow-y-auto pr-1">
              {playlist.map((item, idx) => {
                const isCurrent = item.id === video.id;
                return (
                  <div
                    key={item.id}
                    onClick={() => {
                      if (!isCurrent && onSelectVideoInPlaylist) {
                        handlePauseOrEnded(false);
                        onSelectVideoInPlaylist(item);
                      }
                    }}
                    className={`flex items-center gap-3 p-2 rounded-2xl cursor-pointer transition-all border ${
                      isCurrent
                        ? 'bg-rose-50 dark:bg-rose-600/20 border-rose-300 dark:border-rose-500/50 text-rose-900 dark:text-white'
                        : 'bg-gray-50/80 dark:bg-black/40 border-gray-200 dark:border-gray-800 hover:border-gray-300 dark:hover:border-gray-700 text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white'
                    }`}
                  >
                    <div className="relative w-14 aspect-[16/10] rounded-xl overflow-hidden bg-black shrink-0">
                      <img
                        src={item.coverImage || 'https://images.unsplash.com/photo-1518709268805-4e9042af9f23?w=800&auto=format&fit=crop&q=60'}
                        alt={item.title}
                        className="w-full h-full object-cover"
                      />
                      {isCurrent && (
                        <div className="absolute inset-0 bg-rose-600/60 flex items-center justify-center">
                          <Play className="w-3.5 h-3.5 fill-current text-white" />
                        </div>
                      )}
                    </div>

                    <div className="flex-1 overflow-hidden">
                      <div className="flex items-center gap-1">
                        <span className="text-[11px] font-bold truncate block flex-1">
                          {idx + 1}. {item.title}
                        </span>
                        {item.isFavorite && (
                          <Star className="w-3 h-3 fill-amber-400 text-amber-400 shrink-0" />
                        )}
                      </div>
                      <span className="text-[10px] text-gray-400 truncate block">
                        {item.performers ? `${item.performers}${item.aka ? ` (${item.aka})` : ''}` : item.studio ? `${item.studio}${item.aka ? ` (${item.aka})` : ''}` : item.aka ? `AKA: ${item.aka}` : item.category || '+18'}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Performer Profile Modal when clicked from player */}
      {selectedPerformerForDetail && (
        <PerformerDetailModal
          isOpen={selectedPerformerForDetail !== null}
          onClose={() => setSelectedPerformerForDetail(null)}
          performer={selectedPerformerForDetail}
          videos={allVideos?.length ? allVideos : (playlist || [])}
          onSelectVideo={(v) => {
            if (onSelectVideoInPlaylist) {
              handlePauseOrEnded(false);
              onSelectVideoInPlaylist(v);
            }
          }}
          onToggleFavorite={onTogglePerformerFavorite}
        />
      )}

      {/* Video Download & Cache Progress Modal */}
      {videoFile && (
        <VideoDownloadModal
          file={videoFile}
          isOpen={isDownloadModalOpen}
          onClose={() => setIsDownloadModalOpen(false)}
          customTitle={video.title}
        />
      )}

      {/* Cast & Smart TV Modal */}
      {(videoFile || video.fileId) && (
        <CastModal
          isOpen={isCastModalOpen}
          onClose={() => setIsCastModalOpen(false)}
          mediaUrl={streamUrl}
          title={video.title}
          videoElementRef={videoRef}
        />
      )}
    </div>
  );
};
