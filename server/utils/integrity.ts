import type { DriveItem } from '../../src/types/index.js';

export type TelegramCollisionReason = 'size_mismatch' | 'type_mismatch';

export interface TelegramMessageIdCollision {
  messageId: number;
  reason: TelegramCollisionReason;
  files: Array<{
    id: string;
    name: string;
    size: number;
    type: string;
    telegramFileName?: string;
  }>;
}

/**
 * Compara dois itens de arquivo para detectar se compartilham um messageId
 * de forma perigosa (tipos diferentes ou tamanhos divergentes acima de max(1 KB, 1%)).
 */
export function areTelegramFilesDivergent(
  a: DriveItem,
  b: DriveItem
): TelegramCollisionReason | null {
  if (a.id === b.id) return null;

  if (a.type && b.type && a.type !== b.type) {
    return 'type_mismatch';
  }

  const sizeA = Number(a.size || 0);
  const sizeB = Number(b.size || 0);
  if (sizeA > 0 && sizeB > 0) {
    const diff = Math.abs(sizeA - sizeB);
    const threshold = Math.max(1024, Math.min(sizeA, sizeB) * 0.01);
    if (diff > threshold) {
      return 'size_mismatch';
    }
  }

  return null;
}

/**
 * Retorna colisões de `telegramMeta.messageId` entre arquivos ativos (não lixeira)
 * que possuem tipos ou tamanhos divergentes.
 */
export function findTelegramMessageIdCollisions(
  files: DriveItem[]
): TelegramMessageIdCollision[] {
  const byMessageId = new Map<number, DriveItem[]>();

  for (const file of files || []) {
    if (!file || file.isTrash) continue;
    const messageId = file.telegramMeta?.messageId;
    if (typeof messageId !== 'number' || !Number.isFinite(messageId) || messageId <= 0) {
      continue;
    }
    const bucket = byMessageId.get(messageId);
    if (bucket) {
      bucket.push(file);
    } else {
      byMessageId.set(messageId, [file]);
    }
  }

  const collisions: TelegramMessageIdCollision[] = [];

  for (const [messageId, group] of byMessageId.entries()) {
    if (group.length < 2) continue;

    let reason: TelegramCollisionReason | null = null;
    const first = group[0];
    for (let i = 1; i < group.length; i++) {
      const pairReason = areTelegramFilesDivergent(first, group[i]);
      if (pairReason === 'type_mismatch') {
        reason = 'type_mismatch';
        break;
      }
      if (pairReason === 'size_mismatch') {
        reason = 'size_mismatch';
      }
    }

    if (!reason) continue;

    collisions.push({
      messageId,
      reason,
      files: group.map((f) => ({
        id: f.id,
        name: f.name,
        size: Number(f.size || 0),
        type: f.type,
        telegramFileName: f.telegramMeta?.telegramFileName,
      })),
    });
  }

  return collisions.sort((a, b) => a.messageId - b.messageId);
}

/**
 * Verifica se vincular `incomingMessageId` a `candidate` colidiria com outro arquivo
 * ativo de tipo ou tamanho divergente.
 */
export function wouldCauseTelegramMessageIdCollision(
  files: DriveItem[],
  candidate: DriveItem,
  incomingMessageId: number
): DriveItem | null {
  if (
    typeof incomingMessageId !== 'number' ||
    !Number.isFinite(incomingMessageId) ||
    incomingMessageId <= 0
  ) {
    return null;
  }

  for (const existing of files || []) {
    if (!existing || existing.isTrash || existing.id === candidate.id) continue;
    if (existing.telegramMeta?.messageId !== incomingMessageId) continue;
    if (areTelegramFilesDivergent(existing, candidate) !== null) {
      return existing;
    }
  }

  return null;
}
