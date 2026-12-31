import fs from 'fs';
import path from 'path';
import os from 'os';
import JSZip from 'jszip';
import { createExtractorFromData, createExtractorFromFile, type ArcFile, type Extractor, type FileHeader } from 'node-unrar-js';
import { fileURLToPath } from 'url';
import { getErrorMessage } from './utils/errors.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Natural sort for comic book pages (e.g. 1.jpg, 2.jpg, 10.jpg, 01_02.png)
function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.avif']);

export interface ComicManifest {
  id: string;
  filename: string;
  totalPages: number;
  pages: string[];
  format: 'cbz' | 'cbr';
}

// Bounded O(1) LRU cache for comic manifests and extracted page buffers
const MAX_CACHED_COMICS = 6;
const MAX_CACHED_COMIC_BYTES = 128 * 1024 * 1024; // 128 MB total budget across cached pages
const MAX_ZIP_INDEX_CACHE_FILE_BYTES = 32 * 1024 * 1024; // cache parsed JSZip only for CBZs <= 32 MB
const COMIC_CACHE_TTL_MS = 30 * 60 * 1000;

interface ComicCacheEntry {
  manifest: ComicManifest;
  pageBuffers: Map<number, { buffer: Buffer; mimeType: string }>;
  zipInstance?: JSZip;
  lastAccessed: number;
  cachedBytes: number;
}

const comicCache = new Map<string, ComicCacheEntry>();
let totalCachedPageBytes = 0;

function removeComicEntry(id: string): void {
  const entry = comicCache.get(id);
  if (!entry) return;
  totalCachedPageBytes = Math.max(0, totalCachedPageBytes - entry.cachedBytes);
  entry.pageBuffers.clear();
  entry.zipInstance = undefined;
  comicCache.delete(id);
}

function touchComicEntry(id: string, entry: ComicCacheEntry): void {
  entry.lastAccessed = Date.now();
  comicCache.delete(id);
  comicCache.set(id, entry);
}

function evictComicCacheIfNeeded(): void {
  while (comicCache.size > MAX_CACHED_COMICS) {
    const oldestKey = comicCache.keys().next().value;
    if (oldestKey === undefined) break;
    removeComicEntry(oldestKey);
  }
  while (totalCachedPageBytes > MAX_CACHED_COMIC_BYTES && comicCache.size > 0) {
    const oldestKey = comicCache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldest = comicCache.get(oldestKey);
    if (!oldest) break;
    if (comicCache.size === 1 && oldest.pageBuffers.size > 1) {
      // Evict oldest single page from the only cached comic
      const oldestPageKey = oldest.pageBuffers.keys().next().value;
      if (oldestPageKey === undefined) break;
      const oldestPage = oldest.pageBuffers.get(oldestPageKey);
      if (oldestPage) {
        oldest.cachedBytes = Math.max(0, oldest.cachedBytes - oldestPage.buffer.length);
        totalCachedPageBytes = Math.max(0, totalCachedPageBytes - oldestPage.buffer.length);
      }
      oldest.pageBuffers.delete(oldestPageKey);
    } else {
      removeComicEntry(oldestKey);
    }
  }
}

// Clear cache if unused for > 30 minutes
const comicCacheCleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [id, entry] of [...comicCache.entries()]) {
    if (now - entry.lastAccessed > COMIC_CACHE_TTL_MS) {
      removeComicEntry(id);
    }
  }
}, 5 * 60 * 1000);
comicCacheCleanupTimer.unref?.();

function toArrayBuffer(buffer: Buffer): ArrayBuffer {
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer;
}

let cachedWasmBinary: ArrayBuffer | undefined = undefined;

function findUnrarWasmBinary(): ArrayBuffer | undefined {
  if (cachedWasmBinary) return cachedWasmBinary;

  const dir = typeof __dirname !== 'undefined' ? __dirname : process.cwd();
  const dataDir = process.env.DRIVEGRAM_DATA_DIR || '';
  const candidates = [
    path.join(dir, 'unrar.wasm'),
    path.join(process.cwd(), 'unrar.wasm'),
    path.join(dir, 'public', 'unrar.wasm'),
    path.join(dir, '..', 'unrar.wasm'),
    dataDir ? path.join(dataDir, 'unrar.wasm') : '',
    path.join(process.cwd(), 'node_modules', 'node-unrar-js', 'dist', 'js', 'unrar.wasm'),
    path.join(dir, 'node_modules', 'node-unrar-js', 'dist', 'js', 'unrar.wasm'),
    path.join(dir, '..', 'node_modules', 'node-unrar-js', 'dist', 'js', 'unrar.wasm'),
  ].filter(Boolean);

  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) {
        console.log('[DriveGram Comic] Loaded unrar.wasm from:', c);
        const buf = fs.readFileSync(c);
        cachedWasmBinary = toArrayBuffer(buf);
        return cachedWasmBinary;
      }
    } catch (e: unknown) {
      console.warn('[DriveGram Comic] Warning checking wasm path ' + c + ':', getErrorMessage(e));
    }
  }
  console.warn('[DriveGram Comic] Warning: unrar.wasm not found in candidate paths, relying on fallback');
  return undefined;
}

export const comicService = {
  getCacheStats(): { comicCount: number; cachedBytes: number } {
    return { comicCount: comicCache.size, cachedBytes: totalCachedPageBytes };
  },

  clearCache(): void {
    for (const id of [...comicCache.keys()]) {
      removeComicEntry(id);
    }
  },

  async getManifest(fileId: string, filePath: string, originalName: string): Promise<ComicManifest> {
    const existing = comicCache.get(fileId);
    if (existing) {
      touchComicEntry(fileId, existing);
      return existing.manifest;
    }

    let fileStats: fs.Stats;
    try {
      fileStats = await fs.promises.stat(filePath);
    } catch {
      throw new Error('Arquivo de HQ/Comic não encontrado no disco');
    }

    const ext = path.extname(originalName).toLowerCase();
    const fileBuffer = await fs.promises.readFile(filePath);

    let pages: string[] = [];
    let format: 'cbz' | 'cbr' = ext === '.cbr' ? 'cbr' : 'cbz';
    let cachedZipInstance: JSZip | undefined = undefined;

    // Try as ZIP first (many CBRs are actually ZIPs with .cbr extension)
    try {
      const zip = await JSZip.loadAsync(fileBuffer);
      const zipPages: string[] = [];

      zip.forEach((relativePath, file) => {
        if (!file.dir && !relativePath.startsWith('__MACOSX') && !relativePath.includes('/.')) {
          const fileExt = path.extname(relativePath).toLowerCase();
          if (IMAGE_EXTENSIONS.has(fileExt)) {
            zipPages.push(relativePath);
          }
        }
      });

      if (zipPages.length > 0) {
        pages = zipPages.sort(naturalCompare);
        format = 'cbz';
        if (fileStats.size <= MAX_ZIP_INDEX_CACHE_FILE_BYTES) {
          cachedZipInstance = zip;
        }
      }
    } catch (zipErr) {
      // Not a valid ZIP, proceed to try RAR
    }

    // If not ZIP or 0 pages found, try RAR via node-unrar-js
    if (pages.length === 0) {
      try {
        const wasmBinary = findUnrarWasmBinary();
        let extractor: Extractor<Uint8Array> | Extractor | null = null;

        try {
          const arrayBuf = toArrayBuffer(fileBuffer);
          extractor = await createExtractorFromData({ data: arrayBuf, wasmBinary });
        } catch (dataErr: unknown) {
          console.warn('[DriveGram Comic] createExtractorFromData fallback:', getErrorMessage(dataErr));
          extractor = await createExtractorFromFile({ filepath: filePath, wasmBinary });
        }

        const list = extractor.getFileList();
        const rarPages: string[] = [];

        const rawHeaders: unknown = list?.fileHeaders;
        const listUnknown: unknown = list;
        const fileHeaders: FileHeader[] =
          rawHeaders && typeof rawHeaders === 'object' && Symbol.iterator in rawHeaders
            ? [...(rawHeaders as Iterable<FileHeader>)]
            : Array.isArray(listUnknown) && listUnknown[1] && typeof listUnknown[1] === 'object' && Symbol.iterator in listUnknown[1]
              ? [...(listUnknown[1] as Iterable<FileHeader>)]
              : [];

        for (const header of fileHeaders) {
          if (header && !header.flags?.directory && header.name && !header.name.startsWith('__MACOSX') && !header.name.includes('/.')) {
            const fileExt = path.extname(header.name).toLowerCase();
            if (IMAGE_EXTENSIONS.has(fileExt)) {
              rarPages.push(header.name);
            }
          }
        }

        if (rarPages.length > 0) {
          pages = rarPages.sort(naturalCompare);
          format = 'cbr';
        }
      } catch (rarErr: unknown) {
        console.error('[DriveGram Comic] Error extracting RAR comic:', getErrorMessage(rarErr));
      }
    }

    // Single image file fallback
    if (pages.length === 0 && IMAGE_EXTENSIONS.has(ext)) {
      pages = [path.basename(filePath)];
      format = 'cbz';
    }

    if (pages.length === 0) {
      throw new Error('Nenhuma página de imagem encontrada dentro deste arquivo de HQ/CBR.');
    }

    const manifest: ComicManifest = {
      id: fileId,
      filename: originalName,
      totalPages: pages.length,
      pages,
      format
    };

    const entry: ComicCacheEntry = {
      manifest,
      pageBuffers: new Map(),
      zipInstance: cachedZipInstance,
      lastAccessed: Date.now(),
      cachedBytes: 0
    };
    comicCache.set(fileId, entry);
    evictComicCacheIfNeeded();

    return manifest;
  },

  async getPage(fileId: string, filePath: string, originalName: string, pageIndex: number): Promise<{ buffer: Buffer; mimeType: string }> {
    let cacheEntry = comicCache.get(fileId);
    if (!cacheEntry) {
      await this.getManifest(fileId, filePath, originalName);
      cacheEntry = comicCache.get(fileId);
    }

    if (!cacheEntry) {
      throw new Error('Falha ao inicializar HQ');
    }

    touchComicEntry(fileId, cacheEntry);

    if (pageIndex < 0 || pageIndex >= cacheEntry.manifest.totalPages) {
      throw new Error(`Página ${pageIndex} fora do intervalo (1 a ${cacheEntry.manifest.totalPages})`);
    }

    const cachedPage = cacheEntry.pageBuffers.get(pageIndex);
    if (cachedPage) {
      // Promote page recency inside entry LRU map
      cacheEntry.pageBuffers.delete(pageIndex);
      cacheEntry.pageBuffers.set(pageIndex, cachedPage);
      return cachedPage;
    }

    const pagePath = cacheEntry.manifest.pages[pageIndex];
    const fileExt = path.extname(pagePath).toLowerCase();
    
    let mimeType = 'image/jpeg';
    if (fileExt === '.png') mimeType = 'image/png';
    else if (fileExt === '.webp') mimeType = 'image/webp';
    else if (fileExt === '.gif') mimeType = 'image/gif';
    else if (fileExt === '.avif') mimeType = 'image/avif';

    let pageBuffer: Buffer | null = null;

    if (cacheEntry.manifest.format === 'cbz') {
      if (cacheEntry.manifest.totalPages === 1 && IMAGE_EXTENSIONS.has(path.extname(filePath).toLowerCase())) {
        pageBuffer = await fs.promises.readFile(filePath);
      } else {
        let zip = cacheEntry.zipInstance;
        if (!zip) {
          const fileBuffer = await fs.promises.readFile(filePath);
          zip = await JSZip.loadAsync(fileBuffer);
          if (fileBuffer.length <= MAX_ZIP_INDEX_CACHE_FILE_BYTES) {
            cacheEntry.zipInstance = zip;
          }
        }
        const normTarget = pagePath.replace(/\\/g, '/').toLowerCase();
        const baseTarget = path.basename(pagePath).toLowerCase();

        let zipEntry = zip.file(pagePath) || zip.file(pagePath.replace(/\\/g, '/'));
        if (!zipEntry) {
          zip.forEach((relPath, entry) => {
            if (!zipEntry && !entry.dir) {
              const normRel = relPath.replace(/\\/g, '/').toLowerCase();
              if (normRel === normTarget || path.basename(normRel) === baseTarget) {
                zipEntry = entry;
              }
            }
          });
        }
        if (!zipEntry) throw new Error(`Página ${pagePath} não encontrada no arquivo ZIP`);
        pageBuffer = await zipEntry.async('nodebuffer');
      }
    } else {
      const fileBuffer = await fs.promises.readFile(filePath);
      const wasmBinary = findUnrarWasmBinary();
      let extractor: Extractor<Uint8Array> | Extractor | null = null;
      let tempDir: string | null = null;

      try {
        try {
          const arrayBuf = toArrayBuffer(fileBuffer);
          extractor = await createExtractorFromData({ data: arrayBuf, wasmBinary });
        } catch (dataErr: unknown) {
          console.warn('[DriveGram Comic] createExtractorFromData failed, falling back to temp file extraction:', getErrorMessage(dataErr));
          tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drivegram-cbr-'));
          extractor = await createExtractorFromFile({ filepath: filePath, targetPath: tempDir, wasmBinary });
        }

        const targetNorm = pagePath.replace(/\\/g, '/').toLowerCase();
        const targetBase = path.basename(pagePath).toLowerCase();

        // Pass function filter to node-unrar-js Extractor so it doesn't fail on slash differences
        const extracted = extractor.extract({
          files: (fileHeader: FileHeader) => {
            const fn = (fileHeader?.name || '').replace(/\\/g, '/').toLowerCase();
            return fn === targetNorm || path.basename(fn) === targetBase;
          }
        });

        const filesList: Array<ArcFile<Uint8Array>> = [];
        if (extracted?.files) {
          for (const f of extracted.files) {
            if (!f.fileHeader?.flags?.directory) {
              filesList.push(f);
            }
          }
        }

        // If targeted filter yielded 0, extract all files as fallback
        if (filesList.length === 0) {
          console.warn(`[DriveGram Comic] Targeted extraction yielded 0 for "${pagePath}", trying full extraction fallback...`);
          try {
            const fullExtracted = extractor.extract();
            if (fullExtracted?.files) {
              for (const f of fullExtracted.files) {
                if (!f.fileHeader?.flags?.directory) {
                  filesList.push(f);
                }
              }
            }
          } catch (_) {}
        }

        const fileData = filesList.find((f) => {
          const name = (f?.fileHeader?.name || '').replace(/\\/g, '/').toLowerCase();
          return name === targetNorm || path.basename(name) === targetBase;
        }) || filesList[pageIndex] || filesList[0];

        if (fileData?.extraction) {
          pageBuffer = Buffer.from(fileData.extraction);
        } else if (tempDir) {
          const candidatePaths = [
            path.join(tempDir, path.basename(pagePath)),
            path.join(tempDir, path.basename(fileData?.fileHeader?.name || pagePath)),
          ];
          for (const cp of candidatePaths) {
            const resolved = path.resolve(cp);
            if (resolved.startsWith(path.resolve(tempDir) + path.sep) && fs.existsSync(resolved)) {
              pageBuffer = await fs.promises.readFile(resolved);
              break;
            }
          }
        }
      } finally {
        if (tempDir) {
          try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch (_) {}
        }
      }

      if (!pageBuffer || pageBuffer.length === 0) {
        throw new Error(`Página ${pagePath} não encontrada ou não pôde ser extraída do arquivo RAR`);
      }
      console.log(`[DriveGram Comic] Page ${pageIndex} extracted successfully (${pageBuffer.length} bytes)`);
    }

    const result = { buffer: pageBuffer, mimeType };
    if (pageBuffer.length <= MAX_CACHED_COMIC_BYTES) {
      cacheEntry.pageBuffers.set(pageIndex, result);
      cacheEntry.cachedBytes += pageBuffer.length;
      totalCachedPageBytes += pageBuffer.length;
      evictComicCacheIfNeeded();
    }
    return result;
  }
};
