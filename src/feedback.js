const PRIOR_SCORE = 0.5;
const GLOBAL_SESSION = '*';

function round3(value) {
  return Math.round(value * 1000) / 1000;
}

function sessionKey(sessionId) {
  return typeof sessionId === 'string' && sessionId.length > 0 ? sessionId : GLOBAL_SESSION;
}

/**
 * Per-session, per-source success tracking for speculative predictions.
 * Sources earn a smoothed hit rate from stored prefetch results and later
 * cache hits inside the same session. The weight is neutral (1.0) with no
 * data and starts at 0.5 for repeated misses; hits can raise it past 1.5.
 * Sessions are bounded and evicted oldest-first; stats() aggregates across
 * sessions without exposing session identifiers.
 */
export class FeedbackStore {
  #sessions = new Map();
  #maxSources;
  #maxSessions;

  constructor({ maxSources = 32, maxSessions = 64 } = {}) {
    this.#maxSources = maxSources;
    this.#maxSessions = maxSessions;
  }

  #entry(source, sessionId) {
    if (typeof source !== 'string' || source.length === 0 || source.length > 64) return null;
    const key = sessionKey(sessionId);
    let session = this.#sessions.get(key);
    if (!session) {
      if (this.#sessions.size >= this.#maxSessions) {
        const oldest = this.#sessions.keys().next().value;
        this.#sessions.delete(oldest);
      }
      session = new Map();
      this.#sessions.set(key, session);
    }
    let entry = session.get(source);
    if (!entry) {
      if (session.size >= this.#maxSources) return null;
      entry = { stored: 0, hits: 0 };
      session.set(source, entry);
    }
    return entry;
  }

  noteStore(source, sessionId) {
    const entry = this.#entry(source, sessionId);
    if (entry) entry.stored += 1;
  }

  noteHit(source, sessionId) {
    const entry = this.#entry(source, sessionId);
    if (entry) entry.hits += 1;
  }

  score(source, sessionId) {
    const session = this.#sessions.get(sessionKey(sessionId));
    const entry = session?.get(source);
    if (!entry) return PRIOR_SCORE;
    return (entry.hits + 1) / (entry.stored + 2);
  }

  weight(source, sessionId) {
    return 0.5 + this.score(source, sessionId);
  }

  threshold(sessionId) {
    const session = this.#sessions.get(sessionKey(sessionId));
    let stored = 0;
    let hits = 0;
    if (session) {
      for (const entry of session.values()) {
        stored += entry.stored;
        hits += entry.hits;
      }
    }
    const precision = (hits + 1) / (stored + 2);
    return round3(Math.min(0.5, Math.max(0.2, 0.35 + (0.5 - precision) * 0.3)));
  }

  clearAll() { this.#sessions.clear(); }

  delete(sessionId) {
    this.#sessions.delete(sessionKey(sessionId));
  }

  stats() {
    const aggregate = new Map();
    for (const session of this.#sessions.values()) {
      for (const [source, entry] of session) {
        const total = aggregate.get(source) ?? { stored: 0, hits: 0 };
        total.stored += entry.stored;
        total.hits += entry.hits;
        aggregate.set(source, total);
      }
    }
    const out = {};
    for (const [source, entry] of aggregate) {
      out[source] = {
        stored: entry.stored,
        hits: entry.hits,
        score: round3((entry.hits + 1) / (entry.stored + 2)),
        weight: round3(0.5 + (entry.hits + 1) / (entry.stored + 2)),
      };
    }
    return out;
  }
}
