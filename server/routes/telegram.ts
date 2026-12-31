import fs from 'fs';
import path from 'path';
import type { EventEmitter } from 'events';
import type express from 'express';
import type { db as dbInstance } from '../database.js';
import type { telegramService as telegramServiceInstance } from '../telegram.js';
import type { ServerUploadProgress } from '../index.js';
import { getErrorMessage } from '../utils/errors.js';

export interface TelegramRouteDeps {
  db: typeof dbInstance;
  telegramService: typeof telegramServiceInstance;
  telegramEvents: EventEmitter;
  activeUploadsMap: Map<string, ServerUploadProgress>;
  getSafeUploadPath: (fileName: string) => string;
  telegramAuthRateLimiter: express.RequestHandler;
}

export function registerTelegramRoutes(
  app: express.Express,
  { db, telegramService, telegramEvents, activeUploadsMap, getSafeUploadPath, telegramAuthRateLimiter }: TelegramRouteDeps
): void {
  // ---------------- TELEGRAM AUTH & SYNC ----------------
  app.get('/api/telegram/status', (_req, res) => {
    try {
      res.json(telegramService.getAuthState());
    } catch (e: unknown) {
      console.error('[Telegram Status Error]', e);
      res.json({
        isConnected: false,
        savedMessagesChatId: 'me',
        totalSavedFiles: 0,
        storageUsedBytes: 0,
        streamingMode: 'cloud_direct',
        cacheDuration: { value: 24, unit: 'hours', totalMinutes: 1440 },
        localCacheSizeBytes: 0
      });
    }
  });

  app.post('/api/telegram/qr/start', telegramAuthRateLimiter, async (req, res) => {
    const { apiId, apiHash, password } = req.body;
    const result = await telegramService.startQrLogin(
      apiId ? parseInt(apiId, 10) : undefined,
      apiHash,
      password
    );
    res.json(result);
  });

  app.get('/api/telegram/qr/status', (_req, res) => {
    res.json(telegramService.getQrStatus());
  });

  app.post('/api/telegram/send-code', telegramAuthRateLimiter, async (req, res) => {
    const { apiId, apiHash, phone } = req.body;
    if (!phone) {
      return res.status(400).json({ error: 'Telefone é obrigatório.' });
    }
    const result = await telegramService.sendAuthCode(
      apiId ? parseInt(apiId, 10) : 0, 
      apiHash || '', 
      phone
    );
    res.json(result);
  });

  app.post('/api/telegram/sign-in', telegramAuthRateLimiter, async (req, res) => {
    const { code, password } = req.body;
    if (!code) return res.status(400).json({ error: 'Código de confirmação é obrigatório.' });
    const result = await telegramService.signInWithCode(code, password);
    res.json(result);
  });

  app.post('/api/telegram/disconnect', async (_req, res) => {
    await telegramService.disconnect();
    res.json({ success: true, message: 'Desconectado do Telegram.' });
  });

  app.post('/api/telegram/sync', async (_req, res) => {
    const result = await telegramService.syncMetadataToTelegram();
    res.json(result);
  });

  app.post('/api/telegram/restore', async (_req, res) => {
    const result = await telegramService.restoreMetadataFromTelegram();
    res.json(result);
  });

  app.post('/api/telegram/startup-sync', async (_req, res) => {
    try {
      const result = await telegramService.performStartupMetadataSync();
      res.json(result);
    } catch (e: unknown) {
      res.status(500).json({ success: false, message: getErrorMessage(e, 'Erro na sincronização ativa de inicialização') });
    }
  });

  app.post('/api/telegram/prune-metadata', async (req, res) => {
    try {
      const keepCount = req.body?.keepCount !== undefined ? parseInt(req.body.keepCount, 10) : undefined;
      const result = await telegramService.pruneOldMetadataMessages(keepCount);
      res.json(result);
    } catch (e: unknown) {
      res.status(500).json({ success: false, message: getErrorMessage(e, 'Erro ao limpar backups antigos de metadados') });
    }
  });

  app.post('/api/telegram/metadata-retention', (req, res) => {
    try {
      const count = parseInt(req.body?.count, 10) || 1;
      db.setMetadataRetentionCount(count);
      res.json({ success: true, metadataRetentionCount: db.getMetadataRetentionCount() });
    } catch (e: unknown) {
      res.status(500).json({ success: false, message: getErrorMessage(e) });
    }
  });

  app.post('/api/telegram/import-saved', async (_req, res) => {
    const result = await telegramService.scanAndImportSavedMessages();
    res.json(result);
  });

  // ---------------- AUDITORIA E RECONCILIAÇÃO INTELIGENTE ----------------
  app.get('/api/telegram/audit-saved', async (req, res) => {
    try {
      const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : 500;
      const result = await telegramService.auditSavedMessages(limit);
      res.json(result);
    } catch (e: unknown) {
      res.status(500).json({ success: false, message: getErrorMessage(e, 'Erro ao realizar auditoria das mensagens salvas') });
    }
  });

  app.post('/api/telegram/reconcile-saved', async (req, res) => {
    try {
      const result = await telegramService.reconcileMissingFiles(req.body);
      res.json(result);
    } catch (e: unknown) {
      res.status(500).json({ success: false, message: getErrorMessage(e, 'Erro ao reconciliar arquivos faltantes') });
    }
  });

  app.get('/api/telegram/manifest-status', (_req, res) => {
    try {
      res.json(telegramService.getManifestSyncProgress());
    } catch (e: unknown) {
      res.status(500).json({ error: getErrorMessage(e) });
    }
  });

  // ---------------- EVENTOS EM TEMPO REAL (SSE) ----------------
  app.get('/api/telegram/events', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    const flushableRes = res as express.Response & { flushHeaders?: () => void };
    if (typeof flushableRes.flushHeaders === 'function') {
      flushableRes.flushHeaders();
    }

    // Enviar heartbeat inicial
    res.write(`data: ${JSON.stringify({ type: 'connected', time: new Date().toISOString() })}\n\n`);

    // Enviar estado inicial do progresso do manifesto
    try {
      const currentManifestProgress = telegramService.getManifestSyncProgress();
      res.write(`data: ${JSON.stringify({ type: 'manifest-progress', ...currentManifestProgress })}\n\n`);
    } catch (_) {}

    const onMetadataUpdated = (data: Record<string, unknown>) => {
      try {
        res.write(`data: ${JSON.stringify({ type: 'metadata-updated', ...data })}\n\n`);
      } catch (_) {}
    };

    const onManifestProgress = (data: Record<string, unknown>) => {
      try {
        res.write(`data: ${JSON.stringify({ type: 'manifest-progress', ...data })}\n\n`);
      } catch (_) {}
    };

    telegramEvents.on('metadata-updated', onMetadataUpdated);
    telegramEvents.on('manifest-progress', onManifestProgress);

    // Heartbeat periódico a cada 25 segundos para manter a conexão aberta
    const keepAliveInterval = setInterval(() => {
      try {
        res.write(': keepalive\n\n');
      } catch (_) {}
    }, 25000);

    req.on('close', () => {
      clearInterval(keepAliveInterval);
      telegramEvents.off('metadata-updated', onMetadataUpdated);
      telegramEvents.off('manifest-progress', onManifestProgress);
      res.end();
    });
  });


  app.post('/api/telegram/download-all', async (_req, res) => {
    const allFiles = db.getAllFiles().filter(f => !f.isTrash);
    let downloadedCount = 0;
    let skippedCount = 0;
    let totalBytes = 0;

    for (const file of allFiles) {
      const diskFileName = file.telegramMeta?.telegramFileName || `${file.id}.${file.extension}`;
      const filePath = getSafeUploadPath(diskFileName);

      if (!fs.existsSync(filePath) && file.telegramMeta?.messageId) {
        const uploadId = `download-all-${file.id}`;
        const expectedSize = file.size || file.telegramMeta?.fileSize || 0;
        const dlStart = Date.now();
        activeUploadsMap.set(uploadId, { uploadId, fileName: file.name, size: expectedSize, transferred: 0, progress: 0, speed: 'Conectando...', stage: 'cloud', stageLabel: `⚡ Baixando "${file.name}"...`, updatedAt: Date.now() });
        try {
          await telegramService.downloadMediaByMessageId(file.telegramMeta.messageId, filePath, (pct, transferred, total) => {
            const speed = ((transferred / (1024 * 1024)) / Math.max(0.2, (Date.now() - dlStart) / 1000)).toFixed(2);
            activeUploadsMap.set(uploadId, { uploadId, fileName: file.name, size: total, transferred, progress: pct, speed: `${speed} MB/s`, stage: pct >= 100 ? 'completed' : 'cloud', stageLabel: pct >= 100 ? 'Concluído!' : `⚡ Baixando "${file.name}" (${pct}%)...`, updatedAt: Date.now() });
          }, expectedSize);
          downloadedCount++;
          const finalSz = fs.existsSync(filePath) ? fs.statSync(filePath).size : 0;
          totalBytes += finalSz;
          if (!file.telegramMeta.telegramFileName || file.telegramMeta.telegramFileName !== diskFileName) {
            file.telegramMeta.telegramFileName = diskFileName;
            db.updateFile(file.id, { telegramMeta: file.telegramMeta });
          }
          db.touchFileCachedAt(file.id);
          activeUploadsMap.set(uploadId, { uploadId, fileName: file.name, size: finalSz, transferred: finalSz, progress: 100, speed: 'Concluído', stage: 'completed', stageLabel: 'Arquivo salvo!', updatedAt: Date.now() });
          setTimeout(() => activeUploadsMap.delete(uploadId), 10000);
        } catch (dlErr: unknown) {
          activeUploadsMap.set(uploadId, { uploadId, fileName: file.name, size: expectedSize, transferred: 0, progress: 0, speed: '', stage: 'error', stageLabel: getErrorMessage(dlErr, 'Falha'), updatedAt: Date.now() });
          setTimeout(() => activeUploadsMap.delete(uploadId), 10000);
        }
      } else {
        skippedCount++;
      }
    }

    res.json({
      success: true,
      downloadedCount,
      skippedCount,
      totalBytesFormatted: (totalBytes / (1024 * 1024)).toFixed(2) + ' MB',
      message: `${downloadedCount} arquivo(s) baixados e salvos com sucesso na pasta uploads (${(totalBytes / (1024 * 1024)).toFixed(2)} MB).`
    });
  });

  // ---------------- RETRY PENDING TELEGRAM UPLOADS ----------------
  app.get('/api/telegram/pending-uploads', (_req, res) => {
    const allFiles = db.getAllFiles().filter(f => !f.isTrash);
    const pendingFiles = allFiles.filter(file => {
      const isUploaded = file.telegramMeta?.isUploadedToTelegram && file.telegramMeta?.messageId;
      if (isUploaded) return false;
      const diskFileName = file.telegramMeta?.telegramFileName || `${file.id}.${file.extension}`;
      try {
        const filePath = getSafeUploadPath(diskFileName);
        const altFilePath = getSafeUploadPath(file.name);
        return fs.existsSync(filePath) || fs.existsSync(altFilePath);
      } catch {
        return false;
      }
    });

    const totalBytes = pendingFiles.reduce((acc, f) => acc + (f.size || 0), 0);

    res.json({
      totalPending: pendingFiles.length,
      totalBytes,
      totalBytesFormatted: (totalBytes / (1024 * 1024)).toFixed(2) + ' MB',
      files: pendingFiles
    });
  });

  app.post('/api/telegram/sync-pending', async (_req, res) => {
    const allFiles = db.getAllFiles().filter(f => !f.isTrash);
    const pendingFiles = allFiles.filter(file => {
      const isUploaded = file.telegramMeta?.isUploadedToTelegram && file.telegramMeta?.messageId;
      if (isUploaded) return false;
      const diskFileName = file.telegramMeta?.telegramFileName || `${file.id}.${file.extension}`;
      try {
        const filePath = getSafeUploadPath(diskFileName);
        const altFilePath = getSafeUploadPath(file.name);
        return fs.existsSync(filePath) || fs.existsSync(altFilePath);
      } catch {
        return false;
      }
    });

    if (pendingFiles.length === 0) {
      return res.json({
        success: true,
        uploadedCount: 0,
        failedCount: 0,
        totalPending: 0,
        message: 'Nenhum arquivo pendente encontrado para envio remoto.'
      });
    }

    let uploadedCount = 0;
    let failedCount = 0;

    for (const file of pendingFiles) {
      const diskFileName = file.telegramMeta?.telegramFileName || `${file.id}.${file.extension}`;
      let filePath: string;
      try {
        filePath = getSafeUploadPath(diskFileName);
        if (!fs.existsSync(filePath)) {
          filePath = getSafeUploadPath(file.name);
        }
      } catch {
        failedCount++;
        continue;
      }
      if (!fs.existsSync(filePath)) {
        failedCount++;
        continue;
      }

      const uploadId = `retry-${file.id}`;
      const caption = db.buildTelegramCaption(file);
      const startTime = Date.now();

      activeUploadsMap.set(uploadId, {
        uploadId,
        fileName: file.name,
        size: file.size,
        transferred: 0,
        progress: 0,
        speed: '0 MB/s',
        stage: 'cloud',
        stageLabel: 'Enviando para o Telegram Cloud...',
        updatedAt: Date.now()
      });

      try {
        const telegramResult = await telegramService.uploadToSavedMessages(
          filePath,
          file.name,
          caption,
          (percent) => {
            const transferred = Math.round((percent / 100) * file.size);
            const elapsedSec = (Date.now() - startTime) / 1000;
            const speedMBs = elapsedSec > 0 ? ((transferred / (1024 * 1024)) / elapsedSec).toFixed(1) : '1.0';
            activeUploadsMap.set(uploadId, {
              uploadId,
              fileName: file.name,
              size: file.size,
              transferred,
              progress: percent,
              speed: `${speedMBs} MB/s`,
              stage: percent >= 100 ? 'completed' : 'cloud',
              stageLabel: percent >= 100 ? 'Salvo no Telegram' : 'Enviando para o Telegram Cloud...',
              updatedAt: Date.now()
            });
          }
        );

        if (telegramResult.success && telegramResult.messageId) {
          db.updateFile(file.id, {
            telegramMeta: {
              ...file.telegramMeta,
              messageId: telegramResult.messageId,
              chatId: 'me',
              fileSize: file.size,
              mimeType: file.mimeType,
              telegramFileName: path.basename(filePath),
              uploadDate: new Date().toISOString(),
              isUploadedToTelegram: true
            }
          });
          uploadedCount++;
          activeUploadsMap.set(uploadId, {
            uploadId,
            fileName: file.name,
            size: file.size,
            transferred: file.size,
            progress: 100,
            speed: 'Concluído',
            stage: 'completed',
            stageLabel: 'Salvo com sucesso no Telegram',
            updatedAt: Date.now()
          });
          setTimeout(() => activeUploadsMap.delete(uploadId), 10000);
        } else {
          failedCount++;
          activeUploadsMap.delete(uploadId);
        }
      } catch (err) {
        console.error(`Error uploading pending file ${file.name}:`, err);
        failedCount++;
        activeUploadsMap.delete(uploadId);
      }
    }

    // Backup metadata manifest on Telegram if anything was uploaded
    if (uploadedCount > 0) {
      telegramService.syncMetadataToTelegram().catch(() => {});
    }

    res.json({
      success: true,
      uploadedCount,
      failedCount,
      totalPending: pendingFiles.length,
      message: `${uploadedCount} arquivo(s) enviados com sucesso para as Mensagens Salvas do Telegram!${failedCount > 0 ? ` (${failedCount} falharam)` : ''}`
    });
  });

  app.post('/api/telegram/retry-file/:id', async (req, res) => {
    const file = db.getAllFiles().find(f => f.id === req.params.id && !f.isTrash);
    if (!file) return res.status(404).json({ error: 'Arquivo não encontrado' });

    const diskFileName = file.telegramMeta?.telegramFileName || `${file.id}.${file.extension}`;
    let filePath: string;
    try {
      filePath = getSafeUploadPath(diskFileName);
      if (!fs.existsSync(filePath)) {
        filePath = getSafeUploadPath(file.name);
      }
    } catch {
      return res.status(400).json({ error: 'Caminho de arquivo inválido.' });
    }
    if (!fs.existsSync(filePath)) {
      return res.status(400).json({ error: 'Arquivo físico não encontrado no cache local para envio.' });
    }

    const uploadId = (req.body?.uploadId as string) || `retry-${file.id}`;
    const caption = db.buildTelegramCaption(file);
    const startTime = Date.now();

    activeUploadsMap.set(uploadId, {
      uploadId,
      fileName: file.name,
      size: file.size,
      transferred: 0,
      progress: 0,
      speed: '0 MB/s',
      stage: 'cloud',
      stageLabel: 'Enviando para o Telegram Cloud...',
      updatedAt: Date.now()
    });

    try {
      const telegramResult = await telegramService.uploadToSavedMessages(
        filePath,
        file.name,
        caption,
        (percent) => {
          const transferred = Math.round((percent / 100) * file.size);
          const elapsedSec = (Date.now() - startTime) / 1000;
          const speedMBs = elapsedSec > 0 ? ((transferred / (1024 * 1024)) / elapsedSec).toFixed(1) : '1.0';
          activeUploadsMap.set(uploadId, {
            uploadId,
            fileName: file.name,
            size: file.size,
            transferred,
            progress: percent,
            speed: `${speedMBs} MB/s`,
            stage: percent >= 100 ? 'completed' : 'cloud',
            stageLabel: percent >= 100 ? 'Salvo no Telegram' : 'Enviando para o Telegram Cloud...',
            updatedAt: Date.now()
          });
        }
      );

      if (telegramResult.success && telegramResult.messageId) {
        const updated = db.updateFile(file.id, {
          telegramMeta: {
            ...file.telegramMeta,
            messageId: telegramResult.messageId,
            chatId: 'me',
            fileSize: file.size,
            mimeType: file.mimeType,
            telegramFileName: path.basename(filePath),
            uploadDate: new Date().toISOString(),
            isUploadedToTelegram: true
          }
        });

        activeUploadsMap.set(uploadId, {
          uploadId,
          fileName: file.name,
          size: file.size,
          transferred: file.size,
          progress: 100,
          speed: 'Concluído',
          stage: 'completed',
          stageLabel: 'Salvo com sucesso no Telegram',
          updatedAt: Date.now()
        });

        setTimeout(() => activeUploadsMap.delete(uploadId), 10000);

        telegramService.syncMetadataToTelegram().catch(() => {});

        return res.json({
          success: true,
          file: updated,
          message: `"${file.name}" enviado e salvo com sucesso no Telegram!`
        });
      } else {
        activeUploadsMap.delete(uploadId);
        return res.status(502).json({
          success: false,
          error: telegramResult.error || 'Erro ao enviar para o Telegram'
        });
      }
    } catch (err: unknown) {
      activeUploadsMap.delete(uploadId);
      return res.status(500).json({ success: false, error: getErrorMessage(err, 'Erro no envio') });
    }
  });
}
