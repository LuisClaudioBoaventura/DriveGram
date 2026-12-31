import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import JSZip from 'jszip';
import { getSafeFilePath } from './utils/security.js';

export const HASH_COVER_URL_PREFIX = '/api/covers/hash/';
export const HASH_COVER_FILE_REGEX = /^([a-f0-9]{40})\.(jpg|png|webp|gif|avif)$/i;
const HASH_DISK_PREFIX = 'h_';
const DATA_URL_IMAGE_REGEX = /^data:image\/(jpeg|jpg|png|webp|gif|avif);base64,([A-Za-z0-9+/=\r\n\s]+)$/i;

const MIME_TO_EXT: Record<string, string> = {
  jpeg: 'jpg',
  jpg: 'jpg',
  png: 'png',
  webp: 'webp',
  gif: 'gif',
  avif: 'avif',
};

const EXT_TO_MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
};

const COVER_FIELD_KEYS = new Set([
  'coverImage',
  'photoUrl',
  'thumbnail',
  'thumbnailUrl',
  'avatar',
  'poster',
  'Poster',
  'bannerImage',
]);

const COVER_MAP_KEYS = new Set(['sagaCovers', 'bookSagaCovers']);

export function getCoversHashDir(uploadsDir: string): string {
  const dir = path.join(uploadsDir, 'covers');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

export function getMimeForCoverExt(fileName: string): string {
  const ext = path.extname(fileName).toLowerCase().replace('.', '');
  return EXT_TO_MIME[ext] || 'image/jpeg';
}

export function isValidHashCoverName(fileName: string): boolean {
  return HASH_COVER_FILE_REGEX.test(fileName);
}

export function resolveHashCoverDiskPath(uploadsDir: string, hashFileName: string): string {
  const normalized = path.basename((hashFileName || '').trim()).toLowerCase();
  if (!isValidHashCoverName(normalized)) {
    throw new Error('Identificador de capa inválido');
  }
  const coversDir = getCoversHashDir(uploadsDir);
  return getSafeFilePath(coversDir, `${HASH_DISK_PREFIX}${normalized}`);
}

/**
 * Grava uma imagem data:image/...;base64,... em `uploads/covers/h_<sha1>.<ext>` de forma atômica
 * e deduplicada por hash SHA-1. Retorna `/api/covers/hash/<sha1>.<ext>`.
 */
export function persistDataUrlToHash(uploadsDir: string, dataUrl: string): { url: string; fileName: string; rawBytes: number; wroteNew: boolean } | null {
  if (!dataUrl || typeof dataUrl !== 'string') return null;
  const trimmed = dataUrl.trim();
  const match = DATA_URL_IMAGE_REGEX.exec(trimmed);
  if (!match) return null;

  const subtype = match[1].toLowerCase();
  const ext = MIME_TO_EXT[subtype] || 'jpg';
  const base64Body = match[2].replace(/\s+/g, '');
  const buffer = Buffer.from(base64Body, 'base64');
  if (buffer.length < 32) return null;

  const sha1 = crypto.createHash('sha1').update(buffer).digest('hex');
  const fileName = `${sha1}.${ext}`;
  const diskPath = resolveHashCoverDiskPath(uploadsDir, fileName);

  let wroteNew = false;
  if (!fs.existsSync(diskPath) || fs.statSync(diskPath).size === 0) {
    const tempPath = `${diskPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tempPath, buffer);
    try {
      fs.renameSync(tempPath, diskPath);
      wroteNew = true;
    } catch {
      try {
        if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
      } catch {}
      if (!fs.existsSync(diskPath)) {
        fs.writeFileSync(diskPath, buffer);
        wroteNew = true;
      }
    }
  }

  return {
    url: `${HASH_COVER_URL_PREFIX}${fileName}`,
    fileName,
    rawBytes: trimmed.length,
    wroteNew,
  };
}

export function persistBufferToHash(uploadsDir: string, buffer: Buffer, mimeType: string): { url: string; fileName: string; wroteNew: boolean } | null {
  if (!buffer || buffer.length < 32) return null;
  const cleanMime = (mimeType || 'image/jpeg').split(';')[0].trim().toLowerCase();
  const subtype = cleanMime.startsWith('image/') ? cleanMime.slice(6) : 'jpeg';
  const ext = MIME_TO_EXT[subtype];
  if (!ext) return null;

  const sha1 = crypto.createHash('sha1').update(buffer).digest('hex');
  const fileName = `${sha1}.${ext}`;
  const diskPath = resolveHashCoverDiskPath(uploadsDir, fileName);

  let wroteNew = false;
  if (!fs.existsSync(diskPath) || fs.statSync(diskPath).size === 0) {
    const tempPath = `${diskPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tempPath, buffer);
    try {
      fs.renameSync(tempPath, diskPath);
      wroteNew = true;
    } catch {
      try {
        if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
      } catch {}
      if (!fs.existsSync(diskPath)) {
        fs.writeFileSync(diskPath, buffer);
        wroteNew = true;
      }
    }
  }

  return {
    url: `${HASH_COVER_URL_PREFIX}${fileName}`,
    fileName,
    wroteNew,
  };
}

export interface ExternalizeResult {
  changed: boolean;
  convertedCount: number;
  uniqueNewFiles: number;
  bytesSavedInJson: number;
}

/**
 * Converte in-place todas as capas `data:image/*;base64,...` dentro do objeto do banco
 * para `/api/covers/hash/<sha1>.<ext>`, deduplicando automaticamente imagens idênticas.
 * Ignora `settings` e `adultVaultSettings`.
 */
export function externalizeCoversInData(data: unknown, uploadsDir: string): ExternalizeResult {
  let convertedCount = 0;
  let uniqueNewFiles = 0;
  let bytesSavedInJson = 0;

  if (!data || typeof data !== 'object') {
    return { changed: false, convertedCount, uniqueNewFiles, bytesSavedInJson };
  }

  const processString = (val: unknown): string | null => {
    if (typeof val !== 'string' || val.length < 64) return null;
    if (val.charCodeAt(0) !== 100 || !val.startsWith('data:image/')) return null;
    const saved = persistDataUrlToHash(uploadsDir, val);
    if (!saved) return null;
    convertedCount++;
    if (saved.wroteNew) uniqueNewFiles++;
    bytesSavedInJson += Math.max(0, saved.rawBytes - saved.url.length);
    return saved.url;
  };

  const walk = (node: unknown, insideCoverMap = false) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        const item = node[i];
        if (item && typeof item === 'object') {
          walk(item, false);
        }
      }
      return;
    }

    const record = node as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      const val = record[key];
      if (insideCoverMap && typeof val === 'string') {
        const replaced = processString(val);
        if (replaced) record[key] = replaced;
      } else if (COVER_FIELD_KEYS.has(key) && typeof val === 'string') {
        const replaced = processString(val);
        if (replaced) record[key] = replaced;
      } else if (COVER_MAP_KEYS.has(key) && val && typeof val === 'object') {
        walk(val, true);
      } else if (val && typeof val === 'object') {
        walk(val, false);
      }
    }
  };

  const rootRecord = data as Record<string, unknown>;
  for (const topKey of Object.keys(rootRecord)) {
    if (topKey === 'settings' || topKey === 'adultVaultSettings' || topKey === '__proto__' || topKey === 'constructor' || topKey === 'prototype') {
      continue;
    }
    const section = rootRecord[topKey];
    if (COVER_MAP_KEYS.has(topKey) && section && typeof section === 'object') {
      walk(section, true);
    } else if (section && typeof section === 'object') {
      walk(section, false);
    }
  }

  return {
    changed: convertedCount > 0,
    convertedCount,
    uniqueNewFiles,
    bytesSavedInJson,
  };
}

export function collectReferencedCoverFiles(data: unknown): Set<string> {
  const referenced = new Set<string>();
  if (!data || typeof data !== 'object') return referenced;

  const walk = (node: unknown) => {
    if (!node) return;
    if (typeof node === 'string') {
      if (node.startsWith(HASH_COVER_URL_PREFIX)) {
        const name = node.slice(HASH_COVER_URL_PREFIX.length).split('?')[0].toLowerCase();
        if (isValidHashCoverName(name)) {
          referenced.add(name);
        }
      }
      return;
    }
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) walk(node[i]);
      return;
    }
    if (typeof node === 'object') {
      const record = node as Record<string, unknown>;
      for (const key of Object.keys(record)) {
        if (key === 'settings' || key === 'adultVaultSettings') continue;
        walk(record[key]);
      }
    }
  };

  walk(data);
  return referenced;
}

export function getMissingLocalCoverFiles(uploadsDir: string, referenced: Set<string>): string[] {
  const missing: string[] = [];
  for (const fileName of referenced) {
    try {
      const diskPath = resolveHashCoverDiskPath(uploadsDir, fileName);
      if (!fs.existsSync(diskPath) || fs.statSync(diskPath).size === 0) {
        missing.push(fileName);
      }
    } catch {
      missing.push(fileName);
    }
  }
  return missing;
}

export interface CoversBundleResult {
  fileCount: number;
  zipSizeBytes: number;
  manifestHash: string;
}

/**
 * Empacota todas as capas referenciadas (presentes localmente) em um único arquivo `drivegram_covers.zip`
 * usando modo `STORE` (imagens já são comprimidas; rápido e baixo uso de CPU).
 */
export async function buildCoversZip(
  uploadsDir: string,
  zipPath: string,
  referenced: Set<string>
): Promise<CoversBundleResult> {
  const zip = new JSZip();
  const sortedNames = [...referenced].sort();
  const presentEntries: Array<{ name: string; size: number }> = [];

  for (const name of sortedNames) {
    if (!isValidHashCoverName(name)) continue;
    const diskPath = resolveHashCoverDiskPath(uploadsDir, name);
    if (!fs.existsSync(diskPath)) continue;
    const stat = fs.statSync(diskPath);
    if (stat.size === 0) continue;
    zip.file(name, fs.createReadStream(diskPath), { compression: 'STORE' });
    presentEntries.push({ name, size: stat.size });
  }

  const hashInput = presentEntries.map(e => `${e.name}:${e.size}`).join('|');
  const manifestHash = crypto.createHash('sha1').update(hashInput).digest('hex');

  if (presentEntries.length === 0) {
    return { fileCount: 0, zipSizeBytes: 0, manifestHash };
  }

  const tempZipPath = `${zipPath}.${process.pid}.${Date.now()}.tmp`;
  await new Promise<void>((resolve, reject) => {
    const out = fs.createWriteStream(tempZipPath);
    zip
      .generateNodeStream({ type: 'nodebuffer', streamFiles: true, compression: 'STORE' })
      .on('error', reject)
      .pipe(out)
      .on('finish', resolve)
      .on('error', reject);
  });

  fs.renameSync(tempZipPath, zipPath);
  const zipSizeBytes = fs.statSync(zipPath).size;

  return {
    fileCount: presentEntries.length,
    zipSizeBytes,
    manifestHash,
  };
}

/**
 * Extrai com segurança (anti Zip-Slip estrito) capas de um arquivo `drivegram_covers.zip`
 * para `uploads/covers/h_<sha1>.<ext>`, ignorando arquivos já existentes localmente.
 */
export async function extractCoversZip(
  uploadsDir: string,
  zipPath: string
): Promise<{ extractedCount: number; skippedCount: number; rejectedCount: number }> {
  if (!fs.existsSync(zipPath)) {
    throw new Error('Arquivo drivegram_covers.zip não encontrado');
  }
  const zipBuffer = await fs.promises.readFile(zipPath);
  const zip = await JSZip.loadAsync(zipBuffer);

  let extractedCount = 0;
  let skippedCount = 0;
  let rejectedCount = 0;

  for (const [entryName, zipEntry] of Object.entries(zip.files)) {
    if (zipEntry.dir) continue;
    const cleanName = path.basename(entryName).toLowerCase();
    // Bloqueia qualquer nome fora do formato SHA-1 + extensão de imagem permitida
    if (entryName.includes('..') || entryName.includes('/') || entryName.includes('\\') || !isValidHashCoverName(cleanName)) {
      rejectedCount++;
      continue;
    }

    const diskPath = resolveHashCoverDiskPath(uploadsDir, cleanName);
    if (fs.existsSync(diskPath) && fs.statSync(diskPath).size > 0) {
      skippedCount++;
      continue;
    }

    const buf = await zipEntry.async('nodebuffer');
    if (buf.length < 32 || buf.length > 15 * 1024 * 1024) {
      rejectedCount++;
      continue;
    }

    // Valida integridade pelo próprio hash SHA-1 do nome do arquivo
    const expectedHash = cleanName.split('.')[0];
    const actualHash = crypto.createHash('sha1').update(buf).digest('hex');
    if (actualHash !== expectedHash) {
      rejectedCount++;
      continue;
    }

    const tempPath = `${diskPath}.${process.pid}.${Date.now()}.tmp`;
    await fs.promises.writeFile(tempPath, buf);
    await fs.promises.rename(tempPath, diskPath);
    extractedCount++;
  }

  return { extractedCount, skippedCount, rejectedCount };
}

/**
 * Remove capas locais `h_*.<ext>` não referenciadas por nenhum item no banco (com período de carência).
 */
export function pruneOrphanCovers(uploadsDir: string, referenced: Set<string>, graceMs: number = 24 * 60 * 60 * 1000): number {
  const coversDir = getCoversHashDir(uploadsDir);
  const now = Date.now();
  let removed = 0;

  for (const entry of fs.readdirSync(coversDir)) {
    if (!entry.startsWith(HASH_DISK_PREFIX)) continue;
    const hashName = entry.slice(HASH_DISK_PREFIX.length).toLowerCase();
    if (!isValidHashCoverName(hashName)) continue;
    if (referenced.has(hashName)) continue;

    try {
      const fullPath = getSafeFilePath(coversDir, entry);
      const stat = fs.statSync(fullPath);
      if (now - stat.mtimeMs >= graceMs) {
        fs.unlinkSync(fullPath);
        removed++;
      }
    } catch {}
  }

  return removed;
}

export function getCoversStats(uploadsDir: string, data: unknown): {
  referencedCount: number;
  localPresentCount: number;
  missingLocalCount: number;
  localDiskBytes: number;
  remainingDataUrlCount: number;
} {
  const referenced = collectReferencedCoverFiles(data);
  let localPresentCount = 0;
  let localDiskBytes = 0;
  let missingLocalCount = 0;

  for (const fileName of referenced) {
    try {
      const diskPath = resolveHashCoverDiskPath(uploadsDir, fileName);
      if (fs.existsSync(diskPath)) {
        localPresentCount++;
        localDiskBytes += fs.statSync(diskPath).size;
      } else {
        missingLocalCount++;
      }
    } catch {
      missingLocalCount++;
    }
  }

  let remainingDataUrlCount = 0;
  const countDataUrls = (node: unknown) => {
    if (!node) return;
    if (typeof node === 'string') {
      if (node.startsWith('data:image/')) remainingDataUrlCount++;
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) countDataUrls(item);
      return;
    }
    if (typeof node === 'object') {
      const record = node as Record<string, unknown>;
      for (const k of Object.keys(record)) {
        if (k === 'settings' || k === 'adultVaultSettings') continue;
        countDataUrls(record[k]);
      }
    }
  };
  countDataUrls(data);

  return {
    referencedCount: referenced.size,
    localPresentCount,
    missingLocalCount,
    localDiskBytes,
    remainingDataUrlCount,
  };
}
