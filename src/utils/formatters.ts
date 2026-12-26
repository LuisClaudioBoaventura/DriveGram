export function formatBytes(
  bytes?: number,
  decimals: number = 2,
  zeroLabel: string = '0 B'
): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return zeroLabel;
  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  const safeI = Math.min(sizes.length - 1, Math.max(0, i));
  return `${parseFloat((bytes / Math.pow(k, safeI)).toFixed(dm))} ${sizes[safeI]}`;
}
