import React, { useState, useEffect, useRef } from 'react';
import { 
  Play, 
  Pause, 
  RotateCcw, 
  RotateCw, 
  SkipBack, 
  SkipForward, 
  Headphones, 
  BookOpen, 
  CheckCircle, 
  CheckCircle2,
  Airplay,
  Circle, 
  Clock, 
  Moon, 
  BookmarkPlus, 
  FileText, 
  ListOrdered, 
  ArrowLeft, 
  Edit3, 
  Plus, 
  Trash2, 
  Check, 
  X, 
  Download, 
  Maximize2, 
  Repeat, 
  Volume2, 
  VolumeX, 
  Upload, 
  SplitSquareVertical, 
  User, 
  Mic, 
  Image as ImageIcon,
  Tag,
  Sparkles,
  ExternalLink,
  Layers,
  ChevronLeft,
  ChevronRight
} from 'lucide-react';
import { Book, BookChapter, DriveItem, VideoTimestamp } from '../types/index.js';
import { resolveApiUrl } from '../utils/mobileBridge.js';
import { getOrEstimateAudioDurationString } from '../utils/audioDurationUtils.js';
import { ComicReader } from './ComicReader.js';
import { EpubReader } from './EpubReader.js';
import { PdfReader } from './PdfReader.js';
import { VideoDownloadModal } from './VideoDownloadModal.js';
import { MarqueeTitle } from './MarqueeTitle.js';
import { sortChaptersNumerically } from '../hooks/useBooks.js';

interface BookReaderViewProps {
  book: Book;
  activeChapter: BookChapter | null;
  onSelectChapter: (chapter: BookChapter, autoPlay?: boolean) => void;
  onToggleChapterCompletion: (chapterId: string) => void;
  onToggleBookCompletion?: (bookId: string) => void;
  onSaveChapterNotes: (chapterId: string, notes: string) => void;
  onUpdateBook: (updatedBook: Book) => Promise<void>;
  onDeleteBook: (bookId: string) => Promise<void>;
  onBackToLibrary: () => void;
  getNextChapter: () => BookChapter | null;
  getPreviousChapter: () => BookChapter | null;
  allFiles: DriveItem[];
  // Global Audio Playback & Floating Window Controls
  isPlaying?: boolean;
  currentTime?: number;
  duration?: number;
  playbackSpeed?: number;
  onTogglePlay?: () => void;
  onSeek?: (seconds: number) => void;
  onSkip?: (seconds: number) => void;
  onSpeedChange?: (speed: number) => void;
  onPlayNextChapter?: () => void;
  onPlayPreviousChapter?: () => void;
  onMinimizeToFloating?: () => void;
}

export const BookReaderView: React.FC<BookReaderViewProps> = ({
  book,
  activeChapter,
  onSelectChapter,
  onToggleChapterCompletion,
  onToggleBookCompletion,
  onSaveChapterNotes,
  onUpdateBook,
  onDeleteBook,
  onBackToLibrary,
  getNextChapter,
  getPreviousChapter,
  allFiles,
  isPlaying: isPlayingProp,
  currentTime: currentTimeProp,
  duration: durationProp,
  playbackSpeed: playbackSpeedProp,
  onTogglePlay: onTogglePlayProp,
  onSeek: onSeekProp,
  onSkip: onSkipProp,
  onSpeedChange: onSpeedChangeProp,
  onPlayNextChapter: onPlayNextChapterProp,
  onPlayPreviousChapter: onPlayPreviousChapterProp,
  onMinimizeToFloating
}) => {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [localIsPlaying, setLocalIsPlaying] = useState(false);
  const [localCurrentTime, setLocalCurrentTime] = useState(0);
  const [localDuration, setLocalDuration] = useState(0);
  const [localPlaybackSpeed, setLocalPlaybackSpeed] = useState<number>(1);
  const [isAutoPlayNext, setIsAutoPlayNext] = useState(true);

  // Effective playback values (prioritize global player when provided)
  const isPlaying = isPlayingProp !== undefined ? isPlayingProp : localIsPlaying;
  const currentTime = currentTimeProp !== undefined ? currentTimeProp : localCurrentTime;
  const duration = durationProp !== undefined ? durationProp : localDuration;
  const playbackSpeed = playbackSpeedProp !== undefined ? playbackSpeedProp : localPlaybackSpeed;

  // Sleep Timer state
  const [sleepTimerMinutes, setSleepTimerMinutes] = useState<number | null>(null);
  const [sleepTimerRemainingSeconds, setSleepTimerRemainingSeconds] = useState<number | null>(null);

  // Find ebook file (by ebookFileId OR any pdf/epub in the book's folder)
  const ebookFile = book.ebookFileId 
    ? allFiles.find(f => f.id === book.ebookFileId) 
    : allFiles.find(f => f.parentId === book.folderId && (
        f.type === 'ebook' || 
        f.type === 'pdf' || 
        ['epub', 'pdf', 'mobi', 'azw', 'azw3'].includes((f.extension || '').toLowerCase()) || 
        /\.(epub|pdf|mobi|azw3?)$/i.test(f.name || '')
      ));

  const isEpub = Boolean(
    ebookFile && (
      (ebookFile.extension || '').toLowerCase() === 'epub' ||
      ebookFile.type === 'ebook' ||
      /\.epub$/i.test(ebookFile.name || '') ||
      Boolean(ebookFile.mimeType?.includes('epub'))
    )
  );

  const [downloadTargetFile, setDownloadTargetFile] = useState<DriveItem | null>(null);

  const activeAudioFile = activeChapter?.fileId
    ? allFiles.find(f => f.id === activeChapter.fileId)
    : allFiles.find(f => f.parentId === book.folderId && (f.type === 'audio' || f.mimeType?.startsWith('audio/')));

  // Layout View Mode: 'audio' | 'split' | 'ebook' (Default: 'audio' for audiobooks)
  const [viewMode, setViewMode] = useState<'audio' | 'split' | 'ebook'>(() => {
    if (ebookFile && (!book.chapters || book.chapters.length === 0)) return 'ebook';
    return 'audio';
  });

  // Reset to default audio mode on book change
  useEffect(() => {
    if (ebookFile && (!book.chapters || book.chapters.length === 0)) {
      setViewMode('ebook');
    } else {
      setViewMode('audio');
    }
  }, [book.id]);

  // Collapsible Chapters Sidebar state
  const [isChaptersSidebarOpen, setIsChaptersSidebarOpen] = useState<boolean>(true);

  // Active Tab for details
  const [activeTab, setActiveTab] = useState<'timestamps' | 'notes'>('timestamps');
  const [sidebarTab, setSidebarTab] = useState<'chapters' | 'allTimestamps'>('chapters');
  const [chapterNotes, setChapterNotes] = useState('');
  const [newBookmarkLabel, setNewBookmarkLabel] = useState('');

  // PDF attachment input
  const pdfInputRef = useRef<HTMLInputElement>(null);

  // Editing Book Info state
  const [isEditingBook, setIsEditingBook] = useState(false);
  const [titleInput, setTitleInput] = useState(book.title);
  const [authorInput, setAuthorInput] = useState(book.author || '');
  const [narratorInput, setNarratorInput] = useState(book.narrator || '');

  // Cover image modal state
  const [isChangingCover, setIsChangingCover] = useState(false);
  const [coverUrlInput, setCoverUrlInput] = useState(book.coverImage || '');
  const coverInputRef = useRef<HTMLInputElement>(null);

  // Sync active chapter notes
  useEffect(() => {
    if (activeChapter) {
      setChapterNotes(activeChapter.notes || '');
    }
  }, [activeChapter?.id]);

  // Sleep timer interval
  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | undefined;
    if (sleepTimerRemainingSeconds !== null && sleepTimerRemainingSeconds > 0) {
      interval = setInterval(() => {
        setSleepTimerRemainingSeconds(prev => {
          if (prev && prev <= 1) {
            if (onTogglePlayProp && isPlaying) {
              onTogglePlayProp();
            } else if (audioRef.current) {
              audioRef.current.pause();
              setLocalIsPlaying(false);
            }
            return null;
          }
          return prev ? prev - 1 : null;
        });
      }, 1000);
    }
    return () => clearInterval(interval);
  }, [sleepTimerRemainingSeconds]);

  const handleSetSleepTimer = (minutes: number) => {
    if (minutes === 0) {
      setSleepTimerMinutes(null);
      setSleepTimerRemainingSeconds(null);
    } else {
      setSleepTimerMinutes(minutes);
      setSleepTimerRemainingSeconds(minutes * 60);
    }
  };

  const handleAudioEnded = () => {
    setLocalIsPlaying(false);
    if (activeChapter) {
      if (!activeChapter.isCompleted) {
        onToggleChapterCompletion(activeChapter.id);
      }
      if (isAutoPlayNext) {
        const next = getNextChapter();
        if (next) onSelectChapter(next);
      }
    }
  };

  const handleTogglePlay = () => {
    if (onTogglePlayProp) {
      onTogglePlayProp();
      return;
    }
    if (!audioRef.current) return;
    if (localIsPlaying) {
      audioRef.current.pause();
      setLocalIsPlaying(false);
    } else {
      audioRef.current.play().then(() => setLocalIsPlaying(true)).catch(() => {});
    }
  };

  const handleSkip = (seconds: number) => {
    if (onSkipProp) {
      onSkipProp(seconds);
      return;
    }
    if (audioRef.current) {
      audioRef.current.currentTime = Math.max(0, Math.min(duration, audioRef.current.currentTime + seconds));
    }
  };

  const handleSpeedChange = (speed: number) => {
    if (onSpeedChangeProp) {
      onSpeedChangeProp(speed);
      return;
    }
    setLocalPlaybackSpeed(speed);
    if (audioRef.current) {
      audioRef.current.playbackRate = speed;
    }
  };

  const formatSeconds = (sec: number) => {
    if (isNaN(sec) || !isFinite(sec)) return '00:00';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  };

  // ---------------- TIMESTAMPS / MARCADORES HANDLERS ----------------
  const handleAddTimestamp = async (customLabel?: string) => {
    if (!activeChapter) return;
    const currentSec = Math.floor(currentTime);
    const formatted = formatSeconds(currentSec);
    const label = customLabel || newBookmarkLabel.trim() || `Marcador em ${formatted}`;

    const newTs: VideoTimestamp = {
      id: 'ts-b-' + Date.now(),
      seconds: currentSec,
      timeFormatted: formatted,
      label
    };

    const currentTs = activeChapter.timestamps || [];
    const updatedTs = [...currentTs, newTs].sort((a, b) => a.seconds - b.seconds);

    const updatedChapters = (book.chapters || []).map(c => 
      c.id === activeChapter.id ? { ...c, timestamps: updatedTs } : c
    );

    await onUpdateBook({ ...book, chapters: updatedChapters });
    setNewBookmarkLabel('');
  };

  const handleSeekTimestamp = (sec: number, chapterToSeek?: BookChapter) => {
    if (chapterToSeek && chapterToSeek.id !== activeChapter?.id) {
      onSelectChapter(chapterToSeek, true);
      setTimeout(() => {
        if (onSeekProp) {
          onSeekProp(sec);
        } else if (audioRef.current) {
          audioRef.current.currentTime = sec;
          audioRef.current.play().catch(() => {});
          setLocalIsPlaying(true);
        }
      }, 100);
      return;
    }

    if (onSeekProp) {
      onSeekProp(sec);
    } else if (audioRef.current) {
      audioRef.current.currentTime = sec;
      audioRef.current.play().catch(() => {});
      setLocalIsPlaying(true);
    }
  };

  const handleDeleteTimestamp = async (tsId: string, chapterId = activeChapter?.id) => {
    if (!chapterId) return;
    const targetChapter = (book.chapters || []).find(c => c.id === chapterId);
    if (!targetChapter) return;

    const updatedTs = (targetChapter.timestamps || []).filter(t => t.id !== tsId);
    const updatedChapters = (book.chapters || []).map(c => 
      c.id === chapterId ? { ...c, timestamps: updatedTs } : c
    );
    await onUpdateBook({ ...book, chapters: updatedChapters });
  };

  // ---------------- ATTACH PDF HANDLER ----------------
  const handleAttachPdf = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const formData = new FormData();
    formData.append('file', file);
    if (book.folderId) formData.append('parentId', book.folderId);

    try {
      const res = await fetch(resolveApiUrl('/api/files/upload'), { method: 'POST', body: formData });
      if (res.ok) {
        const saved = await res.json();
        await onUpdateBook({
          ...book,
          ebookFileId: saved.id,
          format: book.chapters && book.chapters.length > 0 ? 'bundle' : 'ebook'
        });
        setViewMode('split');
      }
    } catch (e) {
      console.error(e);
    }
  };

  const allBookTimestamps = (book.chapters || []).flatMap(c => 
    (c.timestamps || []).map(ts => ({ ...ts, chapter: c }))
  ).sort((a, b) => a.seconds - b.seconds);

  return (
    <div className="flex flex-col h-full bg-drive-lightBg dark:bg-drive-darkBg overflow-hidden w-full max-w-full">
      {/* Top Header Navigation */}
      <div className="flex items-center justify-between px-3 sm:px-6 py-2 border-b border-gray-200/80 dark:border-gray-800/80 bg-white/95 dark:bg-gray-950/95 backdrop-blur-md shrink-0 w-full max-w-full overflow-hidden min-h-[52px]">
        <div className="flex items-center gap-2 overflow-hidden min-w-0 flex-1 mr-2">
          {/* Back to Library (Minimalist) */}
          <button
            onClick={onBackToLibrary}
            className="p-2 rounded-xl bg-gray-100/90 hover:bg-gray-200 dark:bg-gray-900/90 dark:hover:bg-gray-800 text-gray-600 dark:text-gray-300 hover:text-purple-600 dark:hover:text-purple-400 border border-gray-200/80 dark:border-gray-800 transition-all active:scale-95 shadow-sm shrink-0"
            title="Voltar para Biblioteca"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>

          {/* Floating Window Miniplayer (Minimalist) */}
          <button
            onClick={onMinimizeToFloating || onBackToLibrary}
            className="p-2 rounded-xl bg-purple-50/90 hover:bg-purple-100 dark:bg-purple-950/40 dark:hover:bg-purple-900/60 text-purple-600 dark:text-purple-400 border border-purple-200/80 dark:border-purple-800/60 transition-all active:scale-95 shadow-sm shrink-0"
            title="Janela Flutuante - Continuar ouvindo enquanto navega pelo DriveGram"
          >
            <Airplay className="w-4 h-4" />
          </button>

          {/* Mark as Completed (Minimalist Pill) */}
          <button
            onClick={() => {
              if (onToggleBookCompletion) {
                onToggleBookCompletion(book.id);
              } else {
                const nextDone = !book.isCompleted;
                onUpdateBook({
                  ...book,
                  isCompleted: nextDone,
                  chapters: (book.chapters || []).map(c => ({ ...c, isCompleted: nextDone }))
                });
              }
            }}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition-all shadow-sm shrink-0 border ${
              book.isCompleted
                ? 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-600 shadow-emerald-600/20'
                : 'bg-gray-100/90 dark:bg-gray-900/90 text-gray-600 dark:text-gray-300 border-gray-200/80 dark:border-gray-800 hover:border-emerald-400 hover:text-emerald-600 dark:hover:text-emerald-400'
            }`}
            title={book.isCompleted ? 'Livro marcado como Concluído (Clique para desmarcar)' : 'Marcar livro como Concluído'}
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{book.isCompleted ? 'Concluído' : 'Concluir'}</span>
          </button>

          {/* Download Audio / Book Button */}
          {(viewMode === 'ebook' ? ebookFile : activeAudioFile) && (
            <button
              onClick={() => setDownloadTargetFile(viewMode === 'ebook' ? ebookFile! : activeAudioFile!)}
              className="p-2 rounded-xl bg-gray-100/90 hover:bg-gray-200 dark:bg-gray-900/90 dark:hover:bg-gray-800 text-gray-600 dark:text-gray-300 hover:text-purple-600 dark:hover:text-purple-400 border border-gray-200/80 dark:border-gray-800 transition-all active:scale-95 shadow-sm shrink-0"
              title={viewMode === 'ebook' ? "Baixar E-Book / PDF para Cache Local" : "Baixar Capítulo em Áudio para Cache Local"}
            >
              <Download className="w-4 h-4" />
            </button>
          )}

          <div className="h-4 w-px bg-gray-200 dark:bg-gray-800 hidden sm:block shrink-0" />

          {isEditingBook ? (
            <div className="flex items-center gap-2 flex-wrap">
              <input
                type="text"
                value={titleInput}
                onChange={(e) => setTitleInput(e.target.value)}
                placeholder="Título do Livro"
                className="px-2.5 py-1 text-xs font-bold rounded-lg bg-gray-50 dark:bg-drive-darkBg border border-purple-500 focus:outline-none"
              />
              <input
                type="text"
                value={authorInput}
                onChange={(e) => setAuthorInput(e.target.value)}
                placeholder="Autor"
                className="px-2.5 py-1 text-xs rounded-lg bg-gray-50 dark:bg-drive-darkBg border border-purple-500 focus:outline-none"
              />
              <button 
                onClick={async () => {
                  await onUpdateBook({
                    ...book,
                    title: titleInput.trim() || book.title,
                    author: authorInput.trim() || book.author
                  });
                  setIsEditingBook(false);
                }} 
                className="p-1 rounded bg-purple-600 text-white"
              >
                <Check className="w-3.5 h-3.5" />
              </button>
              <button onClick={() => setIsEditingBook(false)} className="p-1 rounded text-gray-400">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2 truncate min-w-0 flex-1">
              <div className="min-w-0 max-w-xs sm:max-w-md overflow-hidden">
                <MarqueeTitle
                  text={book.title}
                  as="h1"
                  className="text-sm font-bold text-gray-900 dark:text-gray-100"
                />
              </div>
              {book.author && (
                <span className="text-xs text-gray-400 hidden md:inline truncate shrink-0">
                  • {book.author}
                </span>
              )}
              <button
                onClick={() => {
                  setTitleInput(book.title);
                  setAuthorInput(book.author || '');
                  setIsEditingBook(true);
                }}
                className="p-1 text-gray-400 hover:text-purple-500 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
                title="Editar Livro"
              >
                <Edit3 className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => {
                  setCoverUrlInput(book.coverImage || '');
                  setIsChangingCover(true);
                }}
                className="p-1 text-gray-400 hover:text-purple-500 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
                title="Trocar Capa"
              >
                <ImageIcon className="w-3.5 h-3.5 text-purple-500" />
              </button>
            </div>
          )}
        </div>

        {/* View Mode Switcher (Áudio / Ouvir & Ler / PDF) & Anexar */}
        <div className="flex items-center gap-2 shrink-0">
          <div className="flex items-center bg-gray-100/90 dark:bg-gray-900/90 p-0.5 rounded-xl border border-gray-200/80 dark:border-gray-800">
            <button
              onClick={() => setViewMode('audio')}
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold transition-all ${
                viewMode === 'audio' ? 'bg-white dark:bg-gray-800 text-purple-600 dark:text-purple-400 shadow-sm' : 'text-gray-500 hover:text-gray-700 dark:hover:text-gray-300'
              }`}
              title="Modo Apenas Áudio"
            >
              <Headphones className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Áudio</span>
            </button>

            <button
              onClick={() => setViewMode('split')}
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold transition-all ${
                viewMode === 'split' ? 'bg-white dark:bg-gray-800 text-purple-600 dark:text-purple-400 shadow-sm' : 'text-gray-500 hover:text-gray-700 dark:hover:text-gray-300'
              }`}
              title="Modo Ouvir & Ler (Dividido)"
            >
              <SplitSquareVertical className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Dividido</span>
            </button>

            <button
              onClick={() => setViewMode('ebook')}
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold transition-all ${
                viewMode === 'ebook' ? 'bg-white dark:bg-gray-800 text-purple-600 dark:text-purple-400 shadow-sm' : 'text-gray-500 hover:text-gray-700 dark:hover:text-gray-300'
              }`}
              title={isEpub ? "Modo Leitor EPUB" : "Modo Leitor Digital"}
            >
              <BookOpen className="w-3.5 h-3.5" />
              <span className="hidden md:inline">{isEpub ? 'EPUB' : 'Digital'}</span>
            </button>
          </div>

          {!ebookFile && (
            <>
              <button
                onClick={() => pdfInputRef.current?.click()}
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-purple-50/90 dark:bg-purple-950/40 text-purple-700 dark:text-purple-300 border border-purple-200/80 dark:border-purple-800/60 text-xs font-bold hover:bg-purple-100 transition-colors shadow-sm"
                title="Carregar arquivo digital do livro (EPUB / PDF)"
              >
                <Plus className="w-3.5 h-3.5" />
                <span className="hidden lg:inline">Anexar EPUB / PDF</span>
              </button>
              <input
                type="file"
                ref={pdfInputRef}
                onChange={handleAttachPdf}
                accept=".pdf,.epub"
                className="hidden"
              />
            </>
          )}
        </div>
      </div>

      {/* Hidden Audio Element (fallback only if global audio player is not provided) */}
      {!onTogglePlayProp && (
        <audio
          ref={audioRef}
          src={(activeAudioFile?.id || activeChapter?.fileId) ? resolveApiUrl(`/api/stream/${activeAudioFile?.id || activeChapter?.fileId}`) : undefined}
          onTimeUpdate={(e) => setLocalCurrentTime((e.target as HTMLAudioElement).currentTime)}
          onLoadedMetadata={(e) => setLocalDuration((e.target as HTMLAudioElement).duration)}
          onEnded={handleAudioEnded}
          onPlay={() => setLocalIsPlaying(true)}
          onPause={() => setLocalIsPlaying(false)}
        />
      )}

      {/* Main Workspace */}
      <div className="flex-1 flex flex-col lg:flex-row lg:overflow-hidden overflow-y-auto w-full max-w-full">
        {/* Main Content Area */}
        <div className="flex-1 flex flex-col lg:overflow-hidden p-2 sm:p-4 shrink-0 lg:shrink w-full max-w-full">
          {/* ================= MODE 1: SPLIT VIEW (OUVIR & LER) ================= */}
          {viewMode === 'split' && (
            <div className="flex-1 flex flex-col xl:flex-row gap-4 xl:h-full overflow-y-auto xl:overflow-hidden w-full max-w-full">
              {/* Left Column: Compact Audiobook Player & Timestamps (Fixed Width) */}
              <div className="w-full xl:w-96 flex flex-col gap-3 shrink-0 pr-0 xl:pr-1">
                {/* Compact Player Card */}
                <div className="p-5 rounded-3xl bg-gradient-to-b from-purple-950/50 via-slate-900 to-gray-950 border border-purple-800/40 shadow-xl text-white flex flex-col items-center">
                  <div className="flex items-center gap-4 w-full mb-3">
                    <div className="w-16 h-16 rounded-2xl overflow-hidden shadow-md border border-purple-500/30 shrink-0">
                      <img
                        src={book.coverImage || 'https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?w=800&auto=format&fit=crop&q=60'}
                        alt={book.title}
                        className="w-full h-full object-cover"
                      />
                    </div>
                    <div className="overflow-hidden flex-1 min-w-0">
                      <MarqueeTitle
                        text={book.title}
                        as="span"
                        className="text-[10px] font-bold text-purple-400 uppercase tracking-wider block"
                      />
                      <div className="mt-0.5">
                        <MarqueeTitle
                          text={activeChapter?.title || 'Capítulo Selecionado'}
                          as="h3"
                          className="text-xs font-bold text-white leading-tight"
                        />
                      </div>
                      <span className="text-[10px] text-gray-400 font-mono block mt-0.5">
                        {formatSeconds(currentTime)} / {formatSeconds(duration)}
                      </span>
                    </div>
                  </div>

                  {/* Scrubber */}
                  <div className="w-full space-y-1 mb-3">
                    <input
                      type="range"
                      min={0}
                      max={duration || 100}
                      value={currentTime}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        if (onSeekProp) {
                          onSeekProp(val);
                        } else {
                          setLocalCurrentTime(val);
                          if (audioRef.current) audioRef.current.currentTime = val;
                        }
                      }}
                      className="w-full h-1.5 rounded-lg bg-purple-950 accent-purple-500 cursor-pointer"
                    />
                  </div>

                  {/* Controls */}
                  <div className="flex items-center justify-center gap-3 w-full mb-2">
                    <button onClick={() => handleSkip(-15)} className="p-2 rounded-full bg-purple-900/60 hover:bg-purple-800 text-purple-200 active:scale-95 transition-all">
                      <RotateCcw className="w-4 h-4" />
                    </button>
                    <button
                      onClick={handleTogglePlay}
                      className="w-11 h-11 rounded-full bg-purple-600 hover:bg-purple-500 text-white flex items-center justify-center shadow-lg shadow-purple-500/40 active:scale-95 transition-all"
                    >
                      {isPlaying ? <Pause className="w-5 h-5 fill-current" /> : <Play className="w-5 h-5 fill-current ml-0.5" />}
                    </button>
                    <button onClick={() => handleSkip(30)} className="p-2 rounded-full bg-purple-900/60 hover:bg-purple-800 text-purple-200 active:scale-95 transition-all">
                      <RotateCw className="w-4 h-4" />
                    </button>
                  </div>

                  {/* Speed & Sleep Timer Pills */}
                  <div className="flex items-center gap-1.5 pt-2 border-t border-purple-900/40 w-full justify-between text-[10px]">
                    <div className="flex items-center gap-1 bg-purple-900/40 px-2 py-0.5 rounded-lg">
                      {[1, 1.25, 1.5].map((s) => (
                        <button
                          key={s}
                          onClick={() => handleSpeedChange(s)}
                          className={`font-bold ${playbackSpeed === s ? 'text-purple-300' : 'text-gray-400'}`}
                        >
                          {s}x
                        </button>
                      ))}
                    </div>

                    <button
                      onClick={() => handleAddTimestamp()}
                      className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500/20 text-amber-300 border border-amber-500/40 font-bold"
                    >
                      <BookmarkPlus className="w-3 h-3" /> + Marcador
                    </button>
                  </div>
                </div>

                {/* Timestamps of Chapter */}
                <div className="p-3 rounded-2xl bg-white dark:bg-drive-darkSurface border border-gray-200 dark:border-drive-darkBorder space-y-2">
                  <span className="text-[11px] font-bold text-gray-800 dark:text-gray-200 block">
                    📌 Marcadores ({activeChapter?.timestamps?.length || 0})
                  </span>
                  <div className="space-y-1 max-h-48 overflow-y-auto">
                    {activeChapter?.timestamps && activeChapter.timestamps.length > 0 ? (
                      [...activeChapter.timestamps].sort((a, b) => a.seconds - b.seconds).map(ts => (
                        <button
                          key={ts.id}
                          onClick={() => handleSeekTimestamp(ts.seconds)}
                          className="w-full flex items-center justify-between p-2 rounded-xl bg-gray-50 dark:bg-drive-darkBg hover:bg-purple-50 text-left text-xs"
                        >
                          <span className="truncate flex-1 font-medium">{ts.label}</span>
                          <span className="px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300 font-mono text-[10px] font-bold">
                            ▶ {ts.timeFormatted}
                          </span>
                        </button>
                      ))
                    ) : (
                      <p className="text-[11px] text-gray-400 text-center py-2">Nenhum marcador neste capítulo.</p>
                    )}
                  </div>
                </div>
              </div>

              {/* Right Column: Full Expanded PDF E-Book Reader */}
              <div className="flex-1 flex flex-col bg-white dark:bg-drive-darkSurface rounded-3xl border border-gray-200 dark:border-drive-darkBorder overflow-hidden shadow-2xl min-h-[450px] sm:min-h-[500px] xl:h-full w-full max-w-full">
                <div className="flex items-center justify-between px-4 sm:px-5 py-2.5 sm:py-3 bg-gray-50 dark:bg-drive-darkBg border-b border-gray-200 dark:border-drive-darkBorder text-xs shrink-0">
                  <div className="flex items-center gap-2 min-w-0 flex-1 mr-2">
                    <BookOpen className="w-4 h-4 text-purple-600 shrink-0" />
                    <span className="font-bold text-gray-800 dark:text-gray-200 truncate">
                      {ebookFile?.name || 'Leitura Acompanhada'}
                    </span>
                  </div>
                  {ebookFile && (
                    <a
                      href={resolveApiUrl(`/api/stream/${ebookFile.id}`)}
                      download={ebookFile.name}
                      className="flex items-center gap-1 px-3 py-1 rounded-xl bg-purple-600 hover:bg-purple-500 text-white font-bold text-xs shadow transition-all shrink-0 active:scale-95"
                    >
                      <Download className="w-3.5 h-3.5" /> <span>Baixar {isEpub ? 'EPUB' : (ebookFile.extension || 'PDF').toUpperCase()}</span>
                    </a>
                  )}
                </div>

                <div className="flex-1 bg-gray-200 dark:bg-gray-900 w-full h-full min-h-[400px] sm:min-h-[500px] relative overflow-hidden">
                  {ebookFile ? (
                    isEpub ? (
                      <EpubReader file={ebookFile} />
                    ) : ['cbr', 'cbz'].includes((ebookFile.extension || '').toLowerCase()) || /\.(cbr|cbz)$/i.test(ebookFile.name || '') ? (
                      <ComicReader file={ebookFile} />
                    ) : (
                      <PdfReader file={ebookFile} />
                    )
                  ) : (
                    <div className="flex flex-col items-center justify-center p-8 sm:p-12 text-center h-full">
                      <FileText className="w-16 h-16 text-gray-400 mb-3" />
                      <h4 className="font-bold text-sm text-gray-700 dark:text-gray-300">Nenhum livro digital anexado</h4>
                      <p className="text-xs text-gray-500 mb-4">Anexe um arquivo EPUB, PDF ou HQ (CBR/CBZ) para ler e ouvir ao mesmo tempo.</p>
                      <button
                        onClick={() => pdfInputRef.current?.click()}
                        className="px-4 py-2 rounded-xl bg-purple-600 text-white text-xs font-bold"
                      >
                        Carregar Livro / HQ Agora
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* ================= MODE 2: E-BOOK FULL VIEW ================= */}
          {viewMode === 'ebook' && (
            <div className="flex-1 flex flex-col bg-white dark:bg-drive-darkSurface rounded-3xl border border-gray-200 dark:border-drive-darkBorder overflow-hidden shadow-2xl min-h-[calc(100dvh-180px)] sm:min-h-[550px] h-full relative w-full max-w-full">
              <div className="flex items-center justify-between px-4 sm:px-5 py-2.5 sm:py-3 bg-gray-50 dark:bg-drive-darkBg border-b border-gray-200 dark:border-drive-darkBorder text-xs shrink-0">
                <div className="flex items-center gap-2 min-w-0 flex-1 mr-2">
                  <BookOpen className="w-4 h-4 text-purple-600 shrink-0" />
                  <span className="font-bold text-gray-800 dark:text-gray-200 truncate">
                    {ebookFile?.name || book.title}
                  </span>
                </div>
                {ebookFile && (
                  <a
                    href={resolveApiUrl(`/api/stream/${ebookFile.id}`)}
                    download={ebookFile.name}
                    className="flex items-center gap-1 px-3 py-1 rounded-xl bg-purple-600 text-white font-bold text-xs shrink-0 active:scale-95"
                  >
                    <Download className="w-3.5 h-3.5" /> Baixar {isEpub ? 'EPUB' : (ebookFile.extension || 'Arquivo').toUpperCase()}
                  </a>
                )}
              </div>

              <div className="flex-1 bg-gray-200 dark:bg-gray-900 w-full h-full min-h-[calc(100dvh-230px)] sm:min-h-[500px] overflow-hidden">
                {ebookFile ? (
                  isEpub ? (
                    <EpubReader file={ebookFile} />
                  ) : ['cbr', 'cbz'].includes((ebookFile.extension || '').toLowerCase()) || /\.(cbr|cbz)$/i.test(ebookFile.name || '') ? (
                    <ComicReader file={ebookFile} />
                  ) : (
                    <PdfReader file={ebookFile} />
                  )
                ) : (
                  <div className="flex flex-col items-center justify-center p-8 sm:p-16 text-center h-full">
                    <FileText className="w-16 h-16 text-gray-400 mb-3" />
                    <h4 className="font-bold text-sm text-gray-700 dark:text-gray-300">Nenhum livro digital (EPUB / PDF) encontrado</h4>
                    <button
                      onClick={() => pdfInputRef.current?.click()}
                      className="mt-4 px-4 py-2 rounded-xl bg-purple-600 text-white text-xs font-bold"
                    >
                      Selecionar Arquivo EPUB / PDF
                    </button>
                  </div>
                )}
              </div>

              {/* Floating Bottom Audio Strip if audio is playing */}
              {activeChapter && (
                <div className="fixed sm:absolute bottom-20 sm:bottom-4 left-1/2 -translate-x-1/2 bg-gray-950/95 backdrop-blur-md text-white border border-purple-700/60 shadow-2xl px-3 sm:px-4 py-2 rounded-2xl flex items-center justify-between gap-2.5 z-40 w-[calc(100vw-2rem)] max-w-md">
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    <Headphones className="w-4 h-4 text-purple-400 shrink-0" />
                    <div className="flex flex-col min-w-0 flex-1 overflow-hidden">
                      <MarqueeTitle
                        text={book.title}
                        as="span"
                        className="text-[10px] text-purple-300 uppercase font-bold tracking-wider"
                      />
                      <MarqueeTitle
                        text={activeChapter.title}
                        as="span"
                        className="text-xs font-bold text-white"
                      />
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button onClick={() => handleSkip(-15)} className="p-1.5 rounded-lg text-purple-300 hover:text-white hover:bg-purple-900/40 transition-colors" title="Voltar 15s">
                      <RotateCcw className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={handleTogglePlay}
                      className="w-8 h-8 rounded-full bg-purple-600 hover:bg-purple-500 text-white flex items-center justify-center shadow-md shadow-purple-500/40 active:scale-95 transition-all"
                      title={isPlaying ? 'Pausar' : 'Reproduzir'}
                    >
                      {isPlaying ? <Pause className="w-4 h-4 fill-current" /> : <Play className="w-4 h-4 fill-current ml-0.5" />}
                    </button>
                    <button onClick={() => handleSkip(30)} className="p-1.5 rounded-lg text-purple-300 hover:text-white hover:bg-purple-900/40 transition-colors" title="Avançar 30s">
                      <RotateCw className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ================= MODE 3: FULL AUDIO STUDIO ================= */}
          {viewMode === 'audio' && (
            <div className={`flex-1 flex flex-col overflow-y-auto w-full transition-all duration-300 ${
              isChaptersSidebarOpen 
                ? 'max-w-3xl mx-auto space-y-6' 
                : 'max-w-5xl mx-auto space-y-6'
            }`}>
              {/* Main Audio Studio Card */}
              <div className={`p-6 sm:p-8 bg-gradient-to-b from-purple-950/50 via-slate-900 to-gray-950 rounded-3xl border border-purple-800/40 shadow-2xl text-white transition-all ${
                !isChaptersSidebarOpen ? 'grid grid-cols-1 lg:grid-cols-12 gap-8 items-center' : 'flex flex-col items-center justify-center'
              }`}>
                {/* Left / Cover Section */}
                <div className={`flex flex-col items-center justify-center ${!isChaptersSidebarOpen ? 'lg:col-span-5' : ''}`}>
                  {/* Cover Art */}
                  <div className="relative mb-5">
                    <div className={`rounded-3xl overflow-hidden shadow-2xl border-2 border-purple-500/30 transition-all duration-700 ${
                      !isChaptersSidebarOpen ? 'w-56 h-56 sm:w-64 sm:h-64' : 'w-52 h-52'
                    } ${isPlaying ? 'ring-8 ring-purple-500/20 scale-105 shadow-purple-500/20 shadow-2xl' : 'grayscale-[15%]'}`}>
                      <img
                        src={book.coverImage || 'https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?w=800&auto=format&fit=crop&q=60'}
                        alt={book.title}
                        className="w-full h-full object-cover"
                      />
                    </div>
                  </div>

                  {/* Title & Author Info */}
                  <div className="text-center max-w-sm w-full mb-3 overflow-hidden">
                    <MarqueeTitle
                      text={book.title}
                      as="span"
                      className="text-[11px] font-bold text-purple-400 uppercase tracking-widest block mb-1 text-center"
                    />
                    <MarqueeTitle
                      text={activeChapter?.title || 'Selecione um capítulo'}
                      as="h2"
                      className="text-base sm:text-lg font-bold text-white text-center"
                    />
                    {book.author && (
                      <p className="text-xs text-gray-400 mt-0.5 truncate">
                        {book.author} {book.narrator && `• Voz: ${book.narrator}`}
                      </p>
                    )}
                  </div>

                  {/* Speed Controls Pill */}
                  <div className="flex items-center gap-1.5 bg-purple-900/40 px-3 py-1 rounded-xl border border-purple-700/30 text-xs">
                    <span className="text-[10px] text-gray-400 font-bold uppercase mr-1">Velocidade:</span>
                    {[0.75, 1, 1.25, 1.5, 2].map((s) => (
                      <button
                        key={s}
                        onClick={() => handleSpeedChange(s)}
                        className={`font-bold px-1.5 py-0.5 rounded ${playbackSpeed === s ? 'bg-purple-600 text-white shadow-sm' : 'text-gray-400 hover:text-gray-200'}`}
                      >
                        {s}x
                      </button>
                    ))}
                  </div>
                </div>

                {/* Right / Controls & Scrubber Section */}
                <div className={`flex flex-col items-center w-full ${!isChaptersSidebarOpen ? 'lg:col-span-7 space-y-5' : 'space-y-4 max-w-md mt-2'}`}>
                  {/* Scrub bar */}
                  <div className="w-full space-y-1.5">
                    <div className="flex justify-between text-xs text-purple-300 font-mono">
                      <span className="font-semibold">{formatSeconds(currentTime)}</span>
                      <span className="text-gray-400">{formatSeconds(duration)}</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={duration || 100}
                      value={currentTime}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        if (onSeekProp) {
                          onSeekProp(val);
                        } else {
                          setLocalCurrentTime(val);
                          if (audioRef.current) audioRef.current.currentTime = val;
                        }
                      }}
                      className="w-full h-2.5 rounded-lg bg-purple-950/80 accent-purple-500 cursor-pointer transition-all hover:h-3"
                    />
                  </div>

                  {/* Big Controls */}
                  <div className="flex items-center justify-center gap-3 sm:gap-5 w-full">
                    <button 
                      onClick={() => { 
                        if (onPlayPreviousChapterProp) onPlayPreviousChapterProp();
                        else {
                          const prev = getPreviousChapter(); 
                          if (prev) onSelectChapter(prev, true); 
                        }
                      }} 
                      disabled={!getPreviousChapter()} 
                      className="p-2.5 rounded-full text-purple-300 hover:text-white disabled:opacity-30 transition-all hover:scale-105 active:scale-95"
                      title="Capítulo Anterior"
                    >
                      <SkipBack className="w-5 h-5 sm:w-6 sm:h-6" />
                    </button>
                    <button 
                      onClick={() => handleSkip(-15)} 
                      className="p-3 rounded-full bg-purple-900/60 hover:bg-purple-900 text-purple-200 transition-all hover:scale-105 active:scale-95 shadow-md" 
                      title="Voltar 15s"
                    >
                      <RotateCcw className="w-4 h-4 sm:w-5 sm:h-5" />
                    </button>
                    <button 
                      onClick={handleTogglePlay} 
                      className="w-14 h-14 sm:w-16 sm:h-16 rounded-full bg-purple-600 hover:bg-purple-500 text-white flex items-center justify-center shadow-xl shadow-purple-500/40 transition-all hover:scale-105 active:scale-95" 
                      title={isPlaying ? 'Pausar' : 'Reproduzir'}
                    >
                      {isPlaying ? <Pause className="w-6 h-6 sm:w-7 sm:h-7 fill-current" /> : <Play className="w-6 h-6 sm:w-7 sm:h-7 fill-current ml-1" />}
                    </button>
                    <button 
                      onClick={() => handleSkip(30)} 
                      className="p-3 rounded-full bg-purple-900/60 hover:bg-purple-900 text-purple-200 transition-all hover:scale-105 active:scale-95 shadow-md" 
                      title="Avançar 30s"
                    >
                      <RotateCw className="w-4 h-4 sm:w-5 sm:h-5" />
                    </button>
                    <button 
                      onClick={() => { 
                        if (onPlayNextChapterProp) onPlayNextChapterProp();
                        else {
                          const next = getNextChapter(); 
                          if (next) onSelectChapter(next, true); 
                        }
                      }} 
                      disabled={!getNextChapter()} 
                      className="p-2.5 rounded-full text-purple-300 hover:text-white disabled:opacity-30 transition-all hover:scale-105 active:scale-95"
                      title="Próximo Capítulo"
                    >
                      <SkipForward className="w-5 h-5 sm:w-6 sm:h-6" />
                    </button>
                  </div>

                  {/* Direct Timestamp Creator Action Bar */}
                  <div className="w-full p-3.5 bg-purple-950/60 rounded-2xl border border-purple-800/80 shadow-lg">
                    <div className="flex items-center justify-between mb-2">
                      <div className="flex items-center gap-1.5 text-xs font-bold text-amber-300">
                        <BookmarkPlus className="w-4 h-4 text-amber-400" />
                        <span>Novo Marcador em {formatSeconds(currentTime)}</span>
                      </div>
                    </div>

                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={newBookmarkLabel}
                        onChange={(e) => setNewBookmarkLabel(e.target.value)}
                        placeholder="Descrição do trecho ou citação..."
                        className="flex-1 px-3 py-2 text-xs rounded-xl bg-gray-900/90 border border-purple-700/60 focus:outline-none focus:ring-2 focus:ring-amber-400 text-white placeholder-gray-400"
                      />
                      <button
                        onClick={() => handleAddTimestamp()}
                        className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs shadow-lg shadow-amber-500/20 transition-all active:scale-95 shrink-0"
                      >
                        + Salvar
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              {/* Bottom Timestamps & Notes list */}
              {activeChapter && (
                <div className="p-5 rounded-3xl bg-white dark:bg-drive-darkSurface border border-gray-200 dark:border-drive-darkBorder shadow-sm space-y-3">
                  <h4 className="text-xs font-bold text-gray-800 dark:text-gray-200 flex items-center justify-between">
                    <span>📌 Marcadores deste Capítulo ({activeChapter.timestamps?.length || 0})</span>
                  </h4>
                  <div className="space-y-1.5">
                    {activeChapter.timestamps && activeChapter.timestamps.length > 0 ? (
                      [...activeChapter.timestamps].sort((a, b) => a.seconds - b.seconds).map(ts => (
                        <div key={ts.id} className="flex items-center justify-between p-2.5 rounded-xl bg-gray-50 dark:bg-drive-darkBg hover:bg-purple-50/50 dark:hover:bg-purple-950/20 transition-colors">
                          <button onClick={() => handleSeekTimestamp(ts.seconds)} className="flex items-center gap-2.5 text-xs font-semibold flex-1 text-left">
                            <span className="px-2 py-0.5 rounded-lg bg-amber-100 dark:bg-amber-950/80 text-amber-800 dark:text-amber-300 font-mono font-bold text-[10px] shrink-0">
                              ▶ {ts.timeFormatted}
                            </span>
                            <span className="truncate">{ts.label}</span>
                          </button>
                          <button onClick={() => handleDeleteTimestamp(ts.id)} className="p-1.5 text-gray-400 hover:text-rose-500 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-colors" title="Excluir marcador">
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))
                    ) : (
                      <p className="text-xs text-gray-400 text-center py-3">Nenhum marcador adicionado neste capítulo.</p>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right Sidebar: Chapters Accordion (Collapsible) */}
        {isChaptersSidebarOpen ? (
          <div className="w-full lg:w-80 border-t lg:border-t-0 lg:border-l border-gray-200 dark:border-drive-darkBorder bg-white dark:bg-drive-darkSurface flex flex-col shrink-0 animate-in slide-in-from-right-4 duration-200">
            <div className="p-3.5 px-4 border-b border-gray-200 dark:border-drive-darkBorder flex items-center justify-between bg-gray-50/70 dark:bg-drive-darkBg/50">
              <div className="flex items-center gap-2">
                <ListOrdered className="w-4 h-4 text-purple-600 dark:text-purple-400" />
                <h3 className="text-xs font-bold uppercase tracking-wider text-gray-800 dark:text-gray-200">
                  Capítulos ({book.chapters?.length || 0})
                </h3>
              </div>
              <button
                onClick={() => setIsChaptersSidebarOpen(false)}
                className="p-1 rounded-lg text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:bg-gray-200 dark:hover:bg-gray-800 transition-colors"
                title="Colapsar coluna de capítulos"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>

            <div className="lg:flex-1 lg:overflow-y-auto p-3 space-y-1.5 max-h-[500px] lg:max-h-none">
              {sortChaptersNumerically(book.chapters || []).map((chap) => {
                const isActive = activeChapter?.id === chap.id;
                return (
                  <div
                    key={chap.id}
                    onClick={() => onSelectChapter(chap)}
                    className={`flex items-center justify-between p-3 rounded-2xl text-xs cursor-pointer group transition-all border ${
                      isActive
                        ? 'bg-purple-50 dark:bg-purple-950/50 border-purple-400 text-purple-900 dark:text-purple-200 font-bold shadow-sm'
                        : 'hover:bg-gray-50 dark:hover:bg-drive-darkHover border-gray-100 dark:border-drive-darkBorder text-gray-700 dark:text-gray-300'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 overflow-hidden flex-1 min-w-0">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleChapterCompletion(chap.id);
                        }}
                        className="text-gray-400 hover:text-emerald-500 shrink-0"
                      >
                        {chap.isCompleted ? (
                          <CheckCircle className="w-4 h-4 text-emerald-500 fill-emerald-500/20" />
                        ) : (
                          <Circle className="w-4 h-4" />
                        )}
                      </button>

                      {chap.isCompleted && (
                        <span className="w-2 h-2 rounded-full bg-emerald-500 shadow-sm shadow-emerald-500 shrink-0" title="Capítulo Concluído" />
                      )}

                      <div className="min-w-0 flex-1 overflow-hidden">
                        <MarqueeTitle
                          text={chap.title}
                          as="span"
                          className="leading-tight block"
                        />
                      </div>
                    </div>

                    {(() => {
                      const chapFile = chap.fileId 
                        ? allFiles.find(f => f.id === chap.fileId) 
                        : allFiles.find(f => f.parentId === book.folderId && f.name.toLowerCase().includes((chap.title || '').toLowerCase()));
                      const displayDuration = chap.duration && chap.duration !== '20:00' && chap.duration !== '25:00'
                        ? chap.duration
                        : (chapFile ? getOrEstimateAudioDurationString(chapFile, chap.duration) : chap.duration || '00:00');

                      return (
                        <div className="flex items-center gap-1.5 shrink-0 ml-2">
                          {chapFile && (
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                setDownloadTargetFile(chapFile);
                              }}
                              className="p-1 rounded-lg text-gray-400 hover:text-purple-500 hover:bg-purple-100 dark:hover:bg-purple-950/50 opacity-0 group-hover:opacity-100 transition-all shrink-0"
                              title="Baixar Capítulo para Cache Local"
                            >
                              <Download className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <span className="text-[10px] text-gray-400 font-mono">{displayDuration}</span>
                        </div>
                      );
                    })()}
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          /* Floating expand tab when sidebar is collapsed */
          <button
            onClick={() => setIsChaptersSidebarOpen(true)}
            className="fixed right-0 top-1/2 -translate-y-1/2 z-30 flex items-center gap-1 py-3 px-1.5 rounded-l-2xl bg-purple-600 hover:bg-purple-500 text-white shadow-2xl border-y border-l border-purple-400/60 text-xs font-bold transition-all hover:pr-2.5 group"
            title="Expandir Coluna de Capítulos"
          >
            <ChevronLeft className="w-3.5 h-3.5 group-hover:-translate-x-0.5 transition-transform" />
            <span className="[writing-mode:vertical-lr] rotate-180 text-[9px] tracking-widest uppercase font-mono font-black">
              Capítulos ({book.chapters?.length || 0})
            </span>
          </button>
        )}
      </div>

      {/* Modal: Change Cover */}
      {isChangingCover && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4 animate-in fade-in duration-150">
          <div className="relative w-full max-w-md rounded-3xl bg-white dark:bg-drive-darkSurface border border-gray-200 dark:border-drive-darkBorder shadow-2xl p-6 text-gray-800 dark:text-gray-100">
            <div className="flex items-center justify-between pb-3 border-b border-gray-100 dark:border-drive-darkBorder mb-4">
              <div className="flex items-center gap-2.5">
                <ImageIcon className="w-5 h-5 text-purple-500" />
                <h3 className="font-bold text-sm">Alterar Capa do Livro</h3>
              </div>
              <button onClick={() => setIsChangingCover(false)} className="p-1.5 rounded-lg text-gray-400">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-4">
              <div className="h-44 rounded-2xl overflow-hidden bg-gray-100 dark:bg-drive-darkBg border border-gray-200 dark:border-drive-darkBorder flex items-center justify-center">
                <img
                  src={coverUrlInput || book.coverImage || 'https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?w=800&auto=format&fit=crop&q=60'}
                  alt="Prévia"
                  className="max-h-full max-w-full object-contain"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold mb-1">URL da Imagem</label>
                <input
                  type="url"
                  value={coverUrlInput}
                  onChange={(e) => setCoverUrlInput(e.target.value)}
                  placeholder="https://..."
                  className="w-full px-3 py-2 text-xs rounded-xl bg-gray-50 dark:bg-drive-darkBg border border-gray-200 dark:border-drive-darkBorder focus:outline-none focus:ring-2 focus:ring-purple-500 font-mono text-[11px]"
                />
              </div>

              <button
                type="button"
                onClick={() => coverInputRef.current?.click()}
                className="w-full py-2.5 rounded-xl border-2 border-dashed border-purple-300 dark:border-purple-800 hover:border-purple-500 text-purple-600 dark:text-purple-400 font-bold text-xs flex items-center justify-center gap-2"
              >
                <Upload className="w-4 h-4" />
                <span>Carregar Imagem do Computador</span>
              </button>
              <input
                type="file"
                ref={coverInputRef}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    const reader = new FileReader();
                    reader.onload = async (ev) => {
                      const dataUrl = ev.target?.result as string;
                      setCoverUrlInput(dataUrl);
                      await onUpdateBook({ ...book, coverImage: dataUrl });
                      setIsChangingCover(false);
                    };
                    reader.readAsDataURL(file);
                  }
                }}
                accept="image/*"
                className="hidden"
              />

              <div className="flex justify-end gap-2 pt-2 border-t border-gray-100 dark:border-drive-darkBorder">
                <button onClick={() => setIsChangingCover(false)} className="px-4 py-2 rounded-xl text-xs font-semibold text-gray-500">
                  Cancelar
                </button>
                <button
                  onClick={async () => {
                    await onUpdateBook({ ...book, coverImage: coverUrlInput.trim() || book.coverImage });
                    setIsChangingCover(false);
                  }}
                  className="px-5 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold shadow-lg shadow-purple-500/20"
                >
                  Salvar Nova Capa
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {/* Universal Download Modal */}
      {downloadTargetFile && (
        <VideoDownloadModal
          file={downloadTargetFile}
          isOpen={!!downloadTargetFile}
          onClose={() => setDownloadTargetFile(null)}
        />
      )}
    </div>
  );
};
