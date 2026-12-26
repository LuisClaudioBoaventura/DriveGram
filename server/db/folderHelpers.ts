import type { FolderItem } from '../../src/types/index.js';

export interface TelegramCaptionFileInput {
  id?: string;
  name: string;
  size: number;
  parentId?: string | null;
  type?: string;
  mimeType?: string;
  tags?: string[];
}

export function getFolderHierarchyFromList(
  folders: FolderItem[],
  folderId: string | null
): FolderItem[] {
  const chain: FolderItem[] = [];
  let currId = folderId;
  const visited = new Set<string>();
  while (currId && !visited.has(currId)) {
    visited.add(currId);
    const folder = folders.find(f => f.id === currId);
    if (!folder) break;
    chain.unshift(folder);
    currId = folder.parentId;
  }
  return chain;
}

export function getFolderPathStringFromList(
  folders: FolderItem[],
  folderId: string | null
): string {
  const chain = getFolderHierarchyFromList(folders, folderId);
  if (chain.length === 0) return 'Raiz';
  return chain.map(f => f.name).join(' / ');
}

export function getFolderPathArrayFromList(
  folders: FolderItem[],
  folderId: string | null
): string[] {
  return getFolderHierarchyFromList(folders, folderId).map(f => f.name);
}

export function buildTelegramFileCaption(
  folders: FolderItem[],
  file: TelegramCaptionFileInput
): string {
  const folder = file.parentId ? folders.find(f => f.id === file.parentId) : undefined;
  const folderName = folder ? folder.name : 'Raiz';
  const folderPath = getFolderPathStringFromList(folders, file.parentId || null);
  const pathArray = getFolderPathArrayFromList(folders, file.parentId || null);
  const parentFolder = folder?.parentId ? folders.find(f => f.id === folder.parentId) : undefined;
  const mbSize = (file.size / (1024 * 1024)).toFixed(2);

  let caption = `📁 DriveGram File\n` +
    `📄 Nome: ${file.name}\n` +
    (file.id ? `🆔 Arquivo ID: ${file.id}\n` : '') +
    `📦 Tamanho: ${mbSize} MB (${file.size} B)\n` +
    (file.type ? `🎞️ Tipo: ${file.type}${file.mimeType ? ` | mime: ${file.mimeType}` : ''}\n` : '') +
    `📂 Caminho: ${folderPath}\n` +
    `🏷️ Pasta: ${folderName}\n` +
    (file.parentId ? `🔖 Pasta ID: ${file.parentId}\n` : '') +
    (parentFolder ? `🔗 Pasta Pai ID: ${parentFolder.id}\n` : '') +
    (file.tags && file.tags.length > 0 ? `🏷️ Tags: ${file.tags.join(', ')}\n` : '');

  const metaTag = `#drivegram_meta:${JSON.stringify({
    v: 2,
    fid: file.id || undefined,
    pid: file.parentId || null,
    path: pathArray,
    type: file.type || undefined
  })}`;

  if ((caption + metaTag).length <= 1020) {
    caption += metaTag;
  }

  return caption;
}

export function buildTelegramFolderCaptionFromList(
  folders: FolderItem[],
  folderId: string
): string {
  const folder = folders.find(f => f.id === folderId);
  if (!folder) return '';
  const folderPath = getFolderPathStringFromList(folders, folder.id);
  const pathArray = getFolderPathArrayFromList(folders, folder.id);

  return `📁 DriveGram Folder\n` +
    `📁 Nome: ${folder.name}\n` +
    `🆔 Pasta ID: ${folder.id}\n` +
    `📂 Caminho: ${folderPath}\n` +
    (folder.parentId ? `🔗 Pasta Pai ID: ${folder.parentId}\n` : '') +
    (folder.color ? `🎨 Cor: ${folder.color}\n` : '') +
    `#drivegram_folder_meta:${JSON.stringify({
      id: folder.id,
      name: folder.name,
      parentId: folder.parentId,
      path: pathArray,
      color: folder.color
    })}`;
}
