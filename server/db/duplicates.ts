import type { DriveItem } from '../../src/types/index.js';

export interface DuplicateGroup {
  id: string;
  original: DriveItem;
  duplicates: DriveItem[];
  reason: string;
  totalWastedBytes: number;
}

export interface DuplicateCheckResult {
  isDuplicate: boolean;
  existingFile?: DriveItem;
  reason?: string;
}

/**
 * Agrupa arquivos ativos duplicados (mesma pasta e mesmo tamanho > 0).
 * Quando `parentId` é `null`/`undefined`, analisa todas as pastas.
 */
export function findDuplicateGroups(
  allFiles: DriveItem[],
  parentId: string | null = null
): DuplicateGroup[] {
  const files = allFiles.filter(
    f => !f.isTrash && (parentId === undefined || parentId === null ? true : f.parentId === parentId)
  );

  // Group by (parentId + size) when size > 0
  const sizeGroups = new Map<string, DriveItem[]>();

  for (const file of files) {
    if (file.size <= 0) continue;
    const key = `${file.parentId || 'root'}__${file.size}`;
    const list = sizeGroups.get(key) || [];
    list.push(file);
    sizeGroups.set(key, list);
  }

  const duplicateGroups: DuplicateGroup[] = [];

  sizeGroups.forEach((groupFiles, key) => {
    if (groupFiles.length > 1) {
      // Sort oldest first as original
      const sorted = [...groupFiles].sort(
        (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
      );
      const original = sorted[0];
      const duplicates = sorted.slice(1);

      const allSameName = duplicates.every(d => d.name === original.name);
      const reason = allSameName
        ? 'Nome e tamanho em bytes idênticos'
        : `Mesmo tamanho exato (${(original.size / (1024 * 1024)).toFixed(2)} MB) e duração compatível`;

      duplicateGroups.push({
        id: 'dup-' + key,
        original,
        duplicates,
        reason,
        totalWastedBytes: original.size * duplicates.length,
      });
    }
  });

  return duplicateGroups;
}

/**
 * Verifica se já existe um arquivo ativo duplicado na mesma pasta por nome+tamanho
 * ou por tamanho idêntico (> 0).
 */
export function checkFileDuplicate(
  allFiles: DriveItem[],
  name: string,
  size: number,
  parentId: string | null = null
): DuplicateCheckResult {
  const files = allFiles.filter(f => !f.isTrash && f.parentId === parentId);

  // 1. Exact name and size
  const exact = files.find(f => f.name.toLowerCase() === name.toLowerCase() && f.size === size);
  if (exact) {
    return {
      isDuplicate: true,
      existingFile: exact,
      reason: `Arquivo idêntico "${exact.name}" (${(size / (1024 * 1024)).toFixed(2)} MB) já existe nesta pasta.`,
    };
  }

  // 2. Same size and similar name (e.g. video.mp4 vs video (1).mp4)
  const sameSize = files.find(f => f.size > 0 && f.size === size);
  if (sameSize) {
    return {
      isDuplicate: true,
      existingFile: sameSize,
      reason: `Arquivo com tamanho idêntico "${sameSize.name}" (${(size / (1024 * 1024)).toFixed(2)} MB) já existe nesta pasta.`,
    };
  }

  return { isDuplicate: false };
}
