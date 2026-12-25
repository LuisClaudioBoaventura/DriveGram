#!/usr/bin/env node
/**
 * compress-covers.js
 *
 * Otimiza capas locais grandes em `uploads/covers/h_<sha1>.<ext>` usando FFmpeg (libwebp),
 * mantendo nitidez visual (default: max 640px mantendo proporção, qualidade 82),
 * recalculando o SHA-1 e atualizando todas as referências `/api/covers/hash/...` no banco JSON.
 *
 * Uso:
 *   node scripts/compress-covers.js [--min-kb=100] [--max-dim=640] [--quality=82] [--dry-run]
 *   node scripts/compress-covers.js --data-dir="C:\...\com.drivegram.desktop" --uploads-dir="C:\...\uploads"
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { fileURLToPath } from 'url';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.join(__dirname, '..');

function parseArgs(argv) {
  const args = {
    minKb: 100,
    maxDim: 640,
    quality: 82,
    dryRun: false,
    keepOld: false,
    dataDir: process.env.DRIVEGRAM_DATA_DIR || path.join(rootDir, 'data'),
    uploadsDir: process.env.DRIVEGRAM_UPLOADS_DIR || path.join(rootDir, 'uploads'),
  };
  for (const raw of argv) {
    if (raw === '--dry-run') args.dryRun = true;
    else if (raw === '--keep-old') args.keepOld = true;
    else if (raw.startsWith('--min-kb=')) args.minKb = Math.max(10, parseInt(raw.split('=')[1], 10) || 100);
    else if (raw.startsWith('--max-dim=')) args.maxDim = Math.max(200, Math.min(2048, parseInt(raw.split('=')[1], 10) || 640));
    else if (raw.startsWith('--quality=')) args.quality = Math.max(40, Math.min(95, parseInt(raw.split('=')[1], 10) || 82));
    else if (raw.startsWith('--data-dir=')) args.dataDir = raw.slice('--data-dir='.length);
    else if (raw.startsWith('--uploads-dir=')) args.uploadsDir = raw.slice('--uploads-dir='.length);
  }
  return args;
}

const HASH_PREFIX = '/api/covers/hash/';
const HASH_DISK_PREFIX = 'h_';
const HASH_FILE_REGEX = /^([a-f0-9]{40})\.(jpg|png|webp|gif|avif)$/i;

function replaceCoverRefsInObject(node, replacements) {
  let count = 0;
  if (!node) return count;
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      const val = node[i];
      if (typeof val === 'string' && val.startsWith(HASH_PREFIX)) {
        const oldName = val.slice(HASH_PREFIX.length).split('?')[0].toLowerCase();
        if (replacements.has(oldName)) {
          node[i] = `${HASH_PREFIX}${replacements.get(oldName)}`;
          count++;
        }
      } else if (val && typeof val === 'object') {
        count += replaceCoverRefsInObject(val, replacements);
      }
    }
    return count;
  }
  if (typeof node === 'object') {
    for (const key of Object.keys(node)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype' || key === 'settings' || key === 'adultVaultSettings') {
        continue;
      }
      const val = node[key];
      if (typeof val === 'string' && val.startsWith(HASH_PREFIX)) {
        const oldName = val.slice(HASH_PREFIX.length).split('?')[0].toLowerCase();
        if (replacements.has(oldName)) {
          node[key] = `${HASH_PREFIX}${replacements.get(oldName)}`;
          count++;
        }
      } else if (val && typeof val === 'object') {
        count += replaceCoverRefsInObject(val, replacements);
      }
    }
  }
  return count;
}

function collectReferenced(node, out = new Set()) {
  if (!node) return out;
  if (typeof node === 'string') {
    if (node.startsWith(HASH_PREFIX)) {
      const name = node.slice(HASH_PREFIX.length).split('?')[0].toLowerCase();
      if (HASH_FILE_REGEX.test(name)) out.add(name);
    }
    return out;
  }
  if (Array.isArray(node)) {
    for (const item of node) collectReferenced(item, out);
    return out;
  }
  if (typeof node === 'object') {
    for (const k of Object.keys(node)) {
      if (k === 'settings' || k === 'adultVaultSettings') continue;
      collectReferenced(node[k], out);
    }
  }
  return out;
}

async function compressToWebp(inputPath, tempOutputPath, maxDim, quality) {
  await execFileAsync(
    'ffmpeg',
    [
      '-y',
      '-loglevel', 'error',
      '-i', inputPath,
      '-frames:v', '1',
      '-vf', `scale='min(${maxDim},iw)':'min(${maxDim},ih)':force_original_aspect_ratio=decrease`,
      '-c:v', 'libwebp',
      '-quality', String(quality),
      '-compression_level', '6',
      tempOutputPath,
    ],
    { timeout: 30000, windowsHide: true }
  );
}

async function run() {
  const args = parseArgs(process.argv.slice(2));
  const dbPath = path.join(args.dataDir, 'drivegram_data.json');
  const coversDir = path.join(args.uploadsDir, 'covers');
  const minBytes = args.minKb * 1024;

  if (!fs.existsSync(dbPath)) {
    console.error(`Banco não encontrado: ${dbPath}`);
    process.exit(1);
  }
  if (!fs.existsSync(coversDir)) {
    console.error(`Pasta de capas não encontrada: ${coversDir}`);
    process.exit(1);
  }

  // Verifica ffmpeg
  await execFileAsync('ffmpeg', ['-version'], { timeout: 10000, windowsHide: true });

  const entries = fs.readdirSync(coversDir).filter(f => f.startsWith(HASH_DISK_PREFIX));
  const candidates = [];
  let totalBeforeBytes = 0;

  for (const diskName of entries) {
    const hashName = diskName.slice(HASH_DISK_PREFIX.length).toLowerCase();
    if (!HASH_FILE_REGEX.test(hashName)) continue;
    const fullPath = path.join(coversDir, diskName);
    const stat = fs.statSync(fullPath);
    totalBeforeBytes += stat.size;
    if (stat.size >= minBytes) {
      candidates.push({ diskName, hashName, fullPath, size: stat.size });
    }
  }

  console.log(`[compress-covers] Total de capas: ${entries.length} (${(totalBeforeBytes / 1024 / 1024).toFixed(2)} MB)`);
  console.log(`[compress-covers] Candidatas >= ${args.minKb} KB: ${candidates.length} (maxDim=${args.maxDim}px, q=${args.quality}, dryRun=${args.dryRun})`);

  if (candidates.length === 0) {
    console.log('[compress-covers] Nada para comprimir.');
    return;
  }

  const replacements = new Map();
  let compressedCount = 0;
  let failedCount = 0;
  let savedBytes = 0;
  let skippedNotSmaller = 0;

  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    const tmpOut = path.join(coversDir, `_tmp_comp_${process.pid}_${i}.webp`);
    try {
      await compressToWebp(c.fullPath, tmpOut, args.maxDim, args.quality);
      if (!fs.existsSync(tmpOut)) {
        failedCount++;
        continue;
      }
      const outBuf = fs.readFileSync(tmpOut);
      if (outBuf.length < 64 || outBuf.length >= c.size * 0.98) {
        skippedNotSmaller++;
        continue;
      }

      const newSha1 = crypto.createHash('sha1').update(outBuf).digest('hex');
      const newHashName = `${newSha1}.webp`;
      const newDiskPath = path.join(coversDir, `${HASH_DISK_PREFIX}${newHashName}`);

      if (!args.dryRun) {
        if (!fs.existsSync(newDiskPath)) {
          fs.renameSync(tmpOut, newDiskPath);
        }
      }

      replacements.set(c.hashName, newHashName);
      compressedCount++;
      savedBytes += (c.size - outBuf.length);
    } catch (err) {
      failedCount++;
      console.warn(`[compress-covers] Falha em ${c.hashName}: ${err.message}`);
    } finally {
      try {
        if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
      } catch {}
    }

    if ((i + 1) % 25 === 0 || i + 1 === candidates.length) {
      console.log(`[compress-covers] Progresso: ${i + 1}/${candidates.length} (comprimidas: ${compressedCount}, economia parcial: ${(savedBytes / 1024 / 1024).toFixed(2)} MB)`);
    }
  }

  console.log('\n=== RESUMO DA COMPRESSÃO ===');
  console.log({
    candidates: candidates.length,
    compressedCount,
    skippedNotSmaller,
    failedCount,
    savedMB: (savedBytes / 1024 / 1024).toFixed(2),
    estimatedAfterMB: ((totalBeforeBytes - savedBytes) / 1024 / 1024).toFixed(2),
    dryRun: args.dryRun,
  });

  if (args.dryRun || replacements.size === 0) {
    return;
  }

  // Backup obrigatório do DB antes de atualizar referências
  const backupDir = path.join(args.dataDir, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const backupPath = path.join(backupDir, `pre_compress_covers_${Date.now()}.json`);
  fs.copyFileSync(dbPath, backupPath);

  const data = JSON.parse(fs.readFileSync(dbPath, 'utf-8'));
  const updatedRefs = replaceCoverRefsInObject(data, replacements);

  // Invalida hash anterior para forçar novo upload do ZIP compacto na próxima sincronização
  if (data.settings) {
    delete data.settings.lastCoversHash;
  }

  const tmpDb = `${dbPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpDb, JSON.stringify(data), 'utf-8');
  fs.renameSync(tmpDb, dbPath);

  let removedOldFiles = 0;
  if (!args.keepOld) {
    const stillReferenced = collectReferenced(data);
    for (const oldHashName of replacements.keys()) {
      if (stillReferenced.has(oldHashName)) continue;
      const oldDiskPath = path.join(coversDir, `${HASH_DISK_PREFIX}${oldHashName}`);
      try {
        if (fs.existsSync(oldDiskPath)) {
          fs.unlinkSync(oldDiskPath);
          removedOldFiles++;
        }
      } catch {}
    }
  }

  const finalEntries = fs.readdirSync(coversDir).filter(f => f.startsWith(HASH_DISK_PREFIX));
  let finalBytes = 0;
  for (const f of finalEntries) {
    finalBytes += fs.statSync(path.join(coversDir, f)).size;
  }

  console.log('\n=== BANCO ATUALIZADO ===');
  console.log({
    updatedRefs,
    removedOldFiles,
    backupCreated: path.basename(backupPath),
    finalCoverFiles: finalEntries.length,
    finalDiskMB: (finalBytes / 1024 / 1024).toFixed(2),
    dbSizeMB: (fs.statSync(dbPath).size / 1024 / 1024).toFixed(2),
  });
}

run().catch(err => {
  console.error('[compress-covers] Erro fatal:', err);
  process.exit(1);
});
