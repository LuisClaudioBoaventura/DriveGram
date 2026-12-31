import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { compressManifest, decompressManifest } from './utils/manifestGzip.js';
import { TelegramClient, Api } from 'telegram';
import { LAYER } from 'telegram/tl/AllTLObjects.js';
import { NewMessage } from 'telegram/events/index.js';
import { EventEmitter } from 'events';
import { StringSession } from 'telegram/sessions/index.js';
import bigInt from 'big-integer';
import QRCode from 'qrcode';
import { TelegramAuthState, DriveGramSyncManifest, SavedAuditItem, SavedAuditResult, FileType, ManifestSyncProgress, ManifestSyncLog, ManifestSyncStatus } from '../src/types/index.js';
import { db, UPLOADS_DIR_DB } from './database.js';
import { buildCoversZip, extractCoversZip } from './coversStore.js';
import { getCorsHeadersForOrigin } from './utils/security.js';
import { StreamChunkCache } from './telegram/streamChunkCache.js';
import { FileLocationCache } from './telegram/fileLocationCache.js';
import type { ServerResponse } from 'http';
import { formatBytes } from '../src/utils/formatters.js';
import { computeManifestHash } from './utils/manifestHash.js';
import { getErrorMessage } from './utils/errors.js';

export const telegramEvents = new EventEmitter();

type LogLevelArg = Parameters<TelegramClient['setLogLevel']>[0];
type BigIntInput = string | number | bigint | bigInt.BigInteger;
type BigIntCallable = (val?: BigIntInput) => bigInt.BigInteger;

const toBigInt = (v: BigIntInput): bigInt.BigInteger => {
  const mod = bigInt as unknown as BigIntCallable | { default: BigIntCallable };
  const fn = typeof mod === 'function' ? mod : mod.default;
  return fn(v);
};

interface StartupSyncDetails {
  initial?: boolean;
  empty?: boolean;
  skipped?: boolean;
  messageId?: number;
  addedFiles?: number;
  addedFolders?: number;
  updated?: boolean;
  localHasNewerChanges?: boolean;
}

interface TelegramErrorLike {
  message?: string;
  errorMessage?: string;
  name?: string;
  seconds?: number;
  newDc?: number;
}

interface TelegramUserLike {
  phone?: string;
  username?: string;
  firstName?: string;
  id?: { toString: () => string };
}

interface TelegramDocumentAttrLike {
  fileName?: string;
  duration?: number;
}

interface TelegramDocumentLike {
  id: bigInt.BigInteger;
  accessHash: bigInt.BigInteger;
  fileReference: Buffer;
  size?: number | { toJSNumber?: () => number; toString: () => string };
  mimeType?: string;
  dcId?: number;
  attributes?: TelegramDocumentAttrLike[];
}

interface TelegramPhotoSizeLike {
  type?: string;
  size?: number;
  sizes?: number[];
}

interface TelegramPhotoLike {
  id: bigInt.BigInteger;
  accessHash: bigInt.BigInteger;
  fileReference: Buffer;
  dcId?: number;
  sizes?: TelegramPhotoSizeLike[];
}

interface TelegramMediaLike {
  className?: string;
  document?: TelegramDocumentLike;
  photo?: TelegramPhotoLike;
  id?: bigInt.BigInteger;
  accessHash?: bigInt.BigInteger;
  fileReference?: Buffer;
  size?: number | { toJSNumber?: () => number; toString: () => string };
  dcId?: number;
  sizes?: TelegramPhotoSizeLike[];
}

interface TelegramDcOptionLike {
  id: number;
  ipv6?: boolean;
  mediaOnly?: boolean;
  cdn?: boolean;
  tcpoOnly?: boolean;
  ipAddress: string;
  port?: number;
}

interface TelegramSenderLike {
  isConnected?: () => boolean;
  disconnect?: () => Promise<void> | void;
  _pendingState?: { size?: number };
  dcId?: number;
  connect?: (connection: unknown, isReconnect: boolean) => Promise<void>;
  send?: (request: unknown) => Promise<unknown>;
}

type TelegramSenderConstructor = new (authKey: unknown, options: Record<string, unknown>) => TelegramSenderLike;
type TelegramConnectionConstructor = new (options: Record<string, unknown>) => unknown;

interface TelegramClientInternals {
  __drivegramSendersPatched?: boolean;
  getDC?: (dcId: number, downloadDC?: boolean, web?: boolean) => Promise<{ id: number; ipAddress: string; port: number }>;
  _borrowExportedSender?: (dcId: number, shouldReconnect?: boolean, existingSender?: TelegramSenderLike) => Promise<TelegramSenderLike>;
  getSender?: (dcId?: number) => Promise<TelegramSenderLike>;
  session?: {
    dcId?: number;
    serverAddress?: string;
    port?: number;
    getAuthKey?: (dcId?: number) => unknown;
  };
  _config?: { dcOptions?: TelegramDcOptionLike[] };
  _useIPV6?: boolean;
  _sender?: TelegramSenderLike & { constructor?: TelegramSenderConstructor };
  _exportedSenderReleaseTimeouts?: Map<number, NodeJS.Timeout>;
  _exportedSenderPromises?: Map<number, unknown>;
  _connection?: TelegramConnectionConstructor;
  _log?: unknown;
  _proxy?: unknown;
  testServers?: unknown;
  networkSocket?: unknown;
  _initRequest?: unknown;
  signInUser?: (
    apiCredentials: { apiId: number; apiHash: string },
    authParams: Record<string, unknown>
  ) => Promise<unknown>;
  downloadMedia?: (message: unknown, params?: { outputFile?: string }) => Promise<Buffer | string | undefined>;
  downloadFile?: (fileLocation: Api.TypeInputFileLocation, params: Record<string, unknown>) => Promise<unknown>;
  iterDownload?: (params: Record<string, unknown>) => AsyncIterable<Buffer>;
}

interface TelegramNewMessageEventLike {
  message?: {
    id: number;
    message?: string;
    media?: TelegramMediaLike;
  };
}

interface TelegramUploadClientLike {
  invokeWithSender: (request: unknown, sender: TelegramSenderLike) => Promise<{ bytes?: Buffer }>;
  invoke: (request: unknown) => Promise<{ bytes?: Buffer }>;
}

type StreamResponseLike = ServerResponse;

function asTelegramError(err: unknown): TelegramErrorLike {
  return err && typeof err === 'object' ? (err as TelegramErrorLike) : {};
}

function toJsNumber(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (value && typeof value === 'object') {
    const obj = value as { toJSNumber?: () => number; toString?: () => string };
    if (typeof obj.toJSNumber === 'function') return obj.toJSNumber();
    if (typeof obj.toString === 'function') return Number(obj.toString() || 0);
  }
  return Number(value || 0);
}

function unrefTimer(timer: NodeJS.Timeout): void {
  if (typeof timer.unref === 'function') {
    timer.unref();
  }
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = process.env.DRIVEGRAM_DATA_DIR || process.env.DATA_DIR || path.join(__dirname, '..', 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

// Default public credentials for Telegram Desktop/Web if user doesn't specify
const DEFAULT_API_ID = process.env.TELEGRAM_API_ID ? parseInt(process.env.TELEGRAM_API_ID, 10) : 2040;
const DEFAULT_API_HASH = process.env.TELEGRAM_API_HASH || 'b18441a1ff607e10a989891a5462e627';

class TelegramService {
  private client: TelegramClient | null = null;
  private authClient: TelegramClient | null = null;
  private apiId: number = DEFAULT_API_ID;
  private apiHash: string = DEFAULT_API_HASH;
  private stringSession: StringSession = new StringSession('');
  private authState: TelegramAuthState = {
    isConnected: false,
    savedMessagesChatId: 'me',
    totalSavedFiles: 0,
    storageUsedBytes: 0
  };
  private manifestSyncProgress: ManifestSyncProgress = {
    status: 'idle',
    phase: 'Manifesto JSON pronto para sincronização',
    progress: 100,
    logs: []
  };
  private phoneCodeHash: string = '';
  private currentPhone: string = '';

  // QR Code State
  private qrTokenUrl: string = '';
  private qrDataUrl: string = '';
  private qrStatus: 'idle' | 'waiting_scan' | 'scanned' | 'confirmed' | 'error' = 'idle';
  private qrError: string = '';

  // Startup Sync & Cloud Protection Lock
  private isInitialSyncCompleted: boolean = false;
  private activeStartupSyncPromise: Promise<{ success: boolean; message: string; details?: StartupSyncDetails }> | null = null;
  private isSyncingMetadata: boolean = false;
  private isSyncingCovers: boolean = false;
  private activeRestoreCoversPromise: Promise<{ success: boolean; extractedCount: number; message: string }> | null = null;
  private hasPendingSyncRequest: boolean = false;
  private lastSentMetadataMessageId: number | null = null;
  private lastUploadedManifestHash: string | null = null;
  private lastCloudUploadAt: number = 0;
  private pendingCooldownTimer: NodeJS.Timeout | null = null;
  private isUploadingFile: boolean = false;
  private uploadMutex: Promise<unknown> = Promise.resolve();
  private activeUploadCount: number = 0;
  private isRealtimeListenerActive: boolean = false;
  private uploadSenderPool: TelegramSenderLike[] = [];
  private uploadPoolRoundRobin: number = 0;
  private uploadPoolIdleTimer: NodeJS.Timeout | null = null;
  private ensureClientPromise: Promise<TelegramClient | null> | null = null;
  private initClientPromise: Promise<boolean> | null = null;
  private ensurePoolPromise: Promise<number> | null = null;

  // ---- FileLocation Cache ----
  // Avoids calling getMessages() on every Range HTTP request (a major cause of buffering).
  // Each Range request from the browser would previously do 1 getMessages RTT (~200-500ms).
  // Cache TTL: 30 minutes. Invalidated on FILEREF errors or explicit eviction.
  private static readonly FILE_LOCATION_CACHE_TTL_MS = 30 * 60 * 1000;
  private static readonly MAX_CACHED_FILE_LOCATIONS = 500;
  private fileLocationCache = new FileLocationCache(
    TelegramService.MAX_CACHED_FILE_LOCATIONS,
    TelegramService.FILE_LOCATION_CACHE_TTL_MS
  );

  // ---- In-Memory Stream Chunk Cache (LRU) & Prefetch Pipeline ----
  // Keeps recent video chunks in memory to instantly serve browser range probes,
  // audio/video headers (moov/ftyp), short seeks and pause/resume without Telegram MTProto round-trips.
  public static readonly STREAM_CHUNK_SIZE = 512 * 1024; // 512 KB per MTProto chunk
  private static readonly MAX_CACHED_STREAM_CHUNKS = 160; // 160 * 512 KB = ~80 MB RAM max
  private static readonly STREAM_PREFETCH_AHEAD = 2; // Prefetch 2 chunks ahead (1 MB read-ahead)
  private static readonly STREAM_CHUNK_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes

  private streamChunkCache = new StreamChunkCache(
    TelegramService.MAX_CACHED_STREAM_CHUNKS,
    TelegramService.STREAM_CHUNK_CACHE_TTL_MS
  );

  public getCachedFileLocation(messageId: number) {
    return this.fileLocationCache.get(messageId);
  }

  public evictFileLocationCache(messageId: number): void {
    this.fileLocationCache.delete(messageId);
    this.evictStreamChunkCacheForMessage(messageId);
  }

  private getStreamChunkCacheKey(messageId: number, offset: number): string {
    return StreamChunkCache.key(messageId, offset);
  }

  public evictStreamChunkCacheForMessage(messageId: number): void {
    this.streamChunkCache.evictMessage(messageId);
  }

  /**
   * Fetches a single 512KB chunk with LRU cache and in-flight request deduplication.
   */
  private async fetchSingleStreamChunk(
    client: TelegramUploadClientLike,
    api: typeof Api,
    fileLocation: Api.TypeInputFileLocation,
    messageId: number,
    offset: number,
    sender: TelegramSenderLike | undefined,
    dcId: number | undefined
  ): Promise<Buffer | null> {
    const key = this.getStreamChunkCacheKey(messageId, offset);

    // 1. Memory LRU Cache Hit
    const cached = this.streamChunkCache.get(key);
    if (cached) return cached;

    // 2. In-flight request deduplication (reuse promise if already being fetched)
    const inFlight = this.streamChunkCache.getInFlight(key);
    if (inFlight) return inFlight;

    // 3. Initiate new fetch
    const epochAtStart = this.streamChunkCache.getEpoch(messageId);
    let fetchPromise: Promise<Buffer | null> | null = null;
    fetchPromise = (async () => {
      try {
        const req = new api.upload.GetFile({
          precise: true,
          location: fileLocation,
          offset: toBigInt(offset),
          limit: TelegramService.STREAM_CHUNK_SIZE,
        });

        const result = sender
          ? await client.invokeWithSender(req, sender)
          : await client.invoke(req);

        if (!result || !result.bytes || result.bytes.length === 0) {
          return null; // EOF
        }

        const chunkBuf: Buffer = result.bytes;
        // Só grava no cache se não houve evicção durante o download
        this.streamChunkCache.set(key, chunkBuf, messageId, epochAtStart);
        return chunkBuf;
      } catch (err: unknown) {
        const tgErr = asTelegramError(err);
        if (tgErr.errorMessage === 'FILEREF_UPGRADE_NEEDED' || tgErr.name === 'FileMigrateError') {
          this.evictFileLocationCache(messageId);
        }
        throw err;
      } finally {
        if (fetchPromise) {
          this.streamChunkCache.clearInFlight(key, fetchPromise);
        }
      }
    })();

    this.streamChunkCache.setInFlight(key, fetchPromise);
    return fetchPromise;
  }

  public isInitialSyncDone(): boolean {
    return this.isInitialSyncCompleted;
  }

  public isConnected(): boolean {
    return this.authState.isConnected && this.client !== null;
  }

  public async sendSavedMessage(text: string): Promise<boolean> {
    if (!this.isConnected() || !this.client) return false;
    try {
      await this.client.sendMessage('me', { message: text });
      return true;
    } catch (e) {
      return false;
    }
  }

  constructor() {
    // Check if session was previously stored
    const settings = db.getData().settings;
    if (settings.telegramSession) {
      this.apiId = settings.telegramApiId ? parseInt(settings.telegramApiId, 10) : DEFAULT_API_ID;
      this.apiHash = settings.telegramApiHash || DEFAULT_API_HASH;
      this.stringSession = new StringSession(settings.telegramSession);
      this.initClientPromise = this.initClient()
        .catch(err => {
          console.warn('Could not auto-restore Telegram session:', err.message);
          return false;
        })
        .finally(() => {
          this.initClientPromise = null;
        });
    }
  }

  public async ensureClient(): Promise<TelegramClient | null> {
    if (this.ensureClientPromise) {
      return this.ensureClientPromise;
    }
    this.ensureClientPromise = this.ensureClientInternal().finally(() => {
      this.ensureClientPromise = null;
    });
    return this.ensureClientPromise;
  }

  private async ensureClientInternal(): Promise<TelegramClient | null> {
    if (this.initClientPromise) {
      await this.initClientPromise.catch(() => {});
    }

    const settings = db.getData().settings;
    if (!settings.telegramSession) {
      this.authState.isConnected = false;
      return null;
    }

    // If client exists and is connected
    if (this.client && this.client.connected) {
      this.patchClientSenders(this.client);
      this.setupRealtimeListener(this.client);
      return this.client;
    }

    // If client exists but disconnected, try connecting
    const previousClient = this.client;
    if (previousClient) {
      try {
        this.patchClientSenders(previousClient);
        await previousClient.connect();
        if (await previousClient.isUserAuthorized()) {
          this.authState.isConnected = true;
          this.setupRealtimeListener(previousClient);
          return previousClient;
        }
      } catch (err: unknown) {
        console.warn('[DriveGram Telegram] Existing client reconnect failed, creating fresh instance...', getErrorMessage(err));
      }
    }

    // Recreate client from stored session (only disconnect previousClient after replacement succeeds)
    try {
      this.apiId = settings.telegramApiId ? parseInt(settings.telegramApiId, 10) : DEFAULT_API_ID;
      this.apiHash = settings.telegramApiHash || DEFAULT_API_HASH;
      this.stringSession = new StringSession(settings.telegramSession);
      const nextClient = new TelegramClient(this.stringSession, this.apiId, this.apiHash, {
        connectionRetries: 5,
        useWSS: true,
      });
      nextClient.setLogLevel('none' as LogLevelArg);
      nextClient.onError = async (err: unknown) => {
        const msg = getErrorMessage(err, '');
        if (msg === 'TIMEOUT' || msg.includes('TIMEOUT')) return;
        console.warn('[DriveGram Telegram Client]', msg || err);
      };
      this.patchClientSenders(nextClient);
      await nextClient.connect();
      const isAuth = await nextClient.isUserAuthorized();
      if (isAuth) {
        this.client = nextClient;
        this.isRealtimeListenerActive = false;
        if (previousClient && previousClient !== nextClient) {
          previousClient.disconnect().catch(() => {});
        }
        const me = (await nextClient.getMe()) as TelegramUserLike;
        this.authState = {
          isConnected: true,
          phone: me.phone,
          username: me.username,
          firstName: me.firstName,
          userId: me.id ? me.id.toString() : 'me',
          savedMessagesChatId: 'me',
          lastSyncDate: new Date().toISOString(),
          totalSavedFiles: db.getAllFiles().length,
          storageUsedBytes: db.getAllFiles().reduce((acc, f) => acc + (f.size || 0), 0)
        };
        this.setupRealtimeListener(nextClient);
        return nextClient;
      } else {
        console.warn('[DriveGram Telegram] Session is not authorized.');
        await nextClient.disconnect().catch(() => {});
        this.authState.isConnected = false;
        return null;
      }
    } catch (err: unknown) {
      console.error('[DriveGram Telegram] Failed to connect Telegram client:', getErrorMessage(err));
      this.authState.isConnected = false;
      return null;
    }
  }

  /**
   * Corrige dois comportamentos críticos do GramJS (telegram@2.26.x) que travavam uploads no Windows/Desktop:
   * 1. Para o mesmo DC da sessão principal (dcId === session.dcId), reutiliza diretamente o `_sender`
   *    principal já conectado e autenticado (evitando abrir um segundo socket não inicializado para IPs
   *    secundários mediaOnly que causavam ETIMEDOUT e deadlock em `c.sendFile`).
   * 2. Para DCs externos, substitui o timer de 30s do `_borrowExportedSender` (que chamava `sender._reconnect()`
   *    sem `await` gerando o loop infinito "sender already has some hanging states. reconnecting") por
   *    um gerenciamento seguro de ociosidade que não derruba conexões com transferências ativas.
   */
  private patchClientSenders(client: TelegramClient | null) {
    const internalClient = client as unknown as TelegramClientInternals | null;
    if (!internalClient || internalClient.__drivegramSendersPatched) return;
    internalClient.__drivegramSendersPatched = true;

    const origGetDC = typeof internalClient.getDC === 'function' ? internalClient.getDC.bind(internalClient) : null;
    if (origGetDC) {
      internalClient.getDC = async (dcId: number, downloadDC = false, web = false) => {
        if (dcId === internalClient.session?.dcId && internalClient.session?.serverAddress) {
          return {
            id: dcId,
            ipAddress: internalClient.session.serverAddress,
            port: internalClient.session.port || 443,
          };
        }
        if (internalClient._config?.dcOptions) {
          const preferred = internalClient._config.dcOptions.find(
            (dc: TelegramDcOptionLike) =>
              dc.id === dcId &&
              Boolean(dc.ipv6) === Boolean(internalClient._useIPV6) &&
              !dc.mediaOnly &&
              !dc.cdn &&
              !dc.tcpoOnly
          );
          if (preferred) {
            return {
              id: preferred.id,
              ipAddress: preferred.ipAddress,
              port: 443,
            };
          }
        }
        return await origGetDC(dcId, downloadDC, web);
      };
    }

    const origBorrow = typeof internalClient._borrowExportedSender === 'function'
      ? internalClient._borrowExportedSender.bind(internalClient)
      : null;

    if (origBorrow) {
      internalClient._borrowExportedSender = async (dcId: number, shouldReconnect?: boolean, existingSender?: TelegramSenderLike) => {
        if (!dcId || dcId === internalClient.session?.dcId) {
          const connectedPool = this.uploadSenderPool.filter((s) => s && typeof s.isConnected === 'function' && s.isConnected());
          if (connectedPool.length > 0) {
            const picked = connectedPool[this.uploadPoolRoundRobin % connectedPool.length];
            this.uploadPoolRoundRobin++;
            return picked;
          }
          if (internalClient._sender && internalClient._sender.isConnected?.()) {
            return internalClient._sender;
          }
        }

        const sender = await origBorrow(dcId, shouldReconnect, existingSender);
        const releaseMap = internalClient._exportedSenderReleaseTimeouts;
        if (releaseMap && releaseMap.has(dcId)) {
          clearTimeout(releaseMap.get(dcId));
          releaseMap.delete(dcId);
        }

        const scheduleSafeRelease = () => {
          if (!releaseMap) return;
          if (releaseMap.has(dcId)) {
            clearTimeout(releaseMap.get(dcId));
          }
          const timer = setTimeout(() => {
            releaseMap.delete(dcId);
            const pendingCount = sender?._pendingState?.size || 0;
            if (this.isUploadingFile || this.inFlightDownloads.size > 0 || pendingCount > 0) {
              scheduleSafeRelease();
              return;
            }
            try {
              sender?.disconnect?.();
            } catch (_) {}
            try {
              internalClient._exportedSenderPromises?.delete?.(dcId);
            } catch (_) {}
          }, 5 * 60 * 1000);
          unrefTimer(timer);
          releaseMap.set(dcId, timer);
        };

        scheduleSafeRelease();
        return sender;
      };
    }

    const origGetSender = typeof internalClient.getSender === 'function' ? internalClient.getSender.bind(internalClient) : null;
    if (origGetSender) {
      internalClient.getSender = async (dcId?: number) => {
        if (!dcId || dcId === internalClient.session?.dcId) {
          const connectedPool = this.uploadSenderPool.filter((s) => s && typeof s.isConnected === 'function' && s.isConnected());
          if (connectedPool.length > 0) {
            const picked = connectedPool[this.uploadPoolRoundRobin % connectedPool.length];
            this.uploadPoolRoundRobin++;
            return picked;
          }
          if (internalClient._sender && internalClient._sender.isConnected?.()) {
            return internalClient._sender;
          }
        }
        return await origGetSender(dcId);
      };
    }
  }

  /**
   * Cria e mantém um pool de conexões MTProtoSender dedicadas e autenticadas no DC principal
   * para uploads paralelos de múltiplos workers sem sobrecarregar ou bloquear o `_sender` principal.
   */
  private async ensureUploadSenderPool(client: TelegramClient, desiredCount: number): Promise<number> {
    if (this.ensurePoolPromise) {
      return this.ensurePoolPromise;
    }
    this.ensurePoolPromise = this.ensureUploadSenderPoolInternal(client, desiredCount).finally(() => {
      this.ensurePoolPromise = null;
    });
    return this.ensurePoolPromise;
  }

  private async ensureUploadSenderPoolInternal(client: TelegramClient, desiredCount: number): Promise<number> {
    if (this.uploadPoolIdleTimer) {
      clearTimeout(this.uploadPoolIdleTimer);
      this.uploadPoolIdleTimer = null;
    }

    const internalClient = client as unknown as TelegramClientInternals | null;
    if (!internalClient || !internalClient._sender || !internalClient.session?.serverAddress) {
      return 1;
    }

    // Filtra apenas conexões do pool que continuam ativas e desconecta as mortas
    const alive: TelegramSenderLike[] = [];
    for (const s of this.uploadSenderPool) {
      if (s && typeof s.isConnected === 'function' && s.isConnected()) {
        alive.push(s);
      } else {
        try { s?.disconnect?.(); } catch (_) {}
      }
    }
    this.uploadSenderPool = alive;

    const needed = Math.max(0, desiredCount - this.uploadSenderPool.length);
    if (needed > 0) {
      const SenderClass = internalClient._sender.constructor;
      const ConnectionClass = internalClient._connection;
      const dcId = internalClient.session.dcId;
      const authKey = internalClient.session.getAuthKey?.(dcId);

      if (SenderClass && ConnectionClass && authKey) {
        const created = await Promise.all(
          Array.from({ length: needed }, async () => {
            try {
              const sender = new SenderClass(authKey, {
                logger: internalClient._log,
                dcId,
                retries: 3,
                delay: 1000,
                autoReconnect: true,
                isMainSender: false,
                client: internalClient,
              });
              await sender.connect?.(
                new ConnectionClass({
                  ip: internalClient.session?.serverAddress,
                  port: internalClient.session?.port || 443,
                  dcId,
                  loggers: internalClient._log,
                  proxy: internalClient._proxy,
                  testServers: internalClient.testServers,
                  socket: internalClient.networkSocket,
                }),
                false
              );
              await sender.send?.(
                new Api.InvokeWithLayer({
                  layer: LAYER,
                  query: internalClient._initRequest as Api.TypeJSONValue,
                })
              );
              return sender;
            } catch (err: unknown) {
              console.warn('[DriveGram Upload Pool] Falha ao criar socket auxiliar de upload:', getErrorMessage(err));
              return null;
            }
          })
        );
        for (const s of created) {
          if (s && s.isConnected?.()) {
            this.uploadSenderPool.push(s);
          }
        }
      }
    }

    return Math.max(1, this.uploadSenderPool.length);
  }

  private scheduleUploadPoolRelease(delayMs: number = 60 * 1000) {
    if (this.uploadPoolIdleTimer) {
      clearTimeout(this.uploadPoolIdleTimer);
    }
    this.uploadPoolIdleTimer = setTimeout(() => {
      this.uploadPoolIdleTimer = null;
      if (this.isUploadingFile || this.activeUploadCount > 0) {
        this.scheduleUploadPoolRelease(delayMs);
        return;
      }
      this.destroyUploadSenderPool().catch(() => {});
    }, delayMs);
    unrefTimer(this.uploadPoolIdleTimer);
  }

  private async destroyUploadSenderPool(): Promise<void> {
    if (this.uploadPoolIdleTimer) {
      clearTimeout(this.uploadPoolIdleTimer);
      this.uploadPoolIdleTimer = null;
    }
    const currentPool = this.uploadSenderPool.splice(0, this.uploadSenderPool.length);
    await Promise.all(
      currentPool.map(async (s) => {
        try {
          await s?.disconnect?.();
        } catch (_) {}
      })
    );
  }

  private setupRealtimeListener(client: TelegramClient) {
    if (this.isRealtimeListenerActive) return;

    try {
      client.addEventHandler(async (event: TelegramNewMessageEventLike) => {
        try {
          const msg = event?.message;
          if (!msg) return;

          const caption = msg.message || '';
          const isMetadataSync = caption.includes('#drivegram_metadata_sync') ||
            (msg.media?.document?.attributes?.some((a: TelegramDocumentAttrLike) =>
              a.fileName === 'drivegram_metadata.json' || a.fileName === 'drivegram_metadata.json.gz'
            ));

          if (!isMetadataSync) return;

          // Se o processo está ativamente enviando metadados neste instante, o evento é eco do próprio envio
          if (this.isSyncingMetadata) {
            return;
          }

          // Se for a mensagem de metadados que este próprio processo acabou de enviar, ignorar
          const currentSettings = db.getData().settings;
          if (
            (this.lastSentMetadataMessageId && msg.id === this.lastSentMetadataMessageId) ||
            (currentSettings.lastMetadataMessageId && msg.id === currentSettings.lastMetadataMessageId)
          ) {
            return;
          }

          console.log(`[DriveGram Real-Time Push] Nova atualização de metadados detectada nas Mensagens Salvas (Msg ID: ${msg.id}). Reconciliando...`);
          const remoteManifest = await this.downloadManifestFromMessage(msg.id);
          if (!remoteManifest) return;

          // Se o manifesto remoto for estruturalmente idêntico ao último enviado, ignorar eco do Telegram
          const remoteHash = computeManifestHash(remoteManifest);
          if (this.lastUploadedManifestHash && remoteHash === this.lastUploadedManifestHash) {
            this.lastSentMetadataMessageId = msg.id;
            return;
          }

          const reconcileRes = db.reconcileManifest(remoteManifest);
          db.updateSettings({ lastMetadataMessageId: msg.id }, true);
          this.isInitialSyncCompleted = true;
          console.log(`[DriveGram Real-Time Push] Reconciliação em tempo real concluída (+${reconcileRes.addedFiles} arquivos, +${reconcileRes.addedFolders} pastas).`);

          telegramEvents.emit('metadata-updated', {
            source: 'telegram-push',
            messageId: msg.id,
            reconcileResult: reconcileRes,
            timestamp: new Date().toISOString()
          });
        } catch (err: unknown) {
          console.warn('[DriveGram Real-Time Push] Erro ao processar evento de metadados:', getErrorMessage(err));
        }
      }, new NewMessage({ chats: ['me'] }));

      this.isRealtimeListenerActive = true;
      console.log('[DriveGram Real-Time Push] Escuta de eventos em tempo real ativada nas Mensagens Salvas.');
    } catch (listenerErr: unknown) {
      console.warn('[DriveGram Real-Time Push] Falha ao registrar escuta de eventos:', getErrorMessage(listenerErr));
    }
  }

  private async initClient(): Promise<boolean> {
    try {
      if (!this.apiId || !this.apiHash) return false;
      this.client = new TelegramClient(this.stringSession, this.apiId, this.apiHash, {
        connectionRetries: 5,
        useWSS: true,
      });
      this.client.setLogLevel('none' as LogLevelArg);
      this.client.onError = async (err: unknown) => {
        const msg = getErrorMessage(err, '');
        if (msg === 'TIMEOUT' || msg.includes('TIMEOUT')) return;
        console.warn('[DriveGram Telegram Client]', msg || err);
      };
      this.patchClientSenders(this.client);
      await this.client.connect();
      
      const isAuth = await this.client.isUserAuthorized();
      if (isAuth) {
        const me = (await this.client.getMe()) as TelegramUserLike;
        this.authState = {
          isConnected: true,
          phone: me.phone,
          username: me.username,
          firstName: me.firstName,
          userId: me.id ? me.id.toString() : 'me',
          savedMessagesChatId: 'me',
          lastSyncDate: new Date().toISOString(),
          totalSavedFiles: db.getAllFiles().length,
          storageUsedBytes: db.getAllFiles().reduce((acc, f) => acc + (f.size || 0), 0)
        };

        this.setupRealtimeListener(this.client);

        // Sincronizar metadados ativos com a nuvem do Telegram (e restaurar capas ausentes se houver)
        this.performStartupMetadataSync()
          .then(() => {
            if (db.getMissingLocalCoverFiles().length > 0) {
              return this.restoreCoversZipFromTelegram();
            }
          })
          .catch((e) => {
            console.warn('[DriveGram] Startup sync error:', e?.message || e);
          });

        return true;
      }
      return false;
    } catch (e: unknown) {
      console.error('Telegram client init error:', e);
      return false;
    }
  }

  public getManifestSyncProgress(): ManifestSyncProgress {
    if (!this.manifestSyncProgress.lastSyncResult) {
      const settings = db.getData().settings;
      const allFiles = db.getAllFiles();
      const allFolders = db.getAllFolders();
      const manifestJson = JSON.stringify(db.exportManifest());
      this.manifestSyncProgress.lastSyncResult = {
        timestamp: settings.lastSyncDate || new Date().toISOString(),
        message: 'Manifesto JSON local pronto.',
        messageId: settings.lastMetadataMessageId,
        fileCount: allFiles.length,
        folderCount: allFolders.length,
        manifestSizeBytes: Buffer.byteLength(manifestJson)
      };
    }
    return { ...this.manifestSyncProgress };
  }

  public updateManifestProgress(partial: Partial<ManifestSyncProgress>, logMsg?: string) {
    const logs = [...(this.manifestSyncProgress.logs || [])];
    if (logMsg) {
      const now = new Date();
      const timeStr = now.toLocaleTimeString('pt-BR');
      let type: 'info' | 'success' | 'warn' | 'error' = 'info';
      if (partial.status === 'completed' || partial.status === 'idle') type = 'success';
      if (partial.status === 'error') type = 'error';
      logs.push({
        timestamp: timeStr,
        message: logMsg,
        type
      });
      if (logs.length > 50) logs.shift();
    }

    this.manifestSyncProgress = {
      ...this.manifestSyncProgress,
      ...partial,
      logs
    };

    telegramEvents.emit('manifest-progress', this.manifestSyncProgress);
  }

  public getAuthState(): TelegramAuthState {
    const totalFiles = db.getAllFiles();
    const uploadsDir = path.join(path.dirname(__filename), '..', 'uploads');
    return {
      ...this.authState,
      totalSavedFiles: totalFiles.length,
      storageUsedBytes: totalFiles.reduce((acc, f) => acc + (f.size || 0), 0),
      streamingMode: db.getStreamingMode(),
      cacheDuration: db.getCacheDuration(),
      localCacheSizeBytes: db.getLocalCacheSizeBytes(uploadsDir),
      metadataRetentionCount: db.getMetadataRetentionCount(),
      manifestSyncProgress: this.getManifestSyncProgress(),
      language: db.getLanguage()
    };
  }

  // ---------------- QR CODE LOGIN ----------------
  public async startQrLogin(customApiId?: number, customApiHash?: string, password?: string): Promise<{ success: boolean; qrDataUrl?: string; qrLink?: string; message?: string }> {
    try {
      const loginApiId = customApiId || this.apiId || DEFAULT_API_ID;
      const loginApiHash = customApiHash || this.apiHash || DEFAULT_API_HASH;
      this.qrStatus = 'waiting_scan';
      this.qrError = '';

      if (this.authClient) {
        try { await this.authClient.disconnect(); } catch (_) {}
      }

      const tempSession = new StringSession('');
      this.authClient = new TelegramClient(tempSession, loginApiId, loginApiHash, {
        connectionRetries: 5,
        useWSS: true,
      });
      this.authClient.setLogLevel('none' as LogLevelArg);
      this.authClient.onError = async (err: unknown) => {
        const msg = getErrorMessage(err, String(err || ''));
        if (msg === 'TIMEOUT' || msg.includes('TIMEOUT') || msg.includes('AUTH_KEY_UNREGISTERED')) return;
        console.warn('[DriveGram Telegram QR Auth]', msg);
      };
      await this.authClient.connect();

      // Launch signInUserWithQrCode in background promise
      const qrPromise = new Promise<{ success: boolean; qrDataUrl: string; qrLink: string }>((resolve, reject) => {
        this.authClient!.signInUserWithQrCode(
          {
            apiId: loginApiId,
            apiHash: loginApiHash,
          },
          {
            qrCode: async (code) => {
              const base64Url = Buffer.from(code.token).toString('base64url');
              const tgUrl = `tg://login?token=${base64Url}`;
              this.qrTokenUrl = tgUrl;

              // Generate QR Code PNG Base64 Data URL
              const qrImage = await QRCode.toDataURL(tgUrl, {
                width: 300,
                margin: 2,
                color: {
                  dark: '#1e1f20',
                  light: '#ffffff'
                }
              });

              this.qrDataUrl = qrImage;
              resolve({
                success: true,
                qrDataUrl: qrImage,
                qrLink: tgUrl
              });
            },
            password: async () => password || '',
            onError: (err) => {
              console.error('QR Login error:', err);
              this.qrStatus = 'error';
              this.qrError = err.message;
              reject(err);
            }
          }
        ).then(async (_user: unknown) => {
          this.qrStatus = 'confirmed';
          const sessionString = this.authClient!.session.save() as unknown as string;
          const me = (await this.authClient!.getMe()) as TelegramUserLike;

          db.updateSettings({
            telegramApiId: loginApiId.toString(),
            telegramApiHash: loginApiHash,
            telegramSession: sessionString
          });

          this.client = this.authClient;
          this.authClient = null;
          this.patchClientSenders(this.client);
          this.stringSession = new StringSession(sessionString);
          this.apiId = loginApiId;
          this.apiHash = loginApiHash;

          this.authState = {
            isConnected: true,
            phone: me.phone,
            username: me.username,
            firstName: me.firstName,
            userId: me.id ? me.id.toString() : 'me',
            savedMessagesChatId: 'me',
            lastSyncDate: new Date().toISOString()
          };

          // Baixar o manifesto de metadados mais recente da nuvem imediatamente após login por QR Code
          this.performStartupMetadataSync().catch((e) => {
            console.warn('[DriveGram] Auto-sync on QR login error:', e?.message || e);
          });
        }).catch(async (err) => {
          this.qrStatus = 'error';
          this.qrError = err.message;
          if (this.authClient) {
            try { await this.authClient.disconnect(); } catch (_) {}
            this.authClient = null;
          }
        });
      });

      const initialQr = await qrPromise;
      return initialQr;
    } catch (e: unknown) {
      const msg = getErrorMessage(e, 'Erro ao inicializar QR Code');
      this.qrStatus = 'error';
      this.qrError = msg;
      return { success: false, message: msg };
    }
  }

  public getQrStatus(): { status: string; qrDataUrl: string; qrLink: string; isConnected: boolean; error?: string } {
    return {
      status: this.qrStatus,
      qrDataUrl: this.qrDataUrl,
      qrLink: this.qrTokenUrl,
      isConnected: this.authState.isConnected,
      error: this.qrError
    };
  }

  // ---------------- PHONE CODE LOGIN ----------------
  public async sendAuthCode(apiId: number, apiHash: string, phone: string): Promise<{ success: boolean; message: string; phoneCodeHash?: string }> {
    try {
      this.apiId = apiId || DEFAULT_API_ID;
      this.apiHash = apiHash || DEFAULT_API_HASH;
      this.currentPhone = phone;
      
      if (this.authClient) {
        try { await this.authClient.disconnect(); } catch (_) {}
      }

      const tempSession = new StringSession('');
      this.authClient = new TelegramClient(tempSession, this.apiId, this.apiHash, {
        connectionRetries: 3,
        useWSS: true,
      });
      this.authClient.setLogLevel('none' as LogLevelArg);
      this.authClient.onError = async (err: unknown) => {
        const msg = getErrorMessage(err, '');
        if (msg === 'TIMEOUT' || msg.includes('TIMEOUT')) return;
        console.warn('[DriveGram Telegram Phone Auth]', msg || err);
      };
      await this.authClient.connect();

      const result = await this.authClient.sendCode(
        {
          apiId: this.apiId,
          apiHash: this.apiHash,
        },
        phone
      );

      this.phoneCodeHash = result.phoneCodeHash;
      return { success: true, message: 'Código SMS/Telegram enviado com sucesso!', phoneCodeHash: result.phoneCodeHash };
    } catch (e: unknown) {
      console.error('Telegram sendCode error:', e);
      return { success: false, message: getErrorMessage(e, 'Erro ao enviar código de autenticação') };
    }
  }

  public async signInWithCode(code: string, password?: string): Promise<{ success: boolean; message: string }> {
    try {
      if (!this.authClient || !this.phoneCodeHash) {
        return { success: false, message: 'Solicitação de código expirada ou cliente não iniciado' };
      }

      const authInternal = this.authClient as unknown as TelegramClientInternals;
      await authInternal.signInUser?.(
        {
          apiId: this.apiId,
          apiHash: this.apiHash,
        },
        {
          phoneNumber: this.currentPhone,
          phoneCodeHash: this.phoneCodeHash,
          phoneCode: async () => code,
          password: async () => password || '',
          onError: (err: unknown) => console.error('Sign in error:', err),
        }
      );

      const sessionString = this.authClient.session.save() as unknown as string;
      const me = (await this.authClient.getMe()) as TelegramUserLike;

      db.updateSettings({
        telegramApiId: this.apiId.toString(),
        telegramApiHash: this.apiHash,
        telegramSession: sessionString
      });

      this.client = this.authClient;
      this.authClient = null;
      this.patchClientSenders(this.client);
      this.stringSession = new StringSession(sessionString);

      this.authState = {
        isConnected: true,
        phone: me.phone,
        username: me.username,
        firstName: me.firstName,
        userId: me.id ? me.id.toString() : 'me',
        savedMessagesChatId: 'me',
        lastSyncDate: new Date().toISOString()
      };

      // Baixar o manifesto de metadados mais recente da nuvem imediatamente após login por código
      this.performStartupMetadataSync().catch((e) => {
        console.warn('[DriveGram] Auto-sync on phone login error:', e?.message || e);
      });

      return { success: true, message: 'Conectado com sucesso ao Telegram!' };
    } catch (e: unknown) {
      console.error('Telegram signIn error:', e);
      return { success: false, message: getErrorMessage(e, 'Erro ao autenticar com o código fornecido') };
    }
  }

  public async disconnect(): Promise<void> {
    await this.destroyUploadSenderPool();
    if (this.client) {
      try {
        await this.client.disconnect();
      } catch (e) {}
    }
    if (this.authClient) {
      try {
        await this.authClient.disconnect();
      } catch (e) {}
    }
    this.client = null;
    this.authClient = null;
    this.qrStatus = 'idle';
    this.qrDataUrl = '';
    this.qrTokenUrl = '';
    this.authState = {
      isConnected: false,
      savedMessagesChatId: 'me',
      totalSavedFiles: 0,
      storageUsedBytes: 0
    };
    this.isInitialSyncCompleted = false;
    this.activeStartupSyncPromise = null;
    this.isSyncingMetadata = false;
    this.isRealtimeListenerActive = false;
    this.lastSentMetadataMessageId = null;
    db.updateSettings({
      telegramSession: undefined
    });
  }

  /**
   * Upload file directly to Telegram Saved Messages
   */
  public async uploadToSavedMessages(
    filePath: string,
    fileName: string,
    caption: string,
    onProgress?: (percent: number) => void
  ): Promise<{ messageId?: number; success: boolean; error?: string }> {
    const settings = db.getData().settings;
    if (!settings.telegramSession) {
      // In demo mode or if offline, simulate smooth real-time progress
      if (onProgress) {
        for (let pct = 15; pct <= 95; pct += 20) {
          await new Promise(r => setTimeout(r, 150));
          onProgress(pct);
        }
        await new Promise(r => setTimeout(r, 100));
        onProgress(100);
      }
      return { messageId: Math.floor(Math.random() * 90000) + 1000, success: true };
    }

    if (!fs.existsSync(filePath)) {
      return { success: false, error: `Arquivo físico "${fileName}" não encontrado no disco para envio.` };
    }

    const runUpload = async (): Promise<{ messageId?: number; success: boolean; error?: string }> => {
      this.activeUploadCount++;
      this.isUploadingFile = true;

      try {
        let client = await this.ensureClient();
        if (!client) {
          return { success: false, error: 'Telegram não conectado ou sessão indisponível.' };
        }

        const fileSize = fs.statSync(filePath).size;
        const desiredWorkers = fileSize > 2 * 1024 * 1024 ? 8 : fileSize > 256 * 1024 ? 4 : 1;

        const doUpload = async (c: TelegramClient) => {
          this.patchClientSenders(c);
          const activePoolWorkers = desiredWorkers > 1
            ? await this.ensureUploadSenderPool(c, desiredWorkers)
            : 1;
          let lastProgressAt = Date.now();
          let watchdogTimer: NodeJS.Timeout | null = null;

          const uploadPromise = c.sendFile('me', {
            file: filePath,
            caption: caption,
            workers: activePoolWorkers,
            progressCallback: (p: number) => {
              lastProgressAt = Date.now();
              if (onProgress && typeof p === 'number') {
                onProgress(Math.min(Math.round(p * 100), 99));
              }
            }
          });

          const watchdogPromise = new Promise<never>((_resolve, reject) => {
            watchdogTimer = setInterval(() => {
              if (Date.now() - lastProgressAt > 90 * 1000) {
                if (watchdogTimer) clearInterval(watchdogTimer);
                reject(new Error('TIMEOUT: O envio para o Telegram ficou inativo por mais de 90 segundos.'));
              }
            }, 10 * 1000);
            if (watchdogTimer && typeof watchdogTimer.unref === 'function') {
              watchdogTimer.unref();
            }
          });

          try {
            return await Promise.race([uploadPromise, watchdogPromise]);
          } finally {
            if (watchdogTimer) clearInterval(watchdogTimer);
          }
        };

        try {
          const message = await doUpload(client);
          if (onProgress) {
            onProgress(100);
          }
          return {
            messageId: message.id,
            success: true
          };
        } catch (e: unknown) {
          const errMsg = getErrorMessage(e, '');
          console.warn('[DriveGram Telegram] Upload encountered error:', errMsg);

          // Auto-recover once if connection dropped, auth key desynchronized, or timeout
          if (
            errMsg.includes('AUTH_KEY') ||
            errMsg.includes('401') ||
            errMsg.includes('TIMEOUT') ||
            errMsg.includes('disconnected') ||
            errMsg.includes('connection')
          ) {
            try {
              console.log('[DriveGram Telegram] Rebuilding client and retrying upload...');
              await this.destroyUploadSenderPool();
              this.client = null;
              client = await this.ensureClient();
              if (client) {
                const retryMessage = await doUpload(client);
                if (onProgress) onProgress(100);
                return { messageId: retryMessage.id, success: true };
              }
            } catch (retryErr: unknown) {
              const retryMsg = getErrorMessage(retryErr, 'Erro ao enviar para o Telegram');
              console.error('[DriveGram Telegram] Retry upload also failed:', retryMsg);
              if (retryMsg.includes('AUTH_KEY_UNREGISTERED')) {
                this.authState.isConnected = false;
                db.updateSettings({ telegramSession: undefined });
                return {
                  success: false,
                  error: 'Sessão do Telegram revogada ou expirada. Por favor, conecte o Telegram novamente.'
                };
              }
              return { success: false, error: retryMsg };
            }
          }

          return { success: false, error: errMsg || 'Erro ao enviar para o Telegram' };
        }
      } finally {
        this.activeUploadCount--;
        if (this.activeUploadCount <= 0) {
          this.activeUploadCount = 0;
          this.isUploadingFile = false;
          this.scheduleUploadPoolRelease(60 * 1000);
          // Se havia um backup de metadados aguardando o término do upload do arquivo, dispara agora
          if (this.hasPendingSyncRequest) {
            this.hasPendingSyncRequest = false;
            setTimeout(() => {
              this.syncMetadataToTelegram().catch(() => {});
            }, 3000);
          }
        }
      }
    };

    // Serializa todos os uploads de arquivos para garantir 1 arquivo por vez no cliente MTProto
    const queuedTask = this.uploadMutex.then(runUpload, runUpload);
    this.uploadMutex = queuedTask.then(() => {}, () => {});
    return queuedTask;
  }

  /**
   * Localiza de forma resiliente o backup de metadados mais recente nas Mensagens Salvas ('me').
   * Combina busca indexada com varredura direta de documentos como fallback confiável.
   */
  public async findLatestMetadataMessage(client: TelegramClient): Promise<Api.Message | null> {
    try {
      // 1. Tentar busca indexada por hashtag
      const searchMessages = await client.getMessages('me', {
        search: '#drivegram_metadata_sync',
        limit: 5
      });
      if (searchMessages && searchMessages.length > 0) {
        const sorted = [...searchMessages].sort((a, b) => b.id - a.id);
        return sorted[0];
      }
    } catch (err: unknown) {
      console.warn('[DriveGram Metadata Search] Busca textual no Telegram falhou, tentando varredura recente:', getErrorMessage(err));
    }

    try {
      // 2. Fallback: listar mensagens recentes do chat 'me' e procurar por anexo 'drivegram_metadata.json' ou caption
      const recentMessages = await client.getMessages('me', {
        limit: 35
      });
      if (recentMessages && recentMessages.length > 0) {
        for (const msg of recentMessages) {
          const caption = msg.message || '';
          if (caption.includes('drivegram_metadata_sync') || caption.includes('#drivegram')) {
            return msg;
          }
          // Verificar se tem documento anexado chamado drivegram_metadata.json
          const media = msg.media as unknown as TelegramMediaLike | undefined;
          if (media?.document) {
            const doc = media.document;
            const fileNameAttr = doc.attributes?.find((attr: TelegramDocumentAttrLike) => attr.fileName);
            if (
              fileNameAttr &&
              (fileNameAttr.fileName === 'drivegram_metadata.json' || fileNameAttr.fileName === 'drivegram_metadata.json.gz')
            ) {
              return msg;
            }
          }
        }
      }
    } catch (fallbackErr: unknown) {
      console.warn('[DriveGram Metadata Search] Varredura recente também falhou:', getErrorMessage(fallbackErr));
    }

    return null;
  }

  /**
   * Baixa e analisa com segurança o manifesto de metadados de uma mensagem no Telegram.
   * Utiliza streaming para arquivo temporário com downloadMediaByMessageId, evitando estouro de buffer
   * ou travamentos no client.downloadMedia com manifestos grandes (>10MB).
   */
  public async downloadManifestFromMessage(
    messageId: number,
    progressCallback?: (progressPct: number, transferred: number, total: number) => void
  ): Promise<DriveGramSyncManifest | null> {
    const tempPath = path.join(DATA_DIR, `temp_manifest_${messageId}_${Date.now()}.json`);
    try {
      await this.downloadMediaByMessageId(messageId, tempPath, progressCallback);
      if (!fs.existsSync(tempPath) || fs.statSync(tempPath).size === 0) {
        return null;
      }
      const rawBuf = await fs.promises.readFile(tempPath);
      const { buffer: jsonBuf, isGzip } = await decompressManifest(rawBuf);
      if (isGzip) {
        console.log(`[DriveGram Manifest Download] Manifesto descompactado: ${formatBytes(rawBuf.length)} → ${formatBytes(jsonBuf.length)}.`);
      } else {
        console.log(`[DriveGram Manifest Download] Manifesto JSON recebido: ${formatBytes(rawBuf.length)}.`);
      }
      return JSON.parse(jsonBuf.toString('utf-8')) as DriveGramSyncManifest;
    } catch (err: unknown) {
      console.warn(`[DriveGram Manifest Download] Falha ao baixar/parsear manifesto da mensagem ${messageId}:`, getErrorMessage(err));
      return null;
    } finally {
      if (fs.existsSync(tempPath)) {
        try { fs.unlinkSync(tempPath); } catch (_) {}
      }
    }
  }

  /**
   * Sync and backup DriveGram metadata manifest to Telegram Saved Messages
   * Possui proteção anti-wipeout: impede que um app recém-iniciado com base limpa sobrescreva a nuvem.
   */
  public async syncMetadataToTelegram(options?: { force?: boolean; skipInitialCheck?: boolean }): Promise<{ success: boolean; message: string; messageId?: number }> {
    const force = options?.force === true;
    const skipInitialCheck = options?.skipInitialCheck === true;

    // Se a reconciliação inicial ainda não foi concluída e não é ação forçada, aborta para não atropelar o startup
    if (!this.isInitialSyncCompleted && !skipInitialCheck && !force) {
      console.log('[DriveGram Auto-Backup] Backup ignorado: aguardando conclusão da reconciliação de inicialização...');
      return { success: false, message: 'Sincronização de inicialização ainda em andamento. Backup cancelado preventivamente.' };
    }

    // Se houver um upload ou download em andamento no Telegram, adia o backup para não competir por banda/sockets MTProto
    if ((this.isUploadingFile || this.inFlightDownloads.size > 0) && !force) {
      console.log('[DriveGram Auto-Backup] Transferência em andamento no Telegram. Backup de metadados adiado.');
      this.hasPendingSyncRequest = true;
      return { success: false, message: 'Transferência em andamento. Backup adiado.' };
    }

    if (this.isSyncingMetadata) {
      this.hasPendingSyncRequest = true;
      return { success: false, message: 'Envio de metadados já em andamento. Alterações enfileiradas para o próximo ciclo.' };
    }

    // Cooldown adaptativo para envios automáticos (evita uploads repetidos durante navegação/reprodução no mobile)
    const isEmbedded = process.env.DRIVEGRAM_EMBEDDED === '1';
    const minCooldownMs = isEmbedded ? 3 * 60 * 1000 : 45 * 1000;
    if (!force && this.lastCloudUploadAt > 0) {
      const elapsed = Date.now() - this.lastCloudUploadAt;
      if (elapsed < minCooldownMs) {
        const waitMs = Math.max(1000, minCooldownMs - elapsed);
        if (!this.pendingCooldownTimer) {
          this.pendingCooldownTimer = setTimeout(() => {
            this.pendingCooldownTimer = null;
            this.syncMetadataToTelegram().catch(() => {});
          }, waitMs);
          if (typeof this.pendingCooldownTimer.unref === 'function') {
            this.pendingCooldownTimer.unref();
          }
          console.log(`[DriveGram Auto-Backup] Cooldown ativo (${Math.ceil(waitMs / 1000)}s restantes). Alterações agrupadas para o próximo envio.`);
        }
        return { success: true, message: `Backup em nuvem aguardando cooldown (${Math.ceil(waitMs / 1000)}s).` };
      }
    }
    if (this.pendingCooldownTimer) {
      clearTimeout(this.pendingCooldownTimer);
      this.pendingCooldownTimer = null;
    }

    // Trava imediatamente antes de serializar o manifesto para evitar chamadas concorrentes duplicadas
    this.isSyncingMetadata = true;

    try {
      const manifest = db.exportManifest();
      const localFileCount = manifest.files.length;
      const courseCount = manifest.courses ? manifest.courses.length : 0;
      const bookCount = manifest.books ? manifest.books.length : 0;

      // Serialização compacta sem identação pesada para economizar até 50% de memória heap
      const manifestJson = JSON.stringify(manifest);
      const manifestSizeBytes = Buffer.byteLength(manifestJson);
      const manifestHash = computeManifestHash(manifest);

      // Evita loops infinitos e uploads redundantes: se o manifesto for exatamente igual ao último enviado, não reenvia
      if (this.lastUploadedManifestHash === manifestHash && !force) {
        console.log('[DriveGram Auto-Backup] Manifesto inalterado desde o último envio. Backup para o Telegram dispensado.');
        this.isSyncingMetadata = false;
        return { success: true, message: 'Manifesto inalterado.' };
      }

      this.isSyncingMetadata = true;
      console.log('[DriveGram Auto-Backup] Salvando alterações de metadados nas Mensagens Salvas do Telegram...');

      this.updateManifestProgress({
        status: 'uploading',
        source: force ? 'manual' : 'debounce-auto',
        phase: `Preparando e enviando manifesto JSON (${formatBytes(manifestSizeBytes)}) para o Telegram...`,
        progress: 15,
        transferredBytes: 0,
        totalBytes: manifestSizeBytes,
        startedAt: new Date().toISOString()
      }, `Iniciando upload do manifesto JSON (${formatBytes(manifestSizeBytes)} • ${localFileCount} arquivos)...`);

      const client = await this.ensureClient();
      if (!client || !this.authState.isConnected) {
        db.updateSettings({ lastSyncDate: new Date().toISOString() }, true);
        this.updateManifestProgress({
          status: 'idle',
          phase: 'Metadados salvos localmente (Aguardando login no Telegram para backup em nuvem).',
          progress: 100
        });
        return { success: true, message: 'Metadados salvos localmente e preparados para envio em nuvem (Conecte o Telegram para backup automático nas Mensagens Salvas).' };
      }

      // SALVAGUARDA ANTI-WIPEOUT:
      // Se a base local tiver 0 arquivos e NÃO for forçado, checar se a nuvem possui um backup populado.
      if (localFileCount === 0 && !force) {
        console.log('[DriveGram Cloud Guard] Base local possui 0 arquivos. Verificando se existe backup populado na nuvem antes de prosseguir...');
        const remoteMsg = await this.findLatestMetadataMessage(client);
        if (remoteMsg) {
          const remoteManifest = await this.downloadManifestFromMessage(remoteMsg.id);
          if (remoteManifest && remoteManifest.files && remoteManifest.files.length > 0) {
            console.warn(`[DriveGram Cloud Guard] BLOQUEIO DE SOBRESCRITA PREVENTIVO: A nuvem possui ${remoteManifest.files.length} arquivos, mas o Desktop está com 0! Executando reconciliação em vez de sobrescrever.`);
            const recRes = db.reconcileManifest(remoteManifest);
            db.updateSettings({ lastMetadataMessageId: remoteMsg.id });
            this.isInitialSyncCompleted = true;
            this.updateManifestProgress({
              status: 'completed',
              phase: `Proteção anti-sobrescrita ativada: ${recRes.addedFiles} arquivos recuperados da nuvem!`,
              progress: 100,
              completedAt: new Date().toISOString(),
              lastSyncResult: {
                timestamp: new Date().toISOString(),
                message: `Proteção anti-sobrescrita ativada: ${recRes.addedFiles} arquivos recuperados.`,
                messageId: remoteMsg.id,
                fileCount: recRes.addedFiles,
                folderCount: recRes.addedFolders,
                manifestSizeBytes: Buffer.byteLength(JSON.stringify(remoteManifest))
              }
            }, `Proteção ativada: ${recRes.addedFiles} arquivos recuperados da nuvem.`);
            return {
              success: true,
              message: `Proteção anti-sobrescrita ativada: ${recRes.addedFiles} arquivos e ${recRes.addedFolders} pastas recuperados da nuvem!`
            };
          }
        }
      }

      const caption = `📁 #drivegram_metadata_sync\n📅 Atualizado em: ${new Date().toLocaleString('pt-BR')}\nPastas: ${manifest.folders.length} | Arquivos: ${manifest.files.length} | Cursos: ${courseCount} | Livros: ${bookCount}`;

      // Comprime o manifesto com gzip (tipicamente -75% a -85% no tamanho de upload/download)
      const manifestRawBuf = Buffer.from(manifestJson, 'utf-8');
      const manifestGzBuf = await compressManifest(manifestRawBuf, 6);
      const uploadSizeBytes = manifestGzBuf.length;
      const savingsPct = manifestSizeBytes > 0
        ? Math.round((1 - uploadSizeBytes / manifestSizeBytes) * 100)
        : 0;

      // Salva o manifesto comprimido em disco para envio seguro via stream no GramJS
      const tempManifestPath = path.join(DATA_DIR, 'drivegram_metadata.json.gz');
      await fs.promises.writeFile(tempManifestPath, manifestGzBuf);
      // Snapshot descomprimido opcional apenas quando habilitado para depuração
      if (process.env.DRIVEGRAM_DEBUG_PLAIN_MANIFEST === '1') {
        const localPlainManifestPath = path.join(DATA_DIR, 'drivegram_metadata.json');
        fs.promises.writeFile(localPlainManifestPath, manifestRawBuf).catch(() => {});
      }

      console.log(`[DriveGram Auto-Backup] Manifesto compactado: ${formatBytes(manifestSizeBytes)} → ${formatBytes(uploadSizeBytes)} (-${savingsPct}%).`);

      const ulStart = Date.now();
      const syncWorkers = uploadSizeBytes > 512 * 1024
        ? await this.ensureUploadSenderPool(client, 4)
        : 1;
      const sent = await client.sendFile('me', {
        file: tempManifestPath,
        caption: caption,
        workers: syncWorkers,
        progressCallback: (p: number) => {
          if (typeof p === 'number') {
            const pct = Math.min(Math.round(p * 100), 99);
            const transferred = Math.round(uploadSizeBytes * p);
            const elapsedSec = Math.max(0.1, (Date.now() - ulStart) / 1000);
            const speed = `${((transferred / (1024 * 1024)) / elapsedSec).toFixed(2)} MB/s`;
            const overallProgress = Math.min(95, Math.round(15 + (pct * 0.8)));
            this.updateManifestProgress({
              status: 'uploading',
              source: force ? 'manual' : 'debounce-auto',
              phase: `Enviando manifesto (${pct}% • ${formatBytes(transferred)} / ${formatBytes(uploadSizeBytes)})...`,
              progress: overallProgress,
              transferredBytes: transferred,
              totalBytes: uploadSizeBytes,
              speed
            });
          }
        }
      });

      this.lastSentMetadataMessageId = sent.id;
      this.lastUploadedManifestHash = manifestHash;
      this.lastCloudUploadAt = Date.now();

      db.updateSettings({
        lastSyncDate: new Date().toISOString(),
        lastMetadataMessageId: sent.id
      }, true);

      this.updateManifestProgress({
        status: 'completed',
        source: force ? 'manual' : 'debounce-auto',
        phase: 'Manifesto JSON atualizado e salvo com sucesso nas Mensagens Salvas!',
        progress: 100,
        completedAt: new Date().toISOString(),
        lastSyncResult: {
          timestamp: new Date().toISOString(),
          message: 'Manifesto JSON atualizado e salvo com sucesso no Telegram.',
          messageId: sent.id,
          fileCount: manifest.files.length,
          folderCount: manifest.folders.length,
          manifestSizeBytes
        }
      }, `Manifesto JSON salvo nas Mensagens Salvas (Msg ID: ${sent.id}).`);

      telegramEvents.emit('metadata-updated', {
        source: 'sync',
        messageId: sent.id,
        timestamp: new Date().toISOString()
      });

      // Auto-pruning de metadados antigos para manter o chat de Mensagens Salvas limpo
      this.pruneOldMetadataMessages().catch(err => {
        console.warn('[DriveGram Pruning] Erro no auto-pruning em segundo plano:', err?.message || err);
      });

      // Sincroniza pacote único de capas (drivegram_covers.zip) apenas se o hash tiver mudado
      this.syncCoversZipToTelegram().catch(err => {
        console.warn('[DriveGram Covers Sync] Erro no sync de capas em segundo plano:', err?.message || err);
      });

      return { success: true, message: 'Metadados sincronizados e salvos com sucesso no seu Telegram (Mensagens Salvas)!', messageId: sent.id };
    } catch (e: unknown) {
      const msg = getErrorMessage(e, 'Falha de conexão');
      console.error('Error syncing metadata to Telegram:', e);
      this.updateManifestProgress({
        status: 'error',
        source: force ? 'manual' : 'debounce-auto',
        phase: `Erro ao enviar manifesto: ${msg}`,
        error: msg,
        progress: 0
      }, `Erro ao salvar manifesto na nuvem: ${msg}`);
      return { success: false, message: getErrorMessage(e, 'Falha ao sincronizar metadados no Telegram') };
    } finally {
      this.isSyncingMetadata = false;
      this.scheduleUploadPoolRelease(60 * 1000);
      if (this.hasPendingSyncRequest) {
        this.hasPendingSyncRequest = false;
        const retryDelayMs = process.env.DRIVEGRAM_EMBEDDED === '1' ? 30_000 : 15_000;
        if (this.pendingCooldownTimer) {
          clearTimeout(this.pendingCooldownTimer);
        }
        this.pendingCooldownTimer = setTimeout(() => {
          this.pendingCooldownTimer = null;
          this.syncMetadataToTelegram().catch(() => {});
        }, retryDelayMs);
        if (typeof this.pendingCooldownTimer.unref === 'function') {
          this.pendingCooldownTimer.unref();
        }
      }
    }
  }

  /**
   * Remove backups antigos de metadados das Mensagens Salvas, mantendo apenas os N mais recentes.
   */
  public async pruneOldMetadataMessages(keepCount?: number): Promise<{ success: boolean; deletedCount: number; message: string }> {
    const client = await this.ensureClient();
    if (!client || !this.authState.isConnected) {
      return { success: false, deletedCount: 0, message: 'Telegram não conectado.' };
    }

    const maxKeep = Math.max(1, keepCount ?? db.getMetadataRetentionCount() ?? 1);

    try {
      let messages = await client.getMessages('me', {
        search: '#drivegram_metadata_sync',
        limit: 100
      });

      // Se a busca textual não retornar tudo, faz varredura recente como fallback
      if (!messages || messages.length === 0) {
        const recent = await client.getMessages('me', { limit: 50 });
        messages = (recent || []).filter(m => {
          const cap = m.message || '';
          if (cap.includes('drivegram_metadata_sync')) return true;
          const media = m.media as unknown as TelegramMediaLike | undefined;
          if (media?.document) {
            const fileNameAttr = media.document.attributes?.find((attr: TelegramDocumentAttrLike) => attr.fileName);
            return Boolean(fileNameAttr && fileNameAttr.fileName === 'drivegram_metadata.json');
          }
          return false;
        });
      }

      if (!messages || messages.length <= maxKeep) {
        return { 
          success: true, 
          deletedCount: 0, 
          message: `Nenhum backup excedente para remover (total de ${messages?.length || 0} encontrado(s), retenção configurada para ${maxKeep}).` 
        };
      }

      // Ordenar por ID decrescente (o mais recente primeiro)
      const sortedMessages = [...messages].sort((a, b) => b.id - a.id);
      const toDelete = sortedMessages.slice(maxKeep).map(m => m.id);

      if (toDelete.length > 0) {
        console.log(`[DriveGram Pruning] Removendo ${toDelete.length} mensagem(ns) antiga(s) de metadados das Mensagens Salvas...`);
        await client.deleteMessages('me', toDelete, { revoke: true });
        console.log(`[DriveGram Pruning] ${toDelete.length} mensagem(ns) antiga(s) de metadados removida(s) com sucesso.`);
      }

      return {
        success: true,
        deletedCount: toDelete.length,
        message: `${toDelete.length} mensagem(ns) antiga(s) de metadados removida(s) com sucesso das Mensagens Salvas!`
      };
    } catch (err: unknown) {
      console.warn('[DriveGram Pruning] Erro ao limpar mensagens antigas de metadados:', getErrorMessage(err));
      return { success: false, deletedCount: 0, message: getErrorMessage(err, 'Falha ao limpar mensagens antigas') };
    }
  }

  // ---------------- COVERS BUNDLE SYNC (#drivegram_covers_sync) ----------------
  public async findLatestCoversMessage(client: TelegramClient): Promise<Api.Message | null> {
    try {
      const messages = await client.getMessages('me', {
        search: '#drivegram_covers_sync',
        limit: 20,
      });
      if (messages && messages.length > 0) {
        const valid = messages.filter(m => m && (m.media as unknown as TelegramMediaLike | undefined)?.document);
        if (valid.length > 0) {
          return valid.sort((a, b) => b.id - a.id)[0];
        }
      }
    } catch (err: unknown) {
      console.warn('[DriveGram Covers Sync] Erro ao buscar #drivegram_covers_sync:', getErrorMessage(err));
    }
    return null;
  }

  public async syncCoversZipToTelegram(options?: { force?: boolean }): Promise<{
    success: boolean;
    message: string;
    skipped?: boolean;
    messageId?: number;
    fileCount?: number;
    zipSizeBytes?: number;
  }> {
    const force = Boolean(options?.force);
    if (this.isSyncingCovers) {
      return { success: true, skipped: true, message: 'Sincronização de capas já em andamento.' };
    }

    const client = await this.ensureClient();
    if (!client || !this.authState.isConnected) {
      return { success: false, message: 'Telegram não conectado para sincronizar capas.' };
    }

    this.isSyncingCovers = true;
    const tempZipPath = path.join(DATA_DIR, `drivegram_covers_${process.pid}.zip`);
    try {
      const referenced = db.getReferencedCoverFiles();
      if (referenced.size === 0) {
        return { success: true, skipped: true, fileCount: 0, message: 'Nenhuma capa hash referenciada para sincronizar.' };
      }

      // Proteção anti-regressão: evita que um dispositivo com cache parcial sobrescreva o pacote completo no Telegram
      const missingLocal = db.getMissingLocalCoverFiles();
      if (!force && missingLocal.length > 0) {
        console.warn(`[DriveGram Covers Sync] Bloqueado envio parcial: ${missingLocal.length} capa(s) referenciada(s) ausente(s) localmente. Restaure do Telegram antes de reenviar.`);
        return {
          success: true,
          skipped: true,
          fileCount: 0,
          message: `Envio parcial ignorado (${missingLocal.length} capa(s) ausente(s) localmente).`,
        };
      }

      const bundle = await buildCoversZip(UPLOADS_DIR_DB, tempZipPath, referenced);
      if (bundle.fileCount === 0) {
        return { success: true, skipped: true, fileCount: 0, message: 'Nenhuma capa local disponível para empacotar.' };
      }

      const currentSettings = db.getData().settings;
      if (!force && currentSettings.lastCoversHash === bundle.manifestHash && currentSettings.lastCoversMessageId) {
        return {
          success: true,
          skipped: true,
          messageId: currentSettings.lastCoversMessageId,
          fileCount: bundle.fileCount,
          zipSizeBytes: bundle.zipSizeBytes,
          message: 'Pacote drivegram_covers.zip já está atualizado no Telegram.',
        };
      }

      const caption = `🖼️ #drivegram_covers_sync\n📅 Atualizado em: ${new Date().toLocaleString('pt-BR')}\nCapas: ${bundle.fileCount} | Tamanho: ${formatBytes(bundle.zipSizeBytes)} | Hash: ${bundle.manifestHash.slice(0, 12)}`;
      console.log(`[DriveGram Covers Sync] Enviando drivegram_covers.zip (${bundle.fileCount} capas • ${formatBytes(bundle.zipSizeBytes)})...`);

      const workers = bundle.zipSizeBytes > 512 * 1024
        ? await this.ensureUploadSenderPool(client, 8)
        : 1;

      const sent = await client.sendFile('me', {
        file: tempZipPath,
        caption,
        workers,
      });

      db.updateSettings({
        lastCoversMessageId: sent.id,
        lastCoversHash: bundle.manifestHash,
      }, true);

      this.pruneOldCoversMessages().catch(err => {
        console.warn('[DriveGram Covers Pruning] Erro:', err?.message || err);
      });

      console.log(`[DriveGram Covers Sync] ✅ Pacote de capas salvo nas Mensagens Salvas (Msg ID: ${sent.id}).`);
      return {
        success: true,
        messageId: sent.id,
        fileCount: bundle.fileCount,
        zipSizeBytes: bundle.zipSizeBytes,
        message: `Pacote drivegram_covers.zip (${bundle.fileCount} capas • ${formatBytes(bundle.zipSizeBytes)}) salvo no Telegram!`,
      };
    } catch (err: unknown) {
      console.error('[DriveGram Covers Sync] Erro ao enviar pacote de capas:', getErrorMessage(err));
      return { success: false, message: getErrorMessage(err, 'Erro ao sincronizar pacote de capas.') };
    } finally {
      this.isSyncingCovers = false;
      this.scheduleUploadPoolRelease(60 * 1000);
      try {
        if (fs.existsSync(tempZipPath)) fs.unlinkSync(tempZipPath);
      } catch {}
    }
  }

  public async restoreCoversZipFromTelegram(options?: { force?: boolean }): Promise<{
    success: boolean;
    extractedCount: number;
    skippedCount?: number;
    rejectedCount?: number;
    message: string;
  }> {
    if (this.activeRestoreCoversPromise) {
      return this.activeRestoreCoversPromise;
    }

    this.activeRestoreCoversPromise = (async () => {
      const client = await this.ensureClient();
      if (!client || !this.authState.isConnected) {
        return { success: false, extractedCount: 0, message: 'Telegram não conectado.' };
      }

      const missing = db.getMissingLocalCoverFiles();
      if (!options?.force && missing.length === 0) {
        return { success: true, extractedCount: 0, message: 'Todas as capas já estão disponíveis localmente.' };
      }

      const latestMsg = await this.findLatestCoversMessage(client);
      if (!latestMsg) {
        return { success: false, extractedCount: 0, message: 'Nenhum pacote #drivegram_covers_sync encontrado nas Mensagens Salvas.' };
      }

      const tempZipPath = path.join(DATA_DIR, `drivegram_covers_restore_${process.pid}_${Date.now()}.zip`);
      try {
        console.log(`[DriveGram Covers Restore] Baixando drivegram_covers.zip (Msg ID: ${latestMsg.id})...`);
        await this.downloadMediaByMessageId(latestMsg.id, tempZipPath);
        const extracted = await extractCoversZip(UPLOADS_DIR_DB, tempZipPath);
        console.log(`[DriveGram Covers Restore] ✅ Extraídas ${extracted.extractedCount} capa(s) (${extracted.skippedCount} já existiam, ${extracted.rejectedCount} rejeitadas).`);
        return {
          success: true,
          ...extracted,
          message: `Restauradas ${extracted.extractedCount} capa(s) do Telegram!`,
        };
      } catch (err: unknown) {
        console.error('[DriveGram Covers Restore] Erro ao restaurar capas:', getErrorMessage(err));
        return { success: false, extractedCount: 0, message: getErrorMessage(err, 'Erro ao restaurar pacote de capas.') };
      } finally {
        try {
          if (fs.existsSync(tempZipPath)) fs.unlinkSync(tempZipPath);
        } catch {}
      }
    })().finally(() => {
      this.activeRestoreCoversPromise = null;
    });

    return this.activeRestoreCoversPromise;
  }

  public async pruneOldCoversMessages(keepCount?: number): Promise<number> {
    const client = await this.ensureClient();
    if (!client || !this.authState.isConnected) return 0;

    const maxKeep = Math.max(1, keepCount ?? db.getMetadataRetentionCount() ?? 1);
    const messages = await client.getMessages('me', {
      search: '#drivegram_covers_sync',
      limit: 50,
    });
    if (!messages || messages.length <= maxKeep) return 0;

    const sorted = [...messages].sort((a, b) => b.id - a.id);
    const toDelete = sorted.slice(maxKeep).map(m => m.id);
    if (toDelete.length > 0) {
      await client.deleteMessages('me', toDelete, { revoke: true });
      console.log(`[DriveGram Covers Pruning] ${toDelete.length} pacote(s) antigo(s) de capas removido(s).`);
    }
    return toDelete.length;
  }

  /**
   * Restore all metadata & course structure from Telegram Saved Messages
   */
  public async restoreMetadataFromTelegram(): Promise<{ success: boolean; message: string }> {
    const client = await this.ensureClient();
    if (!client || !this.authState.isConnected) {
      return { success: false, message: 'Telegram não conectado para restauração em nuvem.' };
    }

    this.updateManifestProgress({
      status: 'checking',
      source: 'restore',
      phase: 'Procurando backups de metadados nas Mensagens Salvas...',
      progress: 10,
      startedAt: new Date().toISOString()
    }, 'Iniciando restauração manual do manifesto JSON...');

    try {
      const latestMsg = await this.findLatestMetadataMessage(client);

      if (!latestMsg) {
        this.updateManifestProgress({
          status: 'error',
          source: 'restore',
          phase: 'Nenhum manifesto de backup encontrado nas Mensagens Salvas.',
          error: 'Nenhum backup encontrado',
          progress: 0
        }, 'Nenhum manifesto de metadados encontrado nas Mensagens Salvas.');
        return { success: false, message: 'Nenhum manifesto de backup do DriveGram foi encontrado nas suas Mensagens Salvas.' };
      }

      this.updateManifestProgress({
        status: 'downloading',
        source: 'restore',
        phase: `Baixando manifesto da nuvem (Msg ID: ${latestMsg.id})...`,
        progress: 25,
        transferredBytes: 0,
        totalBytes: 0
      }, `Manifesto localizado (Msg ID: ${latestMsg.id}). Baixando...`);

      const dlStart = Date.now();
      const manifest = await this.downloadManifestFromMessage(latestMsg.id, (pct, transferred, total) => {
        const elapsedSec = Math.max(0.1, (Date.now() - dlStart) / 1000);
        const speed = `${((transferred / (1024 * 1024)) / elapsedSec).toFixed(2)} MB/s`;
        const overallProgress = Math.min(80, Math.round(25 + (pct * 0.55)));
        this.updateManifestProgress({
          status: 'downloading',
          source: 'restore',
          phase: `Baixando manifesto (${pct}% • ${formatBytes(transferred)} / ${formatBytes(total)})...`,
          progress: overallProgress,
          transferredBytes: transferred,
          totalBytes: total,
          speed
        });
      });

      if (!manifest) {
        this.updateManifestProgress({
          status: 'error',
          source: 'restore',
          phase: 'Não foi possível baixar ou analisar o arquivo de metadados.',
          error: 'Falha no download/parse',
          progress: 0
        }, 'Erro: arquivo de metadados corrompido ou inacessível.');
        return { success: false, message: 'Não foi possível baixar ou analisar o arquivo de metadados.' };
      }

      this.updateManifestProgress({
        status: 'reconciling',
        source: 'restore',
        phase: 'Restaurando catálogo local e pastas com base no manifesto...',
        progress: 85
      }, 'Aplicando importação do manifesto JSON...');

      db.importManifest(manifest);
      db.updateSettings({ lastMetadataMessageId: latestMsg.id });
      this.isInitialSyncCompleted = true;

      const courseCount = manifest.courses ? manifest.courses.length : 0;
      const bookCount = manifest.books ? manifest.books.length : 0;
      const manifestSizeBytes = Buffer.byteLength(JSON.stringify(manifest));

      this.updateManifestProgress({
        status: 'completed',
        source: 'restore',
        phase: `Restauração concluída! ${manifest.files.length} arquivos e ${manifest.folders.length} pastas recuperados.`,
        progress: 100,
        completedAt: new Date().toISOString(),
        lastSyncResult: {
          timestamp: new Date().toISOString(),
          message: 'Manifesto restaurado com sucesso.',
          messageId: latestMsg.id,
          fileCount: manifest.files.length,
          folderCount: manifest.folders.length,
          manifestSizeBytes
        }
      }, `Restauração concluída: ${manifest.files.length} arquivos e ${manifest.folders.length} pastas recuperados.`);

      return { 
        success: true, 
        message: `Restaurado com sucesso! ${manifest.folders.length} pastas, ${manifest.files.length} arquivos, ${courseCount} cursos e ${bookCount} livros recuperados.` 
      };
    } catch (e: unknown) {
      const msg = getErrorMessage(e, 'Falha');
      console.error('Error restoring metadata:', e);
      this.updateManifestProgress({
        status: 'error',
        source: 'restore',
        phase: `Erro ao restaurar: ${msg}`,
        error: msg,
        progress: 0
      }, `Falha ao restaurar metadados: ${msg}`);
      return { success: false, message: getErrorMessage(e, 'Erro ao restaurar dados do Telegram') };
    }
  }

  /**
   * Processo ativo de sincronização de metadados na inicialização do aplicativo
   * Garante reconciliação antes de qualquer backup e evita race conditions.
   */
  public async performStartupMetadataSync(): Promise<{ success: boolean; message: string; details?: StartupSyncDetails }> {
    // Mutex: se já há uma sync em andamento, aguarda ela terminar e retorna o mesmo resultado
    if (this.activeStartupSyncPromise) {
      return this.activeStartupSyncPromise;
    }

    this.activeStartupSyncPromise = (async () => {
      const client = await this.ensureClient();
      if (!client || !this.authState.isConnected) {
        this.updateManifestProgress({
          status: 'idle',
          phase: 'Telegram desconectado. Aguardando login para sincronizar manifesto.',
          progress: 0
        });
        return { success: false, message: 'Telegram não conectado para sincronização ativa de inicialização.' };
      }

      this.updateManifestProgress({
        status: 'checking',
        source: 'startup',
        phase: '1/4 • Verificando backups de metadados nas Mensagens Salvas...',
        progress: 10,
        startedAt: new Date().toISOString()
      }, 'Iniciando sincronização ativa do manifesto JSON...');

      try {
        console.log('[DriveGram Startup Sync] Verificando backups no Telegram (Mensagens Salvas)...');
        const latestMsg = await this.findLatestMetadataMessage(client);

        if (!latestMsg) {
          console.log('[DriveGram Startup Sync] Nenhum backup prévio encontrado nas Mensagens Salvas.');
          const localFiles = db.getAllFiles();
          const localFolders = db.getAllFolders();

          // Se a base local estiver vazia, NÃO envia backup vazio para a nuvem!
          if (localFiles.length === 0) {
            console.log('[DriveGram Startup Sync] Armazenamento local vazio. Aguardando conteúdo antes de criar backup na nuvem.');
            this.isInitialSyncCompleted = true;
            this.updateManifestProgress({
              status: 'completed',
              source: 'startup',
              phase: 'Nenhum backup prévio na nuvem e base local limpa. Pronto para uso.',
              progress: 100,
              completedAt: new Date().toISOString(),
              lastSyncResult: {
                timestamp: new Date().toISOString(),
                message: 'Nenhum backup prévio na nuvem e base local limpa.',
                fileCount: 0,
                folderCount: localFolders.length,
                manifestSizeBytes: 0
              }
            }, 'Base limpa e sem backups prévios no Telegram. Pronto para uso.');
            return {
              success: true,
              message: 'Nenhum backup prévio na nuvem e base local limpa. Pronto para uso.',
              details: { initial: false, empty: true }
            };
          }

          // Se a base local possuir arquivos reais, aí sim salva o manifesto inicial
          console.log(`[DriveGram Startup Sync] Base local possui ${localFiles.length} arquivos. Enviando manifesto inicial...`);
          this.updateManifestProgress({
            status: 'uploading',
            source: 'startup',
            phase: `2/4 • Base local possui ${localFiles.length} arquivos. Enviando manifesto JSON inicial...`,
            progress: 30
          }, `Enviando manifesto inicial com ${localFiles.length} arquivos...`);

          const initialSync = await this.syncMetadataToTelegram({ force: true, skipInitialCheck: true });
          this.isInitialSyncCompleted = true;
          return {
            success: true,
            message: 'Manifesto inicial sincronizado com o Telegram com sucesso!',
            details: { initial: true, messageId: initialSync.messageId }
          };
        }

        // Checar se o backup da nuvem já corresponde ao estado local (evita download de 25MB desnecessário)
        const settings = db.getData().settings;
        if (settings.lastMetadataMessageId && settings.lastMetadataMessageId === latestMsg.id) {
          console.log(`[DriveGram Startup Sync] O manifesto na nuvem (Msg ID: ${latestMsg.id}) já corresponde ao estado local. Sincronização dispensada.`);
          this.isInitialSyncCompleted = true;
          const currentFiles = db.getAllFiles();
          const currentFolders = db.getAllFolders();
          const currentManifest = db.exportManifest();
          const manifestSizeBytes = Buffer.byteLength(JSON.stringify(currentManifest));
          this.updateManifestProgress({
            status: 'completed',
            source: 'startup',
            phase: 'Manifesto JSON já corresponde ao estado mais recente na nuvem.',
            progress: 100,
            completedAt: new Date().toISOString(),
            lastSyncResult: {
              timestamp: settings.lastSyncDate || new Date().toISOString(),
              message: 'Base local já sincronizada com a nuvem.',
              messageId: latestMsg.id,
              fileCount: currentFiles.length,
              folderCount: currentFolders.length,
              manifestSizeBytes
            }
          }, `Manifesto verificado: nuvem e local 100% alinhados (Msg ID: ${latestMsg.id}).`);
          return {
            success: true,
            message: 'Base local já sincronizada com o Telegram.',
            details: { skipped: true, messageId: latestMsg.id }
          };
        }

        console.log(`[DriveGram Startup Sync] Baixando manifesto remoto (Msg ID: ${latestMsg.id})...`);
        this.updateManifestProgress({
          status: 'downloading',
          source: 'startup',
          phase: `2/4 • Baixando manifesto JSON remoto (Msg ID: ${latestMsg.id})...`,
          progress: 25,
          transferredBytes: 0,
          totalBytes: 0
        }, `Novo manifesto detectado na nuvem (Msg ID: ${latestMsg.id}). Iniciando download...`);

        const dlStart = Date.now();
        const remoteManifest = await this.downloadManifestFromMessage(latestMsg.id, (pct, transferred, total) => {
          const elapsedSec = Math.max(0.1, (Date.now() - dlStart) / 1000);
          const speed = `${((transferred / (1024 * 1024)) / elapsedSec).toFixed(2)} MB/s`;
          const overallProgress = Math.min(70, Math.round(25 + (pct * 0.45)));
          this.updateManifestProgress({
            status: 'downloading',
            source: 'startup',
            phase: `2/4 • Baixando manifesto JSON (${pct}% • ${formatBytes(transferred)} / ${formatBytes(total)})...`,
            progress: overallProgress,
            transferredBytes: transferred,
            totalBytes: total,
            speed
          });
        });

        if (!remoteManifest) {
          console.warn('[DriveGram Startup Sync] Não foi possível obter o manifesto remoto. Mantendo base local.');
          if (db.getAllFiles().length > 0) {
            this.isInitialSyncCompleted = true;
          }
          this.updateManifestProgress({
            status: 'error',
            source: 'startup',
            phase: 'Falha ao baixar ou decodificar o manifesto de metadados do Telegram.',
            error: 'Download/parse falhou',
            progress: 0
          }, 'Erro ao baixar ou decodificar manifesto do Telegram.');
          return { success: false, message: 'Falha ao baixar ou decodificar o manifesto de metadados do Telegram.' };
        }

        this.updateManifestProgress({
          status: 'reconciling',
          source: 'startup',
          phase: '3/4 • Reconciliando arquivos e pastas da nuvem com a base local...',
          progress: 75
        }, 'Manifesto baixado. Reconciliando arquivos e pastas...');

        const reconcileResult = db.reconcileManifest(remoteManifest);
        console.log(`[DriveGram Startup Sync] Reconciliação concluída: +${reconcileResult.addedFiles} arquivos, +${reconcileResult.addedFolders} pastas.`);

        db.updateSettings({ lastMetadataMessageId: latestMsg.id }, true);
        this.lastUploadedManifestHash = computeManifestHash(db.exportManifest());
        this.isInitialSyncCompleted = true;

        telegramEvents.emit('metadata-updated', {
          source: 'startup-sync',
          reconcileResult,
          timestamp: new Date().toISOString()
        });

        // Se houver arquivos novos locais que não existiam na nuvem, atualiza o manifesto no Telegram
        if (reconcileResult.localHasNewerChanges) {
          console.log('[DriveGram Startup Sync] Dados locais possuem novos itens. Atualizando backup na nuvem...');
          this.updateManifestProgress({
            status: 'uploading',
            source: 'startup',
            phase: '4/4 • Enviando manifesto JSON consolidado com alterações para o Telegram...',
            progress: 85
          }, 'Novidades locais encontradas. Enviando manifesto consolidado para a nuvem...');
          await this.syncMetadataToTelegram({ force: true, skipInitialCheck: true });
        }

        const finalManifest = db.exportManifest();
        const finalManifestSize = Buffer.byteLength(JSON.stringify(finalManifest));
        this.updateManifestProgress({
          status: 'completed',
          source: 'startup',
          phase: `Sincronização ativa concluída com sucesso! (+${reconcileResult.addedFiles} arquivos, +${reconcileResult.addedFolders} pastas)`,
          progress: 100,
          completedAt: new Date().toISOString(),
          lastSyncResult: {
            timestamp: new Date().toISOString(),
            message: `Sincronizado: +${reconcileResult.addedFiles} arquivos e +${reconcileResult.addedFolders} pastas integrados.`,
            messageId: latestMsg.id,
            addedFiles: reconcileResult.addedFiles,
            addedFolders: reconcileResult.addedFolders,
            fileCount: finalManifest.files.length,
            folderCount: finalManifest.folders.length,
            manifestSizeBytes: finalManifestSize
          }
        }, `Sincronização ativa concluída! +${reconcileResult.addedFiles} arquivos e +${reconcileResult.addedFolders} pastas.`);

        return {
          success: true,
          message: `Sincronização ativa concluída com sucesso! (${reconcileResult.addedFiles} arquivos, ${reconcileResult.addedFolders} pastas integrados)`,
          details: reconcileResult
        };
      } catch (e: unknown) {
        const msg = getErrorMessage(e, 'Falha');
        console.error('[DriveGram Startup Sync] Erro durante a sincronização de inicialização:', msg);
        if (db.getAllFiles().length > 0) {
          this.isInitialSyncCompleted = true;
        }
        this.updateManifestProgress({
          status: 'error',
          source: 'startup',
          phase: `Erro na sincronização de inicialização: ${msg}`,
          error: msg,
          progress: 0
        }, `Erro na sincronização de inicialização: ${msg}`);
        return { success: false, message: getErrorMessage(e, 'Erro durante a sincronização de inicialização') };
      } finally {
        this.activeStartupSyncPromise = null;
      }
    })();

    return this.activeStartupSyncPromise;
  }

  private inFlightDownloads = new Map<string, Promise<Buffer | null>>();
  private inFlightCallbacks = new Map<string, Set<(progressPct: number, transferred: number, total: number) => void>>();

  /**
   * Download media on demand directly to disk with real-time byte tracking.
   * Uses downloadFileV2 with the properly-typed InputDocumentFileLocation so
   * the GramJS internal iterator works without "Cannot cast" errors.
   */
  public async downloadMediaByMessageId(
    messageId: number,
    targetPath?: string,
    progressCallback?: (progressPct: number, transferred: number, total: number) => void,
    expectedTotalSize?: number
  ): Promise<Buffer | null> {
    const client = await this.ensureClient();
    if (!client || !this.authState.isConnected) {
      throw new Error('Telegram desconectado. Verifique sua conexão com a internet.');
    }

    const lockKey = `${messageId}_${targetPath || 'mem'}`;

    if (progressCallback) {
      if (!this.inFlightCallbacks.has(lockKey)) {
        this.inFlightCallbacks.set(lockKey, new Set());
      }
      this.inFlightCallbacks.get(lockKey)!.add(progressCallback);
    }

    if (this.inFlightDownloads.has(lockKey)) {
      return this.inFlightDownloads.get(lockKey)!;
    }

    const downloadTask = (async (): Promise<Buffer | null> => {
      let tempPath: string | null = null;

      try {
        const messages = await this.client!.getMessages('me', { ids: [messageId] });
        const msg = (messages && messages.length > 0) ? messages[0] : null;
        if (!msg || !msg.media) {
          throw new Error(`Mensagem de mídia #${messageId} não encontrada no Telegram`);
        }

        const media = msg.media as unknown as TelegramMediaLike;

        // Helper to broadcast progress to all listeners for this download
        const notifyProgress = (trans: number, tot: number) => {
          const total = tot > 0 ? tot : (trans || 1);
          const pct = Math.min(99, Math.max(1, Math.round((trans / total) * 100)));
          const callbacks = this.inFlightCallbacks.get(lockKey);
          if (callbacks) {
            for (const cb of callbacks) {
              try { cb(pct, trans, total); } catch (_) {}
            }
          }
        };

        if (targetPath) {
          const dir = path.dirname(targetPath);
          if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

          tempPath = `${targetPath}.${Date.now()}.downloading`;

          // Extract doc/photo info to build proper InputFileLocation
          const { Api } = await import('telegram');

          let fileLocation: Api.TypeInputFileLocation | null = null;
          let fileSize: number = expectedTotalSize || 0;

          if (media?.document || media?.className === 'MessageMediaDocument') {
            const doc = (media.document || media) as TelegramDocumentLike;
            // Build proper InputDocumentFileLocation
            fileLocation = new Api.InputDocumentFileLocation({
              id: doc.id,
              accessHash: doc.accessHash,
              fileReference: doc.fileReference,
              thumbSize: ''
            });
            if (doc.size && fileSize === 0) {
              fileSize = toJsNumber(doc.size);
            }
          } else if (media?.photo || media?.className === 'MessageMediaPhoto') {
            const photo = (media.photo || media) as TelegramPhotoLike;
            const lastSize = (photo.sizes || []).at(-1);
            fileLocation = new Api.InputPhotoFileLocation({
              id: photo.id,
              accessHash: photo.accessHash,
              fileReference: photo.fileReference,
              thumbSize: lastSize?.type || 's'
            });
          }

          const internalClient = this.client as unknown as TelegramClientInternals;
          if (!fileLocation) {
            // Last resort: let downloadMedia handle it (writes to path, no per-chunk progress)
            await internalClient.downloadMedia?.(msg, { outputFile: tempPath });
            if (fs.existsSync(tempPath)) {
              const finalSize = fs.statSync(tempPath).size;
              if (finalSize > 0) {
                if (fs.existsSync(targetPath)) try { fs.unlinkSync(targetPath); } catch (_) {}
                fs.renameSync(tempPath, targetPath);
                const callbacks = this.inFlightCallbacks.get(lockKey);
                if (callbacks) for (const cb of callbacks) { try { cb(100, finalSize, finalSize); } catch (_) {} }
                return Buffer.from('');
              }
            }
            throw new Error('Arquivo baixado está vazio ou corrompido');
          }

          // Use downloadFileV2 which internally uses the iterator correctly
          // Write to a temp WriteStream and count bytes per chunk via progressCallback
          let transferred = 0;
          const bigIntLib = bigInt;

          await internalClient.downloadFile?.(
            fileLocation,
            {
              outputFile: tempPath,
              fileSize: fileSize > 0 ? bigIntLib(fileSize) : undefined,
              progressCallback: async (dl: unknown, total: unknown) => {
                try {
                  const t = toJsNumber(dl);
                  const tot = toJsNumber(total);
                  if (t > 0) {
                    transferred = t;
                    notifyProgress(t, tot > 0 ? tot : fileSize);
                  }
                } catch (_) {}
              },
              dcId: media?.document?.dcId || media?.photo?.dcId || undefined
            }
          );

          if (fs.existsSync(tempPath)) {
            const finalSize = fs.statSync(tempPath).size;
            if (finalSize > 0) {
              if (fs.existsSync(targetPath)) try { fs.unlinkSync(targetPath); } catch (_) {}
              fs.renameSync(tempPath, targetPath);
              const callbacks = this.inFlightCallbacks.get(lockKey);
              if (callbacks) for (const cb of callbacks) { try { cb(100, finalSize, finalSize); } catch (_) {} }
              return Buffer.from('');
            }
          }
          throw new Error('Arquivo baixado está vazio ou corrompido');
        }

        // In-memory download (no targetPath)
        const buffer = await this.client!.downloadMedia(msg) as Buffer;
        return buffer || null;

      } catch (e: unknown) {
        console.error(`[Telegram Download] Error for messageId ${messageId}:`, getErrorMessage(e));
        if (tempPath && fs.existsSync(tempPath)) {
          try { fs.unlinkSync(tempPath); } catch (_) {}
        }
        throw e;
      }
    })();

    this.inFlightDownloads.set(lockKey, downloadTask);
    try {
      return await downloadTask;
    } finally {
      this.inFlightDownloads.delete(lockKey);
      this.inFlightCallbacks.delete(lockKey);
      if (this.inFlightDownloads.size === 0 && this.hasPendingSyncRequest && !this.isSyncingMetadata && !this.pendingCooldownTimer) {
        this.hasPendingSyncRequest = false;
        this.pendingCooldownTimer = setTimeout(() => {
          this.pendingCooldownTimer = null;
          this.syncMetadataToTelegram().catch(() => {});
        }, 5000);
        this.pendingCooldownTimer.unref?.();
      }
    }
  }

  /**
   * Delete message permanently from Telegram Saved Messages
   */
  public async deleteMessageFromTelegram(messageId: number): Promise<boolean> {
    const client = await this.ensureClient();
    if (!client || !this.authState.isConnected) return false;

    try {
      await client.deleteMessages('me', [messageId], { revoke: true });
      console.log(`[DriveGram] Successfully deleted message ${messageId} from Telegram.`);
      return true;
    } catch (e: unknown) {
      console.error(`[DriveGram] Error deleting message ${messageId} from Telegram:`, e);
      return false;
    }
  }

  /**
   * Uploads an image buffer or file from URL as a Cover to Telegram Saved Messages
   */
  public async uploadCoverToTelegram(
    imageUrlOrBuffer: string | Buffer,
    title: string,
    tag: string = 'youtube_cover'
  ): Promise<{ messageId?: number; filePath?: string; success: boolean }> {
    const uploadsBase = process.env.DRIVEGRAM_UPLOADS_DIR || process.env.UPLOADS_DIR || path.join(path.dirname(__filename), '..', 'uploads');
    const coversDir = path.join(uploadsBase, 'covers');
    if (!fs.existsSync(coversDir)) {
      fs.mkdirSync(coversDir, { recursive: true });
    }

    const cleanTitle = (title || 'capa').replace(/[/\\?%*:|"<>]/g, '_').trim().slice(0, 50);
    const diskFileName = `cover_${Date.now()}_${Math.random().toString(36).substring(2, 6)}.jpg`;
    const localFilePath = path.join(coversDir, diskFileName);

    let buffer: Buffer | null = null;

    if (Buffer.isBuffer(imageUrlOrBuffer)) {
      buffer = imageUrlOrBuffer;
    } else if (typeof imageUrlOrBuffer === 'string') {
      if (imageUrlOrBuffer.startsWith('data:image')) {
        const base64Data = imageUrlOrBuffer.split(',')[1];
        if (base64Data) buffer = Buffer.from(base64Data, 'base64');
      } else if (imageUrlOrBuffer.startsWith('/api/covers/local/')) {
        const cleanName = path.basename(imageUrlOrBuffer.split('?')[0]);
        const locPath = path.join(coversDir, cleanName);
        if (fs.existsSync(locPath)) {
          buffer = fs.readFileSync(locPath);
        }
      } else if (imageUrlOrBuffer.startsWith('http://') || imageUrlOrBuffer.startsWith('https://')) {
        try {
          const headers: Record<string, string> = {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
            'Accept': 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8'
          };
          if (imageUrlOrBuffer.includes('media-amazon.com') || imageUrlOrBuffer.includes('imdb')) {
            headers['Referer'] = 'https://www.imdb.com/';
          }
          const res = await fetch(imageUrlOrBuffer, { headers });
          if (res.ok) {
            buffer = Buffer.from(await res.arrayBuffer());
          }
        } catch (e: unknown) {
          console.warn(`[DriveGram Telegram] Could not download cover from URL ${imageUrlOrBuffer}:`, getErrorMessage(e));
        }
      } else if (fs.existsSync(imageUrlOrBuffer)) {
        buffer = fs.readFileSync(imageUrlOrBuffer);
      }
    }

    if (!buffer || buffer.length === 0) {
      return { success: false };
    }

    // Save locally to cache directory
    fs.writeFileSync(localFilePath, buffer);

    // If connected to Telegram, send directly to Saved Messages
    const client = await this.ensureClient();
    if (client && this.authState.isConnected) {
      try {
        let message: Api.Message;
        try {
          message = await client.sendFile('me', {
            file: localFilePath,
            caption: `🖼️ #drivegram_cover #${tag}\n📌 ${title}\n📅 ${new Date().toLocaleString('pt-BR')}`
          });
        } catch (photoErr: unknown) {
          if (asTelegramError(photoErr).errorMessage === 'IMAGE_PROCESS_FAILED') {
            message = await client.sendFile('me', {
              file: localFilePath,
              forceDocument: true,
              caption: `🖼️ #drivegram_cover #${tag}\n📌 ${title}\n📅 ${new Date().toLocaleString('pt-BR')}`
            });
          } else {
            throw photoErr;
          }
        }

        // Also save indexed cache by messageId
        const tgCachedPath = path.join(coversDir, `cover_tg_${message.id}_${diskFileName}`);
        try {
          fs.copyFileSync(localFilePath, tgCachedPath);
        } catch (e) {}

        console.log(`[DriveGram Telegram] Successfully saved cover for "${title}" to Telegram (Message ID: ${message.id})`);
        return {
          messageId: message.id,
          filePath: diskFileName,
          success: true
        };
      } catch (tgErr: unknown) {
        console.error(`[DriveGram Telegram] Failed to upload cover to Telegram:`, tgErr);
      }
    }

    // Saved to local cache (pending or offline)
    return {
      filePath: diskFileName,
      success: true
    };
  }

  /**
   * Download media purely into memory buffer without creating/writing any file to disk
   */
  public async getMediaBufferInMemory(messageId: number): Promise<Buffer | null> {
    const client = await this.ensureClient();
    if (!client || !this.authState.isConnected) return null;

    try {
      const messages = await client.getMessages('me', { ids: [messageId] });
      const msg = (messages && messages.length > 0) ? messages[0] : null;
      if (!msg || !msg.media) {
        return null;
      }

      const buffer = await client.downloadMedia(msg) as Buffer;
      return buffer || null;
    } catch (e: unknown) {
      console.error(`[DriveGram] Error fetching media in-memory for message ${messageId}:`, e);
      return null;
    }
  }

  /**
   * Direct cloud streaming from Telegram MTProto to HTTP response without disk writing
   */
  public async streamMediaDirect(
    messageId: number,
    start: number,
    end: number,
    fileSize: number,
    mimeType: string,
    res: StreamResponseLike,
    chatId: string | number = 'me'
  ): Promise<boolean> {
    const client = await this.ensureClient();
    if (!client || !this.authState.isConnected) return false;

    try {
      // ---- FileLocation Cache ----
      // On every HTTP Range request the browser sends, we used to call getMessages() which adds
      // ~200-500ms of Telegram MTProto RTT before we can start piping any bytes. The cache avoids
      // this: after the first Range request resolves the fileLocation, all subsequent requests
      // (seeks, buffering, etc.) reuse it directly. Cache TTL is 30 minutes.
      const { Api } = await import('telegram');
      let fileLocation: Api.TypeInputFileLocation | null = null;
      let dcId: number | undefined = undefined;
      let isPhotoLocation = false;
      let hasExactSize = fileSize > 0;
      const hasRangeHeader = Boolean(res.req?.headers?.range);

      const cached = this.getCachedFileLocation(messageId);
      if (cached) {
        fileLocation = cached.fileLocation as Api.TypeInputFileLocation;
        dcId = cached.dcId;
        isPhotoLocation = fileLocation.className === 'InputPhotoFileLocation';
        if (cached.fileSize > 0) {
          fileSize = cached.fileSize;
          hasExactSize = true;
        } else if (isPhotoLocation) {
          hasExactSize = false;
        }
      } else {
        // Cache miss → fetch from Telegram and populate cache
        const targetChat = chatId || 'me';
        const messages = await client.getMessages(targetChat, { ids: [messageId] });
        const msg = (messages && messages.length > 0) ? messages[0] : null;
        if (!msg || !msg.media) {
          console.warn(`[DriveGram Direct Stream] Mensagem #${messageId} não encontrada ou sem mídia no chat "${targetChat}".`);
          return false;
        }

        const media = msg.media as unknown as TelegramMediaLike;

        if (media?.document || media?.className === 'MessageMediaDocument') {
          const doc = (media.document || media) as TelegramDocumentLike;
          fileLocation = new Api.InputDocumentFileLocation({
            id: doc.id,
            accessHash: doc.accessHash,
            fileReference: doc.fileReference,
            thumbSize: ''
          });
          dcId = doc.dcId;
          const actualDocSize = toJsNumber(doc.size);
          if (actualDocSize > 0) {
            fileSize = actualDocSize;
            hasExactSize = true;
          }
        } else if (media?.photo || media?.className === 'MessageMediaPhoto') {
          const photo = (media.photo || media) as TelegramPhotoLike;
          const lastSize = (photo.sizes || []).at(-1);
          fileLocation = new Api.InputPhotoFileLocation({
            id: photo.id,
            accessHash: photo.accessHash,
            fileReference: photo.fileReference,
            thumbSize: lastSize?.type || 's'
          });
          dcId = photo.dcId;
          isPhotoLocation = true;
          // Telegram re-encodes photos on upload, so prefer Telegram's real byte size over pre-upload DB size
          const progressiveLast = Array.isArray(lastSize?.sizes) && lastSize.sizes.length > 0
            ? lastSize.sizes[lastSize.sizes.length - 1]
            : 0;
          const actualPhotoSize = typeof lastSize?.size === 'number' && lastSize.size > 0
            ? lastSize.size
            : (typeof progressiveLast === 'number' && progressiveLast > 0 ? progressiveLast : 0);
          if (actualPhotoSize > 0) {
            fileSize = actualPhotoSize;
            hasExactSize = true;
          } else {
            fileSize = 0;
            hasExactSize = false;
          }
        }

        if (!fileLocation) {
          return false;
        }

        // Store in cache for subsequent Range requests in this session
        this.fileLocationCache.set(messageId, {
          fileLocation,
          dcId,
          fileSize
        });
      }

      // Recompute bounds using the reconciled Telegram media size so Content-Length never overshoots EOF
      if (fileSize > 0 && (!hasRangeHeader || end <= 0 || end >= fileSize)) {
        end = fileSize - 1;
      } else if (fileSize === 0 && end <= 0) {
        end = start + (20 * 1024 * 1024);
      }
      if (start > end && fileSize > 0) {
        start = Math.max(0, fileSize - 1);
      }
      const effectiveContentLength = Math.max(0, (end - start) + 1);

      // Telegram MTProto upload.getFile strictly requires offset to be divisible by limit (CHUNK_SIZE)
      // unless precise: true is used, and chunks must be powers of 2.
      // 512 KB chunks = fewer round-trips per video segment vs. the previous 128 KB.
      const CHUNK_SIZE = TelegramService.STREAM_CHUNK_SIZE;
      const alignedStart = Math.floor(start / CHUNK_SIZE) * CHUNK_SIZE;
      const skipPrefix = start - alignedStart;

      const sendHeadersIfNeeded = () => {
        if (!res.headersSent) {
          const commonHeaders: Record<string, string | number> = {
            'Accept-Ranges': 'bytes',
            'Content-Type': mimeType || 'application/octet-stream',
            ...getCorsHeadersForOrigin(res.req?.headers?.origin, true),
            'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
            'Access-Control-Allow-Headers': 'Range, Content-Type, Authorization, X-Adult-Vault-Token',
            'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges, Content-Type',
            'Cache-Control': 'no-cache'
          };

          if (isPhotoLocation && !hasRangeHeader) {
            if (hasExactSize && fileSize > 0) {
              commonHeaders['Content-Length'] = fileSize;
            }
            res.writeHead(200, commonHeaders);
          } else {
            commonHeaders['Content-Range'] = `bytes ${start}-${end}/${fileSize || effectiveContentLength}`;
            commonHeaders['Content-Length'] = effectiveContentLength;
            res.writeHead(206, commonHeaders);
          }
        }
      };

      try {
        let currentOffset = alignedStart;
        let skipped = 0;
        let bytesSent = 0;
        let migrateAttempts = 0;
        let floodAttempts = 0;
        let sender: TelegramSenderLike | undefined = dcId ? ((await client.getSender(dcId)) as unknown as TelegramSenderLike) : undefined;
        const uploadClient = client as unknown as TelegramUploadClientLike;
        const internalClient = client as unknown as TelegramClientInternals;

        while (bytesSent < effectiveContentLength) {
          if (res.destroyed || res.closed || res.writableEnded) break;

          // Pipeline Prefetch: dispara requisições antecipadas dos próximos chunks em paralelo
          for (let p = 1; p <= TelegramService.STREAM_PREFETCH_AHEAD; p++) {
            const nextOffset = currentOffset + (p * CHUNK_SIZE);
            if (nextOffset < alignedStart + effectiveContentLength + (CHUNK_SIZE * 2)) {
              const prefetchKey = this.getStreamChunkCacheKey(messageId, nextOffset);
              if (!this.streamChunkCache.has(prefetchKey) && !this.streamChunkCache.hasInFlight(prefetchKey)) {
                this.fetchSingleStreamChunk(uploadClient, Api, fileLocation, messageId, nextOffset, sender, dcId).catch(() => {});
              }
            }
          }

          let chunk: Buffer | null = null;
          try {
            chunk = await this.fetchSingleStreamChunk(
              uploadClient,
              Api,
              fileLocation,
              messageId,
              currentOffset,
              sender,
              dcId
            );

            if (!chunk || chunk.length === 0) {
              break; // EOF
            }
          } catch (invokeErr: unknown) {
            const tgErr = asTelegramError(invokeErr);
            const floodWaitSec = Number(tgErr.seconds || 0);
            if (
              (tgErr.errorMessage === 'FLOOD' || getErrorMessage(invokeErr, '').includes('FLOOD_WAIT')) &&
              floodWaitSec > 0 &&
              floodAttempts < 3
            ) {
              floodAttempts++;
              const waitMs = Math.min(floodWaitSec * 1000, 30000);
              console.warn(`[DriveGram Direct Stream] FLOOD_WAIT ${floodWaitSec}s for msg ${messageId} (tentativa ${floodAttempts}/3). Aguardando ${waitMs}ms...`);
              await new Promise(r => setTimeout(r, waitMs));
              continue;
            }
            if (tgErr.errorMessage === 'FILEREF_UPGRADE_NEEDED' || tgErr.name === 'FileMigrateError') {
              // Invalidate the cache: fileReference is stale and needs to be refreshed
              this.evictFileLocationCache(messageId);
              if (tgErr.newDc && migrateAttempts < 3) {
                migrateAttempts++;
                sender = (await client.getSender(tgErr.newDc)) as unknown as TelegramSenderLike;
                continue;
              }
            }

            // If LIMIT_INVALID occurs, fall back to GramJS internal iterDownload
            if (tgErr.errorMessage === 'LIMIT_INVALID' || getErrorMessage(invokeErr, '').includes('LIMIT_INVALID')) {
              console.warn(`[DriveGram Direct Stream] LIMIT_INVALID for msg ${messageId}. Falling back to GramJS iterDownload...`);
              try {
                const iter = internalClient.iterDownload?.({
                  file: fileLocation,
                  offset: toBigInt(alignedStart + bytesSent),
                  requestSize: CHUNK_SIZE,
                  dcId: dcId || sender?.dcId,
                });
                if (!iter) throw invokeErr;
                for await (const iterChunk of iter) {
                  if (res.destroyed || res.closed || res.writableEnded) break;
                  let dataToSend = iterChunk;
                  if (skipped < skipPrefix) {
                    const needToSkip = skipPrefix - skipped;
                    if (dataToSend.length <= needToSkip) {
                      skipped += dataToSend.length;
                      continue;
                    } else {
                      dataToSend = dataToSend.subarray(needToSkip);
                      skipped = skipPrefix;
                    }
                  }
                  const remaining = effectiveContentLength - bytesSent;
                  if (remaining <= 0) break;
                  const toSend = dataToSend.length > remaining ? dataToSend.subarray(0, remaining) : dataToSend;
                  sendHeadersIfNeeded();
                  const canWrite = res.write(toSend);
                  bytesSent += toSend.length;

                  if (!canWrite && !res.destroyed && !res.writableEnded) {
                    await new Promise<void>((resolve) => {
                      const onDrain = () => { cleanup(); resolve(); };
                      const onClose = () => { cleanup(); resolve(); };
                      const cleanup = () => {
                        res.removeListener('drain', onDrain);
                        res.removeListener('close', onClose);
                      };
                      res.once('drain', onDrain);
                      res.once('close', onClose);
                    });
                  }

                  if (bytesSent >= effectiveContentLength) break;
                }
                if (!res.writableEnded && !res.destroyed) res.end();
                return true;
              } catch (iterErr: unknown) {
                console.error(`[DriveGram Direct Stream] iterDownload fallback also failed for msg ${messageId}:`, getErrorMessage(iterErr));
                throw invokeErr;
              }
            }

            throw invokeErr;
          }

          currentOffset += chunk.length;

          let dataToSend = chunk;
          if (skipped < skipPrefix) {
            const needToSkip = skipPrefix - skipped;
            if (dataToSend.length <= needToSkip) {
              skipped += dataToSend.length;
              continue;
            } else {
              dataToSend = dataToSend.subarray(needToSkip);
              skipped = skipPrefix;
            }
          }

          const remaining = effectiveContentLength - bytesSent;
          if (remaining <= 0) break;
          const chunkToSend = dataToSend.length > remaining ? dataToSend.subarray(0, remaining) : dataToSend;

          sendHeadersIfNeeded();
          const canWriteMore = res.write(chunkToSend);
          bytesSent += chunkToSend.length;

          // Backpressure handling: aguarda drain antes de continuar buscando novos chunks do Telegram
          if (!canWriteMore && !res.destroyed && !res.writableEnded) {
            await new Promise<void>((resolve) => {
              const onDrain = () => { cleanup(); resolve(); };
              const onClose = () => { cleanup(); resolve(); };
              const cleanup = () => {
                res.removeListener('drain', onDrain);
                res.removeListener('close', onClose);
              };
              res.once('drain', onDrain);
              res.once('close', onClose);
            });
          }

          if (chunk.length < CHUNK_SIZE) {
            break; // last chunk reached
          }
        }

        if (!res.writableEnded && !res.destroyed) res.end();
        return true;
      } catch (streamErr: unknown) {
        console.warn(`[DriveGram Direct Stream] error for msg ${messageId}:`, getErrorMessage(streamErr));
        if (res.headersSent && !res.writableEnded && !res.destroyed) try { res.end(); } catch (_) {}
        return false;
      }
    } catch (e: unknown) {
      console.error(`[DriveGram] Error in streamMediaDirect for message ${messageId}:`, e);
      if (!res.writableEnded && !res.destroyed) try { res.end(); } catch (_) {}
      return false;
    }
  }

  public async deleteMultipleMessagesFromTelegram(messageIds: number[]): Promise<boolean> {
    const client = await this.ensureClient();
    if (!client || !this.authState.isConnected || messageIds.length === 0) return false;

    try {
      await client.deleteMessages('me', messageIds, { revoke: true });
      console.log(`[DriveGram] Successfully deleted ${messageIds.length} messages from Telegram.`);
      return true;
    } catch (e: unknown) {
      console.error(`[DriveGram] Error deleting multiple messages from Telegram:`, e);
      return false;
    }
  }

  /**
   * Scan and import all existing media/files from Telegram Saved Messages into DriveGram
   */
  public async scanAndImportSavedMessages(limit = 200): Promise<{ success: boolean; importedCount: number; message: string }> {
    const client = await this.ensureClient();
    if (!client || !this.authState.isConnected) {
      return { success: false, importedCount: 0, message: 'Telegram não conectado para importação.' };
    }

    try {
      const messages = await client.getMessages('me', { limit });
      let importedCount = 0;

      const allFolders = db.getAllFolders();
      let importedFolder = allFolders.find(f => f.name === '📥 Importados do Telegram' && !f.isTrash);
      if (!importedFolder) {
        importedFolder = db.createFolder('📥 Importados do Telegram', null, '#0088cc');
      }

      const existingFiles = db.getAllFiles();
      const existingMessageIds = new Set(existingFiles.map(f => f.telegramMeta?.messageId).filter(Boolean));

      for (const msg of messages) {
        if (!msg.media || existingMessageIds.has(msg.id)) continue;

        let fileName = '';
        let fileSize = 0;
        let mimeType = 'application/octet-stream';
        let mediaDuration: number | undefined;

        const media = msg.media as unknown as TelegramMediaLike;
        if (media.document) {
          const doc = media.document;
          fileSize = toJsNumber(doc.size);
          mimeType = doc.mimeType || 'application/octet-stream';
          const nameAttr = doc.attributes?.find((a: TelegramDocumentAttrLike) => a.fileName);
          fileName = nameAttr?.fileName || `documento_${msg.id}`;
          const durationAttr = doc.attributes?.find((a: TelegramDocumentAttrLike) => a.duration !== undefined);
          if (durationAttr && typeof durationAttr.duration === 'number') {
            mediaDuration = Math.round(durationAttr.duration);
          }
        } else if (media.photo) {
          fileName = `foto_${msg.id}.jpg`;
          mimeType = 'image/jpeg';
          fileSize = 1024 * 500;
        } else {
          continue;
        }

        const ext = path.extname(fileName).toLowerCase().replace('.', '') || (mimeType.includes('video') ? 'mp4' : mimeType.includes('audio') ? 'mp3' : 'bin');
        let fileType: FileType = 'other';
        if (['mp4', 'mkv', 'avi', 'mov', 'webm', 'm4v'].includes(ext) || mimeType.includes('video')) fileType = 'video';
        else if (['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac'].includes(ext) || mimeType.includes('audio')) fileType = 'audio';
        else if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg'].includes(ext) || mimeType.includes('image')) fileType = 'image';
        else if (['pdf'].includes(ext) || mimeType.includes('pdf')) fileType = 'pdf';
        else if (['cbr', 'cbz', 'cbt', 'cb7'].includes(ext)) fileType = 'comic';
        else if (['epub', 'mobi', 'azw', 'azw3'].includes(ext)) fileType = 'ebook';
        else if (['zip', 'rar', '7z', 'tar', 'gz'].includes(ext)) fileType = 'archive';

        db.createFile({
          name: fileName,
          parentId: importedFolder.id,
          size: fileSize,
          mimeType: mimeType,
          extension: ext,
          type: fileType,
          duration: mediaDuration,
          telegramMeta: {
            messageId: msg.id,
            chatId: 'me',
            fileSize: fileSize,
            mimeType: mimeType,
            uploadDate: new Date(msg.date * 1000).toISOString(),
            isUploadedToTelegram: true
          }
        });

        existingMessageIds.add(msg.id);
        importedCount++;
      }

      return {
        success: true,
        importedCount,
        message: importedCount > 0 
          ? `${importedCount} arquivo(s) importados com sucesso para a pasta "📥 Importados do Telegram"!` 
          : 'Nenhum novo arquivo encontrado para importar nas Mensagens Salvas.'
      };
    } catch (e: unknown) {
      console.error('Error scanning saved messages:', e);
      return { success: false, importedCount: 0, message: getErrorMessage(e, 'Erro ao escanear mensagens salvas') };
    }
  }

  /**
   * Escaneia as Mensagens Salvas ('me'), identifica arquivos e compara com o manifesto de metadados local
   */
  public async auditSavedMessages(limit = 500): Promise<SavedAuditResult> {
    const client = await this.ensureClient();
    if (!client || !this.authState.isConnected) {
      return {
        success: false,
        telegramTotalFiles: 0,
        manifestTotalFiles: db.getAllFiles().length,
        missingCount: 0,
        missingFiles: [],
        message: 'Telegram não conectado para auditoria.'
      };
    }

    try {
      const messages = await client.getMessages('me', { limit });
      const localFiles = db.getAllFiles();
      const existingMessageIds = new Set(localFiles.map(f => f.telegramMeta?.messageId).filter(Boolean));
      const allFolders = db.getAllFolders();

      const missingFiles: SavedAuditItem[] = [];
      let telegramTotalFiles = 0;

      for (const msg of messages) {
        const caption = msg.message || '';
        // Ignora mensagens que são manifestos de metadados
        if (caption.includes('#drivegram_metadata_sync')) {
          continue;
        }

        if (!msg.media) continue;

        let fileName = '';
        let fileSize = 0;
        let mimeType = 'application/octet-stream';

        const media = msg.media as unknown as TelegramMediaLike;
        if (media.document) {
          const doc = media.document;
          fileSize = toJsNumber(doc.size);
          mimeType = doc.mimeType || 'application/octet-stream';
          const nameAttr = doc.attributes?.find((a: TelegramDocumentAttrLike) => a.fileName);
          fileName = nameAttr?.fileName || '';
          
          if (fileName === 'drivegram_metadata.json') {
            continue;
          }
        } else if (media.photo) {
          fileName = `foto_${msg.id}.jpg`;
          mimeType = 'image/jpeg';
          fileSize = 1024 * 500;
        } else {
          continue;
        }

        telegramTotalFiles++;

        const isDriveGramTagged = caption.includes('DriveGram File') || caption.includes('📁 DriveGram') || caption.includes('🎙️ Podcast');

        // Extrair nome da legenda se disponível
        const nameMatch = caption.match(/📄\s*Nome:\s*(.+)/i);
        if (nameMatch && nameMatch[1]?.trim()) {
          fileName = nameMatch[1].trim();
        } else if (!fileName) {
          fileName = `arquivo_${msg.id}`;
        }

        // 1. Extrair metadados estruturados ou linhas da legenda
        let suggestedPath: string[] | undefined = undefined;
        let suggestedFolderId: string | null = null;
        let suggestedFolderName: string | undefined = undefined;

        const metaTagMatch = caption.match(/#drivegram_meta:(\{.*?\})/);
        if (metaTagMatch) {
          try {
            const parsed = JSON.parse(metaTagMatch[1]);
            if (Array.isArray(parsed.path) && parsed.path.length > 0) {
              const cleaned: string[] = parsed.path.map((s: unknown) => String(s).trim()).filter(Boolean);
              if (cleaned.length > 0) {
                suggestedPath = cleaned;
                suggestedFolderName = cleaned[cleaned.length - 1];
              }
            }
            if (parsed.pid) {
              suggestedFolderId = parsed.pid;
            }
          } catch (e) {}
        }

        // 2. Extrair caminho hierárquico legível: 📂 Caminho: A / B / C
        if (!suggestedPath || suggestedPath.length === 0) {
          const pathMatch = caption.match(/📂\s*Caminho:\s*(.+)/i);
          if (pathMatch && pathMatch[1]?.trim()) {
            const rawPath = pathMatch[1].trim();
            const segments = rawPath.split('/').map(s => s.trim()).filter(s => s && s.toLowerCase() !== 'raiz' && s.toLowerCase() !== 'root');
            if (segments.length > 0) {
              suggestedPath = segments;
              suggestedFolderName = segments[segments.length - 1];
            }
          }
        }

        // 3. Extrair pasta e pasta ID da legenda se ainda não definido
        const folderMatch = caption.match(/🏷️\s*Pasta(?:\s*Nome)?:\s*(.+)/i);
        if (folderMatch && folderMatch[1]?.trim() && !suggestedFolderName) {
          const rawFolder = folderMatch[1].trim();
          if (rawFolder.toLowerCase() !== 'raiz' && rawFolder.toLowerCase() !== 'root') {
            if (!/^folder-\d+-[a-z0-9]+$/i.test(rawFolder)) {
              suggestedFolderName = rawFolder;
            }
          }
        }

        const folderIdMatch = caption.match(/🔖\s*Pasta\s*ID:\s*([a-zA-Z0-9_-]+)/i);
        if (folderIdMatch && folderIdMatch[1]) {
          suggestedFolderId = folderIdMatch[1].trim();
        }

        if (suggestedFolderId && !suggestedFolderName) {
          const found = allFolders.find(f => f.id === suggestedFolderId);
          if (found) {
            suggestedFolderName = found.name;
          }
        }

        const ext = path.extname(fileName).toLowerCase().replace('.', '') || (mimeType.includes('video') ? 'mp4' : mimeType.includes('audio') ? 'mp3' : 'bin');
        let fileType: FileType = 'other';
        if (['mp4', 'mkv', 'avi', 'mov', 'webm', 'm4v'].includes(ext) || mimeType.includes('video')) fileType = 'video';
        else if (['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac'].includes(ext) || mimeType.includes('audio')) fileType = 'audio';
        else if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg'].includes(ext) || mimeType.includes('image')) fileType = 'image';
        else if (['pdf'].includes(ext) || mimeType.includes('pdf')) fileType = 'pdf';
        else if (['cbr', 'cbz', 'cbt', 'cb7'].includes(ext)) fileType = 'comic';
        else if (['epub', 'mobi', 'azw', 'azw3'].includes(ext)) fileType = 'ebook';
        else if (['zip', 'rar', '7z', 'tar', 'gz'].includes(ext)) fileType = 'archive';

        if (!existingMessageIds.has(msg.id)) {
          missingFiles.push({
            messageId: msg.id,
            date: new Date(msg.date * 1000).toISOString(),
            name: fileName,
            size: fileSize,
            mimeType,
            extension: ext,
            type: fileType,
            suggestedFolderId,
            suggestedFolderName,
            suggestedPath,
            isDriveGramTagged
          });
        }
      }

      return {
        success: true,
        telegramTotalFiles,
        manifestTotalFiles: localFiles.length,
        missingCount: missingFiles.length,
        missingFiles,
        message: missingFiles.length > 0
          ? `Auditoria concluída: ${missingFiles.length} arquivo(s) encontrados nas Mensagens Salvas que não constam no manifesto local.`
          : 'Auditoria concluída: Todos os arquivos das Mensagens Salvas já estão presentes no manifesto local.'
      };
    } catch (e: unknown) {
      console.error('[DriveGram Audit] Erro ao auditar mensagens salvas:', e);
      return {
        success: false,
        telegramTotalFiles: 0,
        manifestTotalFiles: db.getAllFiles().length,
        missingCount: 0,
        missingFiles: [],
        message: getErrorMessage(e, 'Erro ao auditar mensagens salvas no Telegram')
      };
    }
  }

  /**
   * Reconcilia os arquivos faltantes encontrados nas Mensagens Salvas, integrando-os ao banco e atualizando a nuvem
   */
  public async reconcileMissingFiles(options?: { messageIds?: number[] }): Promise<{
    success: boolean;
    addedCount: number;
    addedFoldersCount: number;
    message: string;
  }> {
    const auditRes = await this.auditSavedMessages(1000);
    if (!auditRes.success) {
      return { success: false, addedCount: 0, addedFoldersCount: 0, message: auditRes.message };
    }

    let itemsToReconcile = auditRes.missingFiles;
    if (options?.messageIds && options.messageIds.length > 0) {
      const idSet = new Set(options.messageIds);
      itemsToReconcile = itemsToReconcile.filter(item => idSet.has(item.messageId));
    }

    if (itemsToReconcile.length === 0) {
      return { success: true, addedCount: 0, addedFoldersCount: 0, message: 'Nenhum arquivo faltante selecionado ou encontrado para reconciliação.' };
    }

    let addedCount = 0;
    let addedFoldersCount = 0;
    const allFolders = db.getAllFolders();
    const folderCache = new Map<string, string>(allFolders.map(f => [f.name.toLowerCase(), f.id]));

    let defaultFolder = allFolders.find(f => f.name === '📥 Importados do Telegram' && !f.isTrash);

    for (const item of itemsToReconcile) {
      let targetFolderId: string | null = null;

      // 1. Se possuir caminho completo (ex: Cursos / Programação / Módulo 1), garante a criação de toda a árvore recursiva
      if (item.suggestedPath && item.suggestedPath.length > 0) {
        targetFolderId = db.ensureFolderPath(item.suggestedPath);
        const refreshedFolders = db.getAllFolders();
        refreshedFolders.forEach(f => folderCache.set(f.name.toLowerCase(), f.id));
      } else if (item.suggestedFolderId && allFolders.some(f => f.id === item.suggestedFolderId)) {
        targetFolderId = item.suggestedFolderId;
      } else if (item.suggestedFolderName && !/^folder-\d+-[a-z0-9]+$/i.test(item.suggestedFolderName)) {
        const lower = item.suggestedFolderName.toLowerCase();
        if (folderCache.has(lower)) {
          targetFolderId = folderCache.get(lower)!;
        } else {
          const newFolder = db.createFolder(item.suggestedFolderName, null, '#0284c7');
          targetFolderId = newFolder.id;
          folderCache.set(lower, newFolder.id);
          addedFoldersCount++;
        }
      } else {
        if (!defaultFolder) {
          defaultFolder = db.createFolder('📥 Importados do Telegram', null, '#0088cc');
          addedFoldersCount++;
          folderCache.set(defaultFolder.name.toLowerCase(), defaultFolder.id);
        }
        targetFolderId = defaultFolder.id;
      }

      db.createFile({
        name: item.name,
        parentId: targetFolderId,
        size: item.size,
        mimeType: item.mimeType,
        extension: item.extension,
        type: item.type,
        telegramMeta: {
          messageId: item.messageId,
          chatId: 'me',
          fileSize: item.size,
          mimeType: item.mimeType,
          uploadDate: item.date,
          isUploadedToTelegram: true
        }
      });

      addedCount++;
    }

    // Atualiza o backup de metadados na nuvem do Telegram
    await this.syncMetadataToTelegram({ force: true, skipInitialCheck: true });

    // Notifica os clientes em tempo real (SSE)
    telegramEvents.emit('metadata-updated', {
      source: 'reconcile-saved',
      addedFiles: addedCount,
      addedFolders: addedFoldersCount,
      timestamp: new Date().toISOString()
    });

    return {
      success: true,
      addedCount,
      addedFoldersCount,
      message: `Reconciliação concluída com sucesso! +${addedCount} arquivo(s) e +${addedFoldersCount} pasta(s) integrados ao manifesto e sincronizados com a nuvem.`
    };
  }
}

export const telegramService = new TelegramService();

