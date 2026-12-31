import fs from 'fs';
import path from 'path';
import os from 'os';
import { spawn } from 'child_process';
import type express from 'express';
import type { db as dbInstance } from '../database.js';
import {
  getSafeFilePath,
  isSemVer,
  isValidHttpUrl,
  isOfficialReleaseUrl,
  safeFetch
} from '../utils/security.js';
import { getErrorMessage } from '../utils/errors.js';

export interface SystemRouteDeps {
  db: typeof dbInstance;
  uploadsDir: string;
  baseDir: string;
  getSafeUploadPath: (fileName: string) => string;
  systemActionRateLimiter: express.RequestHandler;
}

export function registerSystemRoutes(
  app: express.Express,
  { db, uploadsDir, baseDir, getSafeUploadPath, systemActionRateLimiter }: SystemRouteDeps
): void {
  // ---------------- STREAMING MODE & CACHE DURATION SETTINGS ----------------
  app.get('/api/settings/streaming-mode', (_req, res) => {
    res.json({ 
      mode: db.getStreamingMode(),
      cacheDuration: db.getCacheDuration()
    });
  });

  app.post('/api/settings/streaming-mode', (req, res) => {
    const { mode } = req.body;
    if (mode === 'cloud_direct' || mode === 'temp_cache' || mode === 'local_cache') {
      db.setStreamingMode(mode);
      return res.json({ success: true, mode });
    }
    res.status(400).json({ error: 'Modo inválido. Escolha cloud_direct, temp_cache ou local_cache' });
  });

  app.get('/api/settings/cache-duration', (_req, res) => {
    res.json(db.getCacheDuration());
  });

  app.post('/api/settings/cache-duration', (req, res) => {
    const { value, unit } = req.body;
    const numValue = Math.max(1, parseInt(value, 10) || 1);
    const validUnit = (unit === 'minutes' || unit === 'hours' || unit === 'days') ? unit : 'hours';
    
    let totalMinutes = numValue;
    if (validUnit === 'hours') totalMinutes = numValue * 60;
    if (validUnit === 'days') totalMinutes = numValue * 1440;

    const config = {
      value: numValue,
      unit: validUnit,
      totalMinutes
    };

    db.setCacheDuration(config);
    res.json({ success: true, config });
  });

  // ---------------- LANGUAGE SETTINGS ----------------
  app.get('/api/settings/language', (_req, res) => {
    res.json({ language: db.getLanguage() });
  });

  app.post('/api/settings/language', (req, res) => {
    const { language } = req.body;
    if (language === 'pt' || language === 'en' || language === 'es') {
      db.setLanguage(language);
      return res.json({ success: true, language });
    }
    res.status(400).json({ error: 'Idioma inválido. Escolha pt, en ou es' });
  });

  app.post('/api/cache/clear', (_req, res) => {
    const result = db.clearAllCache(uploadsDir);
    res.json({
      success: true,
      clearedFiles: result.clearedFiles,
      freedBytes: result.freedBytes,
      freedBytesFormatted: (result.freedBytes / (1024 * 1024)).toFixed(2) + ' MB',
      message: `Cache limpo com sucesso! ${result.clearedFiles} arquivo(s) removidos (${(result.freedBytes / (1024 * 1024)).toFixed(2)} MB liberados).`
    });
  });

  app.post('/api/database/deduplicate', (_req, res) => {
    const result = db.deduplicateDuplicateFilesAndMedia();
    res.json({
      success: true,
      removedFiles: result.removedFiles,
      removedVideos: result.removedVideos,
      bytesFreed: result.bytesFreed,
      freedFormatted: (result.bytesFreed / (1024 * 1024)).toFixed(2) + ' MB'
    });
  });

  // ---------------- SYSTEM EXPLORER / LOCAL STORAGE ROUTES ----------------
  app.get('/api/system/storage-paths', (_req, res) => {
    const dataDir = process.env.DRIVEGRAM_DATA_DIR || process.env.DATA_DIR || path.join(baseDir, '..', 'data');
    res.json({
      success: true,
      uploadsDir: uploadsDir,
      dataDir: dataDir
    });
  });

  interface UpdateDownloadState {
    isDownloading: boolean;
    progress: number;
    downloadedBytes: number;
    totalBytes: number;
    status: 'idle' | 'downloading' | 'ready' | 'error';
    error: string | null;
    installerPath: string | null;
  }

  const desktopUpdateState: UpdateDownloadState = {
    isDownloading: false,
    progress: 0,
    downloadedBytes: 0,
    totalBytes: 0,
    status: 'idle',
    error: null,
    installerPath: null
  };

  app.post('/api/system/open-uploads-folder', systemActionRateLimiter, (req, res) => {
    try {
      let targetPath = uploadsDir;

      // Se o cliente solicitar um arquivo específico dentro de uploads
      if (req.body?.fileName && typeof req.body.fileName === 'string') {
        try {
          const safeFilePath = getSafeUploadPath(req.body.fileName);
          if (fs.existsSync(safeFilePath)) {
            targetPath = safeFilePath;
          }
        } catch {}
      }

      if (!fs.existsSync(targetPath)) {
        fs.mkdirSync(targetPath, { recursive: true });
      }

      const isFile = fs.existsSync(targetPath) && fs.statSync(targetPath).isFile();
      const platform = process.platform;

      try {
        if ((process.platform as string) === 'android') {
          return res.json({
            success: true,
            path: targetPath,
            message: 'Diretório no dispositivo: ' + targetPath
          });
        }

        if (platform === 'win32') {
          const normalized = path.normalize(targetPath);
          const args = isFile ? [`/select,${normalized}`] : [normalized];
          const child = spawn('explorer.exe', args, { detached: true, stdio: 'ignore' });
          child.on('error', (err) => {
            console.warn('[DriveGram System] Erro ao disparar explorer.exe:', err);
          });
          child.unref();
        } else if (platform === 'darwin') {
          const args = isFile ? ['-R', targetPath] : [targetPath];
          const child = spawn('open', args, { detached: true, stdio: 'ignore' });
          child.on('error', () => {});
          child.unref();
        } else {
          const dirToOpen = isFile ? path.dirname(targetPath) : targetPath;
          const child = spawn('xdg-open', [dirToOpen], { detached: true, stdio: 'ignore' });
          child.on('error', () => {});
          child.unref();
        }
      } catch (spawnErr: unknown) {
        console.warn('[DriveGram System] Aviso ao despachar comando do explorador nativo:', getErrorMessage(spawnErr));
      }

      return res.json({
        success: true,
        path: targetPath,
        message: 'Pasta aberta no explorador de arquivos'
      });
    } catch (error: unknown) {
      console.error('[DriveGram System] Erro ao abrir pasta local:', error);
      return res.status(500).json({
        success: false,
        error: getErrorMessage(error, 'Falha ao abrir pasta local'),
        path: uploadsDir
      });
    }
  });

  app.post('/api/system/open-logs-folder', systemActionRateLimiter, (_req, res) => {
    try {
      const dataDir = process.env.DRIVEGRAM_DATA_DIR || process.env.DATA_DIR || path.join(baseDir, '..', 'data');
      if (!fs.existsSync(dataDir)) {
        fs.mkdirSync(dataDir, { recursive: true });
      }
      const platform = process.platform;
      if (platform === 'win32') {
        const normalized = path.normalize(dataDir);
        const child = spawn('explorer.exe', [normalized], { detached: true, stdio: 'ignore' });
        child.on('error', (e) => console.warn('[DriveGram System] Erro ao abrir logs no explorer:', e));
        child.unref();
      } else if (platform === 'darwin') {
        spawn('open', [dataDir], { detached: true, stdio: 'ignore' }).unref();
      } else {
        spawn('xdg-open', [dataDir], { detached: true, stdio: 'ignore' }).unref();
      }
      return res.json({ success: true, path: dataDir, message: 'Pasta de logs aberta com sucesso' });
    } catch (err: unknown) {
      return res.status(500).json({ error: getErrorMessage(err, 'Falha ao abrir pasta de logs') });
    }
  });

  app.post('/api/system/open-url', systemActionRateLimiter, (req, res) => {
    const { url } = req.body;
    if (!isValidHttpUrl(url)) {
      return res.status(400).json({ error: 'URL inválida (apenas HTTP/HTTPS permitidos)' });
    }
    try {
      const platform = process.platform;
      if (platform === 'win32') {
        spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
      } else if (platform === 'darwin') {
        spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
      } else {
        spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
      }
      return res.json({ success: true });
    } catch (err: unknown) {
      return res.status(500).json({ error: 'Falha ao abrir URL no navegador' });
    }
  });

  app.post('/api/system/download-and-run-update', systemActionRateLimiter, async (req, res) => {
    const { downloadUrl, version } = req.body;
    if (!isOfficialReleaseUrl(downloadUrl)) {
      return res.status(400).json({ error: 'URL de atualização não autorizada (use apenas releases oficiais do GitHub DriveGram)' });
    }
    const safeVersion = isSemVer(version) ? version.trim() : 'update';

    if (desktopUpdateState.isDownloading) {
      return res.json({
        success: true,
        message: 'Download já em andamento',
        state: desktopUpdateState
      });
    }

    desktopUpdateState.isDownloading = true;
    desktopUpdateState.progress = 0;
    desktopUpdateState.downloadedBytes = 0;
    desktopUpdateState.totalBytes = 0;
    desktopUpdateState.status = 'downloading';
    desktopUpdateState.error = null;

    res.json({
      success: true,
      message: 'Iniciando download do instalador oficial',
      state: desktopUpdateState
    });

    // Background download and execution
    (async () => {
      try {
        const tempDir = os.tmpdir();
        const installerFileName = `DriveGram_${safeVersion}_Setup.exe`;
        const targetPath = getSafeFilePath(tempDir, installerFileName);
        desktopUpdateState.installerPath = targetPath;

        const response = await safeFetch(downloadUrl, {
          headers: { 'User-Agent': 'DriveGram-Desktop-Updater' }
        }, { requireHttps: true });

        if (!response.ok || !response.body) {
          throw new Error(`Falha no download via GitHub (${response.status} ${response.statusText})`);
        }

        const contentLength = response.headers.get('content-length');
        desktopUpdateState.totalBytes = contentLength ? parseInt(contentLength, 10) : 0;

        const fileStream = fs.createWriteStream(targetPath);
        const reader = response.body.getReader();

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            fileStream.write(Buffer.from(value));
            desktopUpdateState.downloadedBytes += value.length;
            if (desktopUpdateState.totalBytes > 0) {
              desktopUpdateState.progress = Math.min(
                100,
                Math.round((desktopUpdateState.downloadedBytes / desktopUpdateState.totalBytes) * 100)
              );
            }
          }
        }

        fileStream.end();
        desktopUpdateState.progress = 100;
        desktopUpdateState.status = 'ready';
        desktopUpdateState.isDownloading = false;

        // Lança o instalador e encerra o Node.js ANTES do NSIS começar a extrair arquivos.
        // Ordem correta para evitar "Error opening file for writing: node.exe" (file lock):
        //   1. Aguarda 1s para o frontend processar a resposta status='ready'
        //   2. Lança o instalador NSIS como processo totalmente independente (detached)
        //   3. Encerra o Node.js IMEDIATAMENTE com process.exit(0)
        //      → node.exe libera o file lock antes do NSIS tentar sobrescrever o arquivo
        if (process.platform === 'win32') {
          setTimeout(async () => {
            try {
              const child = spawn(targetPath, [], {
                detached: true,
                stdio: 'ignore',
                windowsHide: false
              });
              child.unref();

              // Pequena pausa para o SO registrar o spawn antes do exit
              await new Promise((r) => setTimeout(r, 200));

              // Encerra o Node IMEDIATAMENTE — libera o file lock no node.exe
              // O NSIS_HOOK_PREINSTALL já fará um kill adicional como segurança
              console.log('[DriveGram Updater] Encerrando servidor Node para liberar file lock. NSIS iniciado.');
              process.exit(0);
            } catch (e) {
              console.error('[DriveGram Updater] Erro ao iniciar instalador:', e);
            }
          }, 1000);
        }
      } catch (err: unknown) {
        console.error('[DriveGram Updater] Erro ao baixar atualização:', err);
        desktopUpdateState.status = 'error';
        desktopUpdateState.error = getErrorMessage(err, 'Erro ao baixar atualização');
        desktopUpdateState.isDownloading = false;
      }
    })();
  });

  app.get('/api/system/update-progress', (_req, res) => {
    res.json(desktopUpdateState);
  });

  app.post('/api/system/shutdown', (_req, res) => {
    res.json({ success: true, message: 'Encerrando servidor DriveGram...' });
    setTimeout(() => {
      console.log('[DriveGram] Recebida solicitação de encerramento via API. Encerrando processo...');
      process.exit(0);
    }, 400);
  });
}
