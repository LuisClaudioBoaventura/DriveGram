import path from 'path';
import dns from 'dns/promises';
import net from 'net';

export const OFFICIAL_GITHUB_REPO = 'LuisClaudioBoaventura/DriveGram';
export const OFFICIAL_RELEASE_DOWNLOAD_PREFIX = `https://github.com/${OFFICIAL_GITHUB_REPO}/releases/download/`;

/**
 * Resolve um nome de arquivo dentro de `baseDir` bloqueando null bytes e Path Traversal.
 * Garante contenção estrita usando `baseResolved + path.sep`.
 */
export function getSafeFilePath(baseDir: string, fileName: string): string {
  if (!fileName || typeof fileName !== 'string') {
    throw new Error('Nome de arquivo inválido');
  }
  const cleanName = path.basename(fileName.replace(/\0/g, '').trim());
  if (!cleanName || cleanName === '.' || cleanName === '..') {
    throw new Error('Tentativa de violação de segurança de caminho (Path Traversal)');
  }
  const baseResolved = path.resolve(baseDir);
  const resolved = path.resolve(baseResolved, cleanName);
  if (resolved !== baseResolved && !resolved.startsWith(baseResolved + path.sep)) {
    throw new Error('Tentativa de violação de segurança de caminho (Path Traversal)');
  }
  return resolved;
}

export function isSemVer(version: unknown): version is string {
  return typeof version === 'string' && /^\d+\.\d+\.\d+(-[a-zA-Z0-9.-]+)?$/.test(version.trim());
}

export function isValidSessionId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(id);
}

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function escapeXml(value: unknown): string {
  return escapeHtml(value);
}

export function safeJsLiteral(value: unknown): string {
  return JSON.stringify(String(value ?? ''))
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function isValidHttpUrl(rawUrl: unknown): rawUrl is string {
  if (typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

const ALLOWED_COVER_FALLBACK_HOSTS = new Set([
  'i.ytimg.com',
  'img.youtube.com',
  'yt3.ggpht.com',
  'm.media-amazon.com',
  'ia.media-imdb.com',
  'books.google.com',
  'image.tmdb.org',
  'images.unsplash.com',
  'is1-ssl.mzstatic.com',
  'is2-ssl.mzstatic.com',
  'is3-ssl.mzstatic.com',
  'is4-ssl.mzstatic.com',
  'is5-ssl.mzstatic.com',
]);

export function isAllowedCoverFallbackUrl(rawUrl: unknown): rawUrl is string {
  if (typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_COVER_FALLBACK_HOSTS.has(host) || host.endsWith('.googleusercontent.com');
  } catch {
    return false;
  }
}

export function isOfficialReleaseUrl(rawUrl: unknown): rawUrl is string {
  if (typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl.trim());
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname.toLowerCase() === 'github.com' &&
      parsed.href.startsWith(OFFICIAL_RELEASE_DOWNLOAD_PREFIX)
    );
  } catch {
    return false;
  }
}

export function isSafeMediaOrRelativeUrl(rawUrl: unknown): string {
  if (typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/api/') || trimmed.startsWith('/tv/')) {
    return trimmed;
  }
  return isValidHttpUrl(trimmed) ? trimmed : '';
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map(n => parseInt(n, 10));
  if (parts.length !== 4 || parts.some(n => Number.isNaN(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a >= 224) return true; // multicast / reserved
  return false;
}

export function isLoopbackOrLinkLocalIp(ip: string): boolean {
  const normalized = ip.toLowerCase().replace(/^::ffff:/, '');
  if (net.isIPv4(normalized)) {
    const parts = normalized.split('.').map(n => parseInt(n, 10));
    const [a, b] = parts;
    return a === 0 || a === 127 || (a === 169 && b === 254) || a >= 224;
  }
  if (net.isIPv6(normalized)) {
    if (normalized === '::1' || normalized === '::') return true;
    if (normalized.startsWith('fe80:') || normalized.startsWith('ff')) return true;
    return false;
  }
  return true;
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const normalized = ip.toLowerCase().replace(/^::ffff:/, '');
  if (net.isIPv4(normalized)) {
    return isPrivateOrReservedIpv4(normalized);
  }
  if (net.isIPv6(normalized)) {
    if (normalized === '::1' || normalized === '::') return true;
    if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // ULA
    if (normalized.startsWith('fe80:')) return true; // link-local
    if (normalized.startsWith('ff')) return true; // multicast
    return false;
  }
  return true;
}

export interface SafeUrlOptions {
  allowedHostSuffixes?: string[];
  requireHttps?: boolean;
  allowPrivateLan?: boolean;
}

/**
 * Valida uma URL externa contra SSRF antes de realizar `fetch` no servidor.
 * Rejeita esquemas não-HTTP, localhost, loopback, link-local, metadata e (por padrão) RFC1918.
 */
export async function assertSafeExternalUrl(rawUrl: string, options: SafeUrlOptions = {}): Promise<URL> {
  if (!rawUrl || typeof rawUrl !== 'string') {
    throw new Error('URL inválida');
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Formato de URL inválido');
  }

  if (options.requireHttps) {
    if (parsed.protocol !== 'https:') {
      throw new Error('Apenas URLs HTTPS são permitidas');
    }
  } else if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Protocolo de URL não permitido');
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    if (!options.allowPrivateLan) {
      throw new Error('Host local não permitido');
    }
  }

  if (options.allowedHostSuffixes && options.allowedHostSuffixes.length > 0) {
    const matched = options.allowedHostSuffixes.some(suffix => {
      const s = suffix.toLowerCase().replace(/^\./, '');
      return host === s || host.endsWith(`.${s}`);
    });
    if (!matched) {
      throw new Error(`Domínio não permitido: ${host}`);
    }
  }

  const isIpBlocked = options.allowPrivateLan ? isLoopbackOrLinkLocalIp : isPrivateOrReservedIp;

  if (net.isIP(host)) {
    if (isIpBlocked(host)) {
      throw new Error('Endereço IP bloqueado por política de segurança');
    }
    return parsed;
  }

  let resolved: Array<{ address: string }>;
  try {
    resolved = await dns.lookup(host, { all: true });
  } catch {
    throw new Error(`Não foi possível resolver o host: ${host}`);
  }
  if (!resolved || resolved.length === 0) {
    throw new Error(`Host sem endereços IP: ${host}`);
  }
  for (const entry of resolved) {
    if (isIpBlocked(entry.address)) {
      throw new Error('Destino resolve para endereço IP interno/reservado');
    }
  }
  return parsed;
}

/**
 * Executa fetch validando cada hop de redirect contra SSRF.
 */
export async function safeFetch(
  rawUrl: string,
  init: RequestInit = {},
  options: SafeUrlOptions & { maxRedirects?: number } = {}
): Promise<Response> {
  const maxRedirects = options.maxRedirects ?? 5;
  let currentUrl = rawUrl;
  for (let i = 0; i <= maxRedirects; i++) {
    await assertSafeExternalUrl(currentUrl, options);
    const res = await fetch(currentUrl, { ...init, redirect: 'manual' });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) return res;
      res.body?.cancel?.().catch(() => {});
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }
    return res;
  }
  throw new Error('Limite de redirecionamentos excedido');
}

export type ParsedRange =
  | { valid: true; start: number; end: number }
  | { valid: false };

/**
 * Parser de header Range conforme RFC 9110 (single byte range).
 * Rejeita NaN, negativos, multi-range e faixas invertidas; ajusta end >= fileSize.
 */
export function parseByteRange(rangeHeader: string, fileSize: number): ParsedRange {
  if (!rangeHeader || fileSize <= 0) return { valid: false };
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) return { valid: false };

  const [, rawStart, rawEnd] = match;
  if (rawStart === '' && rawEnd === '') return { valid: false };

  let start: number;
  let end: number;

  if (rawStart === '') {
    // Suffix range: bytes=-500
    const suffixLength = parseInt(rawEnd, 10);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) return { valid: false };
    start = Math.max(0, fileSize - suffixLength);
    end = fileSize - 1;
  } else {
    start = parseInt(rawStart, 10);
    end = rawEnd === '' ? fileSize - 1 : parseInt(rawEnd, 10);
    if (!Number.isFinite(start) || !Number.isFinite(end)) return { valid: false };
    if (start < 0 || start >= fileSize || end < start) return { valid: false };
    end = Math.min(end, fileSize - 1);
  }

  return { valid: true, start, end };
}

export function isPlainSafeKey(key: string): boolean {
  return key !== '__proto__' && key !== 'constructor' && key !== 'prototype';
}

export function stripDangerousKeys<T extends object>(obj: T, disallowedKeys: string[] = []): Partial<T> {
  const result: Record<string, unknown> = {};
  if (!obj || typeof obj !== 'object') return result as Partial<T>;
  const record = obj as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!isPlainSafeKey(key)) continue;
    if (disallowedKeys.includes(key)) continue;
    result[key] = record[key];
  }
  return result as Partial<T>;
}

/**
 * Remove caminhos absolutos do sistema operacional e stack traces de mensagens de erro HTTP 5xx.
 */
export function sanitizeErrorMessage(input: unknown, fallback = 'Erro interno do servidor'): string {
  if (typeof input !== 'string') return fallback;
  let cleaned = input
    // Mantém apenas a primeira linha (evita stack traces multi-linha)
    .split(/\r?\n/)[0]
    .trim();
  if (!cleaned) return fallback;
  // Remove caminhos absolutos Windows (C:\..., D:/...) e UNC (\\host\share\...)
  cleaned = cleaned.replace(/[A-Za-z]:\\(?:[^\s"'<>|:*?]+\\)*[^\s"'<>|:*?]*/g, '<path>');
  cleaned = cleaned.replace(/[A-Za-z]:\/(?:[^\s"'<>|:*?]+\/)*[^\s"'<>|:*?]*/g, '<path>');
  cleaned = cleaned.replace(/\\\\[^\s"'<>|:*?]+\\[^\s"'<>|:*?]*/g, '<path>');
  // Remove caminhos absolutos Unix comuns (evita alterar rotas /api/...)
  cleaned = cleaned.replace(/(^|[\s("'])\/(?:Users|home|var|tmp|etc|opt|usr|root|data|app|mnt|media|storage|data\/user)(?:\/[^\s"'<>)]*)*/g, '$1<path>');
  if (cleaned.length > 240) {
    cleaned = cleaned.slice(0, 237) + '...';
  }
  return cleaned || fallback;
}

/**
 * Normaliza IPv4 mapeado em IPv6 (ex: ::ffff:127.0.0.1 -> 127.0.0.1)
 */
export function normalizeClientIp(rawIp: string | undefined | null): string {
  if (!rawIp || typeof rawIp !== 'string') return '';
  return rawIp.trim().replace(/^::ffff:/i, '');
}

/**
 * Retorna true apenas para clientes loopback locais (PC local / Tauri / nodejs-mobile embutido).
 */
export function isLoopbackClientIp(rawIp: string | undefined | null): boolean {
  const ip = normalizeClientIp(rawIp);
  return ip === '127.0.0.1' || ip === '::1';
}

/**
 * Verifica se a origem CORS pertence ao próprio DriveGram (localhost, Tauri, Capacitor).
 * Origens da LAN privada só são permitidas quando allowLanOrigin=true (Cast/TV/stream).
 */
export function isAllowedCorsOrigin(origin: string | undefined, allowLanOrigin = false): boolean {
  if (!origin) return true;
  if (origin === 'null') return false;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }

  const protocol = parsed.protocol.toLowerCase();
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');

  // Origens nativas do Tauri e Capacitor
  if (protocol === 'tauri:' || protocol === 'capacitor:' || protocol === 'ionic:') {
    return host === 'localhost' || host === '';
  }
  if (protocol !== 'http:' && protocol !== 'https:') {
    return false;
  }
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === 'tauri.localhost') {
    return true;
  }
  if (allowLanOrigin && net.isIP(host) && isPrivateOrReservedIp(host) && !isLoopbackOrLinkLocalIp(host)) {
    return true;
  }
  return false;
}

/**
 * Gera headers CORS seguros para respostas com writeHead/streaming/SSE.
 * Nunca emite Access-Control-Allow-Origin: '*'.
 */
export function getCorsHeadersForOrigin(
  origin: string | undefined,
  allowLanOrigin = false
): Record<string, string> {
  if (!origin) return {};
  if (isAllowedCorsOrigin(origin, allowLanOrigin)) {
    return {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Credentials': 'true',
      'Vary': 'Origin',
    };
  }
  return { 'Vary': 'Origin' };
}
