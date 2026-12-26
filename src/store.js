function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

export class ReuseStore {
  #entries = new Map();
  #seq = 0;
  #stats = { lookups: 0, exactHits: 0, rangeHits: 0, misses: 0, stores: 0, staleDrops: 0 };

  constructor({ maxEntries = 512, ttlMs = 600000, now = () => Date.now() } = {}) {
    this.maxEntries = maxEntries;
    this.ttlMs = ttlMs;
    this.now = now;
  }

  add(entry) {
    const now = this.now();
    let value = entry.value;
    try {
      value = deepFreeze(structuredClone(value));
    } catch {
      // Keep the original value when it cannot be cloned.
    }
    for (const [id, record] of this.#entries) {
      if (
        record.tool === entry.tool &&
        record.agentId === entry.agentId &&
        record.requestedPath === entry.requestedPath &&
        record.schemaId === entry.schemaId &&
        record.argsCanonical === entry.argsCanonical
      ) {
        this.#entries.delete(id);
      }
    }
    const id = ++this.#seq;
    this.#entries.set(id, { ...entry, value, id, createdAt: now, expiresAt: now + this.ttlMs, lastUsedAt: now });
    while (this.#entries.size > this.maxEntries) {
      const oldest = this.#entries.keys().next().value;
      this.#entries.delete(oldest);
    }
    this.#stats.stores += 1;
    return id;
  }

  get(id) {
    const record = this.#entries.get(id);
    if (record && record.expiresAt <= this.now()) {
      this.#entries.delete(id);
      return undefined;
    }
    return record;
  }

  candidates(tool, requestedPath, schemaId, agentId) {
    const now = this.now();
    const out = [];
    for (const [id, record] of this.#entries) {
      if (now >= record.expiresAt) {
        this.#entries.delete(id);
        continue;
      }
      if (
        record.tool === tool &&
        record.agentId === agentId &&
        record.requestedPath === requestedPath &&
        record.schemaId === schemaId
      ) {
        out.push(record);
      }
    }
    out.sort((a, b) => b.lastUsedAt - a.lastUsedAt);
    return out;
  }

  touch(id) {
    const record = this.#entries.get(id);
    if (!record) return;
    this.#entries.delete(id);
    record.lastUsedAt = this.now();
    this.#entries.set(id, record);
  }

  hit(id, kind) {
    this.touch(id);
    if (kind === 'exact') this.#stats.exactHits += 1;
    else this.#stats.rangeHits += 1;
  }

  noteLookup() {
    this.#stats.lookups += 1;
  }

  noteMiss() {
    this.#stats.misses += 1;
  }

  drop(id) {
    if (this.#entries.delete(id)) this.#stats.staleDrops += 1;
  }

  dropAgent(agentId) {
    for (const [id, record] of this.#entries) {
      if (record.agentId === agentId) this.#entries.delete(id);
    }
  }

  dropPrefetched(agentId, source = null, keep = null) {
    let dropped = 0;
    for (const [id, record] of this.#entries) {
      if (record.agentId !== agentId) continue;
      if (keep?.has(id)) continue;
      if (typeof record.source !== 'string' || record.source.length === 0) continue;
      if (source !== null && record.source !== source) continue;
      this.#entries.delete(id);
      dropped += 1;
    }
    this.#stats.staleDrops += dropped;
    return dropped;
  }

  stats() {
    const now = this.now();
    for (const [id, record] of this.#entries) if (now >= record.expiresAt) this.#entries.delete(id);
    return { entries: this.#entries.size, ...this.#stats };
  }

  clear() {
    this.#entries.clear();
  }
}
