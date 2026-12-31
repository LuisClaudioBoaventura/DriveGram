import crypto from 'crypto';

const VOLATILE_TIMESTAMP_KEYS = new Set([
  'exportedAt',
  'cachedAt',
  'lastSyncedAt',
  'durationsVerifiedAt',
]);

/**
 * Computes a deterministic MD5 hash of a DriveGram sync manifest while ignoring
 * volatile local-cache and sync-tracking timestamps that should never trigger
 * redundant cloud uploads.
 */
export function computeManifestHash(manifest: unknown): string {
  const normalized = JSON.stringify(manifest, (key, value) => {
    if (VOLATILE_TIMESTAMP_KEYS.has(key)) {
      return undefined;
    }
    return value;
  });
  return crypto.createHash('md5').update(normalized).digest('hex');
}
