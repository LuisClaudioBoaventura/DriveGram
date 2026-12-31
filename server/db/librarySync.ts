import type {
  AdultVideo,
  CourseModule,
  DriveItem,
  FolderItem,
  Lesson,
  SeriesEpisode,
  VideoSubtitle,
} from '../../src/types/index.js';
import {
  formatTotalBookDuration,
  getOrEstimateAudioDurationString,
  parseDurationStringToSeconds,
} from '../../src/utils/audioDurationUtils.js';
import type { DatabaseSchema } from './schema.js';

const AUDIO_EXTS = new Set(['mp3', 'm4a', 'flac', 'wav', 'ogg', 'aac', 'opus', 'wma', 'm4b']);
const SHOW_AUDIO_EXTS = new Set(['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac']);
const EBOOK_EXTS = new Set(['epub', 'pdf', 'mobi', 'azw', 'azw3']);
const COMIC_EXTS = new Set(['cbr', 'cbz', 'pdf', 'zip', 'epub']);
const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif', 'heic', 'heif']);
const VIDEO_EXTS = new Set(['mp4', 'mkv', 'webm', 'mov', 'avi', 'm4v', 'ts', 'flv', 'wmv']);
const DEFAULT_ADULT_COVER = 'https://images.unsplash.com/photo-1518709268805-4e9042af9f23?w=800&auto=format&fit=crop&q=60';
const GENERIC_MEDIA_COVER_TOKEN = 'photo-1518709268805-4e9042af9f23';

interface LibrarySyncIndex {
  activeFolders: FolderItem[];
  activeFiles: DriveItem[];
  activeFolderIds: Set<string>;
  activeFileIds: Set<string>;
  foldersById: Map<string, FolderItem>;
  foldersByParent: Map<string | null, FolderItem[]>;
  filesById: Map<string, DriveItem>;
  filesByParent: Map<string | null, DriveItem[]>;
  subtitlesByParent: Map<string | null, DriveItem[]>;
}

interface SingleFileMediaItem {
  fileId?: string;
  folderId?: string;
  title?: string;
  timestamps?: DriveItem['timestamps'];
  subtitles?: DriveItem['subtitles'];
  updatedAt?: string;
}

function pushToMap<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const existing = map.get(key);
  if (existing) {
    existing.push(value);
  } else {
    map.set(key, [value]);
  }
}

export function stripFileExtension(name: string): string {
  return name.replace(/\.[^/.]+$/, '');
}

export function naturalSortByName<T extends { name: string }>(items: T[]): T[] {
  return items.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
}

export function markUpdatedIfChanged<T extends { updatedAt?: string }>(item: T, mutate: () => void): boolean {
  const beforeSnapshot = JSON.stringify(item);
  mutate();
  if (JSON.stringify(item) !== beforeSnapshot) {
    item.updatedAt = new Date().toISOString();
    return true;
  }
  return false;
}

function getFileExtension(file: DriveItem): string {
  return (file.extension || '').toLowerCase();
}

function isImageFile(file: DriveItem): boolean {
  return (
    file.type === 'image' ||
    (file.mimeType?.toLowerCase().startsWith('image/') ?? false) ||
    IMAGE_EXTS.has(getFileExtension(file))
  );
}

function isVideoFile(file: DriveItem): boolean {
  return (
    file.type === 'video' ||
    (file.mimeType?.toLowerCase().startsWith('video/') ?? false) ||
    VIDEO_EXTS.has(getFileExtension(file))
  );
}

export function buildLibrarySyncIndex(files: DriveItem[], folders: FolderItem[]): LibrarySyncIndex {
  const activeFolders = folders.filter(f => !f.isTrash);
  const activeFiles = files.filter(f => !f.isTrash);
  const activeFolderIds = new Set<string>();
  const activeFileIds = new Set<string>();
  const foldersById = new Map<string, FolderItem>();
  const foldersByParent = new Map<string | null, FolderItem[]>();
  const filesById = new Map<string, DriveItem>();
  const filesByParent = new Map<string | null, DriveItem[]>();
  const subtitlesByParent = new Map<string | null, DriveItem[]>();

  for (const folder of activeFolders) {
    activeFolderIds.add(folder.id);
    foldersById.set(folder.id, folder);
    pushToMap(foldersByParent, folder.parentId ?? null, folder);
  }

  for (const file of activeFiles) {
    activeFileIds.add(file.id);
    filesById.set(file.id, file);
    const parentKey = file.parentId ?? null;
    pushToMap(filesByParent, parentKey, file);
    if (file.type === 'subtitle') {
      pushToMap(subtitlesByParent, parentKey, file);
    }
  }

  return {
    activeFolders,
    activeFiles,
    activeFolderIds,
    activeFileIds,
    foldersById,
    foldersByParent,
    filesById,
    filesByParent,
    subtitlesByParent,
  };
}

function getIndex(data: DatabaseSchema, existing?: LibrarySyncIndex): LibrarySyncIndex {
  return existing ?? buildLibrarySyncIndex(data.files || [], data.folders || []);
}

function collectDirectSubfolders(index: LibrarySyncIndex, parentId: string): FolderItem[] {
  return [...(index.foldersByParent.get(parentId) || [])];
}

function collectRecursiveSubfolderIds(index: LibrarySyncIndex, rootFolderId: string): Set<string> {
  const subFolderIds = new Set<string>();
  const queue = [rootFolderId];
  while (queue.length > 0) {
    const currentId = queue.shift()!;
    const children = index.foldersByParent.get(currentId) || [];
    for (const child of children) {
      if (!subFolderIds.has(child.id)) {
        subFolderIds.add(child.id);
        queue.push(child.id);
      }
    }
  }
  return subFolderIds;
}

function collectFilesInFolders(index: LibrarySyncIndex, folderIds: Iterable<string>): DriveItem[] {
  const result: DriveItem[] = [];
  for (const folderId of folderIds) {
    const children = index.filesByParent.get(folderId);
    if (children && children.length > 0) {
      result.push(...children);
    }
  }
  return result;
}

function syncSingleFileMediaItem(
  item: SingleFileMediaItem,
  index: LibrarySyncIndex,
  allowFolderFallback: boolean,
): void {
  markUpdatedIfChanged(item, () => {
    if (item.fileId) {
      const file = index.filesById.get(item.fileId);
      if (file) {
        if (!item.title) {
          item.title = stripFileExtension(file.name);
        }
        if (file.timestamps && file.timestamps.length > 0 && (!item.timestamps || item.timestamps.length === 0)) {
          item.timestamps = file.timestamps;
        }
        if (file.subtitles && file.subtitles.length > 0 && (!item.subtitles || item.subtitles.length === 0)) {
          item.subtitles = file.subtitles;
        }
      }
    } else if (allowFolderFallback && item.folderId) {
      const videoFiles = (index.filesByParent.get(item.folderId) || []).filter(f => f.type === 'video');
      if (videoFiles.length > 0) {
        const primary = videoFiles[0];
        item.fileId = primary.id;
        if (primary.timestamps) item.timestamps = primary.timestamps;
        if (primary.subtitles) item.subtitles = primary.subtitles;
      }
    }
  });
}

function buildSeriesEpisodes(
  seriesId: string,
  scopePrefix: string,
  seasonNumber: number,
  videoFiles: DriveItem[],
  existingEpisodes: SeriesEpisode[],
): SeriesEpisode[] {
  const episodes: SeriesEpisode[] = videoFiles.map((file, eIdx) => {
    const cleanTitle = stripFileExtension(file.name);
    const existingEp = existingEpisodes.find(e => e.fileId === file.id || e.title === cleanTitle);
    return {
      id: existingEp?.id || `ep-${seriesId}-${scopePrefix}${file.id}`,
      title: existingEp?.title || cleanTitle,
      episodeNumber: existingEp?.episodeNumber || (eIdx + 1),
      seasonNumber,
      duration: existingEp?.duration || '24:00',
      durationSeconds: existingEp?.durationSeconds || 1440,
      videoUrl: existingEp?.videoUrl,
      embedUrl: existingEp?.embedUrl,
      fileId: file.id,
      isCompleted: existingEp?.isCompleted || false,
      lastPositionSeconds: existingEp?.lastPositionSeconds || 0,
      description: existingEp?.description,
      timestamps: existingEp?.timestamps || file.timestamps || [],
      subtitles: existingEp?.subtitles || file.subtitles || [],
    };
  });

  // Preserve remote / YouTube episodes that do not have fileId yet
  for (const ep of existingEpisodes) {
    if (!ep.fileId && !episodes.some(x => x.id === ep.id)) {
      episodes.push(ep);
    }
  }

  return episodes;
}

export function syncCoursesWithFolders(data: DatabaseSchema, existingIndex?: LibrarySyncIndex): void {
  const index = getIndex(data, existingIndex);
  const courses = data.courses || [];

  // Auto-attach matching subtitles sitting in the same folder as video files
  for (const video of index.activeFiles) {
    if (video.type !== 'video') continue;
    const folderSubtitles = index.subtitlesByParent.get(video.parentId ?? null) || [];
    if (folderSubtitles.length === 0) continue;

    const videoBaseName = stripFileExtension(video.name).toLowerCase();
    const matchingSub = folderSubtitles.find(s => {
      const subBaseName = stripFileExtension(s.name).toLowerCase();
      return subBaseName === videoBaseName || subBaseName.startsWith(videoBaseName) || folderSubtitles.length === 1;
    });

    if (matchingSub) {
      const subUrl = `/api/stream/${matchingSub.id}`;
      const existingSubs: VideoSubtitle[] = video.subtitles || [];
      if (!existingSubs.some(s => s.fileId === matchingSub.id || s.url === subUrl)) {
        video.subtitles = [
          ...existingSubs,
          {
            id: 'sub-' + matchingSub.id,
            label: stripFileExtension(matchingSub.name),
            srclang: 'pt',
            fileId: matchingSub.id,
            url: subUrl,
          },
        ];
      }
    }
  }

  for (const course of courses) {
    if (!course.folderId) continue;
    markUpdatedIfChanged(course, () => {
      const rootFolder = index.foldersById.get(course.folderId!);
      if (!rootFolder) return;

      const existingModules = course.modules || [];
      const siblingFolders = collectDirectSubfolders(index, course.folderId!);

      // 1. Ensure every module in course.modules has a corresponding subfolder
      for (const mod of existingModules) {
        const matchingFolder =
          index.foldersById.get(mod.id) ||
          siblingFolders.find(f => f.name === mod.title);

        if (!matchingFolder) {
          const newSubfolder: FolderItem = {
            id: mod.id.startsWith('folder-') ? mod.id : `folder-${mod.id}`,
            name: mod.title,
            parentId: course.folderId!,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            color: '#6366f1',
          };
          data.folders.push(newSubfolder);
          index.activeFolders.push(newSubfolder);
          index.activeFolderIds.add(newSubfolder.id);
          index.foldersById.set(newSubfolder.id, newSubfolder);
          pushToMap(index.foldersByParent, newSubfolder.parentId ?? null, newSubfolder);
          siblingFolders.push(newSubfolder);
          mod.id = newSubfolder.id;
        } else {
          mod.id = matchingFolder.id;
          if (matchingFolder.name !== mod.title) {
            matchingFolder.name = mod.title;
            matchingFolder.updatedAt = new Date().toISOString();
          }
        }
      }

      // 2. Fetch all subfolders (including newly created module subfolders), naturally sorted
      const subfolders = naturalSortByName(collectDirectSubfolders(index, course.folderId!));

      if (subfolders.length > 0) {
        const updatedModules: CourseModule[] = subfolders.map((sub, idx) => {
          const existingMod = existingModules.find(m => m.id === sub.id || m.title === sub.name);
          const subVideos = naturalSortByName(
            (index.filesByParent.get(sub.id) || []).filter(f => f.type === 'video'),
          );
          const existingLessons = existingMod?.lessons || [];

          const lessons: Lesson[] = subVideos.map((video, vIdx) => {
            const cleanTitle = stripFileExtension(video.name);
            const existingLesson = existingLessons.find(l => l.fileId === video.id || l.title === cleanTitle);
            const mergedSubtitles =
              video.subtitles && video.subtitles.length > 0
                ? video.subtitles
                : (existingLesson?.subtitles || []);

            return {
              id: existingLesson?.id || 'lesson-' + sub.id + '-' + video.id,
              title: cleanTitle,
              duration: existingLesson?.duration || '15:00',
              durationSeconds: existingLesson?.durationSeconds || 900,
              videoUrl: existingLesson?.videoUrl,
              embedUrl: existingLesson?.embedUrl,
              fileId: video.id,
              order: vIdx + 1,
              isCompleted: existingLesson?.isCompleted || false,
              lastPositionSeconds: existingLesson?.lastPositionSeconds || 0,
              timestamps: existingLesson?.timestamps || video.timestamps || [],
              subtitles: mergedSubtitles,
              notes: existingLesson?.notes,
              materials: existingLesson?.materials,
            };
          });

          // Preserve placeholder / YouTube lessons that don't have fileId yet
          for (const l of existingLessons) {
            if (!l.fileId && !lessons.some(x => x.id === l.id)) {
              lessons.push(l);
            }
          }

          return {
            id: sub.id,
            title: sub.name,
            order: idx + 1,
            lessons,
          };
        });

        course.modules = updatedModules;
      } else {
        const rootVideos = naturalSortByName(
          (index.filesByParent.get(course.folderId!) || []).filter(f => f.type === 'video'),
        );

        if (existingModules.length > 0) {
          course.modules = existingModules.map((mod, mIdx) => {
            const lessons = [...(mod.lessons || [])];

            if (mIdx === 0 && rootVideos.length > 0) {
              for (const video of rootVideos) {
                const cleanTitle = stripFileExtension(video.name);
                const existingLesson = lessons.find(l => l.fileId === video.id || l.title === cleanTitle);
                if (existingLesson) {
                  existingLesson.fileId = video.id;
                  if (video.subtitles) existingLesson.subtitles = video.subtitles;
                  if (video.timestamps) existingLesson.timestamps = video.timestamps;
                } else {
                  lessons.push({
                    id: 'lesson-' + course.folderId + '-' + video.id,
                    title: cleanTitle,
                    duration: '15:00',
                    durationSeconds: 900,
                    fileId: video.id,
                    order: lessons.length + 1,
                    isCompleted: false,
                    lastPositionSeconds: 0,
                    timestamps: video.timestamps || [],
                    subtitles: video.subtitles || [],
                  });
                }
              }
            }

            return { ...mod, lessons };
          });
        } else {
          const lessons: Lesson[] = rootVideos.map((video, vIdx) => ({
            id: 'lesson-' + course.folderId + '-' + video.id,
            title: stripFileExtension(video.name),
            duration: '15:00',
            durationSeconds: 900,
            fileId: video.id,
            order: vIdx + 1,
            isCompleted: false,
            lastPositionSeconds: 0,
            timestamps: video.timestamps || [],
            subtitles: video.subtitles || [],
          }));

          course.modules = [
            {
              id: 'mod-' + course.folderId,
              title: rootFolder.name,
              order: 1,
              lessons,
            },
          ];
        }
      }
    });
  }
}

export function syncBooksWithFolders(data: DatabaseSchema, existingIndex?: LibrarySyncIndex): void {
  if (!data.books) data.books = [];
  const index = getIndex(data, existingIndex);

  for (const book of data.books) {
    if (!book.folderId) continue;
    markUpdatedIfChanged(book, () => {
      const subFolders = index.foldersByParent.get(book.folderId!) || [];
      const validFolderIds = [book.folderId!, ...subFolders.map(sf => sf.id)];
      const folderFiles = collectFilesInFolders(index, validFolderIds);

      const bookAudioFiles = folderFiles.filter(
        f => f.type === 'audio' || AUDIO_EXTS.has(getFileExtension(f)) || f.mimeType?.startsWith('audio/'),
      );
      const bookPdfFiles = folderFiles.filter(
        f =>
          f.type === 'pdf' ||
          f.type === 'ebook' ||
          EBOOK_EXTS.has(getFileExtension(f)) ||
          /\.(epub|pdf|mobi|azw3?)$/i.test(f.name || ''),
      );

      const existingChapters = book.chapters || [];

      if (bookAudioFiles.length > 0) {
        if (bookAudioFiles.length > 1) {
          naturalSortByName(bookAudioFiles);
        }
        book.chapters = bookAudioFiles.map((audio, idx) => {
          const cleanName = stripFileExtension(audio.name);
          const existing = existingChapters.find(
            c =>
              c.fileId === audio.id ||
              (c.title && c.title.toLowerCase() === cleanName.toLowerCase()) ||
              c.order === (idx + 1),
          );
          const chapterDuration = getOrEstimateAudioDurationString(audio, existing?.duration);
          return {
            id: existing?.id || 'chap-' + book.id + '-' + audio.id,
            title: existing?.title || cleanName,
            duration: chapterDuration,
            fileId: audio.id,
            order: idx + 1,
            isCompleted: existing?.isCompleted || false,
            lastPositionSeconds: existing?.lastPositionSeconds || 0,
            timestamps: existing?.timestamps || audio.timestamps || [],
            notes: existing?.notes,
          };
        });

        const totalSec = book.chapters.reduce((acc, c) => acc + parseDurationStringToSeconds(c.duration), 0);
        if (totalSec > 0) {
          book.totalDuration = formatTotalBookDuration(totalSec);
        }
        const totalBytes =
          bookAudioFiles.reduce((acc, f) => acc + (f.size || 0), 0) +
          bookPdfFiles.reduce((acc, f) => acc + (f.size || 0), 0);
        if (totalBytes > 0 && (!book.fileSizeFormatted || book.fileSizeFormatted === '120 MB')) {
          book.fileSizeFormatted = (totalBytes / (1024 * 1024)).toFixed(1) + ' MB';
        }
      } else if (book.chapters && book.chapters.length > 1) {
        book.chapters
          .sort((a, b) => (a.title || '').localeCompare(b.title || '', undefined, { numeric: true, sensitivity: 'base' }))
          .forEach((ch, idx) => {
            ch.order = idx + 1;
          });
      }

      if (bookPdfFiles.length > 0 && !book.ebookFileId) {
        book.ebookFileId = bookPdfFiles[0].id;
      }

      if (book.chapters.length > 0 && book.ebookFileId) {
        book.format = 'bundle';
      } else if (book.chapters.length > 0) {
        book.format = 'audiobook';
      } else if (book.ebookFileId) {
        book.format = 'ebook';
      }
    });
  }
}

export function syncComicsWithFolders(data: DatabaseSchema, existingIndex?: LibrarySyncIndex): void {
  if (!data.comics) data.comics = [];
  const index = getIndex(data, existingIndex);

  for (const comic of data.comics) {
    if (!comic.folderId) continue;
    markUpdatedIfChanged(comic, () => {
      const subFolders = index.foldersByParent.get(comic.folderId!) || [];
      const validFolderIds = [comic.folderId!, ...subFolders.map(sf => sf.id)];
      const comicFiles = naturalSortByName(
        collectFilesInFolders(index, validFolderIds).filter(
          f =>
            f.type === 'comic' ||
            f.type === 'ebook' ||
            COMIC_EXTS.has(getFileExtension(f)) ||
            /\.(cbr|cbz|pdf|epub)$/i.test(f.name),
        ),
      );

      const existingIssues = comic.issues || [];
      if (comicFiles.length > 0) {
        comic.issues = comicFiles.map((file, idx) => {
          const cleanTitle = stripFileExtension(file.name);
          const existing = existingIssues.find(i => i.fileId === file.id || i.title === cleanTitle);
          return {
            id: existing?.id || 'issue-' + comic.id + '-' + file.id,
            title: existing?.title || cleanTitle,
            issueNumber: existing?.issueNumber || (idx + 1),
            fileId: file.id,
            order: idx + 1,
            isCompleted: existing?.isCompleted || false,
            currentPage: existing?.currentPage || 0,
            lastReadAt: existing?.lastReadAt,
          };
        });
      }
    });
  }
}

export function syncVideosWithFolders(data: DatabaseSchema, existingIndex?: LibrarySyncIndex): void {
  if (!data.videos) data.videos = [];
  const index = getIndex(data, existingIndex);
  for (const video of data.videos) {
    syncSingleFileMediaItem(video, index, true);
  }
}

export function syncPersonalVideosWithFolders(data: DatabaseSchema, existingIndex?: LibrarySyncIndex): void {
  if (!data.personalVideos) data.personalVideos = [];
  const index = getIndex(data, existingIndex);

  for (const video of data.personalVideos) {
    markUpdatedIfChanged(video, () => {
      if (video.coverImage && /^\/api\/files\/([^/]+)\/stream$/.test(video.coverImage)) {
        video.coverImage = video.coverImage.replace(/^\/api\/files\/([^/]+)\/stream$/, '/api/stream/$1');
      }

      if (video.fileId) {
        const file = index.filesById.get(video.fileId);
        if (file) {
          if (!video.title) video.title = stripFileExtension(file.name);
          const isPhoto = isImageFile(file);
          if (!video.mediaType) {
            video.mediaType = isPhoto ? 'photo' : 'video';
          }
          if (isPhoto && (!video.coverImage || video.coverImage.includes(GENERIC_MEDIA_COVER_TOKEN))) {
            video.coverImage = `/api/stream/${file.id}`;
          }
          if (file.timestamps && file.timestamps.length > 0 && (!video.timestamps || video.timestamps.length === 0)) {
            video.timestamps = file.timestamps;
          }
          if (file.subtitles && file.subtitles.length > 0 && (!video.subtitles || video.subtitles.length === 0)) {
            video.subtitles = file.subtitles;
          }
        }
      } else if (video.folderId) {
        const folderFiles = index.filesByParent.get(video.folderId) || [];
        const videoFiles = folderFiles.filter(isVideoFile);
        const imageFiles = folderFiles.filter(isImageFile);
        if (videoFiles.length > 0) {
          const primary = videoFiles[0];
          video.fileId = primary.id;
          video.mediaType = 'video';
          if (primary.timestamps) video.timestamps = primary.timestamps;
          if (primary.subtitles) video.subtitles = primary.subtitles;
        } else if (imageFiles.length > 0) {
          const primary = imageFiles[0];
          video.fileId = primary.id;
          video.mediaType = 'photo';
          if (!video.coverImage || video.coverImage.includes(GENERIC_MEDIA_COVER_TOKEN)) {
            video.coverImage = `/api/stream/${primary.id}`;
          }
        }
      }
    });
  }
}

export function syncRecipesWithFolders(data: DatabaseSchema, existingIndex?: LibrarySyncIndex): void {
  if (!data.recipes) data.recipes = [];
  const index = getIndex(data, existingIndex);
  for (const recipe of data.recipes) {
    syncSingleFileMediaItem(recipe, index, !recipe.embedUrl && !recipe.videoUrl);
  }
}

export function syncSeriesWithFolders(data: DatabaseSchema, existingIndex?: LibrarySyncIndex): void {
  if (!data.series) data.series = [];
  const index = getIndex(data, existingIndex);

  for (const series of data.series) {
    if (!series.folderId) continue;
    markUpdatedIfChanged(series, () => {
      const subFolders = naturalSortByName(collectDirectSubfolders(index, series.folderId!));
      const existingSeasons = series.seasons || [];

      if (subFolders.length > 0) {
        series.seasons = subFolders.map((sub, sIdx) => {
          const seasonFiles = naturalSortByName(
            (index.filesByParent.get(sub.id) || []).filter(f => f.type === 'video'),
          );
          const existingSeason = existingSeasons.find(s => s.id === sub.id || s.title === sub.name);
          const episodes = buildSeriesEpisodes(
            series.id,
            `${sub.id}-`,
            sIdx + 1,
            seasonFiles,
            existingSeason?.episodes || [],
          );

          return {
            id: existingSeason?.id || sub.id,
            title: existingSeason?.title || sub.name,
            seasonNumber: sIdx + 1,
            episodes,
          };
        });
      } else {
        const rootVideos = naturalSortByName(
          (index.filesByParent.get(series.folderId!) || []).filter(f => f.type === 'video'),
        );
        const existingSeason = existingSeasons[0];
        const episodes = buildSeriesEpisodes(
          series.id,
          '',
          1,
          rootVideos,
          existingSeason?.episodes || [],
        );

        series.seasons = [
          {
            id: existingSeason?.id || 'season-1-' + series.id,
            title: existingSeason?.title || 'Temporada 1',
            seasonNumber: 1,
            episodes,
          },
        ];
      }
    });
  }
}

export function syncAudioShowsWithFolders(data: DatabaseSchema, existingIndex?: LibrarySyncIndex): void {
  if (!data.audioShows) data.audioShows = [];
  const index = getIndex(data, existingIndex);

  for (const show of data.audioShows) {
    if (!show.folderId) continue;
    markUpdatedIfChanged(show, () => {
      const audioFiles = naturalSortByName(
        (index.filesByParent.get(show.folderId!) || []).filter(
          f => f.type === 'audio' || SHOW_AUDIO_EXTS.has(getFileExtension(f)),
        ),
      );

      const updatedTracks = [...(show.tracks || [])];
      const isRssPodcast = show.showType === 'podcast' || !!show.feedUrl;

      for (const file of audioFiles) {
        const cleanFileName = stripFileExtension(file.name).toLowerCase().trim();

        let track = updatedTracks.find(t => t.fileId === file.id);
        if (!track) {
          track = updatedTracks.find(t => {
            const cleanTrackTitle = (t.title || '').toLowerCase().trim();
            return (
              cleanTrackTitle === cleanFileName ||
              cleanTrackTitle.includes(cleanFileName) ||
              cleanFileName.includes(cleanTrackTitle)
            );
          });
        }

        if (track) {
          track.fileId = file.id;
          if ((!track.timestamps || track.timestamps.length === 0) && file.timestamps && file.timestamps.length > 0) {
            track.timestamps = file.timestamps;
          }
        } else if (!isRssPodcast) {
          updatedTracks.push({
            id: 'track-' + show.id + '-' + file.id,
            title: stripFileExtension(file.name),
            artist: show.artist || show.host || 'Artista',
            album: show.title,
            duration: '03:45',
            durationSeconds: 225,
            fileId: file.id,
            order: updatedTracks.length + 1,
            trackNumber: updatedTracks.length + 1,
            isCompleted: false,
            lastPositionSeconds: 0,
            timestamps: file.timestamps || [],
          });
        }
      }

      show.tracks = updatedTracks;
    });
  }
}

export function syncAdultVideosWithFolders(data: DatabaseSchema, existingIndex?: LibrarySyncIndex): void {
  if (!data.adultVideos) data.adultVideos = [];
  const index = getIndex(data, existingIndex);

  // 1. Remove entries whose associated file or folder was deleted / sent to trash
  data.adultVideos = data.adultVideos.filter(vid => {
    if (vid.fileId) return index.activeFileIds.has(vid.fileId);
    if (vid.folderId) return index.activeFolderIds.has(vid.folderId);
    return true;
  });

  // 2. Identify distinct active source folders registered in Red Locker
  const registeredFolderIds = new Set<string>();
  for (const vid of data.adultVideos) {
    if (vid.folderId && index.activeFolderIds.has(vid.folderId)) {
      registeredFolderIds.add(vid.folderId);
    }
  }

  // 3. For each registered folder, ensure all video files are imported and mapped
  for (const folderId of registeredFolderIds) {
    const folder = index.foldersById.get(folderId);
    if (!folder) continue;

    const subFolderIds = collectRecursiveSubfolderIds(index, folderId);
    const allFolderIds = [folderId, ...subFolderIds];
    const videoFiles = naturalSortByName(
      collectFilesInFolders(index, allFolderIds).filter(isVideoFile),
    );

    const templateVideo = data.adultVideos.find(
      v => v.folderId === folderId || subFolderIds.has(v.folderId || ''),
    );
    const defaultCategory = templateVideo?.category || 'Longas-Metragens';
    const defaultStudio = templateVideo?.studio;

    if (videoFiles.length > 0) {
      const unlinkedEntries = data.adultVideos.filter(
        v =>
          (v.folderId === folderId || subFolderIds.has(v.folderId || '')) &&
          (!v.fileId || !index.activeFileIds.has(v.fileId)),
      );

      for (const unlinked of unlinkedEntries) {
        const unassignedFile = videoFiles.find(vf => !data.adultVideos.some(av => av.fileId === vf.id));
        if (unassignedFile) {
          unlinked.fileId = unassignedFile.id;
          unlinked.folderId = unassignedFile.parentId || folderId;
          unlinked.updatedAt = new Date().toISOString();
        } else {
          data.adultVideos = data.adultVideos.filter(v => v.id !== unlinked.id);
        }
      }
    }

    for (let i = 0; i < videoFiles.length; i++) {
      const file = videoFiles[i];
      const existingVid = data.adultVideos.find(v => v.fileId === file.id);

      if (existingVid) {
        if (file.parentId && existingVid.folderId !== file.parentId) {
          existingVid.folderId = file.parentId;
          existingVid.updatedAt = new Date().toISOString();
        }
      } else {
        const cleanFileName = stripFileExtension(file.name).replace(/^[🔞🔥🎬\s]+/, '').trim();
        const now = new Date().toISOString();
        const newVid: AdultVideo = {
          id: 'adult-vid-' + Date.now() + '-' + i + '-' + Math.random().toString(36).substring(2, 7),
          title: cleanFileName,
          description: folder.description || '',
          coverImage: DEFAULT_ADULT_COVER,
          category: defaultCategory,
          studio: defaultStudio,
          performers: undefined,
          aka: undefined,
          year: templateVideo?.year || new Date().getFullYear(),
          folderId: file.parentId || folderId,
          fileId: file.id,
          tags: [],
          isFavorite: false,
          lastPositionSeconds: 0,
          isCompleted: false,
          createdAt: now,
          updatedAt: now,
        };
        data.adultVideos.push(newVid);
      }
    }
  }

  // 4. Deduplicate any adultVideos sharing the exact same fileId
  const seenFileIds = new Set<string>();
  const deduplicatedVideos: AdultVideo[] = [];
  for (const vid of data.adultVideos) {
    if (vid.fileId) {
      if (seenFileIds.has(vid.fileId)) {
        const existingIdx = deduplicatedVideos.findIndex(v => v.fileId === vid.fileId);
        if (existingIdx >= 0) {
          const existing = deduplicatedVideos[existingIdx];
          const existingIsGeneric =
            existing.coverImage?.includes('unsplash') || /^index-v\d+/i.test(existing.title) || !existing.performers;
          const currentIsGeneric =
            vid.coverImage?.includes('unsplash') || /^index-v\d+/i.test(vid.title) || !vid.performers;
          if (existingIsGeneric && !currentIsGeneric) {
            deduplicatedVideos[existingIdx] = vid;
          }
        }
        continue;
      }
      seenFileIds.add(vid.fileId);
    }
    deduplicatedVideos.push(vid);
  }
  data.adultVideos = deduplicatedVideos;
}

export function syncAllLibraries(data: DatabaseSchema): void {
  const index = buildLibrarySyncIndex(data.files || [], data.folders || []);
  syncCoursesWithFolders(data, index);
  syncBooksWithFolders(data, index);
  syncComicsWithFolders(data, index);
  syncVideosWithFolders(data, index);
  syncPersonalVideosWithFolders(data, index);
  syncRecipesWithFolders(data, index);
  syncSeriesWithFolders(data, index);
  syncAudioShowsWithFolders(data, index);
  syncAdultVideosWithFolders(data, index);
}
