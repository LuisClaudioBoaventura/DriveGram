import fs from 'fs';
import path from 'path';
import type express from 'express';
import type { db as dbInstance } from '../database.js';
import type { telegramService as telegramServiceInstance } from '../telegram.js';
import type { comicService as comicServiceInstance } from '../comicService.js';
import type { ServerUploadProgress } from '../index.js';
import type { DriveItem } from '../../src/types/index.js';
import { getErrorMessage } from '../utils/errors.js';

export interface ComicsRouteDeps {
  db: typeof dbInstance;
  telegramService: typeof telegramServiceInstance;
  comicService: typeof comicServiceInstance;
  activeUploadsMap: Map<string, ServerUploadProgress>;
  getSafeUploadPath: (fileName: string) => string;
  resolveExistingLocalFilePath: (file: DriveItem) => string | null;
}

export function registerComicsRoutes(
  app: express.Express,
  { db, telegramService, comicService, activeUploadsMap, getSafeUploadPath, resolveExistingLocalFilePath }: ComicsRouteDeps
): void {
  const inFlightComicDownloads = new Map<string, Promise<string>>();

  async function ensureComicFileLocal(file: DriveItem): Promise<string> {
    const existingLocalPath = resolveExistingLocalFilePath(file);
    const diskFileName = file.telegramMeta?.telegramFileName || `${file.id}.${file.extension}`;
    const filePath = existingLocalPath || getSafeUploadPath(diskFileName);
    const expectedSize = file.size || file.telegramMeta?.fileSize || 0;
    const fileExists = fs.existsSync(filePath);
    const fileSizeOnDisk = fileExists ? fs.statSync(filePath).size : 0;
    const isFileComplete = fileExists && (
      (expectedSize > 0 && fileSizeOnDisk >= Math.floor(expectedSize * 0.95)) ||
      (expectedSize === 0 && fileSizeOnDisk > 1024)
    );

    if (isFileComplete || !file.telegramMeta?.messageId) {
      return filePath;
    }

    const existingPromise = inFlightComicDownloads.get(file.id);
    if (existingPromise) {
      return existingPromise;
    }

    const messageId = file.telegramMeta.messageId;
    const tempPartPath = `${filePath}.part`;
    const uploadId = `comic-${file.id}`;
    console.log(`[DriveGram Comic] Downloading HQ "${file.name}" to disk for page extraction...`);

    activeUploadsMap.set(uploadId, {
      uploadId,
      fileName: file.name,
      size: expectedSize,
      transferred: 0,
      progress: 0,
      speed: 'Conectando ao Telegram...',
      stage: 'cloud',
      stageLabel: `⚡ Baixando HQ "${file.name}" para a pasta uploads...`,
      updatedAt: Date.now()
    });

    const dlStartTime = Date.now();
    const downloadPromise = (async (): Promise<string> => {
      try {
        await telegramService.downloadMediaByMessageId(
          messageId,
          tempPartPath,
          (pct, transferred, total) => {
            const elapsedSec = Math.max(0.2, (Date.now() - dlStartTime) / 1000);
            const currentTrans = transferred > 0 ? transferred : 0;
            const currentTotal = total > 0 ? total : expectedSize;
            const speedMBs = ((currentTrans / (1024 * 1024)) / elapsedSec).toFixed(1);
            const safePct = Math.min(100, Math.max(0, isNaN(pct) ? Math.round((currentTrans / (currentTotal || 1)) * 100) : pct));

            activeUploadsMap.set(uploadId, {
              uploadId,
              fileName: file.name,
              size: currentTotal,
              transferred: currentTrans,
              progress: safePct,
              speed: `${speedMBs} MB/s`,
              stage: safePct >= 100 ? 'completed' : 'cloud',
              stageLabel: safePct >= 100 ? 'HQ baixada! Extraindo páginas...' : `⚡ Baixando "${file.name}" (${safePct}%)...`,
              updatedAt: Date.now()
            });
          },
          expectedSize
        );

        await fs.promises.rename(tempPartPath, filePath);
        db.touchFileCachedAt(file.id);

        const finalSize = fs.existsSync(filePath) ? fs.statSync(filePath).size : expectedSize;
        if (finalSize > 0 && file.size !== finalSize) {
          db.updateFile(file.id, { size: finalSize });
        }

        activeUploadsMap.set(uploadId, {
          uploadId,
          fileName: file.name,
          size: finalSize,
          transferred: finalSize,
          progress: 100,
          speed: 'Concluído',
          stage: 'completed',
          stageLabel: 'HQ baixada com sucesso!',
          updatedAt: Date.now()
        });
        const timer = setTimeout(() => activeUploadsMap.delete(uploadId), 15000);
        timer.unref?.();
        return filePath;
      } catch (err: unknown) {
        try { if (fs.existsSync(tempPartPath)) fs.unlinkSync(tempPartPath); } catch {}
        console.error(`[DriveGram Comic] Error downloading HQ ${file.id}:`, err);
        activeUploadsMap.set(uploadId, {
          uploadId,
          fileName: file.name,
          size: expectedSize,
          transferred: 0,
          progress: 0,
          speed: '',
          stage: 'error',
          stageLabel: getErrorMessage(err, 'Falha no download da HQ'),
          updatedAt: Date.now()
        });
        throw err;
      } finally {
        inFlightComicDownloads.delete(file.id);
      }
    })();

    inFlightComicDownloads.set(file.id, downloadPromise);
    return downloadPromise;
  }

  // ---------------- COMICS & HQS (CBR / CBZ) ROUTES ----------------
  app.get('/api/comic/:id/manifest', async (req, res) => {
    try {
      const file = db.getAllFiles().find(f => f.id === req.params.id);
      if (!file) return res.status(404).json({ error: 'HQ/Comic não encontrada' });

      const filePath = await ensureComicFileLocal(file);
      if (!fs.existsSync(filePath)) {
        return res.status(404).json({ error: 'Arquivo da HQ não disponível no momento' });
      }

      const manifest = await comicService.getManifest(file.id, filePath, file.name);
      res.json(manifest);
    } catch (e: unknown) {
      console.error('Error getting comic manifest:', e);
      res.status(500).json({ error: getErrorMessage(e, 'Erro ao processar HQ') });
    }
  });

  app.get('/api/comic/:id/page/:pageIndex', async (req, res) => {
    try {
      const file = db.getAllFiles().find(f => f.id === req.params.id);
      if (!file) return res.status(404).json({ error: 'HQ/Comic não encontrada' });

      const filePath = await ensureComicFileLocal(file);
      if (!fs.existsSync(filePath)) {
        return res.status(404).json({ error: 'Arquivo da HQ não disponível' });
      }

      const pageIndex = parseInt(req.params.pageIndex, 10);
      const page = await comicService.getPage(file.id, filePath, file.name, pageIndex);

      res.setHeader('Content-Type', page.mimeType);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.send(page.buffer);
    } catch (e: unknown) {
      console.error('Error streaming comic page:', e);
      res.status(500).json({ error: getErrorMessage(e, 'Erro ao carregar página da HQ') });
    }
  });

  // ---------------- COMICS & MANGAS ----------------
  app.get('/api/comics', (_req, res) => {
    res.json(db.getComics() || []);
  });

  app.get('/api/comics/:id', (req, res) => {
    const comic = db.getComicById(req.params.id);
    if (!comic) return res.status(404).json({ error: 'HQ/Mangá não encontrado' });
    res.json(comic);
  });

  app.post('/api/comics', (req, res) => {
    const comic = db.saveComic(req.body);
    res.status(201).json(comic);
  });

  app.post('/api/comics/from-folder', (req, res) => {
    try {
      const { folderId, title, description, category, publisher, author, artist, coverImage } = req.body;
      if (!folderId) return res.status(400).json({ error: 'ID da pasta é obrigatório' });

      const rootFolder = db.getAllFolders().find(f => f.id === folderId);
      const allFiles = db.getAllFiles().filter(f => !f.isTrash);
      const allFolders = db.getAllFolders().filter(f => !f.isTrash);

      const subFolders = allFolders.filter(f => f.parentId === folderId);
      const subFolderIds = new Set(subFolders.map(sf => sf.id));

      const comicFiles = allFiles.filter(f => 
        (f.parentId === folderId || subFolderIds.has(f.parentId || '')) &&
        (f.type === 'comic' || f.type === 'ebook' || ['cbr', 'cbz', 'pdf', 'zip', 'epub'].includes(f.extension.toLowerCase()) || /\.(cbr|cbz|pdf|epub)$/i.test(f.name))
      );

      // Natural sort for files
      comicFiles.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));

      const issues = comicFiles.map((file, idx) => ({
        id: 'issue-' + Date.now() + '-' + idx,
        title: file.name.replace(/\.[^/.]+$/, ""),
        issueNumber: idx + 1,
        fileId: file.id,
        order: idx + 1,
        isCompleted: false,
        currentPage: 0
      }));

      const newComic = db.saveComic({
        id: 'comic-' + Date.now(),
        title: title || (rootFolder ? rootFolder.name : 'Nova Coleção de Quadrinhos'),
        description: description || rootFolder?.description || '',
        category: category || 'Super-Heróis',
        publisher: publisher || 'Indie / Autoral',
        author: author || '',
        artist: artist || '',
        folderId,
        coverImage: coverImage || 'https://images.unsplash.com/photo-1607604276583-eef5d076aa5f?w=800&auto=format&fit=crop&q=60',
        status: 'reading',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        issues
      });

      res.status(201).json(newComic);
    } catch (e: unknown) {
      console.error('Error creating comic from folder:', e);
      res.status(500).json({ error: getErrorMessage(e, 'Erro ao criar quadrinho da pasta') });
    }
  });

  app.post('/api/comics/sync-root', (_req, res) => {
    try {
      const result = db.syncComicsFromRootFolder();
      res.json(result);
    } catch (e: unknown) {
      console.error('Error syncing comics from root folder:', e);
      res.status(500).json({ error: getErrorMessage(e, 'Erro ao sincronizar pastas de quadrinhos e mangás') });
    }
  });

  app.put('/api/comics/:id', (req, res) => {
    const updated = db.saveComic({ ...req.body, id: req.params.id });
    res.json(updated);
  });

  app.delete('/api/comics/:id', (req, res) => {
    db.deleteComic(req.params.id);
    res.status(204).end();
  });

  app.get('/api/comic-categories', (_req, res) => {
    res.json(db.getComicCategories());
  });

  app.post('/api/comic-categories', (req, res) => {
    const { category } = req.body;
    if (!category) return res.status(400).json({ error: 'Categoria é obrigatória' });
    const updated = db.addComicCategory(category);
    res.json(updated);
  });

  app.put('/api/comic-categories', (req, res) => {
    const { oldCategory, newCategory } = req.body;
    if (!oldCategory || !newCategory) return res.status(400).json({ error: 'Categorias são obrigatórias' });
    const updated = db.updateComicCategory(oldCategory, newCategory);
    res.json(updated);
  });

  app.delete('/api/comic-categories/:category', (req, res) => {
    const updated = db.deleteComicCategory(decodeURIComponent(req.params.category));
    res.json(updated);
  });
}
