function clone(value) {
  if (value === undefined) return value;
  if (typeof structuredClone === 'function') {
    try { return structuredClone(value); } catch { /* fall back */ }
  }
  try { return JSON.parse(JSON.stringify(value)); } catch { return value; }
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * Short-lived exact-match cache for read-only tool previews inferred from the
 * live assistant stream. Scoped per agent/tool/arguments; TTL heuristic and
 * session-drop invalidation only (not a workspace-version guarantee).
 */
export function createToolPreviewCache({ ttlMs = 3000, maxEntries = 64, now = () => Date.now() } = {}) {
  const entries = new Map();
  const counters = { stored: 0, hits: 0, misses: 0, dropped: 0, expired: 0 };
  const safeTtl = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : 3000;
  const safeMax = Number.isInteger(maxEntries) && maxEntries > 0 ? maxEntries : 64;
  const keyOf = (sessionId, toolName, args) => `${sessionId}\u0000${toolName}\u0000${canonical(args)}`;
  const expire = () => {
    const current = now();
    for (const [key, entry] of entries) {
      if (current - entry.createdAt > safeTtl) { entries.delete(key); counters.expired += 1; }
    }
  };
  return {
    remember(sessionId, toolName, args, result) {
      if (typeof sessionId !== 'string' || sessionId.length === 0 || typeof toolName !== 'string' || toolName.length === 0) return false;
      if (!result || typeof result !== 'object' || result.isError !== false) return false;
      expire();
      const key = keyOf(sessionId, toolName, args ?? {});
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
    },
    lookup(sessionId, toolName, args) {
      expire();
      const entry = entries.get(keyOf(sessionId, toolName, args ?? {}));
      if (!entry) { counters.misses += 1; return null; }
      counters.hits += 1;
      return clone(entry.result);
    },
    dropSession(sessionId) {
      if (typeof sessionId !== 'string' || sessionId.length === 0) return 0;
      let dropped = 0;
      for (const key of [...entries.keys()]) {
        if (key.startsWith(`${sessionId}\u0000`)) { entries.delete(key); dropped += 1; }
      }
      counters.dropped += dropped;
      return dropped;
    },
    stats() { expire(); return { entries: entries.size, ...counters }; },
    clear() { entries.clear(); },
  };
}
