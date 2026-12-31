import fs from 'fs';
import path from 'path';
import type express from 'express';
import type { db as dbInstance } from '../database.js';
import type { telegramService as telegramServiceInstance } from '../telegram.js';
import {
  resolveHashCoverDiskPath,
  getMimeForCoverExt
} from '../coversStore.js';
import {
  getSafeFilePath,
  isAllowedCoverFallbackUrl,
  safeFetch
} from '../utils/security.js';
import { getErrorMessage } from '../utils/errors.js';

export interface CoversRouteDeps {
  db: typeof dbInstance;
  telegramService: typeof telegramServiceInstance;
  uploadsDir: string;
}

export function registerCoversRoutes(app: express.Express, { db, telegramService, uploadsDir }: CoversRouteDeps): void {
  // ---------------- CAPAS & THUMBNAILS VIA TELEGRAM & CACHE LOCAL ----------------
  app.get('/api/covers/telegram/:messageId', async (req, res) => {
    try {
      const messageId = parseInt(req.params.messageId, 10);
      if (!messageId || isNaN(messageId)) {
        return res.status(400).json({ error: 'messageId inválido' });
      }

      const coversDir = path.join(uploadsDir, 'covers');
      if (!fs.existsSync(coversDir)) {
        fs.mkdirSync(coversDir, { recursive: true });
      }

      // 1. Check if cached on local disk
      const cachedFiles = fs.readdirSync(coversDir).filter(f => f.startsWith(`cover_tg_${messageId}_`));
      if (cachedFiles.length > 0) {
        const filePath = getSafeFilePath(coversDir, cachedFiles[0]);
        res.setHeader('Content-Type', 'image/jpeg');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        const stream = fs.createReadStream(filePath);
        res.on('close', () => { if (!stream.destroyed) stream.destroy(); });
        stream.on('error', () => { if (!res.headersSent) res.status(404).end(); });
        return stream.pipe(res);
      }

      // 2. Download directly from Telegram Saved Messages
      const buffer = await telegramService.getMediaBufferInMemory(messageId);
      if (buffer && buffer.length > 0) {
        const cachedPath = getSafeFilePath(coversDir, `cover_tg_${messageId}_${Date.now()}.jpg`);
        try {
          fs.writeFileSync(cachedPath, buffer);
        } catch (e) {}
        res.setHeader('Content-Type', 'image/jpeg');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        return res.send(buffer);
      }

      // 3. Fallback seguro apenas para CDNs HTTPS confiáveis (sem Open Redirect)
      // Baixa e cacheia localmente (evita HTTP 429 por Referer e reduz dependência externa)
      const fallback = req.query.fallback as string;
      if (isAllowedCoverFallbackUrl(fallback)) {
        try {
          const fbRes = await safeFetch(fallback, {
            headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) DriveGram/1.0' },
            signal: AbortSignal.timeout(8000),
          }, { requireHttps: true });
          if (fbRes.ok) {
            const fbBuf = Buffer.from(await fbRes.arrayBuffer());
            const fbMime = (fbRes.headers.get('content-type') || 'image/jpeg').split(';')[0].trim();
            if (fbBuf.length > 64 && fbMime.startsWith('image/')) {
              const cachedPath = getSafeFilePath(coversDir, `cover_tg_${messageId}_fb.jpg`);
              try { fs.writeFileSync(cachedPath, fbBuf); } catch {}
              res.setHeader('Content-Type', fbMime);
              res.setHeader('X-Content-Type-Options', 'nosniff');
              res.setHeader('Referrer-Policy', 'no-referrer');
              res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
              return res.send(fbBuf);
            }
          }
        } catch {}
        res.setHeader('Referrer-Policy', 'no-referrer');
        return res.redirect(fallback);
      }

      res.status(404).json({ error: 'Capa não encontrada no Telegram' });
    } catch (e: unknown) {
      console.error('Error serving Telegram cover:', e);
      const fallback = req.query.fallback as string;
      if (isAllowedCoverFallbackUrl(fallback)) {
        return res.redirect(fallback);
      }
      res.status(500).json({ error: 'Erro ao carregar capa do Telegram' });
    }
  });

  app.get('/api/covers/hash/:fileName', (req, res) => {
    try {
      const filePath = resolveHashCoverDiskPath(uploadsDir, req.params.fileName);
      if (fs.existsSync(filePath)) {
        const hashTag = req.params.fileName.split('.')[0];
        if (req.headers['if-none-match'] === `"${hashTag}"`) {
          return res.status(304).end();
        }
        res.setHeader('Content-Type', getMimeForCoverExt(req.params.fileName));
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        res.setHeader('ETag', `"${hashTag}"`);
        const stream = fs.createReadStream(filePath);
        res.on('close', () => { if (!stream.destroyed) stream.destroy(); });
        stream.on('error', () => { if (!res.headersSent) res.status(404).end(); });
        return stream.pipe(res);
      }

      // Dispara restauração em background do pacote único #drivegram_covers_sync (single-flight)
      if (telegramService.getAuthState().isConnected) {
        telegramService.restoreCoversZipFromTelegram().catch(() => {});
      }
      return res.status(404).json({ error: 'Capa não encontrada no cache local (restauração acionada se conectado).' });
    } catch {
      return res.status(400).json({ error: 'Identificador de capa inválido' });
    }
  });

  app.get('/api/covers/stats', (_req, res) => {
    res.json(db.getCoversStats());
  });

  app.post('/api/covers/migrate', async (_req, res) => {
    try {
      const result = db.migrateCoversToHashStore(true);
      res.json({
        success: true,
        ...result,
        stats: db.getCoversStats(),
      });
    } catch (err: unknown) {
      res.status(500).json({ success: false, error: getErrorMessage(err, 'Erro ao migrar capas') });
    }
  });

  app.post('/api/covers/sync', async (req, res) => {
    const result = await telegramService.syncCoversZipToTelegram({ force: Boolean(req.body?.force) });
    res.status(result.success ? 200 : 502).json(result);
  });

  app.post('/api/covers/restore', async (req, res) => {
    const result = await telegramService.restoreCoversZipFromTelegram({ force: Boolean(req.body?.force) });
    res.status(result.success ? 200 : 502).json(result);
  });

  app.get('/api/covers/local/:fileName', (req, res) => {
    try {
      const coversDir = path.join(uploadsDir, 'covers');
      const filePath = getSafeFilePath(coversDir, req.params.fileName);

      if (fs.existsSync(filePath)) {
        res.setHeader('Content-Type', 'image/jpeg');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'public, max-age=86400');
        const stream = fs.createReadStream(filePath);
        res.on('close', () => { if (!stream.destroyed) stream.destroy(); });
        stream.on('error', () => { if (!res.headersSent) res.status(404).end(); });
        return stream.pipe(res);
      }

      const fallback = req.query.fallback as string;
      if (isAllowedCoverFallbackUrl(fallback)) {
        return res.redirect(fallback);
      }

      res.status(404).json({ error: 'Capa local não encontrada' });
    } catch (e: unknown) {
      res.status(400).json({ error: 'Nome de capa inválido' });
    }
  });
}
