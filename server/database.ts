import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { 
  DriveItem, 
  FolderItem, 
  Course, 
  CourseModule, 
  Lesson, 
  Book, 
  BookChapter, 
  BookSagaGroup,
  ComicBook, 
  ComicIssue, 
  MovieVideo,
  MovieSagaGroup,
  PersonalVideo,
  RecipeVideo,
  SeriesShow,
  SeriesSeason,
  SeriesEpisode,
  AudioShow,
  AudioTrack,
  AdultVideo,
  AdultPerformer,
  AdultVaultSettings,
  VideoSubtitle, 
  DriveGramSyncManifest, 
  StreamingMode, 
  CacheDurationConfig 
} from '../src/types/index.js';
import {
  estimateAudioDurationSeconds,
  formatSecondsToDurationString,
  formatTotalBookDuration,
  getBookTotalSeconds,
  getOrEstimateAudioDurationString,
  parseDurationStringToSeconds
} from '../src/utils/audioDurationUtils.js';
import {
  externalizeCoversInData,
  collectReferencedCoverFiles,
  getMissingLocalCoverFiles,
  getCoversStats,
  pruneOrphanCovers as pruneOrphanCoversOnDisk,
} from './coversStore.js';
import {
  findTelegramMessageIdCollisions,
  wouldCauseTelegramMessageIdCollision,
  type TelegramMessageIdCollision,
} from './utils/integrity.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = process.env.DRIVEGRAM_DATA_DIR || process.env.DATA_DIR || path.join(__dirname, '..', 'data');
export const UPLOADS_DIR_DB = process.env.DRIVEGRAM_UPLOADS_DIR || process.env.UPLOADS_DIR || path.join(__dirname, '..', 'uploads');
const DB_FILE = path.join(DATA_DIR, 'drivegram_data.json');

// Ensure data and uploads directories exist
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}
if (!fs.existsSync(UPLOADS_DIR_DB)) {
  fs.mkdirSync(UPLOADS_DIR_DB, { recursive: true });
}

export interface DatabaseSchema {
  folders: FolderItem[];
  files: DriveItem[];
  courses: Course[];
  books: Book[];
  bookCategories: string[];
  bookSagaCovers?: Record<string, string>;
  comics: ComicBook[];
  comicCategories: string[];
  videos: MovieVideo[];
  videoCategories: string[];
  sagaCovers?: Record<string, string>;
  personalVideos: PersonalVideo[];
  personalVideoCategories: string[];
  recipes: RecipeVideo[];
  recipeCategories: string[];
  series: SeriesShow[];
  seriesCategories: string[];
  audioShows: AudioShow[];
  audioCategories: string[];
  adultVideos: AdultVideo[];
  adultPerformers: AdultPerformer[];
  adultCategories: string[];
  adultVaultSettings: AdultVaultSettings;
  settings: {
    theme: 'dark' | 'light';
    autoSyncTelegram: boolean;
    streamingMode: StreamingMode;
    cacheDuration?: CacheDurationConfig;
    telegramApiId?: string;
    telegramApiHash?: string;
    telegramSession?: string;
    lastSyncDate?: string;
    lastMetadataMessageId?: number;
    lastCoversMessageId?: number;
    lastCoversHash?: string;
    metadataRetentionCount?: number;
    deletedFileIds?: string[];
    deletedRecipeIds?: string[];
    deletedRecipeFileIds?: string[];
    language?: 'pt' | 'en' | 'es';
  };
}

const initialDemoData: DatabaseSchema = {
  folders: [],
  files: [],
  courses: [],
  books: [],
  bookCategories: [
    'Desenvolvimento Pessoal',
    'Negócios & Carreira',
    'Ficção & Literatura',
    'Finanças & Investimentos',
    'Produtividade',
    'Tecnologia & Ciência',
    'Psicologia & Mente',
    'Biografia & História',
    'Fantasia & Sci-Fi'
  ],
  bookSagaCovers: {},
  comics: [],
  comicCategories: [
    'Super-Heróis',
    'Mangá (Shonen)',
    'Mangá (Seinen)',
    'Graphic Novels',
    'Ficção Científica',
    'Fantasia & Aventura',
    'Terror & Suspense',
    'Quadrinhos Clássicos',
    'Indie & Autoral'
  ],
  videos: [],
  videoCategories: [
    'Filmes',
    'Documentários',
    'Ação & Aventura',
    'Ficção Científica',
    'Comédia',
    'Drama & Suspense',
    'Palestras & Workshops',
    'Vídeos Curtos & Clipes',
    'Outros'
  ],
  sagaCovers: {},
  personalVideos: [],
  personalVideoCategories: [
    'Viagens',
    'Família & Eventos',
    'Aniversários & Festas',
    'Memórias & Momentos',
    'Gravações & Projetos',
    'Vlogs & Dia a Dia',
    'Outros'
  ],
  recipes: [],
  recipeCategories: [
    'Doces & Sobremesas',
    'Massas & Risotos',
    'Carnes & Aves',
    'Airfryer',
    'Lanches & Salgados',
    'Pães & Bolos',
    'Saudável & Fit',
    'Bebidas & Drinks',
    'Molhos & Dicas',
    'Outros'
  ],
  series: [],
  seriesCategories: [
    'Séries de TV',
    'Animes',
    'Minisséries',
    'Doramas & K-Dramas',
    'Desenhos & Animações',
    'Reality Shows',
    'Web Séries',
    'Clássicos'
  ],
  audioShows: [],
  audioCategories: [
    'Podcasts',
    'Álbuns de Música',
    'Entrevistas',
    'Tecnologia & Inovação',
    'Negócios & Carreira',
    'Notícias & Atualidades',
    'Comédia & Variedades',
    'Playlists & Sets'
  ],
  adultVideos: [],
  adultPerformers: [],
  adultCategories: [
    'Longas-Metragens',
    'Cenas & Clipes',
    'Estúdios',
    'Amador & Autoral',
    'VR & 360°',
    'Paródias',
    'Clássicos',
    'Outros'
  ],
  adultVaultSettings: {
    isConfigured: false
  },
  settings: {
    theme: 'dark',
    autoSyncTelegram: true,
    streamingMode: 'cloud_direct',
    cacheDuration: {
      value: 24,
      unit: 'hours',
      totalMinutes: 1440
    },
    lastSyncDate: new Date().toISOString(),
    metadataRetentionCount: 1,
    language: 'pt'
  }
};

export function fixUtf8Encoding(text: string): string {
  if (!text || typeof text !== 'string') return text;
  
  // 1. Decode HTML / XML numeric and named entities
  let clean = text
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
    });

  // 2. Fix double UTF-8 / latin1 mojibake (e.g. Ã§ -> ç, Ã£ -> ã, Ã© -> é, Ã´ -> ô, etc.)
  if (/[\u00C0-\u00FF]/.test(clean)) {
    try {
      const fixed = Buffer.from(clean, 'latin1').toString('utf8');
      if (!fixed.includes('\ufffd') && fixed !== clean) {
        clean = fixed;
      }
    } catch (e) {}
  }
  
  return clean;
}

export function deepSanitizeUtf8<T>(obj: T): T {
  if (obj === null || obj === undefined) return obj;
  if (typeof obj === 'string') {
    return fixUtf8Encoding(obj) as any;
  }
  if (Array.isArray(obj)) {
    return obj.map(item => deepSanitizeUtf8(item)) as any;
  }
  if (typeof obj === 'object') {
    const res: any = {};
    for (const key of Object.keys(obj)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        continue;
      }
      res[key] = deepSanitizeUtf8((obj as any)[key]);
    }
    return res;
  }
  return obj;
}

export function normalizeFolderName(name: string): string {
  return (name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\b(e|and|de|do|da|dos|das)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

class Database {
  private data: DatabaseSchema;

  constructor() {
    this.data = this.load();
    this.deduplicateFolders();
    this.deduplicateDuplicateFilesAndMedia();
    this.ensureDefaultLibraryFolders();
    this.auditTelegramMessageIdCollisions();
  }

  public getTelegramMessageIdCollisions(): TelegramMessageIdCollision[] {
    return findTelegramMessageIdCollisions(this.data.files || []);
  }

  private auditTelegramMessageIdCollisions(): void {
    const collisions = this.getTelegramMessageIdCollisions();
    for (const collision of collisions) {
      const summary = collision.files
        .map((f) => `${f.name} (${f.type}, ${f.size} bytes, id=${f.id})`)
        .join(' <-> ');
      console.warn(
        `[DriveGram Integrity Warning] Colisão de telegramMeta.messageId=${collision.messageId} (${collision.reason}): ${summary}`
      );
    }
  }

  private load(): DatabaseSchema {
    try {
      if (fs.existsSync(DB_FILE)) {
        const raw = fs.readFileSync(DB_FILE, 'utf-8');
        const parsed = JSON.parse(raw);
        if (!parsed.books) parsed.books = initialDemoData.books;
        if (!parsed.bookCategories || parsed.bookCategories.length === 0) {
          parsed.bookCategories = [
            'Desenvolvimento Pessoal',
            'Negócios & Carreira',
            'Ficção & Literatura',
            'Finanças & Investimentos',
            'Produtividade',
            'Tecnologia & Ciência',
            'Psicologia & Mente',
            'Biografia & História',
            'Fantasia & Sci-Fi'
          ];
        }
        if (!parsed.comics) parsed.comics = [];
        if (!parsed.comicCategories || parsed.comicCategories.length === 0) {
          parsed.comicCategories = [
            'Super-Heróis',
            'Mangá (Shonen)',
            'Mangá (Seinen)',
            'Graphic Novels',
            'Ficção Científica',
            'Fantasia & Aventura',
            'Terror & Suspense',
            'Quadrinhos Clássicos',
            'Indie & Autoral'
          ];
        }
        if (!parsed.videos) parsed.videos = [];
        if (!parsed.videoCategories || parsed.videoCategories.length === 0) {
          parsed.videoCategories = initialDemoData.videoCategories;
        }
        if (!parsed.sagaCovers) parsed.sagaCovers = {};
        if (!parsed.personalVideos) parsed.personalVideos = [];
        if (!parsed.personalVideoCategories || parsed.personalVideoCategories.length === 0) {
          parsed.personalVideoCategories = initialDemoData.personalVideoCategories;
        }
        if (!parsed.recipes) parsed.recipes = [];
        if (!parsed.recipeCategories || parsed.recipeCategories.length === 0) {
          parsed.recipeCategories = initialDemoData.recipeCategories;
        }
        if (!parsed.series) parsed.series = [];
        if (!parsed.seriesCategories || parsed.seriesCategories.length === 0) {
          parsed.seriesCategories = initialDemoData.seriesCategories;
        }
        if (!parsed.audioShows) parsed.audioShows = [];
        if (!parsed.audioCategories || parsed.audioCategories.length === 0) {
          parsed.audioCategories = initialDemoData.audioCategories;
        }
        if (!parsed.adultVideos) parsed.adultVideos = [];
        if (!parsed.adultPerformers) parsed.adultPerformers = [];
        if (!parsed.adultCategories || parsed.adultCategories.length === 0) {
          parsed.adultCategories = initialDemoData.adultCategories;
        }
        if (!parsed.adultVaultSettings) {
          parsed.adultVaultSettings = { isConfigured: false };
        }
        if (parsed.settings && !parsed.settings.metadataRetentionCount) {
          parsed.settings.metadataRetentionCount = 1;
        }
        const sanitized = deepSanitizeUtf8(parsed);
        return sanitized;
      }
    } catch (e) {
      console.error('Error loading database:', e);
      // Preserva o arquivo corrompido e tenta recuperar do backup local antes de sobrescrever com defaults
      try {
        if (fs.existsSync(DB_FILE)) {
          const corruptBackup = `${DB_FILE}.corrupt-${Date.now()}`;
          fs.copyFileSync(DB_FILE, corruptBackup);
          console.error('[DriveGram Database] Arquivo corrompido preservado em:', corruptBackup);
        }
        const localBackupFile = path.join(DATA_DIR, 'backups', 'drivegram_metadata_backup.json');
        if (fs.existsSync(localBackupFile)) {
          const backupRaw = fs.readFileSync(localBackupFile, 'utf-8');
          const backupParsed = JSON.parse(backupRaw);
          console.warn('[DriveGram Database] Restaurando estado a partir do backup local:', localBackupFile);
          const restored = deepSanitizeUtf8(backupParsed);
          this.save(restored, false);
          return restored;
        }
      } catch (restoreErr) {
        console.error('[DriveGram Database] Falha ao recuperar backup local:', restoreErr);
      }
    }
    const sanitizedDemo = deepSanitizeUtf8(initialDemoData);
    this.save(sanitizedDemo, false);
    return sanitizedDemo;
  }

  public deduplicateFolders(): { removedFolders: number; removedFiles: number } {
    let removedFolders = 0;
    let removedFiles = 0;

    // 1. Limpar artefatos residuais de demonstração se existirem
    const prevFileCount = this.data.files.length;
    this.data.files = this.data.files.filter(f => !f.id.startsWith('file-demo-'));
    removedFiles += prevFileCount - this.data.files.length;

    const mockFolderIds = new Set(['folder-fullstack', 'folder-mod-1', 'folder-habitos-atomicos', 'folder-livros']);
    const prevFolderCount = this.data.folders.length;
    this.data.folders = this.data.folders.filter(f => !mockFolderIds.has(f.id));
    removedFolders += prevFolderCount - this.data.folders.length;

    if (this.data.courses) {
      this.data.courses = this.data.courses.filter(c => c.id !== 'course-fullstack');
    }
    if (this.data.books) {
      this.data.books = this.data.books.filter(b => b.id !== 'book-habitos-atomicos');
    }

    // 1.1 Limpar arquivos fantasmas conhecidos já deletados no Telegram (Message 125 e Message 167)
    const deadGhostFileIds = new Set(['file-1787430160455-6qk3x', 'file-1788801459803-24qwh']);
    const hadGhosts = this.data.files.some(f => deadGhostFileIds.has(f.id) || (f.telegramMeta?.messageId && [125, 167].includes(f.telegramMeta.messageId)));
    if (hadGhosts) {
      if (!this.data.settings.deletedFileIds) this.data.settings.deletedFileIds = [];
      deadGhostFileIds.forEach(id => {
        if (!this.data.settings.deletedFileIds!.includes(id)) {
          this.data.settings.deletedFileIds!.push(id);
        }
      });
      this.data.files = this.data.files.filter(f => !deadGhostFileIds.has(f.id) && (!f.telegramMeta?.messageId || ![125, 167].includes(f.telegramMeta.messageId)));
      // Corrigir Riddick 3 para apontar para o arquivo real e existente
      if (this.data.videos) {
        const rid3 = this.data.videos.find(v => v.id === 'movie-1789374349857-nzm1d');
        if (rid3 && (rid3.fileId === 'file-1787430160455-6qk3x' || !rid3.fileId)) {
          rid3.fileId = 'file-1787429542214-qtkfd';
        }
      }
    }

    // 2. Agrupar pastas-raiz (parentId === null) pelo nome normalizado
    const rootFolders = this.data.folders.filter(f => f.parentId === null && !f.isTrash);
    const groups = new Map<string, FolderItem[]>();

    for (const f of rootFolders) {
      const key = normalizeFolderName(f.name);
      if (!key) continue;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(f);
    }

    for (const [, list] of groups.entries()) {
      if (list.length > 1) {
        // Ordenar para manter a pasta original/verdadeira em primeiro lugar:
        // Critérios:
        // 1. Pastas com itens/filhos têm prioridade
        // 2. Não geradas automaticamente (não começa com 'folder-lib-') têm prioridade
        // 3. Pastas com emoji no nome têm prioridade
        list.sort((a, b) => {
          const aChildren = this.data.folders.filter(f => f.parentId === a.id).length + 
                            this.data.files.filter(f => f.parentId === a.id).length;
          const bChildren = this.data.folders.filter(f => f.parentId === b.id).length + 
                            this.data.files.filter(f => f.parentId === b.id).length;
          if (aChildren !== bChildren) return bChildren - aChildren;

          const aIsLib = a.id.startsWith('folder-lib-');
          const bIsLib = b.id.startsWith('folder-lib-');
          if (aIsLib !== bIsLib) return aIsLib ? 1 : -1;

          const aHasEmoji = /[^\x00-\x7F]/.test(a.name);
          const bHasEmoji = /[^\x00-\x7F]/.test(b.name);
          if (aHasEmoji !== bHasEmoji) return bHasEmoji ? 1 : -1;

          return 0;
        });

        const primary = list[0];
        const duplicates = list.slice(1);

        for (const dup of duplicates) {
          // Reatribuir quaisquer subpastas ou arquivos para a pasta principal
          for (const f of this.data.folders) {
            if (f.parentId === dup.id) {
              f.parentId = primary.id;
            }
          }
          for (const file of this.data.files) {
            if (file.parentId === dup.id) file.parentId = primary.id;
          }

          // Atualizar referências de pastas em coleções especializadas
          if (this.data.courses) {
            for (const c of this.data.courses) {
              if (c.folderId === dup.id) c.folderId = primary.id;
            }
          }
          if (this.data.books) {
            for (const b of this.data.books) {
              if (b.folderId === dup.id) b.folderId = primary.id;
            }
          }
          if (this.data.comics) {
            for (const cm of this.data.comics) {
              if (cm.folderId === dup.id) cm.folderId = primary.id;
            }
          }
          if (this.data.videos) {
            for (const v of this.data.videos) {
              if (v.folderId === dup.id) v.folderId = primary.id;
            }
          }
          if (this.data.series) {
            for (const s of this.data.series) {
              if (s.folderId === dup.id) s.folderId = primary.id;
            }
          }
          if (this.data.audioShows) {
            for (const a of this.data.audioShows) {
              if (a.folderId === dup.id) a.folderId = primary.id;
            }
          }
          if (this.data.adultVideos) {
            for (const av of this.data.adultVideos) {
              if (av.folderId === dup.id) av.folderId = primary.id;
            }
          }

          // Remover a pasta duplicada
          this.data.folders = this.data.folders.filter(f => f.id !== dup.id);
          removedFolders++;
        }
      }
    }

    if (removedFolders > 0 || removedFiles > 0) {
      console.log(`[DriveGram Deduplication] Removidas ${removedFolders} pastas duplicadas/demo e ${removedFiles} arquivos demo.`);
      this.save(this.data, false);
    }

    return { removedFolders, removedFiles };
  }

  public deduplicateDuplicateFilesAndMedia(): { removedFiles: number; removedVideos: number; bytesFreed: number } {
    let removedFiles = 0;
    let removedVideos = 0;
    let bytesFreed = 0;

    if (!this.data.files) this.data.files = [];
    if (!this.data.videos) this.data.videos = [];
    if (!this.data.settings) (this.data as any).settings = {};
    if (!this.data.settings.deletedFileIds) this.data.settings.deletedFileIds = [];

    // 1. Agrupar arquivos idênticos por pasta, nome em minúsculas e tamanho
    const fileGroups = new Map<string, DriveItem[]>();
    for (const f of this.data.files) {
      if (f.isTrash) continue;
      const key = `${f.parentId || 'root'}:${(f.name || '').toLowerCase()}:${f.size || 0}`;
      if (!fileGroups.has(key)) fileGroups.set(key, []);
      fileGroups.get(key)!.push(f);
    }

    const removedFileIdSet = new Set<string>();

    for (const [, list] of fileGroups.entries()) {
      if (list.length > 1) {
        // Ordenar para eleger o arquivo canônico (original e confiável):
        // 1. Arquivo com upload confirmado no Telegram (isUploadedToTelegram === true) e messageId válido
        // 2. Arquivo já referenciado em vídeos, cursos, livros, quadrinhos, etc.
        // 3. Arquivo mais antigo (createdAt original)
        list.sort((a, b) => {
          const aUploaded = a.telegramMeta?.isUploadedToTelegram && a.telegramMeta?.messageId ? 1 : 0;
          const bUploaded = b.telegramMeta?.isUploadedToTelegram && b.telegramMeta?.messageId ? 1 : 0;
          if (aUploaded !== bUploaded) return bUploaded - aUploaded;

          const aReferenced = (this.data.videos || []).some(v => v.fileId === a.id) ? 1 : 0;
          const bReferenced = (this.data.videos || []).some(v => v.fileId === b.id) ? 1 : 0;
          if (aReferenced !== bReferenced) return bReferenced - aReferenced;

          const aDate = new Date(a.createdAt || 0).getTime();
          const bDate = new Date(b.createdAt || 0).getTime();
          return aDate - bDate;
        });

        const canonical = list[0];
        const duplicates = list.slice(1);

        for (const dup of duplicates) {
          removedFileIdSet.add(dup.id);
          if (!this.data.settings.deletedFileIds!.includes(dup.id)) {
            this.data.settings.deletedFileIds!.push(dup.id);
          }

          // Remapear referências de vídeos para o arquivo canônico
          if (this.data.videos) {
            for (const v of this.data.videos) {
              if (v.fileId === dup.id) {
                v.fileId = canonical.id;
              }
            }
          }
          // Remapear cursos
          if (this.data.courses) {
            for (const c of this.data.courses) {
              for (const m of c.modules || []) {
                for (const l of m.lessons || []) {
                  if (l.fileId === dup.id) l.fileId = canonical.id;
                }
              }
            }
          }
          // Remapear livros
          if (this.data.books) {
            for (const b of this.data.books) {
              if (b.ebookFileId === dup.id) b.ebookFileId = canonical.id;
              for (const ch of b.chapters || []) {
                if (ch.fileId === dup.id) ch.fileId = canonical.id;
              }
            }
          }
          // Remapear quadrinhos
          if (this.data.comics) {
            for (const cm of this.data.comics) {
              for (const iss of cm.issues || []) {
                if (iss.fileId === dup.id) iss.fileId = canonical.id;
              }
            }
          }
          // Remapear vídeos pessoais
          if (this.data.personalVideos) {
            for (const pv of this.data.personalVideos) {
              if (pv.fileId === dup.id) pv.fileId = canonical.id;
            }
          }
          // Remapear receitas
          if (this.data.recipes) {
            for (const r of this.data.recipes) {
              if (r.fileId === dup.id) r.fileId = canonical.id;
            }
          }
          // Remapear adult videos
          if (this.data.adultVideos) {
            for (const av of this.data.adultVideos) {
              if (av.fileId === dup.id) av.fileId = canonical.id;
            }
          }
        }
      }
    }

    if (removedFileIdSet.size > 0) {
      const prevCount = this.data.files.length;
      this.data.files = this.data.files.filter(f => !removedFileIdSet.has(f.id));
      removedFiles = prevCount - this.data.files.length;
    }

    // 2. Deduplicar vídeos em this.data.videos
    if (this.data.videos && this.data.videos.length > 0) {
      const videoGroups = new Map<string, MovieVideo[]>();
      for (const v of this.data.videos) {
        const key = v.fileId 
          ? `file:${v.fileId}`
          : `title:${v.folderId || 'none'}:${(v.title || '').toLowerCase().trim()}:${v.year || ''}`;
        if (!videoGroups.has(key)) videoGroups.set(key, []);
        videoGroups.get(key)!.push(v);
      }

      const keptVideos: MovieVideo[] = [];
      for (const [, list] of videoGroups.entries()) {
        if (list.length === 1) {
          keptVideos.push(list[0]);
        } else {
          // Priorizar o que tem mais metadados completos
          list.sort((a, b) => {
            const aScore = (a.imdbId ? 10 : 0) + (a.lastPositionSeconds ? 5 : 0) + (a.description ? 2 : 0) + (a.actors ? 2 : 0);
            const bScore = (b.imdbId ? 10 : 0) + (b.lastPositionSeconds ? 5 : 0) + (b.description ? 2 : 0) + (b.actors ? 2 : 0);
            if (aScore !== bScore) return bScore - aScore;
            return new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime();
          });
          keptVideos.push(list[0]);
          removedVideos += list.length - 1;
        }
      }
      this.data.videos = keptVideos;
    }

    // 3. Limpar arquivos temporários órfãos acumulados em uploads/
    try {
      const uploadsDir = path.resolve(process.cwd(), 'uploads');
      if (fs.existsSync(uploadsDir)) {
        const registeredFileNames = new Set(
          (this.data.files || []).map(f => f.telegramMeta?.telegramFileName).filter(Boolean)
        );
        const entries = fs.readdirSync(uploadsDir);
        const now = Date.now();
        const fifteenMinutes = 15 * 60 * 1000;

        for (const entry of entries) {
          if (entry === '.gitkeep') continue;
          const fullPath = path.join(uploadsDir, entry);
          try {
            const st = fs.statSync(fullPath);
            if (!st.isFile()) continue;

            // Se o arquivo não está no banco e tem mais de 15 minutos (evitando tocar em upload em andamento)
            if (!registeredFileNames.has(entry) && (now - st.mtimeMs > fifteenMinutes)) {
              fs.unlinkSync(fullPath);
              bytesFreed += st.size;
            }
          } catch (stErr) {
            // Ignorar erro em arquivo específico
          }
        }
      }
    } catch (dirErr: any) {
      console.warn('[DriveGram Deduplication] Não foi possível limpar pasta uploads:', dirErr.message);
    }

    if (removedFiles > 0 || removedVideos > 0 || bytesFreed > 0) {
      const freedMb = (bytesFreed / (1024 * 1024)).toFixed(1);
      console.log(`[DriveGram Deduplication] Limpeza concluída: ${removedFiles} arquivos duplicados removidos, ${removedVideos} filmes duplicados consolidados, ${freedMb} MB liberados em uploads/ órfãos.`);
      this.save(this.data, false);
    }

    return { removedFiles, removedVideos, bytesFreed };
  }

  public ensureDefaultLibraryFolders(): void {
    // Na primeira instalação (sem sessão do Telegram configurada e sem dados locais),
    // mantém a base totalmente limpa (0 arquivos, 0 MB) para aguardar o download do manifesto da nuvem após o login.
    if (!this.data.settings?.telegramSession && this.data.files.length === 0 && this.data.folders.length === 0) {
      return;
    }

    const requiredFolders = [
      { name: 'Cursos e Treinamentos', color: '#1a73e8', aliases: ['cursos e treinamentos', 'cursos & treinamentos', 'cursos e estudos', 'cursos & estudos', 'treinamentos', 'cursos'] },
      { name: 'Livros e Audiolivros', color: '#9333ea', aliases: ['livros e audiolivros', 'livros & audiolivros', 'livros', 'audiolivros', 'ebooks'] },
      { name: "HQ's", color: '#ec4899', aliases: ["hq's", 'hqs', 'hqs e mangás', 'hqs & mangas', 'quadrinhos', 'mangás', 'mangas'] },
      { name: 'Filmes', color: '#ef4444', aliases: ['filmes', 'filme', 'cinema', 'movies', 'filmes e cinema', 'filmes & cinema', 'longas', 'filmes e videos', 'filmes e vídeos'] },
      { name: 'Vídeos e Mídias Pessoais', color: '#f59e0b', aliases: ['videos e midias pessoais', 'vídeos e mídias pessoais', 'videos e midias', 'vídeos e mídias', 'midias pessoais', 'mídias pessoais', 'videos pessoais', 'vídeos pessoais', 'gravacoes', 'gravações', 'home videos', 'familia', 'família', 'pessoal'] },
      { name: 'Receitas', color: '#f97316', aliases: ['receitas', 'receita', 'receitas e culinaria', 'receitas & culinaria', 'receitas e culinária', 'receitas & culinária', 'culinaria', 'culinária', 'gastronomia', 'cozinha', 'recipes', 'cooking'] },
      { name: 'Séries e Animes', color: '#8b5cf6', aliases: ['séries e animes', 'series e animes', 'séries & animes', 'series & animes', 'séries', 'series', 'animes'] },
      { name: 'Musicas e Podcasts', color: '#10b981', aliases: ['musicas e podcasts', 'músicas e podcasts', 'musicas & podcasts', 'músicas & podcasts', 'músicas', 'musicas', 'podcasts', 'albuns', 'álbuns'] },
      { name: 'Red Locker', color: '#e11d48', aliases: ['red locker', 'redlocker'] }
    ];

    let modified = false;
    const rootFolders = this.data.folders.filter(f => !f.isTrash && f.parentId === null);

    for (const req of requiredFolders) {
      const normalizedReq = normalizeFolderName(req.name);
      const normalizedAliases = req.aliases.map(a => normalizeFolderName(a));

      const exists = rootFolders.some(f => {
        const norm = normalizeFolderName(f.name);
        return norm === normalizedReq || normalizedAliases.some(alias => norm === alias || norm.includes(alias) || alias.includes(norm));
      });

      if (!exists) {
        const id = 'folder-lib-' + req.name.toLowerCase().replace(/[^a-z0-9]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
        const newFolder: FolderItem = {
          id: id,
          name: req.name,
          parentId: null,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          color: req.color
        };
        this.data.folders.push(newFolder);
        rootFolders.push(newFolder);
        modified = true;
      }
    }

    if (modified) {
      this.save(this.data, false);
    }
  }

  private cloudBackupCallback: (() => void) | null = null;
  private autoBackupDebounceTimer: NodeJS.Timeout | null = null;
  private localSnapshotDebounceTimer: NodeJS.Timeout | null = null;
  private isWritingBackupSnapshot: boolean = false;

  public setCloudBackupCallback(cb: () => void) {
    this.cloudBackupCallback = cb;
  }

  public scheduleAutoBackup(debounceMs = 6000) {
    if (this.autoBackupDebounceTimer) {
      clearTimeout(this.autoBackupDebounceTimer);
    }
    this.autoBackupDebounceTimer = setTimeout(() => {
      this.executeAutoBackup();
    }, debounceMs);
    if (this.autoBackupDebounceTimer && typeof this.autoBackupDebounceTimer.unref === 'function') {
      this.autoBackupDebounceTimer.unref();
    }
  }

  public scheduleLocalSnapshot(debounceMs = 10000) {
    if (this.localSnapshotDebounceTimer) {
      clearTimeout(this.localSnapshotDebounceTimer);
    }
    this.localSnapshotDebounceTimer = setTimeout(() => {
      this.localSnapshotDebounceTimer = null;
      this.executeAutoBackup(false);
    }, debounceMs);
    if (this.localSnapshotDebounceTimer && typeof this.localSnapshotDebounceTimer.unref === 'function') {
      this.localSnapshotDebounceTimer.unref();
    }
  }

  public executeAutoBackup(triggerCloudCallback: boolean = true) {
    try {
      const backupDir = path.join(DATA_DIR, 'backups');
      if (!fs.existsSync(backupDir)) {
        fs.mkdirSync(backupDir, { recursive: true });
      }
      const backupFile = path.join(backupDir, 'drivegram_metadata_backup.json');

      if (!this.isWritingBackupSnapshot) {
        this.isWritingBackupSnapshot = true;
        const tempBackupFile = `${backupFile}.tmp`;
        const manifest = this.exportManifest();
        const payload = JSON.stringify(manifest);
        fs.promises
          .writeFile(tempBackupFile, payload, 'utf-8')
          .then(() => fs.promises.rename(tempBackupFile, backupFile))
          .catch((err: any) => {
            console.warn('[DriveGram Auto-Backup] Erro ao gravar snapshot local:', err?.message || err);
            fs.promises.unlink(tempBackupFile).catch(() => {});
          })
          .finally(() => {
            this.isWritingBackupSnapshot = false;
          });
      }

      if (triggerCloudCallback && this.cloudBackupCallback) {
        this.cloudBackupCallback();
      }
    } catch (err: any) {
      console.warn('[DriveGram Auto-Backup] Erro ao gravar snapshot local:', err?.message || err);
    }
  }

  private save(data: DatabaseSchema, triggerAutoBackup: boolean = true) {
    const tempFile = `${DB_FILE}.${process.pid}.${Date.now()}-${Math.random().toString(36).slice(2, 6)}.tmp`;
    try {
      // Externaliza capas data:image/* para uploads/covers/h_<sha1>.<ext> automaticamente (deduplicado)
      const extRes = externalizeCoversInData(data, UPLOADS_DIR_DB);
      if (extRes.changed) {
        console.log(`[DriveGram Covers Store] Externalizadas ${extRes.convertedCount} capa(s) (${extRes.uniqueNewFiles} nova(s), ${(extRes.bytesSavedInJson / (1024 * 1024)).toFixed(2)} MB economizados no JSON).`);
      }

      // Serialização compacta sem indentação excessiva para evitar estouro de heap no Node
      const jsonString = JSON.stringify(data);
      fs.writeFileSync(tempFile, jsonString, 'utf-8');

      let renamed = false;
      for (let attempt = 0; attempt < 5; attempt++) {
        try {
          fs.renameSync(tempFile, DB_FILE);
          renamed = true;
          break;
        } catch (renameErr: any) {
          if (renameErr?.code !== 'EPERM' && renameErr?.code !== 'EBUSY' && renameErr?.code !== 'EACCES') {
            throw renameErr;
          }
          // Breve pausa caso o Windows Defender ou indexador esteja inspecionando drivegram_data.json
          const waitUntil = Date.now() + 20 * (attempt + 1);
          while (Date.now() < waitUntil) {
            // busy-wait curto (20-100ms)
          }
        }
      }

      if (!renamed) {
        console.error('[DriveGram Database] Não foi possível realizar rename atômico em DB_FILE; evitando sobrescrita direta para prevenir corrupção.');
        return;
      }

      if (triggerAutoBackup) {
        this.scheduleAutoBackup();
      } else {
        // Debounce do snapshot local para evitar duplicar JSON.stringify de bancos grandes em lote
        this.scheduleLocalSnapshot();
      }
    } catch (e: any) {
      console.error('[DriveGram Database] Erro ao salvar banco JSON:', e?.message || e);
    } finally {
      try {
        if (fs.existsSync(tempFile)) fs.unlinkSync(tempFile);
      } catch (_) {}
    }
  }

  public saveDatabase(data?: DatabaseSchema) {
    this.save(data || this.data);
  }

  public getData(): DatabaseSchema {
    return this.data;
  }

  // ---------------- AUTO-SYNC COURSES & SUBTITLES ----------------
  public syncCoursesWithFolderStructure() {
    const courses = this.data.courses || [];
    const folders = this.data.folders.filter(f => !f.isTrash);
    const files = this.data.files.filter(f => !f.isTrash);

    const videoFiles = files.filter(f => f.type === 'video');
    const subtitleFiles = files.filter(f => f.type === 'subtitle');

    for (let video of videoFiles) {
      const folderSubtitles = subtitleFiles.filter(s => s.parentId === video.parentId);
      if (folderSubtitles.length > 0) {
        const videoBaseName = video.name.replace(/\.[^/.]+$/, "").toLowerCase();
        const matchingSub = folderSubtitles.find(s => {
          const subBaseName = s.name.replace(/\.[^/.]+$/, "").toLowerCase();
          return subBaseName === videoBaseName || subBaseName.startsWith(videoBaseName) || folderSubtitles.length === 1;
        });

        if (matchingSub) {
          const subUrl = `/api/stream/${matchingSub.id}`;
          const existingSubs = video.subtitles || [];
          if (!existingSubs.some(s => s.fileId === matchingSub.id || s.url === subUrl)) {
            video.subtitles = [
              ...existingSubs,
              {
                id: 'sub-' + matchingSub.id,
                label: matchingSub.name.replace(/\.[^/.]+$/, ""),
                srclang: 'pt',
                fileId: matchingSub.id,
                url: subUrl
              }
            ];
          }
        }
      }
    }

    for (let course of courses) {
      if (!course.folderId) continue;
      
      const rootFolder = folders.find(f => f.id === course.folderId);
      if (!rootFolder) continue;

      const existingModules = course.modules || [];

      // 1. First, make sure every module in course.modules has a corresponding subfolder in this.data.folders
      for (const mod of existingModules) {
        let matchingFolder = folders.find(f => f.id === mod.id || (f.parentId === course.folderId && f.name === mod.title && !f.isTrash));
        if (!matchingFolder) {
          // Auto-create the subfolder in origin folder!
          const newSubfolder: FolderItem = {
            id: mod.id.startsWith('folder-') ? mod.id : `folder-${mod.id}`,
            name: mod.title,
            parentId: course.folderId,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            color: '#6366f1'
          };
          this.data.folders.push(newSubfolder);
          folders.push(newSubfolder);
          mod.id = newSubfolder.id;
        } else {
          // Synchronize folder id
          mod.id = matchingFolder.id;
          // Synchronize folder title if changed
          if (matchingFolder.name !== mod.title) {
            matchingFolder.name = mod.title;
            matchingFolder.updatedAt = new Date().toISOString();
          }
        }
      }

      // 2. Fetch all subfolders (now including any newly created module subfolders)
      // Sort alphabetically (natural order) so module names like "001 - Intro", "002 - ..." are ordered correctly
      const subfolders = folders
        .filter(f => f.parentId === course.folderId && !f.isTrash)
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));

      if (subfolders.length > 0) {
        const updatedModules: CourseModule[] = subfolders.map((sub, idx) => {
          const existingMod = existingModules.find(m => m.id === sub.id || m.title === sub.name);
          // Sort videos inside each module by name (natural order) for consistent lesson ordering
          const subVideos = files
            .filter(f => f.parentId === sub.id && f.type === 'video')
            .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));

          // Keep existing lessons that were manually attached or video files
          const existingLessons = existingMod?.lessons || [];

          const lessons: Lesson[] = subVideos.map((video, vIdx) => {
            const existingLesson = existingLessons.find(l => l.fileId === video.id || l.title === video.name.replace(/\.[^/.]+$/, ""));
            const mergedSubtitles = video.subtitles && video.subtitles.length > 0 
              ? video.subtitles 
              : (existingLesson?.subtitles || []);

            return {
              id: existingLesson?.id || 'lesson-' + sub.id + '-' + video.id,
              title: video.name.replace(/\.[^/.]+$/, ""),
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
              materials: existingLesson?.materials
            };
          });

          // Also preserve any placeholder / YouTube lessons added to this module that don't have fileId yet
          for (const l of existingLessons) {
            if (!l.fileId && !lessons.some(x => x.id === l.id)) {
              lessons.push(l);
            }
          }

          return {
            id: sub.id,
            title: sub.name,
            order: idx + 1, // derived from the sorted subfolders array — always reflects correct name-based order
            lessons
          };
        });

        course.modules = updatedModules;
      } else {
        // Sort videos by name (natural order) for consistent lesson ordering
        const rootVideos = files
          .filter(f => f.parentId === course.folderId && f.type === 'video')
          .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));

        if (existingModules.length > 0) {
          const updatedModules = existingModules.map((mod, mIdx) => {
            const existingLessons = mod.lessons || [];
            const lessons = [...existingLessons];

            if (mIdx === 0 && rootVideos.length > 0) {
              for (const video of rootVideos) {
                const existingLesson = lessons.find(l => l.fileId === video.id || l.title === video.name.replace(/\.[^/.]+$/, ""));
                if (existingLesson) {
                  existingLesson.fileId = video.id;
                  if (video.subtitles) existingLesson.subtitles = video.subtitles;
                  if (video.timestamps) existingLesson.timestamps = video.timestamps;
                } else {
                  lessons.push({
                    id: 'lesson-' + course.folderId + '-' + video.id,
                    title: video.name.replace(/\.[^/.]+$/, ""),
                    duration: '15:00',
                    durationSeconds: 900,
                    fileId: video.id,
                    order: lessons.length + 1,
                    isCompleted: false,
                    lastPositionSeconds: 0,
                    timestamps: video.timestamps || [],
                    subtitles: video.subtitles || []
                  });
                }
              }
            }

            return {
              ...mod,
              lessons
            };
          });

          course.modules = updatedModules;
        } else {
          const lessons: Lesson[] = rootVideos.map((video, vIdx) => ({
            id: 'lesson-' + course.folderId + '-' + video.id,
            title: video.name.replace(/\.[^/.]+$/, ""),
            duration: '15:00',
            durationSeconds: 900,
            fileId: video.id,
            order: vIdx + 1,
            isCompleted: false,
            lastPositionSeconds: 0,
            timestamps: video.timestamps || [],
            subtitles: video.subtitles || []
          }));

          course.modules = [
            {
              id: 'mod-' + course.folderId,
              title: rootFolder.name,
              order: 1,
              lessons
            }
          ];
        }
      }

      course.updatedAt = new Date().toISOString();
    }
  }

  // ---------------- AUTO-SYNC BOOKS & AUDIOBOOKS ----------------
  public syncBooksWithFolderStructure() {
    if (!this.data.books) this.data.books = [];
    const books = this.data.books;
    const files = this.data.files.filter(f => !f.isTrash);

    const audioExts = ['mp3', 'm4a', 'flac', 'wav', 'ogg', 'aac', 'opus', 'wma', 'm4b'];
    const ebookExts = ['epub', 'pdf', 'mobi', 'azw', 'azw3'];

    for (let book of books) {
      if (!book.folderId) continue;
      
      const subFolders = (this.data.folders || []).filter(f => !f.isTrash && f.parentId === book.folderId);
      const validFolderIds = new Set([book.folderId, ...subFolders.map(sf => sf.id)]);

      const bookAudioFiles = files.filter(f => 
        f.parentId && validFolderIds.has(f.parentId) && 
        (f.type === 'audio' || audioExts.includes((f.extension || '').toLowerCase()) || f.mimeType?.startsWith('audio/'))
      );
      const bookPdfFiles = files.filter(f => 
        f.parentId && validFolderIds.has(f.parentId) && (
          f.type === 'pdf' || 
          f.type === 'ebook' || 
          ebookExts.includes((f.extension || '').toLowerCase()) || 
          /\.(epub|pdf|mobi|azw3?)$/i.test(f.name || '')
        )
      );
      
      const existingChapters = book.chapters || [];

      if (bookAudioFiles.length > 0) {
        if (bookAudioFiles.length > 1) {
          bookAudioFiles.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
        }
        book.chapters = bookAudioFiles.map((audio, idx) => {
          const cleanName = audio.name.replace(/\.[^/.]+$/, "");
          const existing = existingChapters.find(c => 
            c.fileId === audio.id || 
            (c.title && c.title.toLowerCase() === cleanName.toLowerCase()) ||
            c.order === (idx + 1)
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
            notes: existing?.notes
          };
        });

        const totalSec = book.chapters.reduce((acc, c) => acc + parseDurationStringToSeconds(c.duration), 0);
        if (totalSec > 0) {
          book.totalDuration = formatTotalBookDuration(totalSec);
        }
        const totalBytes = bookAudioFiles.reduce((acc, f) => acc + (f.size || 0), 0) + bookPdfFiles.reduce((acc, f) => acc + (f.size || 0), 0);
        if (totalBytes > 0 && (!book.fileSizeFormatted || book.fileSizeFormatted === '120 MB')) {
          book.fileSizeFormatted = (totalBytes / (1024 * 1024)).toFixed(1) + ' MB';
        }
      } else if (book.chapters && book.chapters.length > 1) {
        book.chapters.sort((a, b) => (a.title || '').localeCompare(b.title || '', undefined, { numeric: true, sensitivity: 'base' }))
          .forEach((ch, idx) => { ch.order = idx + 1; });
      }

      if (bookPdfFiles.length > 0 && !book.ebookFileId) {
        book.ebookFileId = bookPdfFiles[0].id;
      }

      // Determine format
      if (book.chapters.length > 0 && book.ebookFileId) {
        book.format = 'bundle';
      } else if (book.chapters.length > 0) {
        book.format = 'audiobook';
      } else if (book.ebookFileId) {
        book.format = 'ebook';
      }

      book.updatedAt = new Date().toISOString();
    }
  }

  // ---------------- AUTO-SYNC COMICS & MANGAS ----------------
  public syncComicsWithFolderStructure() {
    if (!this.data.comics) this.data.comics = [];
    const comics = this.data.comics;
    const files = this.data.files.filter(f => !f.isTrash);
    const folders = this.data.folders.filter(f => !f.isTrash);

    for (let comic of comics) {
      if (!comic.folderId) continue;

      const subFolders = folders.filter(f => f.parentId === comic.folderId);
      const subFolderIds = new Set(subFolders.map(sf => sf.id));

      const comicFiles = files.filter(f => 
        (f.parentId === comic.folderId || subFolderIds.has(f.parentId || '')) &&
        (f.type === 'comic' || f.type === 'ebook' || ['cbr', 'cbz', 'pdf', 'zip', 'epub'].includes(f.extension.toLowerCase()) || /\.(cbr|cbz|pdf|epub)$/i.test(f.name))
      );

      // Natural sort for issues
      comicFiles.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));

      const existingIssues = comic.issues || [];

      if (comicFiles.length > 0) {
        comic.issues = comicFiles.map((file, idx) => {
          const existing = existingIssues.find(i => i.fileId === file.id || i.title === file.name.replace(/\.[^/.]+$/, ""));
          return {
            id: existing?.id || 'issue-' + comic.id + '-' + file.id,
            title: existing?.title || file.name.replace(/\.[^/.]+$/, ""),
            issueNumber: existing?.issueNumber || (idx + 1),
            fileId: file.id,
            order: idx + 1,
            isCompleted: existing?.isCompleted || false,
            currentPage: existing?.currentPage || 0,
            lastReadAt: existing?.lastReadAt
          };
        });
      }

      comic.updatedAt = new Date().toISOString();
    }
  }

  // ---------------- AUTO-SYNC VIDEOS & FILMES ----------------
  public syncVideosWithFolderStructure() {
    if (!this.data.videos) this.data.videos = [];
    const videos = this.data.videos;
    const files = this.data.files.filter(f => !f.isTrash);

    for (let video of videos) {
      let changed = false;
      if (video.fileId) {
        const file = files.find(f => f.id === video.fileId);
        if (file) {
          if (!video.title) {
            video.title = file.name.replace(/\.[^/.]+$/, "");
            changed = true;
          }
          if (file.timestamps && file.timestamps.length > 0 && (!video.timestamps || video.timestamps.length === 0)) {
            video.timestamps = file.timestamps;
            changed = true;
          }
          if (file.subtitles && file.subtitles.length > 0 && (!video.subtitles || video.subtitles.length === 0)) {
            video.subtitles = file.subtitles;
            changed = true;
          }
        }
      } else if (video.folderId) {
        const videoFiles = files.filter(f => f.parentId === video.folderId && f.type === 'video');
        if (videoFiles.length > 0) {
          const primary = videoFiles[0];
          video.fileId = primary.id;
          if (primary.timestamps) video.timestamps = primary.timestamps;
          if (primary.subtitles) video.subtitles = primary.subtitles;
          changed = true;
        }
      }
      if (changed) {
        video.updatedAt = new Date().toISOString();
      }
    }
  }

  // ---------------- AUTO-SYNC VÍDEOS & MÍDIAS PESSOAIS ----------------
  public syncPersonalVideosWithFolderStructure() {
    if (!this.data.personalVideos) this.data.personalVideos = [];
    const videos = this.data.personalVideos;
    const files = this.data.files.filter(f => !f.isTrash);
    const imageExts = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif', 'heic', 'heif']);
    const videoExts = new Set(['mp4', 'mkv', 'webm', 'mov', 'avi', 'm4v', 'ts', 'flv', 'wmv']);
    const isImageFile = (f: DriveItem) =>
      f.type === 'image' ||
      (f.mimeType?.toLowerCase().startsWith('image/') ?? false) ||
      imageExts.has((f.extension || '').toLowerCase());
    const isVideoFile = (f: DriveItem) =>
      f.type === 'video' ||
      (f.mimeType?.toLowerCase().startsWith('video/') ?? false) ||
      videoExts.has((f.extension || '').toLowerCase());

    for (const video of videos) {
      if (video.coverImage && /^\/api\/files\/([^/]+)\/stream$/.test(video.coverImage)) {
        video.coverImage = video.coverImage.replace(/^\/api\/files\/([^/]+)\/stream$/, '/api/stream/$1');
      }

      if (video.fileId) {
        const file = files.find(f => f.id === video.fileId);
        if (file) {
          if (!video.title) video.title = file.name.replace(/\.[^/.]+$/, "");
          const isPhoto = isImageFile(file);
          if (!video.mediaType) {
            video.mediaType = isPhoto ? 'photo' : 'video';
          }
          if (isPhoto && (!video.coverImage || video.coverImage.includes('photo-1518709268805-4e9042af9f23'))) {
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
        const folderFiles = files.filter(f => f.parentId === video.folderId);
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
          if (!video.coverImage || video.coverImage.includes('photo-1518709268805-4e9042af9f23')) {
            video.coverImage = `/api/stream/${primary.id}`;
          }
        }
      }
      video.updatedAt = new Date().toISOString();
    }
  }

  // ---------------- AUTO-SYNC RECEITAS & CULINÁRIA ----------------
  public syncRecipesWithFolderStructure() {
    if (!this.data.recipes) this.data.recipes = [];
    const recipes = this.data.recipes;
    const files = this.data.files.filter(f => !f.isTrash);

    for (const recipe of recipes) {
      let changed = false;
      if (recipe.fileId) {
        const file = files.find(f => f.id === recipe.fileId);
        if (file) {
          if (!recipe.title) {
            recipe.title = file.name.replace(/\.[^/.]+$/, "");
            changed = true;
          }
          if (file.timestamps && file.timestamps.length > 0 && (!recipe.timestamps || recipe.timestamps.length === 0)) {
            recipe.timestamps = file.timestamps;
            changed = true;
          }
          if (file.subtitles && file.subtitles.length > 0 && (!recipe.subtitles || recipe.subtitles.length === 0)) {
            recipe.subtitles = file.subtitles;
            changed = true;
          }
        }
      } else if (recipe.folderId && !recipe.embedUrl && !recipe.videoUrl) {
        const videoFiles = files.filter(f => f.parentId === recipe.folderId && f.type === 'video');
        if (videoFiles.length > 0) {
          const primary = videoFiles[0];
          recipe.fileId = primary.id;
          if (primary.timestamps) recipe.timestamps = primary.timestamps;
          if (primary.subtitles) recipe.subtitles = primary.subtitles;
          changed = true;
        }
      }
      if (changed) {
        recipe.updatedAt = new Date().toISOString();
      }
    }
  }

  // ---------------- AUTO-SYNC SÉRIES & TV SHOWS ----------------
  public syncSeriesWithFolderStructure() {
    if (!this.data.series) this.data.series = [];
    const seriesList = this.data.series;
    const files = this.data.files.filter(f => !f.isTrash);
    const folders = this.data.folders.filter(f => !f.isTrash);

    for (let series of seriesList) {
      if (!series.folderId) continue;

      const subFolders = folders.filter(f => f.parentId === series.folderId);
      subFolders.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));

      const existingSeasons = series.seasons || [];

      if (subFolders.length > 0) {
        // Multi-season from subfolders
        series.seasons = subFolders.map((sub, sIdx) => {
          const seasonFiles = files.filter(f => f.parentId === sub.id && f.type === 'video');
          seasonFiles.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));

          const existingSeason = existingSeasons.find(s => s.id === sub.id || s.title === sub.name);
          const existingEpisodes = existingSeason?.episodes || [];

          const episodes: SeriesEpisode[] = seasonFiles.map((file, eIdx) => {
            const existingEp = existingEpisodes.find(e => e.fileId === file.id || e.title === file.name.replace(/\.[^/.]+$/, ""));
            return {
              id: existingEp?.id || 'ep-' + series.id + '-' + sub.id + '-' + file.id,
              title: existingEp?.title || file.name.replace(/\.[^/.]+$/, ""),
              episodeNumber: existingEp?.episodeNumber || (eIdx + 1),
              seasonNumber: sIdx + 1,
              duration: existingEp?.duration || '24:00',
              durationSeconds: existingEp?.durationSeconds || 1440,
              videoUrl: existingEp?.videoUrl,
              embedUrl: existingEp?.embedUrl,
              fileId: file.id,
              isCompleted: existingEp?.isCompleted || false,
              lastPositionSeconds: existingEp?.lastPositionSeconds || 0,
              description: existingEp?.description,
              timestamps: existingEp?.timestamps || file.timestamps || [],
              subtitles: existingEp?.subtitles || file.subtitles || []
            };
          });

          // Preserve remote / YouTube episodes that do not have fileId yet
          for (const ep of existingEpisodes) {
            if (!ep.fileId && !episodes.some(x => x.id === ep.id)) {
              episodes.push(ep);
            }
          }

          return {
            id: existingSeason?.id || sub.id,
            title: existingSeason?.title || sub.name,
            seasonNumber: sIdx + 1,
            episodes
          };
        });
      } else {
        // Single season directly inside folder
        const rootVideos = files.filter(f => f.parentId === series.folderId && f.type === 'video');
        rootVideos.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));

        const existingSeason = existingSeasons[0];
        const existingEpisodes = existingSeason?.episodes || [];

        const episodes: SeriesEpisode[] = rootVideos.map((file, eIdx) => {
          const existingEp = existingEpisodes.find(e => e.fileId === file.id || e.title === file.name.replace(/\.[^/.]+$/, ""));
          return {
            id: existingEp?.id || 'ep-' + series.id + '-' + file.id,
            title: existingEp?.title || file.name.replace(/\.[^/.]+$/, ""),
            episodeNumber: existingEp?.episodeNumber || (eIdx + 1),
            seasonNumber: 1,
            duration: existingEp?.duration || '24:00',
            durationSeconds: existingEp?.durationSeconds || 1440,
            videoUrl: existingEp?.videoUrl,
            embedUrl: existingEp?.embedUrl,
            fileId: file.id,
            isCompleted: existingEp?.isCompleted || false,
            lastPositionSeconds: existingEp?.lastPositionSeconds || 0,
            description: existingEp?.description,
            timestamps: existingEp?.timestamps || file.timestamps || [],
            subtitles: existingEp?.subtitles || file.subtitles || []
          };
        });

        // Preserve remote / YouTube episodes that do not have fileId yet
        for (const ep of existingEpisodes) {
          if (!ep.fileId && !episodes.some(x => x.id === ep.id)) {
            episodes.push(ep);
          }
        }

        series.seasons = [
          {
            id: existingSeason?.id || 'season-1-' + series.id,
            title: existingSeason?.title || 'Temporada 1',
            seasonNumber: 1,
            episodes
          }
        ];
      }

      series.updatedAt = new Date().toISOString();
    }
  }

  // ---------------- AUTO-SYNC MÚSICAS & PODCASTS ----------------
  public syncAudioShowsWithFolderStructure() {
    if (!this.data.audioShows) this.data.audioShows = [];
    const audioShows = this.data.audioShows;
    const files = this.data.files.filter(f => !f.isTrash);

    for (let show of audioShows) {
      if (!show.folderId) continue;

      // Only match files directly inside this show's dedicated folder
      const audioFiles = files.filter(f => 
        f.parentId === show.folderId &&
        (f.type === 'audio' || ['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac'].includes((f.extension || '').toLowerCase()))
      );

      audioFiles.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));

      const existingTracks = show.tracks || [];
      const updatedTracks = [...existingTracks];

      const isRssPodcast = show.showType === 'podcast' || !!show.feedUrl;

      // Match downloaded audio files to existing tracks
      for (const file of audioFiles) {
        const cleanFileName = file.name.replace(/\.[^/.]+$/, '').toLowerCase().trim();
        
        let track = updatedTracks.find(t => t.fileId === file.id);
        if (!track) {
          track = updatedTracks.find(t => {
            const cleanTrackTitle = (t.title || '').toLowerCase().trim();
            return cleanTrackTitle === cleanFileName || cleanTrackTitle.includes(cleanFileName) || cleanFileName.includes(cleanTrackTitle);
          });
        }

        if (track) {
          track.fileId = file.id;
          if ((!track.timestamps || track.timestamps.length === 0) && file.timestamps && file.timestamps.length > 0) {
            track.timestamps = file.timestamps;
          }
        } else if (!isRssPodcast) {
          // Only add new local files for music albums / manual playlists, NEVER for RSS podcasts
          updatedTracks.push({
            id: 'track-' + show.id + '-' + file.id,
            title: file.name.replace(/\.[^/.]+$/, ''),
            artist: show.artist || show.host || 'Artista',
            album: show.title,
            duration: '03:45',
            durationSeconds: 225,
            fileId: file.id,
            order: updatedTracks.length + 1,
            trackNumber: updatedTracks.length + 1,
            isCompleted: false,
            lastPositionSeconds: 0,
            timestamps: file.timestamps || []
          });
        }
      }

      show.tracks = updatedTracks;
      show.updatedAt = new Date().toISOString();
    }
  }

  // ---------------- AUTO-SYNC CONTEÚDO ADULTO ----------------
  public syncAdultVideosWithFolderStructure() {
    if (!this.data.adultVideos) this.data.adultVideos = [];
    const files = this.data.files.filter(f => !f.isTrash);
    const folders = this.data.folders.filter(f => !f.isTrash);
    const activeFileIds = new Set(files.map(f => f.id));
    const activeFolderIds = new Set(folders.map(f => f.id));

    // 1. Remove adultVideos whose associated file or folder was deleted / sent to trash
    this.data.adultVideos = this.data.adultVideos.filter(vid => {
      if (vid.fileId) {
        return activeFileIds.has(vid.fileId);
      }
      if (vid.folderId) {
        return activeFolderIds.has(vid.folderId);
      }
      return true;
    });

    // 2. Identify all distinct active source folders registered in Red Locker
    const registeredFolderIds = new Set<string>();
    for (const vid of this.data.adultVideos) {
      if (vid.folderId && activeFolderIds.has(vid.folderId)) {
        registeredFolderIds.add(vid.folderId);
      }
    }

    // 3. For each registered folder, ensure all video files are imported and mapped
    for (const folderId of registeredFolderIds) {
      const folder = folders.find(f => f.id === folderId);
      if (!folder) continue;

      // Collect all recursive subfolders of folderId
      const subFolderIds = new Set<string>();
      const queue = [folderId];
      while (queue.length > 0) {
        const currentId = queue.shift()!;
        const children = folders.filter(f => f.parentId === currentId);
        for (const child of children) {
          subFolderIds.add(child.id);
          queue.push(child.id);
        }
      }

      // Find all non-trash video files inside folder and subfolders
      const videoFiles = files.filter(f => 
        (f.parentId === folderId || subFolderIds.has(f.parentId || '')) &&
        (f.type === 'video' || ['mp4', 'mkv', 'webm', 'mov', 'avi', 'm4v', 'ts', 'flv', 'wmv'].includes(f.extension?.toLowerCase() || ''))
      );

      videoFiles.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));

      const defaultGenericCover = 'https://images.unsplash.com/photo-1518709268805-4e9042af9f23?w=800&auto=format&fit=crop&q=60';

      // Find a template AdultVideo from the same folder for folder-level metadata (category, studio)
      const templateVideo = this.data.adultVideos.find(v => 
        v.folderId === folderId || subFolderIds.has(v.folderId || '')
      );

      const defaultCategory = templateVideo?.category || 'Longas-Metragens';
      const defaultStudio = templateVideo?.studio;

      // Clean up any zombie entries without fileId if videoFiles exist
      if (videoFiles.length > 0) {
        const unlinkedEntries = this.data.adultVideos.filter(v => 
          (v.folderId === folderId || subFolderIds.has(v.folderId || '')) && (!v.fileId || !activeFileIds.has(v.fileId))
        );

        for (const unlinked of unlinkedEntries) {
          const unassignedFile = videoFiles.find(vf => !this.data.adultVideos.some(av => av.fileId === vf.id));
          if (unassignedFile) {
            unlinked.fileId = unassignedFile.id;
            unlinked.folderId = unassignedFile.parentId || folderId;
            unlinked.updatedAt = new Date().toISOString();
          } else {
            // Remove orphan duplicate entry
            this.data.adultVideos = this.data.adultVideos.filter(v => v.id !== unlinked.id);
          }
        }
      }

      for (let i = 0; i < videoFiles.length; i++) {
        const file = videoFiles[i];
        const existingVid = this.data.adultVideos.find(v => v.fileId === file.id);

        if (existingVid) {
          // Keep folderId synced if file was moved within subfolders
          if (file.parentId && existingVid.folderId !== file.parentId) {
            existingVid.folderId = file.parentId;
            existingVid.updatedAt = new Date().toISOString();
          }
        } else {
          // Automatically add newly detected video file to Red Locker with clean individual title and generic cover
          const cleanFileName = file.name.replace(/\.[^/.]+$/, "").replace(/^[🔞🔥🎬\s]+/, '').trim();
          const newVid: AdultVideo = {
            id: 'adult-vid-' + Date.now() + '-' + i + '-' + Math.random().toString(36).substring(2, 7),
            title: cleanFileName,
            description: folder.description || '',
            coverImage: defaultGenericCover,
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
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
          };
          this.data.adultVideos.push(newVid);
        }
      }
    }

    // 4. Deduplicate any adultVideos that share the exact same fileId
    const seenFileIds = new Set<string>();
    const deduplicatedVideos: AdultVideo[] = [];
    for (const vid of this.data.adultVideos) {
      if (vid.fileId) {
        if (seenFileIds.has(vid.fileId)) {
          const existingIdx = deduplicatedVideos.findIndex(v => v.fileId === vid.fileId);
          if (existingIdx >= 0) {
            const existing = deduplicatedVideos[existingIdx];
            // Prefer the entry with custom title (not raw filename), custom cover (not unsplash), or with performers
            const existingIsGeneric = (existing.coverImage?.includes('unsplash') || /^index-v\d+/i.test(existing.title) || !existing.performers);
            const currentIsGeneric = (vid.coverImage?.includes('unsplash') || /^index-v\d+/i.test(vid.title) || !vid.performers);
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
    this.data.adultVideos = deduplicatedVideos;
  }

  // ---------------- AUTO-SYNC ALL LIBRARIES ----------------
  public syncAllLibrariesWithFolderStructure() {
    this.syncCoursesWithFolderStructure();
    this.syncBooksWithFolderStructure();
    this.syncComicsWithFolderStructure();
    this.syncVideosWithFolderStructure();
    this.syncPersonalVideosWithFolderStructure();
    this.syncRecipesWithFolderStructure();
    this.syncSeriesWithFolderStructure();
    this.syncAudioShowsWithFolderStructure();
    this.syncAdultVideosWithFolderStructure();
  }

  // ---------------- FOLDERS CRUD ----------------
  public getFolders(parentId: string | null = null, includeTrash = false): FolderItem[] {
    return this.data.folders.filter(f => 
      f.parentId === parentId && (includeTrash ? true : !f.isTrash)
    );
  }

  public getAllFolders(): FolderItem[] {
    return this.data.folders;
  }

  public getFolderById(id: string): FolderItem | undefined {
    return this.data.folders.find(f => f.id === id);
  }

  public getFolderHierarchy(folderId: string | null): FolderItem[] {
    const chain: FolderItem[] = [];
    let currId = folderId;
    const visited = new Set<string>();
    while (currId && !visited.has(currId)) {
      visited.add(currId);
      const folder = this.data.folders.find(f => f.id === currId);
      if (!folder) break;
      chain.unshift(folder);
      currId = folder.parentId;
    }
    return chain;
  }

  public getFolderPathString(folderId: string | null): string {
    const chain = this.getFolderHierarchy(folderId);
    if (chain.length === 0) return 'Raiz';
    return chain.map(f => f.name).join(' / ');
  }

  public getFolderPathArray(folderId: string | null): string[] {
    const chain = this.getFolderHierarchy(folderId);
    return chain.map(f => f.name);
  }

  public ensureFolderPath(pathSegments: string[], defaultColor = '#0284c7'): string | null {
    if (!pathSegments || pathSegments.length === 0) return null;
    let currentParentId: string | null = null;

    for (const segment of pathSegments) {
      const trimmed = segment.trim();
      if (!trimmed || trimmed.toLowerCase() === 'raiz' || trimmed.toLowerCase() === 'root') {
        continue;
      }
      let existing = this.data.folders.find(f => 
        !f.isTrash && 
        f.parentId === currentParentId && 
        f.name.toLowerCase() === trimmed.toLowerCase()
      );

      if (!existing) {
        existing = this.createFolder(trimmed, currentParentId, defaultColor);
      }
      currentParentId = existing.id;
    }

    return currentParentId;
  }

  public buildTelegramCaption(file: {
    id?: string;
    name: string;
    size: number;
    parentId?: string | null;
    type?: string;
    mimeType?: string;
    tags?: string[];
  }): string {
    const folder = file.parentId ? this.getFolderById(file.parentId) : undefined;
    const folderName = folder ? folder.name : 'Raiz';
    const folderPath = this.getFolderPathString(file.parentId || null);
    const pathArray = this.getFolderPathArray(file.parentId || null);
    const parentFolder = folder?.parentId ? this.getFolderById(folder.parentId) : undefined;
    const mbSize = (file.size / (1024 * 1024)).toFixed(2);

    let caption = `📁 DriveGram File\n` +
      `📄 Nome: ${file.name}\n` +
      (file.id ? `🆔 Arquivo ID: ${file.id}\n` : '') +
      `📦 Tamanho: ${mbSize} MB (${file.size} B)\n` +
      (file.type ? `🎞️ Tipo: ${file.type}${file.mimeType ? ` | mime: ${file.mimeType}` : ''}\n` : '') +
      `📂 Caminho: ${folderPath}\n` +
      `🏷️ Pasta: ${folderName}\n` +
      (file.parentId ? `🔖 Pasta ID: ${file.parentId}\n` : '') +
      (parentFolder ? `🔗 Pasta Pai ID: ${parentFolder.id}\n` : '') +
      (file.tags && file.tags.length > 0 ? `🏷️ Tags: ${file.tags.join(', ')}\n` : '');

    const metaTag = `#drivegram_meta:${JSON.stringify({
      v: 2,
      fid: file.id || undefined,
      pid: file.parentId || null,
      path: pathArray,
      type: file.type || undefined
    })}`;

    if ((caption + metaTag).length <= 1020) {
      caption += metaTag;
    }

    return caption;
  }

  public buildTelegramFolderCaption(folderId: string): string {
    const folder = this.getFolderById(folderId);
    if (!folder) return '';
    const folderPath = this.getFolderPathString(folder.id);
    const pathArray = this.getFolderPathArray(folder.id);

    return `📁 DriveGram Folder\n` +
      `📁 Nome: ${folder.name}\n` +
      `🆔 Pasta ID: ${folder.id}\n` +
      `📂 Caminho: ${folderPath}\n` +
      (folder.parentId ? `🔗 Pasta Pai ID: ${folder.parentId}\n` : '') +
      (folder.color ? `🎨 Cor: ${folder.color}\n` : '') +
      `#drivegram_folder_meta:${JSON.stringify({
        id: folder.id,
        name: folder.name,
        parentId: folder.parentId,
        path: pathArray,
        color: folder.color
      })}`;
  }

  public createFolder(name: string, parentId: string | null = null, color?: string, description?: string): FolderItem {
    const newFolder: FolderItem = {
      id: 'folder-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7),
      name,
      description,
      parentId,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      color: color || '#1a73e8'
    };
    this.data.folders.push(newFolder);
    this.syncAllLibrariesWithFolderStructure();
    this.save(this.data);
    return newFolder;
  }

  public updateFolder(id: string, updates: Partial<FolderItem>): FolderItem | null {
    const idx = this.data.folders.findIndex(f => f.id === id);
    if (idx === -1) return null;
    const oldFolder = { ...this.data.folders[idx] };

    this.data.folders[idx] = {
      ...oldFolder,
      ...updates,
      updatedAt: new Date().toISOString()
    };

    if (updates.name && updates.name !== oldFolder.name) {
      const newName = updates.name.trim();
      if (this.data.courses) {
        for (const course of this.data.courses) {
          if (course.folderId === id) {
            course.title = newName;
            course.updatedAt = new Date().toISOString();
          }
        }
      }
      if (this.data.series) {
        for (const s of this.data.series) {
          if (s.folderId === id) {
            s.title = newName;
            s.updatedAt = new Date().toISOString();
          }
        }
      }
      if (this.data.books) {
        for (const b of this.data.books) {
          if (b.folderId === id) {
            b.title = newName;
            b.updatedAt = new Date().toISOString();
          }
        }
      }
      if (this.data.audioShows) {
        for (const a of this.data.audioShows) {
          if (a.folderId === id) {
            a.title = newName;
            a.updatedAt = new Date().toISOString();
          }
        }
      }
    }

    this.syncAllLibrariesWithFolderStructure();
    this.save(this.data);
    return this.data.folders[idx];
  }

  public deleteFolder(id: string, permanent = false): { success: boolean; deletedFiles: DriveItem[] } {
    const deletedFiles: DriveItem[] = [];

    if (permanent) {
      // Find all child files to remove
      const childFiles = this.data.files.filter(f => f.parentId === id);
      deletedFiles.push(...childFiles);
      this.data.files = this.data.files.filter(f => f.parentId !== id);
      this.data.folders = this.data.folders.filter(f => f.id !== id);
    } else {
      const now = new Date().toISOString();
      const folder = this.data.folders.find(f => f.id === id);
      if (folder) {
        folder.isTrash = true;
        folder.deletedAt = now;
      }
      // Also mark child files as trash
      this.data.files.forEach(f => {
        if (f.parentId === id) {
          f.isTrash = true;
          f.deletedAt = now;
        }
      });
    }

    this.syncAllLibrariesWithFolderStructure();
    this.save(this.data);
    return { success: true, deletedFiles };
  }

  // ---------------- FILES CRUD ----------------
  public getFiles(parentId: string | null = null, includeTrash = false): DriveItem[] {
    return this.data.files.filter(f => 
      f.parentId === parentId && (includeTrash ? true : !f.isTrash)
    );
  }

  public getAllFiles(): DriveItem[] {
    return this.data.files;
  }

  public createFile(item: Partial<DriveItem>, skipSave: boolean = false): DriveItem {
    const newFile: DriveItem = {
      id: item.id || 'file-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7),
      name: item.name || 'Sem nome',
      description: item.description,
      isFolder: false,
      parentId: item.parentId !== undefined ? item.parentId : null,
      size: item.size || 0,
      updatedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      type: item.type || 'other',
      extension: item.extension || '',
      mimeType: item.mimeType || 'application/octet-stream',
      isFavorite: !!item.isFavorite,
      telegramMeta: item.telegramMeta,
      tags: item.tags || [],
      timestamps: (item.timestamps || []).sort((a, b) => (a.seconds || 0) - (b.seconds || 0)),
      subtitles: item.subtitles || [],
      courseId: item.courseId,
      moduleId: item.moduleId,
      lessonId: item.lessonId
    };
    this.data.files.push(newFile);
    if (!skipSave) {
      this.syncAllLibrariesWithFolderStructure();
      this.save(this.data);
    }
    return newFile;
  }

  public updateFile(id: string, updates: Partial<DriveItem>): DriveItem | null {
    const idx = this.data.files.findIndex(f => f.id === id);
    if (idx === -1) return null;
    if (updates.timestamps) {
      updates.timestamps = [...updates.timestamps].sort((a, b) => (a.seconds || 0) - (b.seconds || 0));
    }

    const oldFile = { ...this.data.files[idx] };
    const newName = updates.name ? updates.name.trim() : oldFile.name;

    // Recalcular extensão e tipo se o nome mudou
    let newExt = oldFile.extension;
    let newType = oldFile.type;
    if (updates.name && updates.name !== oldFile.name) {
      const parsedExt = path.extname(newName).replace('.', '').toLowerCase();
      if (parsedExt) {
        newExt = parsedExt;
        if (['mp4', 'mkv', 'avi', 'mov', 'webm', 'm4v'].includes(newExt)) newType = 'video';
        else if (['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac'].includes(newExt)) newType = 'audio';
        else if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg'].includes(newExt)) newType = 'image';
        else if (['pdf'].includes(newExt)) newType = 'pdf';
        else if (['cbr', 'cbz', 'cbt', 'cb7'].includes(newExt)) newType = 'comic';
        else if (['epub', 'mobi', 'azw', 'azw3'].includes(newExt)) newType = 'ebook';
        else if (['zip', 'rar', '7z', 'tar', 'gz'].includes(newExt)) newType = 'archive';
      }
    }

    this.data.files[idx] = {
      ...oldFile,
      ...updates,
      name: newName,
      extension: newExt,
      type: newType,
      updatedAt: new Date().toISOString()
    };

    // Propagação bidirecional para todas as bibliotecas vinculadas
    if (updates.name && updates.name !== oldFile.name) {
      const cleanTitle = newName.replace(/\.[^/.]+$/, "");

      // 1. Cursos (Lessons)
      if (this.data.courses) {
        for (const course of this.data.courses) {
          let courseModified = false;
          if (course.modules) {
            for (const mod of course.modules) {
              if (mod.lessons) {
                for (const lesson of mod.lessons) {
                  if (lesson.fileId === id) {
                    lesson.title = cleanTitle;
                    courseModified = true;
                  }
                }
              }
            }
          }
          if (courseModified) course.updatedAt = new Date().toISOString();
        }
      }

      // 2. Séries (Episodes)
      if (this.data.series) {
        for (const show of this.data.series) {
          let showModified = false;
          if (show.seasons) {
            for (const season of show.seasons) {
              if (season.episodes) {
                for (const ep of season.episodes) {
                  if (ep.fileId === id) {
                    ep.title = cleanTitle;
                    showModified = true;
                  }
                }
              }
            }
          }
          if (showModified) show.updatedAt = new Date().toISOString();
        }
      }

      // 3. Filmes & Vídeos
      if (this.data.videos) {
        for (const v of this.data.videos) {
          if (v.fileId === id) {
            v.title = cleanTitle;
            v.updatedAt = new Date().toISOString();
          }
        }
      }

      // 4. Vídeos Pessoais
      if (this.data.personalVideos) {
        for (const pv of this.data.personalVideos) {
          if (pv.fileId === id) {
            pv.title = cleanTitle;
            pv.updatedAt = new Date().toISOString();
          }
        }
      }

      // 4b. Receitas & Culinária
      if (this.data.recipes) {
        for (const r of this.data.recipes) {
          if (r.fileId === id) {
            r.title = cleanTitle;
            r.updatedAt = new Date().toISOString();
          }
        }
      }

      // 5. Livros & Audiolivros
      if (this.data.books) {
        for (const b of this.data.books) {
          let bookModified = false;
          if (b.ebookFileId === id) {
            b.title = cleanTitle;
            bookModified = true;
          }
          if (b.chapters) {
            for (const ch of b.chapters) {
              if (ch.fileId === id) {
                ch.title = cleanTitle;
                bookModified = true;
              }
            }
          }
          if (bookModified) b.updatedAt = new Date().toISOString();
        }
      }

      // 6. Quadrinhos (HQs & Mangás)
      if (this.data.comics) {
        for (const c of this.data.comics) {
          let comicModified = false;
          if (c.issues) {
            for (const issue of c.issues) {
              if (issue.fileId === id) {
                issue.title = cleanTitle;
                comicModified = true;
              }
            }
          }
          if (comicModified) c.updatedAt = new Date().toISOString();
        }
      }

      // 7. Músicas & Podcasts
      if (this.data.audioShows) {
        for (const show of this.data.audioShows) {
          let showModified = false;
          if (show.tracks) {
            for (const tr of show.tracks) {
              if (tr.fileId === id) {
                tr.title = cleanTitle;
                showModified = true;
              }
            }
          }
          if (showModified) show.updatedAt = new Date().toISOString();
        }
      }

      // 8. Cofre Adulto
      if (this.data.adultVideos) {
        for (const av of this.data.adultVideos) {
          if (av.fileId === id) {
            av.title = cleanTitle;
            av.updatedAt = new Date().toISOString();
          }
        }
      }
    }

    this.syncAllLibrariesWithFolderStructure();
    this.save(this.data);
    return this.data.files[idx];
  }

  public repairOrphanFolders(): {
    repairedFolders: number;
    cleanedEmptyFolders: number;
    details: string[];
  } {
    let repairedFolders = 0;
    let cleanedEmptyFolders = 0;
    const details: string[] = [];

    const isOrphanPattern = (name: string) => /^folder-\d+-[a-z0-9]+$/i.test(name.trim());

    // 1. Procurar pastas com nome que é ID gerado por reconciliação desconfigurada
    const targetFolders = this.data.folders.filter(f => !f.isTrash && isOrphanPattern(f.name));

    for (const folder of targetFolders) {
      const filesInFolder = this.data.files.filter(f => !f.isTrash && f.parentId === folder.id);

      // A. Verificar se o nome ou ID da pasta corresponde a algum módulo em algum curso
      let matchedModule: { course: Course; module: CourseModule } | null = null;
      if (this.data.courses) {
        for (const course of this.data.courses) {
          if (course.modules) {
            for (const mod of course.modules) {
              if (mod.id === folder.name || mod.id === folder.id) {
                matchedModule = { course, module: mod };
                break;
              }
            }
          }
          if (matchedModule) break;
        }
      }

      if (matchedModule) {
        folder.name = matchedModule.module.title;
        if (matchedModule.course.folderId) {
          folder.parentId = matchedModule.course.folderId;
        }
        repairedFolders++;
        details.push(`Pasta '${folder.id}' renomeada para '${folder.name}' e aninhada ao curso '${matchedModule.course.title}'`);
        continue;
      }

      // B. Verificar se arquivos dentro da pasta apontam para um módulo ou curso específico
      if (filesInFolder.length > 0) {
        let detectedCourseName: string | null = null;
        let detectedModuleName: string | null = null;
        let detectedCourseFolderId: string | null = null;

        for (const file of filesInFolder) {
          if (this.data.courses) {
            for (const course of this.data.courses) {
              for (const mod of (course.modules || [])) {
                if (mod.lessons?.some(l => l.fileId === file.id)) {
                  detectedCourseName = course.title;
                  detectedModuleName = mod.title;
                  detectedCourseFolderId = course.folderId || null;
                  break;
                }
              }
              if (detectedModuleName) break;
            }
          }
          if (detectedModuleName) break;
        }

        if (detectedModuleName) {
          folder.name = detectedModuleName;
          if (detectedCourseFolderId) {
            folder.parentId = detectedCourseFolderId;
          }
          repairedFolders++;
          details.push(`Pasta '${folder.id}' renomeada para '${folder.name}' (Módulo de '${detectedCourseName}')`);
          continue;
        }

        // C. Organizar em pasta consolidada de recuperados
        let recoveredRoot = this.data.folders.find(f => !f.isTrash && f.name === '📥 Recuperados do Telegram');
        if (!recoveredRoot) {
          recoveredRoot = this.createFolder('📥 Recuperados do Telegram', null, '#0284c7');
        }
        folder.parentId = recoveredRoot.id;
        folder.name = `Lote ${folder.name.substring(7, 19)}`;
        repairedFolders++;
        details.push(`Pasta '${folder.id}' aninhada em '${recoveredRoot.name}'`);
      } else {
        // D. Pasta vazia com nome de ID: remove com segurança
        this.data.folders = this.data.folders.filter(f => f.id !== folder.id);
        cleanedEmptyFolders++;
        details.push(`Pasta vazia '${folder.id}' removida com segurança`);
      }
    }

    if (repairedFolders > 0 || cleanedEmptyFolders > 0) {
      this.syncAllLibrariesWithFolderStructure();
      this.save(this.data);
    }

    return { repairedFolders, cleanedEmptyFolders, details };
  }

  public deleteFile(id: string, permanent = false): { success: boolean; deletedFile?: DriveItem } {
    const file = this.data.files.find(f => f.id === id);
    if (!file) return { success: false };

    if (permanent) {
      this.data.files = this.data.files.filter(f => f.id !== id);
      if (!this.data.settings.deletedFileIds) this.data.settings.deletedFileIds = [];
      if (!this.data.settings.deletedFileIds.includes(id)) {
        this.data.settings.deletedFileIds.push(id);
      }
      this.syncAllLibrariesWithFolderStructure();
      this.save(this.data);
      return { success: true, deletedFile: file };
    } else {
      file.isTrash = true;
      file.deletedAt = new Date().toISOString();
      this.syncAllLibrariesWithFolderStructure();
      this.save(this.data);
      return { success: true };
    }
  }

  public restoreItem(id: string, isFolder: boolean): boolean {
    if (isFolder) {
      const folder = this.data.folders.find(f => f.id === id);
      if (folder) {
        folder.isTrash = false;
        folder.deletedAt = undefined;
        this.data.files.forEach(f => {
          if (f.parentId === id) {
            f.isTrash = false;
            f.deletedAt = undefined;
          }
        });
      }
    } else {
      const file = this.data.files.find(f => f.id === id);
      if (file) {
        file.isTrash = false;
        file.deletedAt = undefined;
      }
    }
    this.syncAllLibrariesWithFolderStructure();
    this.save(this.data);
    return true;
  }

  public emptyTrash(): DriveItem[] {
    const trashFiles = this.data.files.filter(f => f.isTrash);
    if (!this.data.settings.deletedFileIds) this.data.settings.deletedFileIds = [];
    trashFiles.forEach(f => {
      if (!this.data.settings.deletedFileIds!.includes(f.id)) {
        this.data.settings.deletedFileIds!.push(f.id);
      }
    });
    this.data.files = this.data.files.filter(f => !f.isTrash);
    this.data.folders = this.data.folders.filter(f => !f.isTrash);
    this.syncAllLibrariesWithFolderStructure();
    this.save(this.data);
    return trashFiles;
  }

  public purgeExpiredTrash(days = 30): DriveItem[] {
    const now = Date.now();
    const maxAgeMs = days * 24 * 60 * 60 * 1000;

    const expiredFiles: DriveItem[] = [];

    this.data.files = this.data.files.filter(f => {
      if (f.isTrash && f.deletedAt) {
        const deletedTime = new Date(f.deletedAt).getTime();
        if (now - deletedTime >= maxAgeMs) {
          expiredFiles.push(f);
          return false; // Remove
        }
      }
      return true; // Keep
    });

    this.data.folders = this.data.folders.filter(f => {
      if (f.isTrash && f.deletedAt) {
        const deletedTime = new Date(f.deletedAt).getTime();
        if (now - deletedTime >= maxAgeMs) {
          return false; // Remove
        }
      }
      return true; // Keep
    });

    if (expiredFiles.length > 0) {
      this.syncAllLibrariesWithFolderStructure();
      this.save(this.data);
    }

    return expiredFiles;
  }

  // ---------------- DUPLICATE DETECTION ----------------
  public findDuplicates(parentId: string | null = null): Array<{
    id: string;
    original: DriveItem;
    duplicates: DriveItem[];
    reason: string;
    totalWastedBytes: number;
  }> {
    const files = this.data.files.filter(f => !f.isTrash && (parentId === undefined || parentId === null ? true : f.parentId === parentId));
    
    // Group by (parentId + size) when size > 0
    const sizeGroups = new Map<string, DriveItem[]>();

    for (const file of files) {
      if (file.size <= 0) continue;
      const key = `${file.parentId || 'root'}__${file.size}`;
      const list = sizeGroups.get(key) || [];
      list.push(file);
      sizeGroups.set(key, list);
    }

    const duplicateGroups: Array<{
      id: string;
      original: DriveItem;
      duplicates: DriveItem[];
      reason: string;
      totalWastedBytes: number;
    }> = [];

    sizeGroups.forEach((groupFiles, key) => {
      if (groupFiles.length > 1) {
        // Sort oldest first as original
        const sorted = [...groupFiles].sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
        const original = sorted[0];
        const duplicates = sorted.slice(1);

        const allSameName = duplicates.every(d => d.name === original.name);
        const reason = allSameName 
          ? 'Nome e tamanho em bytes idênticos'
          : `Mesmo tamanho exato (${(original.size / (1024 * 1024)).toFixed(2)} MB) e duração compatível`;

        duplicateGroups.push({
          id: 'dup-' + key,
          original,
          duplicates,
          reason,
          totalWastedBytes: original.size * duplicates.length
        });
      }
    });

    return duplicateGroups;
  }

  public checkDuplicate(name: string, size: number, parentId: string | null = null): { isDuplicate: boolean; existingFile?: DriveItem; reason?: string } {
    const files = this.data.files.filter(f => !f.isTrash && f.parentId === parentId);
    
    // 1. Exact name and size
    const exact = files.find(f => f.name.toLowerCase() === name.toLowerCase() && f.size === size);
    if (exact) {
      return {
        isDuplicate: true,
        existingFile: exact,
        reason: `Arquivo idêntico "${exact.name}" (${(size / (1024 * 1024)).toFixed(2)} MB) já existe nesta pasta.`
      };
    }

    // 2. Same size and similar name (e.g. video.mp4 vs video (1).mp4)
    const sameSize = files.find(f => f.size > 0 && f.size === size);
    if (sameSize) {
      return {
        isDuplicate: true,
        existingFile: sameSize,
        reason: `Arquivo com tamanho idêntico "${sameSize.name}" (${(size / (1024 * 1024)).toFixed(2)} MB) já existe nesta pasta.`
      };
    }

    return { isDuplicate: false };
  }

  // ---------------- COURSES CRUD ----------------
  public getCourses(): Course[] {
    this.syncCoursesWithFolderStructure();
    return this.data.courses;
  }

  public getCourseById(id: string): Course | null {
    this.syncCoursesWithFolderStructure();
    return this.data.courses.find(c => c.id === id) || null;
  }

  public saveCourse(courseData: Partial<Course> & { title: string }): Course {
    const id = courseData.id || 'course-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7);
    const existingIdx = this.data.courses.findIndex(c => c.id === id);

    // Ensure all lessons' timestamps are sorted sequentially
    const sanitizedModules = (courseData.modules || []).map(mod => ({
      ...mod,
      lessons: (mod.lessons || []).map(l => ({
        ...l,
        timestamps: (l.timestamps || []).sort((a: any, b: any) => (a.seconds || 0) - (b.seconds || 0))
      }))
    }));

    const course: Course = {
      id,
      title: courseData.title,
      description: courseData.description || '',
      instructor: courseData.instructor,
      folderId: courseData.folderId,
      coverImage: courseData.coverImage,
      category: courseData.category || 'Geral',
      modules: sanitizedModules,
      createdAt: courseData.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    if (existingIdx >= 0) {
      const oldCourse = this.data.courses[existingIdx];
      // Check for removed modules
      if (oldCourse.modules && course.modules && course.folderId) {
        const newModIds = new Set(course.modules.map(m => m.id));
        for (const oldMod of oldCourse.modules) {
          if (!newModIds.has(oldMod.id)) {
            // Module was removed, delete its matching subfolder
            this.data.folders = this.data.folders.filter(f => f.id !== oldMod.id);
          }
        }
      }

      this.data.courses[existingIdx] = course;
    } else {
      this.data.courses.push(course);
    }

    // Sincronizar nome da pasta raiz se alterado
    if (course.folderId && course.title) {
      const folder = this.data.folders.find(f => f.id === course.folderId);
      if (folder && folder.name !== course.title) {
        folder.name = course.title;
        folder.updatedAt = new Date().toISOString();
      }
    }

    // Sincronizar lições e módulos com os arquivos e pastas do drive
    if (sanitizedModules) {
      for (const mod of sanitizedModules) {
        if (mod.id) {
          const modFolder = this.data.folders.find(f => f.id === mod.id);
          if (modFolder && modFolder.name !== mod.title) {
            modFolder.name = mod.title;
            modFolder.updatedAt = new Date().toISOString();
          }
        }
        for (const lesson of (mod.lessons || [])) {
          if (lesson.fileId && lesson.title) {
            const file = this.data.files.find(f => f.id === lesson.fileId);
            if (file) {
              const ext = file.extension ? `.${file.extension}` : '';
              const expectedName = `${lesson.title}${ext}`;
              if (file.name !== expectedName) {
                file.name = expectedName;
                file.updatedAt = new Date().toISOString();
              }
            }
          }
        }
      }
    }

    this.syncCoursesWithFolderStructure();
    this.save(this.data);
    return course;
  }

  public deleteCourse(id: string): boolean {
    this.data.courses = this.data.courses.filter(c => c.id !== id);
    this.save(this.data);
    return true;
  }

  // ---------------- BOOKS & AUDIOBOOKS CRUD ----------------
  public getBooks(): Book[] {
    this.syncBooksWithFolderStructure();
    const books = this.data.books || [];
    for (const b of books) {
      if (b.chapters && b.chapters.length > 1) {
        b.chapters.sort((a, b) => (a.title || '').localeCompare(b.title || '', undefined, { numeric: true, sensitivity: 'base' }));
      }
      if (b.chapters && b.chapters.length > 0) {
        const totalSec = b.chapters.reduce((acc, c) => acc + parseDurationStringToSeconds(c.duration), 0);
        if (totalSec > 0 && (!b.totalDuration || b.totalDuration === '00:00' || b.totalDuration === '20:00' || b.totalDuration === '25:00')) {
          b.totalDuration = formatTotalBookDuration(totalSec);
        }
      }
    }
    return books;
  }

  public getBookById(id: string): Book | null {
    this.syncBooksWithFolderStructure();
    const book = (this.data.books || []).find(b => b.id === id) || null;
    if (book && book.chapters && book.chapters.length > 1) {
      book.chapters.sort((a, b) => (a.title || '').localeCompare(b.title || '', undefined, { numeric: true, sensitivity: 'base' }));
    }
    if (book && book.chapters && book.chapters.length > 0) {
      const totalSec = book.chapters.reduce((acc, c) => acc + parseDurationStringToSeconds(c.duration), 0);
      if (totalSec > 0 && (!book.totalDuration || book.totalDuration === '00:00' || book.totalDuration === '20:00' || book.totalDuration === '25:00')) {
        book.totalDuration = formatTotalBookDuration(totalSec);
      }
    }
    return book;
  }

  public saveBook(book: Book): Book {
    if (!this.data.books) this.data.books = [];
    // Ensure all chapters' timestamps are sorted sequentially
    let sanitizedChapters = (book.chapters || []).map(ch => ({
      ...ch,
      timestamps: (ch.timestamps || []).sort((a: any, b: any) => (a.seconds || 0) - (b.seconds || 0))
    }));
    if (sanitizedChapters.length > 1) {
      sanitizedChapters.sort((a, b) => (a.title || '').localeCompare(b.title || '', undefined, { numeric: true, sensitivity: 'base' }));
      sanitizedChapters.forEach((ch, idx) => {
        ch.order = idx + 1;
      });
    }
    book.chapters = sanitizedChapters;

    if (sanitizedChapters.length > 0) {
      const totalSec = sanitizedChapters.reduce((acc, c) => acc + parseDurationStringToSeconds(c.duration), 0);
      if (totalSec > 0) {
        book.totalDuration = formatTotalBookDuration(totalSec);
      }
    }

    const idx = this.data.books.findIndex(b => b.id === book.id);
    if (idx >= 0) {
      this.data.books[idx] = {
        ...book,
        updatedAt: new Date().toISOString()
      };
    } else {
      this.data.books.push({
        ...book,
        createdAt: book.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString()
      });
    }

    // Sincronizar nome da pasta se alterado
    if (book.folderId && book.title) {
      const folder = this.data.folders.find(f => f.id === book.folderId);
      if (folder && folder.name !== book.title) {
        folder.name = book.title;
        folder.updatedAt = new Date().toISOString();
      }
    }
    // Sincronizar nome do arquivo de ebook
    if (book.ebookFileId && book.title) {
      const ebookFile = this.data.files.find(f => f.id === book.ebookFileId);
      if (ebookFile) {
        const ext = ebookFile.extension ? `.${ebookFile.extension}` : '';
        const expectedName = `${book.title}${ext}`;
        if (ebookFile.name !== expectedName) {
          ebookFile.name = expectedName;
          ebookFile.updatedAt = new Date().toISOString();
        }
      }
    }
    // Sincronizar capítulos com arquivos
    if (book.chapters) {
      for (const ch of book.chapters) {
        if (ch.fileId && ch.title) {
          const file = this.data.files.find(f => f.id === ch.fileId);
          if (file) {
            const ext = file.extension ? `.${file.extension}` : '';
            const expectedName = `${ch.title}${ext}`;
            if (file.name !== expectedName) {
              file.name = expectedName;
              file.updatedAt = new Date().toISOString();
            }
          }
        }
      }
    }

    this.syncBooksWithFolderStructure();
    this.save(this.data);
    return book;
  }

  public deleteBook(id: string): boolean {
    if (!this.data.books) return false;
    this.data.books = this.data.books.filter(b => b.id !== id);
    this.save(this.data);
    return true;
  }

  public getBookSagas(): BookSagaGroup[] {
    const books = this.getBooks();
    const map = new Map<string, Book[]>();

    for (const b of books) {
      if (b.saga && b.saga.trim() && b.saga.trim() !== 'N/A') {
        const key = b.saga.trim();
        if (!map.has(key)) {
          map.set(key, []);
        }
        map.get(key)!.push(b);
      }
    }

    const covers = this.getBookSagaCovers();
    const sagas: BookSagaGroup[] = [];

    for (const [name, sBooks] of map.entries()) {
      const sorted = [...sBooks].sort((a, b) => {
        if (a.sagaOrder !== undefined && b.sagaOrder !== undefined) {
          return a.sagaOrder - b.sagaOrder;
        }
        if (a.sagaOrder !== undefined) return -1;
        if (b.sagaOrder !== undefined) return 1;
        return (a.title || '').localeCompare(b.title || '', undefined, { numeric: true, sensitivity: 'base' });
      });

      const authorsSet = new Set<string>();
      let totalSeconds = 0;
      let totalChaptersCount = 0;
      sorted.forEach(b => {
        if (b.author && b.author.trim() && b.author !== 'Autor Desconhecido') {
          authorsSet.add(b.author.trim());
        }
        totalChaptersCount += (b.chapters?.length || 0);
        totalSeconds += getBookTotalSeconds(b);
      });

      const totalDurationText = totalSeconds > 0 
        ? formatTotalBookDuration(totalSeconds) 
        : (totalChaptersCount > 0 ? `${totalChaptersCount} capítulos` : undefined);

      sagas.push({
        name,
        coverImage: covers[name] || sorted[0]?.coverImage,
        bookCount: sorted.length,
        completedCount: sorted.filter(b => b.isCompleted || (b.chapters && b.chapters.length > 0 && b.chapters.every(c => c.isCompleted))).length,
        totalDuration: totalDurationText || undefined,
        totalDurationSeconds: totalSeconds,
        authors: Array.from(authorsSet),
        books: sorted
      });
    }

    sagas.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    return sagas;
  }

  public getBookSagaCovers(): Record<string, string> {
    return this.data.bookSagaCovers || {};
  }

  public setBookSagaCover(name: string, coverImage: string): void {
    if (!this.data.bookSagaCovers) {
      this.data.bookSagaCovers = {};
    }
    this.data.bookSagaCovers[name.trim()] = coverImage.trim();
    this.save(this.data);
  }

  // ---------------- BOOK CATEGORIES CRUD ----------------
  public getBookCategories(): string[] {
    if (!this.data.bookCategories || this.data.bookCategories.length === 0) {
      this.data.bookCategories = [
        'Desenvolvimento Pessoal',
        'Negócios & Carreira',
        'Ficção & Literatura',
        'Finanças & Investimentos',
        'Produtividade',
        'Tecnologia & Ciência',
        'Psicologia & Mente',
        'Biografia & História',
        'Fantasia & Sci-Fi'
      ];
      this.save(this.data);
    }
    return this.data.bookCategories;
  }

  public addBookCategory(category: string): string[] {
    const trimmed = category.trim();
    if (!trimmed) return this.getBookCategories();
    const categories = this.getBookCategories();
    if (!categories.includes(trimmed)) {
      categories.push(trimmed);
      this.data.bookCategories = categories;
      this.save(this.data);
    }
    return this.data.bookCategories;
  }

  public updateBookCategory(oldCategory: string, newCategory: string): string[] {
    const trimmedNew = newCategory.trim();
    if (!trimmedNew) return this.getBookCategories();
    const categories = this.getBookCategories();
    const idx = categories.indexOf(oldCategory);
    if (idx >= 0) {
      categories[idx] = trimmedNew;
      // Also update any books with this old category
      if (this.data.books) {
        this.data.books.forEach(b => {
          if (b.category === oldCategory) b.category = trimmedNew;
        });
      }
      this.data.bookCategories = categories;
      this.save(this.data);
    }
    return this.data.bookCategories;
  }

  public deleteBookCategory(category: string): string[] {
    const categories = this.getBookCategories();
    this.data.bookCategories = categories.filter(c => c !== category);
    this.save(this.data);
    return this.data.bookCategories;
  }

  // ---------------- COMICS & MANGAS CRUD ----------------
  public getComics(): ComicBook[] {
    this.syncComicsWithFolderStructure();
    return this.data.comics;
  }

  public getComicById(id: string): ComicBook | null {
    this.syncComicsWithFolderStructure();
    return this.data.comics.find(c => c.id === id) || null;
  }

  public saveComic(comic: ComicBook): ComicBook {
    if (!this.data.comics) this.data.comics = [];
    const idx = this.data.comics.findIndex(c => c.id === comic.id);
    comic.updatedAt = new Date().toISOString();
    if (idx >= 0) {
      this.data.comics[idx] = comic;
    } else {
      comic.createdAt = new Date().toISOString();
      this.data.comics.push(comic);
    }
    this.syncComicsWithFolderStructure();
    this.save(this.data);
    return comic;
  }

  public deleteComic(id: string): boolean {
    if (!this.data.comics) return false;
    const initialLen = this.data.comics.length;
    this.data.comics = this.data.comics.filter(c => c.id !== id);
    if (this.data.comics.length !== initialLen) {
      this.save(this.data);
      return true;
    }
    return false;
  }

  public getComicCategories(): string[] {
    if (!this.data.comicCategories || this.data.comicCategories.length === 0) {
      this.data.comicCategories = [
        'Super-Heróis',
        'Mangá (Shonen)',
        'Mangá (Seinen)',
        'Graphic Novels',
        'Ficção Científica',
        'Fantasia & Aventura',
        'Terror & Suspense',
        'Quadrinhos Clássicos',
        'Indie & Autoral'
      ];
      this.save(this.data);
    }
    return this.data.comicCategories;
  }

  public addComicCategory(category: string): string[] {
    const trimmed = category.trim();
    if (!trimmed) return this.getComicCategories();
    const categories = this.getComicCategories();
    if (!categories.includes(trimmed)) {
      categories.push(trimmed);
      this.data.comicCategories = categories;
      this.save(this.data);
    }
    return this.data.comicCategories;
  }

  public updateComicCategory(oldCategory: string, newCategory: string): string[] {
    const trimmedNew = newCategory.trim();
    if (!trimmedNew) return this.getComicCategories();
    const categories = this.getComicCategories();
    const idx = categories.indexOf(oldCategory);
    if (idx >= 0) {
      categories[idx] = trimmedNew;
      if (this.data.comics) {
        this.data.comics.forEach(c => {
          if (c.category === oldCategory) c.category = trimmedNew;
        });
      }
      this.data.comicCategories = categories;
      this.save(this.data);
    }
    return this.data.comicCategories;
  }

  public deleteComicCategory(category: string): string[] {
    const categories = this.getComicCategories();
    this.data.comicCategories = categories.filter(c => c !== category);
    this.save(this.data);
    return this.data.comicCategories;
  }

  // ---------------- VIDEOS & FILMES CRUD ----------------
  public getVideos(): MovieVideo[] {
    this.syncVideosWithFolderStructure();
    return this.data.videos || [];
  }

  public getVideoById(id: string): MovieVideo | undefined {
    this.syncVideosWithFolderStructure();
    return (this.data.videos || []).find(v => v.id === id);
  }

  public saveVideo(videoData: Partial<MovieVideo> & { title: string }, skipSave: boolean = false): MovieVideo {
    if (!this.data.videos) this.data.videos = [];
    const id = videoData.id || 'vid-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7);
    const existingIdx = this.data.videos.findIndex(v => v.id === id);

    const video: MovieVideo = {
      id,
      title: videoData.title,
      titlePt: videoData.titlePt,
      description: videoData.description || '',
      duration: videoData.duration || '1h 30m',
      durationSeconds: videoData.durationSeconds,
      resolution: videoData.resolution || '1080p',
      category: videoData.category || 'Filmes',
      genre: videoData.genre,
      year: videoData.year,
      director: videoData.director,
      coverImage: videoData.coverImage,
      fileId: videoData.fileId,
      folderId: videoData.folderId,
      timestamps: (videoData.timestamps || []).sort((a: any, b: any) => (a.seconds || 0) - (b.seconds || 0)),
      subtitles: videoData.subtitles || [],
      lastPositionSeconds: videoData.lastPositionSeconds || 0,
      isCompleted: videoData.isCompleted || false,
      rating: videoData.rating,
      imdbId: videoData.imdbId,
      imdbRating: videoData.imdbRating,
      actors: videoData.actors,
      rated: videoData.rated,
      runtime: videoData.runtime,
      awards: videoData.awards,
      writer: videoData.writer,
      metascore: videoData.metascore,
      country: videoData.country,
      saga: videoData.saga?.trim() || undefined,
      sagaOrder: typeof videoData.sagaOrder === 'number' && !isNaN(videoData.sagaOrder) 
        ? videoData.sagaOrder 
        : (videoData.sagaOrder ? Number(videoData.sagaOrder) || undefined : undefined),
      createdAt: videoData.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    if (existingIdx >= 0) {
      this.data.videos[existingIdx] = video;
    } else {
      this.data.videos.push(video);
    }

    if (video.fileId && video.title) {
      const file = this.data.files.find(f => f.id === video.fileId);
      if (file) {
        const ext = file.extension ? `.${file.extension}` : '';
        const expectedName = `${video.title}${ext}`;
        if (file.name !== expectedName) {
          file.name = expectedName;
          file.updatedAt = new Date().toISOString();
        }
      }
    }

    if (!skipSave) {
      this.syncVideosWithFolderStructure();
      this.save(this.data);
    }
    return video;
  }

  public getMovieSagas(): MovieSagaGroup[] {
    const videos = this.getVideos();
    const map = new Map<string, MovieVideo[]>();

    for (const v of videos) {
      if (v.saga && v.saga.trim()) {
        const key = v.saga.trim();
        if (!map.has(key)) {
          map.set(key, []);
        }
        map.get(key)!.push(v);
      }
    }

    const sagas: MovieSagaGroup[] = [];
    for (const [name, movies] of map.entries()) {
      movies.sort((a, b) => {
        if (a.sagaOrder !== undefined && b.sagaOrder !== undefined) {
          return a.sagaOrder - b.sagaOrder;
        }
        if (a.sagaOrder !== undefined) return -1;
        if (b.sagaOrder !== undefined) return 1;
        return (Number(a.year) || 0) - (Number(b.year) || 0);
      });

      const movieCount = movies.length;
      const completedCount = movies.filter(m => m.isCompleted).length;
      const totalDurationSeconds = movies.reduce((acc, m) => acc + (m.durationSeconds || 5400), 0);
      const customCover = this.data.sagaCovers?.[name];
      const coverImage = customCover || movies.find(m => m.coverImage)?.coverImage;

      sagas.push({
        name,
        coverImage,
        movieCount,
        completedCount,
        totalDurationSeconds,
        movies
      });
    }

    sagas.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    return sagas;
  }

  public getSagaCovers(): Record<string, string> {
    return this.data.sagaCovers || {};
  }

  public setSagaCover(name: string, coverImage: string): void {
    if (!this.data.sagaCovers) {
      this.data.sagaCovers = {};
    }
    this.data.sagaCovers[name.trim()] = coverImage.trim();
    this.save(this.data);
  }

  public deleteVideo(id: string): boolean {
    if (!this.data.videos) return false;
    const initialLen = this.data.videos.length;
    this.data.videos = this.data.videos.filter(v => v.id !== id);
    if (this.data.videos.length !== initialLen) {
      this.save(this.data);
      return true;
    }
    return false;
  }

  public getVideoCategories(): string[] {
    return this.data.videoCategories || initialDemoData.videoCategories;
  }

  public addVideoCategory(category: string): string[] {
    const trimmed = category.trim();
    if (!trimmed) return this.getVideoCategories();
    const categories = this.getVideoCategories();
    if (!categories.includes(trimmed)) {
      categories.push(trimmed);
      this.data.videoCategories = categories;
      this.save(this.data);
    }
    return this.data.videoCategories;
  }

  public updateVideoCategory(oldCategory: string, newCategory: string): string[] {
    const trimmedNew = newCategory.trim();
    if (!trimmedNew) return this.getVideoCategories();
    const categories = this.getVideoCategories();
    const idx = categories.indexOf(oldCategory);
    if (idx >= 0) {
      categories[idx] = trimmedNew;
      if (this.data.videos) {
        this.data.videos.forEach(v => {
          if (v.category === oldCategory) v.category = trimmedNew;
        });
      }
      this.data.videoCategories = categories;
      this.save(this.data);
    }
    return this.data.videoCategories;
  }

  public deleteVideoCategory(category: string): string[] {
    const categories = this.getVideoCategories();
    this.data.videoCategories = categories.filter(c => c !== category);
    this.save(this.data);
    return this.data.videoCategories;
  }

  // ---------------- VÍDEOS & MÍDIAS PESSOAIS CRUD ----------------
  public getPersonalVideos(): PersonalVideo[] {
    return this.data.personalVideos || [];
  }

  public getPersonalVideoById(id: string): PersonalVideo | undefined {
    return (this.data.personalVideos || []).find(v => v.id === id);
  }

  public savePersonalVideo(videoData: Partial<PersonalVideo> & { title: string }, skipSave: boolean = false): PersonalVideo {
    if (!this.data.personalVideos) this.data.personalVideos = [];
    const id = videoData.id || 'pvid-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7);
    const existingIdx = this.data.personalVideos.findIndex(v => v.id === id);

    const linkedFile = videoData.fileId ? this.data.files.find(f => f.id === videoData.fileId) : undefined;
    const imageExts = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif', 'heic', 'heif']);
    const inferredMediaType: 'video' | 'photo' =
      videoData.mediaType ||
      (linkedFile && (linkedFile.type === 'image' || imageExts.has((linkedFile.extension || '').toLowerCase())) ? 'photo' : 'video');

    let normalizedCover = videoData.coverImage ? videoData.coverImage.trim() : '';
    if (/^\/api\/files\/([^/]+)\/stream$/.test(normalizedCover)) {
      normalizedCover = normalizedCover.replace(/^\/api\/files\/([^/]+)\/stream$/, '/api/stream/$1');
    }
    if (inferredMediaType === 'photo' && videoData.fileId && (!normalizedCover || normalizedCover.includes('photo-1518709268805-4e9042af9f23'))) {
      normalizedCover = `/api/stream/${videoData.fileId}`;
    }

    const video: PersonalVideo = {
      id,
      title: videoData.title,
      mediaType: inferredMediaType,
      description: videoData.description || '',
      date: videoData.date,
      location: videoData.location,
      people: videoData.people,
      category: videoData.category || 'Memórias & Momentos',
      tags: videoData.tags || [],
      duration: inferredMediaType === 'photo' ? '' : (videoData.duration || '00:00'),
      durationSeconds: videoData.durationSeconds,
      resolution: videoData.resolution || (inferredMediaType === 'photo' ? '' : '1080p'),
      coverImage: normalizedCover,
      fileId: videoData.fileId,
      folderId: videoData.folderId,
      timestamps: (videoData.timestamps || []).sort((a: any, b: any) => (a.seconds || 0) - (b.seconds || 0)),
      subtitles: videoData.subtitles || [],
      lastPositionSeconds: videoData.lastPositionSeconds || 0,
      isCompleted: videoData.isCompleted || false,
      isFavorite: videoData.isFavorite || false,
      createdAt: videoData.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    if (existingIdx >= 0) {
      this.data.personalVideos[existingIdx] = video;
    } else {
      this.data.personalVideos.push(video);
    }

    if (video.fileId && video.title) {
      const file = this.data.files.find(f => f.id === video.fileId);
      if (file) {
        const ext = file.extension ? `.${file.extension}` : '';
        const expectedName = `${video.title}${ext}`;
        if (file.name !== expectedName) {
          file.name = expectedName;
          file.updatedAt = new Date().toISOString();
        }
      }
    }

    if (!skipSave) {
      this.save(this.data);
    }
    return video;
  }

  public getOrCreatePersonalVideosFolder(subFolderName?: string, parentFolderId?: string): FolderItem {
    const allFolders = this.data.folders.filter(f => !f.isTrash);
    let personalRoot = parentFolderId ? allFolders.find(f => f.id === parentFolderId) : null;

    if (!personalRoot) {
      const rootAliases = [
        'videos e midias pessoais',
        'vídeos e mídias pessoais',
        'videos e midias',
        'vídeos e mídias',
        'midias pessoais',
        'mídias pessoais',
        'videos pessoais',
        'vídeos pessoais',
        'fotos pessoais',
        'fotos e videos',
        'fotos e vídeos',
        'gravacoes',
        'gravações',
        'home videos',
        'familia',
        'família',
        'pessoal'
      ];
      const norm = (str: string) => (str || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/^[^\w\s]+|\s+/g, ' ')
        .trim();

      personalRoot = allFolders.find(f => {
        if (f.parentId) return false;
        const normalized = norm(f.name);
        return rootAliases.some(alias => normalized === norm(alias) || normalized.includes(norm(alias)));
      });

      if (!personalRoot) {
        personalRoot = this.createFolder(
          'Vídeos e Mídias Pessoais',
          null,
          '#f59e0b',
          'Biblioteca dedicada para vídeos, fotos e memórias pessoais'
        );
      }
    }

    if (subFolderName && subFolderName.trim()) {
      const title = subFolderName.trim();
      const normTitle = title.toLowerCase().replace(/^[^\w\s]+|\s+/g, ' ').trim();
      let subFolder = allFolders.find(f =>
        f.parentId === personalRoot!.id &&
        f.name.toLowerCase().replace(/^[^\w\s]+|\s+/g, ' ').trim() === normTitle
      );
      if (!subFolder) {
        subFolder = this.createFolder(title, personalRoot.id, '#f59e0b', `Álbum pessoal: ${title}`);
      }
      return subFolder;
    }

    return personalRoot;
  }

  public deletePersonalVideo(id: string): boolean {
    if (!this.data.personalVideos) return false;
    const initialLen = this.data.personalVideos.length;
    this.data.personalVideos = this.data.personalVideos.filter(v => v.id !== id);
    if (this.data.personalVideos.length !== initialLen) {
      this.save(this.data);
      return true;
    }
    return false;
  }

  public getPersonalVideoCategories(): string[] {
    return this.data.personalVideoCategories || initialDemoData.personalVideoCategories;
  }

  public addPersonalVideoCategory(category: string): string[] {
    const trimmed = category.trim();
    if (!trimmed) return this.getPersonalVideoCategories();
    const categories = this.getPersonalVideoCategories();
    if (!categories.includes(trimmed)) {
      categories.push(trimmed);
      this.data.personalVideoCategories = categories;
      this.save(this.data);
    }
    return this.data.personalVideoCategories;
  }

  public updatePersonalVideoCategory(oldCategory: string, newCategory: string): string[] {
    const trimmedNew = newCategory.trim();
    if (!trimmedNew) return this.getPersonalVideoCategories();
    const categories = this.getPersonalVideoCategories();
    const idx = categories.indexOf(oldCategory);
    if (idx >= 0) {
      categories[idx] = trimmedNew;
      if (this.data.personalVideos) {
        this.data.personalVideos.forEach(v => {
          if (v.category === oldCategory) v.category = trimmedNew;
        });
      }
      this.data.personalVideoCategories = categories;
      this.save(this.data);
    }
    return this.data.personalVideoCategories;
  }

  public deletePersonalVideoCategory(category: string): string[] {
    const categories = this.getPersonalVideoCategories();
    this.data.personalVideoCategories = categories.filter(c => c !== category);
    this.save(this.data);
    return this.data.personalVideoCategories;
  }

  // ---------------- RECEITAS & CULINÁRIA CRUD ----------------
  public getRecipes(): RecipeVideo[] {
    return this.data.recipes || [];
  }

  public getRecipeById(id: string): RecipeVideo | undefined {
    return (this.data.recipes || []).find(r => r.id === id);
  }

  public saveRecipe(recipeData: Partial<RecipeVideo> & { title: string }, skipSave: boolean = false): RecipeVideo {
    if (!this.data.recipes) this.data.recipes = [];
    const id = recipeData.id || 'recipe-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7);
    const existingIdx = this.data.recipes.findIndex(r => r.id === id);

    const recipe: RecipeVideo = {
      id,
      title: recipeData.title,
      description: recipeData.description || '',
      author: recipeData.author,
      sourcePlatform: recipeData.sourcePlatform,
      sourceUrl: recipeData.sourceUrl,
      videoUrl: recipeData.videoUrl,
      embedUrl: recipeData.embedUrl,
      category: recipeData.category || 'Outros',
      tags: recipeData.tags || [],
      prepTime: recipeData.prepTime,
      servings: recipeData.servings,
      difficulty: recipeData.difficulty || 'facil',
      ingredients: recipeData.ingredients || [],
      instructions: recipeData.instructions || '',
      duration: recipeData.duration || '00:00',
      durationSeconds: recipeData.durationSeconds,
      resolution: recipeData.resolution || '1080p',
      coverImage: recipeData.coverImage || 'https://images.unsplash.com/photo-1504674900247-0877df9cc836?w=800&auto=format&fit=crop&q=60',
      fileId: recipeData.fileId,
      folderId: recipeData.folderId,
      timestamps: (recipeData.timestamps || []).sort((a: any, b: any) => (a.seconds || 0) - (b.seconds || 0)),
      subtitles: recipeData.subtitles || [],
      lastPositionSeconds: recipeData.lastPositionSeconds || 0,
      isCompleted: recipeData.isCompleted || false,
      isFavorite: recipeData.isFavorite || false,
      rating: recipeData.rating,
      createdAt: recipeData.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    if (existingIdx >= 0) {
      this.data.recipes[existingIdx] = recipe;
    } else {
      this.data.recipes.push(recipe);
    }

    if (this.data.settings.deletedRecipeIds) {
      this.data.settings.deletedRecipeIds = this.data.settings.deletedRecipeIds.filter(delId => delId !== recipe.id);
    }
    if (recipe.fileId && this.data.settings.deletedRecipeFileIds) {
      this.data.settings.deletedRecipeFileIds = this.data.settings.deletedRecipeFileIds.filter(fid => fid !== recipe.fileId);
    }

    if (recipe.fileId && recipe.title) {
      const file = this.data.files.find(f => f.id === recipe.fileId);
      if (file) {
        const ext = file.extension ? `.${file.extension}` : '';
        const expectedName = `${recipe.title}${ext}`;
        if (file.name !== expectedName) {
          file.name = expectedName;
          file.updatedAt = new Date().toISOString();
        }
      }
    }

    if (!skipSave) {
      this.save(this.data);
    }
    return recipe;
  }

  public deleteRecipe(id: string): boolean {
    if (!this.data.recipes) return false;
    const target = this.data.recipes.find(r => r.id === id);
    const initialLen = this.data.recipes.length;
    this.data.recipes = this.data.recipes.filter(r => r.id !== id);
    if (!this.data.settings.deletedRecipeIds) this.data.settings.deletedRecipeIds = [];
    if (!this.data.settings.deletedRecipeIds.includes(id)) {
      this.data.settings.deletedRecipeIds.push(id);
    }
    if (target?.fileId) {
      if (!this.data.settings.deletedRecipeFileIds) this.data.settings.deletedRecipeFileIds = [];
      if (!this.data.settings.deletedRecipeFileIds.includes(target.fileId)) {
        this.data.settings.deletedRecipeFileIds.push(target.fileId);
      }
    }
    if (this.data.recipes.length !== initialLen) {
      this.save(this.data);
      return true;
    }
    this.save(this.data);
    return false;
  }

  public getRecipeCategories(): string[] {
    return this.data.recipeCategories || initialDemoData.recipeCategories;
  }

  public addRecipeCategory(category: string): string[] {
    const trimmed = category.trim();
    if (!trimmed) return this.getRecipeCategories();
    const categories = this.getRecipeCategories();
    if (!categories.includes(trimmed)) {
      categories.push(trimmed);
      this.data.recipeCategories = categories;
      this.save(this.data);
    }
    return this.data.recipeCategories;
  }

  public updateRecipeCategory(oldCategory: string, newCategory: string): string[] {
    const trimmedNew = newCategory.trim();
    if (!trimmedNew) return this.getRecipeCategories();
    const categories = this.getRecipeCategories();
    const idx = categories.indexOf(oldCategory);
    if (idx >= 0) {
      categories[idx] = trimmedNew;
      if (this.data.recipes) {
        this.data.recipes.forEach(r => {
          if (r.category === oldCategory) r.category = trimmedNew;
        });
      }
      this.data.recipeCategories = categories;
      this.save(this.data);
    }
    return this.data.recipeCategories;
  }

  public deleteRecipeCategory(category: string): string[] {
    const categories = this.getRecipeCategories();
    this.data.recipeCategories = categories.filter(c => c !== category);
    this.save(this.data);
    return this.data.recipeCategories;
  }

  public getOrCreateRecipeFolder(subFolderName?: string, parentFolderId?: string): FolderItem {
    const allFolders = this.data.folders.filter(f => !f.isTrash);
    let recipeRoot = parentFolderId ? allFolders.find(f => f.id === parentFolderId) : null;

    if (!recipeRoot) {
      const rootAliases = [
        'receitas',
        'receita',
        'receitas e culinaria',
        'receitas & culinaria',
        'receitas e culinária',
        'receitas & culinária',
        'culinaria',
        'culinária',
        'gastronomia',
        'cozinha',
        'recipes',
        'cooking'
      ];
      recipeRoot = allFolders.find(f => {
        if (f.parentId) return false;
        const normalized = f.name.toLowerCase().replace(/^[^\w\s]+|\s+/g, ' ').trim();
        return rootAliases.some(alias => normalized === alias || normalized.includes(alias));
      });

      if (!recipeRoot) {
        recipeRoot = this.createFolder('Receitas', null, '#f97316', 'Biblioteca dedicada para vídeos de receitas e culinária');
      }
    }

    if (subFolderName && subFolderName.trim()) {
      const title = subFolderName.trim();
      let subFolder = allFolders.find(f =>
        f.parentId === recipeRoot!.id &&
        f.name.toLowerCase().replace(/^[^\w\s]+|\s+/g, ' ').trim() === title.toLowerCase().replace(/^[^\w\s]+|\s+/g, ' ').trim()
      );
      if (!subFolder) {
        subFolder = this.createFolder(title, recipeRoot.id, '#f97316', `Receitas de ${title}`);
      }
      return subFolder;
    }

    return recipeRoot;
  }

  // ---------------- SÉRIES & TV SHOWS CRUD ----------------
  public getSeries(): SeriesShow[] {
    this.syncSeriesWithFolderStructure();
    return this.data.series || [];
  }

  public getSeriesById(id: string): SeriesShow | undefined {
    this.syncSeriesWithFolderStructure();
    return (this.data.series || []).find(s => s.id === id);
  }

  public saveSeries(seriesData: Partial<SeriesShow> & { title: string }): SeriesShow {
    if (!this.data.series) this.data.series = [];
    const id = seriesData.id || 'series-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7);
    const existingIdx = this.data.series.findIndex(s => s.id === id);

    const series: SeriesShow = {
      id,
      title: seriesData.title,
      description: seriesData.description || '',
      coverImage: seriesData.coverImage,
      bannerImage: seriesData.bannerImage,
      category: seriesData.category || 'Séries de TV',
      genre: seriesData.genre,
      network: seriesData.network,
      year: seriesData.year,
      status: seriesData.status || 'watching',
      folderId: seriesData.folderId,
      youtubeUrl: seriesData.youtubeUrl,
      lastSyncedAt: seriesData.lastSyncedAt,
      durationsVerifiedAt: seriesData.durationsVerifiedAt,
      autoSyncDaily: seriesData.autoSyncDaily !== undefined ? seriesData.autoSyncDaily : (seriesData.youtubeUrl ? true : undefined),
      deletedEpisodeIds: seriesData.deletedEpisodeIds || [],
      seasons: seriesData.seasons || [],
      rating: seriesData.rating,
      createdAt: seriesData.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    if (existingIdx >= 0) {
      this.data.series[existingIdx] = series;
    } else {
      this.data.series.push(series);
    }

    // Sincronizar nome da pasta se alterado
    if (series.folderId && series.title) {
      const folder = this.data.folders.find(f => f.id === series.folderId);
      if (folder && folder.name !== series.title) {
        folder.name = series.title;
        folder.updatedAt = new Date().toISOString();
      }
    }
    // Sincronizar episódios com arquivos
    if (series.seasons) {
      for (const season of series.seasons) {
        for (const ep of (season.episodes || [])) {
          if (ep.fileId && ep.title) {
            const file = this.data.files.find(f => f.id === ep.fileId);
            if (file) {
              const ext = file.extension ? `.${file.extension}` : '';
              const expectedName = `${ep.title}${ext}`;
              if (file.name !== expectedName) {
                file.name = expectedName;
                file.updatedAt = new Date().toISOString();
              }
            }
          }
        }
      }
    }

    this.syncSeriesWithFolderStructure();
    this.save(this.data);
    return series;
  }

  public deleteEpisodeFromSeries(seriesId: string, episodeId: string): { series: SeriesShow; deletedEpisode: SeriesEpisode | null } | null {
    if (!this.data.series) return null;
    const series = this.data.series.find(s => s.id === seriesId);
    if (!series) return null;

    let deletedEpisode: SeriesEpisode | null = null;

    if (!series.deletedEpisodeIds) {
      series.deletedEpisodeIds = [];
    }

    const updatedSeasons = (series.seasons || []).map(season => {
      const remainingEpisodes = (season.episodes || []).filter(ep => {
        if (ep.id === episodeId) {
          deletedEpisode = ep;
          // Store videoId, url or ep.id in deletedEpisodeIds to prevent reimport
          if (ep.videoId && !series.deletedEpisodeIds!.includes(ep.videoId)) {
            series.deletedEpisodeIds!.push(ep.videoId);
          }
          if (ep.videoUrl && !series.deletedEpisodeIds!.includes(ep.videoUrl)) {
            series.deletedEpisodeIds!.push(ep.videoUrl);
          }
          if (ep.id && !series.deletedEpisodeIds!.includes(ep.id)) {
            series.deletedEpisodeIds!.push(ep.id);
          }
          return false;
        }
        return true;
      });

      return {
        ...season,
        episodes: remainingEpisodes
      };
    });

    series.seasons = updatedSeasons;
    series.updatedAt = new Date().toISOString();

    this.save(this.data);
    return { series, deletedEpisode };
  }

  public deleteSeries(id: string): boolean {
    if (!this.data.series) return false;
    const initialLen = this.data.series.length;
    this.data.series = this.data.series.filter(s => s.id !== id);
    if (this.data.series.length !== initialLen) {
      this.save(this.data);
      return true;
    }
    return false;
  }

  public getSeriesCategories(): string[] {
    return this.data.seriesCategories || initialDemoData.seriesCategories;
  }

  public addSeriesCategory(category: string): string[] {
    const trimmed = category.trim();
    if (!trimmed) return this.getSeriesCategories();
    const categories = this.getSeriesCategories();
    if (!categories.includes(trimmed)) {
      categories.push(trimmed);
      this.data.seriesCategories = categories;
      this.save(this.data);
    }
    return this.data.seriesCategories;
  }

  public updateSeriesCategory(oldCategory: string, newCategory: string): string[] {
    const trimmedNew = newCategory.trim();
    if (!trimmedNew) return this.getSeriesCategories();
    const categories = this.getSeriesCategories();
    const idx = categories.indexOf(oldCategory);
    if (idx >= 0) {
      categories[idx] = trimmedNew;
      if (this.data.series) {
        this.data.series.forEach(s => {
          if (s.category === oldCategory) s.category = trimmedNew;
        });
      }
      this.data.seriesCategories = categories;
      this.save(this.data);
    }
    return this.data.seriesCategories;
  }

  public deleteSeriesCategory(category: string): string[] {
    const categories = this.getSeriesCategories();
    this.data.seriesCategories = categories.filter(c => c !== category);
    this.save(this.data);
    return this.data.seriesCategories;
  }

  // ---------------- MÚSICAS & PODCASTS CRUD ----------------
  public getAudioShows(): AudioShow[] {
    this.syncAudioShowsWithFolderStructure();
    return this.data.audioShows || [];
  }

  public getAudioShowById(id: string): AudioShow | undefined {
    this.syncAudioShowsWithFolderStructure();
    return (this.data.audioShows || []).find(a => a.id === id);
  }

  public saveAudioShow(audioData: Partial<AudioShow> & { title: string }): AudioShow {
    if (!this.data.audioShows) this.data.audioShows = [];
    const id = audioData.id || 'audio-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7);
    const existingIdx = this.data.audioShows.findIndex(a => a.id === id);

    const show: AudioShow = {
      id,
      title: audioData.title,
      artist: audioData.artist,
      host: audioData.host,
      showType: audioData.showType || 'music_album',
      description: audioData.description || '',
      coverImage: audioData.coverImage,
      category: audioData.category || 'Álbuns de Música',
      genre: audioData.genre,
      folderId: audioData.folderId,
      feedUrl: audioData.feedUrl,
      podcastId: audioData.podcastId,
      lastSyncedAt: audioData.lastSyncedAt || new Date().toISOString(),
      tracks: audioData.tracks || [],
      createdAt: audioData.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    if (existingIdx >= 0) {
      this.data.audioShows[existingIdx] = show;
    } else {
      this.data.audioShows.push(show);
    }

    // Sincronizar nome da pasta se alterado
    if (show.folderId && show.title) {
      const folder = this.data.folders.find(f => f.id === show.folderId);
      if (folder && folder.name !== show.title) {
        folder.name = show.title;
        folder.updatedAt = new Date().toISOString();
      }
    }
    // Sincronizar faixas com arquivos
    if (show.tracks) {
      for (const track of show.tracks) {
        if (track.fileId && track.title) {
          const file = this.data.files.find(f => f.id === track.fileId);
          if (file) {
            const ext = file.extension ? `.${file.extension}` : '';
            const expectedName = `${track.title}${ext}`;
            if (file.name !== expectedName) {
              file.name = expectedName;
              file.updatedAt = new Date().toISOString();
            }
          }
        }
      }
    }

    this.syncAudioShowsWithFolderStructure();
    this.save(this.data);
    return show;
  }

  public deleteAudioShow(id: string): boolean {
    if (!this.data.audioShows) return false;
    const initialLen = this.data.audioShows.length;
    this.data.audioShows = this.data.audioShows.filter(a => a.id !== id);
    if (this.data.audioShows.length !== initialLen) {
      this.save(this.data);
      return true;
    }
    return false;
  }

  public getOrCreatePodcastFolder(showIdOrShow: string | AudioShow, parentFolderId?: string): FolderItem {
    const show = typeof showIdOrShow === 'string' ? this.getAudioShowById(showIdOrShow) : showIdOrShow;
    const allFolders = this.data.folders.filter(f => !f.isTrash);
    
    // 1. If show already has a valid folderId in database that exists in folders, return it
    if (show?.folderId) {
      const existing = allFolders.find(f => f.id === show.folderId);
      if (existing) return existing;
    }

    // 2. Find target parent folder or default root "🎙️ Músicas & Podcasts"
    let targetParentId = parentFolderId;
    if (!targetParentId) {
      const rootAliases = ['musicas e podcasts', 'músicas e podcasts', 'musicas & podcasts', 'músicas & podcasts', 'podcasts', 'músicas', 'musicas'];
      let podcastsRoot = allFolders.find(f => {
        if (f.parentId) return false;
        const normalized = f.name.toLowerCase().replace(/^[^\w\s]+|\s+/g, ' ').trim();
        return rootAliases.some(alias => normalized === alias || normalized.includes(alias));
      });

      if (!podcastsRoot) {
        podcastsRoot = this.createFolder('🎙️ Músicas & Podcasts', null, '#10b981', 'Biblioteca de Músicas e Podcasts');
      }
      targetParentId = podcastsRoot.id;
    }

    const showTitle = show?.title?.trim() || 'Podcast';
    const folderName = `🎙️ ${showTitle}`;

    // 3. Find if a subfolder for this podcast already exists under targetParentId or in root
    let podcastFolder = allFolders.find(f => 
      f.parentId === targetParentId && 
      (f.name.toLowerCase().trim() === folderName.toLowerCase().trim() || f.name.toLowerCase().trim() === showTitle.toLowerCase().trim())
    );

    if (!podcastFolder) {
      podcastFolder = allFolders.find(f => 
        !f.parentId && 
        (f.name.toLowerCase().trim() === folderName.toLowerCase().trim() || f.name.toLowerCase().trim() === showTitle.toLowerCase().trim())
      );
    }

    if (!podcastFolder) {
      podcastFolder = this.createFolder(folderName, targetParentId, '#10b981', `Episódios salvos do podcast ${showTitle}`);
    }

    // 4. Link folderId to the show in database
    if (show && show.id) {
      show.folderId = podcastFolder.id;
      this.saveAudioShow(show);
    }

    return podcastFolder;
  }

  public getOrCreateCourseFolder(courseTitle: string, parentFolderId?: string): FolderItem {
    const allFolders = this.data.folders.filter(f => !f.isTrash);
    let coursesRoot = parentFolderId ? allFolders.find(f => f.id === parentFolderId) : null;
    
    if (!coursesRoot) {
      const rootAliases = ['cursos & treinamentos', 'cursos e treinamentos', 'cursos', 'treinamentos', 'aulas'];
      coursesRoot = allFolders.find(f => {
        if (f.parentId) return false;
        const normalized = f.name.toLowerCase().replace(/^[^\w\s]+|\s+/g, ' ').trim();
        return rootAliases.some(alias => normalized === alias || normalized.includes(alias));
      });

      if (!coursesRoot) {
        coursesRoot = this.createFolder('🎓 Cursos & Treinamentos', null, '#3b82f6', 'Biblioteca de Cursos e Treinamentos');
      }
    }

    const title = courseTitle?.trim() || 'Curso';
    const folderName = `🎓 ${title}`;

    let courseFolder = allFolders.find(f => 
      f.parentId === coursesRoot!.id && 
      (f.name.toLowerCase().trim() === folderName.toLowerCase().trim() || f.name.toLowerCase().trim() === title.toLowerCase().trim())
    );

    if (!courseFolder) {
      courseFolder = this.createFolder(folderName, coursesRoot.id, '#3b82f6', `Aulas do curso ${title}`);
    }

    return courseFolder;
  }

  public getOrCreateSeriesFolder(seriesTitle: string, parentFolderId?: string): FolderItem {
    const allFolders = this.data.folders.filter(f => !f.isTrash);
    let seriesRoot = parentFolderId ? allFolders.find(f => f.id === parentFolderId) : null;

    if (!seriesRoot) {
      const rootAliases = ['séries & tv shows', 'series & tv shows', 'séries e tv shows', 'series e tv shows', 'séries', 'series'];
      seriesRoot = allFolders.find(f => {
        if (f.parentId) return false;
        const normalized = f.name.toLowerCase().replace(/^[^\w\s]+|\s+/g, ' ').trim();
        return rootAliases.some(alias => normalized === alias || normalized.includes(alias));
      });

      if (!seriesRoot) {
        seriesRoot = this.createFolder('🎬 Séries & TV Shows', null, '#8b5cf6', 'Biblioteca de Séries e TV Shows');
      }
    }

    const title = seriesTitle?.trim() || 'Série';
    const folderName = `🎬 ${title}`;

    let seriesFolder = allFolders.find(f => 
      f.parentId === seriesRoot!.id && 
      (f.name.toLowerCase().trim() === folderName.toLowerCase().trim() || f.name.toLowerCase().trim() === title.toLowerCase().trim())
    );

    if (!seriesFolder) {
      seriesFolder = this.createFolder(folderName, seriesRoot.id, '#8b5cf6', `Episódios da série ${title}`);
    }

    return seriesFolder;
  }

  public getOrCreateVideoFolder(videoTitle?: string, parentFolderId?: string): FolderItem {
    const allFolders = this.data.folders.filter(f => !f.isTrash);
    let videoRoot = parentFolderId ? allFolders.find(f => f.id === parentFolderId) : null;

    if (!videoRoot) {
      const rootAliases = ['filmes & vídeos', 'filmes e vídeos', 'filmes & videos', 'filmes e videos', 'filmes', 'vídeos', 'videos'];
      videoRoot = allFolders.find(f => {
        if (f.parentId) return false;
        const normalized = f.name.toLowerCase().replace(/^[^\w\s]+|\s+/g, ' ').trim();
        return rootAliases.some(alias => normalized === alias || normalized.includes(alias));
      });

      if (!videoRoot) {
        videoRoot = this.createFolder('🎥 Filmes & Vídeos', null, '#f59e0b', 'Biblioteca de Filmes e Vídeos');
      }
    }

    if (videoTitle && videoTitle.trim()) {
      const title = videoTitle.trim();
      const folderName = `🎥 ${title}`;
      let subFolder = allFolders.find(f => 
        f.parentId === videoRoot!.id && 
        (f.name.toLowerCase().trim() === folderName.toLowerCase().trim() || f.name.toLowerCase().trim() === title.toLowerCase().trim())
      );
      if (!subFolder) {
        subFolder = this.createFolder(folderName, videoRoot.id, '#f59e0b', `Vídeos de ${title}`);
      }
      return subFolder;
    }

    return videoRoot;
  }

  public getAudioCategories(): string[] {
    return this.data.audioCategories || initialDemoData.audioCategories;
  }

  public addAudioCategory(category: string): string[] {
    const trimmed = category.trim();
    if (!trimmed) return this.getAudioCategories();
    const categories = this.getAudioCategories();
    if (!categories.includes(trimmed)) {
      categories.push(trimmed);
      this.data.audioCategories = categories;
      this.save(this.data);
    }
    return this.data.audioCategories;
  }

  public updateAudioCategory(oldCategory: string, newCategory: string): string[] {
    const trimmedNew = newCategory.trim();
    if (!trimmedNew) return this.getAudioCategories();
    const categories = this.getAudioCategories();
    const idx = categories.indexOf(oldCategory);
    if (idx >= 0) {
      categories[idx] = trimmedNew;
      if (this.data.audioShows) {
        this.data.audioShows.forEach(a => {
          if (a.category === oldCategory) a.category = trimmedNew;
        });
      }
      this.data.audioCategories = categories;
      this.save(this.data);
    }
    return this.data.audioCategories;
  }

  public deleteAudioCategory(category: string): string[] {
    const categories = this.getAudioCategories();
    this.data.audioCategories = categories.filter(c => c !== category);
    this.save(this.data);
    return this.data.audioCategories;
  }

  // ---------------- ADULT VAULT & SECURITY ----------------
  public hashString(str: string): string {
    return crypto.createHash('sha256').update(str.trim().toLowerCase()).digest('hex');
  }

  private hashSecretScrypt(str: string, caseInsensitive: boolean = false): string {
    const normalized = caseInsensitive ? str.trim().toLowerCase() : str.trim();
    const salt = crypto.randomBytes(16).toString('hex');
    const derived = crypto.scryptSync(normalized, salt, 64).toString('hex');
    return `scrypt:${salt}:${derived}`;
  }

  private safeHexEqual(a: string, b: string): boolean {
    if (!a || !b || a.length !== b.length) return false;
    try {
      return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
    } catch {
      return false;
    }
  }

  private verifyStoredSecret(input: string, storedHash: string, caseInsensitive: boolean = false): { valid: boolean; needsRehash: boolean } {
    if (!input || !storedHash) return { valid: false, needsRehash: false };

    if (storedHash.startsWith('scrypt:')) {
      const parts = storedHash.split(':');
      if (parts.length !== 3) return { valid: false, needsRehash: false };
      const [, salt, expectedHex] = parts;
      const normalized = caseInsensitive ? input.trim().toLowerCase() : input.trim();
      const derivedHex = crypto.scryptSync(normalized, salt, 64).toString('hex');
      return { valid: this.safeHexEqual(derivedHex, expectedHex), needsRehash: false };
    }

    // Retrocompatibilidade com hashes SHA-256 legados (migra para scrypt no próximo login bem-sucedido)
    const legacyHex = this.hashString(input);
    const valid = this.safeHexEqual(legacyHex, storedHash);
    return { valid, needsRehash: valid };
  }

  public getAdultVaultStatus(): { isConfigured: boolean; recoveryQuestion?: string; hint?: string } {
    const vs = this.data.adultVaultSettings || { isConfigured: false };
    return {
      isConfigured: !!vs.isConfigured,
      recoveryQuestion: vs.recoveryQuestion,
      hint: vs.hint
    };
  }

  public setupAdultVault(password: string, recoveryQuestion: string, recoveryAnswer: string, hint?: string): boolean {
    if (this.data.adultVaultSettings?.isConfigured) return false;
    if (!password || !recoveryQuestion || !recoveryAnswer) return false;
    this.data.adultVaultSettings = {
      isConfigured: true,
      passwordHash: this.hashSecretScrypt(password, false),
      recoveryQuestion: recoveryQuestion.trim(),
      recoveryAnswerHash: this.hashSecretScrypt(recoveryAnswer, true),
      hint: hint?.trim() || undefined,
      updatedAt: new Date().toISOString()
    };
    this.save(this.data);
    return true;
  }

  public verifyAdultPassword(password: string): boolean {
    const vs = this.data.adultVaultSettings;
    if (!vs || !vs.isConfigured || !vs.passwordHash) return false;
    const check = this.verifyStoredSecret(password, vs.passwordHash, false);
    if (check.valid && check.needsRehash) {
      vs.passwordHash = this.hashSecretScrypt(password, false);
      vs.updatedAt = new Date().toISOString();
      this.save(this.data);
    }
    return check.valid;
  }

  public verifyAndResetAdultPassword(recoveryAnswer: string, newPassword: string): boolean {
    const vs = this.data.adultVaultSettings;
    if (!vs || !vs.isConfigured || !vs.recoveryAnswerHash) return false;
    const check = this.verifyStoredSecret(recoveryAnswer, vs.recoveryAnswerHash, true);
    if (!check.valid) return false;
    if (!newPassword || newPassword.trim().length === 0) return false;

    vs.passwordHash = this.hashSecretScrypt(newPassword, false);
    if (check.needsRehash) {
      vs.recoveryAnswerHash = this.hashSecretScrypt(recoveryAnswer, true);
    }
    vs.updatedAt = new Date().toISOString();
    this.save(this.data);
    return true;
  }

  public changeAdultVaultSettings(currentPassword: string, newPassword?: string, recoveryQuestion?: string, recoveryAnswer?: string, hint?: string): boolean {
    const vs = this.data.adultVaultSettings;
    if (!vs || !vs.isConfigured) return false;
    if (!this.verifyAdultPassword(currentPassword)) return false;

    if (newPassword && newPassword.trim()) {
      vs.passwordHash = this.hashSecretScrypt(newPassword, false);
    }
    if (recoveryQuestion && recoveryQuestion.trim()) {
      vs.recoveryQuestion = recoveryQuestion.trim();
    }
    if (recoveryAnswer && recoveryAnswer.trim()) {
      vs.recoveryAnswerHash = this.hashSecretScrypt(recoveryAnswer, true);
    }
    if (hint !== undefined) {
      vs.hint = hint.trim() || undefined;
    }
    vs.updatedAt = new Date().toISOString();
    this.save(this.data);
    return true;
  }

  public isAdultVaultFileId(fileId: string): boolean {
    if (!fileId) return false;
    return (this.data.adultVideos || []).some(v => v.fileId === fileId);
  }

  // ---------------- ADULT VIDEOS CRUD ----------------
  public getAdultVideos(): AdultVideo[] {
    if (!this.data.adultVideos) this.data.adultVideos = [];
    return this.data.adultVideos;
  }

  public getAdultVideoById(id: string): AdultVideo | undefined {
    return (this.data.adultVideos || []).find(v => v.id === id);
  }

  public createAdultVideosFromFolder(data: {
    folderId: string;
    title?: string;
    description?: string;
    category?: string;
    studio?: string;
    performers?: string;
    aka?: string;
    year?: number;
    coverImage?: string;
  }): AdultVideo[] {
    if (!this.data.adultVideos) this.data.adultVideos = [];
    const folder = this.getFolderById(data.folderId);
    if (!folder) return [];

    const files = this.data.files.filter(f => !f.isTrash);
    const folders = this.data.folders.filter(f => !f.isTrash);

    // Collect all recursive subfolders of folderId
    const subFolderIds = new Set<string>();
    const queue = [data.folderId];
    while (queue.length > 0) {
      const currentId = queue.shift()!;
      const children = folders.filter(f => f.parentId === currentId);
      for (const child of children) {
        subFolderIds.add(child.id);
        queue.push(child.id);
      }
    }

    // Find all video files inside folder and its subfolders
    const videoFiles = files.filter(f => 
      (f.parentId === data.folderId || subFolderIds.has(f.parentId || '')) &&
      (f.type === 'video' || ['mp4', 'mkv', 'webm', 'mov', 'avi', 'm4v', 'ts', 'flv', 'wmv'].includes(f.extension?.toLowerCase() || ''))
    );

    videoFiles.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));

    const defaultCover = data.coverImage || 'https://images.unsplash.com/photo-1518709268805-4e9042af9f23?w=800&auto=format&fit=crop&q=60';
    const defaultCategory = data.category || 'Longas-Metragens';
    const baseFolderCleanName = folder.name.replace(/^[🔞🔥🎬\s]+/, '').trim();

    const createdOrExistingVideos: AdultVideo[] = [];

    if (videoFiles.length === 0) {
      // If no video files found directly, create 1 entry for the folder
      const newVid: AdultVideo = {
        id: 'adult-vid-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7),
        title: data.title?.trim() || baseFolderCleanName,
        description: data.description || folder.description || '',
        coverImage: defaultCover,
        category: defaultCategory,
        studio: data.studio?.trim() || undefined,
        performers: data.performers?.trim() || undefined,
        aka: data.aka?.trim() || undefined,
        year: data.year,
        folderId: data.folderId,
        tags: [],
        isFavorite: false,
        lastPositionSeconds: 0,
        isCompleted: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      this.data.adultVideos.push(newVid);
      createdOrExistingVideos.push(newVid);
    } else {
      // Create or link an entry for EACH video file in the folder!
      let unlinkedEntry = this.data.adultVideos.find(v => 
        (v.folderId === data.folderId || subFolderIds.has(v.folderId || '')) && !v.fileId
      );

      for (let i = 0; i < videoFiles.length; i++) {
        const file = videoFiles[i];
        const cleanFileName = file.name.replace(/\.[^/.]+$/, "").replace(/^[🔞🔥🎬\s]+/, '').trim();

        // Check if an AdultVideo already exists with this exact fileId
        let existing = this.data.adultVideos.find(v => v.fileId === file.id);

        if (!existing && unlinkedEntry) {
          existing = unlinkedEntry;
          existing.fileId = file.id;
          existing.folderId = file.parentId || data.folderId;
          unlinkedEntry = undefined;
        }

        if (existing) {
          // Update metadata if provided
          if (data.title?.trim() && data.title.trim() !== baseFolderCleanName) {
            existing.title = videoFiles.length === 1 ? data.title.trim() : `${data.title.trim()} - ${cleanFileName}`;
          } else if (data.title?.trim() && videoFiles.length === 1) {
            existing.title = data.title.trim();
          }
          if (data.description !== undefined) existing.description = data.description;
          if (data.studio) existing.studio = data.studio.trim();
          if (data.performers) existing.performers = data.performers.trim();
          if (data.aka) existing.aka = data.aka.trim();
          if (data.category) existing.category = data.category;
          if (data.coverImage) existing.coverImage = data.coverImage;
          if (data.year) existing.year = data.year;
          existing.updatedAt = new Date().toISOString();
          createdOrExistingVideos.push(existing);
        } else {
          let itemTitle = cleanFileName;
          if (videoFiles.length === 1 && data.title?.trim()) {
            itemTitle = data.title.trim();
          } else if (data.title?.trim() && data.title.trim() !== baseFolderCleanName) {
            // Custom title prefix if provided by user
            itemTitle = `${data.title.trim()} - ${cleanFileName}`;
          }

          const newVid: AdultVideo = {
            id: 'adult-vid-' + Date.now() + '-' + i + '-' + Math.random().toString(36).substring(2, 7),
            title: itemTitle,
            description: data.description || folder.description || '',
            coverImage: defaultCover,
            category: defaultCategory,
            studio: data.studio?.trim() || undefined,
            performers: data.performers?.trim() || undefined,
            aka: data.aka?.trim() || undefined,
            year: data.year,
            folderId: file.parentId || data.folderId,
            fileId: file.id,
            tags: [],
            isFavorite: false,
            lastPositionSeconds: 0,
            isCompleted: false,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
          };
          this.data.adultVideos.push(newVid);
          createdOrExistingVideos.push(newVid);
        }
      }
    }

    this.syncAdultVideosWithFolderStructure();
    this.save(this.data);
    return createdOrExistingVideos;
  }

  public syncAdultVideosFromRootFolder(): {
    importedCount: number;
    updatedCount: number;
    totalVideos: number;
    videos: AdultVideo[];
  } {
    if (!this.data.adultVideos) this.data.adultVideos = [];
    const allFolders = (this.data.folders || []).filter(f => !f.isTrash);
    const allFiles = (this.data.files || []).filter(f => !f.isTrash);

    const norm = (str: string) => (str || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim();

    const rootAliases = ['red locker', 'redlocker'];
    const rootFolders = allFolders.filter(f => {
      const n = norm(f.name);
      return rootAliases.some(alias => n === alias || n.includes(alias));
    });

    if (rootFolders.length === 0) {
      return {
        importedCount: 0,
        updatedCount: 0,
        totalVideos: this.data.adultVideos.length,
        videos: this.data.adultVideos
      };
    }

    const rootFolderIds = new Set(rootFolders.map(r => r.id));
    const allLockerFolderIds = new Set<string>(rootFolderIds);
    const queue = [...rootFolderIds];

    while (queue.length > 0) {
      const curr = queue.shift()!;
      const children = allFolders.filter(f => f.parentId === curr);
      for (const child of children) {
        allLockerFolderIds.add(child.id);
        queue.push(child.id);
      }
    }

    const videoExts = ['mp4', 'mkv', 'webm', 'mov', 'avi', 'm4v', 'ts', 'flv', 'wmv'];
    const lockerVideoFiles = allFiles.filter(f => 
      allLockerFolderIds.has(f.parentId || '') &&
      (f.type === 'video' || videoExts.includes(f.extension?.toLowerCase() || ''))
    );

    // Helper: auto match performers registered in adultPerformers
    const registeredPerformers = this.data.adultPerformers || [];
    const matchPerformers = (text: string): string[] => {
      const textClean = ` ${norm(text).replace(/[^a-z0-9]+/g, ' ')} `;
      const matched = new Set<string>();

      for (const p of registeredPerformers) {
        if (!p.name) continue;
        const pNameNorm = norm(p.name);
        if (pNameNorm.length >= 3 && textClean.includes(` ${pNameNorm} `)) {
          matched.add(p.name);
        }
        if (p.aka) {
          const akas = p.aka.split(/[,;/]+/).map(a => norm(a)).filter(a => a.length >= 3);
          for (const a of akas) {
            if (textClean.includes(` ${a} `)) {
              matched.add(p.name);
              break;
            }
          }
        }
      }
      return Array.from(matched);
    };

    // Helper: auto extract studio
    const extractStudio = (text: string): string | undefined => {
      const match = text.match(/^[\[\(\{]([^\]\)\}]+)[\]\)\}]/);
      if (match && match[1]) {
        const cand = match[1].trim();
        if (cand.length >= 2 && cand.length <= 30 && !/^\d+p?$/i.test(cand) && !/^(x264|x265|hevc|1080p|720p|4k)$/i.test(cand)) {
          return cand;
        }
      }
      return undefined;
    };

    // Helper: find image in folder
    const findFolderImageCover = (folderId: string): string | undefined => {
      const folderImages = allFiles.filter(f => 
        f.parentId === folderId &&
        (f.type === 'image' || ['jpg', 'jpeg', 'png', 'webp'].includes(f.extension?.toLowerCase() || ''))
      );
      if (folderImages.length === 0) return undefined;

      // Prioritize files named cover, poster, folder, thumb
      const priority = folderImages.find(img => {
        const ln = img.name.toLowerCase();
        return ln.includes('cover') || ln.includes('poster') || ln.includes('folder') || ln.includes('thumb');
      });
      const selected = priority || folderImages[0];
      return `/api/stream/${selected.id}`;
    };

    let importedCount = 0;
    let updatedCount = 0;

    for (let i = 0; i < lockerVideoFiles.length; i++) {
      const file = lockerVideoFiles[i];
      const parentFolder = allFolders.find(f => f.id === file.parentId);
      let existing = this.data.adultVideos.find(v => v.fileId === file.id);

      if (existing) {
        // Enrich performers if missing
        if (!existing.performers) {
          const matched = matchPerformers(`${file.name} ${parentFolder?.name || ''}`);
          if (matched.length > 0) {
            existing.performers = matched.join(', ');
            existing.updatedAt = new Date().toISOString();
            updatedCount++;
          }
        }
        continue;
      }

      const cleanFileName = file.name.replace(/\.[^/.]+$/, '').replace(/^[🔞🔥🎬\s]+/, '').trim();
      const parentFolderName = parentFolder && !rootFolderIds.has(parentFolder.id) 
        ? parentFolder.name.replace(/^[🔞🔥🎬\s]+/, '').trim() 
        : '';

      let itemTitle = cleanFileName;
      if (parentFolderName && !cleanFileName.toLowerCase().includes(parentFolderName.toLowerCase())) {
        itemTitle = `${parentFolderName} - ${cleanFileName}`;
      }

      const matchedActors = matchPerformers(`${file.name} ${parentFolder?.name || ''}`);
      const detectedStudio = extractStudio(parentFolder?.name || '') || extractStudio(file.name);
      const folderCover = file.parentId ? findFolderImageCover(file.parentId) : undefined;
      const defaultCover = folderCover || 'https://images.unsplash.com/photo-1518709268805-4e9042af9f23?w=800&auto=format&fit=crop&q=60';

      const newVid: AdultVideo = {
        id: 'adult-vid-' + Date.now() + '-' + i + '-' + Math.random().toString(36).substring(2, 7),
        title: itemTitle,
        description: parentFolder?.description || '',
        coverImage: defaultCover,
        category: 'Longas-Metragens',
        studio: detectedStudio,
        performers: matchedActors.length > 0 ? matchedActors.join(', ') : undefined,
        folderId: file.parentId || rootFolders[0].id,
        fileId: file.id,
        tags: [],
        isFavorite: false,
        lastPositionSeconds: 0,
        isCompleted: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

      this.data.adultVideos.push(newVid);
      importedCount++;
    }

    this.syncAdultVideosWithFolderStructure();
    this.save(this.data);

    return {
      importedCount,
      updatedCount,
      totalVideos: this.data.adultVideos.length,
      videos: this.data.adultVideos
    };
  }

  // ---------------- GENERAL HELPERS FOR LIBRARY ROOT SYNC ----------------
  public findFolderImageCover(folderId: string): string | undefined {
    const files = (this.data.files || []).filter(f => !f.isTrash);
    const folderImages = files.filter(f => 
      f.parentId === folderId &&
      (f.type === 'image' || ['jpg', 'jpeg', 'png', 'webp', 'gif'].includes((f.extension || '').toLowerCase()))
    );
    if (folderImages.length === 0) return undefined;

    const priority = folderImages.find(img => {
      const ln = img.name.toLowerCase();
      return ln.includes('cover') || ln.includes('poster') || ln.includes('folder') || ln.includes('thumb') || ln.includes('capa');
    });
    const selected = priority || folderImages[0];
    return `/api/stream/${selected.id}`;
  }

  private findLibraryRootFolders(aliases: string[]): FolderItem[] {
    const allFolders = (this.data.folders || []).filter(f => !f.isTrash);
    const norm = (str: string) => (str || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim();

    const normAliases = aliases.map(a => norm(a));
    return allFolders.filter(f => {
      const n = norm(f.name);
      return normAliases.some(alias => n === alias || n.includes(alias) || alias.includes(n));
    });
  }

  private collectDescendantFolderIds(rootFolderIds: string[]): Set<string> {
    const allFolders = (this.data.folders || []).filter(f => !f.isTrash);
    const allIds = new Set<string>(rootFolderIds);
    const queue = [...rootFolderIds];
    while (queue.length > 0) {
      const curr = queue.shift()!;
      const children = allFolders.filter(f => f.parentId === curr);
      for (const child of children) {
        if (!allIds.has(child.id)) {
          allIds.add(child.id);
          queue.push(child.id);
        }
      }
    }
    return allIds;
  }

  // ---------------- SYNC COURSES FROM ROOT FOLDER ----------------
  public syncCoursesFromRootFolder(): {
    importedCount: number;
    updatedCount: number;
    totalCourses: number;
    courses: Course[];
  } {
    if (!this.data.courses) this.data.courses = [];
    const rootAliases = ['cursos e treinamentos', 'cursos & treinamentos', 'cursos e estudos', 'cursos & estudos', 'treinamentos', 'cursos'];
    const rootFolders = this.findLibraryRootFolders(rootAliases);

    if (rootFolders.length === 0) {
      return {
        importedCount: 0,
        updatedCount: 0,
        totalCourses: this.data.courses.length,
        courses: this.data.courses
      };
    }

    const rootFolderIds = new Set(rootFolders.map(r => r.id));
    const allCourseFolderIds = this.collectDescendantFolderIds(Array.from(rootFolderIds));
    const allFolders = (this.data.folders || []).filter(f => !f.isTrash);
    const allFiles = (this.data.files || []).filter(f => !f.isTrash);
    const videoExts = ['mp4', 'mkv', 'webm', 'mov', 'avi', 'm4v', 'ts', 'flv', 'wmv'];

    let importedCount = 0;
    let updatedCount = 0;

    const prevLessonCounts = new Map<string, number>();
    for (const c of this.data.courses) {
      const count = (c.modules || []).reduce((acc, m) => acc + (m.lessons || []).length, 0);
      prevLessonCounts.set(c.id, count);
    }

    const candidateFolders = allFolders.filter(f => 
      allCourseFolderIds.has(f.id) && !rootFolderIds.has(f.id)
    );

    for (const folder of candidateFolders) {
      const parentIsCourse = this.data.courses.some(c => c.folderId === folder.parentId);
      if (parentIsCourse) {
        continue;
      }

      const existingCourse = this.data.courses.find(c => c.folderId === folder.id);
      if (existingCourse) {
        continue;
      }

      const subFolders = allFolders
        .filter(f => f.parentId === folder.id)
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));

      let modules: CourseModule[] = [];

      if (subFolders.length > 0) {
        modules = subFolders.map((sub, idx) => {
          const subFiles = allFiles
            .filter(f => f.parentId === sub.id && (f.type === 'video' || videoExts.includes((f.extension || '').toLowerCase())))
            .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
          const lessons: Lesson[] = subFiles.map((file, lIdx) => ({
            id: 'lesson-' + Date.now() + '-' + idx + '-' + lIdx,
            title: file.name.replace(/\.[^/.]+$/, ""),
            duration: '15:00',
            fileId: file.id,
            order: lIdx + 1,
            isCompleted: false,
            timestamps: file.timestamps || [],
            subtitles: file.subtitles || []
          }));
          return {
            id: 'mod-' + Date.now() + '-' + idx,
            title: sub.name,
            order: idx + 1,
            lessons
          };
        }).filter(m => m.lessons.length > 0);
      }

      if (modules.length === 0) {
        const rootVideos = allFiles
          .filter(f => f.parentId === folder.id && (f.type === 'video' || videoExts.includes((f.extension || '').toLowerCase())))
          .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));

        if (rootVideos.length > 0) {
          modules = [
            {
              id: 'mod-' + Date.now() + '-1',
              title: folder.name,
              order: 1,
              lessons: rootVideos.map((file, lIdx) => ({
                id: 'lesson-' + Date.now() + '-1-' + lIdx,
                title: file.name.replace(/\.[^/.]+$/, ""),
                duration: '15:00',
                fileId: file.id,
                order: lIdx + 1,
                isCompleted: false,
                timestamps: file.timestamps || [],
                subtitles: file.subtitles || []
              }))
            }
          ];
        }
      }

      const totalLessonsInModules = modules.reduce((acc, m) => acc + m.lessons.length, 0);
      if (totalLessonsInModules > 0) {
        const parentFolder = allFolders.find(f => f.id === folder.parentId);
        const category = parentFolder && !rootFolderIds.has(parentFolder.id) ? parentFolder.name : 'Geral';
        const cover = this.findFolderImageCover(folder.id) || 'https://images.unsplash.com/photo-1516321318423-f06f85e504b3?w=800&auto=format&fit=crop&q=60';
        const cleanTitle = folder.name.replace(/^[🎓📚💻🎥🎬\s]+/, '').trim();

        const newCourse: Course = {
          id: 'course-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7),
          title: cleanTitle || folder.name,
          description: folder.description || '',
          coverImage: cover,
          category,
          folderId: folder.id,
          modules,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        };

        this.data.courses.push(newCourse);
        importedCount++;
      }
    }

    this.syncCoursesWithFolderStructure();

    for (const c of this.data.courses) {
      const prev = prevLessonCounts.get(c.id);
      if (prev !== undefined) {
        const curr = (c.modules || []).reduce((acc, m) => acc + (m.lessons || []).length, 0);
        if (curr !== prev) {
          updatedCount++;
        }
      }
    }

    this.save(this.data);

    return {
      importedCount,
      updatedCount,
      totalCourses: this.data.courses.length,
      courses: this.data.courses
    };
  }

  // ---------------- SYNC BOOKS FROM ROOT FOLDER ----------------
  public syncBooksFromRootFolder(): {
    importedCount: number;
    updatedCount: number;
    totalBooks: number;
    books: Book[];
  } {
    if (!this.data.books) this.data.books = [];
    const rootAliases = ['livros e audiolivros', 'livros & audiolivros', 'livros', 'audiolivros', 'ebooks'];
    const rootFolders = this.findLibraryRootFolders(rootAliases);

    if (rootFolders.length === 0) {
      return {
        importedCount: 0,
        updatedCount: 0,
        totalBooks: this.data.books.length,
        books: this.data.books
      };
    }

    const rootFolderIds = new Set(rootFolders.map(r => r.id));
    const allBookFolderIds = this.collectDescendantFolderIds(Array.from(rootFolderIds));
    const allFolders = (this.data.folders || []).filter(f => !f.isTrash);
    const allFiles = (this.data.files || []).filter(f => !f.isTrash);
    const audioExts = ['mp3', 'm4a', 'flac', 'wav', 'ogg', 'aac', 'opus'];
    const ebookExts = ['epub', 'pdf', 'mobi', 'azw', 'azw3'];

    let importedCount = 0;
    let updatedCount = 0;

    const prevChapterCounts = new Map<string, number>();
    for (const b of this.data.books) {
      prevChapterCounts.set(b.id, (b.chapters || []).length);
    }

    const candidateFolders = allFolders.filter(f => 
      allBookFolderIds.has(f.id) && !rootFolderIds.has(f.id)
    );

    for (const folder of candidateFolders) {
      const existingBook = this.data.books.find(b => b.folderId === folder.id);
      if (existingBook) {
        continue;
      }

      const audioFiles = allFiles.filter(f => 
        f.parentId === folder.id && (f.type === 'audio' || audioExts.includes((f.extension || '').toLowerCase()))
      ).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));

      const ebookFiles = allFiles.filter(f => 
        f.parentId === folder.id && (
          f.type === 'pdf' || 
          f.type === 'ebook' || 
          ebookExts.includes((f.extension || '').toLowerCase()) || 
          /\.(epub|pdf|mobi|azw3?)$/i.test(f.name || '')
        )
      );

      if (audioFiles.length === 0 && ebookFiles.length === 0) {
        continue;
      }

      let parsedTitle = folder.name.replace(/^[📚📖🎧\s]+/, '').trim();
      let parsedAuthor = 'Autor Desconhecido';
      if (parsedTitle.includes(' - ')) {
        const parts = parsedTitle.split(' - ');
        parsedAuthor = parts[0].trim();
        parsedTitle = parts.slice(1).join(' - ').trim();
      }

      const totalBytes = audioFiles.reduce((acc, f) => acc + f.size, 0) + ebookFiles.reduce((acc, f) => acc + f.size, 0);
      const autoSizeFormatted = totalBytes > 0 
        ? (totalBytes / (1024 * 1024)).toFixed(1) + ' MB' 
        : '120 MB';

      const chapters: BookChapter[] = audioFiles.map((audio, idx) => {
        const chapterDuration = getOrEstimateAudioDurationString(audio);
        return {
          id: 'chap-' + Date.now() + '-' + idx,
          title: audio.name.replace(/\.[^/.]+$/, ""),
          duration: chapterDuration,
          fileId: audio.id,
          order: idx + 1,
          isCompleted: false,
          lastPositionSeconds: 0,
          timestamps: audio.timestamps || [],
          notes: ''
        };
      });

      const totalAudioSeconds = chapters.reduce((acc, c) => acc + parseDurationStringToSeconds(c.duration), 0);
      const computedTotalDuration = totalAudioSeconds > 0 ? formatTotalBookDuration(totalAudioSeconds) : undefined;

      const parentFolder = allFolders.find(f => f.id === folder.parentId);
      const category = parentFolder && !rootFolderIds.has(parentFolder.id) ? parentFolder.name : 'Desenvolvimento Pessoal';
      const cover = this.findFolderImageCover(folder.id) || 'https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?w=800&auto=format&fit=crop&q=60';

      const newBook: Book = {
        id: 'book-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7),
        title: parsedTitle || folder.name,
        author: parsedAuthor,
        narrationType: chapters.length === 0 && ebookFiles.length > 0 ? 'Digital' : 'Humana',
        version: chapters.length === 0 && ebookFiles.length > 0 ? 'Edição Digital' : 'Estúdio de áudio',
        totalDuration: computedTotalDuration,
        saga: 'N/A',
        fileSizeFormatted: autoSizeFormatted,
        category,
        genre: 'Geral',
        language: 'Português',
        description: folder.description || '',
        folderId: folder.id,
        coverImage: cover,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        format: chapters.length > 0 && ebookFiles.length > 0 ? 'bundle' : chapters.length > 0 ? 'audiobook' : 'ebook',
        ebookFileId: ebookFiles[0]?.id || undefined,
        chapters
      };

      this.data.books.push(newBook);
      importedCount++;
    }

    this.syncBooksWithFolderStructure();

    for (const b of this.data.books) {
      const prev = prevChapterCounts.get(b.id);
      if (prev !== undefined) {
        const curr = (b.chapters || []).length;
        if (curr !== prev) {
          updatedCount++;
        }
      }
    }

    this.save(this.data);

    return {
      importedCount,
      updatedCount,
      totalBooks: this.data.books.length,
      books: this.data.books
    };
  }

  // ---------------- SYNC COMICS FROM ROOT FOLDER ----------------
  public syncComicsFromRootFolder(): {
    importedCount: number;
    updatedCount: number;
    totalComics: number;
    comics: ComicBook[];
  } {
    if (!this.data.comics) this.data.comics = [];
    const rootAliases = ["hq's", 'hqs', 'hqs e mangás', 'hqs & mangas', 'quadrinhos', 'mangás', 'mangas'];
    const rootFolders = this.findLibraryRootFolders(rootAliases);

    if (rootFolders.length === 0) {
      return {
        importedCount: 0,
        updatedCount: 0,
        totalComics: this.data.comics.length,
        comics: this.data.comics
      };
    }

    const rootFolderIds = new Set(rootFolders.map(r => r.id));
    const allComicFolderIds = this.collectDescendantFolderIds(Array.from(rootFolderIds));
    const allFolders = (this.data.folders || []).filter(f => !f.isTrash);
    const allFiles = (this.data.files || []).filter(f => !f.isTrash);
    const comicExts = ['cbr', 'cbz', 'pdf', 'zip', 'epub'];

    let importedCount = 0;
    let updatedCount = 0;

    const prevIssueCounts = new Map<string, number>();
    for (const c of this.data.comics) {
      prevIssueCounts.set(c.id, (c.issues || []).length);
    }

    const candidateFolders = allFolders.filter(f => 
      allComicFolderIds.has(f.id) && !rootFolderIds.has(f.id)
    );

    for (const folder of candidateFolders) {
      const existing = this.data.comics.find(c => c.folderId === folder.id);
      if (existing) {
        continue;
      }

      const comicFiles = allFiles.filter(f => 
        f.parentId === folder.id &&
        (f.type === 'comic' || f.type === 'ebook' || comicExts.includes((f.extension || '').toLowerCase()) || /\.(cbr|cbz|pdf|epub)$/i.test(f.name))
      ).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));

      if (comicFiles.length === 0) {
        continue;
      }

      const issues: ComicIssue[] = comicFiles.map((file, idx) => ({
        id: 'issue-' + Date.now() + '-' + idx,
        title: file.name.replace(/\.[^/.]+$/, ""),
        issueNumber: idx + 1,
        fileId: file.id,
        order: idx + 1,
        isCompleted: false,
        currentPage: 0
      }));

      const parentFolder = allFolders.find(f => f.id === folder.parentId);
      const category = parentFolder && !rootFolderIds.has(parentFolder.id) ? parentFolder.name : 'Super-Heróis';
      const cover = this.findFolderImageCover(folder.id) || 'https://images.unsplash.com/photo-1607604276583-eef5d076aa5f?w=800&auto=format&fit=crop&q=60';
      const cleanTitle = folder.name.replace(/^[💥🦸‍♂️📚\s]+/, '').trim();

      const newComic: ComicBook = {
        id: 'comic-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7),
        title: cleanTitle || folder.name,
        description: folder.description || '',
        category,
        publisher: 'Indie / Autoral',
        author: '',
        artist: '',
        folderId: folder.id,
        coverImage: cover,
        status: 'reading',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        issues
      };

      this.data.comics.push(newComic);
      importedCount++;
    }

    this.syncComicsWithFolderStructure();

    for (const c of this.data.comics) {
      const prev = prevIssueCounts.get(c.id);
      if (prev !== undefined) {
        const curr = (c.issues || []).length;
        if (curr !== prev) {
          updatedCount++;
        }
      }
    }

    this.save(this.data);

    return {
      importedCount,
      updatedCount,
      totalComics: this.data.comics.length,
      comics: this.data.comics
    };
  }

  // ---------------- SYNC VIDEOS FROM ROOT FOLDER ----------------
  public syncVideosFromRootFolder(): {
    importedCount: number;
    updatedCount: number;
    totalVideos: number;
    videos: MovieVideo[];
  } {
    if (!this.data.videos) this.data.videos = [];
    const rootAliases = ['filmes', 'filme', 'cinema', 'movies', 'filmes e cinema', 'filmes & cinema', 'longas', 'filmes e videos', 'filmes e vídeos'];
    const rootFolders = this.findLibraryRootFolders(rootAliases);

    if (rootFolders.length === 0) {
      return {
        importedCount: 0,
        updatedCount: 0,
        totalVideos: this.data.videos.length,
        videos: this.data.videos
      };
    }

    const rootFolderIds = new Set(rootFolders.map(r => r.id));
    const allVideoFolderIds = this.collectDescendantFolderIds(Array.from(rootFolderIds));
    const allFolders = (this.data.folders || []).filter(f => !f.isTrash);
    const allFiles = (this.data.files || []).filter(f => !f.isTrash);
    const videoExts = ['mp4', 'mkv', 'webm', 'mov', 'avi', 'm4v', 'ts', 'flv', 'wmv'];

    const movieFiles = allFiles.filter(f => 
      allVideoFolderIds.has(f.parentId || '') &&
      (f.type === 'video' || videoExts.includes((f.extension || '').toLowerCase()))
    );

    let importedCount = 0;
    let updatedCount = 0;

    for (const file of movieFiles) {
      let existing = this.data.videos.find(v => v.fileId === file.id);

      if (existing) {
        if (file.parentId && existing.folderId !== file.parentId) {
          existing.folderId = file.parentId;
          existing.updatedAt = new Date().toISOString();
          updatedCount++;
        }
        if ((!existing.subtitles || existing.subtitles.length === 0) && file.subtitles && file.subtitles.length > 0) {
          existing.subtitles = file.subtitles;
          existing.updatedAt = new Date().toISOString();
          updatedCount++;
        }
        continue;
      }

      const parentFolder = allFolders.find(f => f.id === file.parentId);
      const cleanFileName = file.name.replace(/\.[^/.]+$/, '').replace(/^[🎬🎥🎞️📽️\s]+/, '').trim();
      
      const yearMatch = file.name.match(/(?:[\[\(\.\s_-])(19\d\d|20\d\d)(?:[\]\)\.\s_-]|$)/);
      const year = yearMatch ? parseInt(yearMatch[1], 10) : undefined;

      let cleanTitle = cleanFileName
        .replace(/(?:[\[\(\.\s_-])(19\d\d|20\d\d)(?:[\]\)\.\s_-].*)?$/, '')
        .replace(/(?:1080p|720p|4k|2160p|bluray|bdrip|web-dl|webrip|x264|x265|hevc|aac|dts).*/i, '')
        .replace(/[\._]/g, ' ')
        .trim();

      if (!cleanTitle) cleanTitle = cleanFileName;

      // Evitar duplicações se já existe um filme cadastrado com o mesmo título e pasta
      const existingByTitleAndFolder = this.data.videos.find(v => 
        (v.folderId === file.parentId || (!v.folderId && file.parentId === rootFolders[0].id)) &&
        v.title.toLowerCase().trim() === cleanTitle.toLowerCase().trim() &&
        (!v.year || !year || v.year === year)
      );

      if (existingByTitleAndFolder) {
        if (!existingByTitleAndFolder.fileId || existingByTitleAndFolder.fileId !== file.id) {
          existingByTitleAndFolder.fileId = file.id;
          existingByTitleAndFolder.updatedAt = new Date().toISOString();
          updatedCount++;
        }
        continue;
      }

      const folderCover = file.parentId ? this.findFolderImageCover(file.parentId) : undefined;
      const defaultCover = folderCover || 'https://images.unsplash.com/photo-1536440136628-849c177e76a1?w=800&auto=format&fit=crop&q=60';
      const category = parentFolder && !rootFolderIds.has(parentFolder.id) ? parentFolder.name : 'Filmes';

      const newVideo: MovieVideo = {
        id: 'movie-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7),
        title: cleanTitle,
        titlePt: cleanTitle,
        description: parentFolder?.description || '',
        coverImage: defaultCover,
        category,
        year,
        folderId: file.parentId || rootFolders[0].id,
        fileId: file.id,
        timestamps: file.timestamps || [],
        subtitles: file.subtitles || [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

      this.data.videos.push(newVideo);
      importedCount++;
    }

    this.syncVideosWithFolderStructure();
    this.save(this.data);

    return {
      importedCount,
      updatedCount,
      totalVideos: this.data.videos.length,
      videos: this.data.videos
    };
  }

  // ---------------- SYNC PERSONAL VIDEOS & PHOTOS FROM ROOT FOLDER ----------------
  public syncPersonalVideosFromRootFolder(): {
    importedCount: number;
    updatedCount: number;
    totalVideos: number;
    videos: PersonalVideo[];
  } {
    if (!this.data.personalVideos) this.data.personalVideos = [];
    const rootAliases = [
      'videos e midias pessoais',
      'vídeos e mídias pessoais',
      'videos e midias',
      'vídeos e mídias',
      'midias pessoais',
      'mídias pessoais',
      'videos pessoais',
      'vídeos pessoais',
      'fotos pessoais',
      'fotos e videos',
      'fotos e vídeos',
      'gravacoes',
      'gravações',
      'home videos',
      'familia',
      'família',
      'pessoal'
    ];
    let rootFolders = this.findLibraryRootFolders(rootAliases);

    if (rootFolders.length === 0) {
      const createdRoot = this.getOrCreatePersonalVideosFolder();
      rootFolders = [createdRoot];
    }

    const rootFolderIds = new Set(rootFolders.map(r => r.id));
    const allPersonalFolderIds = this.collectDescendantFolderIds(Array.from(rootFolderIds));
    const allFolders = (this.data.folders || []).filter(f => !f.isTrash);
    const allFiles = (this.data.files || []).filter(f => !f.isTrash);
    const videoExts = new Set(['mp4', 'mkv', 'webm', 'mov', 'avi', 'm4v', 'ts', 'flv', 'wmv']);
    const imageExts = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif', 'heic', 'heif']);
    const coverBaseNames = new Set(['cover', 'poster', 'folder', 'thumb', 'capa']);

    const isVideoFile = (f: DriveItem) =>
      f.type === 'video' || videoExts.has((f.extension || '').toLowerCase());
    const isImageFile = (f: DriveItem) =>
      f.type === 'image' || imageExts.has((f.extension || '').toLowerCase());

    const personalFiles = allFiles.filter(f =>
      allPersonalFolderIds.has(f.parentId || '') &&
      (isVideoFile(f) || isImageFile(f))
    );

    // Map folders that contain videos so explicit cover.* files aren't duplicated as standalone photos
    const foldersWithVideos = new Set<string>();
    const explicitCoverByFolder = new Map<string, string>();
    for (const f of personalFiles) {
      if (f.parentId && isVideoFile(f)) {
        foldersWithVideos.add(f.parentId);
      }
    }
    for (const f of personalFiles) {
      if (f.parentId && isImageFile(f)) {
        const baseName = f.name.replace(/\.[^/.]+$/, '').toLowerCase().trim();
        if (coverBaseNames.has(baseName) && !explicitCoverByFolder.has(f.parentId)) {
          explicitCoverByFolder.set(f.parentId, `/api/stream/${f.id}`);
        }
      }
    }

    let importedCount = 0;
    let updatedCount = 0;

    for (const file of personalFiles) {
      const isPhoto = isImageFile(file);
      const baseName = file.name.replace(/\.[^/.]+$/, '').toLowerCase().trim();
      if (isPhoto && file.parentId && foldersWithVideos.has(file.parentId) && coverBaseNames.has(baseName)) {
        continue;
      }

      const existing = this.data.personalVideos.find(v => v.fileId === file.id);

      if (existing) {
        let modified = false;
        if (file.parentId && existing.folderId !== file.parentId) {
          existing.folderId = file.parentId;
          modified = true;
        }
        if (!existing.mediaType) {
          existing.mediaType = isPhoto ? 'photo' : 'video';
          modified = true;
        }
        if (isPhoto && (!existing.coverImage || existing.coverImage.includes('photo-1518709268805-4e9042af9f23'))) {
          existing.coverImage = `/api/stream/${file.id}`;
          modified = true;
        }
        if (modified) {
          existing.updatedAt = new Date().toISOString();
          updatedCount++;
        }
        continue;
      }

      const parentFolder = allFolders.find(f => f.id === file.parentId);
      const cleanFileName = file.name.replace(/\.[^/.]+$/, '').replace(/^[🎬🎥🎞️📽️📹📼📷📸🖼️\s]+/, '').trim();

      const dateMatch = file.name.match(/(\d{4}[-_.]\d{2}[-_.]\d{2})/);
      const date = dateMatch ? dateMatch[1].replace(/[_.]/g, '-') : undefined;

      // Evitar duplicações se já existe um item pessoal cadastrado com o mesmo título e pasta
      const existingByTitleAndFolder = this.data.personalVideos.find(v =>
        (v.folderId === file.parentId || (!v.folderId && file.parentId === rootFolders[0].id)) &&
        v.title.toLowerCase().trim() === cleanFileName.toLowerCase().trim()
      );

      if (existingByTitleAndFolder) {
        if (!existingByTitleAndFolder.fileId || existingByTitleAndFolder.fileId !== file.id) {
          existingByTitleAndFolder.fileId = file.id;
          existingByTitleAndFolder.mediaType = isPhoto ? 'photo' : 'video';
          if (isPhoto) {
            existingByTitleAndFolder.coverImage = `/api/stream/${file.id}`;
          }
          existingByTitleAndFolder.updatedAt = new Date().toISOString();
          updatedCount++;
        }
        continue;
      }

      const explicitCover = file.parentId ? explicitCoverByFolder.get(file.parentId) : undefined;
      const coverImage = isPhoto ? `/api/stream/${file.id}` : (explicitCover || '');
      const category = parentFolder && !rootFolderIds.has(parentFolder.id) ? parentFolder.name : 'Memórias & Momentos';

      const newItem: PersonalVideo = {
        id: (isPhoto ? 'personal-pic-' : 'personal-vid-') + Date.now() + '-' + Math.random().toString(36).substring(2, 7),
        title: cleanFileName,
        mediaType: isPhoto ? 'photo' : 'video',
        date,
        category,
        tags: [],
        description: parentFolder?.description || '',
        coverImage,
        folderId: file.parentId || rootFolders[0].id,
        fileId: file.id,
        duration: isPhoto ? '' : '00:00',
        timestamps: isPhoto ? [] : (file.timestamps || []),
        subtitles: isPhoto ? [] : (file.subtitles || []),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

      this.data.personalVideos.push(newItem);
      importedCount++;
    }

    this.syncPersonalVideosWithFolderStructure();
    this.save(this.data);

    return {
      importedCount,
      updatedCount,
      totalVideos: this.data.personalVideos.length,
      videos: this.data.personalVideos
    };
  }

  // ---------------- SYNC RECEITAS FROM ROOT FOLDER ----------------
  public syncRecipesFromRootFolder(): {
    importedCount: number;
    updatedCount: number;
    totalRecipes: number;
    recipes: RecipeVideo[];
  } {
    if (!this.data.recipes) this.data.recipes = [];
    const rootAliases = [
      'receitas',
      'receita',
      'receitas e culinaria',
      'receitas & culinaria',
      'receitas e culinária',
      'receitas & culinária',
      'culinaria',
      'culinária',
      'gastronomia',
      'cozinha',
      'recipes',
      'cooking'
    ];
    let rootFolders = this.findLibraryRootFolders(rootAliases);

    if (rootFolders.length === 0) {
      const createdRoot = this.getOrCreateRecipeFolder();
      rootFolders = [createdRoot];
    }

    const rootFolderIds = new Set(rootFolders.map(r => r.id));
    const allRecipeFolderIds = this.collectDescendantFolderIds(Array.from(rootFolderIds));
    const allFolders = (this.data.folders || []).filter(f => !f.isTrash);
    const allFiles = (this.data.files || []).filter(f => !f.isTrash);
    const videoExts = ['mp4', 'mkv', 'webm', 'mov', 'avi', 'm4v', 'ts', 'flv', 'wmv'];

    const deletedRecipeFileIds = new Set(this.data.settings?.deletedRecipeFileIds || []);
    const recipeFiles = allFiles.filter(f =>
      allRecipeFolderIds.has(f.parentId || '') &&
      !deletedRecipeFileIds.has(f.id) &&
      (f.type === 'video' || videoExts.includes((f.extension || '').toLowerCase()))
    );

    let importedCount = 0;
    let updatedCount = 0;

    for (const file of recipeFiles) {
      const existing = this.data.recipes.find(r => r.fileId === file.id);

      if (existing) {
        if (file.parentId && existing.folderId !== file.parentId) {
          existing.folderId = file.parentId;
          existing.updatedAt = new Date().toISOString();
          updatedCount++;
        }
        continue;
      }

      const parentFolder = allFolders.find(f => f.id === file.parentId);
      const cleanFileName = file.name.replace(/\.[^/.]+$/, '').replace(/^[🍳🍲🥘🍰🍝🎬🎥🎞️📽️📹📼\s]+/, '').trim();

      const existingByTitleAndFolder = this.data.recipes.find(r =>
        (r.folderId === file.parentId || (!r.folderId && file.parentId === rootFolders[0].id)) &&
        r.title.toLowerCase().trim() === cleanFileName.toLowerCase().trim()
      );

      if (existingByTitleAndFolder) {
        if (!existingByTitleAndFolder.fileId || existingByTitleAndFolder.fileId !== file.id) {
          existingByTitleAndFolder.fileId = file.id;
          existingByTitleAndFolder.updatedAt = new Date().toISOString();
          updatedCount++;
        }
        continue;
      }

      const folderCover = file.parentId ? this.findFolderImageCover(file.parentId) : undefined;
      const defaultCover = folderCover || 'https://images.unsplash.com/photo-1504674900247-0877df9cc836?w=800&auto=format&fit=crop&q=60';
      const category = parentFolder && !rootFolderIds.has(parentFolder.id) ? parentFolder.name : 'Outros';

      const newRecipe: RecipeVideo = {
        id: 'recipe-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7),
        title: cleanFileName,
        category,
        tags: [],
        difficulty: 'facil',
        ingredients: [],
        instructions: '',
        sourcePlatform: 'local',
        description: parentFolder?.description || '',
        coverImage: defaultCover,
        folderId: file.parentId || rootFolders[0].id,
        fileId: file.id,
        timestamps: file.timestamps || [],
        subtitles: file.subtitles || [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

      this.data.recipes.push(newRecipe);
      importedCount++;
    }

    this.syncRecipesWithFolderStructure();
    this.save(this.data);

    return {
      importedCount,
      updatedCount,
      totalRecipes: this.data.recipes.length,
      recipes: this.data.recipes
    };
  }

  // ---------------- SYNC SERIES FROM ROOT FOLDER ----------------
  public syncSeriesFromRootFolder(): {
    importedCount: number;
    updatedCount: number;
    totalSeries: number;
    series: SeriesShow[];
  } {
    if (!this.data.series) this.data.series = [];
    const rootAliases = ['séries e animes', 'series e animes', 'séries & animes', 'series & animes', 'séries', 'series', 'animes'];
    const rootFolders = this.findLibraryRootFolders(rootAliases);

    if (rootFolders.length === 0) {
      return {
        importedCount: 0,
        updatedCount: 0,
        totalSeries: this.data.series.length,
        series: this.data.series
      };
    }

    const rootFolderIds = new Set(rootFolders.map(r => r.id));
    const allSeriesFolderIds = this.collectDescendantFolderIds(Array.from(rootFolderIds));
    const allFolders = (this.data.folders || []).filter(f => !f.isTrash);
    const allFiles = (this.data.files || []).filter(f => !f.isTrash);
    const videoExts = ['mp4', 'mkv', 'webm', 'mov', 'avi', 'm4v', 'ts', 'flv', 'wmv'];

    let importedCount = 0;
    let updatedCount = 0;

    const prevEpisodeCounts = new Map<string, number>();
    for (const s of this.data.series) {
      const epCount = (s.seasons || []).reduce((acc, sea) => acc + (sea.episodes || []).length, 0);
      prevEpisodeCounts.set(s.id, epCount);
    }

    const candidateFolders = allFolders.filter(f => 
      allSeriesFolderIds.has(f.id) && !rootFolderIds.has(f.id)
    );

    for (const folder of candidateFolders) {
      const parentIsSeries = this.data.series.some(s => s.folderId === folder.parentId);
      if (parentIsSeries) {
        continue;
      }

      const existing = this.data.series.find(s => s.folderId === folder.id);
      if (existing) {
        continue;
      }

      const hasDirectVideos = allFiles.some(f => 
        f.parentId === folder.id && (f.type === 'video' || videoExts.includes((f.extension || '').toLowerCase()))
      );

      const subFolderIds = new Set(allFolders.filter(f => f.parentId === folder.id).map(f => f.id));
      const hasSubfolderVideos = allFiles.some(f => 
        subFolderIds.has(f.parentId || '') && (f.type === 'video' || videoExts.includes((f.extension || '').toLowerCase()))
      );

      if (!hasDirectVideos && !hasSubfolderVideos) {
        continue;
      }

      const parentFolder = allFolders.find(f => f.id === folder.parentId);
      const category = parentFolder && !rootFolderIds.has(parentFolder.id) ? parentFolder.name : 'Séries de TV';
      const cover = this.findFolderImageCover(folder.id) || 'https://images.unsplash.com/photo-1574375927938-d5a98e8ffe85?w=800&auto=format&fit=crop&q=60';
      const cleanTitle = folder.name.replace(/^[📺🍿🎬\s]+/, '').trim();

      const newSeries: SeriesShow = {
        id: 'series-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7),
        title: cleanTitle || folder.name,
        category,
        description: folder.description || '',
        coverImage: cover,
        folderId: folder.id,
        status: 'watching',
        seasons: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

      this.data.series.push(newSeries);
      importedCount++;
    }

    this.syncSeriesWithFolderStructure();

    for (const s of this.data.series) {
      const prev = prevEpisodeCounts.get(s.id);
      if (prev !== undefined) {
        const curr = (s.seasons || []).reduce((acc, sea) => acc + (sea.episodes || []).length, 0);
        if (curr !== prev) {
          updatedCount++;
        }
      }
    }

    this.save(this.data);

    return {
      importedCount,
      updatedCount,
      totalSeries: this.data.series.length,
      series: this.data.series
    };
  }

  // ---------------- SYNC AUDIO SHOWS FROM ROOT FOLDER ----------------
  public syncAudioShowsFromRootFolder(): {
    importedCount: number;
    updatedCount: number;
    totalShows: number;
    shows: AudioShow[];
  } {
    if (!this.data.audioShows) this.data.audioShows = [];
    const rootAliases = ['musicas e podcasts', 'músicas e podcasts', 'musicas & podcasts', 'músicas & podcasts', 'músicas', 'musicas', 'podcasts', 'albuns', 'álbuns'];
    const rootFolders = this.findLibraryRootFolders(rootAliases);

    if (rootFolders.length === 0) {
      return {
        importedCount: 0,
        updatedCount: 0,
        totalShows: this.data.audioShows.length,
        shows: this.data.audioShows
      };
    }

    const rootFolderIds = new Set(rootFolders.map(r => r.id));
    const allAudioFolderIds = this.collectDescendantFolderIds(Array.from(rootFolderIds));
    const allFolders = (this.data.folders || []).filter(f => !f.isTrash);
    const allFiles = (this.data.files || []).filter(f => !f.isTrash);
    const audioExts = ['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac', 'opus'];

    let importedCount = 0;
    let updatedCount = 0;

    const prevTrackCounts = new Map<string, number>();
    for (const s of this.data.audioShows) {
      prevTrackCounts.set(s.id, (s.tracks || []).length);
    }

    const candidateFolders = allFolders.filter(f => 
      allAudioFolderIds.has(f.id) && !rootFolderIds.has(f.id)
    );

    for (const folder of candidateFolders) {
      const existing = this.data.audioShows.find(s => s.folderId === folder.id);
      if (existing) {
        continue;
      }

      const audioFiles = allFiles.filter(f => 
        f.parentId === folder.id && (f.type === 'audio' || audioExts.includes((f.extension || '').toLowerCase()))
      );

      if (audioFiles.length === 0) {
        continue;
      }

      let parsedTitle = folder.name.replace(/^[🎧🎵🎙️📻\s]+/, '').trim();
      let parsedArtist = undefined;
      if (parsedTitle.includes(' - ')) {
        const parts = parsedTitle.split(' - ');
        parsedArtist = parts[0].trim();
        parsedTitle = parts.slice(1).join(' - ').trim();
      }

      const parentFolder = allFolders.find(f => f.id === folder.parentId);
      const category = parentFolder && !rootFolderIds.has(parentFolder.id) ? parentFolder.name : 'Álbuns de Música';
      const cover = this.findFolderImageCover(folder.id) || 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=800&auto=format&fit=crop&q=60';

      const newShow: AudioShow = {
        id: 'show-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7),
        title: parsedTitle || folder.name,
        artist: parsedArtist,
        showType: 'music_album',
        category,
        description: folder.description || '',
        coverImage: cover,
        folderId: folder.id,
        tracks: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

      this.data.audioShows.push(newShow);
      importedCount++;
    }

    this.syncAudioShowsWithFolderStructure();

    for (const s of this.data.audioShows) {
      const prev = prevTrackCounts.get(s.id);
      if (prev !== undefined) {
        const curr = (s.tracks || []).length;
        if (curr !== prev) {
          updatedCount++;
        }
      }
    }

    this.save(this.data);

    return {
      importedCount,
      updatedCount,
      totalShows: this.data.audioShows.length,
      shows: this.data.audioShows
    };
  }

  public createAdultVideo(data: Partial<AdultVideo> & { title: string }): AdultVideo {
    if (!this.data.adultVideos) this.data.adultVideos = [];
    const newVideo: AdultVideo = {
      id: 'adult-vid-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7),
      title: data.title,
      description: data.description,
      coverImage: data.coverImage,
      category: data.category || 'Longas-Metragens',
      studio: data.studio,
      performers: data.performers,
      aka: data.aka?.trim() || undefined,
      year: data.year,
      duration: data.duration,
      durationSeconds: data.durationSeconds,
      folderId: data.folderId,
      fileId: data.fileId,
      tags: data.tags || [],
      isFavorite: !!data.isFavorite,
      lastPositionSeconds: 0,
      isCompleted: false,
      rating: data.rating,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    this.data.adultVideos.push(newVideo);
    this.syncAdultVideosWithFolderStructure();
    this.save(this.data);
    return newVideo;
  }

  public updateAdultVideo(video: AdultVideo): AdultVideo {
    if (!this.data.adultVideos) this.data.adultVideos = [];
    const idx = this.data.adultVideos.findIndex(v => v.id === video.id);
    if (idx >= 0) {
      this.data.adultVideos[idx] = {
        ...video,
        updatedAt: new Date().toISOString()
      };
      this.syncAdultVideosWithFolderStructure();
      this.save(this.data);
      return this.data.adultVideos[idx];
    }
    return video;
  }

  public deleteAdultVideo(id: string): boolean {
    if (!this.data.adultVideos) return false;
    const initialLen = this.data.adultVideos.length;
    this.data.adultVideos = this.data.adultVideos.filter(v => v.id !== id);
    if (this.data.adultVideos.length !== initialLen) {
      this.save(this.data);
      return true;
    }
    return false;
  }

  public updateAdultVideoProgress(videoId: string, seconds: number, isCompleted?: boolean): boolean {
    const video = this.getAdultVideoById(videoId);
    if (!video) return false;
    video.lastPositionSeconds = seconds;
    if (isCompleted !== undefined) {
      video.isCompleted = isCompleted;
    }
    video.updatedAt = new Date().toISOString();
    this.save(this.data);
    return true;
  }

  public toggleAdultVideoFavorite(id: string): boolean {
    const video = this.getAdultVideoById(id);
    if (!video) return false;
    video.isFavorite = !video.isFavorite;
    video.updatedAt = new Date().toISOString();
    this.save(this.data);
    return !!video.isFavorite;
  }

  public getAdultCategories(): string[] {
    if (!this.data.adultCategories || this.data.adultCategories.length === 0) {
      this.data.adultCategories = [
        'Longas-Metragens',
        'Cenas & Clipes',
        'Estúdios',
        'Amador & Autoral',
        'VR & 360°',
        'Paródias',
        'Clássicos',
        'Outros'
      ];
    }
    return this.data.adultCategories;
  }

  public addAdultCategory(category: string): string[] {
    const trimmed = category.trim();
    if (!trimmed) return this.getAdultCategories();
    const categories = this.getAdultCategories();
    if (!categories.includes(trimmed)) {
      categories.push(trimmed);
      this.data.adultCategories = categories;
      this.save(this.data);
    }
    return this.data.adultCategories;
  }

  public updateAdultCategory(oldCategory: string, newCategory: string): string[] {
    const trimmedNew = newCategory.trim();
    if (!trimmedNew) return this.getAdultCategories();
    const categories = this.getAdultCategories();
    const idx = categories.indexOf(oldCategory);
    if (idx >= 0) {
      categories[idx] = trimmedNew;
      if (this.data.adultVideos) {
        this.data.adultVideos.forEach(v => {
          if (v.category === oldCategory) v.category = trimmedNew;
        });
      }
      this.data.adultCategories = categories;
      this.save(this.data);
    }
    return this.data.adultCategories;
  }

  public deleteAdultCategory(category: string): string[] {
    const categories = this.getAdultCategories();
    this.data.adultCategories = categories.filter(c => c !== category);
    this.save(this.data);
    return this.data.adultCategories;
  }

  // ---------------- ADULT PERFORMERS CRUD ----------------
  public getAdultPerformers(): AdultPerformer[] {
    if (!this.data.adultPerformers) this.data.adultPerformers = [];
    return this.data.adultPerformers;
  }

  public getAdultPerformerById(id: string): AdultPerformer | undefined {
    return (this.data.adultPerformers || []).find(p => p.id === id);
  }

  public createAdultPerformer(data: Partial<AdultPerformer> & { name: string }): AdultPerformer {
    if (!this.data.adultPerformers) this.data.adultPerformers = [];
    const newPerformer: AdultPerformer = {
      id: 'performer-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7),
      name: data.name.trim(),
      aka: data.aka?.trim() || undefined,
      photoUrl: data.photoUrl?.trim() || undefined,
      bio: data.bio?.trim() || undefined,
      gender: data.gender || 'female',
      nationality: data.nationality?.trim() || undefined,
      birthDate: data.birthDate?.trim() || undefined,
      rating: data.rating,
      isFavorite: !!data.isFavorite,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    this.data.adultPerformers.push(newPerformer);
    this.save(this.data);
    return newPerformer;
  }

  public updateAdultPerformer(performer: AdultPerformer): AdultPerformer {
    if (!this.data.adultPerformers) this.data.adultPerformers = [];
    const idx = this.data.adultPerformers.findIndex(p => p.id === performer.id);
    if (idx >= 0) {
      this.data.adultPerformers[idx] = {
        ...performer,
        updatedAt: new Date().toISOString()
      };
      this.save(this.data);
      return this.data.adultPerformers[idx];
    }
    return performer;
  }

  public deleteAdultPerformer(id: string): boolean {
    if (!this.data.adultPerformers) return false;
    const initialLen = this.data.adultPerformers.length;
    this.data.adultPerformers = this.data.adultPerformers.filter(p => p.id !== id);
    if (this.data.adultPerformers.length !== initialLen) {
      this.save(this.data);
      return true;
    }
    return false;
  }

  public toggleAdultPerformerFavorite(id: string): boolean {
    const perf = this.getAdultPerformerById(id);
    if (!perf) return false;
    perf.isFavorite = !perf.isFavorite;
    perf.updatedAt = new Date().toISOString();
    this.save(this.data);
    return !!perf.isFavorite;
  }

  // Cloud Sync Manifest export / import
  public exportManifest(): DriveGramSyncManifest {
    this.syncCoursesWithFolderStructure();
    this.syncBooksWithFolderStructure();
    this.syncComicsWithFolderStructure();
    this.syncVideosWithFolderStructure();
    this.syncPersonalVideosWithFolderStructure();
    this.syncRecipesWithFolderStructure();
    this.syncSeriesWithFolderStructure();
    this.syncAudioShowsWithFolderStructure();
    this.syncAdultVideosWithFolderStructure();
    return {
      version: '1.0.0',
      exportedAt: new Date().toISOString(),
      account: {
        phone: this.data.settings.telegramSession ? 'Conectado' : undefined
      },
      folders: this.data.folders,
      files: this.data.files,
      courses: this.data.courses,
      books: this.data.books,
      comics: this.data.comics,
      videos: this.data.videos,
      personalVideos: this.data.personalVideos,
      recipes: this.data.recipes,
      deletedRecipeIds: this.data.settings.deletedRecipeIds,
      deletedRecipeFileIds: this.data.settings.deletedRecipeFileIds,
      series: this.data.series,
      audioShows: this.data.audioShows,
      adultVideos: this.data.adultVideos,
      adultPerformers: this.data.adultPerformers,
      adultVaultSettings: this.data.adultVaultSettings
    };
  }

  public importManifest(manifest: DriveGramSyncManifest): boolean {
    if (!manifest.folders || !manifest.files) return false;
    this.data.folders = manifest.folders;
    this.data.files = manifest.files;
    if (manifest.courses) this.data.courses = manifest.courses;
    if (manifest.books) this.data.books = manifest.books;
    if (manifest.comics) this.data.comics = manifest.comics;
    if (manifest.videos) this.data.videos = manifest.videos;
    if (manifest.personalVideos) this.data.personalVideos = manifest.personalVideos;
    if (manifest.deletedRecipeIds) {
      const merged = new Set([...(this.data.settings.deletedRecipeIds || []), ...manifest.deletedRecipeIds]);
      this.data.settings.deletedRecipeIds = Array.from(merged);
    }
    if (manifest.deletedRecipeFileIds) {
      const mergedFiles = new Set([...(this.data.settings.deletedRecipeFileIds || []), ...manifest.deletedRecipeFileIds]);
      this.data.settings.deletedRecipeFileIds = Array.from(mergedFiles);
    }
    if (manifest.recipes) {
      const deletedSet = new Set(this.data.settings.deletedRecipeIds || []);
      this.data.recipes = manifest.recipes.filter(r => !deletedSet.has(r.id));
    }
    if (manifest.series) this.data.series = manifest.series;
    if (manifest.audioShows) this.data.audioShows = manifest.audioShows;
    if (manifest.adultVideos) this.data.adultVideos = manifest.adultVideos;
    if (manifest.adultPerformers) this.data.adultPerformers = manifest.adultPerformers;
    if (manifest.adultVaultSettings) this.data.adultVaultSettings = manifest.adultVaultSettings;
    this.syncCoursesWithFolderStructure();
    this.syncBooksWithFolderStructure();
    this.syncComicsWithFolderStructure();
    this.syncVideosWithFolderStructure();
    this.syncPersonalVideosWithFolderStructure();
    this.syncRecipesWithFolderStructure();
    this.syncSeriesWithFolderStructure();
    this.syncAudioShowsWithFolderStructure();
    this.syncAdultVideosWithFolderStructure();
    this.data.settings.lastSyncDate = new Date().toISOString();
    this.save(this.data, false);
    return true;
  }

  public reconcileManifest(manifest: DriveGramSyncManifest): { 
    addedFiles: number; 
    addedFolders: number; 
    updated: boolean;
    localHasNewerChanges: boolean;
  } {
    if (!manifest || !manifest.folders || !manifest.files) {
      return { addedFiles: 0, addedFolders: 0, updated: false, localHasNewerChanges: false };
    }

    let addedFolders = 0;
    let addedFiles = 0;
    let updated = false;

    // 1. Reconciliar Pastas: Adicionar pastas remotas que não existem localmente
    const localFolderMap = new Map<string, FolderItem>(this.data.folders.map(f => [f.id, f]));
    for (const rFolder of manifest.folders) {
      if (!localFolderMap.has(rFolder.id)) {
        this.data.folders.push(rFolder);
        localFolderMap.set(rFolder.id, rFolder);
        addedFolders++;
        updated = true;
      }
    }

    // 2. Reconciliar Arquivos: Adicionar arquivos remotos ausentes ou atualizar metadados do Telegram
    const localFileMap = new Map<string, DriveItem>(this.data.files.map(f => [f.id, f]));
    const deletedFileIds = new Set(this.data.settings.deletedFileIds || []);

    for (const rFile of manifest.files) {
      // Nunca ressuscitar arquivos que foram excluídos permanentemente localmente
      if (deletedFileIds.has(rFile.id)) continue;
      // Nunca ressuscitar mensagens fantasmas já deletadas no Telegram
      if (rFile.telegramMeta?.messageId && [125, 167].includes(rFile.telegramMeta.messageId)) continue;
      if (rFile.id === 'file-1787430160455-6qk3x' || rFile.id === 'file-1788801459803-24qwh') continue;

      const localFile = localFileMap.get(rFile.id);
      if (!localFile) {
        if (rFile.telegramMeta?.messageId) {
          const conflicting = wouldCauseTelegramMessageIdCollision(
            this.data.files,
            rFile,
            rFile.telegramMeta.messageId
          );
          if (conflicting) {
            console.warn(
              `[DriveGram Reconcile] Ignorando vínculo messageId=${rFile.telegramMeta.messageId} no arquivo remoto "${rFile.name}" (${rFile.size} bytes) por colisão com "${conflicting.name}" (${conflicting.size} bytes).`
            );
            const sanitizedRemote = { ...rFile, telegramMeta: undefined };
            this.data.files.push(sanitizedRemote);
            localFileMap.set(sanitizedRemote.id, sanitizedRemote);
            addedFiles++;
            updated = true;
            continue;
          }
        }
        this.data.files.push(rFile);
        localFileMap.set(rFile.id, rFile);
        addedFiles++;
        updated = true;
      } else {
        if (rFile.telegramMeta?.messageId && !localFile.telegramMeta?.messageId) {
          const conflicting = wouldCauseTelegramMessageIdCollision(
            this.data.files,
            localFile,
            rFile.telegramMeta.messageId
          );
          if (conflicting) {
            console.warn(
              `[DriveGram Reconcile] Ignorando vínculo messageId=${rFile.telegramMeta.messageId} para "${localFile.name}" (${localFile.size} bytes) por colisão com "${conflicting.name}" (${conflicting.size} bytes).`
            );
          } else {
            localFile.telegramMeta = rFile.telegramMeta;
            updated = true;
          }
        }
      }
    }

    // 3. Reconciliar Coleções Especializadas (Cursos, Livros, HQs, Séries, Músicas/Podcasts, Vídeos, Red Locker)
    const reconcileCollection = <T extends { id: string }>(localList: T[], remoteList: T[] | undefined): boolean => {
      if (!remoteList || !Array.isArray(remoteList)) return false;
      let colUpdated = false;
      const idMap = new Set(localList.map(item => item.id));
      for (const item of remoteList) {
        if (!idMap.has(item.id)) {
          localList.push(item);
          idMap.add(item.id);
          colUpdated = true;
        }
      }
      return colUpdated;
    };

    if (reconcileCollection(this.data.courses, manifest.courses)) updated = true;
    if (reconcileCollection(this.data.books, manifest.books)) updated = true;
    if (reconcileCollection(this.data.comics, manifest.comics)) updated = true;
    if (reconcileCollection(this.data.videos, manifest.videos)) updated = true;
    if (reconcileCollection(this.data.personalVideos, manifest.personalVideos)) updated = true;

    if (Array.isArray(manifest.deletedRecipeIds) && manifest.deletedRecipeIds.length > 0) {
      if (!this.data.settings.deletedRecipeIds) this.data.settings.deletedRecipeIds = [];
      const existingDelSet = new Set(this.data.settings.deletedRecipeIds);
      for (const delId of manifest.deletedRecipeIds) {
        if (!existingDelSet.has(delId)) {
          this.data.settings.deletedRecipeIds.push(delId);
          existingDelSet.add(delId);
          updated = true;
        }
      }
    }
    if (Array.isArray(manifest.deletedRecipeFileIds) && manifest.deletedRecipeFileIds.length > 0) {
      if (!this.data.settings.deletedRecipeFileIds) this.data.settings.deletedRecipeFileIds = [];
      const existingDelFileSet = new Set(this.data.settings.deletedRecipeFileIds);
      for (const delFid of manifest.deletedRecipeFileIds) {
        if (!existingDelFileSet.has(delFid)) {
          this.data.settings.deletedRecipeFileIds.push(delFid);
          existingDelFileSet.add(delFid);
          updated = true;
        }
      }
    }
    const deletedRecipeIds = new Set(this.data.settings.deletedRecipeIds || []);
    if (deletedRecipeIds.size > 0 && Array.isArray(this.data.recipes)) {
      const beforeLen = this.data.recipes.length;
      this.data.recipes = this.data.recipes.filter(r => !deletedRecipeIds.has(r.id));
      if (this.data.recipes.length !== beforeLen) updated = true;
    }
    const filteredRemoteRecipes = Array.isArray(manifest.recipes)
      ? manifest.recipes.filter(r => !deletedRecipeIds.has(r.id))
      : undefined;
    if (reconcileCollection(this.data.recipes, filteredRemoteRecipes)) updated = true;
    if (reconcileCollection(this.data.series, manifest.series)) updated = true;

    // Atualizar durações de episódios de séries já existentes se a base local tiver placeholder (10:00 / 15:00) e o manifesto remoto tiver duração real
    if (Array.isArray(manifest.series) && Array.isArray(this.data.series)) {
      const localSeriesMap = new Map(this.data.series.map(s => [s.id, s]));
      for (const rSeries of manifest.series) {
        const lSeries = localSeriesMap.get(rSeries.id);
        if (!lSeries) continue;
        const remoteEpsByKey = new Map<string, { duration?: string; durationSeconds?: number }>();
        for (const rSeason of (rSeries.seasons || [])) {
          for (const rEp of (rSeason.episodes || [])) {
            const isRemotePlaceholder =
              !rEp.duration ||
              !rEp.durationSeconds ||
              (rEp.duration === '10:00' && rEp.durationSeconds === 600) ||
              (rEp.duration === '15:00' && rEp.durationSeconds === 900);
            if (isRemotePlaceholder) continue;
            if (rEp.videoId) remoteEpsByKey.set(rEp.videoId.toLowerCase(), rEp);
            if (rEp.videoUrl) remoteEpsByKey.set(rEp.videoUrl.toLowerCase(), rEp);
            if (rEp.id) remoteEpsByKey.set(rEp.id.toLowerCase(), rEp);
          }
        }
        if (remoteEpsByKey.size === 0) continue;
        for (const lSeason of (lSeries.seasons || [])) {
          for (const lEp of (lSeason.episodes || [])) {
            const isLocalPlaceholder =
              !lEp.duration ||
              !lEp.durationSeconds ||
              (lEp.duration === '10:00' && lEp.durationSeconds === 600) ||
              (lEp.duration === '15:00' && lEp.durationSeconds === 900);
            if (!isLocalPlaceholder) continue;
            const match =
              (lEp.videoId ? remoteEpsByKey.get(lEp.videoId.toLowerCase()) : undefined) ||
              (lEp.videoUrl ? remoteEpsByKey.get(lEp.videoUrl.toLowerCase()) : undefined) ||
              (lEp.id ? remoteEpsByKey.get(lEp.id.toLowerCase()) : undefined);
            if (match?.duration && match?.durationSeconds) {
              lEp.duration = match.duration;
              lEp.durationSeconds = match.durationSeconds;
              updated = true;
            }
          }
        }
      }
    }
    if (reconcileCollection(this.data.audioShows, manifest.audioShows)) updated = true;
    if (reconcileCollection(this.data.adultVideos, manifest.adultVideos)) updated = true;
    if (reconcileCollection(this.data.adultPerformers, manifest.adultPerformers)) updated = true;

    // Verificar se o armazenamento local possui arquivos que ainda não foram sincronizados para o Telegram
    const remoteFileIds = new Set(manifest.files.map(f => f.id));
    const localHasNewerChanges = this.data.files.some(f => !remoteFileIds.has(f.id) && !f.isTrash);

    if (updated) {
      this.deduplicateFolders();
      this.deduplicateDuplicateFilesAndMedia();
      this.syncAllLibrariesWithFolderStructure();
      this.data.settings.lastSyncDate = new Date().toISOString();
      this.save(this.data, false);
    }

    return { addedFiles, addedFolders, updated, localHasNewerChanges };
  }

  public getStreamingMode(): StreamingMode {
    return this.data.settings.streamingMode || 'cloud_direct';
  }

  public setStreamingMode(mode: StreamingMode) {
    this.data.settings.streamingMode = mode;
    this.save(this.data);
  }

  public getCacheDuration(): CacheDurationConfig {
    return this.data.settings.cacheDuration || {
      value: 24,
      unit: 'hours',
      totalMinutes: 1440
    };
  }

  public setCacheDuration(config: CacheDurationConfig) {
    this.data.settings.cacheDuration = config;
    this.save(this.data);
  }

  public getLanguage(): 'pt' | 'en' | 'es' {
    return this.data.settings.language || 'pt';
  }

  public setLanguage(lang: 'pt' | 'en' | 'es') {
    this.data.settings.language = lang;
    this.save(this.data);
  }

  public touchFileCachedAt(fileId: string): void {
    const file = this.data.files.find(f => f.id === fileId);
    if (file) {
      file.cachedAt = new Date().toISOString();
      this.save(this.data, false);
    }
  }

  public purgeExpiredCache(uploadsDir: string): { purgedFiles: number; freedBytes: number } {
    const duration = this.getCacheDuration();
    const maxMinutes = duration.totalMinutes || 1440;
    const now = Date.now();
    let purgedFiles = 0;
    let freedBytes = 0;

    for (let file of this.data.files) {
      if (file.isTrash) continue;
      // Only purge if file has cachedAt and telegram message id exists for safe re-download
      if (file.cachedAt && file.telegramMeta?.messageId) {
        const cachedTime = new Date(file.cachedAt).getTime();
        const diffMinutes = (now - cachedTime) / (1000 * 60);

        if (diffMinutes >= maxMinutes) {
          const diskFileName = file.telegramMeta?.telegramFileName || `${file.id}.${file.extension}`;
          const filePath = path.join(uploadsDir, diskFileName);

          if (fs.existsSync(filePath)) {
            try {
              const stat = fs.statSync(filePath);
              freedBytes += stat.size;
              fs.unlinkSync(filePath);
              purgedFiles++;
              file.cachedAt = undefined;
              console.log(`[DriveGram Cache] Auto-purged expired cached file "${file.name}" (${file.id}) after ${diffMinutes.toFixed(1)} mins.`);
            } catch (e) {
              console.error(`[DriveGram Cache] Failed to purge cached file ${file.id}:`, e);
            }
          }
        }
      }
    }

    if (purgedFiles > 0) {
      this.save(this.data, false);
    }

    return { purgedFiles, freedBytes };
  }

  public clearAllCache(uploadsDir: string): { clearedFiles: number; freedBytes: number } {
    let clearedFiles = 0;
    let freedBytes = 0;

    for (let file of this.data.files) {
      if (file.telegramMeta?.messageId) {
        const diskFileName = file.telegramMeta?.telegramFileName || `${file.id}.${file.extension}`;
        const filePath = path.join(uploadsDir, diskFileName);

        if (fs.existsSync(filePath)) {
          try {
            const stat = fs.statSync(filePath);
            freedBytes += stat.size;
            fs.unlinkSync(filePath);
            clearedFiles++;
            file.cachedAt = undefined;
          } catch (e) {}
        }
      }
    }

    this.save(this.data, false);
    return { clearedFiles, freedBytes };
  }

  public getLocalCacheSizeBytes(uploadsDir: string): number {
    let total = 0;
    if (fs.existsSync(uploadsDir)) {
      try {
        const files = fs.readdirSync(uploadsDir);
        for (const f of files) {
          const p = path.join(uploadsDir, f);
          try {
            const stat = fs.statSync(p);
            if (stat.isFile()) total += stat.size;
          } catch (e) {}
        }
      } catch (e) {}
    }
    return total;
  }

  public getMetadataRetentionCount(): number {
    return this.data.settings?.metadataRetentionCount || 1;
  }

  public setMetadataRetentionCount(count: number) {
    if (!this.data.settings) {
      this.data.settings = initialDemoData.settings;
    }
    const parsed = Number(count);
    const safeCount = Number.isFinite(parsed) ? Math.min(50, Math.max(1, Math.floor(parsed))) : 1;
    this.data.settings.metadataRetentionCount = safeCount;
    this.save(this.data, false);
  }

  public updateSettings(settings: Partial<DatabaseSchema['settings']>) {
    this.data.settings = { ...this.data.settings, ...settings };
    this.save(this.data, false);
  }

  public getReferencedCoverFiles(): Set<string> {
    return collectReferencedCoverFiles(this.data);
  }

  public getMissingLocalCoverFiles(): string[] {
    return getMissingLocalCoverFiles(UPLOADS_DIR_DB, collectReferencedCoverFiles(this.data));
  }

  public getCoversStats() {
    return getCoversStats(UPLOADS_DIR_DB, this.data);
  }

  public pruneOrphanCovers(graceMs: number = 24 * 60 * 60 * 1000): number {
    return pruneOrphanCoversOnDisk(UPLOADS_DIR_DB, collectReferencedCoverFiles(this.data), graceMs);
  }

  public migrateCoversToHashStore(createBackup: boolean = true): {
    beforeBytes: number;
    afterBytes: number;
    convertedCount: number;
    uniqueNewFiles: number;
    backupPath?: string;
  } {
    const beforeBytes = fs.existsSync(DB_FILE) ? fs.statSync(DB_FILE).size : 0;
    const preStats = getCoversStats(UPLOADS_DIR_DB, this.data);
    let backupPath: string | undefined;

    if (createBackup && preStats.remainingDataUrlCount > 0 && fs.existsSync(DB_FILE)) {
      const backupDir = path.join(DATA_DIR, 'backups');
      if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });
      backupPath = path.join(backupDir, `pre_covers_zip_${Date.now()}.json`);
      fs.copyFileSync(DB_FILE, backupPath);
    }

    const res = externalizeCoversInData(this.data, UPLOADS_DIR_DB);
    if (res.changed) {
      this.save(this.data, true);
    }
    const afterBytes = fs.existsSync(DB_FILE) ? fs.statSync(DB_FILE).size : 0;
    return {
      beforeBytes,
      afterBytes,
      convertedCount: res.convertedCount,
      uniqueNewFiles: res.uniqueNewFiles,
      backupPath,
    };
  }
}

export const db = new Database();
