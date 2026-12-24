function clone(value) {
  if (value === undefined) return value;
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value);
    } catch {
      // Fall through to JSON clone.
    }
  }
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return value;
  }
}

/**
 * Short-lived exact-match cache for simple `grep({pattern})` results.
 * Entries are populated only from committed transaction results. It is a
 * bounded TTL freshness heuristic (not a workspace-version guarantee) and is
 * invalidated when a draft is cancelled/changed for that session.
 */
export function createSearchReuseCache({ ttlMs = 3000, maxEntries = 64, now = () => Date.now() } = {}) {
  const entries = new Map();
  const counters = { stored: 0, hits: 0, misses: 0, dropped: 0, expired: 0 };
  const safeTtl = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : 3000;
  const safeMax = Number.isInteger(maxEntries) && maxEntries > 0 ? maxEntries : 64;
  const keyOf = (agentId, pattern) => `${agentId}\u0000${pattern}`;

  function expire() {
    const nowMs = now();
    for (const [key, entry] of entries) {
      if (nowMs - entry.createdAt > safeTtl) {
        entries.delete(key);
        counters.expired += 1;
      }
    }
  }

  function remember(agentId, pattern, result) {
    if (typeof agentId !== 'string' || agentId.length === 0) return false;
    if (typeof pattern !== 'string' || pattern.length === 0) return false;
    if (!result || typeof result !== 'object' || result.isError !== false) return false;
    expire();
    const key = keyOf(agentId, pattern);
    entries.delete(key);
    entries.set(key, Object.freeze({ result: clone(result), createdAt: now() }));
    while (entries.size > safeMax) {
      const oldest = entries.keys().next().value;
      if (typeof oldest !== 'string') break;
      entries.delete(oldest);
      counters.dropped += 1;
    }
    counters.stored += 1;
    return true;
  }

  function lookup(agentId, args) {
    if (typeof agentId !== 'string' || agentId.length === 0) return null;
    if (!args || typeof args !== 'object' || Array.isArray(args)) return null;
    const keys = Object.keys(args);
    if (keys.length !== 1 || keys[0] !== 'pattern' || typeof args.pattern !== 'string' || args.pattern.length === 0) {
      counters.misses += 1;
      return null;
    }
    expire();
    const entry = entries.get(keyOf(agentId, args.pattern));
    if (!entry) {
      counters.misses += 1;
      return null;
    }
    counters.hits += 1;
    return clone(entry.result);
  }

  function dropSession(agentId) {
    if (typeof agentId !== 'string' || agentId.length === 0) return 0;
    let dropped = 0;
    for (const key of [...entries.keys()]) {
      if (key.startsWith(`${agentId}\u0000`)) {
        entries.delete(key);
        dropped += 1;
      }
    }
    counters.dropped += dropped;
    return dropped;
  }

  function stats() {
    expire();
    return { entries: entries.size, ...counters };
  }

  return { remember, lookup, dropSession, stats, clear: () => entries.clear() };
}
