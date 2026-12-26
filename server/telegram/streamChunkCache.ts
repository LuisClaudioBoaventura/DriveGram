interface CachedChunkEntry {
  buffer: Buffer;
  lastAccessed: number;
}

/**
 * Cache LRU em memória O(1) para chunks de streaming MTProto com TTL,
 * deduplicação de requisições em andamento e proteção por epoch contra
 * gravações atrasadas após evicção.
 */
export class StreamChunkCache {
  private readonly maxChunks: number;
  private readonly ttlMs: number;
  private readonly entries = new Map<string, CachedChunkEntry>();
  private readonly inFlight = new Map<string, Promise<Buffer | null>>();
  private readonly epochs = new Map<number, number>();

  constructor(maxChunks: number = 160, ttlMs: number = 10 * 60 * 1000) {
    this.maxChunks = maxChunks;
    this.ttlMs = ttlMs;
  }

  public static key(messageId: number, offset: number): string {
    return `${messageId}:${offset}`;
  }

  public get size(): number {
    return this.entries.size;
  }

  public getEpoch(messageId: number): number {
    return this.epochs.get(messageId) || 0;
  }

  public get(key: string, now: number = Date.now()): Buffer | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (now - entry.lastAccessed > this.ttlMs) {
      this.entries.delete(key);
      return null;
    }
    // Move para o fim (MRU) para manter evicção LRU em O(1)
    this.entries.delete(key);
    entry.lastAccessed = now;
    this.entries.set(key, entry);
    return entry.buffer;
  }

  public has(key: string, now: number = Date.now()): boolean {
    const entry = this.entries.get(key);
    if (!entry) return false;
    if (now - entry.lastAccessed > this.ttlMs) {
      this.entries.delete(key);
      return false;
    }
    return true;
  }

  public set(
    key: string,
    buffer: Buffer,
    messageId?: number,
    expectedEpoch?: number,
    now: number = Date.now()
  ): boolean {
    if (
      messageId !== undefined &&
      expectedEpoch !== undefined &&
      this.getEpoch(messageId) !== expectedEpoch
    ) {
      return false;
    }

    if (this.entries.has(key)) {
      this.entries.delete(key);
    } else if (this.entries.size >= this.maxChunks) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.entries.delete(oldestKey);
      }
    }

    this.entries.set(key, { buffer, lastAccessed: now });
    return true;
  }

  public getInFlight(key: string): Promise<Buffer | null> | undefined {
    return this.inFlight.get(key);
  }

  public hasInFlight(key: string): boolean {
    return this.inFlight.has(key);
  }

  public setInFlight(key: string, promise: Promise<Buffer | null>): void {
    this.inFlight.set(key, promise);
  }

  public clearInFlight(key: string, promise: Promise<Buffer | null>): void {
    if (this.inFlight.get(key) === promise) {
      this.inFlight.delete(key);
    }
  }

  public evictMessage(messageId: number): void {
    this.epochs.set(messageId, this.getEpoch(messageId) + 1);
    const prefix = `${messageId}:`;
    for (const k of this.entries.keys()) {
      if (k.startsWith(prefix)) {
        this.entries.delete(k);
      }
    }
    for (const k of this.inFlight.keys()) {
      if (k.startsWith(prefix)) {
        this.inFlight.delete(k);
      }
    }
  }

  public clear(): void {
    this.entries.clear();
    this.inFlight.clear();
    this.epochs.clear();
  }
}
