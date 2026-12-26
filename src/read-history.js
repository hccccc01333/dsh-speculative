export class ReadHistory {
  #sessions = new Map();

  constructor({ maxSessions = 64, maxPerSession = 16 } = {}) {
    this.maxSessions = maxSessions;
    this.maxPerSession = maxPerSession;
  }

  record(sessionId, filePath) {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return;
    if (typeof filePath !== 'string' || filePath.length === 0) return;

    const key = process.platform === 'win32' ? filePath.toLowerCase() : filePath;
    let entries = this.#sessions.get(sessionId);
    if (!entries) entries = [];
    const previous = entries.findIndex((entry) => entry.key === key);
    if (previous >= 0) entries.splice(previous, 1);
    entries.push({ key, path: filePath });
    while (entries.length > this.maxPerSession) entries.shift();

    this.#sessions.delete(sessionId);
    this.#sessions.set(sessionId, entries);
    while (this.#sessions.size > this.maxSessions) {
      const oldest = this.#sessions.keys().next().value;
      this.#sessions.delete(oldest);
    }
  }

  recent(sessionId, limit = 2) {
    const entries = this.#sessions.get(sessionId);
    if (!entries || entries.length === 0) return [];
    return entries
      .slice(-Math.max(0, limit))
      .reverse()
      .map((entry) => entry.path);
  }

  clearAll() { this.#sessions.clear(); }

  delete(sessionId) {
    this.#sessions.delete(sessionId);
  }

  size() {
    return this.#sessions.size;
  }
}
