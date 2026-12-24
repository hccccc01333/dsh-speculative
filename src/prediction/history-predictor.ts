import type { PredictionHistoryStore } from './history-store.ts';
import type { PredictionCandidate, PredictionContext, Predictor } from './types.ts';

export interface HistoryPredictorOptions {
  readonly store: PredictionHistoryStore;
  readonly limit?: number;
  readonly id?: string;
}

/**
 * Predicts tool names from accepted prediction history for the same hashed
 * session scope and context hash. It never reads raw drafts from SQLite; the
 * history table contains only hashes and tool metadata.
 */
export class HistoryPredictor implements Predictor {
  readonly id: string;
  #store: PredictionHistoryStore;
  #limit: number;

  constructor(options: HistoryPredictorOptions) {
    if (!options?.store) throw new TypeError('store required');
    this.#store = options.store;
    this.id = typeof options.id === 'string' && options.id.length > 0 ? options.id : 'history';
    this.#limit = Number.isInteger(options.limit) && options.limit > 0 ? Math.min(options.limit, 10) : 3;
  }

  async predict(context: PredictionContext, signal: AbortSignal): Promise<readonly PredictionCandidate[]> {
    if (signal?.aborted === true) return [];
    if (typeof context?.sessionId !== 'string' || context.sessionId.length === 0) return [];
    const rows = this.#store.acceptedForContext(context.sessionId, context.text ?? '', 50);
    const byTool = new Map<string, { toolName: string; confidence: number }>();
    for (const row of rows) {
      const current = byTool.get(row.toolName);
      if (!current || row.confidence > current.confidence) {
        byTool.set(row.toolName, { toolName: row.toolName, confidence: row.confidence });
      }
    }
    const candidates: PredictionCandidate[] = [];
    let index = 0;
    for (const entry of [...byTool.values()].sort((a, b) => b.confidence - a.confidence)) {
      if (index >= this.#limit) break;
      candidates.push({
        intentId: `${this.id}:${entry.toolName}:${context.revision}`,
        toolName: entry.toolName,
        arguments: {},
        confidence: Math.max(0.05, Math.min(1, entry.confidence)),
        source: this.id,
        requiredSlots: [],
        estimatedLatencyMs: 5,
        estimatedCost: 0,
        revision: context.revision,
      });
      index += 1;
    }
    return candidates;
  }
}
