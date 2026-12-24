import type { PredictionCandidate, PredictionContext, Predictor } from './types.ts';

export interface TrajectoryPredictorOptions {
  readonly id?: string;
  readonly maxDepth?: number;
  readonly maxSessions?: number;
  readonly maxOrder?: number;
  readonly maxEdgesPerSession?: number;
  readonly minCount?: number;
  readonly minConfidence?: number;
}

interface SessionState {
  tokens: string[];
  tables: Map<number, Map<string, Map<string, number>>>;
  totals: Map<number, Map<string, number>>;
  edgeCount: number;
}

function boundedInteger(value: unknown, fallback: number, min: number, max: number): number {
  return Number.isInteger(value) ? Math.min(max, Math.max(min, value as number)) : fallback;
}

function boundedNumber(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

/**
 * V0.7 trajectory foundation: learns tool-sequence transitions up to order 3
 * per session and predicts a short chain (default max depth 3) by backing off
 * from longer contexts. Only the first predicted step is marked executable;
 * later steps are plan-only because data dependencies are not established.
 */
export class TrajectoryPredictor implements Predictor {
  readonly id: string;
  #maxDepth: number;
  #maxSessions: number;
  #maxOrder: number;
  #maxEdgesPerSession: number;
  #minCount: number;
  #minConfidence: number;
  #sessions = new Map<string, SessionState>();

  constructor(options: TrajectoryPredictorOptions = {}) {
    this.id = typeof options.id === 'string' && options.id.length > 0 ? options.id : 'trajectory';
    this.#maxDepth = boundedInteger(options.maxDepth, 3, 1, 3);
    this.#maxSessions = boundedInteger(options.maxSessions, 64, 1, 512);
    this.#maxOrder = boundedInteger(options.maxOrder, 3, 1, 3);
    this.#maxEdgesPerSession = boundedInteger(options.maxEdgesPerSession, 512, 8, 8192);
    this.#minCount = boundedInteger(options.minCount, 2, 1, 100);
    this.#minConfidence = boundedNumber(options.minConfidence, 0.5, 0, 1);
  }

  #state(sessionId: string): SessionState {
    let state = this.#sessions.get(sessionId);
    if (!state) {
      if (this.#sessions.size >= this.#maxSessions) {
        const oldest = this.#sessions.keys().next().value;
        if (typeof oldest === 'string') this.#sessions.delete(oldest);
      }
      state = { tokens: [], tables: new Map(), totals: new Map(), edgeCount: 0 };
    }
    this.#sessions.delete(sessionId);
    this.#sessions.set(sessionId, state);
    return state;
  }

  #learn(state: SessionState, history: readonly string[], nextTool: string): void {
    if (state.edgeCount >= this.#maxEdgesPerSession) return;
    for (let order = 1; order <= this.#maxOrder && history.length >= order; order += 1) {
      const context = history.slice(-order).join('\u0001');
      let table = state.tables.get(order);
      if (!table) {
        table = new Map();
        state.tables.set(order, table);
      }
      let byNext = table.get(context);
      if (!byNext) {
        byNext = new Map();
        table.set(context, byNext);
      }
      const previous = byNext.get(nextTool) ?? 0;
      if (previous === 0) state.edgeCount += 1;
      byNext.set(nextTool, previous + 1);
      const totals = state.totals.get(order) ?? new Map<string, number>();
      state.totals.set(order, totals);
      totals.set(context, (totals.get(context) ?? 0) + 1);
    }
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

  #next(state: SessionState, history: readonly string[]): { tool: string; confidence: number; order: number } | null {
    for (let order = Math.min(this.#maxOrder, history.length); order >= 1; order -= 1) {
      const context = history.slice(-order).join('\u0001');
      const byNext = state.tables.get(order)?.get(context);
      if (!byNext || byNext.size === 0) continue;
      const total = state.totals.get(order)?.get(context) ?? 0;
      if (total <= 0) continue;
      let bestTool = '';
      let bestCount = 0;
      for (const [tool, count] of byNext) {
        if (count > bestCount) {
          bestTool = tool;
          bestCount = count;
        }
      }
      const confidence = bestCount / total;
      if (bestCount < this.#minCount || confidence < this.#minConfidence) continue;
      return { tool: bestTool, confidence, order };
    }
    return null;
  }

  async predict(context: PredictionContext, signal: AbortSignal): Promise<readonly PredictionCandidate[]> {
    if (signal?.aborted === true) return [];
    if (typeof context?.sessionId !== 'string' || context.sessionId.length === 0) return [];
    const state = this.#sessions.get(context.sessionId);
    if (!state) return [];
    const seeded = Array.isArray(context.recentTools) && context.recentTools.length > 0
      ? context.recentTools.filter((tool): tool is string => typeof tool === 'string' && tool.length > 0)
      : [...state.tokens];
    const history = seeded.slice(-64);
    if (history.length === 0) return [];

    const trajectory: string[] = [];
    const candidates: PredictionCandidate[] = [];
    let cumulative = 1;
    for (let depth = 0; depth < this.#maxDepth; depth += 1) {
      if (signal.aborted) return [];
      const next = this.#next(state, history);
      if (!next) break;
      cumulative = Math.max(0.05, Math.min(1, cumulative * next.confidence));
      trajectory.push(next.tool);
      history.push(next.tool);
      if (history.length > 64) history.shift();
      candidates.push({
        intentId: `${this.id}:${depth + 1}:${next.tool}:${context.revision}`,
        toolName: next.tool,
        arguments: {},
        confidence: cumulative,
        source: this.id,
        requiredSlots: [],
        estimatedLatencyMs: 10,
        estimatedCost: 0,
        revision: context.revision,
        capability: 'trajectory',
        trajectory: [...trajectory],
        speculativeExecutable: depth === 0,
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
