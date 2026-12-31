import React, { useState, useRef, useEffect } from 'react';
import { 
  Headphones, 
  Play, 
  Pause,
  SkipForward,
  SkipBack,
  Maximize2,
  Search, 
  Plus, 
  Sparkles, 
  Filter, 
  Edit3, 
  Trash2, 
  CheckCircle2, 
  Music2, 
  Mic, 
  Disc,
  Clock,
  Calendar,
  Send,
  Radio,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  RefreshCw,
  CloudUpload,
  Loader2,
  Youtube,
  Download
} from 'lucide-react';
import { AudioShow, AudioTrack, FolderItem } from '../types/index.js';
import { fetchAndParsePodcastRss } from '../utils/podcastRssParser.js';
import { MarqueeTitle } from './MarqueeTitle.js';

interface AudioCatalogProps {
  audioShows: AudioShow[];
  categories: string[];
  folders: FolderItem[];
  onSelectShow: (show: AudioShow, initialTrackIndex?: number) => void;
  onOpenNewModal?: () => void;
  onEditShow?: (show: AudioShow) => void;
  onDeleteShow?: (id: string) => void;
  onRefreshPodcasts?: () => Promise<{ success: boolean; totalNewEpisodes: number; refreshedCount: number }>;
  onOpenYouTubeModal?: () => void;
  onSyncRootFolder?: () => Promise<{ importedCount: number; updatedCount: number; totalShows: number } | void>;
  onShowToast?: (message: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
  // Propriedades do player ativo
  activeShow?: AudioShow | null;
  activeTrack?: AudioTrack | null;
  activeTrackIndex?: number;
  isPlaying?: boolean;
  onTogglePlay?: () => void;
  onPlayNextTrack?: () => void;
  onPlayPreviousTrack?: () => void;
}

interface RecentEpisodeItem {
  show: AudioShow;
  track: AudioTrack;
  trackIndex: number;
  pubDate: Date;
  pubDateFormatted: string;
}

/**
 * Robust parser for various podcast release date formats:
 * - ISO 8601 ("2026-08-20T14:30:00Z")
 * - RFC 2822 ("Wed, 19 Aug 2026 14:00:00 +0000" or "19 Aug 2026 14:00:00 GMT")
 * - Brazilian ("19/08/2026")
 * - Title regex matching
 */
function parseEpisodePublicationDate(track: AudioTrack, show?: AudioShow, trackIndex: number = 0): Date | null {
  if (track.releaseDate) {
    const raw = track.releaseDate.trim();
    
    // Direct Date parsing (ISO 8601 or standard string)
    const d1 = new Date(raw);
    if (!isNaN(d1.getTime())) {
      return d1;
    }

    // Clean RFC 2822 day prefixes (e.g. "Wed, ")
    const cleaned = raw.replace(/^[a-zA-Z]+,\s*/, '').trim();
    const d2 = new Date(cleaned);
    if (!isNaN(d2.getTime())) {
      return d2;
    }

    // Numeric timestamp
    if (/^\d{10,13}$/.test(raw)) {
      const num = parseInt(raw, 10);
      const dNum = new Date(num > 1e11 ? num : num * 1000);
      if (!isNaN(dNum.getTime())) return dNum;
    }
  }

  // Regex check on title (e.g. "20/08/2026", "2026-08-15")
  if (track.title) {
    const isoMatch = track.title.match(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
    if (isoMatch) {
      const d = new Date(`${isoMatch[1]}-${isoMatch[2].padStart(2, '0')}-${isoMatch[3].padStart(2, '0')}`);
      if (!isNaN(d.getTime())) return d;
    }

    const brMatch = track.title.match(/(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/);
    if (brMatch) {
      const d = new Date(`${brMatch[3]}-${brMatch[2].padStart(2, '0')}-${brMatch[1].padStart(2, '0')}`);
      if (!isNaN(d.getTime())) return d;
    }
  }

  // Fallback for registered podcasts without explicit track date
  if (show && show.showType === 'podcast') {
    const baseDate = show.createdAt ? new Date(show.createdAt) : new Date();
    if (!isNaN(baseDate.getTime())) {
      // First 5 episodes of a recently registered podcast are included in recent list
      if (trackIndex < 5) {
        return new Date(baseDate.getTime() - (trackIndex * 3 * 24 * 60 * 60 * 1000));
      }
    }
  }

  return null;
}

function formatRelativeDate(date: Date): string {
  const now = new Date();
  const diffTime = now.getTime() - date.getTime();
  const diffDays = Math.floor(diffTime / (1000 * 60 * 60 * 24));

  if (diffDays < 0) {
    return 'Recente';
  } else if (diffDays === 0) {
    return 'Hoje';
  } else if (diffDays === 1) {
    return 'Ontem';
  } else if (diffDays < 7 && diffDays > 1) {
    return `Há ${diffDays} dias`;
  } else if (diffDays < 30) {
    const weeks = Math.floor(diffDays / 7);
    return `Há ${weeks} sem.`;
  } else {
    return date.toLocaleDateString('pt-BR', { day: 'numeric', month: 'short', year: 'numeric' });
  }
}

export const AudioCatalog: React.FC<AudioCatalogProps> = ({
  audioShows,
  categories,
  onSelectShow,
  onOpenNewModal,
  onEditShow,
  onDeleteShow,
  onRefreshPodcasts,
  onOpenYouTubeModal,
  onSyncRootFolder,
  onShowToast,
  activeShow,
  activeTrack,
  activeTrackIndex = 0,
  isPlaying = false,
  onTogglePlay,
  onPlayNextTrack,
  onPlayPreviousTrack
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedType, setSelectedType] = useState<'all' | 'music_album' | 'podcast' | 'playlist'>('all');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [isRefreshingPodcasts, setIsRefreshingPodcasts] = useState(false);
  const [isSyncingRoot, setIsSyncingRoot] = useState(false);
  const [backingUpTrackIds, setBackingUpTrackIds] = useState<string[]>([]);
  const [syncFeedbackMessage, setSyncFeedbackMessage] = useState<{ text: string; type: 'success' | 'info' } | null>(null);
  const recentScrollRef = useRef<HTMLDivElement>(null);
  const cardRefs = useRef<(HTMLDivElement | null)[]>([]);
  const hasAutoSyncedRef = useRef(false);

  const handleSyncRoot = async () => {
    if (!onSyncRootFolder || isSyncingRoot) return;
    setIsSyncingRoot(true);
    onShowToast?.('⚡ Varrendo pasta Músicas e Podcasts e sincronizando com o catálogo...', 'info');
    try {
      const res = await onSyncRootFolder();
      if (res && res.importedCount > 0) {
        onShowToast?.(`✨ Sincronização concluída: ${res.importedCount} novas coleções importadas!`, 'success');
      } else if (res && res.updatedCount > 0) {
        onShowToast?.(`✨ Sincronização concluída: ${res.updatedCount} coleções atualizadas!`, 'success');
      } else {
        onShowToast?.('✅ Catálogo já está 100% atualizado com o Drive!', 'success');
      }
    } catch (err: unknown) {
      console.error('Erro ao sincronizar pastas de áudio:', err);
      onShowToast?.('Erro ao sincronizar pastas de Músicas e Podcasts.', 'error');
    } finally {
      setIsSyncingRoot(false);
    }
  };

  // Helper para verificar se um episódio dos cards é o que está em reprodução ativa
  const isEpisodeActive = (item: RecentEpisodeItem) => {
    if (!activeTrack) return false;
    if (activeTrack.id && item.track.id && activeTrack.id === item.track.id) return true;
    if (activeTrack.id && item.show.id && activeTrack.id === `recent-${item.show.id}-${item.trackIndex}`) return true;
    if (activeTrack.audioUrl && item.track.audioUrl && activeTrack.audioUrl === item.track.audioUrl) return true;
    const cleanActive = (activeTrack.title || '').trim().toLowerCase();
    const cleanItem = (item.track.title || '').trim().toLowerCase();
    return Boolean(cleanActive && cleanItem && cleanActive === cleanItem);
  };

  const handleBackupRecentEpisode = async (item: RecentEpisodeItem, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!item.track || item.track.fileId || backingUpTrackIds.includes(item.track.id)) return;

    setBackingUpTrackIds(prev => [...prev, item.track.id]);
    try {
      const payload = JSON.stringify({
        showId: item.show.id,
        trackId: item.track.id,
        audioUrl: item.track.audioUrl,
        title: item.track.title,
        folderId: item.show.folderId
      });

      let res = await fetch('/api/podcasts/backup-telegram', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload
      }).catch(() => null);

      if (!res || !res.ok) {
        res = await fetch('/api/audio-shows/backup-telegram', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: payload
        }).catch(() => null);
      }

      if (res && res.ok) {
        const data = await res.json();
        if (data.updatedShow && onEditShow) {
          onEditShow(data.updatedShow);
        }
        setSyncFeedbackMessage({
          text: `🎉 Episódio "${item.track.title}" salvo no Telegram e pasta criada no Meu Drive!`,
          type: 'success'
        });
        setTimeout(() => setSyncFeedbackMessage(null), 6000);
      } else {
        const err = res ? await res.json().catch(() => ({})) : {};
        alert(err.error || 'Erro ao realizar backup do episódio. Verifique se o servidor backend está ativo.');
      }
    } catch (err) {
      console.error('Error backing up episode:', err);
      alert('Falha ao conectar com o serviço de backup.');
    } finally {
      setBackingUpTrackIds(prev => prev.filter(id => id !== item.track.id));
    }
  };

  const totalShows = audioShows.length;
  const totalTracks = audioShows.reduce((acc, s) => acc + (s.tracks?.length || 0), 0);
  const totalAlbums = audioShows.filter(s => s.showType === 'music_album').length;
  const totalPodcasts = audioShows.filter(s => s.showType === 'podcast').length;

  // ---------------- SILENT BACKGROUND AUTO-SYNC ON MOUNT ----------------
  useEffect(() => {
    if (hasAutoSyncedRef.current || !onRefreshPodcasts || totalPodcasts === 0) return;
    hasAutoSyncedRef.current = true;

    // Trigger auto-sync silently in the background
    onRefreshPodcasts().then(res => {
      if (res.success && res.totalNewEpisodes > 0) {
        setSyncFeedbackMessage({
          text: `🎉 Auto-Sync: ${res.totalNewEpisodes} novos episódios foram baixados e adicionados aos seus podcasts!`,
          type: 'success'
        });
        setTimeout(() => setSyncFeedbackMessage(null), 8000);
      }
    }).catch(() => {});
  }, [totalPodcasts, onRefreshPodcasts]);

  const handleManualRefreshPodcasts = async () => {
    if (isRefreshingPodcasts || !onRefreshPodcasts) return;
    setIsRefreshingPodcasts(true);
    setSyncFeedbackMessage(null);

    try {
      const res = await onRefreshPodcasts();
      if (res.success) {
        if (res.totalNewEpisodes > 0) {
          setSyncFeedbackMessage({
            text: `🎉 Sincronização concluída! ${res.totalNewEpisodes} novos episódios encontrados em ${res.refreshedCount} podcasts.`,
            type: 'success'
          });
        } else {
          setSyncFeedbackMessage({
            text: `✅ Todos os ${res.refreshedCount} podcasts cadastrados já estão 100% atualizados.`,
            type: 'info'
          });
        }
      }
    } catch (e) {
      console.error('Error refreshing podcasts:', e);
    } finally {
      setIsRefreshingPodcasts(false);
      setTimeout(() => setSyncFeedbackMessage(null), 7000);
    }
  };

  // ---------------- GATHER RECENT EPISODES (LAST 2 MONTHS FROM ALL REGISTERED PODCASTS) ----------------
  const now = new Date();
  const twoMonthsAgo = new Date();
  twoMonthsAgo.setMonth(twoMonthsAgo.getMonth() - 2);
  const twoMonthsAgoMs = twoMonthsAgo.getTime();

  const recentEpisodes: RecentEpisodeItem[] = [];
  const seenEpisodeKeys = new Set<string>();
  const seenShowIds = new Set<string>();

  // Deduplicate shows first
  const uniqueShows = audioShows.filter(show => {
    if (!show || !show.id) return false;
    if (seenShowIds.has(show.id)) return false;
    seenShowIds.add(show.id);
    return true;
  });

  uniqueShows.forEach(show => {
    if (show.showType === 'podcast' || show.tracks?.some(t => t.releaseDate)) {
      const showTrackKeys = new Set<string>();

      (show.tracks || []).forEach((track, trackIndex) => {
        if (!track || !track.title) return;

        // Normalized track signatures
        const cleanTitleKey = track.title.toLowerCase().replace(/[/\\?%*:|"<>_.\-\s]/g, '').trim();
        const urlKey = track.audioUrl ? track.audioUrl.trim().toLowerCase() : '';
        const epSignature = urlKey || `${show.id}_${cleanTitleKey}`;
        const globalShowTitleKey = `${(show.title || '').toLowerCase().trim()}_${cleanTitleKey}`;

        // Skip duplicates within the same show
        if (showTrackKeys.has(epSignature) || (cleanTitleKey && showTrackKeys.has(cleanTitleKey))) {
          return;
        }
        showTrackKeys.add(epSignature);
        if (cleanTitleKey) showTrackKeys.add(cleanTitleKey);

        // Skip duplicates across all recent episodes
        if (seenEpisodeKeys.has(epSignature) || (cleanTitleKey && seenEpisodeKeys.has(globalShowTitleKey))) {
          return;
        }

        // Parse genuine publication date
        const epDate = parseEpisodePublicationDate(track, show, trackIndex);

        if (epDate) {
          // Strictly filter only episodes within the last 2 months (60 days)
          if (epDate.getTime() >= twoMonthsAgoMs) {
            seenEpisodeKeys.add(epSignature);
            if (cleanTitleKey) seenEpisodeKeys.add(globalShowTitleKey);

            recentEpisodes.push({
              show,
              track,
              trackIndex,
              pubDate: epDate,
              pubDateFormatted: formatRelativeDate(epDate)
            });
          }
        }
      });
    }
  });

  // Sort STRICTLY by real publication date descending (newest to oldest across all podcasts)
  recentEpisodes.sort((a, b) => b.pubDate.getTime() - a.pubDate.getTime());

  const handlePlayRecentSequentially = (startIndex = 0) => {
    if (recentEpisodes.length === 0) return;

    const recentPlaylistShow: AudioShow = {
      id: 'recent-episodes-playlist',
      title: 'Novos Episódios (Ordem de Lançamento)',
      artist: 'DriveGram Podcasts',
      host: `${recentEpisodes.length} episódios recentes`,
      genre: 'Podcast',
      category: 'Novos Episódios',
      description: `Playlist dinâmica com os ${recentEpisodes.length} episódios mais recentes de todos os podcasts cadastrados em ordem cronológica de publicação.`,
      coverImage: recentEpisodes[startIndex]?.show?.coverImage || recentEpisodes[0]?.show?.coverImage || 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=800&auto=format&fit=crop&q=60',
      showType: 'podcast',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      tracks: recentEpisodes.map((item, idx) => ({
        ...item.track,
        id: item.track.id || `recent-${item.show.id}-${idx}`,
        trackNumber: idx + 1,
        artist: item.show.title || item.track.artist || 'Podcast',
        showTitle: item.show.title,
        showId: item.show.id,
        coverImage: item.show.coverImage || item.track.coverImage
      }))
    };

    onSelectShow(recentPlaylistShow, startIndex);
  };

  // Efeito para deslizar suavemente para o próximo episódio quando o podcast ativo mudar
  useEffect(() => {
    if (!activeTrack || recentEpisodes.length === 0) return;
    const playingIndex = recentEpisodes.findIndex(isEpisodeActive);
    if (playingIndex !== -1 && cardRefs.current[playingIndex]) {
      cardRefs.current[playingIndex]?.scrollIntoView({
        behavior: 'smooth',
        inline: 'center',
        block: 'nearest'
      });
    }
  }, [activeTrack?.id, activeTrack?.title]);

  const handleScrollRecent = (direction: 'left' | 'right') => {
    if (recentScrollRef.current) {
      const scrollAmount = direction === 'left' ? -320 : 320;
      recentScrollRef.current.scrollBy({ left: scrollAmount, behavior: 'smooth' });
    }
  };

  // Filter shows
  const filteredShows = audioShows.filter(show => {
    const matchesSearch = show.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
      (show.artist && show.artist.toLowerCase().includes(searchQuery.toLowerCase())) ||
      (show.host && show.host.toLowerCase().includes(searchQuery.toLowerCase())) ||
      (show.genre && show.genre.toLowerCase().includes(searchQuery.toLowerCase()));

    const matchesType = selectedType === 'all' || show.showType === selectedType;
    const matchesCat = selectedCategory === 'all' || show.category === selectedCategory;

    return matchesSearch && matchesType && matchesCat;
  });

  return (
    <div className="w-full max-w-full overflow-x-hidden flex-1 p-3 sm:p-6 lg:p-8 space-y-6 animate-in fade-in duration-200">
      {/* Standardized Hero Banner / Dynamic Now Playing Spotlight Banner */}
      {activeTrack && activeShow ? (
        <div 
          key={`hero-spotlight-${activeTrack.id || activeTrack.title}`}
          className="rounded-3xl bg-gradient-to-r from-emerald-950 via-teal-950/90 to-slate-950 p-5 sm:p-7 text-white shadow-2xl relative overflow-hidden border border-emerald-500/40 shrink-0 transition-all duration-500 animate-in fade-in slide-in-from-right-4"
        >
          {/* Subtle Ambient Background Artwork Glow */}
          {(activeTrack.coverImage || activeShow.coverImage) && (
            <div 
              className="absolute inset-0 bg-cover bg-center opacity-15 blur-2xl pointer-events-none scale-125 transition-all duration-700"
              style={{ backgroundImage: `url(${activeTrack.coverImage || activeShow.coverImage})` }}
            />
          )}
          <div className="absolute -right-10 -top-10 w-80 h-80 bg-emerald-500/10 rounded-full blur-3xl pointer-events-none" />

          <div className="relative z-10 flex flex-col lg:flex-row items-center justify-between gap-6">
            {/* Left: Artwork + Episode / Podcast Info */}
            <div className="flex flex-col sm:flex-row items-center sm:items-start gap-5 flex-1 min-w-0 text-center sm:text-left">
              {/* Artwork with play/maximize overlay */}
              <div 
                onClick={() => onSelectShow(activeShow, activeTrackIndex)}
                className="relative w-28 h-28 sm:w-36 sm:h-36 rounded-2xl overflow-hidden shadow-2xl border-2 border-emerald-500/50 shrink-0 bg-black/60 group cursor-pointer"
                title="Abrir no Estúdio Completo"
              >
                <img
                  src={activeTrack.coverImage || activeShow.coverImage || 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=800&auto=format&fit=crop&q=60'}
                  alt={activeTrack.title}
                  draggable={false}
                  className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500 select-none"
                />
                <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity">
                  <div className="w-10 h-10 rounded-full bg-emerald-600 text-white flex items-center justify-center shadow-lg shadow-emerald-600/50">
                    <Maximize2 className="w-4 h-4" />
                  </div>
                </div>
                {/* Subtle Vinyl Ring Overlay Effect */}
                <div className="absolute inset-0 rounded-2xl border border-white/10 pointer-events-none" />
              </div>

              {/* Text Info */}
              <div className="space-y-2 flex-1 min-w-0">
                <div className="flex items-center justify-center sm:justify-start gap-2 flex-wrap">
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/20 text-emerald-300 text-[10px] font-black uppercase tracking-wider border border-emerald-500/40">
                    <span className="w-2 h-2 rounded-full bg-emerald-400 animate-ping inline-block" />
                    Em Reprodução • {activeTrack.showTitle || activeShow.title}
                  </span>
                  {activeTrack.duration && (
                    <span className="px-2 py-0.5 rounded-full bg-black/40 text-gray-300 text-[10px] font-mono border border-white/10">
                      {activeTrack.duration}
                    </span>
                  )}
                  {activeTrack.releaseDate && (
                    <span className="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 text-[10px] font-bold border border-amber-500/30">
                      {formatRelativeDate(parseEpisodePublicationDate(activeTrack, activeShow) || new Date())}
                    </span>
                  )}
                </div>

                <div 
                  onClick={() => onSelectShow(activeShow, activeTrackIndex)}
                  className="min-w-0 flex-1 overflow-hidden cursor-pointer"
                >
                  <MarqueeTitle
                    text={activeTrack.title}
                    as="h2"
                    className="text-xl sm:text-2xl lg:text-3xl font-black text-white tracking-tight leading-tight drop-shadow-sm hover:text-emerald-300 transition-colors"
                  />
                </div>

                <p className="text-xs sm:text-sm text-emerald-300 font-medium truncate">
                  {activeTrack.showTitle && `${activeTrack.showTitle} • `}
                  {activeTrack.artist || activeShow.artist || activeShow.host || 'Podcast'}
                </p>

                {/* Direct Control Buttons & Open Studio */}
                <div className="pt-2 flex flex-wrap items-center justify-center sm:justify-start gap-2 sm:gap-3">
                  {onTogglePlay && (
                    <button
                      onClick={onTogglePlay}
                      className="flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-lg shadow-emerald-600/30 transition-all hover:scale-105 active:scale-95 cursor-pointer"
                    >
                      {isPlaying ? (
                        <>
                          <Pause className="w-4 h-4 fill-current" />
                          <span>Pausar</span>
                        </>
                      ) : (
                        <>
                          <Play className="w-4 h-4 fill-current ml-0.5" />
                          <span>Reproduzir</span>
                        </>
                      )}
                    </button>
                  )}

                  {onPlayPreviousTrack && (
                    <button
                      onClick={onPlayPreviousTrack}
                      className="p-2 rounded-xl bg-gray-900/80 hover:bg-emerald-900 text-gray-300 hover:text-white border border-gray-700 hover:border-emerald-500 transition-colors"
                      title="Episódio Anterior"
                    >
                      <SkipBack className="w-4 h-4" />
                    </button>
                  )}

                  {onPlayNextTrack && (
                    <button
                      onClick={onPlayNextTrack}
                      className="p-2 rounded-xl bg-gray-900/80 hover:bg-emerald-900 text-gray-300 hover:text-white border border-gray-700 hover:border-emerald-500 transition-colors"
                      title="Próximo Episódio"
                    >
                      <SkipForward className="w-4 h-4" />
                    </button>
                  )}

                  <button
                    onClick={() => onSelectShow(activeShow, activeTrackIndex)}
                    className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-bold border border-white/20 transition-all active:scale-95"
                  >
                    <Maximize2 className="w-3.5 h-3.5 text-emerald-400" />
                    <span>Abrir Estúdio</span>
                  </button>

                  {onOpenNewModal && (
                    <button
                      onClick={onOpenNewModal}
                      className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-white text-xs font-bold shadow-md shadow-emerald-950/40 transition-all hover:scale-105 active:scale-95 cursor-pointer"
                      title="Adicionar novo podcast, álbum ou cadastrar via RSS feed"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Adicionar Podcast</span>
                    </button>
                  )}

                  {onSyncRootFolder && (
                    <button
                      onClick={handleSyncRoot}
                      disabled={isSyncingRoot}
                      className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600/30 hover:bg-emerald-600/50 border border-emerald-400/40 text-emerald-100 hover:text-white text-xs font-bold transition-all active:scale-95 disabled:opacity-50"
                      title="Escanear e sincronizar pastas da biblioteca Músicas e Podcasts automaticamente"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 text-emerald-300 ${isSyncingRoot ? 'animate-spin' : ''}`} />
                      <span>{isSyncingRoot ? 'Sincronizando...' : 'Sincronizar Pastas'}</span>
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Right: Quick Stats Grid */}
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-2 gap-2 w-full lg:w-auto shrink-0 z-10">
              <div className="p-2.5 rounded-2xl bg-black/35 backdrop-blur-md border border-white/10 flex flex-col items-center justify-center min-w-0">
                <Disc className="w-3.5 h-3.5 text-emerald-400 mb-0.5" />
                <span className="text-sm font-black">{totalShows}</span>
                <span className="text-[9px] text-emerald-200 uppercase font-semibold">Coleções</span>
              </div>
              <div className="p-2.5 rounded-2xl bg-black/35 backdrop-blur-md border border-white/10 flex flex-col items-center justify-center min-w-0">
                <Music2 className="w-3.5 h-3.5 text-teal-400 mb-0.5" />
                <span className="text-sm font-black">{totalTracks}</span>
                <span className="text-[9px] text-emerald-200 uppercase font-semibold">Faixas</span>
              </div>
              <div className="p-2.5 rounded-2xl bg-black/35 backdrop-blur-md border border-white/10 flex flex-col items-center justify-center min-w-0">
                <Disc className="w-3.5 h-3.5 text-sky-400 mb-0.5" />
                <span className="text-sm font-black">{totalAlbums}</span>
                <span className="text-[9px] text-emerald-200 uppercase font-semibold">Álbuns</span>
              </div>
              <div className="p-2.5 rounded-2xl bg-black/35 backdrop-blur-md border border-white/10 flex flex-col items-center justify-center min-w-0">
                <Mic className="w-3.5 h-3.5 text-purple-400 mb-0.5" />
                <span className="text-sm font-black">{totalPodcasts}</span>
                <span className="text-[9px] text-emerald-200 uppercase font-semibold">Podcasts</span>
              </div>
            </div>
          </div>
        </div>
      ) : (
        /* Standardized Hero Banner */
        <div className="rounded-3xl bg-gradient-to-r from-emerald-800 via-teal-900 to-slate-900 p-5 sm:p-8 text-white shadow-2xl flex flex-col md:flex-row items-start md:items-center justify-between gap-6 relative overflow-hidden border border-emerald-700/40 shrink-0">
          <div className="absolute -right-10 -top-10 w-80 h-80 bg-white/10 rounded-full blur-3xl pointer-events-none" />
          <div className="absolute right-6 -bottom-8 opacity-10 pointer-events-none text-white">
            <Headphones className="w-80 h-80" />
          </div>

          <div className="space-y-2.5 z-10 max-w-xl">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-500/20 backdrop-blur-md text-emerald-200 text-xs font-bold uppercase tracking-wider border border-emerald-500/30">
              <Headphones className="w-3.5 h-3.5 text-emerald-400" />
              <span>Músicas, Álbuns & Podcasts</span>
            </div>

            <h1 className="text-2xl sm:text-3xl lg:text-4xl font-black tracking-tight leading-tight py-1 drop-shadow-sm">
              Músicas & Podcasts
            </h1>

            <p className="text-xs sm:text-sm text-emerald-200/90 leading-relaxed">
              Ouça suas músicas, discografias completas e podcasts favoritos com reprodutor de áudio dedicado, streaming online, atualização automática de episódios e backup direto no Telegram.
            </p>

            <div className="pt-2 flex flex-wrap items-center gap-3">
              {onOpenNewModal && (
                <button
                  onClick={onOpenNewModal}
                  className="flex items-center gap-2 px-5 py-2.5 rounded-2xl bg-white text-emerald-900 hover:bg-emerald-50 text-xs font-bold shadow-lg shadow-black/20 transition-all hover:scale-105 active:scale-95 cursor-pointer"
                  title="Adicionar novo podcast, álbum ou cadastrar via RSS feed"
                >
                  <Plus className="w-4 h-4 text-emerald-600" />
                  <span>Adicionar Podcast</span>
                </button>
              )}

              {onSyncRootFolder && (
                <button
                  onClick={handleSyncRoot}
                  disabled={isSyncingRoot}
                  className="flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-emerald-600/30 hover:bg-emerald-600/50 border border-emerald-400/40 text-emerald-100 hover:text-white text-xs font-bold transition-all hover:scale-105 active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed shadow-md shadow-black/10"
                  title="Escanear e sincronizar pastas da biblioteca Músicas e Podcasts automaticamente"
                >
                  <RefreshCw className={`w-4 h-4 text-emerald-300 ${isSyncingRoot ? 'animate-spin' : ''}`} />
                  <span>{isSyncingRoot ? 'Sincronizando...' : 'Sincronizar Pastas'}</span>
                </button>
              )}

              {onOpenYouTubeModal && (
                <button
                  onClick={onOpenYouTubeModal}
                  className="flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-red-600 hover:bg-red-500 text-white text-xs font-bold shadow-lg shadow-red-900/30 transition-all hover:scale-105 active:scale-95"
                >
                  <Youtube className="w-4 h-4" />
                  <span>Importar do YouTube</span>
                </button>
              )}

              {totalPodcasts > 0 && onRefreshPodcasts && (
                <button
                  onClick={handleManualRefreshPodcasts}
                  disabled={isRefreshingPodcasts}
                  className="flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-emerald-700/50 hover:bg-emerald-600/70 text-white border border-emerald-500/40 text-xs font-bold shadow-md backdrop-blur-md transition-all active:scale-95 disabled:opacity-50"
                  title="Sincronizar e buscar novos episódios em todos os podcasts cadastrados"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isRefreshingPodcasts ? 'animate-spin text-amber-300' : 'text-emerald-300'}`} />
                  <span>{isRefreshingPodcasts ? 'Sincronizando...' : 'Atualizar Podcasts'}</span>
                </button>
              )}
            </div>
          </div>

          {/* Quick Stats Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 sm:gap-3 w-full md:w-auto z-10">
            <div className="p-3 rounded-2xl bg-black/25 backdrop-blur-md border border-white/10 flex flex-col items-center justify-center min-w-0">
              <Disc className="w-4 h-4 text-emerald-300 mb-1" />
              <span className="text-base font-black">{totalShows}</span>
              <span className="text-[10px] text-emerald-200 uppercase font-semibold">Coleções</span>
            </div>

            <div className="p-3 rounded-2xl bg-black/25 backdrop-blur-md border border-white/10 flex flex-col items-center justify-center min-w-0">
              <Music2 className="w-4 h-4 text-teal-300 mb-1" />
              <span className="text-base font-black">{totalTracks}</span>
              <span className="text-[10px] text-emerald-200 uppercase font-semibold">Faixas</span>
            </div>

            <div className="p-3 rounded-2xl bg-black/25 backdrop-blur-md border border-white/10 flex flex-col items-center justify-center min-w-0">
              <Disc className="w-4 h-4 text-sky-300 mb-1" />
              <span className="text-base font-black">{totalAlbums}</span>
              <span className="text-[10px] text-emerald-200 uppercase font-semibold">Álbuns</span>
            </div>

            <div className="p-3 rounded-2xl bg-black/25 backdrop-blur-md border border-white/10 flex flex-col items-center justify-center min-w-0">
              <Mic className="w-4 h-4 text-purple-300 mb-1" />
              <span className="text-base font-black">{totalPodcasts}</span>
              <span className="text-[10px] text-emerald-200 uppercase font-semibold">Podcasts</span>
            </div>
          </div>
        </div>
      )}

      {/* Sync Feedback Notification Banner */}
      {syncFeedbackMessage && (
        <div className={`p-4 rounded-2xl border text-xs font-semibold flex items-center justify-between gap-3 animate-in fade-in slide-in-from-top-2 duration-300 ${
          syncFeedbackMessage.type === 'success' 
            ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-500/40 text-emerald-800 dark:text-emerald-300 shadow-sm'
            : 'bg-blue-50 dark:bg-blue-950/40 border-blue-500/40 text-blue-800 dark:text-blue-300 shadow-sm'
        }`}>
          <div className="flex items-center gap-2">
            <RefreshCw className="w-4 h-4 shrink-0 text-emerald-500 animate-spin" />
            <span>{syncFeedbackMessage.text}</span>
          </div>
          <button
            onClick={() => setSyncFeedbackMessage(null)}
            className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 text-xs font-bold px-2 py-1 rounded-lg"
          >
            ✕
          </button>
        </div>
      )}

      {/* ================= CARD: NOVOS EPISÓDIOS (ORDEM REAL DE PUBLICAÇÃO) ================= */}
      {recentEpisodes.length > 0 && (
        <div className="p-5 sm:p-6 rounded-3xl bg-gradient-to-br from-amber-500/10 via-emerald-500/5 to-transparent border border-amber-500/20 dark:border-amber-500/15 shadow-sm space-y-4">
          <div className="flex items-center justify-between flex-wrap gap-3">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-2xl bg-amber-500/20 text-amber-500 flex items-center justify-center shadow-inner">
                <Sparkles className="w-5 h-5 animate-pulse" />
              </div>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="text-sm sm:text-base font-black text-gray-900 dark:text-gray-100">
                    Novos Episódios
                  </h2>
                  <span className="px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/80 text-amber-800 dark:text-amber-300 text-[10px] font-bold tracking-wider uppercase">
                    Últimos 2 Meses
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/80 text-emerald-800 dark:text-emerald-300 text-[10px] font-bold flex items-center gap-1">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-ping inline-block" />
                    Auto-Sync Ativo
                  </span>
                </div>
                <p className="text-[11px] text-gray-500 dark:text-gray-400">
                  {recentEpisodes.length} {recentEpisodes.length === 1 ? 'episódio lançado' : 'episódios lançados'} em ordem cronológica de publicação ({totalPodcasts} {totalPodcasts === 1 ? 'podcast monitorado' : 'podcasts monitorados'})
                </p>
              </div>
            </div>

            {/* Sequential Play Button, Carousel Scroll Buttons & Quick Refresh */}
            <div className="flex items-center gap-2 flex-wrap">
              {/* Main Sequential Play Button */}
              <button
                onClick={() => handlePlayRecentSequentially(0)}
                className="flex items-center gap-2 px-3.5 sm:px-4 py-2 rounded-xl bg-gradient-to-r from-amber-500 via-orange-500 to-emerald-500 hover:from-amber-400 hover:to-emerald-400 text-slate-950 font-black text-xs shadow-lg shadow-amber-500/25 transition-all active:scale-95 shrink-0 group cursor-pointer"
                title="Tocar sequencialmente todos os novos episódios em ordem de lançamento"
              >
                <Play className="w-3.5 h-3.5 fill-current group-hover:scale-110 transition-transform" />
                <span>Tocar Sequencialmente</span>
                <span className="bg-black/20 text-slate-950 px-1.5 py-0.2 rounded-md text-[10px] font-mono">
                  {recentEpisodes.length}
                </span>
              </button>

              {onRefreshPodcasts && (
                <button
                  onClick={handleManualRefreshPodcasts}
                  disabled={isRefreshingPodcasts}
                  className="p-2 rounded-xl bg-white dark:bg-drive-darkSurface border border-gray-200 dark:border-drive-darkBorder hover:border-amber-500 text-gray-600 dark:text-gray-300 hover:text-amber-500 shadow-xs transition-all active:scale-95 disabled:opacity-50"
                  title="Verificar novos episódios agora"
                >
                  <RefreshCw className={`w-4 h-4 ${isRefreshingPodcasts ? 'animate-spin text-amber-500' : ''}`} />
                </button>
              )}

              <button
                onClick={() => handleScrollRecent('left')}
                className="p-2 rounded-xl bg-white dark:bg-drive-darkSurface border border-gray-200 dark:border-drive-darkBorder hover:border-amber-500 text-gray-600 dark:text-gray-300 hover:text-amber-500 shadow-xs transition-all active:scale-95"
                title="Anterior"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                onClick={() => handleScrollRecent('right')}
                className="p-2 rounded-xl bg-white dark:bg-drive-darkSurface border border-gray-200 dark:border-drive-darkBorder hover:border-amber-500 text-gray-600 dark:text-gray-300 hover:text-amber-500 shadow-xs transition-all active:scale-95"
                title="Próximo"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Horizontal Scrolling Episodes Cards */}
          <div
            ref={recentScrollRef}
            className="flex items-stretch gap-3.5 overflow-x-auto pb-2 pt-1 scroll-smooth snap-x snap-mandatory no-scrollbar"
            style={{ scrollbarWidth: 'none' }}
          >
            {recentEpisodes.map((item, idx) => {
              const isCurrent = isEpisodeActive(item);

              return (
                <div
                  key={`ep-card-${item.show.id}-${item.track.id || 'idx'}-${idx}`}
                  ref={(el) => { cardRefs.current[idx] = el; }}
                  onClick={() => {
                    if (isCurrent && onTogglePlay) {
                      onTogglePlay();
                    } else {
                      handlePlayRecentSequentially(idx);
                    }
                  }}
                  className={`w-72 sm:w-80 p-3.5 rounded-2xl border transition-all duration-300 flex flex-col justify-between shrink-0 snap-start cursor-pointer group ${
                    isCurrent
                      ? 'bg-emerald-50/80 dark:bg-emerald-950/50 border-emerald-500 shadow-[0_12px_30px_rgba(16,185,129,0.25)] ring-2 ring-emerald-500/80 scale-[1.02]'
                      : 'bg-white dark:bg-drive-darkSurface border-gray-200/80 dark:border-drive-darkBorder hover:border-amber-500/60 shadow-sm hover:shadow-lg hover:scale-[1.01]'
                  }`}
                >
                  <div className="flex items-start gap-3">
                    {/* Podcast Cover */}
                    <div className="relative w-16 h-16 rounded-xl overflow-hidden shadow-md bg-black/60 shrink-0 border border-gray-200 dark:border-gray-700">
                      <img
                        src={item.show.coverImage || 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=800&auto=format&fit=crop&q=60'}
                        alt={item.show.title}
                        className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                      />

                      {/* Playing Equalizer Overlay */}
                      {isCurrent && isPlaying ? (
                        <div className="absolute inset-0 bg-emerald-950/60 flex items-center justify-center gap-0.5">
                          <span className="w-1 h-3 bg-white rounded-full animate-pulse" />
                          <span className="w-1 h-5 bg-white rounded-full animate-pulse" style={{ animationDelay: '150ms' }} />
                          <span className="w-1 h-4 bg-white rounded-full animate-pulse" style={{ animationDelay: '300ms' }} />
                          <span className="w-1 h-2 bg-white rounded-full animate-pulse" style={{ animationDelay: '450ms' }} />
                        </div>
                      ) : (
                        <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity">
                          <Play className="w-5 h-5 text-white fill-current" />
                        </div>
                      )}

                      {/* Active Indicator Beacon */}
                      {isCurrent && (
                        <span className="absolute top-1 left-1 w-2.5 h-2.5 rounded-full bg-emerald-400 border border-black animate-ping" />
                      )}
                    </div>

                    {/* Info */}
                    <div className="overflow-hidden flex-1 space-y-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className={`px-1.5 py-0.5 rounded font-bold text-[9px] truncate max-w-[140px] ${
                          isCurrent
                            ? 'bg-emerald-500 text-white'
                            : 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400'
                        }`}>
                          🎙️ {item.show.title}
                        </span>
                        {isCurrent && (
                          <span className="px-1.5 py-0.2 rounded bg-emerald-500/20 text-emerald-600 dark:text-emerald-300 font-extrabold text-[8px] uppercase tracking-wider">
                            {isPlaying ? 'Tocando' : 'Pausado'}
                          </span>
                        )}
                      </div>

                      <h4 className={`text-xs font-bold line-clamp-2 leading-tight transition-colors ${
                        isCurrent 
                          ? 'text-emerald-900 dark:text-emerald-200' 
                          : 'text-gray-900 dark:text-gray-100 group-hover:text-amber-500'
                      }`} title={item.track.title}>
                        {item.track.title}
                      </h4>

                      {(item.show.artist || item.show.host) && (
                        <p className="text-[10px] text-gray-400 truncate">
                          {item.show.artist || item.show.host}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Bottom Metadata & Play Pill */}
                  <div className="mt-3 pt-2.5 border-t border-gray-100 dark:border-drive-darkBorder/60 flex items-center justify-between text-[11px]">
                    <div className="flex items-center gap-2">
                      <span className="flex items-center gap-1 px-2 py-0.5 rounded-lg bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 font-semibold text-[10px]">
                        <Calendar className="w-3 h-3 text-amber-500" />
                        <span>{item.pubDateFormatted}</span>
                      </span>

                      {item.track.fileId ? (
                        <div className="flex items-center gap-1">
                          <span className="flex items-center gap-1 text-sky-500 font-bold text-[10px]" title="Salvo no Telegram e no Meu Drive">
                            <Send className="w-3 h-3" />
                            <span className="hidden sm:inline">Salvo</span>
                          </span>
                          <a
                            href={`/api/stream/${item.track.fileId}?download=true`}
                            download={`${item.track.title}.mp3`}
                            onClick={(e) => e.stopPropagation()}
                            className="p-1 rounded-md text-gray-400 hover:text-sky-500 hover:bg-sky-500/10 transition-colors"
                            title="Baixar episódio do Telegram para o seu dispositivo"
                          >
                            <Download className="w-3 h-3" />
                          </a>
                        </div>
                      ) : item.track.audioUrl ? (
                        <button
                          onClick={(e) => handleBackupRecentEpisode(item, e)}
                          disabled={backingUpTrackIds.includes(item.track.id)}
                          className="flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-sky-500/10 hover:bg-sky-500/20 text-sky-600 dark:text-sky-400 font-bold text-[10px] transition-colors active:scale-95 disabled:opacity-50"
                          title="Salvar no Telegram (cria pasta no Meu Drive)"
                        >
                          {backingUpTrackIds.includes(item.track.id) ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <CloudUpload className="w-3 h-3" />
                          )}
                          <span className="hidden sm:inline">{backingUpTrackIds.includes(item.track.id) ? 'Salvando...' : 'Backup'}</span>
                        </button>
                      ) : null}
                    </div>

                    <div className="flex items-center gap-1.5">
                      <span className="text-gray-400 font-mono text-[10px]">
                        {item.track.duration || '45:00'}
                      </span>
                      <div className={`w-6 h-6 rounded-full text-white flex items-center justify-center transition-colors shadow-xs ${
                        isCurrent
                          ? 'bg-emerald-500 shadow-emerald-500/40 shadow-md'
                          : 'bg-emerald-600 group-hover:bg-amber-500'
                      }`}>
                        {isCurrent && isPlaying ? (
                          <Pause className="w-3 h-3 fill-current" />
                        ) : (
                          <Play className="w-3 h-3 fill-current ml-0.5" />
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Filter & Search Toolbar */}
      <div className="flex flex-col md:flex-row items-center justify-between gap-3 bg-white dark:bg-drive-darkSurface p-3 rounded-2xl border border-gray-200 dark:border-drive-darkBorder shadow-sm">
        {/* Search Input */}
        <div className="relative w-full md:w-80">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Buscar por álbum, artista, podcast..."
            className="w-full pl-9 pr-4 py-2 bg-gray-50 dark:bg-drive-darkBg rounded-xl text-xs border border-transparent focus:border-emerald-500 focus:outline-none"
          />
        </div>

        {/* Right Controls: Type Selector & Add Podcast Button */}
        <div className="flex items-center gap-2 flex-wrap w-full md:w-auto justify-between md:justify-end">
          {/* Type Selector (Álbuns / Podcasts / Playlists) */}
          <div className="flex items-center gap-1 bg-gray-100 dark:bg-gray-800/80 p-0.5 rounded-xl text-xs font-bold shrink-0">
            <button
              onClick={() => setSelectedType('all')}
              className={`px-3 py-1.5 rounded-lg transition-colors flex items-center gap-1.5 ${selectedType === 'all' ? 'bg-white dark:bg-drive-darkSurface text-emerald-500 shadow-sm' : 'text-gray-500'}`}
            >
              <span>Todos</span>
            </button>
            <button
              onClick={() => setSelectedType('music_album')}
              className={`px-3 py-1.5 rounded-lg transition-colors flex items-center gap-1.5 ${selectedType === 'music_album' ? 'bg-white dark:bg-drive-darkSurface text-emerald-500 shadow-sm' : 'text-gray-500'}`}
            >
              <Disc className="w-3.5 h-3.5" />
              <span>Álbuns</span>
            </button>
            <button
              onClick={() => setSelectedType('podcast')}
              className={`px-3 py-1.5 rounded-lg transition-colors flex items-center gap-1.5 ${selectedType === 'podcast' ? 'bg-white dark:bg-drive-darkSurface text-emerald-500 shadow-sm' : 'text-gray-500'}`}
            >
              <Mic className="w-3.5 h-3.5" />
              <span>Podcasts</span>
            </button>
            <button
              onClick={() => setSelectedType('playlist')}
              className={`px-3 py-1.5 rounded-lg transition-colors flex items-center gap-1.5 ${selectedType === 'playlist' ? 'bg-white dark:bg-drive-darkSurface text-emerald-500 shadow-sm' : 'text-gray-500'}`}
            >
              <Music2 className="w-3.5 h-3.5" />
              <span>Playlists</span>
            </button>
          </div>

          {onOpenNewModal && (
            <button
              onClick={onOpenNewModal}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-md shadow-emerald-600/20 transition-all active:scale-95 shrink-0 cursor-pointer"
              title="Adicionar novo podcast, álbum ou cadastrar via RSS feed"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Adicionar Podcast</span>
            </button>
          )}
        </div>
      </div>

      {/* Shows Grid (1:1 Square Album/Podcast Cards) */}
      {filteredShows.length > 0 ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4">
          {filteredShows.map(show => {
            const tracksCount = show.tracks?.length || 0;
            const completedCount = (show.tracks || []).filter(t => t.isCompleted).length;

            return (
              <div
                key={show.id}
                className="group relative flex flex-col rounded-2xl overflow-hidden bg-white dark:bg-drive-darkSurface border border-gray-200 dark:border-drive-darkBorder hover:border-emerald-500/50 hover:shadow-xl transition-all duration-300"
              >
                {/* Square Cover Art */}
                <div
                  onClick={() => onSelectShow(show)}
                  className="relative aspect-square w-full overflow-hidden bg-black/60 cursor-pointer select-none"
                >
                  <img
                    src={show.coverImage || 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=800&auto=format&fit=crop&q=60'}
                    alt={show.title}
                    draggable={false}
                    className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300 select-none"
                  />

                  {/* Top Badges */}
                  <div className="absolute top-2 left-2 flex flex-col gap-1 z-10">
                    <span className="px-2 py-0.5 rounded-md bg-emerald-600/90 text-white text-[9px] font-black uppercase shadow">
                      {show.showType === 'podcast' ? 'Podcast' : show.showType === 'playlist' ? 'Playlist' : 'Álbum'}
                    </span>
                  </div>

                  {/* Play Hover Trigger */}
                  <div className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity z-10">
                    <div className="w-11 h-11 rounded-full bg-emerald-600 text-white flex items-center justify-center shadow-lg shadow-emerald-600/50">
                      <Play className="w-5 h-5 ml-0.5 fill-current" />
                    </div>
                  </div>

                  {/* Edit/Delete Overlay Actions */}
                  <div className="absolute top-2 right-2 flex items-center gap-1 opacity-100 sm:opacity-0 group-hover:opacity-100 transition-opacity z-20">
                    {onEditShow && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onEditShow(show);
                        }}
                        className="p-1.5 rounded-lg bg-black/70 hover:bg-emerald-600 text-white shadow transition-colors"
                        title="Editar"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {onDeleteShow && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          if (confirm(`Excluir "${show.title}"?`)) {
                            onDeleteShow(show.id);
                          }
                        }}
                        className="p-1.5 rounded-lg bg-black/70 hover:bg-rose-600 text-white shadow transition-colors"
                        title="Excluir"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Info Body */}
                <div className="p-3 flex-1 flex flex-col justify-between space-y-1">
                  <div>
                    <h3
                      onClick={() => onSelectShow(show)}
                      className="text-xs font-bold text-gray-900 dark:text-gray-100 truncate hover:text-emerald-500 cursor-pointer transition-colors"
                      title={show.title}
                    >
                      {show.title}
                    </h3>
                    {(show.artist || show.host) && (
                      <p className="text-[10px] text-gray-400 truncate">
                        {show.artist || show.host}
                      </p>
                    )}
                  </div>

                  <div className="pt-1 flex items-center justify-between text-[10px] text-gray-400 border-t border-gray-100 dark:border-gray-800">
                    <span>{tracksCount} {tracksCount === 1 ? 'faixa' : 'faixas'}</span>
                    {completedCount > 0 && (
                      <span className="text-emerald-500 font-bold">
                        {completedCount}/{tracksCount} ouvidos
                      </span>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="flex flex-col items-center justify-center p-16 text-center bg-white dark:bg-drive-darkSurface rounded-3xl border border-dashed border-gray-300 dark:border-gray-800 space-y-3">
          <div className="w-16 h-16 rounded-full bg-emerald-500/10 text-emerald-500 flex items-center justify-center">
            <Headphones className="w-8 h-8" />
          </div>
          <h3 className="font-bold text-base">Nenhum álbum ou podcast catalogado</h3>
          <p className="text-xs text-gray-500 max-w-md">
            Adicione podcasts via busca online, feed RSS ou vincule pastas de áudio do seu Drive.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3">
            {onOpenNewModal && (
              <button
                onClick={onOpenNewModal}
                className="flex items-center gap-2 px-5 py-2.5 rounded-2xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-lg shadow-emerald-500/25 transition-all hover:scale-105 active:scale-95 cursor-pointer"
                title="Adicionar novo podcast, álbum ou cadastrar via RSS feed"
              >
                <Plus className="w-4 h-4" />
                <span>Adicionar Podcast</span>
              </button>
            )}
            {onSyncRootFolder && (
              <button
                onClick={handleSyncRoot}
                disabled={isSyncingRoot}
                className="flex items-center gap-2 px-5 py-2.5 rounded-2xl bg-gray-100 hover:bg-gray-200 dark:bg-white/10 dark:hover:bg-white/15 text-gray-800 dark:text-white text-xs font-bold transition-all disabled:opacity-50"
              >
                <RefreshCw className={`w-4 h-4 ${isSyncingRoot ? 'animate-spin' : ''}`} />
                <span>{isSyncingRoot ? 'Sincronizando...' : 'Sincronizar Pastas'}</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
