export interface SessionPrediction {
  readonly sessionId: string;
  readonly agentId: string;
  readonly workspaceId: string;
  readonly instanceId: string;
  readonly turnId: string;
  readonly revision: number;
  readonly predictions: readonly unknown[];
  readonly createdAt: number;
  readonly expiresAt: number;
}

/**
 * Session-scoped prediction store. Global stats never expose prediction text;
 * clients can only query one validated session and receive its own entry.
 */
export class SessionPredictionStore {
  #now: () => number;
  #maxSessions: number;
  #entries = new Map<string, SessionPrediction>();
  #counters = { recorded: 0, served: 0, expired: 0, rejected: 0, evicted: 0 };

  constructor({ now = () => Date.now(), maxSessions = 128 }: { now?: () => number; maxSessions?: number } = {}) {
    this.#now = now;
    this.#maxSessions = Number.isInteger(maxSessions) && maxSessions > 0 ? maxSessions : 128;
  }

  #purgeExpired(): void {
    const now = this.#now();
    for (const [sessionId, entry] of this.#entries) {
      if (entry.expiresAt <= now) { this.#entries.delete(sessionId); this.#counters.expired += 1; }
    }
  }

  record(entry: SessionPrediction): boolean {
    if (!entry || typeof entry.sessionId !== 'string' || entry.sessionId.length === 0 || entry.sessionId.length > 160) return false;
    if (!Array.isArray(entry.predictions) || typeof entry.expiresAt !== 'number' || entry.expiresAt <= this.#now()) { this.#counters.rejected += 1; return false; }
    this.#purgeExpired();
    this.#entries.delete(entry.sessionId);
    if (this.#entries.size >= this.#maxSessions) {
      let oldestKey: string | null = null;
      let oldest = Infinity;
      for (const [key, value] of this.#entries) if (value.createdAt < oldest) { oldest = value.createdAt; oldestKey = key; }
      if (oldestKey !== null) { this.#entries.delete(oldestKey); this.#counters.evicted += 1; }
    }
    this.#entries.set(entry.sessionId, { ...entry, predictions: entry.predictions.map((prediction) => ({ ...(prediction as Record<string, unknown>) })) });
    this.#counters.recorded += 1;
    return true;
  }

  /** Returns only the requested session entry after context checks. */
  query(sessionId: string, context: { instanceId?: string | null; turnId?: string | null; revision?: number | null } = {}): SessionPrediction | null {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return null;
    this.#purgeExpired();
    const entry = this.#entries.get(sessionId);
    if (!entry || entry.expiresAt <= this.#now()) return null;
    if (context.instanceId !== undefined && context.instanceId !== null && entry.instanceId !== 'idle-prepare' && entry.instanceId !== context.instanceId) return null;
    if (context.turnId !== undefined && context.turnId !== null && entry.turnId !== context.turnId) return null;
    if (typeof context.revision === 'number' && Number.isInteger(context.revision) && entry.revision < context.revision) return null;
    this.#counters.served += 1;
    return { ...entry, predictions: entry.predictions.map((prediction) => ({ ...(prediction as Record<string, unknown>) })) };
  }

  clear(sessionId: string): void { this.#entries.delete(sessionId); }
  clearAll(): void { this.#entries.clear(); }
  stats() {
    this.#purgeExpired();
    return { ...this.#counters, sessions: this.#entries.size, maxSessions: this.#maxSessions };
  }
}
