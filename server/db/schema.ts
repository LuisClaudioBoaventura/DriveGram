import type {
  DriveItem,
  FolderItem,
  Course,
  Book,
  ComicBook,
  MovieVideo,
  PersonalVideo,
  RecipeVideo,
  SeriesShow,
  AudioShow,
  AdultVideo,
  AdultPerformer,
  AdultVaultSettings,
  StreamingMode,
  CacheDurationConfig,
} from '../../src/types/index.js';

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

export const initialDemoData: DatabaseSchema = {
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
