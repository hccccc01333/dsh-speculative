export interface EvidenceItem {
  readonly id: string;
  readonly kind: 'file' | 'file-region' | 'search-result' | 'git-history' | 'document-index' | 'conversation-reference' | 'dependency-index' | 'structured-metadata';
  readonly sessionId: string;
  readonly workspaceId: string;
  readonly resourceKey: string;
  readonly version: string;
  readonly sourceTaskIds: readonly string[];
  readonly relatedIntentIds: readonly string[];
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly resultRef: string;
  readonly stamp?: string;
  readonly range?: { readonly offset: number; readonly limit: number; readonly lines: number };
  readonly complete: boolean;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

/** Bounded session-scoped evidence index. Stores references, never raw file contents. */
export class EvidencePool {
  #now: () => number;
  #maxEntries: number;
  #entries = new Map<string, EvidenceItem>();
  #counters = { added: 0, hits: 0, evicted: 0, expired: 0, invalidated: 0 };

  constructor({ now = () => Date.now(), maxEntries = 512 }: { now?: () => number; maxEntries?: number } = {}) {
    this.#now = now;
    this.#maxEntries = Number.isInteger(maxEntries) && maxEntries > 0 ? maxEntries : 512;
  }

  #purge(): void {
    const now = this.#now();
    for (const [id, entry] of this.#entries) if (entry.expiresAt <= now) { this.#entries.delete(id); this.#counters.expired += 1; }
  }

  add(item: EvidenceItem): boolean {
    if (!item || typeof item.id !== 'string' || typeof item.sessionId !== 'string' || typeof item.resourceKey !== 'string' || item.expiresAt <= this.#now()) return false;
    this.#purge();
    while (this.#entries.size >= this.#maxEntries) { const oldest = this.#entries.keys().next().value; if (typeof oldest !== 'string') break; this.#entries.delete(oldest); this.#counters.evicted += 1; }
    this.#entries.delete(item.id);
    this.#entries.set(item.id, { ...item, sourceTaskIds: [...item.sourceTaskIds], relatedIntentIds: [...item.relatedIntentIds], ...(item.metadata ? { metadata: { ...item.metadata } } : {}) });
    this.#counters.added += 1;
    return true;
  }

  get(id: string) {
    const entry = this.#entries.get(id);
    if (entry && entry.expiresAt <= this.#now()) {
      this.#entries.delete(id);
      this.#counters.expired += 1;
      return undefined;
    }
    return entry;
  }

  remove(id: string) {
    if (this.#entries.delete(id)) this.#counters.invalidated += 1;
  }

  find(sessionId: string, resourceKey: string, kind?: EvidenceItem['kind']): EvidenceItem[] {
    this.#purge();
    const matches = [...this.#entries.values()].filter((entry) => entry.sessionId === sessionId && entry.resourceKey === resourceKey && (!kind || entry.kind === kind));
    if (matches.length > 0) this.#counters.hits += 1;
    return matches.map((entry) => ({ ...entry, sourceTaskIds: [...entry.sourceTaskIds], relatedIntentIds: [...entry.relatedIntentIds] }));
  }

  invalidate(sessionId: string, resourceKey?: string): number {
    let dropped = 0;
    for (const [id, entry] of this.#entries) {
      if (entry.sessionId === sessionId && (resourceKey === undefined || entry.resourceKey === resourceKey)) { this.#entries.delete(id); dropped += 1; }
    }
    this.#counters.invalidated += dropped;
    return dropped;
  }

  clearSession(sessionId: string): void { this.invalidate(sessionId); }
  clearAll(): void { this.#entries.clear(); }
  stats() { this.#purge(); return { ...this.#counters, entries: this.#entries.size, maxEntries: this.#maxEntries }; }
}
