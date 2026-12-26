export interface CachedFileLocation {
  fileLocation: unknown;
  dcId: number | undefined;
  fileSize: number;
  cachedAt: number;
}

/**
 * Cache LRU limitado em memória para localizações MTProto (`fileLocation`).
 * Evita chamadas repetidas a `getMessages()` durante requisições HTTP 206 Range
 * sem crescer indefinidamente em sessões longas.
 */
export class FileLocationCache {
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly entries = new Map<number, CachedFileLocation>();

  constructor(maxEntries: number = 500, ttlMs: number = 30 * 60 * 1000) {
    this.maxEntries = maxEntries;
    this.ttlMs = ttlMs;
  }

  public get size(): number {
    return this.entries.size;
  }

  public get(messageId: number, now: number = Date.now()): CachedFileLocation | null {
    const entry = this.entries.get(messageId);
    if (!entry) return null;
    if (now - entry.cachedAt > this.ttlMs) {
      this.entries.delete(messageId);
      return null;
    }
    // Move para o fim (MRU) para manter evicção LRU em O(1)
    this.entries.delete(messageId);
    this.entries.set(messageId, entry);
    return entry;
  }

  public set(
    messageId: number,
    value: Omit<CachedFileLocation, 'cachedAt'>,
    now: number = Date.now()
  ): void {
    if (this.entries.has(messageId)) {
      this.entries.delete(messageId);
    } else if (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.entries.delete(oldestKey);
      }
    }
    this.entries.set(messageId, { ...value, cachedAt: now });
  }

  public delete(messageId: number): void {
    this.entries.delete(messageId);
  }

  public clear(): void {
    this.entries.clear();
  }
}
