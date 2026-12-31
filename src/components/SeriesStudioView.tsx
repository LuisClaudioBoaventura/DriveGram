import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { 
  ArrowLeft, 
  Play, 
  Pause,
  CheckCircle2, 
  Circle, 
  Edit3, 
  Trash2, 
  Tv, 
  Layers, 
  Airplay,
  X, 
  Download, 
  SkipForward, 
  SkipBack, 
  FastForward,
  Shuffle,
  Repeat,
  List,
  LayoutGrid,
  Search,
  ExternalLink,
  Sparkles,
  ChevronLeft,
  ChevronRight,
  Clock,
  Check,
  Share2,
  Maximize2,
  Film,
  Video,
  Info,
  RefreshCw,
  Youtube,
  AlertCircle,
  ArrowUpDown,
  ChevronDown,
  RotateCcw,
  SlidersHorizontal,
  Cast,
  CloudUpload,
  Cloud,
  Loader2
} from 'lucide-react';
import { SeriesShow, SeriesSeason, SeriesEpisode, DriveItem } from '../types/index.js';
import { VideoDownloadModal } from './VideoDownloadModal.js';
import { CastModal } from './CastModal.js';
import { isYouTubeVideoUrl, saveYouTubeVideoToTelegram, YouTubeSaveProgress } from '../utils/youtubeTelegramSave.js';
import { MarqueeTitle } from './MarqueeTitle.js';
import { resolveApiUrl } from '../utils/mobileBridge.js';

interface SeriesStudioViewProps {
  series: SeriesShow;
  allFiles: DriveItem[];
  onBackToCatalog: () => void;
  onUpdateSeries: (updated: SeriesShow) => Promise<void>;
  onDeleteSeries: (id: string) => void;
  onDeleteEpisode?: (seriesId: string, episodeId: string) => Promise<SeriesShow | null | void>;
  onRefreshSeries?: (seriesId: string) => Promise<{ success: boolean; series?: SeriesShow; newEpisodesCount: number }>;
  onToggleEpisodeCompletion: (episodeId: string) => Promise<void>;
  onUpdateEpisodeProgress: (episodeId: string, seconds: number, isCompleted?: boolean) => Promise<void>;
  onOpenEditModal?: () => void;
  initialPlayingEpisodeId?: string;
  onMinimizeToFloatingPiP?: (series: SeriesShow, episode: SeriesEpisode, allEpisodes: SeriesEpisode[]) => void;
}

export const SeriesStudioView: React.FC<SeriesStudioViewProps> = ({
  series,
  allFiles,
  initialPlayingEpisodeId,
  onBackToCatalog,
  onUpdateSeries,
  onDeleteSeries,
  onDeleteEpisode,
  onRefreshSeries,
  onToggleEpisodeCompletion,
  onUpdateEpisodeProgress,
  onOpenEditModal,
  onMinimizeToFloatingPiP
}) => {
  const seasons = series.seasons || [];
  const allEpisodes = useMemo(() => seasons.flatMap(s => s.episodes || []), [seasons]);

  const [selectedSeasonIdx, setSelectedSeasonIdx] = useState<number>(() => {
    if (initialPlayingEpisodeId) {
      const sIdx = seasons.findIndex(s => s.episodes?.some(e => e.id === initialPlayingEpisodeId));
      if (sIdx >= 0) return sIdx;
    }
    return 0;
  });

  const currentSeason = seasons[selectedSeasonIdx] || seasons[0];
  const totalEpisodes = allEpisodes.length;
  const completedEpisodes = allEpisodes.filter(e => e.isCompleted).length;
  const progressPct = totalEpisodes > 0 ? Math.round((completedEpisodes / totalEpisodes) * 100) : 0;

  // Active playing episode state
  const [playingEpisode, setPlayingEpisode] = useState<SeriesEpisode | null>(() => {
    if (initialPlayingEpisodeId) {
      const found = allEpisodes.find(e => e.id === initialPlayingEpisodeId);
      if (found) return found;
    }
    return allEpisodes.find(e => !e.isCompleted) || allEpisodes[0] || null;
  });

  // UI Modes & Controls
  const [viewMode, setViewMode] = useState<'list' | 'grid'>('list');
  const [isShuffle, setIsShuffle] = useState<boolean>(false);
  const [isCastModalOpen, setIsCastModalOpen] = useState(false);
  const [isAutoPlayNext, setIsAutoPlayNext] = useState<boolean>(true);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [isSidebarOpen, setIsSidebarOpen] = useState<boolean>(true);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [nextEpisodeToPlay, setNextEpisodeToPlay] = useState<SeriesEpisode | null>(null);
  const [downloadTargetFile, setDownloadTargetFile] = useState<DriveItem | null>(null);
  const [savingEpisodeMap, setSavingEpisodeMap] = useState<Record<string, YouTubeSaveProgress>>({});

  // Sorting and Filtering states for YouTube Playlist / Series Videos
  const [sortOption, setSortOption] = useState<'oldest' | 'newest' | 'title-asc' | 'title-desc' | 'duration-desc' | 'duration-asc'>('oldest');
  const [statusFilter, setStatusFilter] = useState<'all' | 'unwatched' | 'watched' | 'in-progress'>('all');
  const [durationFilter, setDurationFilter] = useState<'all' | 'short' | 'medium' | 'long'>('all');

  const seasonEpisodes = currentSeason?.episodes || [];
  const unwatchedCount = seasonEpisodes.filter(e => !e.isCompleted).length;
  const watchedCount = seasonEpisodes.filter(e => e.isCompleted).length;
  const inProgressCount = seasonEpisodes.filter(e => (e.lastPositionSeconds || 0) > 0 && !e.isCompleted).length;

  const filteredEpisodes = useMemo(() => {
    let list = [...seasonEpisodes];

    // 1. Search filter
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      list = list.filter(ep => 
        ep.title.toLowerCase().includes(q) ||
        `episodio ${ep.episodeNumber}`.includes(q) ||
        `e${ep.episodeNumber}`.includes(q) ||
        `#${ep.episodeNumber}`.includes(q) ||
        (ep.description && ep.description.toLowerCase().includes(q))
      );
    }

    // 2. Status filter
    if (statusFilter === 'unwatched') {
      list = list.filter(ep => !ep.isCompleted);
    } else if (statusFilter === 'watched') {
      list = list.filter(ep => ep.isCompleted);
    } else if (statusFilter === 'in-progress') {
      list = list.filter(ep => (ep.lastPositionSeconds || 0) > 0 && !ep.isCompleted);
    }

    // 3. Duration filter
    if (durationFilter === 'short') {
      // < 10 mins (600s)
      list = list.filter(ep => (ep.durationSeconds || 0) > 0 && (ep.durationSeconds || 0) < 600);
    } else if (durationFilter === 'medium') {
      // 10 to 30 mins (600s to 1800s)
      list = list.filter(ep => (ep.durationSeconds || 0) >= 600 && (ep.durationSeconds || 0) <= 1800);
    } else if (durationFilter === 'long') {
      // > 30 mins (1800s)
      list = list.filter(ep => (ep.durationSeconds || 0) > 1800);
    }

    // 4. Sorting
    switch (sortOption) {
      case 'newest':
        // Mais recentes: maior número primeiro (#987 -> #1)
        list.sort((a, b) => (b.episodeNumber || 0) - (a.episodeNumber || 0));
        break;
      case 'oldest':
        // Mais antigos: menor número primeiro (#1 -> #987)
        list.sort((a, b) => (a.episodeNumber || 0) - (b.episodeNumber || 0));
        break;
      case 'title-asc':
        list.sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' }));
        break;
      case 'title-desc':
        list.sort((a, b) => b.title.localeCompare(a.title, undefined, { numeric: true, sensitivity: 'base' }));
        break;
      case 'duration-desc':
        list.sort((a, b) => (b.durationSeconds || 0) - (a.durationSeconds || 0));
        break;
      case 'duration-asc':
        list.sort((a, b) => (a.durationSeconds || 0) - (b.durationSeconds || 0));
        break;
    }

    return list;
  }, [seasonEpisodes, searchQuery, statusFilter, durationFilter, sortOption]);

  // Sync & Feedback State
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [syncFeedback, setSyncFeedback] = useState<{ message: string; type: 'success' | 'info' | 'error' } | null>(null);

  const videoRef = useRef<HTMLVideoElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const activeEpisodeRef = useRef<HTMLDivElement>(null);

  // Manual Playlist Refresh handler
  const handleRefreshPlaylist = async () => {
    if (isRefreshing || !onRefreshSeries) return;
    setIsRefreshing(true);
    setSyncFeedback(null);
    try {
      const res = await onRefreshSeries(series.id);
      if (res.success) {
        if (res.newEpisodesCount > 0) {
          setSyncFeedback({
            message: `🎉 Sincronização concluída! ${res.newEpisodesCount} novos vídeos foram detectados e adicionados!`,
            type: 'success'
          });
        } else {
          setSyncFeedback({
            message: '✅ Sua playlist já está 100% atualizada.',
            type: 'info'
          });
        }
      } else {
        setSyncFeedback({
          message: '⚠️ Não foi possível sincronizar no momento. Tente novamente mais tarde.',
          type: 'error'
        });
      }
    } catch (e) {
      setSyncFeedback({
        message: 'Erro ao conectar aos servidores do YouTube.',
        type: 'error'
      });
    } finally {
      setIsRefreshing(false);
      setTimeout(() => setSyncFeedback(null), 6500);
    }
  };

  // Auto-scroll active item in sidebar into view
  useEffect(() => {
    if (activeEpisodeRef.current) {
      activeEpisodeRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [playingEpisode?.id]);

  // Keep playing episode status updated if parent series data updates
  useEffect(() => {
    if (playingEpisode) {
      const refreshed = allEpisodes.find(e => e.id === playingEpisode.id);
      if (
        refreshed &&
        (refreshed.isCompleted !== playingEpisode.isCompleted ||
          refreshed.duration !== playingEpisode.duration ||
          refreshed.durationSeconds !== playingEpisode.durationSeconds)
      ) {
        setPlayingEpisode(prev =>
          prev && prev.id === refreshed.id
            ? {
                ...prev,
                isCompleted: refreshed.isCompleted,
                duration: refreshed.duration,
                durationSeconds: refreshed.durationSeconds
              }
            : prev
        );
      }
    }
  }, [series]);

  const handleStartPlaying = (episode: SeriesEpisode) => {
    setCountdown(null);
    setNextEpisodeToPlay(null);
    setPlayingEpisode(episode);

    // Sync selectedSeasonIdx with the episode's season
    const sIdx = seasons.findIndex(s => s.episodes?.some(e => e.id === episode.id));
    if (sIdx >= 0 && sIdx !== selectedSeasonIdx) {
      setSelectedSeasonIdx(sIdx);
    }
  };

  // Next episode finder (supports Shuffle / Random and active visible sorted list)
  const getNextEpisode = useCallback((currentEp: SeriesEpisode): SeriesEpisode | null => {
    const currentList = filteredEpisodes.length > 0 ? filteredEpisodes : allEpisodes;
    if (isShuffle) {
      const candidates = currentList.filter(e => e.id !== currentEp.id && !e.isCompleted);
      const pool = candidates.length > 0 ? candidates : currentList.filter(e => e.id !== currentEp.id);
      if (pool.length > 0) {
        const idx = Math.floor(Math.random() * pool.length);
        return pool[idx];
      }
    }
    const flatIndex = currentList.findIndex(e => e.id === currentEp.id);
    if (flatIndex >= 0 && flatIndex < currentList.length - 1) {
      return currentList[flatIndex + 1];
    } else if (flatIndex === currentList.length - 1 && currentList.length > 1) {
      // Loop back to start if at last episode
      return currentList[0];
    }
    return null;
  }, [allEpisodes, filteredEpisodes, isShuffle]);

  // Previous episode finder
  const getPreviousEpisode = useCallback((currentEp: SeriesEpisode): SeriesEpisode | null => {
    const currentList = filteredEpisodes.length > 0 ? filteredEpisodes : allEpisodes;
    const flatIndex = currentList.findIndex(e => e.id === currentEp.id);
    if (flatIndex > 0) {
      return currentList[flatIndex - 1];
    }
    return null;
  }, [allEpisodes, filteredEpisodes]);

  // Delete Video / Episode Handler (with protection against re-import)
  const handleDeleteEpisode = async (episode: SeriesEpisode) => {
    const confirmMsg = `Deseja excluir o vídeo "${episode.title}" da lista?\n\n• O vídeo será removido imediatamente.\n• Ele NÃO será readicionado nas atualizações automáticas diárias.`;
    if (!window.confirm(confirmMsg)) {
      return;
    }

    // Adjust playing episode if this one is currently playing
    if (playingEpisode?.id === episode.id) {
      const nextEp = getNextEpisode(episode);
      if (nextEp && nextEp.id !== episode.id) {
        setPlayingEpisode(nextEp);
      } else {
        const prevEp = getPreviousEpisode(episode);
        if (prevEp && prevEp.id !== episode.id) {
          setPlayingEpisode(prevEp);
        } else {
          setPlayingEpisode(null);
        }
      }
    }

    if (onDeleteEpisode) {
      await onDeleteEpisode(series.id, episode.id);
    } else {
      const updatedSeasons = seasons.map(s => ({
        ...s,
        episodes: (s.episodes || []).filter(e => e.id !== episode.id)
      }));
      const deletedList = [...(series.deletedEpisodeIds || [])];
      if (episode.videoId && !deletedList.includes(episode.videoId)) deletedList.push(episode.videoId);
      if (episode.videoUrl && !deletedList.includes(episode.videoUrl)) deletedList.push(episode.videoUrl);
      if (episode.id && !deletedList.includes(episode.id)) deletedList.push(episode.id);

      await onUpdateSeries({
        ...series,
        seasons: updatedSeasons,
        deletedEpisodeIds: deletedList
      });
    }
  };

  const handleEpisodeEnded = useCallback(() => {
    if (!playingEpisode) return;
    
    // Mark current episode progress as completed
    onUpdateEpisodeProgress(playingEpisode.id, 0, true);

    if (isAutoPlayNext) {
      const nextEp = getNextEpisode(playingEpisode);
      if (nextEp) {
        setNextEpisodeToPlay(nextEp);
        setCountdown(3); // 3 seconds countdown
      }
    }
  }, [playingEpisode, onUpdateEpisodeProgress, isAutoPlayNext, getNextEpisode]);

  // Countdown timer handler for autoplay
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (countdown !== null && countdown > 0) {
      timer = setTimeout(() => {
        setCountdown(prev => (prev !== null && prev > 0 ? prev - 1 : null));
      }, 1000);
    } else if (countdown === 0) {
      if (nextEpisodeToPlay) {
        handleStartPlaying(nextEpisodeToPlay);
      }
      setCountdown(null);
      setNextEpisodeToPlay(null);
    }
    return () => clearTimeout(timer);
  }, [countdown, nextEpisodeToPlay]);

  // YouTube IFrame Player message listener for autoplay
  useEffect(() => {
    const handleWindowMessage = (event: MessageEvent) => {
      if (
        event.origin !== 'https://www.youtube.com' &&
        event.origin !== 'https://www.youtube-nocookie.com'
      ) {
        return;
      }
      if (iframeRef.current && event.source !== iframeRef.current.contentWindow) {
        return;
      }
      try {
        let data = event.data;
        if (typeof data === 'string') {
          try {
            data = JSON.parse(data);
          } catch {
            return;
          }
        }
        if (!data || typeof data !== 'object') return;

        // YouTube IFrame API messages:
        // 1. onStateChange with info === 0 (YT.PlayerState.ENDED)
        // 2. infoDelivery with info.playerState === 0
        const isEnded = 
          (data.event === 'onStateChange' && (data.info === 0 || data.info === '0')) ||
          (data.event === 'infoDelivery' && (data.info?.playerState === 0 || data.info?.playerState === '0'));

        if (isEnded) {
          handleEpisodeEnded();
        }
      } catch (err) {}
    };

    window.addEventListener('message', handleWindowMessage);
    return () => {
      window.removeEventListener('message', handleWindowMessage);
    };
  }, [handleEpisodeEnded]);

  // Continuously register 'listening' to YouTube iframe only after it has finished loading
  const isIframeLoadedRef = useRef(false);
  useEffect(() => {
    isIframeLoadedRef.current = false;
    if (!iframeRef.current) return;
    const sendListening = () => {
      if (!isIframeLoadedRef.current) return;
      try {
        iframeRef.current?.contentWindow?.postMessage(
          JSON.stringify({ event: 'listening', id: playingEpisode?.id || 'yt-player' }),
          'https://www.youtube.com'
        );
      } catch (e) {}
    };

    const interval = setInterval(sendListening, 1500);
    return () => clearInterval(interval);
  }, [playingEpisode?.id]);

  const handlePlayNext = () => {
    if (!playingEpisode) return;
    const next = getNextEpisode(playingEpisode);
    if (next) handleStartPlaying(next);
  };

  const handlePlayPrevious = () => {
    if (!playingEpisode) return;
    const prev = getPreviousEpisode(playingEpisode);
    if (prev) handleStartPlaying(prev);
  };

  const handlePlayRandom = () => {
    const uncompleted = allEpisodes.filter(e => !e.isCompleted);
    const pool = uncompleted.length > 0 ? uncompleted : allEpisodes;
    if (pool.length === 0) return;
    const randomIndex = Math.floor(Math.random() * pool.length);
    const chosen = pool[randomIndex];
    setIsShuffle(true);
    handleStartPlaying(chosen);
  };

  const handleEnterPiP = () => {
    if (!playingEpisode || !onMinimizeToFloatingPiP) return;
    const episodesList = filteredEpisodes.length > 0 ? filteredEpisodes : allEpisodes;
    onMinimizeToFloatingPiP(series, playingEpisode, episodesList);
  };

  const playingFile = playingEpisode?.fileId ? allFiles.find(f => f.id === playingEpisode.fileId) : null;

  const handleSaveEpisodeToTelegram = async (ep: SeriesEpisode) => {
    const targetUrl = ep.videoUrl || ep.embedUrl;
    if (!targetUrl || savingEpisodeMap[ep.id]) return;

    setSavingEpisodeMap(prev => ({
      ...prev,
      [ep.id]: { progress: 2, stageLabel: 'Iniciando...' }
    }));

    try {
      const result = await saveYouTubeVideoToTelegram(
        {
          videoUrl: targetUrl,
          title: ep.title,
          targetType: 'series_episode',
          parentId: series.id,
          episodeId: ep.id,
          folderId: series.folderId
        },
        (progressInfo) => {
          setSavingEpisodeMap(prev => ({ ...prev, [ep.id]: progressInfo }));
        }
      );

      if (result.series) {
        const seriesData = result.series as SeriesShow;
        onUpdateSeries(seriesData);
        if (playingEpisode?.id === ep.id) {
          const updatedEp = seriesData.seasons
            ?.flatMap((s: SeriesSeason) => s.episodes || [])
            .find((e: SeriesEpisode) => e.id === ep.id);
          if (updatedEp) setPlayingEpisode(updatedEp);
        }
      }
      setSyncFeedback({ type: 'success', message: `✅ "${ep.title}" salvo no seu Telegram!` });
      setTimeout(() => setSyncFeedback(null), 5000);
    } catch (err: unknown) {
      setSyncFeedback({ type: 'error', message: err instanceof Error && err.message ? err.message : 'Erro ao salvar vídeo no Telegram.' });
      setTimeout(() => setSyncFeedback(null), 6000);
    } finally {
      setSavingEpisodeMap(prev => {
        const next = { ...prev };
        delete next[ep.id];
        return next;
      });
    }
  };


  // Extract YouTube ID helper for clean thumbnail and embed
  const getYouTubeVideoId = (ep: SeriesEpisode): string | null => {
    const targetUrl = ep.embedUrl || ep.videoUrl || '';
    const match = targetUrl.match(/(?:youtu\.be\/|youtube\.com\/(?:embed\/|v\/|watch\?v=|watch\?.+&v=|shorts\/))([a-zA-Z0-9_-]{11})/i);
    return match ? match[1] : null;
  };

  const getEpisodeThumbnail = (ep: SeriesEpisode): string => {
    const ytId = getYouTubeVideoId(ep);
    if (ytId) {
      return `https://i.ytimg.com/vi/${ytId}/mqdefault.jpg`;
    }
    const epFile = ep.fileId ? allFiles.find(f => f.id === ep.fileId) : null;
    return epFile?.thumbnailUrl || series.coverImage || 'https://images.unsplash.com/photo-1574375927938-d5a98e8ffe85?w=800&auto=format&fit=crop&q=60';
  };

  const embedOrigin = typeof window !== 'undefined' ? encodeURIComponent(window.location.origin) : '';
  const ytVideoId = playingEpisode ? getYouTubeVideoId(playingEpisode) : null;
  const ytEmbedUrl = playingEpisode
    ? ytVideoId
      ? `https://www.youtube.com/embed/${ytVideoId}?autoplay=1&enablejsapi=1&origin=${embedOrigin}`
      : playingEpisode.embedUrl?.includes('?')
      ? `${playingEpisode.embedUrl}&autoplay=1&enablejsapi=1&origin=${embedOrigin}`
      : `${playingEpisode.embedUrl}?autoplay=1&enablejsapi=1&origin=${embedOrigin}`
    : '';

  return (
    <div className="flex-1 flex flex-col h-full bg-gray-50 dark:bg-slate-950 text-gray-900 dark:text-gray-100 overflow-hidden select-none font-sans">
      {/* Top Navbar */}
      <div className="sticky top-0 z-30 flex items-center justify-between px-3 sm:px-6 py-2 sm:py-2.5 bg-white/95 dark:bg-gray-950/95 backdrop-blur-md border-b border-gray-200/80 dark:border-gray-800/80 shrink-0">
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <button
            onClick={onBackToCatalog}
            className="p-1.5 sm:p-2 rounded-xl bg-gray-100 hover:bg-gray-200 dark:bg-gray-900 dark:hover:bg-gray-800 text-gray-700 dark:text-gray-300 hover:text-purple-600 dark:hover:text-purple-400 border border-gray-200 dark:border-gray-800 transition-all active:scale-95 shrink-0"
            title="Voltar para Catálogo de Séries / Canais"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>

          <div className="flex items-center gap-2 min-w-0">
            <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-lg overflow-hidden border border-purple-500/30 shrink-0 bg-gray-100 dark:bg-black">
              <img
                src={series.coverImage || 'https://images.unsplash.com/photo-1574375927938-d5a98e8ffe85?w=800&auto=format&fit=crop&q=60'}
                alt={series.title}
                className="w-full h-full object-cover"
              />
            </div>
            <div className="min-w-0 flex-1 overflow-hidden">
              <MarqueeTitle
                text={series.title}
                as="h1"
                className="text-xs sm:text-sm font-black text-gray-900 dark:text-white max-w-[140px] sm:max-w-xs md:max-w-md"
              />
              <div className="flex items-center gap-1.5 sm:gap-2 text-[9px] sm:text-[10px] text-gray-500 dark:text-gray-400 truncate">
                <span className="text-purple-600 dark:text-purple-400 font-bold shrink-0">{series.category || 'Série / Canal'}</span>
                <span>•</span>
                <span className="shrink-0">{totalEpisodes} vídeos</span>
                <span className="hidden sm:inline">•</span>
                <span className="text-emerald-600 dark:text-emerald-400 font-medium hidden sm:inline truncate">{completedEpisodes} assistidos ({progressPct}%)</span>
              </div>
            </div>
          </div>
        </div>

        {/* Top Right Action Buttons */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          {/* Season Selector Tabs (if multi-season) */}
          {seasons.length > 1 && (
            <div className="hidden md:flex items-center gap-1 bg-gray-100 dark:bg-gray-900 p-1 rounded-xl border border-gray-200 dark:border-gray-800 shrink-0">
              {seasons.map((season, idx) => (
                <button
                  key={season.id}
                  onClick={() => setSelectedSeasonIdx(idx)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all ${
                    selectedSeasonIdx === idx
                      ? 'bg-purple-600 text-white shadow-sm'
                      : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white'
                  }`}
                >
                  {season.title || `T${season.seasonNumber || idx + 1}`} ({season.episodes?.length || 0})
                </button>
              ))}
            </div>
          )}

          {/* Toggle Sidebar Button */}
          <button
            onClick={() => setIsSidebarOpen(!isSidebarOpen)}
            className={`flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-xl text-xs font-bold border transition-all shrink-0 ${
              isSidebarOpen
                ? 'bg-purple-600/15 dark:bg-purple-600/20 text-purple-700 dark:text-purple-300 border-purple-300 dark:border-purple-500/40 hover:bg-purple-600/25'
                : 'bg-gray-100 dark:bg-gray-900 text-gray-700 dark:text-gray-300 border-gray-200 dark:border-gray-800 hover:border-gray-300 dark:hover:border-gray-700'
            }`}
            title={isSidebarOpen ? 'Ocultar barra lateral de vídeos' : 'Exibir barra lateral de vídeos'}
          >
            <Layers className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{isSidebarOpen ? 'Barra Lateral' : 'Mostrar Vídeos'}</span>
          </button>

          {/* Picture-in-Picture Floating Window Button */}
          {playingEpisode && onMinimizeToFloatingPiP && (
            <button
              onClick={handleEnterPiP}
              className="flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-xl text-xs font-bold border transition-all shrink-0 bg-red-50 hover:bg-red-100 dark:bg-red-600/20 dark:hover:bg-red-600/30 text-red-700 dark:text-red-300 border-red-200 dark:border-red-500/40 shadow-xs active:scale-95"
              title="Janela Flutuante (Picture-in-Picture) - Assista enquanto navega pelo DriveGram"
            >
              <Airplay className="w-3.5 h-3.5 text-red-600 dark:text-red-400" />
              <span className="hidden sm:inline">Picture-in-Picture</span>
            </button>
          )}

          {/* Cast to Smart TV Button */}
          {playingEpisode && (
            <button
              onClick={() => setIsCastModalOpen(true)}
              className="flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-xl text-xs font-bold border transition-all shrink-0 bg-sky-50 hover:bg-sky-100 dark:bg-sky-600/20 dark:hover:bg-sky-600/30 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-500/40 shadow-xs active:scale-95"
              title="Transmitir Episódio para Smart TV / Chromecast"
            >
              <Cast className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
              <span className="hidden sm:inline">Transmitir</span>
            </button>
          )}

          {/* Sync YouTube Playlist Button */}
          {series.youtubeUrl && onRefreshSeries && (
            <button
              onClick={handleRefreshPlaylist}
              disabled={isRefreshing}
              className={`flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-xl text-xs font-bold border transition-all shadow-sm shrink-0 ${
                isRefreshing
                  ? 'bg-red-100 dark:bg-red-600/20 text-red-700 dark:text-red-300 border-red-200 dark:border-red-500/50 cursor-wait'
                  : 'bg-red-50 hover:bg-red-100 dark:bg-red-950/40 dark:hover:bg-red-900/60 text-red-700 dark:text-red-300 border-red-200 dark:border-red-800/60 hover:border-red-400 dark:hover:border-red-600 active:scale-95'
              }`}
              title="Sincronizar agora para buscar novos vídeos da playlist do YouTube"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin text-red-500' : 'text-red-500'}`} />
              <span className="hidden sm:inline">{isRefreshing ? 'Atualizando...' : 'Atualizar Playlist'}</span>
            </button>
          )}

          {onOpenEditModal && (
            <button
              onClick={onOpenEditModal}
              className="p-1.5 sm:p-2 rounded-xl bg-gray-100 hover:bg-gray-200 dark:bg-gray-900 dark:hover:bg-gray-800 text-gray-700 dark:text-gray-300 hover:text-purple-600 dark:hover:text-purple-400 border border-gray-200 dark:border-gray-800 transition-all shrink-0"
              title="Editar Dados & Capa"
            >
              <Edit3 className="w-4 h-4" />
            </button>
          )}

          <button
            onClick={() => {
              if (confirm(`Deseja excluir "${series.title}"?`)) {
                onDeleteSeries(series.id);
                onBackToCatalog();
              }
            }}
            className="p-1.5 sm:p-2 rounded-xl bg-gray-100 hover:bg-rose-50 dark:bg-gray-900 dark:hover:bg-rose-950/40 text-gray-600 hover:text-rose-600 dark:text-gray-400 dark:hover:text-rose-400 border border-gray-200 dark:border-gray-800 hover:border-rose-200 dark:hover:border-rose-900 transition-all shrink-0"
            title="Excluir Coleção"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Sync Feedback Toast Notification Banner */}
      {syncFeedback && (
        <div className={`px-4 py-2.5 text-xs font-semibold flex items-center justify-between gap-3 border-b animate-in fade-in slide-in-from-top-2 duration-200 z-20 ${
          syncFeedback.type === 'success'
            ? 'bg-emerald-950/90 text-emerald-200 border-emerald-800/80 shadow-lg shadow-emerald-950/30'
            : syncFeedback.type === 'error'
            ? 'bg-rose-950/90 text-rose-200 border-rose-800/80 shadow-lg shadow-rose-950/30'
            : 'bg-indigo-950/90 text-indigo-200 border-indigo-800/80 shadow-lg shadow-indigo-950/30'
        }`}>
          <div className="flex items-center gap-2 max-w-4xl mx-auto">
            {syncFeedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            ) : syncFeedback.type === 'error' ? (
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
            ) : (
              <Info className="w-4 h-4 text-indigo-400 shrink-0" />
            )}
            <span>{syncFeedback.message}</span>
          </div>
          <button
            onClick={() => setSyncFeedback(null)}
            className="p-1 rounded-lg hover:bg-white/10 text-white/70 hover:text-white transition-colors"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Main Studio Workspace (2-Column Player + Sidebar) */}
      <div className="flex-1 flex flex-col lg:flex-row lg:overflow-hidden overflow-y-auto relative">
        {/* ================= LEFT / MAIN VIDEO PLAYER WORKSPACE ================= */}
        <div className="flex-1 flex flex-col lg:h-full lg:overflow-y-auto bg-gray-50 dark:bg-black text-gray-900 dark:text-white p-3 sm:p-5 space-y-4 shrink-0 lg:shrink">
          {/* Cinema Video Player Container */}
          <div className="relative w-full aspect-video max-h-[70vh] bg-black rounded-2xl sm:rounded-3xl overflow-hidden border border-gray-200 dark:border-gray-800 shadow-2xl flex items-center justify-center group shrink-0">
            {playingEpisode ? (
              (playingFile || playingEpisode.fileId) ? (
                <video
                  ref={videoRef}
                  key={playingFile?.id || playingEpisode.fileId}
                  src={resolveApiUrl(`/api/stream/${playingFile?.id || playingEpisode.fileId}`)}
                  controls
                  autoPlay
                  playsInline
                  onEnded={handleEpisodeEnded}
                  className="w-full h-full object-contain"
                />
              ) : ytEmbedUrl ? (
                <iframe
                  ref={iframeRef}
                  key={playingEpisode.id}
                  id="yt-player"
                  src={ytEmbedUrl}
                  title={playingEpisode.title}
                  className="w-full h-full border-0"
                  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                  allowFullScreen
                  onLoad={() => {
                    isIframeLoadedRef.current = true;
                    try {
                      iframeRef.current?.contentWindow?.postMessage(
                        JSON.stringify({ event: 'listening', id: 'yt-player' }),
                        'https://www.youtube.com'
                      );
                    } catch (e) {}
                  }}
                />
              ) : (
                <div className="flex flex-col items-center justify-center text-center p-8 text-gray-400">
                  <Tv className="w-12 h-12 mb-3 text-purple-400" />
                  <p className="text-sm font-semibold">Fonte de vídeo não disponível</p>
                </div>
              )
            ) : (
              <div className="flex flex-col items-center justify-center text-center p-8 space-y-4 max-w-md">
                <div className="w-16 h-16 rounded-2xl bg-purple-600/20 border border-purple-500/30 flex items-center justify-center text-purple-400">
                  <Tv className="w-8 h-8" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-gray-900 dark:text-white">Nenhum vídeo selecionado</h3>
                  <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">Selecione um vídeo na barra lateral ou clique no botão abaixo para começar.</p>
                </div>
                <button
                  onClick={handlePlayRandom}
                  className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold shadow-lg shadow-purple-500/25 transition-all active:scale-95"
                >
                  <Shuffle className="w-4 h-4" />
                  <span>Assistir Aleatório</span>
                </button>
              </div>
            )}

            {/* Autoplay Next Episode Countdown Overlay */}
            {countdown !== null && nextEpisodeToPlay && (
              <div className="absolute inset-0 z-40 bg-black/85 backdrop-blur-md flex flex-col items-center justify-center text-center p-6 space-y-4 animate-in fade-in duration-200">
                <div className="w-14 h-14 rounded-full bg-purple-600/30 border border-purple-500/50 flex items-center justify-center text-purple-300 animate-pulse font-mono text-xl font-black">
                  {countdown}
                </div>
                <div className="space-y-1 max-w-md">
                  <span className="text-[11px] font-bold text-purple-400 uppercase tracking-wider">
                    ⏭️ Próximo Episódio em {countdown}s
                  </span>
                  <h3 className="text-sm sm:text-base font-bold text-white line-clamp-2">
                    {nextEpisodeToPlay.title}
                  </h3>
                </div>
                <div className="flex items-center gap-3 pt-2">
                  <button
                    onClick={() => {
                      setCountdown(null);
                      setNextEpisodeToPlay(null);
                    }}
                    className="px-4 py-2 rounded-xl bg-gray-800 hover:bg-gray-700 text-gray-300 text-xs font-bold transition-all border border-gray-700"
                  >
                    Cancelar
                  </button>
                  <button
                    onClick={() => handleStartPlaying(nextEpisodeToPlay)}
                    className="flex items-center gap-1.5 px-5 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold shadow-lg shadow-purple-600/30 transition-all active:scale-95"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    <span>Tocar Agora</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Episode Info & Controls Bar */}
          {playingEpisode && (
            <div className="bg-white dark:bg-gray-900/80 p-4 sm:p-5 rounded-2xl sm:rounded-3xl border border-gray-200 dark:border-gray-800/90 shadow-lg dark:shadow-xl space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-gray-100 dark:border-gray-800/80 pb-4">
                <div className="space-y-1 overflow-hidden flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="px-2 py-0.5 rounded-lg bg-purple-100 dark:bg-purple-600/20 text-purple-700 dark:text-purple-300 border border-purple-200 dark:border-purple-500/30 text-[11px] font-black uppercase">
                      T{playingEpisode.seasonNumber || 1}:E{playingEpisode.episodeNumber}
                    </span>
                    {playingEpisode.duration && (
                      <span className="flex items-center gap-1 text-xs text-gray-500 dark:text-gray-400 font-mono">
                        <Clock className="w-3.5 h-3.5" />
                        <span>{playingEpisode.duration}</span>
                      </span>
                    )}
                    {playingEpisode.isCompleted && (
                      <span className="flex items-center gap-1 text-[11px] font-bold text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/60 px-2 py-0.5 rounded-lg border border-emerald-200 dark:border-emerald-800/60">
                        <CheckCircle2 className="w-3 h-3" />
                        <span>Assistido</span>
                      </span>
                    )}
                  </div>
                  <div className="min-w-0 flex-1 overflow-hidden">
                    <MarqueeTitle
                      text={playingEpisode.title}
                      as="h2"
                      className="text-base sm:text-lg font-bold text-gray-900 dark:text-white leading-tight"
                    />
                  </div>
                </div>

                {/* Main Player Action Buttons */}
                <div className="flex items-center gap-2 flex-wrap shrink-0">
                  {/* Mark as watched toggle */}
                  <button
                    onClick={() => onToggleEpisodeCompletion(playingEpisode.id)}
                    className={`flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold border transition-all active:scale-95 ${
                      playingEpisode.isCompleted
                        ? 'bg-emerald-600 hover:bg-emerald-500 text-white border-emerald-500 shadow-sm shadow-emerald-500/30'
                        : 'bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-750 text-gray-700 dark:text-gray-300 border-gray-200 dark:border-gray-700 hover:text-emerald-600 dark:hover:text-emerald-400'
                    }`}
                    title={playingEpisode.isCompleted ? 'Marcar como não assistido' : 'Marcar como assistido'}
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    <span>{playingEpisode.isCompleted ? 'Concluído' : 'Marcar Visto'}</span>
                  </button>

                  {/* Save YouTube Video to Telegram Button (1-click) */}
                  {!playingFile && !playingEpisode.fileId && isYouTubeVideoUrl(playingEpisode.videoUrl || playingEpisode.embedUrl) && (
                    <button
                      onClick={() => handleSaveEpisodeToTelegram(playingEpisode)}
                      disabled={!!savingEpisodeMap[playingEpisode.id]}
                      className={`flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold transition-all border active:scale-95 ${
                        savingEpisodeMap[playingEpisode.id]
                          ? 'bg-sky-500/20 text-sky-700 dark:text-sky-300 border-sky-400/50 cursor-wait'
                          : 'bg-sky-500/15 hover:bg-sky-500/25 text-sky-700 dark:text-sky-300 border-sky-400/40 dark:border-sky-500/40 shadow-sm'
                      }`}
                      title="Baixar do YouTube e salvar permanentemente no seu Telegram (não depende mais do YouTube)"
                    >
                      {savingEpisodeMap[playingEpisode.id] ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                          <span>{savingEpisodeMap[playingEpisode.id].progress}%</span>
                        </>
                      ) : (
                        <>
                          <CloudUpload className="w-4 h-4 shrink-0" />
                          <span>Salvar no Telegram</span>
                        </>
                      )}
                    </button>
                  )}

                  {/* Download to Cache Button */}
                  {playingFile && (
                    <button
                      onClick={() => setDownloadTargetFile(playingFile)}
                      className="p-2 rounded-xl bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white border border-gray-200 dark:border-gray-700 transition-all active:scale-95"
                      title="Baixar para Cache Local"
                    >
                      <Download className="w-4 h-4" />
                    </button>
                  )}

                  {/* Quick Picture-in-Picture Button */}
                  {onMinimizeToFloatingPiP && (
                    <button
                      onClick={handleEnterPiP}
                      className="p-2 rounded-xl bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-300 hover:text-red-600 dark:hover:text-red-400 border border-gray-200 dark:border-gray-700 transition-all active:scale-95"
                      title="Janela Flutuante (Picture-in-Picture)"
                    >
                      <Airplay className="w-4 h-4 text-red-500 dark:text-red-400" />
                    </button>
                  )}

                  {/* Previous Episode Button */}
                  <button
                    onClick={handlePlayPrevious}
                    disabled={!getPreviousEpisode(playingEpisode)}
                    className="p-2 rounded-xl bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-300 border border-gray-200 dark:border-gray-700 disabled:opacity-30 disabled:cursor-not-allowed transition-all"
                    title="Vídeo Anterior"
                  >
                    <SkipBack className="w-4 h-4" />
                  </button>

                  {/* Next Episode Button */}
                  <button
                    onClick={handlePlayNext}
                    disabled={!getNextEpisode(playingEpisode)}
                    className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold shadow-md shadow-purple-600/30 disabled:opacity-30 disabled:cursor-not-allowed transition-all active:scale-95"
                    title="Próximo Vídeo"
                  >
                    <span>Próximo</span>
                    <SkipForward className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Description / Additional Info */}
              {playingEpisode.description ? (
                <p className="text-xs text-gray-600 dark:text-gray-400 leading-relaxed max-w-4xl whitespace-pre-line">
                  {playingEpisode.description}
                </p>
              ) : series.description ? (
                <p className="text-xs text-gray-600 dark:text-gray-400 leading-relaxed max-w-4xl">
                  {series.description}
                </p>
              ) : null}
            </div>
          )}
        </div>

        {/* ================= RIGHT / BARRA LATERAL DE VÍDEOS (PLAYLIST SIDEBAR) ================= */}
        {isSidebarOpen && (
          <div className="w-full lg:w-96 xl:w-[420px] flex flex-col lg:h-full bg-white dark:bg-gray-950 border-t lg:border-t-0 lg:border-l border-gray-200 dark:border-gray-800 shrink-0 z-10 transition-all">
            {/* Sidebar Controls Header */}
            <div className="p-3.5 bg-gray-50/90 dark:bg-gray-900/90 border-b border-gray-200 dark:border-gray-800 space-y-3 shrink-0">
              {/* Header Title & Mode Switches */}
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Film className="w-4 h-4 text-purple-600 dark:text-purple-400" />
                  <h3 className="text-xs font-bold text-gray-900 dark:text-white uppercase tracking-wider">
                    Vídeos do Canal ({filteredEpisodes.length}{filteredEpisodes.length !== seasonEpisodes.length ? ` / ${seasonEpisodes.length}` : ''})
                  </h3>
                </div>

                {/* View Mode Toggle: Lista vs Grade */}
                <div className="flex items-center bg-gray-100 dark:bg-gray-950 p-0.5 rounded-xl border border-gray-200 dark:border-gray-800">
                  <button
                    onClick={() => setViewMode('list')}
                    className={`flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-bold transition-all ${
                      viewMode === 'list'
                        ? 'bg-purple-600 text-white shadow-xs'
                        : 'text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
                    }`}
                    title="Visualizar em Lista"
                  >
                    <List className="w-3.5 h-3.5" />
                    <span className="text-[10px]">Lista</span>
                  </button>
                  <button
                    onClick={() => setViewMode('grid')}
                    className={`flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-bold transition-all ${
                      viewMode === 'grid'
                        ? 'bg-purple-600 text-white shadow-xs'
                        : 'text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
                    }`}
                    title="Visualizar em Grade"
                  >
                    <LayoutGrid className="w-3.5 h-3.5" />
                    <span className="text-[10px]">Grade</span>
                  </button>
                </div>
              </div>

              {/* Action Buttons: Assistir Aleatório & Tocar Próximo Automático */}
              <div className="grid grid-cols-2 gap-2">
                {/* Botão Assistir Aleatório */}
                <button
                  onClick={handlePlayRandom}
                  className={`flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold transition-all border active:scale-95 shadow-sm ${
                    isShuffle
                      ? 'bg-amber-500/20 text-amber-700 dark:text-amber-300 border-amber-400 dark:border-amber-500/40 hover:bg-amber-500/30'
                      : 'bg-white dark:bg-gray-800/90 text-gray-700 dark:text-gray-300 border-gray-200 dark:border-gray-750 hover:bg-gray-100 dark:hover:bg-gray-800 hover:text-gray-900 dark:hover:text-white'
                  }`}
                  title="Tocar um vídeo aleatório da lista"
                >
                  <Shuffle className={`w-3.5 h-3.5 ${isShuffle ? 'text-amber-500 dark:text-amber-400' : ''}`} />
                  <span>{isShuffle ? 'Aleatório: Ativo' : 'Aleatório'}</span>
                </button>

                {/* Botão Tocar Próximo Automaticamente */}
                <button
                  onClick={() => setIsAutoPlayNext(!isAutoPlayNext)}
                  className={`flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold transition-all border active:scale-95 shadow-sm ${
                    isAutoPlayNext
                      ? 'bg-emerald-600/20 text-emerald-700 dark:text-emerald-300 border-emerald-400 dark:border-emerald-500/40 hover:bg-emerald-600/30'
                      : 'bg-white dark:bg-gray-800/90 text-gray-700 dark:text-gray-400 border-gray-200 dark:border-gray-750 hover:bg-gray-100 dark:hover:bg-gray-800 hover:text-gray-900 dark:hover:text-white'
                  }`}
                  title={isAutoPlayNext ? 'Autoplay ativado (toca o próximo ao finalizar)' : 'Autoplay desativado'}
                >
                  <Sparkles className={`w-3.5 h-3.5 ${isAutoPlayNext ? 'text-emerald-600 dark:text-emerald-400' : ''}`} />
                  <span>{isAutoPlayNext ? 'Autoplay: Ligado' : 'Autoplay: Off'}</span>
                </button>
              </div>

              {/* YouTube AutoSync Status Badge */}
              {series.youtubeUrl && (
                <div className="flex items-center justify-between px-2.5 py-1.5 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/40 text-[10px] text-red-700 dark:text-red-300">
                  <div className="flex items-center gap-1.5 truncate">
                    <Youtube className="w-3.5 h-3.5 text-red-600 dark:text-red-400 shrink-0" />
                    <span className="truncate">
                      {series.lastSyncedAt 
                        ? `Atualizado: ${new Date(series.lastSyncedAt).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`
                        : 'Sincronização diária ativa'}
                    </span>
                  </div>
                  {onRefreshSeries && (
                    <button
                      onClick={handleRefreshPlaylist}
                      disabled={isRefreshing}
                      className="text-[10px] font-bold text-red-600 dark:text-red-400 hover:text-red-800 dark:hover:text-red-200 underline disabled:opacity-50 shrink-0"
                    >
                      {isRefreshing ? 'Buscando...' : 'Sincronizar'}
                    </button>
                  )}
                </div>
              )}

              {/* Fast Search Input */}
              <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Pesquisar entre todos os vídeos..."
                  className="w-full pl-9 pr-8 py-2 text-xs rounded-xl bg-white dark:bg-gray-950 border border-gray-200 dark:border-gray-800 focus:outline-none focus:ring-2 focus:ring-purple-500 text-gray-900 dark:text-white placeholder-gray-400 dark:placeholder-gray-500"
                />
                {searchQuery && (
                  <button
                    onClick={() => setSearchQuery('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 text-gray-400 hover:text-gray-900 dark:hover:text-white"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {/* Filter & Sort Controls */}
              <div className="space-y-1.5 pt-0.5">
                <div className="grid grid-cols-2 gap-1.5">
                  {/* Sort Selector */}
                  <div className="relative">
                    <div className="absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none text-purple-600 dark:text-purple-400">
                      <ArrowUpDown className="w-3 h-3" />
                    </div>
                    <select
                      value={sortOption}
                      onChange={(e) => setSortOption(e.target.value as 'oldest' | 'newest' | 'title-asc' | 'title-desc' | 'duration-desc' | 'duration-asc')}
                      className="w-full appearance-none pl-7 pr-6 py-1.5 bg-white dark:bg-gray-950/90 border border-gray-200 dark:border-gray-800 rounded-lg text-[11px] font-medium text-gray-800 dark:text-gray-200 hover:border-gray-300 dark:hover:border-gray-700 focus:outline-none focus:ring-1 focus:ring-purple-500 cursor-pointer"
                      title="Ordenar vídeos"
                    >
                      <option value="oldest">Mais antigos primeiro</option>
                      <option value="newest">Mais recentes primeiro</option>
                      <option value="title-asc">Nome (A - Z)</option>
                      <option value="title-desc">Nome (Z - A)</option>
                      <option value="duration-desc">Maior duração</option>
                      <option value="duration-asc">Menor duração</option>
                    </select>
                    <div className="absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none text-gray-400 dark:text-gray-500">
                      <ChevronDown className="w-3 h-3" />
                    </div>
                  </div>

                  {/* Duration Selector */}
                  <div className="relative">
                    <div className="absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none text-purple-600 dark:text-purple-400">
                      <SlidersHorizontal className="w-3 h-3" />
                    </div>
                    <select
                      value={durationFilter}
                      onChange={(e) => setDurationFilter(e.target.value as 'all' | 'short' | 'medium' | 'long')}
                      className="w-full appearance-none pl-7 pr-6 py-1.5 bg-white dark:bg-gray-950/90 border border-gray-200 dark:border-gray-800 rounded-lg text-[11px] font-medium text-gray-800 dark:text-gray-200 hover:border-gray-300 dark:hover:border-gray-700 focus:outline-none focus:ring-1 focus:ring-purple-500 cursor-pointer"
                      title="Filtrar por duração"
                    >
                      <option value="all">Todas as durações</option>
                      <option value="short">Curtos (&lt; 10 min)</option>
                      <option value="medium">Médios (10 - 30 min)</option>
                      <option value="long">Longos (&gt; 30 min)</option>
                    </select>
                    <div className="absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none text-gray-400 dark:text-gray-500">
                      <ChevronDown className="w-3 h-3" />
                    </div>
                  </div>
                </div>

                {/* Status Filter Chips & Reset */}
                <div className="flex items-center justify-between gap-1">
                  <div className="flex items-center gap-1 overflow-x-auto scrollbar-none py-0.5">
                    <button
                      onClick={() => setStatusFilter('all')}
                      className={`px-2 py-0.5 rounded-md text-[10px] font-semibold whitespace-nowrap transition-colors ${
                        statusFilter === 'all'
                          ? 'bg-purple-100 dark:bg-purple-600/30 text-purple-700 dark:text-purple-300 border border-purple-300 dark:border-purple-500/50'
                          : 'bg-white dark:bg-gray-950/70 text-gray-600 dark:text-gray-400 border border-gray-200 dark:border-gray-800/80 hover:text-gray-900 dark:hover:text-gray-200'
                      }`}
                    >
                      Todos ({seasonEpisodes.length})
                    </button>
                    <button
                      onClick={() => setStatusFilter('unwatched')}
                      className={`px-2 py-0.5 rounded-md text-[10px] font-semibold whitespace-nowrap transition-colors ${
                        statusFilter === 'unwatched'
                          ? 'bg-purple-100 dark:bg-purple-600/30 text-purple-700 dark:text-purple-300 border border-purple-300 dark:border-purple-500/50'
                          : 'bg-white dark:bg-gray-950/70 text-gray-600 dark:text-gray-400 border border-gray-200 dark:border-gray-800/80 hover:text-gray-900 dark:hover:text-gray-200'
                      }`}
                    >
                      Não vistos ({unwatchedCount})
                    </button>
                    <button
                      onClick={() => setStatusFilter('watched')}
                      className={`px-2 py-0.5 rounded-md text-[10px] font-semibold whitespace-nowrap transition-colors ${
                        statusFilter === 'watched'
                          ? 'bg-purple-100 dark:bg-purple-600/30 text-purple-700 dark:text-purple-300 border border-purple-300 dark:border-purple-500/50'
                          : 'bg-white dark:bg-gray-950/70 text-gray-600 dark:text-gray-400 border border-gray-200 dark:border-gray-800/80 hover:text-gray-900 dark:hover:text-gray-200'
                      }`}
                    >
                      Vistos ({watchedCount})
                    </button>
                    {inProgressCount > 0 && (
                      <button
                        onClick={() => setStatusFilter('in-progress')}
                        className={`px-2 py-0.5 rounded-md text-[10px] font-semibold whitespace-nowrap transition-colors ${
                          statusFilter === 'in-progress'
                            ? 'bg-purple-100 dark:bg-purple-600/30 text-purple-700 dark:text-purple-300 border border-purple-300 dark:border-purple-500/50'
                            : 'bg-white dark:bg-gray-950/70 text-gray-600 dark:text-gray-400 border border-gray-200 dark:border-gray-800/80 hover:text-gray-900 dark:hover:text-gray-200'
                        }`}
                      >
                        Em progresso ({inProgressCount})
                      </button>
                    )}
                  </div>

                  {/* Reset Filters button if any filter is non-default */}
                  {(sortOption !== 'oldest' || statusFilter !== 'all' || durationFilter !== 'all') && (
                    <button
                      onClick={() => {
                        setSortOption('oldest');
                        setStatusFilter('all');
                        setDurationFilter('all');
                      }}
                      className="flex items-center gap-1 px-1.5 py-0.5 text-[10px] text-gray-500 dark:text-gray-400 hover:text-purple-600 dark:hover:text-purple-300 hover:bg-purple-50 dark:hover:bg-purple-950/30 rounded transition-colors shrink-0"
                      title="Redefinir ordenação e filtros"
                    >
                      <RotateCcw className="w-2.5 h-2.5" />
                      <span>Limpar</span>
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Sidebar Episode List / Grid Content */}
            <div className="lg:flex-1 lg:overflow-y-auto p-2 sm:p-3 scrollbar-thin scrollbar-thumb-gray-300 dark:scrollbar-thumb-gray-800 max-h-[500px] lg:max-h-none">
              {filteredEpisodes.length > 0 ? (
                viewMode === 'list' ? (
                  // ================= LIST VIEW =================
                  <div className="space-y-1.5">
                    {filteredEpisodes.map((ep) => {
                      const isCurrent = playingEpisode?.id === ep.id;
                      const thumb = getEpisodeThumbnail(ep);
                      const epFile = ep.fileId ? allFiles.find(f => f.id === ep.fileId) : null;

                      return (
                        <div
                          key={ep.id}
                          ref={isCurrent ? activeEpisodeRef : null}
                          onClick={() => handleStartPlaying(ep)}
                          className={`flex items-center gap-2.5 p-2 rounded-2xl cursor-pointer transition-all border text-xs group ${
                            isCurrent
                              ? 'bg-purple-50 dark:bg-purple-950/60 border-purple-400 dark:border-purple-500/80 shadow-md shadow-purple-500/10 dark:shadow-purple-950/40 text-purple-900 dark:text-white font-bold'
                              : ep.isCompleted
                              ? 'bg-gray-50/70 dark:bg-gray-900/40 border-gray-200/80 dark:border-gray-850 hover:bg-gray-100/70 dark:hover:bg-gray-900/80 text-gray-500 dark:text-gray-400'
                              : 'bg-white dark:bg-gray-900/70 border-gray-200 dark:border-gray-800/80 hover:bg-gray-50 dark:hover:bg-gray-850 text-gray-800 dark:text-gray-200'
                          }`}
                        >
                          {/* Completion Checkbox */}
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              onToggleEpisodeCompletion(ep.id);
                            }}
                            className="p-0.5 text-gray-400 hover:text-emerald-600 dark:hover:text-emerald-400 shrink-0 transition-colors"
                            title={ep.isCompleted ? 'Assistido' : 'Marcar como assistido'}
                          >
                            {ep.isCompleted ? (
                              <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 fill-emerald-500/20" />
                            ) : (
                              <Circle className="w-4 h-4" />
                            )}
                          </button>

                          {/* Mini Thumbnail with Duration Overlay */}
                          <div className="relative w-20 h-12 rounded-xl overflow-hidden bg-black shrink-0 border border-gray-200 dark:border-gray-800">
                            <img
                              src={thumb}
                              alt={ep.title}
                              className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                              loading="lazy"
                            />
                            {ep.duration && (
                              <span className="absolute bottom-0.5 right-0.5 px-1 py-0.2 bg-black/85 text-gray-200 font-mono text-[9px] rounded font-bold">
                                {ep.duration}
                              </span>
                            )}
                            {isCurrent && (
                              <div className="absolute inset-0 bg-purple-600/40 flex items-center justify-center">
                                <Play className="w-4 h-4 text-white fill-current animate-pulse" />
                              </div>
                            )}
                          </div>

                          {/* Video Info */}
                          <div className="flex-1 overflow-hidden">
                            <div className="flex items-center gap-1.5">
                              <span className="text-[10px] font-mono text-purple-600 dark:text-purple-400 shrink-0">
                                #{ep.episodeNumber}
                              </span>
                              <span className={`truncate block leading-tight ${isCurrent ? 'text-purple-700 dark:text-purple-300 font-bold' : ''}`}>
                                {ep.title}
                              </span>
                            </div>
                            {ep.isCompleted && (
                              <span className="text-[10px] text-emerald-600 dark:text-emerald-400/90 flex items-center gap-1 mt-0.5">
                                ✓ Assistido
                              </span>
                            )}
                          </div>

                          {/* Save to Telegram (1-click) or Download Button */}
                          {!epFile && !ep.fileId && isYouTubeVideoUrl(ep.videoUrl || ep.embedUrl) ? (
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                handleSaveEpisodeToTelegram(ep);
                              }}
                              disabled={!!savingEpisodeMap[ep.id]}
                              className={`p-1.5 rounded-lg transition-all shrink-0 flex items-center gap-1 ${
                                savingEpisodeMap[ep.id]
                                  ? 'text-sky-600 dark:text-sky-400 bg-sky-50 dark:bg-sky-950/40 opacity-100 cursor-wait'
                                  : 'text-sky-600 dark:text-sky-400 hover:bg-sky-50 dark:hover:bg-sky-950/40 opacity-80 group-hover:opacity-100'
                              }`}
                              title={savingEpisodeMap[ep.id]?.stageLabel || 'Salvar vídeo no Telegram (1 clique)'}
                            >
                              {savingEpisodeMap[ep.id] ? (
                                <>
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  <span className="text-[10px] font-bold">{savingEpisodeMap[ep.id].progress}%</span>
                                </>
                              ) : (
                                <CloudUpload className="w-3.5 h-3.5" />
                              )}
                            </button>
                          ) : (epFile || ep.fileId) ? (
                            <>
                              <span
                                className="p-1 text-emerald-600 dark:text-emerald-400 shrink-0"
                                title="Salvo no Telegram"
                              >
                                <Cloud className="w-3.5 h-3.5" />
                              </span>
                              {epFile && (
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setDownloadTargetFile(epFile);
                                  }}
                                  className="p-1.5 rounded-lg text-gray-400 dark:text-gray-500 hover:text-purple-600 dark:hover:text-purple-400 hover:bg-purple-50 dark:hover:bg-purple-950/40 opacity-0 group-hover:opacity-100 transition-all shrink-0"
                                  title="Baixar para Cache Local"
                                >
                                  <Download className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </>
                          ) : null}

                          {/* Delete Video Button */}
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDeleteEpisode(ep);
                            }}
                            className="p-1.5 rounded-lg text-gray-400 dark:text-gray-500 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 opacity-0 group-hover:opacity-100 transition-all shrink-0"
                            title="Remover vídeo da lista (não será reimportado nas sincronizações)"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>

                          {/* Quick Play Arrow on Hover */}
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              handleStartPlaying(ep);
                            }}
                            className={`p-1.5 rounded-lg opacity-0 group-hover:opacity-100 transition-opacity ${
                              isCurrent ? 'bg-purple-600 text-white opacity-100' : 'bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 hover:text-purple-600 dark:hover:text-white'
                            }`}
                            title="Assistir agora"
                          >
                            <Play className="w-3 h-3 fill-current" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  // ================= GRID VIEW =================
                  <div className="grid grid-cols-2 gap-2.5">
                    {filteredEpisodes.map((ep) => {
                      const isCurrent = playingEpisode?.id === ep.id;
                      const thumb = getEpisodeThumbnail(ep);
                      const epFile = allFiles?.find(f => f.id === ep.fileId);

                      return (
                        <div
                          key={ep.id}
                          ref={isCurrent ? activeEpisodeRef : null}
                          onClick={() => handleStartPlaying(ep)}
                          className={`flex flex-col rounded-2xl overflow-hidden cursor-pointer transition-all border group relative ${
                            isCurrent
                              ? 'bg-purple-50 dark:bg-purple-950/70 border-purple-500 shadow-md shadow-purple-500/10 dark:shadow-purple-950/50 ring-2 ring-purple-500/50'
                              : ep.isCompleted
                              ? 'bg-gray-50/70 dark:bg-gray-900/40 border-gray-200 dark:border-gray-850 hover:bg-gray-100/80 dark:hover:bg-gray-900 opacity-80'
                              : 'bg-white dark:bg-gray-900/80 border-gray-200 dark:border-gray-800 hover:bg-gray-50 dark:hover:bg-gray-850 hover:border-gray-300 dark:hover:border-gray-700'
                          }`}
                        >
                          {/* Thumbnail Image Container */}
                          <div className="relative aspect-video w-full bg-black overflow-hidden">
                            <img
                              src={thumb}
                              alt={ep.title}
                              className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                              loading="lazy"
                            />
                            {ep.duration && (
                              <span className="absolute bottom-1 right-1 px-1.5 py-0.5 bg-black/85 text-white font-mono text-[9px] rounded-md font-bold">
                                {ep.duration}
                              </span>
                            )}
                            <span className="absolute top-1 left-1 px-1.5 py-0.5 bg-purple-950/90 text-purple-300 font-mono text-[9px] rounded-md font-bold border border-purple-800/60">
                              #{ep.episodeNumber}
                            </span>
                            {isCurrent && (
                              <div className="absolute inset-0 bg-purple-600/40 flex items-center justify-center">
                                <Play className="w-6 h-6 text-white fill-current animate-pulse" />
                              </div>
                            )}
                            {ep.isCompleted && (
                              <div className="absolute top-1 right-1 p-0.5 bg-emerald-950/90 text-emerald-400 rounded-full border border-emerald-700/60">
                                <Check className="w-3 h-3 stroke-[3]" />
                              </div>
                            )}
                          </div>

                          {/* Card Text Content */}
                          <div className="p-2.5 space-y-1 flex-1 flex flex-col justify-between">
                            <h4 className={`text-[11px] font-semibold line-clamp-2 leading-tight ${isCurrent ? 'text-purple-700 dark:text-purple-300 font-bold' : 'text-gray-800 dark:text-gray-200'}`}>
                              {ep.title}
                            </h4>
                            <div className="flex items-center justify-between pt-1 border-t border-gray-100 dark:border-gray-800/60 mt-1">
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onToggleEpisodeCompletion(ep.id);
                                }}
                                className="text-[10px] text-gray-500 dark:text-gray-400 hover:text-emerald-600 dark:hover:text-emerald-400 transition-colors"
                              >
                                {ep.isCompleted ? '✓ Visto' : 'Marcar visto'}
                              </button>
                              <div className="flex items-center gap-1">
                                {!epFile && !ep.fileId && isYouTubeVideoUrl(ep.videoUrl || ep.embedUrl) ? (
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleSaveEpisodeToTelegram(ep);
                                    }}
                                    disabled={!!savingEpisodeMap[ep.id]}
                                    className={`p-1 rounded-md transition-all flex items-center gap-0.5 ${
                                      savingEpisodeMap[ep.id]
                                        ? 'text-sky-600 dark:text-sky-400 bg-sky-50 dark:bg-sky-950/40 opacity-100 cursor-wait'
                                        : 'text-sky-600 dark:text-sky-400 hover:bg-sky-50 dark:hover:bg-sky-950/40 opacity-85 group-hover:opacity-100'
                                    }`}
                                    title={savingEpisodeMap[ep.id]?.stageLabel || 'Salvar vídeo no Telegram (1 clique)'}
                                  >
                                    {savingEpisodeMap[ep.id] ? (
                                      <>
                                        <Loader2 className="w-3 h-3 animate-spin" />
                                        <span className="text-[9px] font-bold">{savingEpisodeMap[ep.id].progress}%</span>
                                      </>
                                    ) : (
                                      <CloudUpload className="w-3 h-3" />
                                    )}
                                  </button>
                                ) : (epFile || ep.fileId) ? (
                                  <>
                                    <span className="p-0.5 text-emerald-600 dark:text-emerald-400" title="Salvo no Telegram">
                                      <Cloud className="w-3 h-3" />
                                    </span>
                                    {epFile && (
                                      <button
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setDownloadTargetFile(epFile);
                                        }}
                                        className="p-1 rounded-md text-gray-400 dark:text-gray-500 hover:text-purple-600 dark:hover:text-purple-400 hover:bg-purple-50 dark:hover:bg-purple-950/40 opacity-0 group-hover:opacity-100 transition-all"
                                        title="Baixar para Cache Local"
                                      >
                                        <Download className="w-3 h-3" />
                                      </button>
                                    )}
                                  </>
                                ) : null}
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleDeleteEpisode(ep);
                                  }}
                                  className="p-1 rounded-md text-gray-400 dark:text-gray-500 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 opacity-0 group-hover:opacity-100 transition-all"
                                  title="Remover vídeo da lista"
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleStartPlaying(ep);
                                  }}
                                  className="p-1 rounded-md text-purple-600 dark:text-purple-400 opacity-0 group-hover:opacity-100 transition-opacity"
                                  title="Assistir agora"
                                >
                                  <Play className="w-3 h-3 fill-current" />
                                </button>
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )
              ) : (
                <div className="flex flex-col items-center justify-center p-8 text-center text-gray-400 space-y-3">
                  <Search className="w-8 h-8 text-gray-400 dark:text-gray-500" />
                  <p className="text-xs font-semibold text-gray-800 dark:text-gray-200">Nenhum vídeo encontrado</p>
                  <p className="text-[10px] text-gray-500 dark:text-gray-400 max-w-[220px]">
                    Nenhum vídeo corresponde aos filtros e termos de busca selecionados.
                  </p>
                  {(sortOption !== 'oldest' || statusFilter !== 'all' || durationFilter !== 'all' || searchQuery.trim() !== '') && (
                    <button
                      onClick={() => {
                        setSearchQuery('');
                        setSortOption('oldest');
                        setStatusFilter('all');
                        setDurationFilter('all');
                      }}
                      className="px-3 py-1.5 bg-purple-100 dark:bg-purple-600/30 hover:bg-purple-200 dark:hover:bg-purple-600/50 text-purple-700 dark:text-purple-200 border border-purple-300 dark:border-purple-500/40 rounded-lg text-xs font-medium transition-colors flex items-center gap-1.5"
                    >
                      <RotateCcw className="w-3 h-3" />
                      Limpar filtros e busca
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Video Download & Cache Progress Modal */}
      {downloadTargetFile && (
        <VideoDownloadModal
          file={downloadTargetFile}
          isOpen={!!downloadTargetFile}
          onClose={() => setDownloadTargetFile(null)}
        />
      )}

      {/* Cast & Smart TV Modal */}
      {playingEpisode && (playingFile || playingEpisode.fileId) && (
        <CastModal
          isOpen={isCastModalOpen}
          onClose={() => setIsCastModalOpen(false)}
          mediaUrl={resolveApiUrl(`/api/stream/${playingFile?.id || playingEpisode.fileId}`)}
          title={`${series.title} - ${playingEpisode.title}`}
          videoElementRef={videoRef}
          onEnterPiP={handleEnterPiP}
        />
      )}
    </div>
  );
};
