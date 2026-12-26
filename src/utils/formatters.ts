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

export function formatTime(
  secs: number,
  options: { showHours?: boolean; padMinutes?: boolean } = {}
): string {
  const { showHours = true, padMinutes = false } = options;
  if (!Number.isFinite(secs) || secs < 0) {
    return padMinutes ? '00:00' : '0:00';
  }
  const total = Math.floor(secs);
  if (showHours) {
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    if (h > 0) {
      return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    }
    return `${padMinutes ? String(m).padStart(2, '0') : m}:${String(s).padStart(2, '0')}`;
  }
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${padMinutes ? String(m).padStart(2, '0') : m}:${String(s).padStart(2, '0')}`;
}
