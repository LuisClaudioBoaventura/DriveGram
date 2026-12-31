import zlib from 'zlib';
import { promisify } from 'util';

const gzipAsync = promisify(zlib.gzip);
const gunzipAsync = promisify(zlib.gunzip);

export const MAX_MANIFEST_UNCOMPRESSED_BYTES = 64 * 1024 * 1024; // 64 MB safety cap against gzip bombs

export function isGzipBuffer(buf: Buffer): boolean {
  return buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
}

export async function compressManifest(rawBuf: Buffer, level = 6): Promise<Buffer> {
  return gzipAsync(rawBuf, { level });
}

export async function decompressManifest(
  rawBuf: Buffer,
  maxOutputLength: number = MAX_MANIFEST_UNCOMPRESSED_BYTES
): Promise<{ buffer: Buffer; isGzip: boolean }> {
  const isGzip = isGzipBuffer(rawBuf);
  if (!isGzip) {
    if (rawBuf.length > maxOutputLength) {
      throw new Error(`Manifesto acima do limite máximo permitido (${maxOutputLength} bytes)`);
    }
    return { buffer: rawBuf, isGzip: false };
  }
  const buffer = await gunzipAsync(rawBuf, { maxOutputLength });
  return { buffer, isGzip: true };
}
