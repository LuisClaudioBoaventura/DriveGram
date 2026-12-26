export const MAX_STREAM_RETRY_ATTEMPTS = 3;
export const STREAM_RETRY_BASE_DELAY_MS = 1500;
export const RESUME_MIN_SECONDS = 5;
export const RESUME_END_MARGIN_SECONDS = 5;

/**
 * Normaliza a posição inicial salva antes de os metadados de duração do vídeo carregarem.
 */
export function normalizePendingResume(lastPositionSeconds?: number | null): number | null {
  if (
    typeof lastPositionSeconds !== 'number' ||
    !Number.isFinite(lastPositionSeconds) ||
    lastPositionSeconds <= RESUME_MIN_SECONDS
  ) {
    return null;
  }
  return lastPositionSeconds;
}

/**
 * Calcula a posição segura de retomada dado o `duration` real do vídeo.
 * - Retorna `null` quando não há posição válida a aplicar ou a duração ainda é desconhecida.
 * - Retorna `0` quando a posição salva está no fim ou excede a duração (ex.: dado corrompido).
 * - Retorna `targetSeconds` quando está no intervalo seguro `(0, duration - 5)`.
 */
export function computeSafeResumePosition(
  targetSeconds: number | null | undefined,
  durationSeconds: number
): number | null {
  if (
    typeof targetSeconds !== 'number' ||
    !Number.isFinite(targetSeconds) ||
    targetSeconds <= 0
  ) {
    return null;
  }
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    return null;
  }
  if (targetSeconds >= durationSeconds - RESUME_END_MARGIN_SECONDS) {
    return 0;
  }
  return targetSeconds;
}

/**
 * Retorna o atraso de backoff exponencial (ms) para a tentativa `attempt` (0-indexada),
 * ou `null` quando o limite máximo de reconexões já foi atingido.
 */
export function getStreamRetryDelayMs(
  attempt: number,
  maxAttempts: number = MAX_STREAM_RETRY_ATTEMPTS,
  baseDelayMs: number = STREAM_RETRY_BASE_DELAY_MS
): number | null {
  if (!Number.isInteger(attempt) || attempt < 0 || attempt >= maxAttempts) {
    return null;
  }
  return baseDelayMs * Math.pow(2, attempt);
}

/**
 * Remove qualquer parâmetro `_t` existente (preservando demais query params como `vaultToken`)
 * e anexa um novo timestamp para forçar reconexão do stream.
 */
export function buildCacheBustedStreamUrl(rawUrl: string, timestamp: number = Date.now()): string {
  if (!rawUrl) return rawUrl;
  const hashIndex = rawUrl.indexOf('#');
  const hash = hashIndex >= 0 ? rawUrl.slice(hashIndex) : '';
  const withoutHash = hashIndex >= 0 ? rawUrl.slice(0, hashIndex) : rawUrl;
  const queryIndex = withoutHash.indexOf('?');

  if (queryIndex < 0) {
    return `${withoutHash}?_t=${timestamp}${hash}`;
  }

  const base = withoutHash.slice(0, queryIndex);
  const params = withoutHash
    .slice(queryIndex + 1)
    .split('&')
    .filter((pair) => pair && !pair.startsWith('_t='));
  params.push(`_t=${timestamp}`);
  return `${base}?${params.join('&')}${hash}`;
}
