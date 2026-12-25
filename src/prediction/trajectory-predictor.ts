import type { PredictionCandidate, PredictionContext, Predictor } from './types.ts';

export interface TrajectoryPredictorOptions {
  readonly id?: string;
  readonly maxDepth?: number;
  readonly maxSessions?: number;
  readonly maxOrder?: number;
  readonly maxEdgesPerSession?: number;
  readonly minCount?: number;
  readonly minConfidence?: number;
  readonly shared?: SharedTrajectoryGraph;
}

interface TransitionTable {
  tables: Map<number, Map<string, Map<string, number>>>;
  totals: Map<number, Map<string, number>>;
  edgeCount: number;
}

interface SessionState extends TransitionTable {
  tokens: string[];
  argsByTool: Map<string, Record<string, unknown>>;
  lastArgs: Record<string, unknown>;
}

const ARG_KEYS: Readonly<Record<string, readonly string[]>> = {
  read: ['file_path', 'offset', 'limit'],
  grep: ['pattern'],
  glob: ['pattern'],
  'git.log': ['limit'],
  'files.list': [],
  'git.status': [],
  'git.diff': [],
  'git.show': [],
  'workspace.resolve': [],
};

function boundedInteger(value: unknown, fallback: number, min: number, max: number): number {
  return Number.isInteger(value) ? Math.min(max, Math.max(min, value as number)) : fallback;
}

function boundedNumber(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

function sanitizeArgs(toolName: string, args: unknown): Record<string, unknown> | null {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return null;
  const allowed = ARG_KEYS[toolName];
  if (!allowed) return null;
  const out: Record<string, unknown> = {};
  for (const key of allowed) {
    const value = (args as Record<string, unknown>)[key];
    if (typeof value === 'string' && value.length > 0 && value.length <= 512) out[key] = value;
    else if (Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 100000) out[key] = value;
  }
  return out;
}

function emptyTable(): TransitionTable {
  return { tables: new Map(), totals: new Map(), edgeCount: 0 };
}

/**
 * Bounded process-local shared transition graph. Only tool-name transitions are
 * stored (no paths, drafts, session ids or arguments), so sharing cannot leak
 * session content. Used as a fallback when a session's own support is below
 * threshold. This is order-1..3 name statistics, not LLM/trajectory training.
 */
export class SharedTrajectoryGraph {
  #maxEdges: number;
  #maxOrder: number;
  #graph: TransitionTable = emptyTable();

  constructor({ maxEdges = 2048, maxOrder = 3 }: { maxEdges?: number; maxOrder?: number } = {}) {
    this.#maxEdges = boundedInteger(maxEdges, 2048, 8, 65536);
    this.#maxOrder = boundedInteger(maxOrder, 3, 1, 3);
  }

  observeSequence(tools: readonly string[]): number {
    if (!Array.isArray(tools)) return 0;
    const history: string[] = [];
    let count = 0;
    for (const tool of tools) {
      if (typeof tool !== 'string' || tool.length === 0) continue;
      this.#learn(history, tool);
      history.push(tool);
      if (history.length > 64) history.shift();
      count += 1;
    }
    return count;
  }

  observe(history: readonly string[], nextTool: string): void {
    if (typeof nextTool !== 'string' || nextTool.length === 0) return;
    this.#learn([...history], nextTool);
  }

  #learn(history: readonly string[], nextTool: string): void {
    if (this.#graph.edgeCount >= this.#maxEdges) return;
    for (let order = 1; order <= this.#maxOrder && history.length >= order; order += 1) {
      const context = history.slice(-order).join('\u0001');
      let table = this.#graph.tables.get(order);
      if (!table) { table = new Map(); this.#graph.tables.set(order, table); }
      let byNext = table.get(context);
      if (!byNext) { byNext = new Map(); table.set(context, byNext); }
      const previous = byNext.get(nextTool) ?? 0;
      if (previous === 0) this.#graph.edgeCount += 1;
      byNext.set(nextTool, previous + 1);
      const totals = this.#graph.totals.get(order) ?? new Map<string, number>();
      this.#graph.totals.set(order, totals);
      totals.set(context, (totals.get(context) ?? 0) + 1);
    }
  }

  next(history: readonly string[], options: { maxOrder: number; minCount: number; minConfidence: number }): { tool: string; confidence: number; order: number } | null {
    for (let order = Math.min(options.maxOrder, history.length); order >= 1; order -= 1) {
      const context = history.slice(-order).join('\u0001');
      const byNext = this.#graph.tables.get(order)?.get(context);
      if (!byNext || byNext.size === 0) continue;
      const total = this.#graph.totals.get(order)?.get(context) ?? 0;
      if (total <= 0) continue;
      let bestTool = '';
      let bestCount = 0;
      for (const [tool, count] of byNext) {
        if (count > bestCount) { bestTool = tool; bestCount = count; }
      }
      const confidence = bestCount / total;
      if (bestCount < options.minCount || confidence < options.minConfidence) continue;
      return { tool: bestTool, confidence, order };
    }
    return null;
  }

  stats(): { edges: number; sharedObservations: number } {
    let observations = 0;
    for (const totals of this.#graph.totals.values()) for (const total of totals.values()) observations += total;
    return { edges: this.#graph.edgeCount, sharedObservations: observations };
  }

  clear(): void { this.#graph = emptyTable(); }
}

/**
 * V0.7 trajectory predictor: per-session tool-name transitions (order 1..3,
 * depth <=3) plus parameter memory/dependency reuse for known read-only tool
 * arguments. Later steps remain plan-only; only the first candidate is marked
 * executable. An optional SharedTrajectoryGraph supplies name-only fallback
 * from cross-session aggregated transitions; arguments never enter the shared graph.
 */
export class TrajectoryPredictor implements Predictor {
  readonly id: string;
  #maxDepth: number;
  #maxSessions: number;
  #maxOrder: number;
  #maxEdgesPerSession: number;
  #minCount: number;
  #minConfidence: number;
  #shared: SharedTrajectoryGraph | null;
  #sessions = new Map<string, SessionState>();

  constructor(options: TrajectoryPredictorOptions = {}) {
    this.id = typeof options.id === 'string' && options.id.length > 0 ? options.id : 'trajectory';
    this.#maxDepth = boundedInteger(options.maxDepth, 3, 1, 3);
    this.#maxSessions = boundedInteger(options.maxSessions, 64, 1, 512);
    this.#maxOrder = boundedInteger(options.maxOrder, 3, 1, 3);
    this.#maxEdgesPerSession = boundedInteger(options.maxEdgesPerSession, 512, 8, 8192);
    this.#minCount = boundedInteger(options.minCount, 2, 1, 100);
    this.#minConfidence = boundedNumber(options.minConfidence, 0.5, 0, 1);
    this.#shared = options.shared ?? null;
  }

  #state(sessionId: string): SessionState {
    let state = this.#sessions.get(sessionId);
    if (!state) {
      if (this.#sessions.size >= this.#maxSessions) {
        const oldest = this.#sessions.keys().next().value;
        if (typeof oldest === 'string') this.#sessions.delete(oldest);
      }
      state = { tokens: [], ...emptyTable(), argsByTool: new Map(), lastArgs: {} };
    }
    this.#sessions.delete(sessionId);
    this.#sessions.set(sessionId, state);
    return state;
  }

  #learn(state: SessionState, history: readonly string[], nextTool: string): void {
    if (state.edgeCount < this.#maxEdgesPerSession) {
      for (let order = 1; order <= this.#maxOrder && history.length >= order; order += 1) {
        const context = history.slice(-order).join('\u0001');
        let table = state.tables.get(order);
        if (!table) { table = new Map(); state.tables.set(order, table); }
        let byNext = table.get(context);
        if (!byNext) { byNext = new Map(); table.set(context, byNext); }
        const previous = byNext.get(nextTool) ?? 0;
        if (previous === 0) state.edgeCount += 1;
        byNext.set(nextTool, previous + 1);
        const totals = state.totals.get(order) ?? new Map<string, number>();
        state.totals.set(order, totals);
        totals.set(context, (totals.get(context) ?? 0) + 1);
      }
    }
    this.#shared?.observe(history, nextTool);
  }

  observe(sessionId: string, toolName: string): boolean {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return false;
    if (typeof toolName !== 'string' || toolName.length === 0) return false;
    const state = this.#state(sessionId);
    this.#learn(state, state.tokens, toolName);
    state.tokens.push(toolName);
    if (state.tokens.length > 64) state.tokens.shift();
    return true;
  }

  /** Observe a formal tool call with arguments: learns transition pattern plus per-tool argument memory. */
  observeTool(sessionId: string, toolName: string, args?: unknown): boolean {
    if (typeof args !== 'object' || args === null) return this.observe(sessionId, toolName);
    if (!this.observe(sessionId, toolName)) return false;
    const state = this.#state(sessionId);
    const sanitized = sanitizeArgs(toolName, args);
    if (sanitized) {
      state.argsByTool.set(toolName, { ...sanitized });
      state.lastArgs = { ...sanitized };
    }
    return true;
  }

  observeSequence(sessionId: string, tools: readonly string[]): number {
    if (typeof sessionId !== 'string' || sessionId.length === 0 || !Array.isArray(tools)) return 0;
    const state = this.#state(sessionId);
    const history: string[] = [];
    let observed = 0;
    for (const tool of tools) {
      if (typeof tool !== 'string' || tool.length === 0) continue;
      this.#learn(state, history, tool);
      history.push(tool);
      if (history.length > 64) history.shift();
      observed += 1;
    }
    state.tokens = history;
    return observed;
  }

  #next(state: SessionState, history: readonly string[]): { tool: string; confidence: number; order: number; shared: boolean } | null {
    for (let order = Math.min(this.#maxOrder, history.length); order >= 1; order -= 1) {
      const context = history.slice(-order).join('\u0001');
      const byNext = state.tables.get(order)?.get(context);
      if (!byNext || byNext.size === 0) continue;
      const total = state.totals.get(order)?.get(context) ?? 0;
      if (total <= 0) continue;
      let bestTool = '';
      let bestCount = 0;
      for (const [tool, count] of byNext) {
        if (count > bestCount) { bestTool = tool; bestCount = count; }
      }
      const confidence = bestCount / total;
      if (bestCount < this.#minCount || confidence < this.#minConfidence) continue;
      return { tool: bestTool, confidence, order, shared: false };
    }
    if (this.#shared) {
      const fallback = this.#shared.next(history, {
        maxOrder: this.#maxOrder,
        minCount: this.#minCount + 1,
        minConfidence: this.#minConfidence,
      });
      if (fallback) return { ...fallback, shared: true };
    }
    return null;
  }

  #argumentsFor(state: SessionState, toolName: string): { args: Record<string, unknown>; source: 'memory' | 'derived' | 'blank'; dependencies: string[] } {
    const remembered = state.argsByTool.get(toolName);
    const args = remembered ? { ...remembered } : {};
    const required = ARG_KEYS[toolName] ?? [];
    const missing = required.filter((key) => typeof args[key] !== 'string' && !Number.isInteger(args[key]));
    const dependencies: string[] = [];
    let source: 'memory' | 'derived' | 'blank' = Object.keys(args).length > 0 ? 'memory' : 'blank';
    for (const key of missing) {
      if ((toolName === 'grep' || toolName === 'glob') && key === 'pattern') {
        const value = state.lastArgs.pattern;
        if (typeof value === 'string' && value.length > 0) { args.pattern = value; dependencies.push('previousArgs:pattern'); source = 'derived'; }
      } else if (toolName === 'read' && key === 'file_path') {
        const value = state.lastArgs.file_path;
        if (typeof value === 'string' && value.length > 0) { args.file_path = value; dependencies.push('previousArgs:file_path'); source = 'derived'; }
      }
    }
    return { args, source, dependencies };
  }

  async predict(context: PredictionContext, signal: AbortSignal): Promise<readonly PredictionCandidate[]> {
    if (signal?.aborted === true) return [];
    if (typeof context?.sessionId !== 'string' || context.sessionId.length === 0) return [];
    const state = this.#sessions.get(context.sessionId);
    if (!state && !this.#shared) return [];
    const seeded = Array.isArray(context.recentTools) && context.recentTools.length > 0
      ? context.recentTools.filter((tool): tool is string => typeof tool === 'string' && tool.length > 0)
      : [...(state?.tokens ?? [])];
    const history = seeded.slice(-64);
    if (history.length === 0) return [];
    const memoryState = state ?? { tokens: [], ...emptyTable(), argsByTool: new Map(), lastArgs: {} };

    const trajectory: string[] = [];
    const candidates: PredictionCandidate[] = [];
    let cumulative = 1;
    for (let depth = 0; depth < this.#maxDepth; depth += 1) {
      if (signal.aborted) return [];
      const next = this.#next(memoryState, history);
      if (!next) break;
      cumulative = Math.max(0.05, Math.min(1, cumulative * next.confidence));
      trajectory.push(next.tool);
      history.push(next.tool);
      if (history.length > 64) history.shift();
      const argInfo = depth === 0 ? this.#argumentsFor(memoryState, next.tool) : { args: {}, source: 'blank' as const, dependencies: [] };
      candidates.push({
        intentId: `${this.id}:${depth + 1}:${next.tool}:${context.revision}`,
        toolName: next.tool,
        arguments: argInfo.args,
        confidence: cumulative,
        source: this.id,
        requiredSlots: [],
        estimatedLatencyMs: 10,
        estimatedCost: 0,
        revision: context.revision,
        capability: 'trajectory',
        trajectory: [...trajectory],
        speculativeExecutable: depth === 0,
        argumentsSource: argInfo.source,
        dependencies: argInfo.dependencies,
        sharedTrajectory: next.shared,
      });
    }
    return candidates;
  }

  delete(sessionId: string): void {
    this.#sessions.delete(sessionId);
  }

  recentTools(sessionId: string): string[] {
    return [...(this.#sessions.get(sessionId)?.tokens ?? [])];
  }
}
