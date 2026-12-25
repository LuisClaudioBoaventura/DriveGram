import 'dotenv/config';

process.on('unhandledRejection', (reason: any) => {
  console.warn('[Process Warn] Unhandled rejection:', reason?.message || reason);
});
process.on('uncaughtException', (err: any) => {
  // EADDRINUSE é irrecuperável — não adianta continuar sem escutar na porta
  if (err.code === 'EADDRINUSE') {
    const port = err.port || 5000;
    console.error(`\n[DriveGram] ERRO: A porta ${port} já está em uso!`);
    console.error(`[DriveGram] Feche o DriveGram anterior (Ctrl+C) ou rode o iniciar.bat novamente.`);
    console.error(`[DriveGram] Para liberar manualmente: netstat -aon | findstr :${port}\n`);
    process.exit(1);
  }
  console.error('[Process Error] Uncaught exception:', err?.message || err);
});

import crypto from 'crypto';
import express from 'express';
import cors from 'cors';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { pipeline } from 'stream';
import { execFile, spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { db, fixUtf8Encoding } from './database.js';
import { telegramService, telegramEvents } from './telegram.js';
import { castService } from './cast.js';
import { comicService } from './comicService.js';
import {
  resolveHashCoverDiskPath,
  getMimeForCoverExt,
  persistBufferToHash,
  HASH_COVER_URL_PREFIX
} from './coversStore.js';
import { parseYouTubeUrl, extractYouTubeVideoId, fetchVideoDurationFromWatchPage } from './youtube-parser.js';
import {
  getSafeFilePath,
  isSemVer,
  isValidSessionId,
  escapeHtml,
  safeJsLiteral,
  isValidHttpUrl,
  isAllowedCoverFallbackUrl,
  isOfficialReleaseUrl,
  isSafeMediaOrRelativeUrl,
  safeFetch,
  parseByteRange,
  stripDangerousKeys,
  sanitizeErrorMessage,
  isLoopbackClientIp,
  isAllowedCorsOrigin
} from './utils/security.js';
import { downloadYouTubeVideoToFile } from './youtube-downloader.js';
import { FileType, DriveItem } from '../src/types/index.js';
import {
  estimateAudioDurationSeconds,
  formatSecondsToDurationString,
  formatTotalBookDuration,
  getOrEstimateAudioDurationString,
  parseDurationStringToSeconds
} from '../src/utils/audioDurationUtils.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const UPLOADS_DIR = process.env.DRIVEGRAM_UPLOADS_DIR || process.env.UPLOADS_DIR || path.join(__dirname, '..', 'uploads');
const DATA_DIR_FOR_LOGS = process.env.DRIVEGRAM_DATA_DIR || process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const MAX_LOG_FILE_SIZE_BYTES = 2 * 1024 * 1024; // 2 MB

export function enforceLogFileSizeLimit(): void {
  const candidateLogPaths = [
    path.join(DATA_DIR_FOR_LOGS, 'drivegram.log'),
    path.join(process.cwd(), 'drivegram.log')
  ];

  for (const logPath of candidateLogPaths) {
    try {
      if (fs.existsSync(logPath)) {
        const stat = fs.statSync(logPath);
        if (stat.size >= MAX_LOG_FILE_SIZE_BYTES) {
          const rotatedPath = `${logPath}.1`;
          try {
            // Rotação real: preserva o histórico recente em drivegram.log.1 antes de reiniciar o log ativo
            if (fs.existsSync(rotatedPath)) {
              fs.unlinkSync(rotatedPath);
            }
            fs.renameSync(logPath, rotatedPath);
          } catch (_) {
            // No Windows, se um handle do processo pai mantiver drivegram.log aberto,
            // copia o conteúdo atual para .1 e trunca o arquivo ativo para 0.
            try {
              fs.copyFileSync(logPath, rotatedPath);
            } catch (_) {}
            try {
              fs.truncateSync(logPath, 0);
            } catch (_) {}
          }
        }
      }
    } catch (_) {}
  }
}

enforceLogFileSizeLimit();
const logCleanupInterval = setInterval(enforceLogFileSizeLimit, 30 * 1000);
if (typeof logCleanupInterval.unref === 'function') {
  logCleanupInterval.unref();
}

if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

// Helper para prevenir ataques de Path Traversal ao acessar arquivos do disco
export function getSafeUploadPath(fileName: string): string {
  return getSafeFilePath(UPLOADS_DIR, fileName);
}

// Configurar o callback de backup automático contínuo na nuvem (Telegram)
db.setCloudBackupCallback(async () => {
  try {
    const client = await telegramService.ensureClient();
    if (client && telegramService.getAuthState().isConnected) {
      if (!telegramService.isInitialSyncDone()) {
        console.log('[DriveGram Auto-Backup] Backup preventivamente suspenso: aguardando reconciliação inicial com a nuvem.');
        return;
      }
      await telegramService.syncMetadataToTelegram();
    }
  } catch (err: any) {
    console.warn('[DriveGram Auto-Backup] Erro ao sincronizar metadados no Telegram em segundo plano:', err?.message || err);
  }
});

// Helper para localizar arquivos locais existentes testando múltiplos nomes possíveis
export function resolveExistingLocalFilePath(file: any): string | null {
  if (!file) return null;
  const candidates = [
    file.telegramMeta?.telegramFileName,
    `${file.id}.${file.extension}`,
    file.name,
    `${file.id}_${file.name}`,
    file.extension ? `${file.id}.${file.extension.toLowerCase()}` : null
  ].filter(Boolean) as string[];

  for (const name of candidates) {
    try {
      const candidatePath = getSafeUploadPath(name);
      if (fs.existsSync(candidatePath) && fs.statSync(candidatePath).size > 0) {
        return candidatePath;
      }
    } catch (_) {}
  }
  return null;
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
  filename: (_req, file, cb) => {
    const originalClean = fixUtf8Encoding(file.originalname);
    const cleanOriginalName = path.basename(originalClean).replace(/[^a-zA-Z0-9._\-]/g, '_');
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
    cb(null, uniqueSuffix + '-' + cleanOriginalName);
  }
});
const upload = multer({ 
  storage,
  limits: { fileSize: 2 * 1024 * 1024 * 1024 } // 2GB max per file
});

const app = express();
app.disable('x-powered-by');
const PORT = process.env.PORT || 5000;

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});

// Sanitiza mensagens de erro 5xx para não vazar caminhos absolutos do host ou stack traces
app.use((_req, res, next) => {
  const originalJson = res.json.bind(res);
  res.json = ((body: any) => {
    if (res.statusCode >= 500 && body && typeof body === 'object' && !Array.isArray(body)) {
      const sanitized: Record<string, any> = { ...body };
      if (typeof sanitized.error === 'string') {
        sanitized.error = sanitizeErrorMessage(sanitized.error, 'Erro interno do servidor');
      }
      if (typeof sanitized.message === 'string') {
        sanitized.message = sanitizeErrorMessage(sanitized.message, 'Erro interno do servidor');
      }
      if (typeof sanitized.details === 'string') {
        sanitized.details = sanitizeErrorMessage(sanitized.details, '');
      }
      return originalJson(sanitized);
    }
    return originalJson(body);
  }) as typeof res.json;
  next();
});

const ALLOW_LAN_API = process.env.DRIVEGRAM_ALLOW_LAN_API === '1' || process.env.DRIVEGRAM_ALLOW_LAN_API === 'true';

const LAN_ALLOWED_API_PREFIXES = [
  '/api/health',
  '/api/status',
  '/api/stream/',
  '/api/covers/',
  '/api/cast/session/',
  '/api/cast/mirror/',
  '/api/cast/network-ip'
];

const LOOPBACK_ONLY_API_PREFIXES = [
  '/api/system/shutdown',
  '/api/system/open-uploads-folder',
  '/api/system/open-logs-folder',
  '/api/system/open-url',
  '/api/system/download-and-run-update',
  '/api/media/open-external'
];

function isLanAllowedApiPath(reqPath: string): boolean {
  return LAN_ALLOWED_API_PREFIXES.some(prefix =>
    prefix.endsWith('/') ? reqPath.startsWith(prefix) : reqPath === prefix || reqPath.startsWith(`${prefix}/`)
  );
}

function isLoopbackOnlyApiPath(reqPath: string): boolean {
  return LOOPBACK_ONLY_API_PREFIXES.some(prefix => reqPath === prefix || reqPath.startsWith(`${prefix}/`));
}

// CORS restrito a origens confiáveis do DriveGram (LAN apenas em rotas de Cast/TV/stream)
app.use((req, res, next) => {
  const reqPath = req.path || '';
  const allowLanOrigin = ALLOW_LAN_API || isLanAllowedApiPath(reqPath) || reqPath.startsWith('/tv');
  const origin = req.headers.origin;
  res.setHeader('Vary', 'Origin');

  const corsMiddleware = cors({
    origin: (reqOrigin, callback) => {
      if (isAllowedCorsOrigin(reqOrigin, allowLanOrigin)) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    credentials: Boolean(origin && isAllowedCorsOrigin(origin, allowLanOrigin)),
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Range', 'X-Adult-Vault-Token', 'X-Requested-With'],
    exposedHeaders: ['Content-Range', 'Content-Length', 'Accept-Ranges', 'Content-Type']
  });
  return corsMiddleware(req, res, next);
});

// Proteção LAN: por padrão, outros dispositivos da rede só acessam player TV/Cast/streaming
app.use((req, res, next) => {
  const reqPath = req.path || '';
  if (!reqPath.startsWith('/api/')) return next();
  if (isLoopbackClientIp(req.socket.remoteAddress)) return next();

  // Ações locais do sistema operacional são sempre exclusivas de loopback
  if (isLoopbackOnlyApiPath(reqPath)) {
    return res.status(403).json({ error: 'Ação permitida apenas no computador local.' });
  }
  if (ALLOW_LAN_API || isLanAllowedApiPath(reqPath)) {
    return next();
  }
  return res.status(403).json({
    error: 'Acesso pela rede local restrito ao player TV/Cast. Defina DRIVEGRAM_ALLOW_LAN_API=1 para liberar a API completa na LAN.'
  });
});

// Limite JSON em dois níveis: 2 MB padrão global, 25 MB apenas em rotas de mídia/capa/backup
const defaultJsonParser = express.json({ limit: '2mb' });
const largeJsonParser = express.json({ limit: '25mb' });
const LARGE_JSON_ROUTE_PREFIXES = [
  '/api/books',
  '/api/comics',
  '/api/videos',
  '/api/personal-videos',
  '/api/recipes',
  '/api/series',
  '/api/audio-shows',
  '/api/podcasts',
  '/api/adult-videos',
  '/api/adult-performers',
  '/api/sagas',
  '/api/book-sagas',
  '/api/covers',
  '/api/settings',
  '/api/database'
];

app.use((req, res, next) => {
  const isMutation = req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH';
  const reqPath = req.path || '';
  if (isMutation && LARGE_JSON_ROUTE_PREFIXES.some(prefix => reqPath.startsWith(prefix))) {
    return largeJsonParser(req, res, next);
  }
  return defaultJsonParser(req, res, next);
});

// Rate limiter leve em memória para endpoints sensíveis (sem dependências extras)
const rateLimiterBuckets = new Map<string, { count: number; resetAt: number }>();
const rateLimiterCleanup = setInterval(() => {
  const now = Date.now();
  for (const [k, v] of rateLimiterBuckets.entries()) {
    if (now >= v.resetAt) rateLimiterBuckets.delete(k);
  }
}, 60 * 1000);
if (typeof rateLimiterCleanup.unref === 'function') {
  rateLimiterCleanup.unref();
}

function createRateLimiter(options: { name: string; windowMs: number; max: number; message: string }) {
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const ip = req.socket.remoteAddress || 'local';
    const key = `${options.name}:${ip}`;
    const now = Date.now();
    const entry = rateLimiterBuckets.get(key);
    if (!entry || now >= entry.resetAt) {
      rateLimiterBuckets.set(key, { count: 1, resetAt: now + options.windowMs });
      return next();
    }
    entry.count += 1;
    if (entry.count > options.max) {
      const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      return res.status(429).json({ error: options.message, retryAfterSec });
    }
    return next();
  };
}

const vaultAuthRateLimiter = createRateLimiter({
  name: 'vault-auth',
  windowMs: 60 * 1000,
  max: 20,
  message: 'Muitas tentativas de autenticação no Red Locker. Aguarde um minuto.'
});
const telegramAuthRateLimiter = createRateLimiter({
  name: 'telegram-auth',
  windowMs: 60 * 1000,
  max: 15,
  message: 'Muitas tentativas de login no Telegram. Aguarde um minuto.'
});
const systemActionRateLimiter = createRateLimiter({
  name: 'system-action',
  windowMs: 60 * 1000,
  max: 20,
  message: 'Limite de ações do sistema excedido. Aguarde um minuto.'
});

function getFileType(extension: string): FileType {
  const ext = extension.toLowerCase().replace('.', '');
  if (['mp4', 'mkv', 'avi', 'mov', 'webm', 'm4v', 'flv'].includes(ext)) return 'video';
  if (['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac'].includes(ext)) return 'audio';
  if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp', 'avif'].includes(ext)) return 'image';
  if (['pdf'].includes(ext)) return 'pdf';
  if (['cbr', 'cbz', 'cbt', 'cb7'].includes(ext)) return 'comic';
  if (['epub', 'mobi', 'azw', 'azw3', 'fb2'].includes(ext)) return 'ebook';
  if (['vtt', 'srt', 'sub', 'ass', 'sbv'].includes(ext)) return 'subtitle';
  if (['doc', 'docx', 'txt', 'rtf', 'odt', 'xlsx', 'xls', 'csv', 'pptx', 'ppt', 'md'].includes(ext)) return 'document';
  if (['zip', 'rar', '7z', 'tar', 'gz'].includes(ext)) return 'archive';
  if (['js', 'ts', 'jsx', 'tsx', 'html', 'css', 'json', 'py', 'java', 'c', 'cpp', 'go', 'rs', 'php', 'sql'].includes(ext)) return 'code';
  return 'other';
}

// ---------------- HEALTH CHECK (AND READINESS PROBE) ----------------
app.get(['/api/health', '/api/status'], (_req, res) => {
  enforceLogFileSizeLimit();
  res.json({
    status: 'ok',
    uptime: Math.round(process.uptime()),
    timestamp: Date.now(),
    version: '1.32.0',
    uploadsDir: UPLOADS_DIR,
    isEmbedded: Boolean(process.env.DRIVEGRAM_EMBEDDED)
  });
});

// ---------------- FOLDERS ----------------
app.get('/api/folders', (req, res) => {
  const parentId = (req.query.parentId as string) || null;
  const all = req.query.all === 'true';
  if (all) {
    return res.json(db.getAllFolders());
  }
  res.json(db.getFolders(parentId));
});

app.post('/api/folders', (req, res) => {
  const { name, parentId, color, description } = req.body;
  if (!name) return res.status(400).json({ error: 'Nome da pasta é obrigatório' });
  const cleanName = fixUtf8Encoding(name);
  const folder = db.createFolder(cleanName, parentId || null, color, description);

  if (telegramService.isConnected()) {
    const caption = db.buildTelegramFolderCaption(folder.id);
    if (caption) {
      telegramService.sendSavedMessage(caption).catch(() => {});
    }
  }

  res.status(201).json(folder);
});

app.patch('/api/folders/:id', (req, res) => {
  const body = { ...req.body };
  if (body.name) body.name = fixUtf8Encoding(body.name);
  const folder = db.updateFolder(req.params.id, body);
  if (!folder) return res.status(404).json({ error: 'Pasta não encontrada' });

  if (telegramService.isConnected()) {
    const caption = db.buildTelegramFolderCaption(folder.id);
    if (caption) {
      telegramService.sendSavedMessage(caption).catch(() => {});
    }
  }

  res.json(folder);
});

app.post('/api/folders/repair-orphans', (_req, res) => {
  try {
    const result = db.repairOrphanFolders();
    res.json(result);
  } catch (e: any) {
    res.status(500).json({ error: e.message || 'Erro ao reparar pastas órfãs' });
  }
});

app.delete('/api/folders/:id', async (req, res) => {
  const permanent = req.query.permanent === 'true';
  const result = db.deleteFolder(req.params.id, permanent);

  if (permanent && result.deletedFiles && result.deletedFiles.length > 0) {
    for (const f of result.deletedFiles) {
      if (f.telegramMeta?.messageId) {
        await telegramService.deleteMessageFromTelegram(f.telegramMeta.messageId);
      }
      const diskFileName = f.telegramMeta?.telegramFileName || `${f.id}.${f.extension}`;
      try {
        const filePath = getSafeUploadPath(diskFileName);
        if (fs.existsSync(filePath)) {
          fs.unlinkSync(filePath);
        }
      } catch (e) {}
    }
  }

  if (permanent) {
    telegramService.syncMetadataToTelegram({ force: true }).catch(() => {});
  }

  res.json({ success: true });
});

// ---------------- FILES ----------------
app.get('/api/files', (req, res) => {
  const parentId = (req.query.parentId as string) || null;
  const all = req.query.all === 'true';
  if (all) {
    return res.json(db.getAllFiles());
  }
  res.json(db.getFiles(parentId));
});

interface ServerUploadProgress {
  uploadId: string;
  fileName: string;
  size: number;
  transferred: number;
  progress: number;
  speed: string;
  stage: 'local' | 'cloud' | 'completed' | 'error';
  stageLabel: string;
  updatedAt: number;
}
const activeUploadsMap = new Map<string, ServerUploadProgress>();
const inFlightUploadsMap = new Map<string, Promise<DriveItem>>();

app.get(['/api/uploads/progress/:id', '/api/upload-progress/:id'], (req, res) => {
  const progress = activeUploadsMap.get(req.params.id);
  if (progress) {
    res.json(progress);
  } else {
    res.json({ progress: 0, transferred: 0, size: 0, stage: 'idle', speed: '' });
  }
});

app.post('/api/files/upload', async (req, res) => {
  // Processa o upload com multer manualmente para capturar erros do Multer (ex: arquivo grande demais)
  // dentro do handler e retornar respostas HTTP adequadas em vez do 500 genérico do Express.
  await new Promise<void>((resolve) => {
    upload.single('file')(req as any, res as any, (err) => {
      if (err) {
        const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
        const message =
          err.code === 'LIMIT_FILE_SIZE'
            ? `Arquivo muito grande. Limite máximo: 2GB.`
            : `Erro ao processar o arquivo: ${err.message}`;
        console.error('[Upload] Multer error:', err.message, err.code);
        res.status(status).json({ error: message });
        // Mark as responded so the main handler skips execution
        (req as any).__multerError = true;
      }
      resolve();
    });
  });

  // If multer already responded with an error, stop processing
  if ((req as any).__multerError) return;

  const uploadId = (req.body.uploadId as string) || ('up-' + Date.now() + '-' + Math.random().toString(36).substring(2, 5));

  try {
    if (!req.file) {
      console.warn('[Upload] Requisição recebida sem nenhum arquivo anexado.');
      return res.status(400).json({ error: 'Nenhum arquivo enviado' });
    }

    const originalname = fixUtf8Encoding(req.file.originalname);
    const { size, mimetype, path: tempFilePath } = req.file;
    let parentId = req.body.parentId || null;
    const relativePath = req.body.relativePath ? fixUtf8Encoding(req.body.relativePath as string) : undefined;
    const courseId = req.body.courseId || undefined;
    const moduleId = req.body.moduleId || undefined;
    const lessonId = req.body.lessonId || undefined;

    console.log(`[Upload] Arquivo recebido em disco: "${originalname}" (${(size / (1024 * 1024)).toFixed(2)} MB, tipo: ${mimetype}) -> ${tempFilePath}`);

    // Initialise cloud stage in tracker
    activeUploadsMap.set(uploadId, {
      uploadId,
      fileName: originalname,
      size,
      transferred: 0,
      progress: 0,
      speed: 'Conectando ao Telegram...',
      stage: 'cloud',
      stageLabel: 'Enviando para o Telegram Cloud...',
      updatedAt: Date.now()
    });

    // If folder upload with relative path, recursively resolve or create subfolders
    if (relativePath && relativePath.includes('/')) {
      const pathSegments = relativePath.split('/').slice(0, -1); // folders only
      let currentParent = parentId;

      for (const segment of pathSegments) {
        if (!segment.trim()) continue;
        const allFolders = db.getAllFolders();
        let existing = allFolders.find(f => f.parentId === currentParent && f.name === segment.trim() && !f.isTrash);
        if (!existing) {
          existing = db.createFolder(segment.trim(), currentParent);
        }
        currentParent = existing.id;
      }
      parentId = currentParent;
    }

    // 1. Deduplicação contra arquivos existentes no banco já salvos no Telegram
    const allFiles = db.getAllFiles();
    const existingFile = allFiles.find(f => 
      !f.isTrash && 
      f.name.toLowerCase() === originalname.toLowerCase() && 
      f.size === size && 
      (f.parentId || null) === (parentId || null) &&
      f.telegramMeta?.isUploadedToTelegram &&
      f.telegramMeta?.messageId
    );

    if (existingFile) {
      console.log(`[Upload] ⚡ Arquivo idêntico já existente no Drive ("${originalname}" em parentId: ${parentId}). Reutilizando registro ${existingFile.id}.`);
      try {
        if (fs.existsSync(tempFilePath)) fs.unlinkSync(tempFilePath);
      } catch (_) {}

      activeUploadsMap.set(uploadId, {
        uploadId,
        fileName: originalname,
        size,
        transferred: size,
        progress: 100,
        speed: 'Já sincronizado',
        stage: 'completed',
        stageLabel: 'Arquivo já sincronizado no Telegram',
        updatedAt: Date.now()
      });
      setTimeout(() => activeUploadsMap.delete(uploadId), 5000);

      return res.status(200).json(existingFile);
    }

    // 2. Trava contra uploads concorrentes do mesmíssimo arquivo
    const uploadFingerprint = `${parentId || 'root'}:${originalname.toLowerCase()}:${size}`;
    const inFlightPromise = inFlightUploadsMap.get(uploadFingerprint);
    if (inFlightPromise) {
      console.log(`[Upload] ⏳ Upload do mesmo arquivo já em andamento ("${originalname}"). Aguardando conclusão da requisição ativa.`);
      try {
        if (fs.existsSync(tempFilePath)) fs.unlinkSync(tempFilePath);
      } catch (_) {}

      const finishedItem = await inFlightPromise;
      activeUploadsMap.set(uploadId, {
        uploadId,
        fileName: originalname,
        size,
        transferred: size,
        progress: 100,
        speed: 'Concluído',
        stage: 'completed',
        stageLabel: 'Salvo com sucesso no Telegram',
        updatedAt: Date.now()
      });
      setTimeout(() => activeUploadsMap.delete(uploadId), 5000);

      return res.status(200).json(finishedItem);
    }

    let uploadResolve!: (item: DriveItem) => void;
    let uploadReject!: (err: any) => void;
    const currentUploadPromise = new Promise<DriveItem>((resPromise, rejPromise) => {
      uploadResolve = resPromise;
      uploadReject = rejPromise;
    });
    inFlightUploadsMap.set(uploadFingerprint, currentUploadPromise);

    const ext = path.extname(originalname);
    const fileType = getFileType(ext);

    // Format high-density caption for Telegram
    const caption = db.buildTelegramCaption({
      name: originalname,
      size,
      parentId,
      type: fileType,
      mimeType: req.file?.mimetype
    });

    console.log(`[Upload] Enviando "${originalname}" para o Telegram Cloud...`);
    const startTime = Date.now();
    let lastLoggedPercent = 0;
    // Upload to Telegram Saved Messages (or fallback in demo mode)
    const telegramResult = await telegramService.uploadToSavedMessages(
      tempFilePath,
      originalname,
      caption,
      (percent) => {
        const transferred = Math.round((percent / 100) * size);
        const elapsedSec = (Date.now() - startTime) / 1000;
        const speedMBs = elapsedSec > 0 ? ((transferred / (1024 * 1024)) / elapsedSec).toFixed(1) : '1.0';

        if (percent - lastLoggedPercent >= 10 || percent === 100) {
          lastLoggedPercent = percent;
          console.log(`[Upload] Progresso de "${originalname}": ${percent}% (${(transferred / (1024 * 1024)).toFixed(1)} MB / ${(size / (1024 * 1024)).toFixed(1)} MB, ${speedMBs} MB/s)`);
        }

        activeUploadsMap.set(uploadId, {
          uploadId,
          fileName: originalname,
          size,
          transferred,
          progress: percent,
          speed: `${speedMBs} MB/s`,
          stage: percent >= 100 ? 'completed' : 'cloud',
          stageLabel: percent >= 100 ? 'Salvo no Telegram' : 'Enviando para o Telegram Cloud...',
          updatedAt: Date.now()
        });
      }
    );

    // Se o upload para o Telegram falhou (ex: não conectado, sessão expirada),
    // lança um erro descritivo para o catch tratar e retornar 500 com mensagem clara.
    if (!telegramResult.success && telegramResult.error) {
      throw new Error(telegramResult.error);
    }

    // Register in database
    const newFile = db.createFile({
      name: originalname,
      parentId,
      size,
      mimeType: mimetype,
      extension: ext.replace('.', ''),
      type: fileType,
      telegramMeta: {
        messageId: telegramResult.messageId,
        chatId: 'me',
        fileSize: size,
        mimeType: mimetype,
        telegramFileName: req.file.filename,
        uploadDate: new Date().toISOString(),
        isUploadedToTelegram: telegramResult.success
      },
      courseId,
      moduleId,
      lessonId
    });

    uploadResolve(newFile);
    inFlightUploadsMap.delete(uploadFingerprint);

    console.log(`[Upload] ✅ Arquivo enviado ao Telegram com sucesso (Msg ID: ${telegramResult.messageId}) e registrado como ${newFile.id}`);

    activeUploadsMap.set(uploadId, {
      uploadId,
      fileName: originalname,
      size,
      transferred: size,
      progress: 100,
      speed: 'Concluído',
      stage: 'completed',
      stageLabel: 'Salvo com sucesso no Telegram',
      updatedAt: Date.now()
    });

    setTimeout(() => {
      activeUploadsMap.delete(uploadId);
    }, 15000);

    // Limpa o arquivo temporário do disco após salvar com sucesso no Telegram
    try {
      if (fs.existsSync(tempFilePath)) fs.unlinkSync(tempFilePath);
    } catch (_unlinkErr) {}

    res.status(201).json(newFile);
  } catch (e: any) {
    const origName = req.file?.originalname ? fixUtf8Encoding(req.file.originalname) : 'Arquivo';
    const parentId = req.body?.parentId || 'root';
    const fSize = req.file?.size || 0;
    const fingerprint = `${parentId}:${origName.toLowerCase()}:${fSize}`;
    inFlightUploadsMap.delete(fingerprint);

    // Log detalhado com stack trace para facilitar diagnóstico
    console.error('[Upload] Erro no handler de upload:', e?.message || e);
    if (e?.stack) console.error('[Upload] Stack trace:', e.stack);

    // Limpa o arquivo temporário do disco em caso de erro (evita acúmulo de lixo)
    try {
      const tmpPath = req.file?.path;
      if (tmpPath && fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch (_unlinkErr) {}

    activeUploadsMap.set(uploadId, {
      uploadId,
      fileName: req.file?.originalname || 'Arquivo',
      size: req.file?.size || 0,
      transferred: 0,
      progress: 0,
      speed: 'Erro',
      stage: 'error',
      stageLabel: e?.message || 'Falha no envio',
      updatedAt: Date.now()
    });
    res.status(500).json({ error: e.message || 'Erro ao processar upload' });
  }
});

app.patch('/api/files/:id', (req, res) => {
  const sanitizedUpdates = stripDangerousKeys(req.body, ['id', 'createdAt']);
  if (sanitizedUpdates.telegramMeta && typeof sanitizedUpdates.telegramMeta === 'object') {
    const existingFile = db.getAllFiles().find(f => f.id === req.params.id);
    const metaUpdates = stripDangerousKeys(sanitizedUpdates.telegramMeta as Record<string, any>, ['telegramFileName']);
    if (existingFile?.telegramMeta) {
      sanitizedUpdates.telegramMeta = { ...existingFile.telegramMeta, ...metaUpdates };
    } else {
      sanitizedUpdates.telegramMeta = metaUpdates;
    }
  }
  const file = db.updateFile(req.params.id, sanitizedUpdates);
  if (!file) return res.status(404).json({ error: 'Arquivo não encontrado' });
  res.json(file);
});

app.get('/api/files/duplicates', (req, res) => {
  const parentId = (req.query.parentId as string) || null;
  const groups = db.findDuplicates(parentId);
  res.json(groups);
});

app.post('/api/files/check-duplicate', (req, res) => {
  const { name, size, parentId } = req.body;
  if (!name || size === undefined) {
    return res.status(400).json({ error: 'name e size são obrigatórios' });
  }
  const result = db.checkDuplicate(name, Number(size), parentId || null);
  res.json(result);
});

// ---------------- CAST & SMART TV NETWORK TRANSMISSION ----------------
app.get('/api/cast/devices', async (_req, res) => {
  const devices = await castService.scanNetworkDevices();
  res.json(devices);
});

app.get('/api/cast/network-ip', (_req, res) => {
  const localIp = castService.getLocalIpAddress();
  res.json({
    ip: localIp,
    port: PORT,
    baseUrl: `http://${localIp}:${PORT}`
  });
});

app.post('/api/cast/play', async (req, res) => {
  const { deviceId, mediaUrl, title } = req.body;
  if (!deviceId || !mediaUrl) {
    return res.status(400).json({ error: 'deviceId e mediaUrl são obrigatórios' });
  }
  const result = await castService.playOnDevice(deviceId, mediaUrl, title);
  res.json(result);
});

app.post('/api/cast/control', async (req, res) => {
  const { deviceId, action, params } = req.body;
  if (!deviceId || !action) {
    return res.status(400).json({ error: 'deviceId e action são obrigatórios' });
  }
  const result = await castService.controlDevice(deviceId, action, params);
  res.json(result);
});

app.post('/api/cast/add-device', (req, res) => {
  const { ip, name } = req.body;
  if (!ip || typeof ip !== 'string') {
    return res.status(400).json({ error: 'IP do dispositivo é obrigatório' });
  }
  const device = castService.addManualDevice(ip, name);
  res.json({ success: true, device });
});

// TV Interactive Session Endpoints (SSE & Remote Commands)
app.get('/api/cast/session/:sessionId/events', (req, res) => {
  const { sessionId } = req.params;
  const rawIp = (req.headers['x-forwarded-for'] as string)?.split(',')[0].trim() || req.socket.remoteAddress || '';
  const userAgent = (req.headers['user-agent'] as string) || '';
  if (rawIp) {
    castService.registerConnectedClient(rawIp, userAgent);
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('Access-Control-Allow-Origin', '*');

  const session = castService.getOrCreateSession(sessionId);
  res.write(`data: ${JSON.stringify({ type: 'init', state: session.state })}\n\n`);

  const unsubscribe = castService.addSessionListener(sessionId, (event, data) => {
    try {
      res.write(`data: ${JSON.stringify({ type: event, ...data })}\n\n`);
    } catch {}
  });

  const keepAliveInterval = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {}
  }, 15000);

  req.on('close', () => {
    clearInterval(keepAliveInterval);
    unsubscribe();
  });
});

app.post('/api/cast/session/:sessionId/command', (req, res) => {
  const { sessionId } = req.params;
  const command = req.body;
  const delivered = castService.sendSessionCommand(sessionId, command);
  res.json({ success: true, delivered });
});

app.post('/api/cast/session/:sessionId/state', (req, res) => {
  const { sessionId } = req.params;
  castService.updateSessionState(sessionId, req.body);
  res.json({ success: true });
});

app.get('/api/cast/session/:sessionId/state', (req, res) => {
  const { sessionId } = req.params;
  const state = castService.getSessionState(sessionId);
  res.json(state);
});

// Screen Mirroring WebRTC Signaling
app.post('/api/cast/mirror/signal', (req, res) => {
  const { roomId = 'default', type, payload } = req.body;
  if (!type || !payload) {
    return res.status(400).json({ error: 'type e payload são obrigatórios' });
  }
  castService.pushMirrorSignal(roomId, type, payload);
  res.json({ success: true });
});

app.get('/api/cast/mirror/signal', (req, res) => {
  const roomId = (req.query.roomId as string) || 'default';
  const since = Number(req.query.since) || 0;
  const signals = castService.getMirrorSignals(roomId, since);
  res.json({ signals, timestamp: Date.now() });
});

app.delete('/api/files/:id', async (req, res) => {
  const permanent = req.query.permanent === 'true';
  const result = db.deleteFile(req.params.id, permanent);

  if (permanent && result.deletedFile) {
    const file = result.deletedFile;
    if (file.telegramMeta?.messageId) {
      await telegramService.deleteMessageFromTelegram(file.telegramMeta.messageId);
    }
    const diskFileName = file.telegramMeta?.telegramFileName || `${file.id}.${file.extension}`;
    try {
      const filePath = getSafeUploadPath(diskFileName);
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    } catch (e) {}
  }

  if (permanent) {
    telegramService.syncMetadataToTelegram({ force: true }).catch(() => {});
  }

  res.json({ success: true });
});

// ---------------- TRASH RESTORE & EMPTY ----------------
app.post('/api/trash/restore/:id', (req, res) => {
  const isFolder = req.body.isFolder === true;
  db.restoreItem(req.params.id, isFolder);
  res.json({ success: true, message: 'Item restaurado com sucesso!' });
});

app.post('/api/trash/empty', async (_req, res) => {
  const deletedFiles = db.emptyTrash();
  for (const file of deletedFiles) {
    if (file.telegramMeta?.messageId) {
      await telegramService.deleteMessageFromTelegram(file.telegramMeta.messageId);
    }
    const diskFileName = file.telegramMeta?.telegramFileName || `${file.id}.${file.extension}`;
    try {
      const filePath = getSafeUploadPath(diskFileName);
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    } catch (e) {}
  }

  telegramService.syncMetadataToTelegram({ force: true }).catch(() => {});
  res.json({ success: true, message: 'Lixeira esvaziada e arquivos removidos do Telegram com sucesso!' });
});

function convertToWebVTT(rawText: string): string {
  let vtt = rawText.replace(/\r\n|\r/g, '\n').trim();
  // Convert SRT comma millisecond format to WebVTT period format: 00:00:01,000 -> 00:00:01.000
  vtt = vtt.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
  vtt = vtt.replace(/(\d{2}:\d{2}),(\d{3})/g, '00:$1.$2');
  if (!vtt.startsWith('WEBVTT')) {
    vtt = 'WEBVTT\n\n' + vtt;
  }
  return vtt;
}

// ---------------- SUBTITLES WEBVTT ROUTE ----------------
app.get('/api/subtitles/:id', async (req, res) => {
  res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
  res.setHeader('Access-Control-Allow-Origin', '*');

  const file = db.getAllFiles().find(f => f.id === req.params.id);
  if (!file) {
    const sampleVtt = `WEBVTT\n\n1\n00:00:00.500 --> 00:00:05.000\nBem-vindos ao DriveGram Cloud!`;
    return res.send(sampleVtt);
  }

  const diskFileName = file.telegramMeta?.telegramFileName || `${file.id}.${file.extension}`;
  let filePath = '';
  try {
    filePath = getSafeUploadPath(diskFileName);
  } catch (e) {
    return res.status(400).send('Invalid file path');
  }

  // If local file exists, read it
  if (fs.existsSync(filePath)) {
    try {
      const rawText = fs.readFileSync(filePath, 'utf-8');
      const vtt = convertToWebVTT(rawText);
      return res.send(vtt);
    } catch (e) {}
  }

  // If not on disk, fetch subtitle purely in memory from Telegram (Zero Disk Write)
  if (file.telegramMeta?.messageId) {
    try {
      const buffer = await telegramService.getMediaBufferInMemory(file.telegramMeta.messageId);
      if (buffer) {
        return res.send(convertToWebVTT(buffer.toString('utf-8')));
      }
    } catch (e) {
      console.warn(`Could not fetch subtitle in-memory from Telegram for file ${file.id}:`, e);
    }
  }

  // Fallback default sample if content cannot be read
  const sampleVtt = `WEBVTT\n\n1\n00:00:01.000 --> 00:00:06.000\n${file.name.replace(/\.[^/.]+$/, "")}\n\n2\n00:00:06.500 --> 00:00:15.000\nLegenda sincronizada automaticamente no DriveGram.`;
  res.send(sampleVtt);
});

// ---------------- COMICS & HQS (CBR / CBZ) ROUTES ----------------
app.get('/api/comic/:id/manifest', async (req, res) => {
  try {
    const file = db.getAllFiles().find(f => f.id === req.params.id);
    if (!file) return res.status(404).json({ error: 'HQ/Comic não encontrada' });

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

    // If file is not complete on disk, download it from Telegram
    if (!isFileComplete && file.telegramMeta?.messageId) {
      console.log(`[DriveGram Comic] Downloading HQ "${file.name}" to disk for page extraction...`);
      const uploadId = `comic-${file.id}`;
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
      try {
        await telegramService.downloadMediaByMessageId(
          file.telegramMeta.messageId, 
          filePath,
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
        setTimeout(() => activeUploadsMap.delete(uploadId), 15000);
      } catch (err: any) {
        console.error(`[DriveGram Comic] Error downloading HQ ${file.id}:`, err);
        activeUploadsMap.set(uploadId, {
          uploadId,
          fileName: file.name,
          size: expectedSize,
          transferred: 0,
          progress: 0,
          speed: '',
          stage: 'error',
          stageLabel: err.message || 'Falha no download da HQ',
          updatedAt: Date.now()
        });
        throw err;
      }
    }

    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: 'Arquivo da HQ não disponível no momento' });
    }

    const manifest = await comicService.getManifest(file.id, filePath, file.name);
    res.json(manifest);
  } catch (e: any) {
    console.error('Error getting comic manifest:', e);
    res.status(500).json({ error: e.message || 'Erro ao processar HQ' });
  }
});

app.get('/api/comic/:id/page/:pageIndex', async (req, res) => {
  try {
    const file = db.getAllFiles().find(f => f.id === req.params.id);
    if (!file) return res.status(404).json({ error: 'HQ/Comic não encontrada' });

    const existingLocalPath = resolveExistingLocalFilePath(file);
    const diskFileName = file.telegramMeta?.telegramFileName || `${file.id}.${file.extension}`;
    const filePath = existingLocalPath || getSafeUploadPath(diskFileName);
    const expectedSize = file.size || file.telegramMeta?.fileSize || 0;
    const isFileComplete = fs.existsSync(filePath) && (expectedSize === 0 || fs.statSync(filePath).size >= Math.floor(expectedSize * 0.95));

    if (!isFileComplete && file.telegramMeta?.messageId) {
      const uploadId = `comic-${file.id}`;
      const dlStart = Date.now();
      activeUploadsMap.set(uploadId, { uploadId, fileName: file.name, size: expectedSize, transferred: 0, progress: 0, speed: 'Conectando...', stage: 'cloud', stageLabel: `Baixando HQ "${file.name}"...`, updatedAt: Date.now() });
      try {
        await telegramService.downloadMediaByMessageId(file.telegramMeta.messageId, filePath, (pct, transferred, total) => {
          const speed = ((transferred / (1024 * 1024)) / Math.max(0.2, (Date.now() - dlStart) / 1000)).toFixed(1);
          activeUploadsMap.set(uploadId, { uploadId, fileName: file.name, size: total, transferred, progress: pct, speed: `${speed} MB/s`, stage: pct >= 100 ? 'completed' : 'cloud', stageLabel: pct >= 100 ? 'HQ baixada!' : `Baixando "${file.name}" (${pct}%)...`, updatedAt: Date.now() });
        }, expectedSize);
        db.touchFileCachedAt(file.id);
        activeUploadsMap.set(uploadId, { uploadId, fileName: file.name, size: expectedSize, transferred: expectedSize, progress: 100, speed: 'Concluído', stage: 'completed', stageLabel: 'HQ baixada!', updatedAt: Date.now() });
        setTimeout(() => activeUploadsMap.delete(uploadId), 15000);
      } catch (dlErr: any) {
        activeUploadsMap.set(uploadId, { uploadId, fileName: file.name, size: expectedSize, transferred: 0, progress: 0, speed: '', stage: 'error', stageLabel: dlErr.message || 'Falha no download', updatedAt: Date.now() });
        throw dlErr;
      }
    }

    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: 'Arquivo da HQ não disponível' });
    }

    const pageIndex = parseInt(req.params.pageIndex, 10);
    const page = await comicService.getPage(file.id, filePath, file.name, pageIndex);

    res.setHeader('Content-Type', page.mimeType);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(page.buffer);
  } catch (e: any) {
    console.error('Error streaming comic page:', e);
    res.status(500).json({ error: e.message || 'Erro ao carregar página da HQ' });
  }
});

// ---------------- MEDIA & FILE CACHE STATUS & ON-DEMAND LOCAL CACHING ----------------
app.get(['/api/video/:id/cache-status', '/api/file/:id/cache-status'], (req, res) => {
  try {
    const file = db.getAllFiles().find(f => f.id === req.params.id);
    if (!file) return res.status(404).json({ error: 'Arquivo não encontrado' });

    const existingLocalPath = resolveExistingLocalFilePath(file);
    const diskFileName = file.telegramMeta?.telegramFileName || `${file.id}.${file.extension}`;
    const filePath = existingLocalPath || getSafeUploadPath(diskFileName);
    const expectedSize = file.size || file.telegramMeta?.fileSize || 0;
    const fileExists = fs.existsSync(filePath);
    const fileSizeOnDisk = fileExists ? fs.statSync(filePath).size : 0;
    const activeDownload = activeUploadsMap.get(`video-${file.id}`);
    const isActivelyDownloading = !!activeDownload && activeDownload.stage !== 'completed' && activeDownload.stage !== 'error';

    const isCached = !isActivelyDownloading && fileExists && (
      (expectedSize > 0 && fileSizeOnDisk >= Math.floor(expectedSize * 0.95)) ||
      (expectedSize === 0 && fileSizeOnDisk > 1024)
    );

    res.json({
      cached: isCached,
      size: expectedSize || fileSizeOnDisk || (activeDownload?.size || 0),
      transferred: isCached ? (fileSizeOnDisk || expectedSize) : (activeDownload?.transferred || 0),
      progress: isCached ? 100 : (activeDownload?.progress || 0),
      speed: isCached ? 'Pasta uploads' : (activeDownload?.speed || ''),
      stage: isCached ? 'completed' : (activeDownload?.stage || (isActivelyDownloading ? 'cloud' : 'idle')),
      stageLabel: isCached ? 'Vídeo disponível na pasta uploads!' : (activeDownload?.stageLabel || (isActivelyDownloading ? 'Baixando...' : 'Não iniciado')),
      isDownloading: isActivelyDownloading
    });
  } catch (e: any) {
    res.status(500).json({ error: e.message || 'Erro ao verificar status do vídeo' });
  }
});

app.post(['/api/video/:id/cache', '/api/file/:id/cache'], async (req, res) => {
  try {
    const file = db.getAllFiles().find(f => f.id === req.params.id);
    if (!file) return res.status(404).json({ error: 'Arquivo não encontrado' });

    const existingLocalPath = resolveExistingLocalFilePath(file);
    const diskFileName = file.telegramMeta?.telegramFileName || `${file.id}.${file.extension}`;
    const filePath = existingLocalPath || getSafeUploadPath(diskFileName);
    const expectedSize = file.size || file.telegramMeta?.fileSize || 0;
    const fileExists = fs.existsSync(filePath);
    const fileSizeOnDisk = fileExists ? fs.statSync(filePath).size : 0;
    const activeDownload = activeUploadsMap.get(`video-${file.id}`);
    const isActivelyDownloading = !!activeDownload && activeDownload.stage !== 'completed' && activeDownload.stage !== 'error';

    const isCached = !isActivelyDownloading && fileExists && (
      (expectedSize > 0 && fileSizeOnDisk >= Math.floor(expectedSize * 0.95)) ||
      (expectedSize === 0 && fileSizeOnDisk > 1024)
    );

    if (isCached) {
      db.touchFileCachedAt(file.id);
      return res.json({ cached: true, message: 'Arquivo já está salvo na pasta uploads' });
    }

    if (!file.telegramMeta?.messageId) {
      return res.status(400).json({ error: 'Arquivo não possui registro no Telegram' });
    }

    const uploadId = `video-${file.id}`;
    const existing = activeUploadsMap.get(uploadId);
    if (existing && existing.stage !== 'completed' && existing.stage !== 'error') {
      return res.json({ cached: false, isDownloading: true, message: 'Download já em andamento' });
    }

    activeUploadsMap.set(uploadId, {
      uploadId,
      fileName: file.name,
      size: expectedSize,
      transferred: 0,
      progress: 0,
      speed: 'Conectando ao Telegram...',
      stage: 'cloud',
      stageLabel: `⚡ Conectando e baixando "${file.name}" para a pasta uploads...`,
      updatedAt: Date.now()
    });

    // Start download in background
    (async () => {
      const dlStartTime = Date.now();
      try {
        await telegramService.downloadMediaByMessageId(
          file.telegramMeta!.messageId!,
          filePath,
          (pct, transferred, total) => {
            const elapsedSec = Math.max(0.2, (Date.now() - dlStartTime) / 1000);
            const currentTrans = transferred > 0 ? transferred : 0;
            const currentTotal = total > 0 ? total : expectedSize;
            const speedMBs = ((currentTrans / (1024 * 1024)) / elapsedSec).toFixed(2);
            const safePct = Math.min(100, Math.max(0, isNaN(pct) ? Math.round((currentTrans / (currentTotal || 1)) * 100) : pct));

            activeUploadsMap.set(uploadId, {
              uploadId,
              fileName: file.name,
              size: currentTotal,
              transferred: currentTrans,
              progress: safePct,
              speed: `${speedMBs} MB/s`,
              stage: safePct >= 100 ? 'completed' : 'cloud',
              stageLabel: safePct >= 100 ? 'Vídeo salvo na pasta uploads!' : `⚡ Baixando "${file.name}" (${safePct}% - ${speedMBs} MB/s)...`,
              updatedAt: Date.now()
            });
          },
          expectedSize
        );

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
          stageLabel: 'Vídeo salvo na pasta uploads com sucesso!',
          updatedAt: Date.now()
        });

        if (!file.telegramMeta!.telegramFileName || file.telegramMeta!.telegramFileName !== diskFileName) {
          file.telegramMeta!.telegramFileName = diskFileName;
          db.updateFile(file.id, { telegramMeta: file.telegramMeta });
        }
      } catch (err: any) {
        console.error(`[Video Download] Error downloading video ${file.id}:`, err);
        activeUploadsMap.set(uploadId, {
          uploadId,
          fileName: file.name,
          size: expectedSize,
          transferred: 0,
          progress: 0,
          speed: '',
          stage: 'error',
          stageLabel: err.message || 'Erro ao baixar vídeo para a pasta uploads',
          updatedAt: Date.now()
        });
      }
    })();

    res.json({ cached: false, isDownloading: true, message: 'Download iniciado' });
  } catch (e: any) {
    res.status(500).json({ error: e.message || 'Erro ao iniciar download do vídeo' });
  }
});

// Helper para mapear Content-Type preciso baseado na extensão do arquivo
function getMimeType(fileName: string, fallback?: string): string {
  const ext = path.extname(fileName).toLowerCase();
  const mimeMap: Record<string, string> = {
    // Vídeo
    '.mp4': 'video/mp4',
    '.m4v': 'video/mp4',
    '.mkv': 'video/x-matroska',
    '.webm': 'video/webm',
    '.mov': 'video/quicktime',
    '.avi': 'video/x-msvideo',
    '.wmv': 'video/x-ms-wmv',
    '.flv': 'video/x-flv',
    '.ts': 'video/mp2t',
    '.3gp': 'video/3gpp',
    // Áudio
    '.mp3': 'audio/mpeg',
    '.m4a': 'audio/mp4',
    '.aac': 'audio/aac',
    '.ogg': 'audio/ogg',
    '.oga': 'audio/ogg',
    '.opus': 'audio/opus',
    '.wav': 'audio/wav',
    '.flac': 'audio/flac',
    '.weba': 'audio/webm',
    // Documentos / Livros
    '.pdf': 'application/pdf',
    '.epub': 'application/epub+zip',
    '.txt': 'text/plain; charset=utf-8',
    '.json': 'application/json',
    // Imagens
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
    '.avif': 'image/avif',
    // Quadrinhos
    '.cbz': 'application/vnd.comicbook+zip',
    '.cbr': 'application/vnd.comicbook-rar',
    '.zip': 'application/zip',
    '.rar': 'application/x-rar-compressed'
  };
  return mimeMap[ext] || (fallback && fallback !== 'application/octet-stream' ? fallback : (ext.endsWith('mp3') ? 'audio/mpeg' : 'video/mp4'));
}

// ---------------- STREAMING & PREVIEW (SUPPORTS CLOUD, TEMP CACHE & LOCAL CACHE) ----------------
app.get('/api/stream/:id', async (req, res) => {
  try {
    const file = db.getAllFiles().find(f => f.id === req.params.id);
    if (!file) return res.status(404).json({ error: 'Arquivo não encontrado' });

    // Proteção server-side: impede streaming direto de arquivos do Red Locker sem sessão desbloqueada
    if (db.getAdultVaultStatus().isConfigured && db.isAdultVaultFileId(file.id) && !isValidAdultVaultRequest(req, true)) {
      return res.status(401).json({ error: 'Cofre Red Locker bloqueado', locked: true });
    }

    const localFilePath = resolveExistingLocalFilePath(file);
    const diskFileName = file.telegramMeta?.telegramFileName || `${file.id}.${file.extension}`;
    const filePath = localFilePath || getSafeUploadPath(diskFileName);
    const mimeType = getMimeType(file.name || `${file.id}.${file.extension}`, file.mimeType);

    // Subtitle handler
    if (file.type === 'subtitle' || file.extension === 'srt' || file.extension === 'vtt') {
      res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
      res.setHeader('Access-Control-Allow-Origin', '*');
      if (fs.existsSync(filePath)) {
        try {
          const rawText = fs.readFileSync(filePath, 'utf-8');
          return res.send(convertToWebVTT(rawText));
        } catch (e) {}
      } else if (file.telegramMeta?.messageId) {
        const buffer = await telegramService.getMediaBufferInMemory(file.telegramMeta.messageId);
        if (buffer) {
          return res.send(convertToWebVTT(buffer.toString('utf-8')));
        }
      }
    }

    // 1. PRIORIDADE MÁXIMA: Arquivo já existe no disco local (baixado ou enviado)
    // Se o arquivo existe e tem tamanho > 0, SEMPRE sirva localmente com suporte a Range (HTTP 206)
    if (fs.existsSync(filePath)) {
      const stat = fs.statSync(filePath);
      if (stat.size > 0) {
        db.touchFileCachedAt(file.id);
        const fileSize = stat.size;
        const range = req.headers.range;

        if (req.method === 'HEAD') {
          res.writeHead(200, {
            'Content-Length': fileSize,
            'Content-Type': mimeType,
            'Accept-Ranges': 'bytes',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
            'Access-Control-Allow-Headers': '*',
            'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges, Content-Type',
          });
          return res.end();
        }

        if (range) {
          const parsedRange = parseByteRange(range, fileSize);
          if (!parsedRange.valid) {
            res.status(416).setHeader('Content-Range', `bytes */${fileSize}`);
            return res.end();
          }

          const { start, end } = parsedRange;
          const chunksize = (end - start) + 1;
          const streamFile = fs.createReadStream(filePath, { start, end });
          const isUnsafeInline = ['image/svg+xml', 'text/html', 'application/xhtml+xml'].includes(mimeType);
          res.writeHead(206, {
            'Content-Range': `bytes ${start}-${end}/${fileSize}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': chunksize,
            'Content-Type': mimeType,
            'X-Content-Type-Options': 'nosniff',
            ...(isUnsafeInline ? { 'Content-Disposition': `attachment; filename="${encodeURIComponent(file.name || 'file')}"` } : {}),
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
            'Access-Control-Allow-Headers': '*',
            'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges, Content-Type',
          });
          res.on('close', () => { if (!streamFile.destroyed) streamFile.destroy(); });
          streamFile.on('error', () => { if (!res.headersSent) res.status(500).end(); else res.end(); });
          return streamFile.pipe(res);
        } else {
          const isUnsafeInline = ['image/svg+xml', 'text/html', 'application/xhtml+xml'].includes(mimeType);
          res.writeHead(200, {
            'Content-Length': fileSize,
            'Content-Type': mimeType,
            'Accept-Ranges': 'bytes',
            'X-Content-Type-Options': 'nosniff',
            ...(isUnsafeInline ? { 'Content-Disposition': `attachment; filename="${encodeURIComponent(file.name || 'file')}"` } : {}),
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
            'Access-Control-Allow-Headers': '*',
            'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges, Content-Type',
          });
          const fullStream = fs.createReadStream(filePath);
          res.on('close', () => { if (!fullStream.destroyed) fullStream.destroy(); });
          fullStream.on('error', () => { if (!res.headersSent) res.status(500).end(); else res.end(); });
          return fullStream.pipe(res);
        }
      }
    }

    // 2. Arquivo na Nuvem Telegram (Streaming direto ou Cache temporário)
    if (file.telegramMeta?.messageId && telegramService.getAuthState().isConnected) {
      const range = req.headers.range;
      let fileSize = file.size || file.telegramMeta.fileSize || 0;

      // Se fileSize não estiver salvo no DB, tenta recuperar do cache de metadados MTProto
      if (fileSize === 0) {
        const cachedLoc = telegramService.getCachedFileLocation(file.telegramMeta.messageId);
        if (cachedLoc && cachedLoc.fileSize > 0) {
          fileSize = cachedLoc.fileSize;
          file.size = fileSize;
          if (file.telegramMeta) file.telegramMeta.fileSize = fileSize;
          db.updateFile(file.id, { size: fileSize, telegramMeta: file.telegramMeta });
        }
      }

      let start = 0;
      let end = fileSize > 0 ? fileSize - 1 : 0;

      if (range) {
        const parts = range.replace(/bytes=/, "").split("-");
        start = parseInt(parts[0], 10);
        if (parts[1]) {
          end = parseInt(parts[1], 10);
        } else if (fileSize > 0) {
          end = fileSize - 1;
        } else {
          end = 0; // Deixa o streamMediaDirect preencher com doc.size real
        }
      }

      // Suporte ativo aos modos de streaming configurados (temp_cache ou local_cache)
      const streamingMode = db.getStreamingMode();
      if ((streamingMode === 'temp_cache' || streamingMode === 'local_cache') && !fs.existsSync(filePath)) {
        const cacheUploadId = `stream-cache-${file.id}`;
        if (!activeUploadsMap.has(cacheUploadId)) {
          (async () => {
            try {
              activeUploadsMap.set(cacheUploadId, {
                uploadId: cacheUploadId,
                fileName: file.name,
                size: fileSize,
                transferred: 0,
                progress: 0,
                speed: 'Em segundo plano...',
                stage: 'cloud',
                stageLabel: `Armazenando em cache (${streamingMode === 'temp_cache' ? 'temporário' : 'local'})...`,
                updatedAt: Date.now()
              });

              await telegramService.downloadMediaByMessageId(
                file.telegramMeta!.messageId!,
                filePath,
                (pct, transferred, total) => {
                  const item = activeUploadsMap.get(cacheUploadId);
                  if (item) {
                    item.progress = pct;
                    item.transferred = transferred;
                    item.size = total;
                    item.updatedAt = Date.now();
                  }
                },
                fileSize
              );

              if (fs.existsSync(filePath) && fs.statSync(filePath).size > 0) {
                db.touchFileCachedAt(file.id);
                activeUploadsMap.delete(cacheUploadId);
                console.log(`[DriveGram Stream Cache] Arquivo "${file.name}" gravado com sucesso no disco (${streamingMode})!`);
              }
            } catch (cacheErr: any) {
              activeUploadsMap.delete(cacheUploadId);
              console.warn(`[DriveGram Stream Cache] Download em background de "${file.name}" falhou:`, cacheErr?.message);
            }
          })();
        }
      }

      let streamed = await telegramService.streamMediaDirect(
        file.telegramMeta.messageId,
        start,
        end,
        fileSize,
        mimeType,
        res,
        file.telegramMeta.chatId || 'me'
      );

      // Auto-healing: If direct streaming failed and headers weren't sent, attempt auto-locating the message in Telegram
      if (!streamed && !res.headersSent) {
        try {
          const client = await telegramService.ensureClient();
          if (client) {
            const chat = file.telegramMeta.chatId || 'me';
            // 1. Check adjacent IDs (e.g. messageId + 1, messageId - 1)
            const candidateIds = [file.telegramMeta.messageId + 1, file.telegramMeta.messageId - 1];
            let recoveredMsgId: number | null = null;
            for (const candId of candidateIds) {
              if (candId > 0) {
                const checkMsgs = await client.getMessages(chat, { ids: [candId] });
                if (checkMsgs && checkMsgs[0] && checkMsgs[0].media) {
                  recoveredMsgId = candId;
                  break;
                }
              }
            }

            // 2. If not found in adjacent, search by clean filename
            if (!recoveredMsgId) {
              const searchName = file.name.replace(/\.[^.]+$/, '').trim();
              const searchMsgs = await client.getMessages(chat, { search: searchName, limit: 5 });
              for (const m of searchMsgs || []) {
                if (m && m.media) {
                  recoveredMsgId = m.id;
                  break;
                }
              }
            }

            if (recoveredMsgId && recoveredMsgId !== file.telegramMeta.messageId) {
              console.log(`[DriveGram Stream Auto-Heal] Arquivo "${file.name}" atualizado de msgId ${file.telegramMeta.messageId} para msgId ${recoveredMsgId}`);
              file.telegramMeta.messageId = recoveredMsgId;
              db.updateFile(file.id, { telegramMeta: file.telegramMeta });
              // Retry stream with recovered ID
              streamed = await telegramService.streamMediaDirect(
                recoveredMsgId,
                start,
                end,
                fileSize,
                mimeType,
                res,
                chat
              );
            }
          }
        } catch (healErr: any) {
          console.warn('[DriveGram Stream Auto-Heal] Erro ao tentar auto-recuperar ID da mensagem:', healErr?.message);
        }
      }

      if (streamed) return;
      if (res.headersSent || res.writableEnded) {
        if (!res.writableEnded && !res.closed && !res.destroyed) {
          try { res.end(); } catch (e) {}
        }
        return;
      }

      // Fallback: If direct streaming failed before sending headers, cache file to disk and stream immediately
      if (!res.headersSent) {
        try {
          console.log(`[DriveGram Stream] Direct stream failed, caching "${file.name}" to disk for seamless playback...`);
          await telegramService.downloadMediaByMessageId(file.telegramMeta.messageId, filePath, undefined, fileSize);
          if (fs.existsSync(filePath) && fs.statSync(filePath).size > 0) {
            db.touchFileCachedAt(file.id);
            const finalSize = fs.statSync(filePath).size;
            const finalEnd = Math.min(end, finalSize - 1);
            const chunksize = (finalEnd - start) + 1;
            res.writeHead(206, {
              'Content-Range': `bytes ${start}-${finalEnd}/${finalSize}`,
              'Accept-Ranges': 'bytes',
              'Content-Length': chunksize,
              'Content-Type': mimeType,
              'Access-Control-Allow-Origin': '*',
              'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
              'Access-Control-Allow-Headers': '*',
              'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges, Content-Type',
            });
            return fs.createReadStream(filePath, { start, end: finalEnd }).pipe(res);
          }
        } catch (cacheErr: any) {
          console.error(`[DriveGram Stream] Cache-and-stream fallback failed:`, cacheErr?.message);
        }
      }
    }

    // 3. Fallback final: se não foi possível transmitir
    if (!res.headersSent) {
      res.status(404).json({ error: 'Mídia não disponível no momento. Baixe o arquivo para reprodução local.' });
    } else if (!res.writableEnded && !res.closed && !res.destroyed) {
      try { res.end(); } catch (e) {}
    }
  } catch (err) {
    console.error(`[DriveGram Stream Error]`, err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Erro ao processar streaming' });
    } else if (!res.writableEnded && !res.closed && !res.destroyed) {
      try { res.end(); } catch (e) {}
    }
  }
});

// ---------------- M3U PLAYLIST & EXTERNAL PLAYER ROUTE ----------------
app.get('/api/stream/:id/playlist.m3u', (req, res) => {
  const file = db.getAllFiles().find(f => f.id === req.params.id);
  if (!file) return res.status(404).send('Arquivo não encontrado');
  const title = file.name || 'DriveGram Stream';
  const host = req.headers.host || `127.0.0.1:${PORT}`;
  const streamUrl = `${req.protocol}://${host}/api/stream/${file.id}`;

  const m3u = `#EXTM3U\n#EXTINF:-1,${title.replace(/[\r\n]/g, ' ')}\n${streamUrl}\n`;
  res.setHeader('Content-Type', 'audio/x-mpegurl; charset=utf-8');
  res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(file.name || 'stream')}.m3u"`);
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.send(m3u);
});

app.post('/api/media/open-external', (req, res) => {
  const { url, title } = req.body;
  if (!isValidHttpUrl(url)) {
    return res.status(400).json({ error: 'URL HTTP/HTTPS válida é obrigatória' });
  }
  const safeTitle = String(title || 'DriveGram').replace(/[\r\n]/g, ' ').slice(0, 180);

  if (process.platform === 'win32') {
    const vlcCandidates = [
      'C:\\Program Files\\VideoLAN\\VLC\\vlc.exe',
      'C:\\Program Files (x86)\\VideoLAN\\VLC\\vlc.exe'
    ];
    const vlcPath = vlcCandidates.find(p => fs.existsSync(p));
    if (vlcPath) {
      execFile(vlcPath, [url, `--meta-title=${safeTitle}`], { windowsHide: true }, () => {});
      return res.json({ success: true, player: 'vlc' });
    } else {
      const tempM3u = path.join(os.tmpdir(), 'drivegram_stream.m3u');
      fs.writeFileSync(tempM3u, `#EXTM3U\n#EXTINF:-1,${safeTitle}\n${url}\n`, 'utf-8');
      spawn('explorer.exe', [tempM3u], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
      return res.json({ success: true, player: 'default' });
    }
  }

  res.json({ success: false, message: 'Plataforma não suporta execução direta' });
});

// ---------------- CAPAS & THUMBNAILS VIA TELEGRAM & CACHE LOCAL ----------------
app.get('/api/covers/telegram/:messageId', async (req, res) => {
  try {
    const messageId = parseInt(req.params.messageId, 10);
    if (!messageId || isNaN(messageId)) {
      return res.status(400).json({ error: 'messageId inválido' });
    }

    const coversDir = path.join(UPLOADS_DIR, 'covers');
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
  } catch (e: any) {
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
    const filePath = resolveHashCoverDiskPath(UPLOADS_DIR, req.params.fileName);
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
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Erro ao migrar capas' });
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
    const coversDir = path.join(UPLOADS_DIR, 'covers');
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
  } catch (e: any) {
    res.status(400).json({ error: 'Nome de capa inválido' });
  }
});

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
  const result = db.clearAllCache(UPLOADS_DIR);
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
  const dataDir = process.env.DRIVEGRAM_DATA_DIR || process.env.DATA_DIR || path.join(__dirname, '..', 'data');
  res.json({
    success: true,
    uploadsDir: UPLOADS_DIR,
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
    let targetPath = UPLOADS_DIR;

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
    } catch (spawnErr: any) {
      console.warn('[DriveGram System] Aviso ao despachar comando do explorador nativo:', spawnErr?.message || spawnErr);
    }

    return res.json({
      success: true,
      path: targetPath,
      message: 'Pasta aberta no explorador de arquivos'
    });
  } catch (error: any) {
    console.error('[DriveGram System] Erro ao abrir pasta local:', error);
    return res.status(500).json({
      success: false,
      error: error?.message || 'Falha ao abrir pasta local',
      path: UPLOADS_DIR
    });
  }
});

app.post('/api/system/open-logs-folder', systemActionRateLimiter, (_req, res) => {
  try {
    const dataDir = process.env.DRIVEGRAM_DATA_DIR || process.env.DATA_DIR || path.join(__dirname, '..', 'data');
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
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Falha ao abrir pasta de logs' });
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
  } catch (err: any) {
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
    } catch (err: any) {
      console.error('[DriveGram Updater] Erro ao baixar atualização:', err);
      desktopUpdateState.status = 'error';
      desktopUpdateState.error = err?.message || 'Erro ao baixar atualização';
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

// ---------------- FILE DOWNLOAD ON DEMAND ----------------
app.get('/api/files/download/:id', async (req, res) => {
  const file = db.getAllFiles().find(f => f.id === req.params.id);
  if (!file) return res.status(404).json({ error: 'Arquivo não encontrado' });

  // Proteção server-side: impede download direto de arquivos do Red Locker sem sessão desbloqueada
  if (db.getAdultVaultStatus().isConfigured && db.isAdultVaultFileId(file.id) && !isValidAdultVaultRequest(req, true)) {
    return res.status(401).json({ error: 'Cofre Red Locker bloqueado', locked: true });
  }

  const existingLocalPath = resolveExistingLocalFilePath(file);
  const diskFileName = file.telegramMeta?.telegramFileName || `${file.id}.${file.extension}`;
  const filePath = existingLocalPath || getSafeUploadPath(diskFileName);

  if (!fs.existsSync(filePath) && file.telegramMeta?.messageId) {
    const uploadId = `download-${file.id}`;
    const expectedSize = file.size || file.telegramMeta?.fileSize || 0;
    const dlStart = Date.now();
    activeUploadsMap.set(uploadId, { uploadId, fileName: file.name, size: expectedSize, transferred: 0, progress: 0, speed: 'Conectando...', stage: 'cloud', stageLabel: `⚡ Baixando "${file.name}"...`, updatedAt: Date.now() });
    try {
      await telegramService.downloadMediaByMessageId(file.telegramMeta.messageId, filePath, (pct, transferred, total) => {
        const speed = ((transferred / (1024 * 1024)) / Math.max(0.2, (Date.now() - dlStart) / 1000)).toFixed(2);
        activeUploadsMap.set(uploadId, { uploadId, fileName: file.name, size: total, transferred, progress: pct, speed: `${speed} MB/s`, stage: pct >= 100 ? 'completed' : 'cloud', stageLabel: pct >= 100 ? 'Download concluído!' : `⚡ Baixando "${file.name}" (${pct}%)...`, updatedAt: Date.now() });
      }, expectedSize);
      db.touchFileCachedAt(file.id);
      const finalSz = fs.existsSync(filePath) ? fs.statSync(filePath).size : expectedSize;
      activeUploadsMap.set(uploadId, { uploadId, fileName: file.name, size: finalSz, transferred: finalSz, progress: 100, speed: 'Concluído', stage: 'completed', stageLabel: 'Arquivo salvo!', updatedAt: Date.now() });
      setTimeout(() => activeUploadsMap.delete(uploadId), 15000);
    } catch (dlErr: any) {
      activeUploadsMap.set(uploadId, { uploadId, fileName: file.name, size: expectedSize, transferred: 0, progress: 0, speed: '', stage: 'error', stageLabel: dlErr.message || 'Falha no download', updatedAt: Date.now() });
    }
  }

  if (fs.existsSync(filePath)) {
    return res.download(filePath, file.name);
  } else {
    res.status(404).json({ error: 'Arquivo indisponível no momento' });
  }
});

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
  } catch (e: any) {
    console.error('Error creating book from folder:', e);
    res.status(500).json({ error: e.message || 'Erro ao criar livro da pasta' });
  }
});

app.post('/api/books/sync-root', (_req, res) => {
  try {
    const result = db.syncBooksFromRootFolder();
    res.json(result);
  } catch (e: any) {
    console.error('Error syncing books from root folder:', e);
    res.status(500).json({ error: e.message || 'Erro ao sincronizar pastas de livros e audiolivros' });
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

    let results: any[] = [];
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
        const data: any = await response.json();
        if (data.items && Array.isArray(data.items) && data.items.length > 0) {
          isGoogleSuccess = true;
          results = data.items.map((item: any) => {
            const info = item.volumeInfo || {};
            const isbns = info.industryIdentifiers || [];
            const isbnObj = isbns.find((x: any) => x.type === 'ISBN_13') || isbns.find((x: any) => x.type === 'ISBN_10') || isbns[0];
            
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
    } catch (gErr: any) {
      console.warn('[Google Books API] Request failed, trying OpenLibrary fallback:', gErr.message);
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
          const olData: any = await olRes.json();
          if (olData.docs && Array.isArray(olData.docs) && olData.docs.length > 0) {
            results = olData.docs.map((doc: any) => {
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
      } catch (olErr: any) {
        console.warn('[OpenLibrary API] Request failed:', olErr.message);
      }
    }

    res.json({ results });
  } catch (error: any) {
    console.error('Error in Google Books search route:', error);
    res.status(500).json({ error: error.message || 'Erro ao buscar livros' });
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

    const item: any = await response.json();
    const info = item.volumeInfo || {};
    const isbns = info.industryIdentifiers || [];
    const isbnObj = isbns.find((x: any) => x.type === 'ISBN_13') || isbns.find((x: any) => x.type === 'ISBN_10') || isbns[0];
    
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
  } catch (error: any) {
    console.error('Error fetching Google Books volume details:', error);
    res.status(500).json({ error: error.message || 'Erro ao carregar detalhes do livro' });
  }
});

// ---------------- COMICS & MANGAS ----------------
app.get('/api/comics', (_req, res) => {
  res.json(db.getComics());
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
  } catch (e: any) {
    console.error('Error creating comic from folder:', e);
    res.status(500).json({ error: e.message || 'Erro ao criar quadrinho da pasta' });
  }
});

app.post('/api/comics/sync-root', (_req, res) => {
  try {
    const result = db.syncComicsFromRootFolder();
    res.json(result);
  } catch (e: any) {
    console.error('Error syncing comics from root folder:', e);
    res.status(500).json({ error: e.message || 'Erro ao sincronizar pastas de quadrinhos e mangás' });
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

// ---------------- BASE64 IMAGE CONVERTER HELPER ----------------
export async function downloadImageAsBase64(imageUrl: string): Promise<string | null> {
  if (!imageUrl || typeof imageUrl !== 'string') return null;
  if (imageUrl.startsWith('data:image/')) return imageUrl;

  // Local cover file
  if (imageUrl.startsWith('/api/covers/local/')) {
    try {
      const uploadsBase = process.env.DRIVEGRAM_UPLOADS_DIR || process.env.UPLOADS_DIR || path.join(path.dirname(__filename), '..', 'uploads');
      const cleanName = path.basename(imageUrl.split('?')[0]);
      const locPath = path.join(uploadsBase, 'covers', cleanName);
      if (fs.existsSync(locPath)) {
        const buf = fs.readFileSync(locPath);
        const ext = path.extname(cleanName).toLowerCase().replace('.', '');
        const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
        return `data:${mime};base64,${buf.toString('base64')}`;
      }
    } catch (e) {}
  }

  // Telegram cover: check cache first
  if (imageUrl.startsWith('/api/covers/telegram/')) {
    try {
      const match = imageUrl.match(/\/api\/covers\/telegram\/(\d+)/);
      if (match && match[1]) {
        const msgId = match[1];
        const uploadsBase = process.env.DRIVEGRAM_UPLOADS_DIR || process.env.UPLOADS_DIR || path.join(path.dirname(__filename), '..', 'uploads');
        const coversDir = path.join(uploadsBase, 'covers');
        if (fs.existsSync(coversDir)) {
          const files = fs.readdirSync(coversDir);
          const found = files.find(f => f.startsWith(`cover_tg_${msgId}_`) || f.includes(`_${msgId}_`));
          if (found) {
            const buf = fs.readFileSync(path.join(coversDir, found));
            const ext = path.extname(found).toLowerCase().replace('.', '');
            const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
            return `data:${mime};base64,${buf.toString('base64')}`;
          }
        }
      }
    } catch (e) {}
  }

  // External URL
  if (imageUrl.startsWith('http://') || imageUrl.startsWith('https://')) {
    const tryUrls = [
      imageUrl,
      `https://wsrv.nl/?url=${encodeURIComponent(imageUrl)}`,
      `https://images.weserv.nl/?url=${encodeURIComponent(imageUrl)}`,
      `https://api.allorigins.win/raw?url=${encodeURIComponent(imageUrl)}`
    ];

    for (const u of tryUrls) {
      try {
        const res = await safeFetch(u, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
            'Accept': 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
            'Referer': 'https://www.imdb.com/'
          },
          signal: AbortSignal.timeout(6000)
        });
        if (res.ok) {
          const buf = Buffer.from(await res.arrayBuffer());
          if (buf.length > 50) {
            let mime = (res.headers.get('content-type') || '').split(';')[0].trim();
            if (!mime.startsWith('image/')) {
              if (buf[0] === 0xff && buf[1] === 0xd8) mime = 'image/jpeg';
              else if (buf[0] === 0x89 && buf[1] === 0x50) mime = 'image/png';
              else if (buf[0] === 0x52 && buf[1] === 0x49) mime = 'image/webp';
              else mime = 'image/jpeg';
            }
            return `data:${mime};base64,${buf.toString('base64')}`;
          }
        }
      } catch (e) {
        // try next fallback URL
      }
    }
  }

  return null;
}

app.post('/api/utils/image-to-base64', async (req, res) => {
  try {
    const { url } = req.body;
    if (!url || typeof url !== 'string') {
      return res.status(400).json({ error: 'URL é obrigatória' });
    }
    const base64 = await downloadImageAsBase64(url);
    if (!base64) {
      return res.status(502).json({ error: 'Não foi possível converter a imagem para base64' });
    }
    res.json({ base64 });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Erro ao converter imagem' });
  }
});

// ---------------- FILMES & VÍDEOS ----------------
app.get('/api/videos', (_req, res) => {
  res.json(db.getVideos());
});

app.get('/api/videos/sagas', (_req, res) => {
  res.json(db.getMovieSagas());
});

app.get('/api/videos/sagas/covers', (_req, res) => {
  res.json(db.getSagaCovers());
});

app.put('/api/videos/sagas/:name/cover', async (req, res) => {
  try {
    const sagaName = decodeURIComponent(req.params.name);
    let { coverImage } = req.body;
    if (!coverImage || typeof coverImage !== 'string') {
      return res.status(400).json({ error: 'coverImage é obrigatório' });
    }
    if (!coverImage.startsWith('data:image/') && !coverImage.includes('images.unsplash.com')) {
      const b64 = await downloadImageAsBase64(coverImage);
      if (b64) coverImage = b64;
    }
    db.setSagaCover(sagaName, coverImage);
    res.json({ success: true, name: sagaName, coverImage });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Erro ao salvar capa da saga' });
  }
});

app.get('/api/videos/:id', (req, res) => {
  const video = db.getVideoById(req.params.id);
  if (!video) return res.status(404).json({ error: 'Vídeo/Filme não encontrado' });
  res.json(video);
});

app.post('/api/videos', async (req, res) => {
  try {
    let videoData = { ...req.body };
    if (
      videoData.coverImage && 
      !videoData.coverImage.startsWith('data:image/') && 
      !videoData.coverImage.includes('images.unsplash.com')
    ) {
      const b64 = await downloadImageAsBase64(videoData.coverImage);
      if (b64) {
        videoData.coverImage = b64;
      }
      // Backup para Telegram em segundo plano se conectado
      telegramService.uploadCoverToTelegram(videoData.coverImage, videoData.title || 'Filme', 'movie_poster').catch(() => {});
    }
    const video = db.saveVideo(videoData);
    res.status(201).json(video);
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Erro ao criar vídeo' });
  }
});

app.post('/api/videos/from-folder', async (req, res) => {
  try {
    const { 
      folderId, title, titlePt, category, genre, year, director, description, coverImage,
      imdbId, imdbRating, actors, rated, runtime, awards, writer, metascore, country,
      saga, sagaOrder
    } = req.body;
    if (!folderId) return res.status(400).json({ error: 'folderId é obrigatório' });

    const folder = db.getFolderById(folderId);
    if (!folder) return res.status(404).json({ error: 'Pasta não encontrada' });

    const files = db.getFiles(folderId);
    const videoFile = files.find(f => f.type === 'video');

    let finalCover = coverImage || 'https://images.unsplash.com/photo-1536440136628-849c177e76a1?w=800&auto=format&fit=crop&q=60';
    if (
      finalCover && 
      !finalCover.startsWith('data:image/') && 
      !finalCover.includes('images.unsplash.com')
    ) {
      const b64 = await downloadImageAsBase64(finalCover);
      if (b64) {
        finalCover = b64;
      }
      telegramService.uploadCoverToTelegram(finalCover, title || folder.name, 'movie_poster').catch(() => {});
    }

    const newVideo = db.saveVideo({
      title: title || folder.name.replace(/^[🎬🎥🎞️📽️\s]+/, '').trim(),
      titlePt,
      category: category || 'Filmes',
      genre,
      year,
      director,
      description: description || folder.description || '',
      coverImage: finalCover,
      folderId,
      fileId: videoFile?.id,
      timestamps: videoFile?.timestamps || [],
      subtitles: videoFile?.subtitles || [],
      imdbId,
      imdbRating,
      actors,
      rated,
      runtime,
      awards,
      writer,
      metascore,
      country,
      saga,
      sagaOrder
    });

    res.status(201).json(newVideo);
  } catch (e: any) {
    console.error('Error creating video from folder:', e);
    res.status(500).json({ error: e.message || 'Erro ao criar vídeo da pasta' });
  }
});

app.post('/api/videos/sync-root', (_req, res) => {
  try {
    const result = db.syncVideosFromRootFolder();
    setTimeout(syncExistingMoviePostersToBase64, 1000);
    res.json(result);
  } catch (e: any) {
    console.error('Error syncing videos from root folder:', e);
    res.status(500).json({ error: e.message || 'Erro ao sincronizar filmes e vídeos do Drive' });
  }
});

app.post('/api/videos/sync-covers', async (_req, res) => {
  try {
    await syncExistingMoviePostersToBase64();
    res.json({ success: true, videos: db.getVideos() });
  } catch (e: any) {
    res.status(500).json({ error: e.message || 'Erro ao sincronizar cartazes em base64' });
  }
});

app.put('/api/videos/:id', async (req, res) => {
  try {
    let videoData = { ...req.body, id: req.params.id };
    if (
      videoData.coverImage && 
      !videoData.coverImage.startsWith('data:image/') && 
      !videoData.coverImage.includes('images.unsplash.com')
    ) {
      const b64 = await downloadImageAsBase64(videoData.coverImage);
      if (b64) {
        videoData.coverImage = b64;
      }
      telegramService.uploadCoverToTelegram(videoData.coverImage, videoData.title || 'Filme', 'movie_poster').catch(() => {});
    }
    const updated = db.saveVideo(videoData);
    res.json(updated);
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Erro ao atualizar vídeo' });
  }
});

app.delete('/api/videos/:id', (req, res) => {
  db.deleteVideo(req.params.id);
  res.status(204).end();
});

// ---------------- OMDB API INTEGRATION ----------------
app.get('/api/omdb/search', async (req, res) => {
  try {
    const query = req.query.query as string;
    const year = req.query.year as string;
    const apiKey = (req.query.apiKey as string) || process.env.OMDB_API_KEY || 'trilogy';

    if (!query || !query.trim()) {
      return res.status(400).json({ error: 'Query de busca é obrigatória' });
    }

    const omdbUrl = new URL('https://www.omdbapi.com/');
    omdbUrl.searchParams.set('s', query.trim());
    if (year && year.trim()) omdbUrl.searchParams.set('y', year.trim());
    omdbUrl.searchParams.set('type', 'movie');
    omdbUrl.searchParams.set('apikey', apiKey);

    const response = await fetch(omdbUrl.toString());
    const data: any = await response.json();

    if (data.Response === 'False') {
      return res.json({ results: [], totalResults: 0, error: data.Error || 'Nenhum filme encontrado' });
    }

    if (data.Search && Array.isArray(data.Search)) {
      const convertedSearch = await Promise.allSettled(
        data.Search.map(async (item: any) => {
          if (item.Poster && item.Poster !== 'N/A' && (item.Poster.startsWith('http://') || item.Poster.startsWith('https://'))) {
            const b64 = await downloadImageAsBase64(item.Poster);
            if (b64) item.Poster = b64;
          }
          return item;
        })
      );
      data.Search = convertedSearch.map((r, i) => (r.status === 'fulfilled' ? r.value : data.Search[i]));
    }

    res.json({
      results: data.Search || [],
      totalResults: parseInt(data.totalResults || '0', 10)
    });
  } catch (error: any) {
    console.error('Error fetching from OMDb search:', error);
    res.status(500).json({ error: error.message || 'Erro ao consultar API OMDb' });
  }
});

app.get('/api/omdb/movie', async (req, res) => {
  try {
    const title = req.query.title as string;
    const year = req.query.year as string;
    const imdbId = req.query.imdbId as string;
    const apiKey = (req.query.apiKey as string) || process.env.OMDB_API_KEY || 'trilogy';

    if ((!title || !title.trim()) && (!imdbId || !imdbId.trim())) {
      return res.status(400).json({ error: 'Título ou ID IMDb é obrigatório' });
    }

    const omdbUrl = new URL('https://www.omdbapi.com/');
    if (imdbId && imdbId.trim()) {
      omdbUrl.searchParams.set('i', imdbId.trim());
    } else if (title && title.trim()) {
      omdbUrl.searchParams.set('t', title.trim());
      if (year && year.trim()) omdbUrl.searchParams.set('y', year.trim());
    }
    omdbUrl.searchParams.set('plot', 'full');
    omdbUrl.searchParams.set('apikey', apiKey);

    const response = await fetch(omdbUrl.toString());
    const data: any = await response.json();

    if (data.Response === 'False') {
      return res.status(404).json({ error: data.Error || 'Filme não encontrado no OMDb' });
    }

    // Salvar o cartaz automaticamente em Base64 para garantir carregamento instantâneo e offline sem erros
    if (data.Poster && data.Poster !== 'N/A' && (data.Poster.startsWith('http://') || data.Poster.startsWith('https://'))) {
      const originalPoster = data.Poster;
      try {
        const base64Poster = await downloadImageAsBase64(originalPoster);
        if (base64Poster) {
          data.Poster = base64Poster;
          data.posterBase64 = base64Poster;
        }
        // Backup para Telegram em segundo plano se conectado
        const movieTitle = data.Title || title || 'Filme';
        telegramService.uploadCoverToTelegram(
          base64Poster || originalPoster,
          movieTitle,
          'movie_poster'
        ).then(coverResult => {
          if (coverResult?.messageId) {
            data.telegramPosterMessageId = coverResult.messageId;
          }
        }).catch(() => {});
      } catch (covErr: any) {
        console.warn('[OMDb Poster Base64] Error converting poster:', covErr.message);
      }
    }

    res.json(data);
  } catch (error: any) {
    console.error('Error fetching movie from OMDb:', error);
    res.status(500).json({ error: error.message || 'Erro ao obter dados do filme no OMDb' });
  }
});

app.get('/api/video-categories', (_req, res) => {
  res.json(db.getVideoCategories());
});

app.post('/api/video-categories', (req, res) => {
  const { category } = req.body;
  if (!category) return res.status(400).json({ error: 'Categoria é obrigatória' });
  const updated = db.addVideoCategory(category);
  res.json(updated);
});

app.put('/api/video-categories', (req, res) => {
  const { oldCategory, newCategory } = req.body;
  if (!oldCategory || !newCategory) return res.status(400).json({ error: 'Categorias são obrigatórias' });
  const updated = db.updateVideoCategory(oldCategory, newCategory);
  res.json(updated);
});

app.delete('/api/video-categories/:category', (req, res) => {
  const updated = db.deleteVideoCategory(decodeURIComponent(req.params.category));
  res.json(updated);
});

// ---------------- VÍDEOS & MÍDIAS PESSOAIS ----------------
app.get('/api/personal-videos', (_req, res) => {
  res.json(db.getPersonalVideos());
});

app.get('/api/personal-videos/:id', (req, res) => {
  const video = db.getPersonalVideoById(req.params.id);
  if (!video) return res.status(404).json({ error: 'Vídeo pessoal não encontrado' });
  res.json(video);
});

app.post('/api/personal-videos', (req, res) => {
  const video = db.savePersonalVideo(req.body);
  res.status(201).json(video);
});

app.post('/api/personal-videos/ensure-folder', (req, res) => {
  try {
    const { subFolderName, parentFolderId } = req.body || {};
    const folder = db.getOrCreatePersonalVideosFolder(subFolderName, parentFolderId);
    res.json(folder);
  } catch (e: any) {
    console.error('Error ensuring personal videos folder:', e);
    res.status(500).json({ error: e.message || 'Erro ao preparar pasta de Vídeos e Mídias Pessoais' });
  }
});

app.post('/api/personal-videos/from-file', (req, res) => {
  try {
    const { fileId, title, category, date, location, people, description, coverImage, tags } = req.body || {};
    if (!fileId) return res.status(400).json({ error: 'fileId é obrigatório' });

    const file = db.getAllFiles().find(f => f.id === fileId && !f.isTrash);
    if (!file) return res.status(404).json({ error: 'Arquivo não encontrado' });

    const existing = db.getPersonalVideos().find(v => v.fileId === file.id);
    if (existing) {
      return res.json(existing);
    }

    const imageExts = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif', 'heic', 'heif']);
    const isPhoto =
      file.type === 'image' ||
      (file.mimeType?.toLowerCase().startsWith('image/') ?? false) ||
      imageExts.has((file.extension || '').toLowerCase());

    const cleanName = file.name.replace(/\.[^/.]+$/, '').replace(/^[🎬🎥🎞️📽️📹📼📷📸🖼️\s]+/, '').trim();
    const dateMatch = file.name.match(/(\d{4}[-_.]\d{2}[-_.]\d{2})/);
    const inferredDate = date || (dateMatch ? dateMatch[1].replace(/[_.]/g, '-') : undefined);

    const newItem = db.savePersonalVideo({
      title: (title && String(title).trim()) || cleanName,
      mediaType: isPhoto ? 'photo' : 'video',
      category: category || 'Memórias & Momentos',
      date: inferredDate,
      location,
      people,
      tags: Array.isArray(tags) ? tags : [],
      description: description || '',
      coverImage: coverImage || (isPhoto ? `/api/stream/${file.id}` : ''),
      folderId: file.parentId || undefined,
      fileId: file.id,
      duration: isPhoto ? '' : '00:00',
      timestamps: isPhoto ? [] : (file.timestamps || []),
      subtitles: isPhoto ? [] : (file.subtitles || [])
    });

    res.status(201).json(newItem);
  } catch (e: any) {
    console.error('Error creating personal media from file:', e);
    res.status(500).json({ error: e.message || 'Erro ao catalogar mídia pessoal' });
  }
});

app.post('/api/personal-videos/from-folder', (req, res) => {
  try {
    const { folderId, fileId, title, category, date, location, people, description, coverImage, tags, importAll } = req.body;
    if (!folderId) return res.status(400).json({ error: 'folderId é obrigatório' });

    const folder = db.getFolderById(folderId);
    if (!folder) return res.status(404).json({ error: 'Pasta não encontrada' });

    const files = db.getFiles(folderId);
    const videoExts = new Set(['mp4', 'mkv', 'webm', 'mov', 'avi', 'm4v', 'ts', 'flv', 'wmv']);
    const imageExts = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif', 'heic', 'heif']);
    const isVideoFile = (f: any) => f.type === 'video' || videoExts.has((f.extension || '').toLowerCase());
    const isImageFile = (f: any) => f.type === 'image' || imageExts.has((f.extension || '').toLowerCase());

    const mediaFiles = files.filter(f => isVideoFile(f) || isImageFile(f));

    if (!fileId && importAll !== false && mediaFiles.length > 1) {
      const createdOrExisting: any[] = [];
      for (const f of mediaFiles) {
        const existing = db.getPersonalVideos().find(v => v.fileId === f.id);
        if (existing) {
          createdOrExisting.push(existing);
          continue;
        }
        const isPhoto = isImageFile(f);
        const cleanFileTitle = f.name.replace(/\.[^/.]+$/, '').replace(/^[🎬🎥🎞️📽️📹📼📷📸🖼️\s]+/, '').trim();
        const item = db.savePersonalVideo({
          title: cleanFileTitle || folder.name.replace(/^[🎬🎥🎞️📽️📹📼📷📸🖼️\s]+/, '').trim(),
          mediaType: isPhoto ? 'photo' : 'video',
          category: category || 'Memórias & Momentos',
          date,
          location,
          people,
          tags: tags || [],
          description: description || folder.description || '',
          coverImage: isPhoto ? `/api/stream/${f.id}` : (coverImage || ''),
          folderId,
          fileId: f.id,
          duration: isPhoto ? '' : '00:00',
          timestamps: isPhoto ? [] : (f.timestamps || []),
          subtitles: isPhoto ? [] : (f.subtitles || [])
        });
        createdOrExisting.push(item);
      }
      return res.status(201).json(createdOrExisting);
    }

    const targetFile = fileId
      ? mediaFiles.find(f => f.id === fileId) || db.getAllFiles().find(f => f.id === fileId)
      : (mediaFiles.find(isVideoFile) || mediaFiles.find(isImageFile));
    const isPhoto = targetFile ? isImageFile(targetFile) : false;

    const newVideo = db.savePersonalVideo({
      title: title || (targetFile ? targetFile.name.replace(/\.[^/.]+$/, '').replace(/^[🎬🎥🎞️📽️📹📼📷📸🖼️\s]+/, '').trim() : folder.name.replace(/^[🎬🎥🎞️📽️📹📼📷📸🖼️\s]+/, '').trim()),
      mediaType: isPhoto ? 'photo' : 'video',
      category: category || 'Memórias & Momentos',
      date,
      location,
      people,
      tags: tags || [],
      description: description || folder.description || '',
      coverImage: isPhoto && targetFile ? `/api/stream/${targetFile.id}` : (coverImage || ''),
      folderId,
      fileId: targetFile?.id,
      duration: isPhoto ? '' : '00:00',
      timestamps: isPhoto ? [] : (targetFile?.timestamps || []),
      subtitles: isPhoto ? [] : (targetFile?.subtitles || [])
    });

    res.status(201).json(newVideo);
  } catch (e: any) {
    console.error('Error creating personal video from folder:', e);
    res.status(500).json({ error: e.message || 'Erro ao criar mídia pessoal da pasta' });
  }
});

app.post('/api/personal-videos/sync-root', (_req, res) => {
  try {
    const result = db.syncPersonalVideosFromRootFolder();
    res.json(result);
  } catch (e: any) {
    console.error('Error syncing personal videos from root folder:', e);
    res.status(500).json({ error: e.message || 'Erro ao sincronizar vídeos pessoais do Drive' });
  }
});

app.put('/api/personal-videos/:id', (req, res) => {
  const updated = db.savePersonalVideo({ ...req.body, id: req.params.id });
  res.json(updated);
});

app.delete('/api/personal-videos/:id', (req, res) => {
  db.deletePersonalVideo(req.params.id);
  res.status(204).end();
});

app.get('/api/personal-video-categories', (_req, res) => {
  res.json(db.getPersonalVideoCategories());
});

app.post('/api/personal-video-categories', (req, res) => {
  const { category } = req.body;
  if (!category) return res.status(400).json({ error: 'Categoria é obrigatória' });
  const updated = db.addPersonalVideoCategory(category);
  res.json(updated);
});

app.put('/api/personal-video-categories', (req, res) => {
  const { oldCategory, newCategory } = req.body;
  if (!oldCategory || !newCategory) return res.status(400).json({ error: 'Categorias são obrigatórias' });
  const updated = db.updatePersonalVideoCategory(oldCategory, newCategory);
  res.json(updated);
});

app.delete('/api/personal-video-categories/:category', (req, res) => {
  const updated = db.deletePersonalVideoCategory(decodeURIComponent(req.params.category));
  res.json(updated);
});

// ---------------- RECEITAS & CULINÁRIA ----------------
app.get('/api/recipes', (_req, res) => {
  res.json(db.getRecipes());
});

app.get('/api/recipes/:id', (req, res) => {
  const recipe = db.getRecipeById(req.params.id);
  if (!recipe) return res.status(404).json({ error: 'Receita não encontrada' });
  res.json(recipe);
});

app.post('/api/recipes', (req, res) => {
  const body = req.body || {};
  if (!body.title || !String(body.title).trim()) {
    return res.status(400).json({ error: 'Título da receita é obrigatório' });
  }
  const targetFolder = body.folderId
    ? db.getFolderById(body.folderId) || db.getOrCreateRecipeFolder()
    : db.getOrCreateRecipeFolder();

  const recipe = db.saveRecipe({
    ...body,
    title: String(body.title).trim(),
    folderId: targetFolder.id
  });
  res.status(201).json(recipe);
});

app.post('/api/recipes/ensure-folder', (req, res) => {
  try {
    const { subFolderName, parentFolderId } = req.body || {};
    const folder = db.getOrCreateRecipeFolder(subFolderName, parentFolderId);
    res.json(folder);
  } catch (e: any) {
    res.status(500).json({ error: e.message || 'Erro ao criar pasta dedicada de receitas' });
  }
});

app.post('/api/recipes/from-folder', (req, res) => {
  try {
    const {
      folderId,
      fileId,
      title,
      author,
      sourcePlatform,
      sourceUrl,
      videoUrl,
      embedUrl,
      category,
      prepTime,
      servings,
      difficulty,
      ingredients,
      instructions,
      description,
      coverImage,
      tags
    } = req.body || {};

    if (!folderId && !videoUrl && !sourceUrl && !fileId) {
      return res.status(400).json({ error: 'Informe uma pasta, arquivo ou link de vídeo para a receita' });
    }

    const folder = folderId ? db.getFolderById(folderId) : db.getOrCreateRecipeFolder();
    if (folderId && !folder) return res.status(404).json({ error: 'Pasta não encontrada' });
    const resolvedFolder = folder || db.getOrCreateRecipeFolder();

    const files = db.getFiles(resolvedFolder.id);
    const videoFile = fileId
      ? db.getFiles().find(f => f.id === fileId)
      : files.find(f => f.type === 'video');

    const newRecipe = db.saveRecipe({
      title: (title && String(title).trim()) || resolvedFolder.name.replace(/^[🍳🍲🥘🍰🍝🎬🎥🎞️📽️📹📼\s]+/, '').trim(),
      author,
      sourcePlatform: sourcePlatform || (videoUrl ? 'youtube' : videoFile ? 'local' : 'other'),
      sourceUrl: sourceUrl || videoUrl,
      videoUrl,
      embedUrl,
      category: category || 'Outros',
      prepTime,
      servings,
      difficulty: difficulty || 'facil',
      ingredients: Array.isArray(ingredients) ? ingredients : [],
      instructions: instructions || '',
      tags: Array.isArray(tags) ? tags : [],
      description: description || resolvedFolder.description || '',
      coverImage: coverImage || 'https://images.unsplash.com/photo-1504674900247-0877df9cc836?w=800&auto=format&fit=crop&q=60',
      folderId: resolvedFolder.id,
      fileId: videoFile?.id,
      timestamps: videoFile?.timestamps || [],
      subtitles: videoFile?.subtitles || []
    });

    res.status(201).json(newRecipe);
  } catch (e: any) {
    console.error('Error creating recipe:', e);
    res.status(500).json({ error: e.message || 'Erro ao criar receita' });
  }
});

app.post('/api/recipes/sync-root', (_req, res) => {
  try {
    const result = db.syncRecipesFromRootFolder();
    res.json(result);
  } catch (e: any) {
    console.error('Error syncing recipes from root folder:', e);
    res.status(500).json({ error: e.message || 'Erro ao sincronizar receitas do Drive' });
  }
});

app.put('/api/recipes/:id', (req, res) => {
  const existing = db.getRecipeById(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Receita não encontrada' });
  const updated = db.saveRecipe({ ...existing, ...req.body, id: req.params.id });
  res.json(updated);
});

app.delete('/api/recipes/:id', (req, res) => {
  const deleted = db.deleteRecipe(req.params.id);
  if (deleted) {
    telegramService.syncMetadataToTelegram({ force: true }).catch(() => {});
  }
  res.status(204).end();
});

app.get('/api/recipe-categories', (_req, res) => {
  res.json(db.getRecipeCategories());
});

app.post('/api/recipe-categories', (req, res) => {
  const { category } = req.body;
  if (!category) return res.status(400).json({ error: 'Categoria é obrigatória' });
  const updated = db.addRecipeCategory(category);
  res.json(updated);
});

app.put('/api/recipe-categories', (req, res) => {
  const { oldCategory, newCategory } = req.body;
  if (!oldCategory || !newCategory) return res.status(400).json({ error: 'Categorias são obrigatórias' });
  const updated = db.updateRecipeCategory(oldCategory, newCategory);
  res.json(updated);
});

app.delete('/api/recipe-categories/:category', (req, res) => {
  const updated = db.deleteRecipeCategory(decodeURIComponent(req.params.category));
  res.json(updated);
});

// ---------------- SÉRIES & TV SHOWS ----------------
app.get('/api/series', (_req, res) => {
  res.json(db.getSeries());
});

app.get('/api/series/:id', (req, res) => {
  const series = db.getSeriesById(req.params.id);
  if (!series) return res.status(404).json({ error: 'Série não encontrada' });
  res.json(series);
});

app.post('/api/series', (req, res) => {
  const series = db.saveSeries(req.body);
  res.status(201).json(series);
});

app.post('/api/series/from-folder', (req, res) => {
  try {
    const { folderId, title, category, genre, network, year, description, coverImage, bannerImage } = req.body;
    if (!folderId) return res.status(400).json({ error: 'folderId é obrigatório' });

    const folder = db.getFolderById(folderId);
    if (!folder) return res.status(404).json({ error: 'Pasta não encontrada' });

    const newSeries = db.saveSeries({
      title: title || folder.name.replace(/^[📺🍿🎬\s]+/, '').trim(),
      category: category || 'Séries de TV',
      genre,
      network,
      year,
      description: description || folder.description || '',
      coverImage: coverImage || 'https://images.unsplash.com/photo-1574375927938-d5a98e8ffe85?w=800&auto=format&fit=crop&q=60',
      bannerImage,
      folderId,
      status: 'watching',
      seasons: []
    });

    res.status(201).json(newSeries);
  } catch (e: any) {
    console.error('Error creating series from folder:', e);
    res.status(500).json({ error: e.message || 'Erro ao criar série da pasta' });
  }
});

app.post('/api/series/sync-root', (_req, res) => {
  try {
    const result = db.syncSeriesFromRootFolder();
    res.json(result);
  } catch (e: any) {
    console.error('Error syncing series from root folder:', e);
    res.status(500).json({ error: e.message || 'Erro ao sincronizar séries e animes do Drive' });
  }
});

app.put('/api/series/:id', (req, res) => {
  const updated = db.saveSeries({ ...req.body, id: req.params.id });
  res.json(updated);
});

app.delete('/api/series/:id', (req, res) => {
  db.deleteSeries(req.params.id);
  res.status(204).end();
});

app.get('/api/series-categories', (_req, res) => {
  res.json(db.getSeriesCategories());
});

app.post('/api/series-categories', (req, res) => {
  const { category } = req.body;
  if (!category) return res.status(400).json({ error: 'Categoria é obrigatória' });
  const updated = db.addSeriesCategory(category);
  res.json(updated);
});

app.put('/api/series-categories', (req, res) => {
  const { oldCategory, newCategory } = req.body;
  if (!oldCategory || !newCategory) return res.status(400).json({ error: 'Categorias são obrigatórias' });
  const updated = db.updateSeriesCategory(oldCategory, newCategory);
  res.json(updated);
});

app.delete('/api/series-categories/:category', (req, res) => {
  const updated = db.deleteSeriesCategory(decodeURIComponent(req.params.category));
  res.json(updated);
});

// ---------------- ATUALIZAÇÃO AUTOMÁTICA & SINCRONIZAÇÃO DE SÉRIES (YOUTUBE) ----------------
export async function refreshSingleSeriesInternal(series: any): Promise<{ series: any; newEpisodesCount: number }> {
  if (!series || !series.youtubeUrl) return { series, newEpisodesCount: 0 };

  let fetchedVideos: any[] = [];
  try {
    const parsed = await parseYouTubeUrl(series.youtubeUrl);
    if (parsed && Array.isArray(parsed.videos) && parsed.videos.length > 0) {
      fetchedVideos = parsed.videos;
      if (parsed.coverImage && (!series.coverImage || series.coverImage.includes('unsplash'))) {
        series.coverImage = parsed.coverImage;
      }
      if (parsed.description && !series.description) {
        series.description = parsed.description;
      }
    }
  } catch (err: any) {
    console.warn(`[AutoSync] YouTube fetch failed for series "${series.title}":`, err?.message || err);
  }

  if (fetchedVideos.length === 0) {
    return { series, newEpisodesCount: 0 };
  }

  const seasons = series.seasons || [];
  let season1 = seasons.find((s: any) => s.seasonNumber === 1) || seasons[0];
  if (!season1) {
    season1 = {
      id: `season-${Date.now()}-1`,
      seasonNumber: 1,
      title: 'Temporada 1',
      episodes: []
    };
    seasons.push(season1);
  }

  const allEpisodes = seasons.flatMap((s: any) => s.episodes || []);
  const existingKeys = new Set<string>();
  const existingEpisodeByKey = new Map<string, any>();
  allEpisodes.forEach((e: any) => {
    const epVid = (e.videoId || extractYouTubeVideoId(e.videoUrl || e.embedUrl || '') || '').toLowerCase().trim();
    if (epVid) {
      existingKeys.add(epVid);
      existingEpisodeByKey.set(epVid, e);
    }
    if (e.videoUrl) {
      const k = e.videoUrl.toLowerCase().trim();
      existingKeys.add(k);
      existingEpisodeByKey.set(k, e);
    }
    if (e.id) {
      const k = e.id.toLowerCase().trim();
      existingKeys.add(k);
      existingEpisodeByKey.set(k, e);
    }
    if (e.title && e.title.toLowerCase().trim() !== 'vídeo' && e.title.toLowerCase().trim() !== 'video') {
      const k = e.title.toLowerCase().trim();
      existingKeys.add(k);
      existingEpisodeByKey.set(k, e);
    }
  });

  const deletedKeys = new Set<string>(
    (series.deletedEpisodeIds || []).map((id: string) => id.toLowerCase().trim())
  );

  let newEpisodesCount = 0;
  let repairedCount = 0;
  const newEpisodesToAdd: any[] = [];

  const isPlaceholderEpisodeDuration = (ep: any): boolean =>
    !ep.duration ||
    !ep.durationSeconds ||
    (ep.duration === '10:00' && ep.durationSeconds === 600) ||
    (ep.duration === '15:00' && ep.durationSeconds === 900);

  for (const v of fetchedVideos) {
    const vid = (v.videoId || extractYouTubeVideoId(v.url) || '').trim();
    const vUrl = (v.url || '').toLowerCase().trim();
    const vTitle = (v.title || '').toLowerCase().trim();
    const vId = (v.id || '').toLowerCase().trim();

    // Skip if in user-deleted episodes blacklist
    if (
      (vid && deletedKeys.has(vid.toLowerCase())) ||
      (vUrl && deletedKeys.has(vUrl)) ||
      (vId && deletedKeys.has(vId)) ||
      (vTitle && deletedKeys.has(vTitle))
    ) {
      continue;
    }

    // Check if already exists; if so, repair placeholder/missing duration with real duration from YouTube
    const isGenericTitle = vTitle === 'vídeo' || vTitle === 'video';
    const matchedEpisode =
      (vid && existingEpisodeByKey.get(vid.toLowerCase())) ||
      (vUrl && existingEpisodeByKey.get(vUrl)) ||
      (vId && existingEpisodeByKey.get(vId)) ||
      (!isGenericTitle && vTitle && existingEpisodeByKey.get(vTitle)) ||
      null;

    if (matchedEpisode) {
      if (isPlaceholderEpisodeDuration(matchedEpisode) && v.durationSeconds > 0 && v.duration) {
        if (matchedEpisode.duration !== v.duration || matchedEpisode.durationSeconds !== v.durationSeconds) {
          matchedEpisode.duration = v.duration;
          matchedEpisode.durationSeconds = v.durationSeconds;
          repairedCount++;
        }
      }
      if (!matchedEpisode.videoId && vid) {
        matchedEpisode.videoId = vid;
      }
      continue;
    }

    const nextNumber = (season1.episodes?.length || 0) + newEpisodesToAdd.length + 1;
    newEpisodesToAdd.push({
      id: `ep-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      seasonNumber: season1.seasonNumber || 1,
      episodeNumber: nextNumber,
      title: v.title,
      videoId: vid || undefined,
      duration: v.duration || '00:00',
      durationSeconds: v.durationSeconds ?? 0,
      videoUrl: v.url,
      embedUrl: v.embedUrl,
      description: v.description || undefined
    });

    if (vid) existingKeys.add(vid.toLowerCase());
    if (vUrl) existingKeys.add(vUrl);
    if (vTitle) existingKeys.add(vTitle);
    newEpisodesCount++;
  }

  // Enrich any remaining existing episodes with placeholder durations that weren't in the feed
  const remainingPlaceholders = allEpisodes
    .filter((ep: any) => isPlaceholderEpisodeDuration(ep) && (ep.videoId || extractYouTubeVideoId(ep.videoUrl || ep.embedUrl || '')))
    .slice(0, 40);

  if (remainingPlaceholders.length > 0) {
    const batchSize = 5;
    for (let i = 0; i < remainingPlaceholders.length; i += batchSize) {
      const batch = remainingPlaceholders.slice(i, i + batchSize);
      await Promise.all(
        batch.map(async (ep: any) => {
          const vid = ep.videoId || extractYouTubeVideoId(ep.videoUrl || ep.embedUrl || '');
          if (!vid) return;
          const info = await fetchVideoDurationFromWatchPage(vid);
          if (info && (ep.duration !== info.duration || ep.durationSeconds !== info.durationSeconds)) {
            ep.duration = info.duration;
            ep.durationSeconds = info.durationSeconds;
            repairedCount++;
          }
          if (!ep.videoId) ep.videoId = vid;
        })
      );
    }
  }

  season1.episodes = [...(season1.episodes || []), ...newEpisodesToAdd];
  series.seasons = seasons;
  const nowIso = new Date().toISOString();
  series.lastSyncedAt = nowIso;
  series.durationsVerifiedAt = nowIso;

  const savedSeries = db.saveSeries(series);
  if (repairedCount > 0 || newEpisodesCount > 0) {
    console.log(`[YouTube Sync] "${series.title}": +${newEpisodesCount} novo(s), ${repairedCount} duração(ões) corrigida(s).`);
    telegramEvents.emit('metadata-updated', {
      source: 'youtube-sync',
      seriesId: savedSeries.id,
      timestamp: nowIso
    });
  }
  return { series: savedSeries, newEpisodesCount };
}

app.post('/api/series/refresh-all', async (_req, res) => {
  try {
    const allSeries = db.getSeries().filter((s: any) => s.youtubeUrl);
    let totalNewEpisodes = 0;
    const updatedSeriesList: any[] = [];

    for (const s of allSeries) {
      try {
        const result = await refreshSingleSeriesInternal(s);
        totalNewEpisodes += result.newEpisodesCount;
        updatedSeriesList.push(result.series);
      } catch (err) {
        console.warn(`[AutoSync] Could not refresh series "${s.title}":`, err);
        updatedSeriesList.push(s);
      }
    }

    res.json({
      success: true,
      refreshedCount: allSeries.length,
      totalNewEpisodes,
      updatedSeries: db.getSeries(),
      lastSyncedAt: new Date().toISOString()
    });
  } catch (error: any) {
    console.error('Error refreshing all series:', error);
    res.status(500).json({ error: error.message || 'Erro ao sincronizar séries' });
  }
});

app.post('/api/series/:id/refresh', async (req, res) => {
  try {
    const series = db.getSeriesById(req.params.id);
    if (!series) {
      return res.status(404).json({ error: 'Série não encontrada' });
    }
    const result = await refreshSingleSeriesInternal(series);
    res.json({
      success: true,
      series: result.series,
      newEpisodesCount: result.newEpisodesCount,
      lastSyncedAt: new Date().toISOString()
    });
  } catch (error: any) {
    console.error('Error refreshing single series:', error);
    res.status(500).json({ error: error.message || 'Erro ao sincronizar série' });
  }
});

app.delete('/api/series/:id/episodes/:episodeId', (req, res) => {
  try {
    const result = db.deleteEpisodeFromSeries(req.params.id, req.params.episodeId);
    if (!result) {
      return res.status(404).json({ error: 'Série ou episódio não encontrado' });
    }
    res.json({
      success: true,
      series: result.series,
      deletedEpisode: result.deletedEpisode
    });
  } catch (error: any) {
    console.error('Error deleting episode from series:', error);
    res.status(500).json({ error: error.message || 'Erro ao excluir vídeo da série' });
  }
});

// Periodic background auto-sync for YouTube series playlists (runs every 1 hour)
setInterval(async () => {
  try {
    const allSeries = db.getSeries().filter((s: any) => s.youtubeUrl && s.autoSyncDaily !== false);
    const now = Date.now();
    for (const s of allSeries) {
      const lastSync = s.lastSyncedAt ? new Date(s.lastSyncedAt).getTime() : 0;
      const hoursSinceSync = (now - lastSync) / (1000 * 60 * 60);
      if (hoursSinceSync >= 24) {
        console.log(`[AutoSync] Daily update triggered for YouTube series "${s.title}"...`);
        await refreshSingleSeriesInternal(s).catch(() => {});
      }
    }
  } catch (e) {
    console.warn('[AutoSync] Error in series daily auto-sync interval:', e);
  }
}, 60 * 60 * 1000);

// Startup auto-sync check after 6 seconds
setTimeout(async () => {
  try {
    const allSeries = db.getSeries().filter((s: any) => s.youtubeUrl && s.autoSyncDaily !== false);
    const now = Date.now();
    for (const s of allSeries) {
      const lastSync = s.lastSyncedAt ? new Date(s.lastSyncedAt).getTime() : 0;
      const hoursSinceSync = (now - lastSync) / (1000 * 60 * 60);
      const episodes = (s.seasons || []).flatMap((sn: any) => sn.episodes || []);
      const placeholderCount = episodes.filter((ep: any) => !ep.duration || !ep.durationSeconds || (ep.duration === '10:00' && ep.durationSeconds === 600)).length;
      const needsDurationVerification = !s.durationsVerifiedAt && episodes.length > 0 && placeholderCount > 0;
      const hasManyPlaceholders = episodes.length > 0 && (placeholderCount === episodes.length || placeholderCount >= 3);
      if (hoursSinceSync >= 24 || !s.lastSyncedAt || needsDurationVerification || hasManyPlaceholders) {
        console.log(`[AutoSync] Startup sync check for YouTube series "${s.title}"...`);
        await refreshSingleSeriesInternal(s).catch(() => {});
      }
    }
  } catch (e) {}
}, 6000);


// ---------------- MÚSICAS & PODCASTS ----------------
app.get('/api/audio-shows', (_req, res) => {
  res.json(db.getAudioShows());
});

app.get('/api/audio-shows/:id', (req, res) => {
  const show = db.getAudioShowById(req.params.id);
  if (!show) return res.status(404).json({ error: 'Álbum/Podcast não encontrado' });
  res.json(show);
});


// ---------------- UTILITÁRIO DE CONVERSÃO DE CAPAS DE PODCASTS PARA BASE64 NO JSON ----------------
const imageBase64Cache = new Map<string, string>();
const MAX_IMAGE_BASE64_CACHE_ENTRIES = 100;

async function convertImageUrlToBase64(url?: string, timeoutMs = 8000): Promise<string | undefined> {
  if (!url || typeof url !== 'string') return undefined;
  const trimmed = url.trim();
  if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://')) {
    return trimmed; // Já está em formato Base64 ou local
  }

  if (imageBase64Cache.has(trimmed)) {
    return imageBase64Cache.get(trimmed);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let fetchUrl = trimmed;
    // Otimiza URLs da Apple/iTunes para resolução adequada e tamanho leve no JSON (~25KB)
    if (fetchUrl.includes('mzstatic.com') || fetchUrl.includes('itunes.apple.com')) {
      fetchUrl = fetchUrl.replace(/\/\d+x\d+bb\./, '/300x300bb.');
    }

    const resp = await safeFetch(fetchUrl, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) DriveGram/1.0',
        'Accept': 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8'
      }
    });

    if (!resp.ok) {
      return trimmed;
    }

    const contentType = resp.headers.get('content-type') || 'image/jpeg';
    const mime = contentType.split(';')[0].trim();
    const arrayBuffer = await resp.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    // Evita armazenar payloads gigantes (> 3MB)
    if (buffer.length > 3 * 1024 * 1024) {
      return trimmed;
    }

    // Grava diretamente no store deduplicado por SHA-1 (Opção 3: zero Base64 no JSON)
    const persisted = persistBufferToHash(UPLOADS_DIR, buffer, mime);
    const resultRef = persisted ? persisted.url : `data:${mime};base64,${buffer.toString('base64')}`;
    if (imageBase64Cache.size >= MAX_IMAGE_BASE64_CACHE_ENTRIES) {
      const oldestKey = imageBase64Cache.keys().next().value;
      if (oldestKey !== undefined) imageBase64Cache.delete(oldestKey);
    }
    imageBase64Cache.set(trimmed, resultRef);
    return resultRef;
  } catch (err: any) {
    return trimmed;
  } finally {
    clearTimeout(timer);
  }
}

async function convertEpisodeCoversToBase64(episodes: any[], defaultCoverUrl?: string): Promise<any[]> {
  if (!episodes || !Array.isArray(episodes)) return [];
  // Converte a capa principal do podcast (que será herdada por todos os episódios que não possuem capa própria)
  const defaultBase64 = defaultCoverUrl ? await convertImageUrlToBase64(defaultCoverUrl) : undefined;
  
  // Limita a conversão para no máximo 30 episódios mais recentes se possuírem capa individual diferente
  const maxIndividualCovers = 30;
  let individualConvertedCount = 0;

  const result: any[] = [];
  for (let i = 0; i < episodes.length; i++) {
    const ep = episodes[i];
    // Se o episódio tiver uma capa individual específica DIFERENTE da capa do show
    if (ep.coverImage && ep.coverImage !== defaultCoverUrl && individualConvertedCount < maxIndividualCovers) {
      const base64 = await convertImageUrlToBase64(ep.coverImage);
      if (base64 && (base64.startsWith('data:image') || base64.startsWith(HASH_COVER_URL_PREFIX))) {
        individualConvertedCount++;
        result.push({ ...ep, coverImage: base64 });
        continue;
      }
    }
    // Se não tem capa individual específica, deixa sem campo para herdar show.coverImage (Base64) sem duplicar megabytes
    result.push({
      ...ep,
      coverImage: ep.coverImage && ep.coverImage !== defaultCoverUrl ? ep.coverImage : undefined
    });
  }

  return result;
}

app.post('/api/audio-shows', async (req, res) => {
  let data = req.body;
  if (data && data.showType === 'podcast' && Array.isArray(data.tracks)) {
    data.tracks = await convertEpisodeCoversToBase64(data.tracks, data.coverImage);
    if (data.coverImage) data.coverImage = await convertImageUrlToBase64(data.coverImage);
  }
  const show = db.saveAudioShow(data);
  res.status(201).json(show);
});

app.post('/api/audio-shows/from-folder', (req, res) => {
  try {
    const { folderId, title, artist, host, showType, category, genre, description, coverImage } = req.body;
    if (!folderId) return res.status(400).json({ error: 'folderId é obrigatório' });

    const folder = db.getFolderById(folderId);
    if (!folder) return res.status(404).json({ error: 'Pasta não encontrada' });

    const newShow = db.saveAudioShow({
      title: title || folder.name.replace(/^[🎧🎵🎙️📻\s]+/, '').trim(),
      artist,
      host,
      showType: showType || 'music_album',
      category: category || 'Álbuns de Música',
      genre,
      description: description || folder.description || '',
      coverImage: coverImage || 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=800&auto=format&fit=crop&q=60',
      folderId,
      tracks: []
    });

    res.status(201).json(newShow);
  } catch (e: any) {
    console.error('Error creating audio show from folder:', e);
    res.status(500).json({ error: e.message || 'Erro ao criar álbum/podcast da pasta' });
  }
});

app.post('/api/audio-shows/sync-root', (_req, res) => {
  try {
    const result = db.syncAudioShowsFromRootFolder();
    res.json(result);
  } catch (e: any) {
    console.error('Error syncing audio shows from root folder:', e);
    res.status(500).json({ error: e.message || 'Erro ao sincronizar músicas e álbuns do Drive' });
  }
});

app.put('/api/audio-shows/:id', async (req, res) => {
  let data = req.body;
  if (data && data.showType === 'podcast' && Array.isArray(data.tracks)) {
    data.tracks = await convertEpisodeCoversToBase64(data.tracks, data.coverImage);
    if (data.coverImage) data.coverImage = await convertImageUrlToBase64(data.coverImage);
  }
  const updated = db.saveAudioShow({ ...data, id: req.params.id });
  res.json(updated);
});

app.delete('/api/audio-shows/:id', (req, res) => {
  db.deleteAudioShow(req.params.id);
  res.status(204).end();
});

// ---------------- BUSCA & IMPORTAÇÃO DE PODCASTS (ITUNES / APPLE PODCASTS) ----------------
app.get('/api/podcasts/search', async (req, res) => {
  try {
    const query = req.query.q as string;
    if (!query || !query.trim()) {
      return res.status(400).json({ error: 'Termo de busca é obrigatório' });
    }

    const searchUrl = new URL('https://itunes.apple.com/search');
    searchUrl.searchParams.set('term', query.trim());
    searchUrl.searchParams.set('media', 'podcast');
    searchUrl.searchParams.set('entity', 'podcast');
    searchUrl.searchParams.set('limit', '30');

    const response = await fetch(searchUrl.toString());
    const data: any = await response.json();

    const results = (data.results || []).map((item: any) => ({
      id: String(item.collectionId || item.trackId),
      title: item.collectionName || item.trackName,
      artist: item.artistName,
      host: item.artistName,
      coverImage: item.artworkUrl600 || item.artworkUrl100 || item.artworkUrl60,
      genre: item.primaryGenreName,
      category: item.primaryGenreName || 'Podcasts',
      feedUrl: item.feedUrl,
      trackCount: item.trackCount || 0,
      releaseDate: item.releaseDate,
      country: item.country
    }));

    res.json({ results });
  } catch (error: any) {
    console.error('Error searching podcasts from iTunes:', error);
    res.status(500).json({ error: error.message || 'Erro ao buscar podcasts' });
  }
});

app.get('/api/podcasts/episodes', async (req, res) => {
  try {
    const podcastId = req.query.id as string;
    if (!podcastId) {
      return res.status(400).json({ error: 'ID do podcast é obrigatório' });
    }

    const lookupUrl = new URL('https://itunes.apple.com/lookup');
    lookupUrl.searchParams.set('id', podcastId);
    lookupUrl.searchParams.set('entity', 'podcastEpisode');
    lookupUrl.searchParams.set('limit', '50');

    const response = await fetch(lookupUrl.toString());
    const data: any = await response.json();

    if (data.results && data.results.length > 1) {
      const totalEps = data.results.length - 1;
      const episodes = data.results.slice(1).map((ep: any, index: number) => {
        const durationSeconds = ep.trackTimeMillis ? Math.round(ep.trackTimeMillis / 1000) : 0;
        const mins = Math.floor(durationSeconds / 60);
        const secs = durationSeconds % 60;
        const durationStr = durationSeconds > 0 ? `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}` : '45:00';
        const epNum = ep.trackNumber || (totalEps - index);

        return {
          id: `ep-${ep.trackId || Date.now() + '-' + index}`,
          title: ep.trackName || `Episódio ${epNum}`,
          duration: durationStr,
          durationSeconds,
          audioUrl: ep.episodeUrl || ep.previewUrl,
          order: epNum,
          trackNumber: epNum,
          releaseDate: ep.releaseDate,
          description: ep.description || ep.shortDescription || '',
          coverImage: ep.artworkUrl600 || ep.artworkUrl160 || ep.artworkUrl60 || undefined
        };
      });

      return res.json({ episodes });
    }

    res.json({ episodes: [] });
  } catch (error: any) {
    console.error('Error fetching podcast episodes:', error);
    res.status(500).json({ error: error.message || 'Erro ao buscar episódios do podcast' });
  }
});

function decodeXmlEntities(text: string): string {
  if (!text) return '';
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gi, '$1')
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
    })
    .trim();
}

function parsePodcastRssXml(xmlText: string) {
  const getTag = (xml: string, tag: string): string => {
    const match = xml.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'));
    if (!match) return '';
    return decodeXmlEntities(match[1]);
  };

  const getAttr = (xml: string, tag: string, attr: string): string => {
    const match = xml.match(new RegExp(`<${tag}[^>]*\\b${attr}=["']([^"']+)["'][^>]*>`, 'i'));
    return match ? decodeXmlEntities(match[1]) : '';
  };

  const channelMatch = xmlText.match(/<channel[^>]*>([\s\S]*?)<\/channel>/i);
  const channelXml = channelMatch ? channelMatch[1] : xmlText;

  const title = getTag(channelXml, 'title') || 'Podcast Importado via RSS';
  const author = getTag(channelXml, 'itunes:author') || getTag(channelXml, 'author') || getTag(channelXml, 'dc:creator') || '';
  const description = getTag(channelXml, 'description') || getTag(channelXml, 'itunes:summary') || '';
  
  let coverImage = getAttr(channelXml, 'itunes:image', 'href');
  if (!coverImage) {
    const imageBlock = channelXml.match(/<image[^>]*>([\s\S]*?)<\/image>/i);
    if (imageBlock) {
      coverImage = getTag(imageBlock[1], 'url');
    }
  }
  if (!coverImage) {
    coverImage = 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=800&auto=format&fit=crop&q=60';
  }

  const category = getAttr(channelXml, 'itunes:category', 'text') || 'Podcasts';

  const itemMatches = [...channelXml.matchAll(/<item[^>]*>([\s\S]*?)<\/item>/gi)];
  const episodes: any[] = [];

  itemMatches.forEach((match, index) => {
    const itemXml = match[1];
    const itunesEpRaw = getTag(itemXml, 'itunes:episode');
    const parsedItunesEp = itunesEpRaw ? parseInt(itunesEpRaw, 10) : NaN;
    const chronologicalEpNum = itemMatches.length - index;
    const epNum = (!isNaN(parsedItunesEp) && parsedItunesEp > 0) ? parsedItunesEp : chronologicalEpNum;
    const epTitle = getTag(itemXml, 'title') || `Episódio ${epNum}`;
    const epAudio = getAttr(itemXml, 'enclosure', 'url') || getAttr(itemXml, 'media:content', 'url');
    
    if (!epAudio) return;

    const epDurationRaw = getTag(itemXml, 'itunes:duration');
    let durationSeconds = 0;
    let durationStr = '45:00';

    if (epDurationRaw) {
      if (epDurationRaw.includes(':')) {
        const parts = epDurationRaw.split(':').map(Number);
        if (parts.length === 3) {
          durationSeconds = parts[0] * 3600 + parts[1] * 60 + parts[2];
          durationStr = `${parts[1].toString().padStart(2, '0')}:${parts[2].toString().padStart(2, '0')}`;
        } else if (parts.length === 2) {
          durationSeconds = parts[0] * 60 + parts[1];
          durationStr = `${parts[0].toString().padStart(2, '0')}:${parts[1].toString().padStart(2, '0')}`;
        }
      } else {
        const parsed = parseInt(epDurationRaw, 10);
        if (!isNaN(parsed) && parsed > 0) {
          durationSeconds = parsed;
          const mins = Math.floor(parsed / 60);
          const secs = parsed % 60;
          durationStr = `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
        }
      }
    }

    const uniqueId = `ep-${index + 1}-${Date.now().toString(36)}-${Math.random().toString(36).substring(2, 6)}`;

    episodes.push({
      id: uniqueId,
      title: epTitle,
      artist: author || undefined,
      duration: durationStr,
      durationSeconds,
      audioUrl: epAudio,
      order: epNum,
      trackNumber: epNum,
      releaseDate: getTag(itemXml, 'pubDate'),
      description: getTag(itemXml, 'description') || getTag(itemXml, 'itunes:summary') || '',
      coverImage: getAttr(itemXml, 'itunes:image', 'href') || getAttr(itemXml, 'media:thumbnail', 'url') || undefined
    });
  });

  return {
    title,
    artist: author,
    host: author,
    description,
    coverImage,
    category,
    genre: category,
    trackCount: episodes.length,
    episodes
  };
}

const handleParseRssRequest = async (url: string, res: any) => {
  if (!url || !url.trim()) {
    return res.status(400).json({ error: 'URL do Feed RSS é obrigatória' });
  }

  const response = await safeFetch(url.trim(), {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) DriveGramPodcastClient/1.0',
      'Accept': 'application/rss+xml, application/xml, text/xml, */*'
    },
    signal: AbortSignal.timeout(15000)
  });

  if (!response.ok) {
    return res.status(400).json({ error: `Erro ao baixar Feed RSS (HTTP ${response.status})` });
  }

  const xmlText = await response.text();
  const parsed = parsePodcastRssXml(xmlText);

  res.json({
    podcast: {
      id: `rss-${Date.now()}`,
      title: parsed.title,
      artist: parsed.artist,
      host: parsed.host,
      coverImage: parsed.coverImage,
      genre: parsed.genre,
      category: parsed.category,
      description: parsed.description,
      feedUrl: url.trim(),
      trackCount: parsed.trackCount
    },
    episodes: parsed.episodes
  });
};

app.get('/api/podcasts/parse-rss', async (req, res) => {
  try {
    const url = req.query.url as string;
    await handleParseRssRequest(url, res);
  } catch (error: any) {
    console.error('Error parsing podcast RSS feed (GET):', error);
    res.status(500).json({ error: error.message || 'Erro ao processar Feed RSS do podcast' });
  }
});

app.post('/api/podcasts/parse-rss', async (req, res) => {
  try {
    const url = (req.body?.url || req.query?.url) as string;
    await handleParseRssRequest(url, res);
  } catch (error: any) {
    console.error('Error parsing podcast RSS feed (POST):', error);
    res.status(500).json({ error: error.message || 'Erro ao processar Feed RSS do podcast' });
  }
});

// ==========================================
// YOUTUBE PARSER & IMPORTER ENDPOINTS
// ==========================================
app.post('/api/youtube/parse', async (req, res) => {
  try {
    const url = (req.body?.url || req.query?.url) as string;
    if (!url) {
      return res.status(400).json({ error: 'URL do YouTube é obrigatória' });
    }
    const result = await parseYouTubeUrl(url);
    res.json(result);
  } catch (error: any) {
    console.error('Error parsing YouTube URL:', error);
    res.status(500).json({ error: error.message || 'Falha ao processar link do YouTube' });
  }
});

app.post('/api/youtube/import', async (req, res) => {
  const uploadId = req.body.uploadId;
  try {
    const {
      url,
      targetType, // 'course' | 'podcast' | 'series' | 'video'
      title,
      author,
      description,
      coverImage,
      folderId,
      category,
      selectedVideos
    } = req.body;

    if (!title || !title.trim()) {
      return res.status(400).json({ error: 'Título é obrigatório' });
    }
    const videos = Array.isArray(selectedVideos) && selectedVideos.length > 0 ? selectedVideos : [];
    if (videos.length === 0) {
      return res.status(400).json({ error: 'Selecione ao menos um vídeo para importar' });
    }

    if (uploadId) {
      activeUploadsMap.set(uploadId, {
        uploadId,
        fileName: `[YouTube] ${title.trim()}`,
        size: videos.length,
        transferred: 0,
        progress: 15,
        speed: 'Conectando...',
        stage: 'local',
        stageLabel: '1/3 • Obtendo metadados e miniaturas...',
        updatedAt: Date.now()
      });
    }

    // Use raw cover URL immediately so import completes fast; upload cover to Telegram in background
    const rawCoverUrl = coverImage || videos[0]?.thumbnail || 'https://images.unsplash.com/photo-1516321318423-f06f85e504b3?w=800&auto=format&fit=crop&q=60';
    const finalCoverUrl = rawCoverUrl;

    if (uploadId) {
      activeUploadsMap.set(uploadId, {
        uploadId,
        fileName: `[YouTube] ${title.trim()}`,
        size: videos.length,
        transferred: Math.round(videos.length * 0.7),
        progress: 75,
        speed: 'Organizando...',
        stage: 'cloud',
        stageLabel: '2/2 • Criando biblioteca e itens no DriveGram...',
        updatedAt: Date.now()
      });
    }

    let responseData: any = null;

    // 1. IMPORT AS COURSE
    if (targetType === 'course') {
      const courseFolder = db.getOrCreateCourseFolder(title, folderId || undefined);
      const finalFolderId = courseFolder.id;

      const newCourse = db.saveCourse({
        title: title.trim(),
        instructor: author || 'YouTube',
        category: category || 'Tecnologia & Programação',
        description: description || '',
        coverImage: finalCoverUrl,
        folderId: finalFolderId,
        modules: [
          {
            id: `mod-${Date.now()}-1`,
            title: 'Aulas do Conteúdo',
            order: 1,
            lessons: videos.map((v: any, idx: number) => ({
              id: `les-${Date.now()}-${idx}`,
              title: v.title,
              duration: v.duration || '00:00',
              durationSeconds: v.durationSeconds ?? 0,
              videoUrl: v.url,
              embedUrl: v.embedUrl,
              order: idx + 1,
              isCompleted: false
            }))
          }
        ]
      });

      responseData = { success: true, targetType: 'course', item: newCourse };
    } else if (targetType === 'podcast' || targetType === 'audio') {
      // 2. IMPORT AS PODCAST / AUDIO SHOW
      const podcastFolder = db.getOrCreatePodcastFolder({ title: title.trim(), showType: 'podcast' } as any, folderId || undefined);
      const finalFolderId = podcastFolder.id;

      const newShow = db.saveAudioShow({
        title: title.trim(),
        artist: author || 'YouTube',
        host: author || 'YouTube',
        showType: 'podcast',
        category: category || 'Podcasts',
        genre: 'YouTube Podcast',
        description: description || '',
        coverImage: finalCoverUrl,
        folderId: finalFolderId,
        tracks: videos.map((v: any, idx: number) => ({
          id: `track-${Date.now()}-${idx}`,
          title: v.title,
          artist: author || 'YouTube',
          duration: v.duration || '00:00',
          durationSeconds: v.durationSeconds ?? 0,
          audioUrl: v.url,
          embedUrl: v.embedUrl,
          order: idx + 1,
          trackNumber: idx + 1,
          releaseDate: v.publishedAt || new Date().toISOString()
        }))
      });

      responseData = { success: true, targetType: 'podcast', item: newShow };
    } else if (targetType === 'series') {
      // 3. IMPORT AS SERIES / TV SHOW
      const seriesFolder = db.getOrCreateSeriesFolder(title, folderId || undefined);
      const finalFolderId = seriesFolder.id;

      const newSeries = db.saveSeries({
        title: title.trim(),
        network: author || 'YouTube',
        genre: 'Web Série',
        category: category || 'Séries',
        description: description || '',
        coverImage: finalCoverUrl,
        folderId: finalFolderId,
        youtubeUrl: url,
        lastSyncedAt: new Date().toISOString(),
        autoSyncDaily: true,
        deletedEpisodeIds: [],
        seasons: [
          {
            id: `season-${Date.now()}-1`,
            seasonNumber: 1,
            title: 'Temporada 1',
            episodes: videos.map((v: any, idx: number) => ({
              id: `ep-${Date.now()}-${idx}`,
              seasonNumber: 1,
              episodeNumber: idx + 1,
              title: v.title,
              videoId: v.videoId || extractYouTubeVideoId(v.url) || undefined,
              duration: v.duration || '00:00',
              durationSeconds: v.durationSeconds ?? 0,
              videoUrl: v.url,
              embedUrl: v.embedUrl,
              description: v.description || undefined
            }))
          }
        ]
      });

      responseData = { success: true, targetType: 'series', item: newSeries };
    } else if (targetType === 'recipe') {
      // 4. IMPORT AS RECIPES
      const recipeFolder = db.getOrCreateRecipeFolder(category || undefined, folderId || undefined);
      const finalFolderId = recipeFolder.id;

      const savedRecipes = [];
      for (const v of videos) {
        let itemCover = finalCoverUrl;
        if (videos.length > 1 && v.thumbnail) {
          itemCover = v.thumbnail;
        }
        const newRecipe = db.saveRecipe({
          title: videos.length === 1 ? title.trim() : v.title,
          author: v.author || author || 'YouTube',
          sourcePlatform: 'youtube',
          sourceUrl: v.url,
          videoUrl: v.url,
          embedUrl: v.embedUrl,
          category: category || 'Outros',
          description: v.description || description || '',
          coverImage: itemCover,
          folderId: finalFolderId,
          duration: v.duration,
          durationSeconds: v.durationSeconds,
          difficulty: 'facil',
          tags: ['YouTube']
        }, true);
        savedRecipes.push(newRecipe);
      }
      if (savedRecipes.length > 0) {
        db.saveDatabase();
      }
      responseData = {
        success: true,
        targetType: 'recipe',
        item: savedRecipes[0],
        items: savedRecipes
      };
    } else {
      // 5. IMPORT AS MOVIE VIDEOS
      const videoFolder = db.getOrCreateVideoFolder(videos.length > 1 ? title : undefined, folderId || undefined);
      const finalFolderId = videoFolder.id;

      const savedVideos = [];
      for (const v of videos) {
        const newVid = db.saveVideo({
          title: v.title,
          director: author || 'YouTube',
          category: category || 'Vídeos',
          genre: 'YouTube',
          description: v.description || description || '',
          coverImage: v.thumbnail || finalCoverUrl,
          folderId: finalFolderId,
          videoUrl: v.url,
          embedUrl: v.embedUrl,
          duration: v.duration
        }, true);
        savedVideos.push(newVid);
      }
      if (savedVideos.length > 0) {
        db.saveDatabase();
      }
      responseData = { success: true, targetType: 'video', items: savedVideos };
    }

    // Upload cover to Telegram in the background without blocking import response
    if (rawCoverUrl && /^https?:\/\//i.test(rawCoverUrl)) {
      const capturedResponse = responseData;
      const capturedTitle = title.trim();
      const capturedType = targetType;
      (async () => {
        try {
          const coverResult = await telegramService.uploadCoverToTelegram(rawCoverUrl, capturedTitle, 'youtube_' + capturedType);
          const telegramCoverUrl = coverResult.messageId
            ? `/api/covers/telegram/${coverResult.messageId}?fallback=${encodeURIComponent(rawCoverUrl)}`
            : coverResult.filePath
              ? `/api/covers/local/${coverResult.filePath}?fallback=${encodeURIComponent(rawCoverUrl)}`
              : null;

          if (!telegramCoverUrl || telegramCoverUrl === rawCoverUrl) return;

          if (capturedType === 'course' && capturedResponse?.item?.id) {
            const existing = db.getCourseById(capturedResponse.item.id);
            if (existing) db.saveCourse({ ...existing, coverImage: telegramCoverUrl });
          } else if ((capturedType === 'podcast' || capturedType === 'audio') && capturedResponse?.item?.id) {
            const existing = db.getAudioShowById(capturedResponse.item.id);
            if (existing) db.saveAudioShow({ ...existing, coverImage: telegramCoverUrl });
          } else if (capturedType === 'series' && capturedResponse?.item?.id) {
            const existing = db.getSeriesById(capturedResponse.item.id);
            if (existing) db.saveSeries({ ...existing, coverImage: telegramCoverUrl });
          } else if (capturedType === 'recipe' && Array.isArray(capturedResponse?.items)) {
            let changed = false;
            for (const item of capturedResponse.items) {
              const existing = db.getRecipeById(item.id);
              if (existing && existing.coverImage === rawCoverUrl) {
                db.saveRecipe({ ...existing, coverImage: telegramCoverUrl }, true);
                changed = true;
              }
            }
            if (changed) db.saveDatabase();
          } else if (Array.isArray(capturedResponse?.items)) {
            let changed = false;
            for (const item of capturedResponse.items) {
              const existing = db.getVideos().find(v => v.id === item.id);
              if (existing && existing.coverImage === rawCoverUrl) {
                db.saveVideo({ ...existing, coverImage: telegramCoverUrl }, true);
                changed = true;
              }
            }
            if (changed) db.saveDatabase();
          }
        } catch (covErr) {
          console.warn('Background YouTube cover sync failed:', covErr);
        }
      })();
    }

    if (uploadId) {
      activeUploadsMap.set(uploadId, {
        uploadId,
        fileName: `[YouTube] ${title.trim()}`,
        size: videos.length,
        transferred: videos.length,
        progress: 100,
        speed: 'Concluído',
        stage: 'completed',
        stageLabel: 'Salvo com sucesso no DriveGram!',
        updatedAt: Date.now()
      });
      setTimeout(() => activeUploadsMap.delete(uploadId), 8000);
    }

    return res.json(responseData);
  } catch (error: any) {
    if (uploadId) {
      activeUploadsMap.set(uploadId, {
        uploadId,
        fileName: 'Importação YouTube',
        size: 0,
        transferred: 0,
        progress: 0,
        speed: 'Erro',
        stage: 'error',
        stageLabel: error.message || 'Falha ao importar do YouTube',
        updatedAt: Date.now()
      });
      setTimeout(() => activeUploadsMap.delete(uploadId), 8000);
    }
    console.error('Error importing YouTube content:', error);
    res.status(500).json({ error: error.message || 'Falha ao importar conteúdo do YouTube' });
  }
});

const inFlightYouTubeSavesMap = new Map<string, Promise<any>>();

app.post('/api/youtube/save-to-telegram', async (req, res) => {
  const {
    videoUrl,
    title,
    targetType, // 'series_episode' | 'course_lesson' | 'movie_video' | 'standalone'
    parentId,   // seriesId or courseId
    episodeId,
    lessonId,
    videoId,    // MovieVideo.id
    folderId,
    uploadId: providedUploadId
  } = req.body || {};

  const ytId = videoUrl ? extractYouTubeVideoId(String(videoUrl)) : null;
  if (!videoUrl || !ytId) {
    return res.status(400).json({ error: 'URL ou ID do YouTube inválido ou não informado.' });
  }

  const dedupeKey = `${targetType || 'standalone'}:${episodeId || lessonId || videoId || ytId}`;
  const existingTask = inFlightYouTubeSavesMap.get(dedupeKey);
  if (existingTask) {
    try {
      const result = await existingTask;
      return res.json(result);
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Falha ao salvar vídeo no Telegram' });
    }
  }

  const uploadId = providedUploadId || `yt-save-${ytId}-${Date.now()}`;
  const displayTitle = (title || `YouTube-${ytId}`).trim();

  const runSaveTask = async () => {
    // 1. Check if already saved in DB
    const allNonTrashFiles = db.getAllFiles().filter((f: any) => !f.isTrash);
    if (targetType === 'series_episode' && parentId && episodeId) {
      const s = db.getSeries().find((x: any) => x.id === parentId);
      const ep = s?.seasons?.flatMap((sn: any) => sn.episodes || []).find((e: any) => e.id === episodeId);
      if (ep?.fileId) {
        const existingFile = allNonTrashFiles.find((f: any) => f.id === ep.fileId);
        if (existingFile) {
          return { success: true, alreadySaved: true, file: existingFile, series: s };
        }
      }
    } else if (targetType === 'course_lesson' && parentId && lessonId) {
      const c = db.getCourses().find((x: any) => x.id === parentId);
      const lesson = c?.modules?.flatMap((m: any) => m.lessons || []).find((l: any) => l.id === lessonId);
      if (lesson?.fileId) {
        const existingFile = allNonTrashFiles.find((f: any) => f.id === lesson.fileId);
        if (existingFile) {
          return { success: true, alreadySaved: true, file: existingFile, course: c };
        }
      }
    } else if (targetType === 'movie_video' && videoId) {
      const v = db.getVideos().find((x: any) => x.id === videoId);
      if (v?.fileId) {
        const existingFile = allNonTrashFiles.find((f: any) => f.id === v.fileId);
        if (existingFile) {
          return { success: true, alreadySaved: true, file: existingFile, video: v };
        }
      }
    } else if (targetType === 'recipe' && videoId) {
      const r = db.getRecipeById(videoId);
      if (r?.fileId) {
        const existingFile = allNonTrashFiles.find((f: any) => f.id === r.fileId);
        if (existingFile) {
          return { success: true, alreadySaved: true, file: existingFile, video: r };
        }
      }
    }

    // 2. Verify Telegram connection before downloading large video (unless in demo mode)
    const settings = db.getData().settings;
    if (settings.telegramSession) {
      const client = await telegramService.ensureClient();
      if (!client) {
        throw new Error('Telegram não conectado. Conecte sua conta nas Configurações antes de salvar vídeos.');
      }
    }

    activeUploadsMap.set(uploadId, {
      uploadId,
      fileName: displayTitle,
      size: 0,
      transferred: 0,
      progress: 3,
      speed: 'Conectando...',
      stage: 'local',
      stageLabel: '1/2 • Baixando vídeo do YouTube...',
      updatedAt: Date.now()
    });

    // 3. Download video from YouTube to UPLOADS_DIR
    const dlResult = await downloadYouTubeVideoToFile(String(videoUrl), UPLOADS_DIR, {
      titleOverride: displayTitle,
      onProgress: (info) => {
        const mappedProgress = Math.max(5, Math.min(48, Math.round(info.percent * 0.48)));
        activeUploadsMap.set(uploadId, {
          uploadId,
          fileName: `${displayTitle}.mp4`,
          size: info.totalBytes,
          transferred: info.downloadedBytes,
          progress: mappedProgress,
          speed: info.speedLabel,
          stage: 'local',
          stageLabel: `1/2 • Baixando do YouTube (${info.percent}%)...`,
          updatedAt: Date.now()
        });
      }
    });

    // 4. Resolve target folderId
    let targetFolderId: string | null = folderId || null;
    let targetSeries: any = null;
    let targetCourse: any = null;
    let targetVideo: any = null;

    if (targetType === 'series_episode' && parentId) {
      targetSeries = db.getSeries().find((x: any) => x.id === parentId);
      if (targetSeries) {
        targetFolderId = targetSeries.folderId || db.getOrCreateSeriesFolder(targetSeries.title).id;
        if (!targetSeries.folderId && targetFolderId) {
          targetSeries.folderId = targetFolderId;
        }
      }
    } else if (targetType === 'course_lesson' && parentId) {
      targetCourse = db.getCourses().find((x: any) => x.id === parentId);
      if (targetCourse) {
        targetFolderId = targetCourse.folderId || db.getOrCreateCourseFolder(targetCourse.title).id;
        if (!targetCourse.folderId && targetFolderId) {
          targetCourse.folderId = targetFolderId;
        }
      }
    } else if (targetType === 'movie_video' && videoId) {
      targetVideo = db.getVideos().find((x: any) => x.id === videoId);
      if (targetVideo) {
        targetFolderId = targetVideo.folderId || null;
      }
    } else if (targetType === 'recipe' && videoId) {
      targetVideo = db.getRecipeById(videoId);
      if (targetVideo) {
        const existingFolder = targetVideo.folderId ? db.getFolderById(targetVideo.folderId) : null;
        targetFolderId = (existingFolder && !existingFolder.isTrash)
          ? existingFolder.id
          : db.getOrCreateRecipeFolder().id;
      }
    }

    // 5. Upload to Telegram Saved Messages
    activeUploadsMap.set(uploadId, {
      uploadId,
      fileName: dlResult.fileName,
      size: dlResult.size,
      transferred: 0,
      progress: 50,
      speed: 'Conectando ao Telegram...',
      stage: 'cloud',
      stageLabel: '2/2 • Enviando para o Telegram (0%)...',
      updatedAt: Date.now()
    });

    const caption = db.buildTelegramCaption({
      name: dlResult.fileName,
      size: dlResult.size,
      parentId: targetFolderId,
      type: 'video',
      mimeType: dlResult.mimeType
    });

    const uploadStart = Date.now();
    const telegramResult = await telegramService.uploadToSavedMessages(
      dlResult.filePath,
      dlResult.fileName,
      caption,
      (percent) => {
        const transferred = Math.round((percent / 100) * dlResult.size);
        const elapsedSec = (Date.now() - uploadStart) / 1000;
        const speedMBs = elapsedSec > 0 ? ((transferred / (1024 * 1024)) / elapsedSec).toFixed(1) : '1.0';
        const mappedProgress = 50 + Math.round(percent * 0.49);

        activeUploadsMap.set(uploadId, {
          uploadId,
          fileName: dlResult.fileName,
          size: dlResult.size,
          transferred,
          progress: mappedProgress,
          speed: `${speedMBs} MB/s`,
          stage: 'cloud',
          stageLabel: `2/2 • Enviando para o Telegram (${percent}%)...`,
          updatedAt: Date.now()
        });
      }
    );

    if (!telegramResult.success) {
      try { if (fs.existsSync(dlResult.filePath)) fs.unlinkSync(dlResult.filePath); } catch {}
      throw new Error(telegramResult.error || 'Falha ao enviar vídeo para o Telegram.');
    }

    // 6. Register DriveItem in database (skip redundant DB write when linking to a library entity next)
    const willSaveLinkedEntity =
      (targetType === 'series_episode' && Boolean(targetSeries && episodeId)) ||
      (targetType === 'course_lesson' && Boolean(targetCourse && lessonId)) ||
      (targetType === 'movie_video' && Boolean(targetVideo)) ||
      (targetType === 'recipe' && Boolean(targetVideo));

    const newFile = db.createFile({
      name: dlResult.fileName,
      parentId: targetFolderId,
      size: dlResult.size,
      mimeType: dlResult.mimeType,
      extension: 'mp4',
      type: 'video',
      telegramMeta: {
        messageId: telegramResult.messageId,
        chatId: 'me',
        fileSize: dlResult.size,
        mimeType: dlResult.mimeType,
        telegramFileName: dlResult.diskFileName,
        uploadDate: new Date().toISOString(),
        isUploadedToTelegram: telegramResult.success
      },
      courseId: targetType === 'course_lesson' ? parentId : undefined,
      lessonId: targetType === 'course_lesson' ? lessonId : undefined
    }, willSaveLinkedEntity);

    // 7. Link fileId to the corresponding SeriesEpisode / Lesson / MovieVideo
    let updatedSeries: any = undefined;
    let updatedCourse: any = undefined;
    let updatedVideo: any = undefined;

    if (targetType === 'series_episode' && targetSeries && episodeId) {
      for (const season of targetSeries.seasons || []) {
        const ep = (season.episodes || []).find((e: any) => e.id === episodeId);
        if (ep) {
          ep.fileId = newFile.id;
          if (dlResult.durationSeconds && !ep.durationSeconds) {
            ep.durationSeconds = dlResult.durationSeconds;
          }
          break;
        }
      }
      updatedSeries = db.saveSeries(targetSeries);
    } else if (targetType === 'course_lesson' && targetCourse && lessonId) {
      for (const mod of targetCourse.modules || []) {
        const lesson = (mod.lessons || []).find((l: any) => l.id === lessonId);
        if (lesson) {
          lesson.fileId = newFile.id;
          if (dlResult.durationSeconds && !lesson.durationSeconds) {
            lesson.durationSeconds = dlResult.durationSeconds;
          }
          break;
        }
      }
      updatedCourse = db.saveCourse(targetCourse);
    } else if (targetType === 'movie_video' && targetVideo) {
      targetVideo.fileId = newFile.id;
      if (dlResult.durationSeconds && !targetVideo.durationSeconds) {
        targetVideo.durationSeconds = dlResult.durationSeconds;
      }
      updatedVideo = db.saveVideo(targetVideo);
    } else if (targetType === 'recipe' && targetVideo) {
      targetVideo.fileId = newFile.id;
      if (targetFolderId && targetVideo.folderId !== targetFolderId) {
        targetVideo.folderId = targetFolderId;
      }
      if (dlResult.durationSeconds && !targetVideo.durationSeconds) {
        targetVideo.durationSeconds = dlResult.durationSeconds;
      }
      updatedVideo = db.saveRecipe(targetVideo);
    }

    // 8. Sync metadata manifest to Telegram in background
    telegramService.syncMetadataToTelegram().catch(() => {});

    activeUploadsMap.set(uploadId, {
      uploadId,
      fileName: dlResult.fileName,
      size: dlResult.size,
      transferred: dlResult.size,
      progress: 100,
      speed: 'Concluído',
      stage: 'completed',
      stageLabel: 'Salvo no Telegram com sucesso!',
      updatedAt: Date.now()
    });
    setTimeout(() => activeUploadsMap.delete(uploadId), 8000);

    return {
      success: true,
      file: newFile,
      series: updatedSeries,
      course: updatedCourse,
      video: updatedVideo
    };
  };

  const taskPromise = runSaveTask().catch((error: any) => {
    activeUploadsMap.set(uploadId, {
      uploadId,
      fileName: displayTitle,
      size: 0,
      transferred: 0,
      progress: 0,
      speed: 'Erro',
      stage: 'error',
      stageLabel: error?.message || 'Falha ao salvar no Telegram',
      updatedAt: Date.now()
    });
    setTimeout(() => activeUploadsMap.delete(uploadId), 8000);
    throw error;
  }).finally(() => {
    inFlightYouTubeSavesMap.delete(dedupeKey);
  });

  inFlightYouTubeSavesMap.set(dedupeKey, taskPromise);

  try {
    const result = await taskPromise;
    return res.json(result);
  } catch (error: any) {
    console.error('[YouTube SaveToTelegram] Error:', error);
    return res.status(500).json({ error: error?.message || 'Falha ao salvar vídeo do YouTube no Telegram' });
  }
});

// ---------------- IMPORTAÇÃO DE PODCASTS ----------------
app.post('/api/audio-shows/import-podcast', async (req, res) => {
  try {
    const {
      podcastId,
      title,
      artist,
      host,
      category,
      genre,
      description,
      coverImage,
      feedUrl,
      folderId,
      episodes: initialEpisodes
    } = req.body;

    if (!title || !title.trim()) {
      return res.status(400).json({ error: 'Título do podcast é obrigatório' });
    }

    let episodes: any[] = Array.isArray(initialEpisodes) ? initialEpisodes : [];

    // Strictly parse only from feedUrl if available
    if (episodes.length === 0 && feedUrl) {
      try {
        const feedRes = await safeFetch(feedUrl, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) DriveGramPodcastClient/1.0',
            'Accept': 'application/rss+xml, application/xml, text/xml, */*'
          },
          signal: AbortSignal.timeout(15000)
        });
        if (feedRes.ok) {
          const xmlText = await feedRes.text();
          const parsed = parsePodcastRssXml(xmlText);
          if (parsed.episodes && parsed.episodes.length > 0) {
            episodes = parsed.episodes;
          }
        }
      } catch (e) {
        console.warn('Could not fetch RSS feed episodes for import:', e);
      }
    }

    let finalFolderId = folderId;
    if (!finalFolderId) {
      const podcastFolder = db.getOrCreatePodcastFolder({ title: title.trim(), showType: 'podcast' } as any);
      finalFolderId = podcastFolder.id;
    }

    // Converte as capas de cada episódio e a capa principal para Base64 no JSON
    const finalShowCover = coverImage ? (await convertImageUrlToBase64(coverImage)) : coverImage;
    const episodesWithBase64Covers = await convertEpisodeCoversToBase64(episodes, finalShowCover || coverImage);

    const newShow = db.saveAudioShow({
      title: title.trim(),
      artist: artist || host,
      host: host || artist,
      showType: 'podcast',
      category: category || 'Podcasts',
      genre: genre || 'Podcast',
      description: description || '',
      coverImage: finalShowCover || 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=800&auto=format&fit=crop&q=60',
      folderId: finalFolderId,
      feedUrl: feedUrl || undefined,
      podcastId: podcastId ? String(podcastId) : undefined,
      lastSyncedAt: new Date().toISOString(),
      tracks: episodesWithBase64Covers
    });

    res.status(201).json(newShow);
  } catch (error: any) {
    console.error('Error importing podcast:', error);
    res.status(500).json({ error: error.message || 'Erro ao importar podcast' });
  }
});

// ---------------- ATUALIZAÇÃO AUTOMÁTICA DE PODCASTS (ESTRITAMENTE DENTRO DO RSS) ----------------
async function refreshSinglePodcastInternal(show: any): Promise<{ show: any; newEpisodesCount: number }> {
  if (show.showType !== 'podcast') return { show, newEpisodesCount: 0 };

  let fetchedEpisodes: any[] = [];
  const feedUrlToUse = show.feedUrl;

  // STRICT RULE: Only fetch episodes from the podcast's own RSS feedUrl
  if (feedUrlToUse) {
    try {
      const feedRes = await fetch(feedUrlToUse, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) DriveGramPodcastClient/1.0',
          'Accept': 'application/rss+xml, application/xml, text/xml, */*'
        }
      });
      if (feedRes.ok) {
        const xml = await feedRes.text();
        const parsed = parsePodcastRssXml(xml);
        if (parsed.episodes && parsed.episodes.length > 0) {
          fetchedEpisodes = parsed.episodes;
          if (parsed.coverImage && (!show.coverImage || show.coverImage.includes('unsplash'))) {
            show.coverImage = parsed.coverImage;
          }
          if (parsed.description && !show.description) {
            show.description = parsed.description;
          }
        }
      }
    } catch (e) {
      console.warn(`[AutoSync] RSS fetch failed for podcast "${show.title}":`, e);
    }
  }

  if (fetchedEpisodes.length === 0) {
    show.lastSyncedAt = new Date().toISOString();
    return { show: db.saveAudioShow(show), newEpisodesCount: 0 };
  }

  // Merge new episodes with existing tracks without losing saved metadata/completion/telegram backups
  const existingTracks = show.tracks || [];
  const existingTrackKeys = new Set(
    existingTracks.map((t: any) => (t.audioUrl || t.title.toLowerCase().trim()))
  );

  let newEpisodesCount = 0;
  const newTracksToAdd: any[] = [];

  for (const ep of fetchedEpisodes) {
    const key = (ep.audioUrl || ep.title.toLowerCase().trim());
    if (!existingTrackKeys.has(key)) {
      newTracksToAdd.push({
        id: ep.id || `ep-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        title: ep.title,
        artist: ep.artist || show.artist || show.host,
        duration: ep.duration,
        durationSeconds: ep.durationSeconds,
        audioUrl: ep.audioUrl,
        order: 0,
        trackNumber: 0,
        releaseDate: ep.releaseDate,
        description: ep.description,
        coverImage: ep.coverImage || undefined
      });
      existingTrackKeys.add(key);
      newEpisodesCount++;
    } else {
      // Update releaseDate or duration if it was missing in existing track
      const existing = existingTracks.find((t: any) => (t.audioUrl && t.audioUrl === ep.audioUrl) || t.title.toLowerCase().trim() === ep.title.toLowerCase().trim());
      if (existing) {
        if (!existing.releaseDate && ep.releaseDate) existing.releaseDate = ep.releaseDate;
        if (!existing.duration && ep.duration) existing.duration = ep.duration;
        if (!existing.durationSeconds && ep.durationSeconds) existing.durationSeconds = ep.durationSeconds;
        if (!existing.coverImage && ep.coverImage) {
          existing.coverImage = ep.coverImage;
        }
      }
    }
  }

  // Converte as capas das novas faixas para Base64 no JSON
  if (newTracksToAdd.length > 0) {
    const convertedNewTracks = await convertEpisodeCoversToBase64(newTracksToAdd, show.coverImage);
    for (let i = 0; i < newTracksToAdd.length; i++) {
      newTracksToAdd[i].coverImage = convertedNewTracks[i]?.coverImage || newTracksToAdd[i].coverImage;
    }
  }

  // Combine and strictly deduplicate tracks
  const finalTracks: any[] = [];
  const finalSeenKeys = new Set<string>();

  for (const t of [...newTracksToAdd, ...existingTracks]) {
    if (!t || !t.title) continue;
    const cleanTitle = t.title.toLowerCase().replace(/[/\\?%*:|"<>_.\-\s]/g, '').trim();
    const key = t.audioUrl ? t.audioUrl.trim().toLowerCase() : cleanTitle;
    if (!finalSeenKeys.has(key) && (!cleanTitle || !finalSeenKeys.has(cleanTitle))) {
      finalSeenKeys.add(key);
      if (cleanTitle) finalSeenKeys.add(cleanTitle);
      finalTracks.push(t);
    }
  }

  show.tracks = finalTracks.map((t: any, idx: number) => ({
    ...t,
    order: finalTracks.length - idx,
    trackNumber: finalTracks.length - idx
  }));

  show.lastSyncedAt = new Date().toISOString();
  const savedShow = db.saveAudioShow(show);

  return { show: savedShow, newEpisodesCount };
}

app.post(['/api/podcasts/refresh-all', '/api/audio-shows/refresh-all'], async (_req, res) => {
  try {
    const shows = db.getAudioShows().filter((s: any) => s.showType === 'podcast');
    let totalNewEpisodes = 0;
    const updatedShows: any[] = [];

    for (const show of shows) {
      try {
        const result = await refreshSinglePodcastInternal(show);
        totalNewEpisodes += result.newEpisodesCount;
        updatedShows.push(result.show);
      } catch (err) {
        console.warn(`[AutoSync] Could not refresh podcast "${show.title}":`, err);
        updatedShows.push(show);
      }
    }

    res.json({
      success: true,
      refreshedCount: shows.length,
      totalNewEpisodes,
      updatedShows: db.getAudioShows(),
      lastSyncedAt: new Date().toISOString()
    });
  } catch (error: any) {
    console.error('Error refreshing podcasts:', error);
    res.status(500).json({ error: error.message || 'Erro ao sincronizar podcasts' });
  }
});

app.post(['/api/podcasts/:id/refresh', '/api/audio-shows/:id/refresh'], async (req, res) => {
  try {
    let show = db.getAudioShowById(req.params.id);
    if (!show) {
      const allShows = db.getAudioShows();
      show = allShows.find((s: any) => s.id === req.params.id || s.title?.toLowerCase().trim() === req.params.id.toLowerCase().trim() || s.podcastId === req.params.id);
    }
    if (!show) {
      return res.status(404).json({ error: 'Podcast não encontrado' });
    }
    const result = await refreshSinglePodcastInternal(show);
    res.json({
      success: true,
      show: result.show,
      newEpisodesCount: result.newEpisodesCount,
      lastSyncedAt: new Date().toISOString()
    });
  } catch (error: any) {
    console.error('Error refreshing single podcast:', error);
    res.status(500).json({ error: error.message || 'Erro ao sincronizar podcast' });
  }
});

// Run auto-repair on startup after 2 seconds to restore any missing podcast episodes
setTimeout(async () => {
  try {
    const shows = db.getAudioShows().filter((s: any) => s.showType === 'podcast');
    for (const show of shows) {
      if (!show.tracks || show.tracks.length <= 1 || !show.tracks.some((t: any) => t.audioUrl)) {
        console.log(`[AutoRepair] Restoring full episode list for podcast "${show.title}"...`);
        await refreshSinglePodcastInternal(show).catch(() => {});
      }
    }
  } catch (err) {
    console.warn('[AutoRepair] Error restoring podcast episodes:', err);
  }
}, 2000);

// Periodic Automatic Background Refresh (Runs every 2 hours)
setInterval(async () => {
  try {
    const shows = db.getAudioShows().filter((s: any) => s.showType === 'podcast');
    if (shows.length > 0) {
      console.log(`[AutoSync] Background checking ${shows.length} podcasts for new episodes...`);
      for (const show of shows) {
        await refreshSinglePodcastInternal(show).catch(() => {});
      }
    }
  } catch (bgErr) {
    console.warn('[AutoSync] Background update error:', bgErr);
  }
}, 1000 * 60 * 60 * 2);

// Helper to download remote audio streams with live chunk progress
async function downloadStreamWithProgress(
  url: string,
  destPath: string,
  uploadId: string,
  fileName: string,
  stagePrefix: string = '1/2'
): Promise<number> {
  const startTime = Date.now();
  activeUploadsMap.set(uploadId, {
    uploadId,
    fileName,
    size: 0,
    transferred: 0,
    progress: 0,
    speed: 'Conectando ao servidor...',
    stage: 'local',
    stageLabel: `${stagePrefix} • Conectando ao servidor do podcast...`,
    updatedAt: Date.now()
  });

  const res = await safeFetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) DriveGramPodcastClient/1.0',
      'Accept': '*/*'
    },
    signal: AbortSignal.timeout(120000)
  });

  if (!res.ok || !res.body) {
    throw new Error(`Erro ao baixar áudio (HTTP ${res.status})`);
  }

  const contentLength = parseInt(res.headers.get('content-length') || '0', 10);
  const totalDownloadSize = contentLength > 0 ? contentLength : 0;

  const fileStream = fs.createWriteStream(destPath);
  let downloadedBytes = 0;
  let lastProgressUpdate = Date.now();

  const reader = res.body.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      fileStream.write(Buffer.from(value));
      downloadedBytes += value.length;

      const now = Date.now();
      if (now - lastProgressUpdate > 100 || (totalDownloadSize > 0 && downloadedBytes === totalDownloadSize)) {
        lastProgressUpdate = now;
        const elapsedSec = (now - startTime) / 1000;
        const speedMBs = elapsedSec > 0 ? ((downloadedBytes / (1024 * 1024)) / elapsedSec).toFixed(1) : '1.0';
        const pct = totalDownloadSize > 0 
          ? Math.min(Math.round((downloadedBytes / totalDownloadSize) * 100), 99) 
          : Math.min(Math.round((downloadedBytes / (20 * 1024 * 1024)) * 100), 90);

        const currentMB = (downloadedBytes / (1024 * 1024)).toFixed(1);
        const totalMB = totalDownloadSize > 0 ? ` de ${(totalDownloadSize / (1024 * 1024)).toFixed(1)} MB` : '';

        activeUploadsMap.set(uploadId, {
          uploadId,
          fileName,
          size: totalDownloadSize || downloadedBytes,
          transferred: downloadedBytes,
          progress: pct,
          speed: `${speedMBs} MB/s`,
          stage: 'local',
          stageLabel: `${stagePrefix} • Baixando áudio (${currentMB} MB${totalMB})...`,
          updatedAt: Date.now()
        });
      }
    }
  }

  await new Promise<void>((resolve, reject) => {
    fileStream.end((err?: any) => {
      if (err) reject(err);
      else resolve();
    });
  });

  return fs.statSync(destPath).size;
}

// ---------------- BACKUP DE EPISÓDIOS NO TELEGRAM ----------------
// ---------------- BACKUP DE EPISÓDIOS NO TELEGRAM ----------------
const handlePodcastBackup = async (req: express.Request, res: express.Response) => {
  const uploadId = req.body.uploadId || `backup-${req.body.trackId || Date.now()}-${Date.now()}`;
  try {
    const { showId, trackId, audioUrl, title, artist, showTitle, coverImage, folderId } = req.body;

    let show: any = null;
    const allShows = db.getAudioShows();

    if (showId && showId !== 'recent-episodes-playlist') {
      show = db.getAudioShowById(showId);
      if (!show) {
        show = allShows.find((s: any) => 
          s.id === showId || 
          (s.title && showId && s.title.toLowerCase().trim() === showId.toLowerCase().trim()) || 
          s.podcastId === showId
        );
      }
    }

    // Try finding by trackId, audioUrl, showTitle or artist across all shows
    if (!show) {
      show = allShows.find((s: any) => 
        (showTitle && s.title && s.title.toLowerCase().trim() === showTitle.toLowerCase().trim()) ||
        (artist && s.artist && s.artist.toLowerCase().trim() === artist.toLowerCase().trim()) ||
        s.tracks?.some((t: any) => (trackId && t.id === trackId) || (audioUrl && t.audioUrl === audioUrl))
      );
    }

    // If still not found, automatically create or resolve the show entity
    if (!show) {
      const finalTitle = showTitle || artist || title || 'Podcast';
      show = db.saveAudioShow({
        title: finalTitle,
        artist: artist || 'Podcast',
        host: artist || 'Podcast',
        genre: 'Podcast',
        category: 'Podcasts',
        description: 'Podcast importado',
        coverImage: coverImage || 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=800&auto=format&fit=crop&q=60',
        showType: 'podcast',
        tracks: []
      });
    }

    let trackIndex = (show.tracks || []).findIndex((t: any) => 
      (trackId && t.id === trackId) || 
      (t.audioUrl && audioUrl && t.audioUrl === audioUrl) ||
      (t.title && title && t.title.toLowerCase().trim() === title.toLowerCase().trim())
    );

    let track = trackIndex >= 0 ? show.tracks[trackIndex] : null;
    if (!track) {
      track = {
        id: trackId || `ep-${Date.now()}`,
        title: title || 'Episódio',
        audioUrl: audioUrl,
        order: (show.tracks?.length || 0) + 1,
        trackNumber: (show.tracks?.length || 0) + 1
      };
      if (!show.tracks) show.tracks = [];
      show.tracks.push(track);
      trackIndex = show.tracks.length - 1;
    }

    const streamUrl = audioUrl || track.audioUrl;
    if (!streamUrl) {
      return res.status(400).json({ error: 'Este episódio não possui URL de áudio para download.' });
    }

    if (!fs.existsSync(UPLOADS_DIR)) {
      fs.mkdirSync(UPLOADS_DIR, { recursive: true });
    }

    const cleanTitle = (track.title || title || 'episodio').replace(/[/\\?%*:|"<>]/g, '_').trim();
    const diskFileName = `podcast_${Date.now()}_${Math.random().toString(36).substring(2, 6)}.mp3`;
    const tempFilePath = path.join(UPLOADS_DIR, diskFileName);

    // 1. Download stream chunks with live progress
    const fileSize = await downloadStreamWithProgress(
      streamUrl,
      tempFilePath,
      uploadId,
      `${cleanTitle}.mp3`,
      '1/2'
    );

    // Ensure podcast folder in "Meu Drive" exists
    const targetFolder = db.getOrCreatePodcastFolder(show, folderId || undefined);
    const targetFolderId = targetFolder.id;

    // 2. Upload to Telegram Cloud with live progress
    activeUploadsMap.set(uploadId, {
      uploadId,
      fileName: `${cleanTitle}.mp3`,
      size: fileSize,
      transferred: 0,
      progress: 0,
      speed: 'Conectando ao Telegram...',
      stage: 'cloud',
      stageLabel: '2/2 • Enviando ao Telegram Cloud...',
      updatedAt: Date.now()
    });

    const uploadStartTime = Date.now();
    const telegramResult = await telegramService.uploadToSavedMessages(
      tempFilePath,
      `${cleanTitle}.mp3`,
      `🎙️ Podcast: ${show.title} | ${track.title}`,
      (progressPct) => {
        const transferred = Math.round((fileSize * progressPct) / 100);
        const elapsedSec = (Date.now() - uploadStartTime) / 1000;
        const speedMBs = elapsedSec > 0 ? ((transferred / (1024 * 1024)) / elapsedSec).toFixed(1) : '2.0';
        activeUploadsMap.set(uploadId, {
          uploadId,
          fileName: `${cleanTitle}.mp3`,
          size: fileSize,
          transferred,
          progress: progressPct,
          speed: `${speedMBs} MB/s`,
          stage: progressPct >= 100 ? 'completed' : 'cloud',
          stageLabel: progressPct >= 100 ? 'Salvo no Telegram!' : '2/2 • Enviando ao Telegram Cloud...',
          updatedAt: Date.now()
        });
      }
    );

    const newDriveItem = db.createFile({
      name: `${cleanTitle}.mp3`,
      parentId: targetFolderId,
      size: fileSize,
      mimeType: 'audio/mpeg',
      extension: 'mp3',
      type: 'audio',
      telegramMeta: {
        messageId: telegramResult.messageId,
        chatId: 'me',
        fileSize: fileSize,
        mimeType: 'audio/mpeg',
        telegramFileName: diskFileName,
        uploadDate: new Date().toISOString(),
        isUploadedToTelegram: telegramResult.success
      }
    });

    const latestShow = db.getAudioShowById(show.id) || show;
    const currentTrackIdx = (latestShow.tracks || []).findIndex((t: any) => 
      (track.id && t.id === track.id) || 
      (t.audioUrl && track.audioUrl && t.audioUrl === track.audioUrl) ||
      (t.title && track.title && t.title.toLowerCase().trim() === track.title.toLowerCase().trim())
    );

    if (currentTrackIdx >= 0) {
      latestShow.tracks[currentTrackIdx] = {
        ...latestShow.tracks[currentTrackIdx],
        fileId: newDriveItem.id
      };
    } else {
      latestShow.tracks.push({
        ...track,
        fileId: newDriveItem.id
      });
    }

    const updatedShow = db.saveAudioShow(latestShow);

    activeUploadsMap.set(uploadId, {
      uploadId,
      fileName: `${cleanTitle}.mp3`,
      size: fileSize,
      transferred: fileSize,
      progress: 100,
      speed: 'Concluído',
      stage: 'completed',
      stageLabel: 'Salvo com sucesso no Telegram!',
      updatedAt: Date.now()
    });
    setTimeout(() => activeUploadsMap.delete(uploadId), 8000);

    res.json({
      success: true,
      file: newDriveItem,
      updatedShow,
      updatedTrack: show.tracks[trackIndex]
    });
  } catch (error: any) {
    activeUploadsMap.set(uploadId, {
      uploadId,
      fileName: 'Episódio de Podcast',
      size: 0,
      transferred: 0,
      progress: 0,
      speed: 'Erro',
      stage: 'error',
      stageLabel: error.message || 'Erro ao realizar backup do episódio',
      updatedAt: Date.now()
    });
    setTimeout(() => activeUploadsMap.delete(uploadId), 8000);
    console.error('Error backing up podcast episode to Telegram:', error);
    res.status(500).json({ error: error.message || 'Erro ao realizar backup do episódio no Telegram' });
  }
};

const handlePodcastBackupAll = async (req: express.Request, res: express.Response) => {
  const masterUploadId = req.body.uploadId || `backup-all-${req.body.showId || Date.now()}`;
  try {
    const { showId } = req.body;
    if (!showId) {
      return res.status(400).json({ error: 'showId é obrigatório' });
    }

    let show = db.getAudioShowById(showId);
    if (!show) {
      const allShows = db.getAudioShows();
      show = allShows.find((s: any) => s.id === showId || s.title?.toLowerCase().trim() === showId.toLowerCase().trim() || s.podcastId === showId);
    }
    if (!show) {
      return res.status(404).json({ error: 'Álbum/Podcast não encontrado' });
    }

    const tracksToBackup = (show.tracks || []).filter((t: any) => t.audioUrl && !t.fileId);
    if (tracksToBackup.length === 0) {
      return res.json({ success: true, message: 'Todos os episódios já estão salvos no Telegram!', updatedShow: show });
    }

    if (!fs.existsSync(UPLOADS_DIR)) {
      fs.mkdirSync(UPLOADS_DIR, { recursive: true });
    }

    // Ensure podcast folder in "Meu Drive" exists
    const targetFolder = db.getOrCreatePodcastFolder(show);
    const targetFolderId = targetFolder.id;

    let backedUpCount = 0;
    const totalToBackup = tracksToBackup.length;

    for (let i = 0; i < show.tracks.length; i++) {
      const track = show.tracks[i];
      if (!track.audioUrl || track.fileId) continue;

      const trackUploadId = `backup-${track.id}-${Date.now()}`;
      try {
        const cleanTitle = (track.title || `episodio_${i + 1}`).replace(/[/\\?%*:|"<>]/g, '_').trim();
        const diskFileName = `podcast_${Date.now()}_${i}.mp3`;
        const tempFilePath = path.join(UPLOADS_DIR, diskFileName);

        const currentEpIdx = backedUpCount + 1;
        const fileSize = await downloadStreamWithProgress(
          track.audioUrl,
          tempFilePath,
          trackUploadId,
          `${cleanTitle}.mp3`,
          `Episódio ${currentEpIdx}/${totalToBackup} (1/2)`
        );

        activeUploadsMap.set(trackUploadId, {
          uploadId: trackUploadId,
          fileName: `${cleanTitle}.mp3`,
          size: fileSize,
          transferred: 0,
          progress: 0,
          speed: 'Conectando ao Telegram...',
          stage: 'cloud',
          stageLabel: `Episódio ${currentEpIdx}/${totalToBackup} (2/2) • Enviando ao Telegram...`,
          updatedAt: Date.now()
        });

        const uploadStartTime = Date.now();
        const telegramResult = await telegramService.uploadToSavedMessages(
          tempFilePath,
          `${cleanTitle}.mp3`,
          `🎙️ Podcast: ${show.title} | ${track.title}`,
          (progressPct) => {
            const transferred = Math.round((fileSize * progressPct) / 100);
            const elapsedSec = (Date.now() - uploadStartTime) / 1000;
            const speedMBs = elapsedSec > 0 ? ((transferred / (1024 * 1024)) / elapsedSec).toFixed(1) : '2.0';
            activeUploadsMap.set(trackUploadId, {
              uploadId: trackUploadId,
              fileName: `${cleanTitle}.mp3`,
              size: fileSize,
              transferred,
              progress: progressPct,
              speed: `${speedMBs} MB/s`,
              stage: progressPct === 100 ? 'completed' : 'cloud',
              stageLabel: progressPct === 100 ? 'Salvo no Telegram!' : `Episódio ${currentEpIdx}/${totalToBackup} • Enviando ao Telegram...`,
              updatedAt: Date.now()
            });
          }
        );

        const newDriveItem = db.createFile({
          name: `${cleanTitle}.mp3`,
          parentId: targetFolderId,
          size: fileSize,
          mimeType: 'audio/mpeg',
          extension: 'mp3',
          type: 'audio',
          telegramMeta: {
            messageId: telegramResult.messageId,
            chatId: 'me',
            fileSize: fileSize,
            mimeType: 'audio/mpeg',
            telegramFileName: diskFileName,
            uploadDate: new Date().toISOString(),
            isUploadedToTelegram: telegramResult.success
          }
        });

        show.tracks[i] = {
          ...track,
          fileId: newDriveItem.id
        };

        backedUpCount++;
        activeUploadsMap.set(trackUploadId, {
          uploadId: trackUploadId,
          fileName: `${cleanTitle}.mp3`,
          size: fileSize,
          transferred: fileSize,
          progress: 100,
          speed: 'Concluído',
          stage: 'completed',
          stageLabel: 'Salvo com sucesso no Telegram!',
          updatedAt: Date.now()
        });
        setTimeout(() => activeUploadsMap.delete(trackUploadId), 6000);
      } catch (err: any) {
        console.error(`Error backing up track ${track.title}:`, err);
        activeUploadsMap.set(trackUploadId, {
          uploadId: trackUploadId,
          fileName: `${track.title || 'Episódio'}.mp3`,
          size: 0,
          transferred: 0,
          progress: 0,
          speed: 'Erro',
          stage: 'error',
          stageLabel: err.message || 'Falha no backup do episódio',
          updatedAt: Date.now()
        });
        setTimeout(() => activeUploadsMap.delete(trackUploadId), 8000);
      }
    }

    const updatedShow = db.saveAudioShow(show);
    res.json({
      success: true,
      backedUpCount,
      updatedShow
    });
  } catch (error: any) {
    console.error('Error backing up all podcast episodes to Telegram:', error);
    res.status(500).json({ error: error.message || 'Erro ao realizar backup dos episódios no Telegram' });
  }
};

app.post('/api/podcasts/backup-telegram', handlePodcastBackup);
app.post('/api/audio-shows/backup-telegram', handlePodcastBackup);

app.post('/api/podcasts/backup-all-telegram', handlePodcastBackupAll);
app.post('/api/audio-shows/backup-all-telegram', handlePodcastBackupAll);

app.get('/api/audio-categories', (_req, res) => {
  res.json(db.getAudioCategories());
});

app.post('/api/audio-categories', (req, res) => {
  const { category } = req.body;
  if (!category) return res.status(400).json({ error: 'Categoria é obrigatória' });
  const updated = db.addAudioCategory(category);
  res.json(updated);
});

app.put('/api/audio-categories', (req, res) => {
  const { oldCategory, newCategory } = req.body;
  if (!oldCategory || !newCategory) return res.status(400).json({ error: 'Categorias são obrigatórias' });
  const updated = db.updateAudioCategory(oldCategory, newCategory);
  res.json(updated);
});

app.delete('/api/audio-categories/:category', (req, res) => {
  const updated = db.deleteAudioCategory(decodeURIComponent(req.params.category));
  res.json(updated);
});

// ---------------- FILMES & CONTEÚDO ADULTO (+18) & COFRE ----------------
const ADULT_VAULT_SESSION_TTL_MS = 30 * 60 * 1000; // 30 min (sliding)
const ADULT_VAULT_COOKIE_NAME = 'drivegram_vault_session';
const adultVaultSessions = new Map<string, number>();
const adultVaultAttempts = new Map<string, { count: number; lockedUntil: number }>();

function parseCookieHeader(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

function extractAdultVaultToken(req: express.Request, allowQueryToken = false): string | null {
  const headerToken = req.headers['x-adult-vault-token'];
  if (typeof headerToken === 'string' && headerToken.trim()) {
    return headerToken.trim();
  }
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return bearer;
  }
  if (allowQueryToken && typeof req.query.vaultToken === 'string' && req.query.vaultToken.trim()) {
    return req.query.vaultToken.trim();
  }
  return parseCookieHeader(req.headers.cookie, ADULT_VAULT_COOKIE_NAME);
}

function isValidAdultVaultRequest(req: express.Request, allowQueryToken = false): boolean {
  const token = extractAdultVaultToken(req, allowQueryToken);
  if (!token) return false;
  const expiresAt = adultVaultSessions.get(token);
  if (!expiresAt) return false;
  if (Date.now() > expiresAt) {
    adultVaultSessions.delete(token);
    return false;
  }
  // Renova TTL deslizante em uso
  adultVaultSessions.set(token, Date.now() + ADULT_VAULT_SESSION_TTL_MS);
  return true;
}

function createAdultVaultSession(res: express.Response): string {
  // Limpa sessões expiradas
  const now = Date.now();
  for (const [t, exp] of adultVaultSessions.entries()) {
    if (now > exp) adultVaultSessions.delete(t);
  }
  const token = crypto.randomBytes(32).toString('hex');
  adultVaultSessions.set(token, now + ADULT_VAULT_SESSION_TTL_MS);
  res.setHeader(
    'Set-Cookie',
    `${ADULT_VAULT_COOKIE_NAME}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(ADULT_VAULT_SESSION_TTL_MS / 1000)}`
  );
  return token;
}

function clearAdultVaultSession(req: express.Request, res: express.Response): void {
  const token = extractAdultVaultToken(req);
  if (token) adultVaultSessions.delete(token);
  res.setHeader(
    'Set-Cookie',
    `${ADULT_VAULT_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`
  );
}

function getClientAttemptKey(req: express.Request): string {
  return req.socket.remoteAddress || 'local';
}

function checkVaultLockout(req: express.Request): { locked: boolean; retryAfterSec: number } {
  const key = getClientAttemptKey(req);
  const entry = adultVaultAttempts.get(key);
  if (!entry || entry.lockedUntil <= Date.now()) {
    return { locked: false, retryAfterSec: 0 };
  }
  return { locked: true, retryAfterSec: Math.ceil((entry.lockedUntil - Date.now()) / 1000) };
}

function recordVaultFailure(req: express.Request): void {
  const key = getClientAttemptKey(req);
  const entry = adultVaultAttempts.get(key) || { count: 0, lockedUntil: 0 };
  entry.count += 1;
  if (entry.count >= 5) {
    entry.lockedUntil = Date.now() + 30 * 1000; // 30s lockout após 5 falhas
    entry.count = 0;
  }
  adultVaultAttempts.set(key, entry);
}

function clearVaultFailures(req: express.Request): void {
  adultVaultAttempts.delete(getClientAttemptKey(req));
}

function requireAdultVaultSession(req: express.Request, res: express.Response, next: express.NextFunction) {
  if (!isValidAdultVaultRequest(req)) {
    return res.status(401).json({ error: 'Cofre Red Locker bloqueado. Faça login com sua senha.', locked: true });
  }
  next();
}

app.get('/api/adult-vault/status', (req, res) => {
  res.json({
    ...db.getAdultVaultStatus(),
    isUnlocked: isValidAdultVaultRequest(req)
  });
});

app.post('/api/adult-vault/setup', vaultAuthRateLimiter, (req, res) => {
  const currentStatus = db.getAdultVaultStatus();
  if (currentStatus.isConfigured) {
    return res.status(409).json({ error: 'O cofre já está configurado. Use alterar senha ou recuperação.' });
  }
  const { password, recoveryQuestion, recoveryAnswer, hint } = req.body;
  if (!password || !recoveryQuestion || !recoveryAnswer) {
    return res.status(400).json({ error: 'Senha, pergunta e resposta de segurança são obrigatórias' });
  }
  const success = db.setupAdultVault(password, recoveryQuestion, recoveryAnswer, hint);
  if (success) {
    const token = createAdultVaultSession(res);
    res.json({ success: true, unlocked: true, token, message: 'Cofre configurado com sucesso' });
  } else {
    res.status(500).json({ error: 'Erro ao configurar cofre' });
  }
});

app.post('/api/adult-vault/verify', vaultAuthRateLimiter, (req, res) => {
  const lockout = checkVaultLockout(req);
  if (lockout.locked) {
    return res.status(429).json({
      error: `Muitas tentativas incorretas. Aguarde ${lockout.retryAfterSec}s.`,
      unlocked: false,
      retryAfterSec: lockout.retryAfterSec
    });
  }
  const { password } = req.body;
  if (!password) {
    return res.status(400).json({ error: 'Senha é obrigatória' });
  }
  const isValid = db.verifyAdultPassword(password);
  if (isValid) {
    clearVaultFailures(req);
    const token = createAdultVaultSession(res);
    res.json({ success: true, unlocked: true, token });
  } else {
    recordVaultFailure(req);
    res.status(401).json({ error: 'Senha incorreta', unlocked: false });
  }
});

app.post('/api/adult-vault/lock', (req, res) => {
  clearAdultVaultSession(req, res);
  res.json({ success: true, unlocked: false });
});

app.post('/api/adult-vault/recover', vaultAuthRateLimiter, (req, res) => {
  const lockout = checkVaultLockout(req);
  if (lockout.locked) {
    return res.status(429).json({
      error: `Muitas tentativas incorretas. Aguarde ${lockout.retryAfterSec}s.`,
      retryAfterSec: lockout.retryAfterSec
    });
  }
  const { recoveryAnswer, newPassword } = req.body;
  if (!recoveryAnswer || !newPassword) {
    return res.status(400).json({ error: 'Resposta de recuperação e nova senha são obrigatórias' });
  }
  const success = db.verifyAndResetAdultPassword(recoveryAnswer, newPassword);
  if (success) {
    clearVaultFailures(req);
    adultVaultSessions.clear(); // Revoga sessões anteriores ao trocar a senha
    const token = createAdultVaultSession(res);
    res.json({ success: true, unlocked: true, token, message: 'Senha redefinida com sucesso' });
  } else {
    recordVaultFailure(req);
    res.status(400).json({ error: 'Resposta de segurança incorreta ou dados inválidos' });
  }
});

app.post('/api/adult-vault/change-password', vaultAuthRateLimiter, (req, res) => {
  const lockout = checkVaultLockout(req);
  if (lockout.locked) {
    return res.status(429).json({
      error: `Muitas tentativas incorretas. Aguarde ${lockout.retryAfterSec}s.`,
      unlocked: false,
      retryAfterSec: lockout.retryAfterSec
    });
  }
  const { currentPassword, newPassword, recoveryQuestion, recoveryAnswer, hint } = req.body;
  if (!currentPassword) {
    return res.status(400).json({ error: 'Senha atual é obrigatória' });
  }
  const success = db.changeAdultVaultSettings(currentPassword, newPassword, recoveryQuestion, recoveryAnswer, hint);
  if (success) {
    clearVaultFailures(req);
    adultVaultSessions.clear();
    const token = createAdultVaultSession(res);
    res.json({ success: true, unlocked: true, token, message: 'Configurações atualizadas com sucesso' });
  } else {
    recordVaultFailure(req);
    res.status(401).json({ error: 'Senha atual incorreta' });
  }
});

app.get('/api/adult-videos', requireAdultVaultSession, (_req, res) => {
  db.syncAdultVideosWithFolderStructure();
  res.json(db.getAdultVideos());
});

app.get('/api/adult-videos/:id', requireAdultVaultSession, (req, res) => {
  const video = db.getAdultVideoById(req.params.id);
  if (!video) return res.status(404).json({ error: 'Vídeo não encontrado' });
  res.json(video);
});

app.post('/api/adult-videos', requireAdultVaultSession, (req, res) => {
  const video = db.createAdultVideo(req.body);
  res.status(201).json(video);
});

app.post('/api/adult-videos/from-folder', requireAdultVaultSession, (req, res) => {
  try {
    const { folderId, title, description, category, studio, performers, aka, year, coverImage } = req.body;
    if (!folderId) return res.status(400).json({ error: 'folderId é obrigatório' });

    const folder = db.getFolderById(folderId);
    if (!folder) return res.status(404).json({ error: 'Pasta não encontrada' });

    const createdVideos = db.createAdultVideosFromFolder({
      title: title ? title.trim() : undefined,
      description: description ? description.trim() : undefined,
      category: category || 'Longas-Metragens',
      studio: studio ? studio.trim() : undefined,
      performers: performers ? performers.trim() : undefined,
      aka: aka ? aka.trim() : undefined,
      year: year ? parseInt(year, 10) || undefined : undefined,
      coverImage,
      folderId
    });

    res.status(201).json(createdVideos);
  } catch (e: any) {
    console.error('Error creating adult videos from folder:', e);
    res.status(500).json({ error: e.message || 'Erro ao criar vídeos da pasta' });
  }
});

app.post('/api/adult-videos/sync-root', requireAdultVaultSession, (_req, res) => {
  try {
    const result = db.syncAdultVideosFromRootFolder();
    res.json(result);
  } catch (e: any) {
    console.error('Error syncing adult videos from root folder:', e);
    res.status(500).json({ error: e.message || 'Erro ao sincronizar pastas do Red Locker' });
  }
});

app.patch('/api/adult-videos/:id', requireAdultVaultSession, (req, res) => {
  const updated = db.updateAdultVideo({ ...req.body, id: req.params.id });
  res.json(updated);
});

app.delete('/api/adult-videos/:id', requireAdultVaultSession, (req, res) => {
  db.deleteAdultVideo(req.params.id);
  res.status(204).end();
});

app.patch('/api/adult-videos/:id/progress', requireAdultVaultSession, (req, res) => {
  const { seconds, isCompleted } = req.body;
  const ok = db.updateAdultVideoProgress(req.params.id, seconds, isCompleted);
  if (ok) {
    res.json({ success: true });
  } else {
    res.status(404).json({ error: 'Vídeo não encontrado' });
  }
});

app.post('/api/adult-videos/:id/favorite', requireAdultVaultSession, (req, res) => {
  const isFavorite = db.toggleAdultVideoFavorite(req.params.id);
  res.json({ success: true, isFavorite });
});

app.get('/api/adult-categories', requireAdultVaultSession, (_req, res) => {
  res.json(db.getAdultCategories());
});

app.post('/api/adult-categories', requireAdultVaultSession, (req, res) => {
  const { category } = req.body;
  if (!category) return res.status(400).json({ error: 'Categoria é obrigatória' });
  const updated = db.addAdultCategory(category);
  res.json(updated);
});

app.put('/api/adult-categories', requireAdultVaultSession, (req, res) => {
  const { oldCategory, newCategory } = req.body;
  if (!oldCategory || !newCategory) return res.status(400).json({ error: 'Categorias são obrigatórias' });
  const updated = db.updateAdultCategory(oldCategory, newCategory);
  res.json(updated);
});

app.delete('/api/adult-categories/:category', requireAdultVaultSession, (req, res) => {
  const updated = db.deleteAdultCategory(decodeURIComponent(req.params.category));
  res.json(updated);
});

// ---------------- ADULT PERFORMERS ROUTES ----------------
app.get('/api/adult-performers', requireAdultVaultSession, (_req, res) => {
  res.json(db.getAdultPerformers());
});

app.get('/api/adult-performers/:id', requireAdultVaultSession, (req, res) => {
  const performer = db.getAdultPerformerById(req.params.id);
  if (!performer) return res.status(404).json({ error: 'Performer não encontrado' });
  res.json(performer);
});

app.post('/api/adult-performers', requireAdultVaultSession, (req, res) => {
  const { name } = req.body;
  if (!name || !name.trim()) return res.status(400).json({ error: 'Nome é obrigatório' });
  const performer = db.createAdultPerformer(req.body);
  res.status(201).json(performer);
});

app.put('/api/adult-performers/:id', requireAdultVaultSession, (req, res) => {
  const updated = db.updateAdultPerformer({ ...req.body, id: req.params.id });
  res.json(updated);
});

app.delete('/api/adult-performers/:id', requireAdultVaultSession, (req, res) => {
  db.deleteAdultPerformer(req.params.id);
  res.json({ success: true });
});

app.post('/api/adult-performers/:id/favorite', requireAdultVaultSession, (req, res) => {
  const isFavorite = db.toggleAdultPerformerFavorite(req.params.id);
  res.json({ success: true, isFavorite });
});

// ---------------- COURSES ----------------
app.get('/api/courses', (_req, res) => {
  res.json(db.getCourses());
});

app.get('/api/courses/:id', (req, res) => {
  const course = db.getCourseById(req.params.id);
  if (!course) return res.status(404).json({ error: 'Curso não encontrado' });
  res.json(course);
});

app.post('/api/courses', (req, res) => {
  const course = db.saveCourse(req.body);
  res.status(201).json(course);
});

app.post('/api/courses/from-folder', (req, res) => {
  const { folderId, title, description, category, coverImage } = req.body;
  if (!folderId) return res.status(400).json({ error: 'ID da pasta é obrigatório' });

  const rootFolder = db.getAllFolders().find(f => f.id === folderId);
  const allSubfolders = db.getAllFolders()
    .filter(f => f.parentId === folderId && !f.isTrash)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  const allFiles = db.getAllFiles().filter(f => !f.isTrash);

  let modules: any[] = [];

  if (allSubfolders.length > 0) {
    // Each subfolder is a module
    modules = allSubfolders.map((sub, idx) => {
      const subFiles = allFiles
        .filter(f => f.parentId === sub.id && f.type === 'video')
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
      const lessons = subFiles.map((file, lIdx) => ({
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
    });
  } else {
    // Direct videos in the selected folder — sorted by name (natural order)
    const rootVideos = allFiles
      .filter(f => f.parentId === folderId && f.type === 'video')
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    modules = [
      {
        id: 'mod-' + Date.now() + '-1',
        title: rootFolder ? rootFolder.name : 'Módulo 1: Aulas',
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

  const newCourse = db.saveCourse({
    id: 'course-' + Date.now(),
    title: title || (rootFolder ? rootFolder.name : 'Novo Curso'),
    description: description || (rootFolder?.description || 'Curso criado a partir da pasta ' + (rootFolder?.name || '')),
    category: category || 'Geral',
    folderId,
    coverImage: coverImage || 'https://images.unsplash.com/photo-1516321318423-f06f85e504b3?w=800&auto=format&fit=crop&q=60',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    modules
  });

  res.status(201).json(newCourse);
});

app.post('/api/courses/sync-root', (_req, res) => {
  try {
    const result = db.syncCoursesFromRootFolder();
    res.json(result);
  } catch (e: any) {
    console.error('Error syncing courses from root folder:', e);
    res.status(500).json({ error: e.message || 'Erro ao sincronizar cursos e treinamentos' });
  }
});

app.put('/api/courses/:id', (req, res) => {
  const course = db.saveCourse({ ...req.body, id: req.params.id });
  res.json(course);
});

app.delete('/api/courses/:id', (req, res) => {
  db.deleteCourse(req.params.id);
  res.json({ success: true });
});

// ---------------- TELEGRAM AUTH & SYNC ----------------
app.get('/api/telegram/status', (_req, res) => {
  try {
    res.json(telegramService.getAuthState());
  } catch (e: any) {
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
  } catch (e: any) {
    res.status(500).json({ success: false, message: e.message || 'Erro na sincronização ativa de inicialização' });
  }
});

app.post('/api/telegram/prune-metadata', async (req, res) => {
  try {
    const keepCount = req.body?.keepCount !== undefined ? parseInt(req.body.keepCount, 10) : undefined;
    const result = await telegramService.pruneOldMetadataMessages(keepCount);
    res.json(result);
  } catch (e: any) {
    res.status(500).json({ success: false, message: e.message || 'Erro ao limpar backups antigos de metadados' });
  }
});

app.post('/api/telegram/metadata-retention', (req, res) => {
  try {
    const count = parseInt(req.body?.count, 10) || 1;
    db.setMetadataRetentionCount(count);
    res.json({ success: true, metadataRetentionCount: db.getMetadataRetentionCount() });
  } catch (e: any) {
    res.status(500).json({ success: false, message: e.message });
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
  } catch (e: any) {
    res.status(500).json({ success: false, message: e.message || 'Erro ao realizar auditoria das mensagens salvas' });
  }
});

app.post('/api/telegram/reconcile-saved', async (req, res) => {
  try {
    const result = await telegramService.reconcileMissingFiles(req.body);
    res.json(result);
  } catch (e: any) {
    res.status(500).json({ success: false, message: e.message || 'Erro ao reconciliar arquivos faltantes' });
  }
});

app.get('/api/telegram/manifest-status', (_req, res) => {
  try {
    res.json(telegramService.getManifestSyncProgress());
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// ---------------- EVENTOS EM TEMPO REAL (SSE) ----------------
app.get('/api/telegram/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  if (typeof (res as any).flushHeaders === 'function') {
    (res as any).flushHeaders();
  }

  // Enviar heartbeat inicial
  res.write(`data: ${JSON.stringify({ type: 'connected', time: new Date().toISOString() })}\n\n`);

  // Enviar estado inicial do progresso do manifesto
  try {
    const currentManifestProgress = telegramService.getManifestSyncProgress();
    res.write(`data: ${JSON.stringify({ type: 'manifest-progress', ...currentManifestProgress })}\n\n`);
  } catch (_) {}

  const onMetadataUpdated = (data: any) => {
    try {
      res.write(`data: ${JSON.stringify({ type: 'metadata-updated', ...data })}\n\n`);
    } catch (_) {}
  };

  const onManifestProgress = (data: any) => {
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
      } catch (dlErr: any) {
        activeUploadsMap.set(uploadId, { uploadId, fileName: file.name, size: expectedSize, transferred: 0, progress: 0, speed: '', stage: 'error', stageLabel: dlErr.message || 'Falha', updatedAt: Date.now() });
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
  } catch (err: any) {
    activeUploadsMap.delete(uploadId);
    return res.status(500).json({ success: false, error: err.message || 'Erro no envio' });
  }
});

// ---------------- EXPORT / IMPORT BACKUP ----------------
app.get('/api/manifest/export', (_req, res) => {
  const manifest = db.exportManifest();
  res.setHeader('Content-Disposition', 'attachment; filename="drivegram_backup.json"');
  res.setHeader('Content-Type', 'application/json');
  res.send(JSON.stringify(manifest, null, 2));
});

app.post('/api/manifest/import', (req, res) => {
  const success = db.importManifest(req.body);
  if (!success) return res.status(400).json({ error: 'Manifesto inválido' });
  res.json({ success: true, message: 'Estrutura restaurada com sucesso!' });
});

// ---------------- AUTO-SYNC YOUTUBE COVERS TO TELEGRAM ----------------
async function syncExistingYouTubeCoversToTelegram() {
  try {
    const data = db.getData();
    let updatedCount = 0;

    // 1. Series
    for (const s of data.series || []) {
      if (s.coverImage && (s.coverImage.includes('ytimg.com') || s.coverImage.includes('googleusercontent.com')) && !s.coverImage.startsWith('/api/covers/telegram/')) {
        const rawUrl = s.coverImage;
        const res = await telegramService.uploadCoverToTelegram(rawUrl, s.title, 'youtube_series');
        if (res.messageId) {
          s.coverImage = `/api/covers/telegram/${res.messageId}?fallback=${encodeURIComponent(rawUrl)}`;
          updatedCount++;
        }
      }
    }

    // 2. Courses
    for (const c of data.courses || []) {
      if (c.coverImage && (c.coverImage.includes('ytimg.com') || c.coverImage.includes('googleusercontent.com')) && !c.coverImage.startsWith('/api/covers/telegram/')) {
        const rawUrl = c.coverImage;
        const res = await telegramService.uploadCoverToTelegram(rawUrl, c.title, 'youtube_course');
        if (res.messageId) {
          c.coverImage = `/api/covers/telegram/${res.messageId}?fallback=${encodeURIComponent(rawUrl)}`;
          updatedCount++;
        }
      }
    }

    // 3. Audio Shows
    for (const a of data.audioShows || []) {
      if (a.coverImage && (a.coverImage.includes('ytimg.com') || a.coverImage.includes('googleusercontent.com')) && !a.coverImage.startsWith('/api/covers/telegram/')) {
        const rawUrl = a.coverImage;
        const res = await telegramService.uploadCoverToTelegram(rawUrl, a.title, 'youtube_audio');
        if (res.messageId) {
          a.coverImage = `/api/covers/telegram/${res.messageId}?fallback=${encodeURIComponent(rawUrl)}`;
          updatedCount++;
        }
      }
    }

    // 4. Videos
    for (const v of data.videos || []) {
      if (v.coverImage && (v.coverImage.includes('ytimg.com') || v.coverImage.includes('googleusercontent.com')) && !v.coverImage.startsWith('/api/covers/telegram/')) {
        const rawUrl = v.coverImage;
        const res = await telegramService.uploadCoverToTelegram(rawUrl, v.title, 'youtube_video');
        if (res.messageId) {
          v.coverImage = `/api/covers/telegram/${res.messageId}?fallback=${encodeURIComponent(rawUrl)}`;
          updatedCount++;
        }
      }
    }

    if (updatedCount > 0) {
      db.saveDatabase(data);
      console.log(`[DriveGram YouTube Cover Sync] Synced ${updatedCount} YouTube covers to Telegram.`);
    }
  } catch (e) {
    console.warn('[DriveGram YouTube Cover Sync] Error during cover sync:', e);
  }
}

// ---------------- AUTO-SYNC MOVIE POSTERS TO BASE64 ----------------
async function syncExistingMoviePostersToBase64() {
  try {
    const data = db.getData();
    let updatedCount = 0;

    for (const v of data.videos || []) {
      const cover = v.coverImage;
      if (
        cover && 
        !cover.startsWith('data:image/') && 
        !cover.includes('images.unsplash.com')
      ) {
        try {
          const b64 = await downloadImageAsBase64(cover);
          if (b64) {
            v.coverImage = b64;
            updatedCount++;
            // Backup opcional em segundo plano no Telegram se conectado
            telegramService.uploadCoverToTelegram(b64, v.title || 'Filme', 'movie_poster').catch(() => {});
          }
        } catch (covErr: any) {
          console.warn(`[DriveGram Movie Poster Base64 Sync] Failed for "${v.title}":`, covErr.message);
        }
      }
    }

    // Também sincronizar capas de sagas se houver
    if (data.sagaCovers) {
      for (const [sagaName, sCover] of Object.entries(data.sagaCovers)) {
        if (sCover && !sCover.startsWith('data:image/') && !sCover.includes('images.unsplash.com')) {
          try {
            const b64 = await downloadImageAsBase64(sCover);
            if (b64) {
              data.sagaCovers[sagaName] = b64;
              updatedCount++;
            }
          } catch (e) {}
        }
      }
    }

    if (updatedCount > 0) {
      db.saveDatabase(data);
      console.log(`[DriveGram Movie Poster Base64 Sync] Successfully saved ${updatedCount} movie poster(s) in Base64.`);
    }
  } catch (e) {
    console.warn('[DriveGram Movie Poster Base64 Sync] Error during movie poster sync:', e);
  }
}

// Run after startup to sync covers
setTimeout(syncExistingYouTubeCoversToTelegram, 3000);
setTimeout(syncExistingMoviePostersToBase64, 4500);

// ---------------- 30-DAY TRASH AUTO-PURGE ROUTINE ----------------
async function purgeExpiredTrashRoutine() {
  try {
    const expiredFiles = db.purgeExpiredTrash(30);
    if (expiredFiles.length > 0) {
      console.log(`[DriveGram Trash Auto-Purge] Found ${expiredFiles.length} expired file(s) in trash older than 30 days. Purging from Telegram and disk...`);
      for (const file of expiredFiles) {
        if (file.telegramMeta?.messageId) {
          await telegramService.deleteMessageFromTelegram(file.telegramMeta.messageId);
        }
        const diskFileName = file.telegramMeta?.telegramFileName || `${file.id}.${file.extension}`;
        try {
          const filePath = getSafeUploadPath(diskFileName);
          if (fs.existsSync(filePath)) {
            fs.unlinkSync(filePath);
          }
        } catch (e) {}
      }
      console.log(`[DriveGram Trash Auto-Purge] Purged ${expiredFiles.length} file(s) from Telegram and local cache.`);
    }
  } catch (e) {
    console.error('[DriveGram Trash Auto-Purge] Error during trash auto-purge:', e);
  }
}

// Run 5s after startup, then every 1 hour
setTimeout(purgeExpiredTrashRoutine, 5000);
setInterval(purgeExpiredTrashRoutine, 60 * 60 * 1000);

// ---------------- TEMPORARY CACHE AUTO-PURGE ROUTINE ----------------
function purgeExpiredCacheRoutine() {
  try {
    const result = db.purgeExpiredCache(UPLOADS_DIR);
    if (result.purgedFiles > 0) {
      console.log(`[DriveGram Cache Cleaner] Cleaned ${result.purgedFiles} expired cached files (${(result.freedBytes / (1024 * 1024)).toFixed(2)} MB freed).`);
    }
  } catch (e) {
    console.error('[DriveGram Cache Cleaner] Error during cache cleanup:', e);
  }
}

// Run 10s after startup, then every 2 minutes
setTimeout(purgeExpiredCacheRoutine, 10000);
setInterval(purgeExpiredCacheRoutine, 2 * 60 * 1000);

// ---------------- WEB SMART TV PLAYER ROUTE ----------------
app.get('/tv', (req, res) => {
  const rawIp = (req.headers['x-forwarded-for'] as string)?.split(',')[0].trim() || req.socket.remoteAddress || '';
  const userAgent = (req.headers['user-agent'] as string) || '';
  if (rawIp) {
    castService.registerConnectedClient(rawIp, userAgent);
  }

  const rawMediaUrl = (req.query.url as string) || (req.query.fileId && isValidSessionId(req.query.fileId) ? `/api/stream/${req.query.fileId}` : '');
  const mediaUrl = isSafeMediaOrRelativeUrl(rawMediaUrl);
  const title = String(req.query.title || 'DriveGram TV Player').slice(0, 120);
  const safeTitle = escapeHtml(title);
  const subUrl = isSafeMediaOrRelativeUrl(req.query.subUrl);
  const sessionId = isValidSessionId(req.query.session) ? req.query.session : 'default';
  const safeSessionIdHtml = escapeHtml(sessionId);

  res.setHeader('Content-Security-Policy', "default-src 'self' 'unsafe-inline' http: https: data: blob:; media-src * blob: data:; img-src * data: blob:;");
  res.setHeader('X-Content-Type-Options', 'nosniff');

  res.send(`<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${safeTitle} - DriveGram TV</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { background: #07090e; color: #fff; font-family: system-ui, -apple-system, sans-serif; display: flex; flex-direction: column; height: 100vh; overflow: hidden; user-select: none; }
    .header { position: absolute; top: 0; left: 0; right: 0; padding: 24px 36px; background: linear-gradient(to bottom, rgba(0,0,0,0.85), transparent); z-index: 20; display: flex; align-items: center; justify-content: space-between; transition: opacity 0.4s; }
    .header.hidden { opacity: 0; pointer-events: none; }
    .brand { display: flex; align-items: center; gap: 12px; }
    .brand-icon { width: 32px; height: 32px; background: linear-gradient(135deg, #0ea5e9, #38bdf8); border-radius: 8px; display: flex; align-items: center; justify-content: center; font-weight: 900; font-size: 16px; color: #fff; box-shadow: 0 0 15px rgba(56,189,248,0.5); }
    .title { font-size: 20px; font-weight: 700; color: #f8fafc; text-shadow: 0 2px 6px rgba(0,0,0,0.8); }
    .badge { font-size: 12px; font-weight: 600; background: rgba(56, 189, 248, 0.15); border: 1px solid rgba(56, 189, 248, 0.4); color: #38bdf8; padding: 5px 14px; border-radius: 20px; display: flex; align-items: center; gap: 6px; }
    .badge-dot { width: 8px; height: 8px; border-radius: 50%; background: #22c55e; box-shadow: 0 0 8px #22c55e; }
    .player-container { flex: 1; display: flex; align-items: center; justify-content: center; position: relative; background: #000; width: 100%; height: 100%; }
    video { width: 100%; height: 100%; object-fit: contain; outline: none; }
    ::cue { background: rgba(0, 0, 0, 0.75); color: #fff; font-size: 24px; font-family: system-ui, sans-serif; text-shadow: 0 2px 4px #000; border-radius: 4px; padding: 2px 8px; }
    .osd { position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%) scale(0.85); background: rgba(15, 23, 42, 0.88); border: 1px solid rgba(56, 189, 248, 0.3); border-radius: 24px; padding: 24px 36px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; z-index: 30; opacity: 0; pointer-events: none; transition: opacity 0.25s, transform 0.25s; box-shadow: 0 20px 50px rgba(0,0,0,0.8); }
    .osd.visible { opacity: 1; transform: translate(-50%, -50%) scale(1); }
    .osd-icon { font-size: 42px; color: #38bdf8; }
    .osd-text { font-size: 18px; font-weight: 700; color: #fff; }
    .standby { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; background: radial-gradient(circle at center, #0f172a 0%, #030712 100%); z-index: 15; text-align: center; padding: 32px; }
    .standby.hidden { display: none; }
    .standby-logo { width: 80px; height: 80px; background: linear-gradient(135deg, #0284c7, #38bdf8); border-radius: 24px; display: flex; align-items: center; justify-content: center; font-size: 38px; color: #fff; margin-bottom: 24px; box-shadow: 0 0 40px rgba(56,189,248,0.4); }
    .standby-title { font-size: 32px; font-weight: 800; color: #f8fafc; margin-bottom: 12px; }
    .standby-desc { font-size: 16px; color: #94a3b8; max-width: 540px; line-height: 1.6; margin-bottom: 28px; }
    .standby-badge { display: inline-flex; align-items: center; gap: 8px; background: rgba(56, 189, 248, 0.1); border: 1px solid rgba(56, 189, 248, 0.3); color: #38bdf8; padding: 8px 20px; border-radius: 30px; font-size: 14px; font-weight: 600; }
    .footer { position: absolute; bottom: 20px; left: 36px; right: 36px; display: flex; align-items: center; justify-content: space-between; color: rgba(255,255,255,0.5); font-size: 13px; z-index: 20; text-shadow: 0 1px 3px #000; transition: opacity 0.4s; }
    .footer.hidden { opacity: 0; pointer-events: none; }
  </style>
</head>
<body>
  <div class="header" id="tvHeader">
    <div class="brand">
      <div class="brand-icon">D</div>
      <div class="title" id="mediaTitle">${safeTitle}</div>
    </div>
    <div class="badge">
      <div class="badge-dot"></div>
      <span>DriveGram TV Player</span>
    </div>
  </div>

  <div class="player-container">
    <div class="standby ${mediaUrl ? 'hidden' : ''}" id="standbyScreen">
      <div class="standby-logo">📺</div>
      <h1 class="standby-title">DriveGram TV Player Pronto</h1>
      <p class="standby-desc">Abra o DriveGram no seu computador ou celular, escolha um vídeo e clique em <b>Transmitir</b> para assistir diretamente aqui.</p>
      <div class="standby-badge">
        <div class="badge-dot"></div>
        <span>Sessão: ${safeSessionIdHtml} (Conectado à Rede Local)</span>
      </div>
    </div>

    <video id="tvVideo" controls autoplay playsinline ${mediaUrl ? `src="${escapeHtml(mediaUrl)}"` : ''}>
      ${subUrl ? `<track src="${escapeHtml(subUrl)}" default label="Legenda" kind="subtitles" srclang="pt">` : ''}
    </video>

    <div class="osd" id="osd">
      <div class="osd-icon" id="osdIcon">▶</div>
      <div class="osd-text" id="osdText">Reproduzindo</div>
    </div>
  </div>

  <div class="footer" id="tvFooter">
    <span>Controle remoto da Smart TV: <b>OK/Espaço</b> para pausar • <b>Setas ◄ ►</b> para avançar ou voltar 10s</span>
    <span id="sessionTag">Sessão: ${safeSessionIdHtml}</span>
  </div>

  <script>
    const v = document.getElementById('tvVideo');
    const osd = document.getElementById('osd');
    const osdIcon = document.getElementById('osdIcon');
    const osdText = document.getElementById('osdText');
    const header = document.getElementById('tvHeader');
    const footer = document.getElementById('tvFooter');
    const standby = document.getElementById('standbyScreen');
    const titleEl = document.getElementById('mediaTitle');
    const sessionId = ${safeJsLiteral(sessionId)};

    let osdTimer = null;
    function showOsd(icon, text) {
      osdIcon.textContent = icon;
      osdText.textContent = text;
      osd.classList.add('visible');
      clearTimeout(osdTimer);
      osdTimer = setTimeout(() => osd.classList.remove('visible'), 1600);
    }

    let hideTimer = null;
    function showControls() {
      header.classList.remove('hidden');
      footer.classList.remove('hidden');
      clearTimeout(hideTimer);
      hideTimer = setTimeout(() => {
        if (!v.paused) {
          header.classList.add('hidden');
          footer.classList.add('hidden');
        }
      }, 4000);
    }
    window.addEventListener('mousemove', showControls);
    v.addEventListener('play', () => { showControls(); showOsd('▶', 'Reproduzindo'); });
    v.addEventListener('pause', () => { showControls(); showOsd('⏸', 'Pausado'); });

    // Keyboard & Remote Control Handler
    window.addEventListener('keydown', (e) => {
      showControls();
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        if (v.paused) v.play(); else v.pause();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        v.currentTime += 10;
        showOsd('⏩', '+10s');
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        v.currentTime = Math.max(0, v.currentTime - 10);
        showOsd('⏪', '-10s');
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        v.volume = Math.min(1, v.volume + 0.1);
        showOsd('🔊', Math.round(v.volume * 100) + '%');
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        v.volume = Math.max(0, v.volume - 0.1);
        showOsd('🔉', Math.round(v.volume * 100) + '%');
      }
    });

    // ---------------- SSE LIVE REMOTE COMMANDS FROM DRIVEGRAM ----------------
    try {
      const evtSource = new EventSource('/api/cast/session/' + encodeURIComponent(sessionId) + '/events');
      evtSource.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          if (data.type === 'command') {
            if (data.action === 'play') {
              v.play();
            } else if (data.action === 'pause') {
              v.pause();
            } else if (data.action === 'seek' && typeof data.time === 'number') {
              v.currentTime = data.time;
              showOsd('⏩', Math.round(data.time) + 's');
            } else if (data.action === 'forward') {
              v.currentTime += (data.offset || 10);
              showOsd('⏩', '+' + (data.offset || 10) + 's');
            } else if (data.action === 'rewind') {
              v.currentTime = Math.max(0, v.currentTime - (data.offset || 10));
              showOsd('⏪', '-' + (data.offset || 10) + 's');
            } else if (data.action === 'volume' && typeof data.volume === 'number') {
              v.volume = Math.max(0, Math.min(1, data.volume));
              showOsd('🔊', Math.round(v.volume * 100) + '%');
            } else if (data.action === 'load' && data.mediaUrl) {
              standby.classList.add('hidden');
              v.src = data.mediaUrl;
              if (data.title) titleEl.textContent = data.title;
              v.play().catch(() => {});
              showOsd('📺', data.title || 'Iniciando');
            } else if (data.action === 'stop') {
              v.pause();
              v.removeAttribute('src');
              standby.classList.remove('hidden');
              showOsd('⏹', 'Transmissão Parada');
            }
          }
        } catch (err) {}
      };
    } catch (e) {}

    // Periodic state reporting to DriveGram app
    setInterval(() => {
      if (v.src && !isNaN(v.duration)) {
        fetch('/api/cast/session/' + encodeURIComponent(sessionId) + '/state', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            currentTime: v.currentTime,
            duration: v.duration,
            isPlaying: !v.paused,
            volume: v.volume,
            title: titleEl.textContent
          })
        }).catch(() => {});
      }
    }, 1500);
  </script>
</body>
</html>`);
});

// ---------------- SCREEN MIRRORING RECEIVER ROUTE (WEBRTC) ----------------
app.get('/tv/mirror', (req, res) => {
  const rawIp = (req.headers['x-forwarded-for'] as string)?.split(',')[0].trim() || req.socket.remoteAddress || '';
  const userAgent = (req.headers['user-agent'] as string) || '';
  if (rawIp) {
    castService.registerConnectedClient(rawIp, userAgent);
  }

  const roomId = isValidSessionId(req.query.room) ? req.query.room : 'default';
  const safeRoomHtml = escapeHtml(roomId);
  res.setHeader('Content-Security-Policy', "default-src 'self' 'unsafe-inline' http: https: data: blob:; media-src * blob: data:;");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(`<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Espelhamento de Tela - DriveGram TV</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { background: #000; color: #fff; font-family: system-ui, -apple-system, sans-serif; display: flex; flex-direction: column; height: 100vh; overflow: hidden; }
    .header { position: absolute; top: 0; left: 0; right: 0; padding: 20px 30px; background: linear-gradient(to bottom, rgba(0,0,0,0.85), transparent); z-index: 20; display: flex; align-items: center; justify-content: space-between; }
    .badge { font-size: 13px; background: rgba(56, 189, 248, 0.2); border: 1px solid #38bdf8; color: #38bdf8; padding: 5px 14px; border-radius: 20px; display: flex; align-items: center; gap: 8px; }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: #22c55e; box-shadow: 0 0 10px #22c55e; }
    .container { flex: 1; display: flex; align-items: center; justify-content: center; position: relative; background: #000; width: 100%; height: 100%; }
    video { width: 100%; height: 100%; object-fit: contain; }
    .status-msg { position: absolute; font-size: 18px; color: #94a3b8; text-align: center; }
  </style>
</head>
<body>
  <div class="header">
    <div style="font-size: 20px; font-weight: bold; color: #38bdf8;">DriveGram Screen Mirror</div>
    <div class="badge"><div class="dot"></div><span>Espelhamento Ao Vivo (Sala: ${safeRoomHtml})</span></div>
  </div>
  <div class="container">
    <div class="status-msg" id="statusMsg">Aguardando início do espelhamento de tela no DriveGram...</div>
    <video id="mirrorVideo" autoplay playsinline></video>
  </div>
  <script>
    const videoEl = document.getElementById('mirrorVideo');
    const statusMsg = document.getElementById('statusMsg');
    const roomId = ${safeJsLiteral(roomId)};
    let pc = null;
    let lastTimestamp = 0;

    async function initReceiver() {
      pc = new RTCPeerConnection({
        iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
      });

      pc.ontrack = (event) => {
        statusMsg.style.display = 'none';
        videoEl.srcObject = event.streams[0];
      };

      pc.onicecandidate = (event) => {
        if (event.candidate) {
          fetch('/api/cast/mirror/signal', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ roomId, type: 'receiver-candidate', payload: event.candidate })
          }).catch(() => {});
        }
      };

      // Poll signals from sender
      setInterval(async () => {
        try {
          const res = await fetch('/api/cast/mirror/signal?roomId=' + encodeURIComponent(roomId) + '&since=' + lastTimestamp);
          if (res.ok) {
            const data = await res.json();
            if (data.timestamp) lastTimestamp = data.timestamp;
            for (const sig of data.signals) {
              if (sig.type === 'offer') {
                await pc.setRemoteDescription(new RTCSessionDescription(sig.payload));
                const answer = await pc.createAnswer();
                await pc.setLocalDescription(answer);
                await fetch('/api/cast/mirror/signal', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ roomId, type: 'answer', payload: answer })
                });
                statusMsg.textContent = 'Conectado! Recebendo transmissão da tela...';
              } else if (sig.type === 'sender-candidate' && sig.payload) {
                try {
                  await pc.addIceCandidate(new RTCIceCandidate(sig.payload));
                } catch (e) {}
              }
            }
          }
        } catch (e) {}
      }, 1000);
    }

    initReceiver();
  </script>
</body>
</html>`);
});

// ---------------- SERVIR FRONTEND ESTÁTICO (PRODUÇÃO / RENDER / ANDROID) ----------------
const candidateDirs = [
  process.env.DRIVEGRAM_STATIC_DIR,
  path.join(__dirname, 'public'),
  path.join(__dirname, 'dist'),
  path.join(__dirname, '..', 'dist'),
  path.join(__dirname, '..', 'public'),
  path.join(__dirname, '..', '..', 'dist'),
  path.join(__dirname, '..', '..', 'public'),
  path.join(__dirname, '..', '..', 'www'),
  path.join(process.cwd(), 'dist'),
  path.join(process.cwd(), 'public'),
  path.join(process.cwd(), 'www', 'nodejs-project', 'public'),
].filter(Boolean) as string[];

let STATIC_DIR: string | null = null;
for (const cand of candidateDirs) {
  if (fs.existsSync(cand) && fs.existsSync(path.join(cand, 'index.html'))) {
    STATIC_DIR = cand;
    break;
  }
}

if (STATIC_DIR) {
  console.log(`[DriveGram] Serving static frontend from: ${STATIC_DIR}`);
  app.use(express.static(STATIC_DIR));
  app.get('*', (req, res) => {
    if (!req.path.startsWith('/api')) {
      res.sendFile(path.join(STATIC_DIR!, 'index.html'));
    }
  });
} else {
  console.warn('[DriveGram] Warning: No static frontend index.html directory found.');
  app.get('/', (_req, res) => {
    res.status(503).send(`
      <!DOCTYPE html>
      <html>
        <head><title>DriveGram Desktop</title><meta charset="utf-8"/></head>
        <body style="background:#0f172a;color:#f8fafc;font-family:system-ui,-apple-system,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;">
          <div style="text-align:center;padding:32px;background:#1e293b;border-radius:16px;border:1px solid #334155;max-width:500px;box-shadow:0 10px 25px rgba(0,0,0,0.5);">
            <h2 style="margin-top:0;color:#38bdf8;">DriveGram Desktop</h2>
            <p style="font-size:14px;color:#cbd5e1;line-height:1.6;">O servidor backend foi inicializado, mas os arquivos do frontend estático estão sendo preparados.</p>
          </div>
        </body>
      </html>
    `);
  });
}

// Tratador global de erros (evita stack traces HTML do Express e garante códigos 400/413/500 limpos)
app.use((err: any, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (res.headersSent) return next(err);
  if (err?.type === 'entity.too.large' || err?.status === 413) {
    return res.status(413).json({ error: 'Payload excede o limite permitido.' });
  }
  if (err instanceof SyntaxError && 'body' in err) {
    return res.status(400).json({ error: 'JSON inválido na requisição.' });
  }
  console.error('[HTTP Error]', sanitizeErrorMessage(err?.message || String(err)));
  return res.status(500).json({ error: sanitizeErrorMessage(err?.message, 'Erro interno do servidor') });
});

const httpServer = app.listen(Number(PORT), '0.0.0.0', () => {
  console.log(`🚀 DriveGram server running on port ${PORT}`);
  console.log(`📁 Uploads dir: ${UPLOADS_DIR}`);
  if (STATIC_DIR) console.log(`🌐 Frontend: ${STATIC_DIR}`);

  // Rotina de Inicialização Ativa de Metadados (Desktop & Mobile)
  setTimeout(async () => {
    try {
      console.log('[DriveGram Startup] Verificando conexão e iniciando sincronização ativa de metadados...');
      const client = await telegramService.ensureClient();
      if (client && telegramService.getAuthState().isConnected) {
        const syncRes = await telegramService.performStartupMetadataSync();
        console.log('[DriveGram Startup] Resultado da sincronização de inicialização:', syncRes.message);
      } else {
        console.log('[DriveGram Startup] Telegram não conectado ainda. Sincronização de inicialização aguardando login.');
      }
    } catch (e: any) {
      console.warn('[DriveGram Startup] Erro na sincronização de inicialização:', e?.message || e);
    }
  }, 3500);
});

// Configura timeouts estendidos para permitir uploads de arquivos grandes (até 2GB) sem queda de conexão
httpServer.timeout = 1800000; // 30 minutos
httpServer.keepAliveTimeout = 65000;
httpServer.headersTimeout = 66000;
if ('requestTimeout' in httpServer) {
  (httpServer as any).requestTimeout = 1800000; // 30 minutos (Node 18+)
}

// Captura erros de bind (ex: porta em uso) diretamente no servidor HTTP
httpServer.on('error', (err: any) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\n[DriveGram] ERRO: A porta ${PORT} já está em uso!`);
    console.error(`[DriveGram] Feche o DriveGram anterior (Ctrl+C) ou rode o iniciar.bat novamente.\n`);
    process.exit(1);
  }
  throw err;
});


// Migração em massa desativada para proteger a memória heap e estabilidade do JSON
