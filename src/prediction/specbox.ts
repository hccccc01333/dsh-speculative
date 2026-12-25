export interface SpecBoxOptions {
  readonly maxEntries?: number;
  readonly maxCost?: number;
  readonly defaultTtlMs?: number;
  readonly now?: () => number;
}

interface SpecBoxEntry {
  value: unknown;
  cost: number;
  expiresAt: number;
  lastUsedAt: number;
}

/**
 * V0.7 budgeted shared prewarm box (in-memory). Deduplicates in-flight work by
 * key, caches successful resource values under cost+entry budgets with LRU
 * eviction, and never owns session content beyond the opaque key/value passed
 * by callers. This is process-local resource prewarming, not model training.
 */
export class SpecBox {
  #maxEntries: number;
  #maxCost: number;
  #defaultTtlMs: number;
  #now: () => number;
  #entries = new Map<string, SpecBoxEntry>();
  #inflight = new Map<string, Promise<unknown>>();
  #cost = 0;
  #counters = { hits: 0, shared: 0, stored: 0, evicted: 0, rejected: 0, expired: 0, failed: 0 };

  constructor(options: SpecBoxOptions = {}) {
    this.#maxEntries = Number.isInteger(options.maxEntries) && options.maxEntries! > 0 ? Math.min(options.maxEntries!, 4096) : 64;
    this.#maxCost = Number.isInteger(options.maxCost) && options.maxCost! > 0 ? Math.min(options.maxCost!, 100000) : 64;
    this.#defaultTtlMs = Number.isFinite(options.defaultTtlMs) && options.defaultTtlMs! > 0 ? options.defaultTtlMs! : 5000;
    this.#now = typeof options.now === 'function' ? options.now : () => Date.now();
  }

  #expire(): void {
    const current = this.#now();
    for (const [key, entry] of this.#entries) {
      if (entry.expiresAt <= current) {
        this.#entries.delete(key);
        this.#cost -= entry.cost;
        this.#counters.expired += 1;
      }
    }
  }

  #evictUntilFit(cost: number): boolean {
    while (this.#entries.size >= this.#maxEntries || this.#cost + cost > this.#maxCost) {
      if (this.#entries.size === 0) return cost <= this.#maxCost && this.#maxEntries >= 1;
      let oldestKey: string | null = null;
      let oldestUsed = Infinity;
      for (const [key, entry] of this.#entries) {
        if (entry.lastUsedAt < oldestUsed) { oldestUsed = entry.lastUsedAt; oldestKey = key; }
      }
      if (oldestKey === null) return false;
      const removed = this.#entries.get(oldestKey)!;
      this.#entries.delete(oldestKey);
      this.#cost -= removed.cost;
      this.#counters.evicted += 1;
    }
    return true;
  }

  async prewarm<T>(key: string, loader: () => Promise<T>, options: { cost?: number; ttlMs?: number } = {}): Promise<T | null> {
    if (typeof key !== 'string' || key.length === 0 || typeof loader !== 'function') return null;
    this.#expire();
    const existing = this.#entries.get(key);
    if (existing) {
      existing.lastUsedAt = this.#now();
      this.#counters.hits += 1;
      return existing.value as T;
    }
    const running = this.#inflight.get(key);
    if (running) {
      this.#counters.shared += 1;
      return running as Promise<T>;
    }
    const cost = Number.isFinite(options.cost) && options.cost! > 0 ? Math.floor(options.cost!) : 1;
    const ttlMs = Number.isFinite(options.ttlMs) && options.ttlMs! > 0 ? options.ttlMs! : this.#defaultTtlMs;
    if (cost > this.#maxCost || this.#maxEntries < 1) {
      this.#counters.rejected += 1;
      return null;
    }
    let resolveGate: (value: unknown) => void;
    let rejectGate: (reason: unknown) => void;
    const gate = new Promise<unknown>((resolve, reject) => { resolveGate = resolve; rejectGate = reject; });
    void gate.catch(() => {});
    this.#inflight.set(key, gate);
    try {
      const value = await loader();
      this.#expire();
      if (value !== null && value !== undefined) {
        if (this.#evictUntilFit(cost)) {
          this.#entries.set(key, { value, cost, expiresAt: this.#now() + ttlMs, lastUsedAt: this.#now() });
          this.#cost += cost;
          this.#counters.stored += 1;
        } else {
          this.#counters.rejected += 1;
        }
      }
      resolveGate!(value);
      return value;
    } catch (error) {
      this.#counters.failed += 1;
      rejectGate!(error);
      throw error;
    } finally {
      this.#inflight.delete(key);
    }
  }

  get(key: string): unknown | null {
    this.#expire();
    const entry = this.#entries.get(key);
    if (!entry) return null;
    entry.lastUsedAt = this.#now();
    return entry.value;
  }

  delete(key: string): boolean {
    const entry = this.#entries.get(key);
    if (!entry) return false;
    this.#entries.delete(key);
    this.#cost -= entry.cost;
    return true;
  }

  dropSession(sessionId: string): number {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return 0;
    let dropped = 0;
    for (const [key, entry] of [...this.#entries]) {
      if (key.includes(`\u0000${sessionId}\u0000`) || key.startsWith(`${sessionId}\u0000`)) {
        this.#entries.delete(key);
        this.#cost -= entry.cost;
        dropped += 1;
      }
    }
    return dropped;
  }

  clear(): void {
    this.#entries.clear();
    this.#cost = 0;
  }

  stats(): { entries: number; cost: number; maxEntries: number; maxCost: number; inflight: number; hits: number; shared: number; stored: number; evicted: number; rejected: number; expired: number; failed: number } {
    this.#expire();
    return { entries: this.#entries.size, cost: this.#cost, maxEntries: this.#maxEntries, maxCost: this.#maxCost, inflight: this.#inflight.size, ...this.#counters };
  }
}
