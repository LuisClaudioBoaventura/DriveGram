import type express from 'express';
import { fixUtf8Encoding, type db as dbInstance } from '../database.js';
import {
  formatTotalBookDuration,
  getOrEstimateAudioDurationString,
  parseDurationStringToSeconds
} from '../../src/utils/audioDurationUtils.js';
import { getErrorMessage } from '../utils/errors.js';

interface BookSearchResult {
  id: string;
  title: string;
  subtitle: string;
  authors: string[];
  publisher?: string;
  publishedDate: string;
  year: string;
  description: string;
  pageCount?: number;
  categories: string[];
  language: string;
  coverImage?: string;
  isbn?: string;
  previewLink?: string;
  infoLink?: string;
  source: 'google_books' | 'open_library';
}

interface GoogleBooksIndustryId {
  type?: string;
  identifier?: string;
}

interface GoogleBooksVolumeItem {
  id: string;
  volumeInfo?: {
    title?: string;
    subtitle?: string;
    authors?: string[];
    publisher?: string;
    publishedDate?: string;
    description?: string;
    pageCount?: number;
    categories?: string[];
    language?: string;
    industryIdentifiers?: GoogleBooksIndustryId[];
    imageLinks?: {
      extraLarge?: string;
      large?: string;
      medium?: string;
      thumbnail?: string;
      smallThumbnail?: string;
    };
    previewLink?: string;
    infoLink?: string;
  };
}

interface GoogleBooksSearchResponse {
  items?: GoogleBooksVolumeItem[];
}

interface OpenLibraryDoc {
  key?: string;
  title?: string;
  subtitle?: string;
  author_name?: string[];
  publisher?: string[];
  first_publish_year?: number;
  first_sentence?: string[];
  number_of_pages_median?: number;
  subject?: string[];
  language?: string[];
  cover_i?: number;
  isbn?: string[];
}

interface OpenLibrarySearchResponse {
  docs?: OpenLibraryDoc[];
}

export interface BooksRouteDeps {
  db: typeof dbInstance;
}

export function registerBooksRoutes(app: express.Express, { db }: BooksRouteDeps): void {
  // ---------------- BOOK CATEGORIES ROUTES ----------------
  app.get('/api/book-categories', (_req, res) => {
    res.json(db.getBookCategories());
  });

  app.post('/api/book-categories', (req, res) => {
    const { category } = req.body;
    if (!category) return res.status(400).json({ error: 'Nome da categoria é obrigatório' });
    const updated = db.addBookCategory(category);
    res.status(201).json(updated);
  });

  app.put('/api/book-categories', (req, res) => {
    const { oldCategory, newCategory } = req.body;
    if (!oldCategory || !newCategory) return res.status(400).json({ error: 'oldCategory e newCategory são obrigatórios' });
    const updated = db.updateBookCategory(oldCategory, newCategory);
    res.json(updated);
  });

  app.delete('/api/book-categories/:name', (req, res) => {
    const updated = db.deleteBookCategory(decodeURIComponent(req.params.name));
    res.json(updated);
  });

  // ---------------- BOOKS & AUDIOBOOKS ROUTES ----------------
  app.get('/api/books', (req, res) => {
    res.json(db.getBooks());
  });

  app.get('/api/books/sagas', (req, res) => {
    res.json(db.getBookSagas());
  });

  app.get('/api/books/sagas/covers', (req, res) => {
    res.json(db.getBookSagaCovers());
  });

  app.put('/api/books/sagas/:name/cover', (req, res) => {
    const { coverImage } = req.body;
    if (!coverImage || typeof coverImage !== 'string') {
      return res.status(400).json({ error: 'coverImage é obrigatório' });
    }
    db.setBookSagaCover(req.params.name, coverImage);
    res.json({ success: true, name: req.params.name, coverImage });
  });

  app.get('/api/books/:id', (req, res) => {
    const book = db.getBookById(req.params.id);
    if (!book) return res.status(404).json({ error: 'Livro não encontrado' });
    res.json(book);
  });

  app.post('/api/books', (req, res) => {
    const book = db.saveBook(req.body);
    res.status(201).json(book);
  });

  app.post('/api/books/from-folder', (req, res) => {
    try {
      const { 
        folderId, 
        title, 
        author, 
        narrationType, 
        narrator, 
        version, 
        totalDuration, 
        saga, 
        sagaOrder,
        fileSizeFormatted, 
        category, 
        genre, 
        language, 
        description,
        coverImage 
      } = req.body;
      
      if (!folderId) return res.status(400).json({ error: 'folderId é obrigatório' });

      const folders = db.getAllFolders();
      const rootFolder = folders.find(f => f.id === folderId);
      if (!rootFolder) return res.status(404).json({ error: 'Pasta não encontrada' });

      const allFiles = db.getAllFiles().filter(f => !f.isTrash);
      const audioFiles = allFiles.filter(f => f.parentId === folderId && f.type === 'audio');
      if (audioFiles.length > 1) {
        audioFiles.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
      }
      const ebookFiles = allFiles.filter(f => f.parentId === folderId && (
        f.type === 'pdf' || 
        f.type === 'ebook' || 
        ['epub', 'pdf', 'mobi', 'azw', 'azw3'].includes((f.extension || '').toLowerCase()) || 
        /\.(epub|pdf|mobi|azw3?)$/i.test(f.name || '')
      ));

      const totalBytes = audioFiles.reduce((acc, f) => acc + f.size, 0) + ebookFiles.reduce((acc, f) => acc + f.size, 0);
      const autoSizeFormatted = totalBytes > 0 
        ? (totalBytes / (1024 * 1024)).toFixed(1) + ' MB' 
        : '120 MB';

      const chapters = audioFiles.map((audio, idx) => {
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

      const newBook = db.saveBook({
        id: 'book-' + Date.now(),
        title: title || rootFolder.name,
        author: author || 'Autor Desconhecido',
        narrationType: narrationType || (chapters.length === 0 && ebookFiles.length > 0 ? 'Digital' : 'Humana'),
        narrator: narrator || undefined,
        version: version || (chapters.length === 0 && ebookFiles.length > 0 ? 'Edição Digital' : 'Estúdio de áudio'),
        totalDuration: totalDuration || computedTotalDuration,
        saga: saga || 'N/A',
        sagaOrder: sagaOrder !== undefined ? Number(sagaOrder) : undefined,
        fileSizeFormatted: fileSizeFormatted || autoSizeFormatted,
        category: category || 'Desenvolvimento Pessoal',
        genre: genre || 'Geral',
        language: language || 'Português',
        description: description || rootFolder.description || '',
        folderId,
        coverImage: coverImage || 'https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?w=800&auto=format&fit=crop&q=60',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        format: chapters.length > 0 && ebookFiles.length > 0 ? 'bundle' : chapters.length > 0 ? 'audiobook' : 'ebook',
        ebookFileId: ebookFiles[0]?.id || undefined,
        chapters
      });

      res.status(201).json(newBook);
    } catch (e: unknown) {
      console.error('Error creating book from folder:', e);
      res.status(500).json({ error: getErrorMessage(e, 'Erro ao criar livro da pasta') });
    }
  });

  app.post('/api/books/sync-root', (_req, res) => {
    try {
      const result = db.syncBooksFromRootFolder();
      res.json(result);
    } catch (e: unknown) {
      console.error('Error syncing books from root folder:', e);
      res.status(500).json({ error: getErrorMessage(e, 'Erro ao sincronizar pastas de livros e audiolivros') });
    }
  });

  app.put('/api/books/:id', (req, res) => {
    const updated = db.saveBook({ ...req.body, id: req.params.id });
    res.json(updated);
  });

  app.delete('/api/books/:id', (req, res) => {
    db.deleteBook(req.params.id);
    res.status(204).end();
  });

  // ---------------- GOOGLE BOOKS API INTEGRATION ----------------
  app.get('/api/google-books/search', async (req, res) => {
    try {
      const query = req.query.query as string;
      const apiKey = (req.query.apiKey as string) || process.env.GOOGLE_BOOKS_API_KEY || '';
      const lang = (req.query.lang as string) || '';

      if (!query || !query.trim()) {
        return res.status(400).json({ error: 'Query de busca é obrigatória' });
      }

      let results: BookSearchResult[] = [];
      let isGoogleSuccess = false;

      // Strategy 1: Google Books API
      try {
        const gBooksUrl = new URL('https://www.googleapis.com/books/v1/volumes');
        gBooksUrl.searchParams.set('q', query.trim());
        gBooksUrl.searchParams.set('maxResults', '15');
        if (lang && lang.trim()) {
          gBooksUrl.searchParams.set('langRestrict', lang.trim());
        }
        if (apiKey && apiKey.trim()) {
          gBooksUrl.searchParams.set('key', apiKey.trim());
        }

        const response = await fetch(gBooksUrl.toString(), {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) DriveGram/1.0'
          }
        });

        if (response.ok) {
          const data = (await response.json()) as GoogleBooksSearchResponse;
          if (data.items && Array.isArray(data.items) && data.items.length > 0) {
            isGoogleSuccess = true;
            results = data.items.map((item): BookSearchResult => {
              const info = item.volumeInfo || {};
              const isbns = info.industryIdentifiers || [];
              const isbnObj = isbns.find((x) => x.type === 'ISBN_13') || isbns.find((x) => x.type === 'ISBN_10') || isbns[0];
              
              let coverImage = '';
              if (info.imageLinks) {
                const rawImg = info.imageLinks.extraLarge || info.imageLinks.large || info.imageLinks.medium || info.imageLinks.thumbnail || info.imageLinks.smallThumbnail || '';
                if (rawImg) {
                  coverImage = rawImg.replace(/^http:\/\//i, 'https://').replace('&edge=curl', '');
                }
              }

              // Fallback cover via OpenLibrary if ISBN is present and Google has no cover
              if (!coverImage && isbnObj?.identifier) {
                coverImage = `https://covers.openlibrary.org/b/isbn/${isbnObj.identifier}-L.jpg?default=false`;
              }

              return {
                id: item.id,
                title: fixUtf8Encoding(info.title || ''),
                subtitle: fixUtf8Encoding(info.subtitle || ''),
                authors: Array.isArray(info.authors) ? info.authors.map(fixUtf8Encoding) : [],
                publisher: fixUtf8Encoding(info.publisher || ''),
                publishedDate: info.publishedDate || '',
                year: info.publishedDate ? info.publishedDate.split('-')[0] : '',
                description: fixUtf8Encoding(info.description || ''),
                pageCount: info.pageCount || undefined,
                categories: Array.isArray(info.categories) ? info.categories.map(fixUtf8Encoding) : [],
                language: info.language || 'pt',
                coverImage: coverImage || undefined,
                isbn: isbnObj?.identifier || undefined,
                previewLink: info.previewLink,
                infoLink: info.infoLink,
                source: 'google_books'
              };
            });
          }
        }
      } catch (gErr: unknown) {
        console.warn('[Google Books API] Request failed, trying OpenLibrary fallback:', getErrorMessage(gErr));
      }

      // Strategy 2: Open Library API (Seamless Fallback if Google is rate limited)
      if (!isGoogleSuccess || results.length === 0) {
        try {
          const olUrl = `https://openlibrary.org/search.json?q=${encodeURIComponent(query.trim())}&limit=15`;
          const olRes = await fetch(olUrl, {
            headers: {
              'User-Agent': 'DriveGram/1.0 (https://github.com/LuisClaudioBoaventura/DriveGram)'
            }
          });

          if (olRes.ok) {
            const olData = (await olRes.json()) as OpenLibrarySearchResponse;
            if (olData.docs && Array.isArray(olData.docs) && olData.docs.length > 0) {
              results = olData.docs.map((doc): BookSearchResult => {
                const coverId = doc.cover_i;
                const isbn = Array.isArray(doc.isbn) ? doc.isbn[0] : undefined;
                let coverImage = '';
                if (coverId) {
                  coverImage = `https://covers.openlibrary.org/b/id/${coverId}-L.jpg`;
                } else if (isbn) {
                  coverImage = `https://covers.openlibrary.org/b/isbn/${isbn}-L.jpg`;
                }

                return {
                  id: doc.key ? doc.key.replace('/works/', '') : `ol-${Date.now()}-${Math.random()}`,
                  title: fixUtf8Encoding(doc.title || ''),
                  subtitle: fixUtf8Encoding(doc.subtitle || ''),
                  authors: Array.isArray(doc.author_name) ? doc.author_name.map(fixUtf8Encoding) : [],
                  publisher: Array.isArray(doc.publisher) ? fixUtf8Encoding(doc.publisher[0]) : undefined,
                  publishedDate: doc.first_publish_year ? String(doc.first_publish_year) : '',
                  year: doc.first_publish_year ? String(doc.first_publish_year) : '',
                  description: fixUtf8Encoding(doc.first_sentence?.[0] || ''),
                  pageCount: doc.number_of_pages_median || undefined,
                  categories: Array.isArray(doc.subject) ? doc.subject.slice(0, 3).map(fixUtf8Encoding) : [],
                  language: Array.isArray(doc.language) ? doc.language[0] : 'por',
                  coverImage: coverImage || undefined,
                  isbn,
                  source: 'open_library'
                };
              });
            }
          }
        } catch (olErr: unknown) {
          console.warn('[OpenLibrary API] Request failed:', getErrorMessage(olErr));
        }
      }

      res.json({ results });
    } catch (error: unknown) {
      console.error('Error in Google Books search route:', error);
      res.status(500).json({ error: getErrorMessage(error, 'Erro ao buscar livros') });
    }
  });

  app.get('/api/google-books/volume', async (req, res) => {
    try {
      const id = req.query.id as string;
      const apiKey = (req.query.apiKey as string) || process.env.GOOGLE_BOOKS_API_KEY || '';

      if (!id || typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(id.trim())) {
        return res.status(400).json({ error: 'ID do livro inválido' });
      }

      const gBooksUrl = new URL(`https://www.googleapis.com/books/v1/volumes/${encodeURIComponent(id.trim())}`);
      if (apiKey && apiKey.trim()) {
        gBooksUrl.searchParams.set('key', apiKey.trim());
      }

      const response = await fetch(gBooksUrl.toString(), {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) DriveGram/1.0'
        }
      });

      if (!response.ok) {
        return res.status(response.status).json({ error: 'Livro não encontrado' });
      }

      const item = (await response.json()) as GoogleBooksVolumeItem;
      const info = item.volumeInfo || {};
      const isbns = info.industryIdentifiers || [];
      const isbnObj = isbns.find((x) => x.type === 'ISBN_13') || isbns.find((x) => x.type === 'ISBN_10') || isbns[0];
      
      let coverImage = '';
      if (info.imageLinks) {
        const rawImg = info.imageLinks.extraLarge || info.imageLinks.large || info.imageLinks.medium || info.imageLinks.thumbnail || info.imageLinks.smallThumbnail || '';
        if (rawImg) {
          coverImage = rawImg.replace(/^http:\/\//i, 'https://').replace('&edge=curl', '');
        }
      }

      res.json({
        id: item.id,
        title: fixUtf8Encoding(info.title || ''),
        subtitle: fixUtf8Encoding(info.subtitle || ''),
        authors: Array.isArray(info.authors) ? info.authors.map(fixUtf8Encoding) : [],
        publisher: fixUtf8Encoding(info.publisher || ''),
        publishedDate: info.publishedDate || '',
        year: info.publishedDate ? info.publishedDate.split('-')[0] : '',
        description: fixUtf8Encoding(info.description || ''),
        pageCount: info.pageCount || undefined,
        categories: Array.isArray(info.categories) ? info.categories.map(fixUtf8Encoding) : [],
        language: info.language || 'pt',
        coverImage: coverImage || undefined,
        isbn: isbnObj?.identifier || undefined,
        previewLink: info.previewLink,
        infoLink: info.infoLink,
        source: 'google_books'
      });
    } catch (error: unknown) {
      console.error('Error fetching Google Books volume details:', error);
      res.status(500).json({ error: getErrorMessage(error, 'Erro ao carregar detalhes do livro') });
    }
  });
}
