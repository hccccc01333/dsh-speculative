import path from 'node:path';

function pathKey(filePath) {
  const normalized = path.normalize(filePath);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function contextKey(tokens) {
  return tokens.map((token) => token.key).join('\u0001');
}

/**
 * Session-local n-gram predictor over tool-call tokens.
 * A token is `{ key, kind: 'read', path }` for successful reads, or
 * `{ key, kind: 'tool', name }` for every other tool. Contexts of order
 * 1..maxOrder are learned, and prediction backs off from the longest
 * context to the shortest that meets the support and confidence thresholds.
 */
export class ToolNgramPredictor {
  #sessions = new Map();

  constructor({
    maxSessions = 64,
    maxOrder = 2,
    maxEdgesPerSession = 512,
    minCount = 2,
    minConfidence = 0.5,
  } = {}) {
    this.maxSessions = maxSessions;
    this.maxOrder = Math.min(3, Math.max(1, maxOrder));
    this.maxEdgesPerSession = maxEdgesPerSession;
    this.minCount = minCount;
    this.minConfidence = minConfidence;
  }

  #prune(state) {
    let chosen;
    for (const [order, table] of state.tables) {
      for (const [context, byNext] of table) {
        for (const [nextKey, entry] of byNext) {
          if (!chosen || entry.count < chosen.entry.count) {
            chosen = { order, context, nextKey, entry };
          }
        }
      }
    }
    if (!chosen) return;
    const table = state.tables.get(chosen.order);
    const byNext = table.get(chosen.context);
    byNext.delete(chosen.nextKey);
    const totals = state.totals.get(chosen.order);
    const remaining = Math.max(0, (totals?.get(chosen.context) ?? 0) - chosen.entry.count);
    if (remaining === 0) totals?.delete(chosen.context);
    else totals?.set(chosen.context, remaining);
    state.edgeCount -= 1;
    if (byNext.size === 0) table.delete(chosen.context);
  }

  observe(sessionId, token) {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return null;
    if (!token || typeof token.key !== 'string' || token.key.length === 0) return null;

    let state = this.#sessions.get(sessionId);
    if (!state) {
      state = { tokens: [], tables: new Map(), totals: new Map(), edgeCount: 0 };
    }
    this.#sessions.delete(sessionId);
    this.#sessions.set(sessionId, state);

    for (let order = 1; order <= this.maxOrder && state.tokens.length >= order; order += 1) {
      const key = contextKey(state.tokens.slice(-order));
      let table = state.tables.get(order);
      if (!table) {
        table = new Map();
        state.tables.set(order, table);
      }
      let byNext = table.get(key);
      if (!byNext) {
        byNext = new Map();
        table.set(key, byNext);
      }
      const previous = byNext.get(token.key);
      if (previous) {
        previous.count += 1;
        previous.token = token;
      } else {
        byNext.set(token.key, { count: 1, token });
        state.edgeCount += 1;
      }
      let totals = state.totals.get(order);
      if (!totals) {
        totals = new Map();
        state.totals.set(order, totals);
      }
      totals.set(key, (totals.get(key) ?? 0) + 1);
    }

    while (state.edgeCount > this.maxEdgesPerSession) this.#prune(state);

    state.tokens.push(token);
    while (state.tokens.length > this.maxOrder) state.tokens.shift();

    while (this.#sessions.size > this.maxSessions) {
      const oldest = this.#sessions.keys().next().value;
      this.#sessions.delete(oldest);
    }
    return this.predict(sessionId);
  }

  predict(sessionId) {
    const state = this.#sessions.get(sessionId);
    if (!state) return null;
    for (let order = Math.min(this.maxOrder, state.tokens.length); order >= 1; order -= 1) {
      const key = contextKey(state.tokens.slice(-order));
      const byNext = state.tables.get(order)?.get(key);
      if (!byNext || byNext.size === 0) continue;
      const total = state.totals.get(order)?.get(key) ?? 0;
      if (total <= 0) continue;

      let best;
      for (const entry of byNext.values()) {
        if (!best || entry.count > best.count) best = entry;
      }
      const confidence = best.count / total;
      if (best.count < this.minCount || confidence < this.minConfidence) continue;
      return {
        token: best.token,
        count: best.count,
        confidence: Math.round(confidence * 1000) / 1000,
        order,
      };
    }
    return null;
  }

  clearAll() { this.#sessions.clear(); }

  delete(sessionId) {
    this.#sessions.delete(sessionId);
  }

  size() {
    return this.#sessions.size;
  }
}

export function tokenFromToolResult(exec, result) {
  if (exec?.name === 'read' && result && result.isError === false) {
    const value = result.value;
    if (value && typeof value === 'object' && typeof value.path === 'string' && value.path.length > 0) {
      return {
        key: `read\u0000${pathKey(value.path)}`,
        kind: 'read',
        name: 'read',
        path: value.path,
      };
    }
  }
  const name = typeof exec?.name === 'string' && exec.name.length > 0 ? exec.name : 'unknown';
  return { key: `tool\u0000${name}`, kind: 'tool', name };
}
