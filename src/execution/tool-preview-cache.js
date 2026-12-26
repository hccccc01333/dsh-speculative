import { streamPreviewKey } from './stream-tool-preview.js';

function clone(value) {
  if (value === undefined) return value;
  if (typeof structuredClone === 'function') {
    try { return structuredClone(value); } catch { /* fall back */ }
  }
  try { return JSON.parse(JSON.stringify(value)); } catch { return value; }
}

/**
 * Short-lived exact-match cache for read-only tool previews inferred from the
 * live assistant stream or a committed search. TTL bounds retention. Only a
 * matching version covering the entire result scope authorizes a hit.
 */
export function createToolPreviewCache({ ttlMs = 3000, maxEntries = 64, now = () => Date.now() } = {}) {
  const entries = new Map();
  const counters = { stored: 0, hits: 0, misses: 0, dropped: 0, expired: 0 };
  const safeTtl = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : 3000;
  const safeMax = Number.isInteger(maxEntries) && maxEntries > 0 ? maxEntries : 64;
  const expire = () => {
    const current = now();
    for (const [key, entry] of entries) {
      if (current - entry.createdAt > safeTtl) { entries.delete(key); counters.expired += 1; }
    }
  };
  return {
    remember(sessionId, toolName, args, result, version) {
      if (typeof version !== 'string' || !version.trim()) return false;
      if (typeof sessionId !== 'string' || sessionId.length === 0 || typeof toolName !== 'string' || toolName.length === 0) return false;
      if (!result || typeof result !== 'object' || result.isError !== false ||
          result.concludesTurn === true || result.additionalContexts?.length) return false;
      expire();
      const key = streamPreviewKey(sessionId, toolName, args ?? {});
      entries.delete(key);
      entries.set(key, Object.freeze({ result: clone(result), version, createdAt: now() }));
      while (entries.size > safeMax) {
        const oldest = entries.keys().next().value;
        if (typeof oldest !== 'string') break;
        entries.delete(oldest);
        counters.dropped += 1;
      }
      counters.stored += 1;
      return true;
    },
    lookup(sessionId, toolName, args, version) {
      if (typeof sessionId !== 'string' || !sessionId) return null;
      expire();
      const entry = entries.get(streamPreviewKey(sessionId, toolName, args ?? {}));
      if (!entry || entry.version !== version) { counters.misses += 1; return null; }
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
