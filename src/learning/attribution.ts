export type AttributionPrediction = 'exact' | 'covered' | 'wrong' | 'expired' | 'unknown';
export type AttributionService = 'native' | 'exact' | 'derived' | 'joined';

export interface AttributionOutcome {
  readonly callId: string;
  readonly sessionId: string;
  readonly toolName: string;
  readonly toolOK: boolean;
  readonly prediction: AttributionPrediction;
  readonly service: AttributionService;
  readonly verified: boolean;
  readonly reward: number | null;
  readonly waitMs: number;
  readonly savedMs: null;
  readonly candidateId?: string;
  readonly source?: string;
  readonly auxiliarySources: readonly string[];
}

interface CandidateRecord {
  readonly id: string;
  readonly sessionId: string;
  readonly toolName: string;
  readonly argsKey: string;
  readonly normalizedArgs: Record<string, unknown>;
  readonly source: string;
  readonly confidence: number;
  readonly observedAt: number;
  status: 'unseen' | 'claimed' | 'expired' | 'wasted';
}

interface CallRecord {
  readonly sessionId: string;
  readonly callId: string;
  readonly toolName: string;
  readonly startedAt: number;
  readonly matches: CandidateRecord[];
  readonly exact: boolean;
  readonly covered: boolean;
  readonly hadExpired: boolean;
  readonly hadCandidates: boolean;
  service: AttributionService;
  begun: boolean;
}

function normalizePathText(value: string): string {
  return value.replace(/\\/g, '/').replace(/\/\.\//g, '/').replace(/\/+/g, '/');
}

function canonicalValue(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalValue).join(',')}]`;
  return `{${Object.keys(value as Record<string, unknown>).sort().map((key) => `${JSON.stringify(key)}:${canonicalValue((value as Record<string, unknown>)[key])}`).join(',')}}`;
}

/**
 * Tool-specific argument normalization: aliases, path separators and read range
 * defaults are canonicalized; other tool arguments are kept intact with a
 * stable key order at serialization. Array order is preserved.
 */
export function normalizeToolArguments(toolName: string, args: unknown): Record<string, unknown> {
  const source = args && typeof args === 'object' && !Array.isArray(args) ? { ...(args as Record<string, unknown>) } : {};
  const tool = toolName === 'read_file' || toolName === 'readFile' ? 'read' : toolName === 'grep_search' ? 'grep' : toolName;
  if (tool === 'read') {
    const rawPath = typeof source.file_path === 'string' ? source.file_path : typeof source.filePath === 'string' ? source.filePath : typeof source.path === 'string' ? source.path : null;
    const out: Record<string, unknown> = { ...source };
    if (rawPath !== null) out.file_path = normalizePathText(rawPath);
    const offset = Number.isInteger(source.offset) && (source.offset as number) > 0 ? source.offset : 1;
    out.offset = offset;
    const limit = Number.isInteger(source.limit) && (source.limit as number) > 0 ? source.limit : null;
    out.limit = limit;
    delete out.filePath;
    delete out.path;
    return out;
  }
  if (tool === 'grep' || tool === 'glob') {
    if (typeof source.query === 'string' && typeof source.pattern !== 'string') source.pattern = source.query;
    delete source.query;
    return source;
  }
  return source;
}

export function canonicalToolArguments(toolName: string, args: unknown): string {
  return canonicalValue(normalizeToolArguments(toolName, args));
}

function isReadRangeCovered(candidate: Record<string, unknown>, requested: Record<string, unknown>): boolean {
  if (typeof candidate.file_path !== 'string' || requested.file_path !== candidate.file_path) return false;
  const cOffset = Number(candidate.offset) || 1;
  const rOffset = Number(requested.offset) || 1;
  const cLimit = candidate.limit === null || candidate.limit === undefined ? Infinity : Number(candidate.limit);
  const rLimit = requested.limit === null || requested.limit === undefined ? Infinity : Number(requested.limit);
  const cEnd = cLimit === Infinity ? Infinity : cOffset + cLimit - 1;
  const rEnd = rLimit === Infinity ? Infinity : rOffset + rLimit - 1;
  return cOffset <= rOffset && cEnd >= rEnd;
}

/**
 * PR01 attribution ledger. Predictions are frozen at formal call start; later
 * predictions never count for that call. Rewards are emitted only when a
 * prediction matched, the formal tool succeeded and the call was actually
 * served from verified evidence. Native fallback, wrong/expired predictions and
 * background speculation never earn a bandit reward. savedMs stays null until
 * a serial control or paired replay exists.
 */
export class AttributionTracker {
  #now: () => number;
  #maxCandidatesPerSession: number;
  #expiryMs: number;
  #seq = 0;
  #candidates = new Map<string, CandidateRecord[]>();
  #calls = new Map<string, CallRecord>();
  #outcomes: AttributionOutcome[] = [];
  #maxOutcomes: number;
  #counters = { exact: 0, covered: 0, wrong: 0, expired: 0, unknown: 0, service: { native: 0, exact: 0, derived: 0, joined: 0 }, verified: 0, rewards: 0, auxCoverage: 0, waste: 0 };

  constructor({ now = () => Date.now(), maxCandidatesPerSession = 64, expiryMs = 30000, maxOutcomes = 512 }: { now?: () => number; maxCandidatesPerSession?: number; expiryMs?: number; maxOutcomes?: number } = {}) {
    this.#now = now;
    this.#maxCandidatesPerSession = maxCandidatesPerSession;
    this.#expiryMs = expiryMs;
    this.#maxOutcomes = maxOutcomes;
  }

  #key(sessionId: string, callId: string): string { return `${sessionId}\u0000${callId}`; }

  observePrediction(sessionId: string, candidates: readonly any[]): void {
    if (typeof sessionId !== 'string' || sessionId.length === 0 || !Array.isArray(candidates)) return;
    let list = this.#candidates.get(sessionId);
    if (!list) { list = []; this.#candidates.set(sessionId, list); }
    const at = this.#now();
    for (const raw of candidates) {
      if (!raw || typeof raw.toolName !== 'string' || raw.toolName.length === 0) continue;
      list.push({
        id: String(raw.intentId ?? `candidate-${++this.#seq}`),
        sessionId,
        toolName: raw.toolName,
        normalizedArgs: normalizeToolArguments(raw.toolName, raw.arguments ?? {}),
        argsKey: canonicalToolArguments(raw.toolName, raw.arguments ?? {}),
        source: typeof raw.source === 'string' ? raw.source : 'unknown',
        confidence: typeof raw.confidence === 'number' && Number.isFinite(raw.confidence) ? raw.confidence : 0,
        observedAt: at,
        status: 'unseen',
      });
    }
    while (list.length > this.#maxCandidatesPerSession) {
      const dropped = list.shift();
      if (dropped && dropped.status === 'unseen') { dropped.status = 'wasted'; this.#counters.waste += 1; }
    }
  }

  /** Valid only before beginCall for this callId. */
  noteService(sessionId: string, callId: string, service: AttributionService): void {
    const call = this.#calls.get(this.#key(sessionId, callId));
    if (!call) return;
    if (service !== 'native') call.service = service;
  }

  beginCall({ sessionId, callId, toolName, args }: { sessionId: string; callId?: string | null; toolName: string; args?: unknown }): string {
    const id = typeof callId === 'string' && callId.length > 0 ? callId : `local-${++this.#seq}`;
    const key = this.#key(sessionId, id);
    if (this.#calls.has(key)) return id;
    const at = this.#now();
    const list = this.#candidates.get(sessionId) ?? [];
    const normalized = normalizeToolArguments(toolName, args ?? {});
    const requestedKey = canonicalValue(normalized);
    const canonicalTool = toolName === 'read_file' || toolName === 'readFile' ? 'read' : toolName === 'grep_search' ? 'grep' : toolName;
    let hadExpired = false, hadFresh = false;
    const matches: CandidateRecord[] = [];
    let exact = false, covered = false;
    for (const candidate of list) {
      if (candidate.status !== 'unseen') continue;
      if (candidate.observedAt > at) continue;
      if (at - candidate.observedAt > this.#expiryMs) { candidate.status = 'expired'; hadExpired = true; continue; }
      hadFresh = true;
      const candTool = candidate.toolName === 'read_file' || candidate.toolName === 'readFile' ? 'read' : candidate.toolName === 'grep_search' ? 'grep' : candidate.toolName;
      if (candTool !== canonicalTool) continue;
      if (candidate.argsKey === requestedKey || canonicalValue(normalizeToolArguments(canonicalTool, candidate.normalizedArgs)) === requestedKey) {
        matches.push(candidate); exact = true;
      } else if (canonicalTool === 'read' && isReadRangeCovered(candidate.normalizedArgs, normalized)) {
        matches.push(candidate); covered = true;
      }
    }
    matches.sort((a, b) => b.confidence - a.confidence);
    for (const m of matches) m.status = 'claimed';
    this.#calls.set(key, { sessionId, callId: id, toolName, startedAt: at, matches, exact, covered, hadExpired, hadCandidates: hadFresh, service: 'native', begun: true });
    return id;
  }

  finishCall({ sessionId, callId, toolName, ok }: { sessionId: string; callId?: string | null; toolName: string; ok: boolean }): AttributionOutcome {
    let key = typeof callId === 'string' && callId.length > 0 ? this.#key(sessionId, callId) : '';
    let call = key ? this.#calls.get(key) : undefined;
    if (!call) {
      // A formal call that never went through start is censored, never rewarded.
      const id = typeof callId === 'string' && callId.length > 0 ? callId : `local-${++this.#seq}`;
      const outcome: AttributionOutcome = { callId: id, sessionId, toolName, toolOK: ok === true, prediction: 'unknown', service: 'native', verified: false, reward: null, waitMs: 0, savedMs: null, auxiliarySources: [] };
      this.#record(outcome); return outcome;
    }
    key = this.#key(sessionId, call.callId);
    const at = this.#now();
    const prediction: AttributionPrediction = call.exact ? 'exact' : call.covered ? 'covered' : call.hadExpired && !call.hadCandidates ? 'expired' : call.hadCandidates ? 'wrong' : 'unknown';
    const toolOK = ok === true;
    const service = call.service;
    const primary = call.matches[0];
    const verified = toolOK && primary !== undefined && (prediction === 'exact' || prediction === 'covered') && service !== 'native';
    const reward = prediction === 'exact' || prediction === 'covered' ? (verified ? 1 : 0) : prediction === 'unknown' ? null : 0;
    const auxiliarySources = call.matches.slice(1).map((m) => m.source);
    const waitMs = Math.max(0, at - call.startedAt);
    const outcome: AttributionOutcome = {
      callId: call.callId, sessionId, toolName, toolOK, prediction, service, verified, reward, waitMs, savedMs: null,
      ...(primary ? { candidateId: primary.id, source: primary.source } : {}), auxiliarySources,
    };
    this.#counters[prediction] += 1;
    this.#counters.service[service] += 1;
    if (verified) this.#counters.verified += 1;
    if (auxiliarySources.length > 0) this.#counters.auxCoverage += auxiliarySources.length;
    if (reward === 1) this.#counters.rewards += 1;
    this.#calls.delete(key);
    this.#record(outcome);
    return outcome;
  }

  expireUnused(sessionId?: string, now = this.#now()): number {
    let count = 0;
    for (const [sid, list] of this.#candidates) {
      if (sessionId !== undefined && sid !== sessionId) continue;
      for (const c of list) {
        if (c.status === 'unseen' && now - c.observedAt > this.#expiryMs) { c.status = 'expired'; count += 1; this.#counters.waste += 1; }
      }
      // Keep only bounded recent records to avoid unbounded history.
      this.#candidates.set(sid, list.filter((c) => c.status === 'unseen' && now - c.observedAt <= this.#expiryMs).slice(-this.#maxCandidatesPerSession));
    }
    return count;
  }

  #record(outcome: AttributionOutcome): void {
    this.#outcomes.push(outcome);
    while (this.#outcomes.length > this.#maxOutcomes) this.#outcomes.shift();
  }

  outcomes(): readonly AttributionOutcome[] { return [...this.#outcomes]; }
  clearSession(sessionId: string): void {
    this.#candidates.delete(sessionId);
    for (const [key, call] of this.#calls) if (call.sessionId === sessionId) this.#calls.delete(key);
  }
  stats() { return { ...this.#counters, service: { ...this.#counters.service }, recorded: this.#outcomes.length, pendingCandidates: [...this.#candidates.values()].reduce((n, l) => n + l.filter((c) => c.status === 'unseen').length, 0) }; }
}
