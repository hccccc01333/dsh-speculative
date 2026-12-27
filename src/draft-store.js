const RAW_PHASES = new Set(['plain', 'adjudicating', 'claimed', 'submitting', 'sending']);

export class DraftStore {
  #sessions = new Map();

  constructor({ maxSessions = 64, maxChars = 8192, now = () => Date.now() } = {}) {
    this.maxSessions = maxSessions;
    this.maxChars = maxChars;
    this.now = now;
  }

  update(input) {
    if (input === null || typeof input !== 'object' || Array.isArray(input)) {
      return { accepted: false, reason: 'bad-input' };
    }
    const sessionId = input.sessionId;
    if (typeof sessionId !== 'string' || sessionId.length === 0 || sessionId.length > 128) {
      return { accepted: false, reason: 'bad-session' };
    }

    const instanceId = typeof input.instanceId === 'string' ? input.instanceId.slice(0, 64) : '';
    const instanceStartedAt =
      typeof input.instanceStartedAt === 'number' &&
      Number.isFinite(input.instanceStartedAt) &&
      input.instanceStartedAt >= 0
        ? Math.floor(input.instanceStartedAt)
        : null;
    const revision = Number.isInteger(input.revision) && input.revision >= 0 ? input.revision : 0;
    const phase = input.phase === 'plain' ? 'plain' : 'busy';
    const requestedRawPhase = typeof input.rawPhase === 'string' ? input.rawPhase : null;
    const rawPhase = requestedRawPhase && RAW_PHASES.has(requestedRawPhase)
      ? requestedRawPhase
      : phase === 'plain'
        ? 'plain'
        : null;
    const dialogueTurn = Number.isSafeInteger(input.dialogueTurn) ? input.dialogueTurn : null;
    const dialogueMode = ['collaborate', 'guide'].includes(input.dialogueMode) ? input.dialogueMode : 'local';
    const rawText = typeof input.text === 'string' ? input.text : '';
    const text = phase === 'plain' ? rawText.slice(0, this.maxChars) : '';

    const previous = this.#sessions.get(sessionId);
    if (previous && previous.instanceId === instanceId && revision < previous.revision) {
      return { accepted: false, reason: 'stale-revision' };
    }
    if (
      previous &&
      previous.instanceId !== instanceId &&
      instanceStartedAt !== null &&
      typeof previous.instanceStartedAt === 'number' &&
      instanceStartedAt < previous.instanceStartedAt
    ) {
      return { accepted: false, reason: 'stale-instance' };
    }
    if (
      previous &&
      previous.instanceId === instanceId &&
      revision === previous.revision &&
      dialogueTurn === previous.dialogueTurn && dialogueMode === previous.dialogueMode &&
      phase === previous.phase &&
      rawPhase === previous.rawPhase &&
      text === previous.text
    ) {
      return { accepted: true, unchanged: true, snapshot: previous };
    }

    const record = {
      sessionId,
      instanceId,
      instanceStartedAt,
      revision,
      phase,
      rawPhase,
      dialogueMode,
      dialogueTurn,
      text,
      charCount: rawText.length,
      candidates: [],
      graph: null,
      updatedAt: this.now(),
    };
    this.#sessions.delete(sessionId);
    this.#sessions.set(sessionId, record);
    while (this.#sessions.size > this.maxSessions) {
      const oldest = this.#sessions.keys().next().value;
      this.#sessions.delete(oldest);
    }
    return { accepted: true, unchanged: false, snapshot: record };
  }

  setCandidates(sessionId, revision, candidates) {
    const record = this.#sessions.get(sessionId);
    if (!record || record.revision !== revision) return null;
    record.candidates = candidates;
    return record;
  }

  setGraph(sessionId, revision, graph) {
    const record = this.#sessions.get(sessionId);
    if (!record || record.revision !== revision) return null;
    record.graph = graph;
    return record;
  }

  get(sessionId) {
    return this.#sessions.get(sessionId);
  }

  clearAll() { this.#sessions.clear(); }

  clear(sessionId) {
    this.#sessions.delete(sessionId);
  }

  size() {
    return this.#sessions.size;
  }
}
