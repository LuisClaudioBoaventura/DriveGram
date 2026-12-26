import fs from 'fs';
import path from 'path';
import os from 'os';
import JSZip from 'jszip';
import { createExtractorFromData, createExtractorFromFile } from 'node-unrar-js';
import { fileURLToPath } from 'url';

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

// In-memory cache for page extractions: fileId -> { manifest, cache: Map<pageIndex, { buffer, mimeType }> }
const comicCache = new Map<string, {
  manifest: ComicManifest;
  pageBuffers: Map<number, { buffer: Buffer; mimeType: string }>;
  lastAccessed: number;
}>();

// Clear cache if unused for > 30 minutes
const comicCacheCleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [id, entry] of comicCache.entries()) {
    if (now - entry.lastAccessed > 30 * 60 * 1000) {
      comicCache.delete(id);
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
    } catch (e: any) {
      console.warn('[DriveGram Comic] Warning checking wasm path ' + c + ':', e.message);
    }
  }
  console.warn('[DriveGram Comic] Warning: unrar.wasm not found in candidate paths, relying on fallback');
  return undefined;
}

export const comicService = {
  async getManifest(fileId: string, filePath: string, originalName: string): Promise<ComicManifest> {
    const existing = comicCache.get(fileId);
    if (existing) {
      existing.lastAccessed = Date.now();
      return existing.manifest;
    }

    if (!fs.existsSync(filePath)) {
      throw new Error('Arquivo de HQ/Comic não encontrado no disco');
    }

    const ext = path.extname(originalName).toLowerCase();
    const fileBuffer = fs.readFileSync(filePath);

    let pages: string[] = [];
    let format: 'cbz' | 'cbr' = ext === '.cbr' ? 'cbr' : 'cbz';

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
      }
    } catch (zipErr) {
      // Not a valid ZIP, proceed to try RAR
    }

    // If not ZIP or 0 pages found, try RAR via node-unrar-js
    if (pages.length === 0) {
      try {
        const wasmBinary = findUnrarWasmBinary();
        let extractor: any = null;

        try {
          const arrayBuf = toArrayBuffer(fileBuffer);
          extractor = await createExtractorFromData({ data: arrayBuf, wasmBinary } as any);
        } catch (dataErr: any) {
          console.warn('[DriveGram Comic] createExtractorFromData fallback:', dataErr?.message);
          extractor = await createExtractorFromFile({ filepath: filePath, wasmBinary } as any);
        }

        const list = extractor.getFileList();
        const rarPages: string[] = [];

        const fileHeaders = list?.fileHeaders 
          ? (typeof (list.fileHeaders as any)[Symbol.iterator] === 'function' ? [...list.fileHeaders] : list.fileHeaders)
          : (Array.isArray(list) && list[1] ? [...list[1]] : []);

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
      } catch (rarErr: any) {
        console.error('[DriveGram Comic] Error extracting RAR comic:', rarErr?.message || rarErr);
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

    comicCache.set(fileId, {
      manifest,
      pageBuffers: new Map(),
      lastAccessed: Date.now()
    });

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

    cacheEntry.lastAccessed = Date.now();

    if (pageIndex < 0 || pageIndex >= cacheEntry.manifest.totalPages) {
      throw new Error(`Página ${pageIndex} fora do intervalo (1 a ${cacheEntry.manifest.totalPages})`);
    }

    const cachedPage = cacheEntry.pageBuffers.get(pageIndex);
    if (cachedPage) {
      return cachedPage;
    }

    const pagePath = cacheEntry.manifest.pages[pageIndex];
    const fileBuffer = fs.readFileSync(filePath);
    const fileExt = path.extname(pagePath).toLowerCase();
    
    let mimeType = 'image/jpeg';
    if (fileExt === '.png') mimeType = 'image/png';
    else if (fileExt === '.webp') mimeType = 'image/webp';
    else if (fileExt === '.gif') mimeType = 'image/gif';
    else if (fileExt === '.avif') mimeType = 'image/avif';

    let pageBuffer: Buffer | null = null;

    if (cacheEntry.manifest.format === 'cbz') {
      if (cacheEntry.manifest.totalPages === 1 && IMAGE_EXTENSIONS.has(path.extname(filePath).toLowerCase())) {
        pageBuffer = fileBuffer;
      } else {
        const zip = await JSZip.loadAsync(fileBuffer);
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
      const wasmBinary = findUnrarWasmBinary();
      let extractor: any = null;
      let tempDir: string | null = null;

      try {
        try {
          const arrayBuf = toArrayBuffer(fileBuffer);
          extractor = await createExtractorFromData({ data: arrayBuf, wasmBinary } as any);
        } catch (dataErr: any) {
          console.warn('[DriveGram Comic] createExtractorFromData failed, falling back to temp file extraction:', dataErr?.message);
          tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drivegram-cbr-'));
          extractor = await createExtractorFromFile({ filepath: filePath, targetPath: tempDir, wasmBinary } as any);
        }

        const targetNorm = pagePath.replace(/\\/g, '/').toLowerCase();
        const targetBase = path.basename(pagePath).toLowerCase();

        // Pass function filter to node-unrar-js Extractor so it doesn't fail on slash differences
        const extracted = extractor.extract({
          files: (fileHeader: any) => {
            const fn = (fileHeader?.name || '').replace(/\\/g, '/').toLowerCase();
            return fn === targetNorm || path.basename(fn) === targetBase;
          }
        });

        const filesList: any[] = [];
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

        const fileData = filesList.find((f: any) => {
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
              pageBuffer = fs.readFileSync(resolved);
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
    cacheEntry.pageBuffers.set(pageIndex, result);
    return result;
  }
};
