import type { PredictionCandidate, PredictionContext, Predictor } from './types.ts';

export interface NGramModel {
  predict(sessionId: string): {
    token?: { kind?: string; path?: string; name?: string; key?: string };
    confidence?: number;
  } | null;
}

export interface NGramPredictorOptions {
  readonly model: NGramModel;
  readonly id?: string;
}

/**
 * Adapter from the existing ToolNgramPredictor token prediction to the
 * V0.2 Predictor protocol. It predicts one next tool candidate at most.
 */
export class NGramPredictor implements Predictor {
  readonly id: string;
  #model: NGramModel;

  constructor(options: NGramPredictorOptions) {
    if (!options?.model || typeof options.model.predict !== 'function') throw new TypeError('ngram model required');
    this.#model = options.model;
    this.id = typeof options.id === 'string' && options.id.length > 0 ? options.id : 'sequence';
  }

  async predict(context: PredictionContext, signal: AbortSignal): Promise<readonly PredictionCandidate[]> {
    if (signal?.aborted === true) return [];
    if (typeof context?.sessionId !== 'string' || context.sessionId.length === 0) return [];
    let predicted;
    try {
      predicted = this.#model.predict(context.sessionId);
    } catch {
      return [];
    }
    const token = predicted?.token;
    if (!token) return [];
    let toolName;
    let toolArgs: Record<string, unknown> = {};
    let requiredSlots: string[] = [];
    if (token.kind === 'read' && typeof token.path === 'string' && token.path.length > 0) {
      toolName = 'read';
      toolArgs = { file_path: token.path };
      requiredSlots = ['file_path'];
    } else if (token.kind === 'tool' && typeof token.name === 'string' && token.name.length > 0) {
      toolName = token.name;
    } else {
      return [];
    }
    const confidence = typeof predicted?.confidence === 'number' && Number.isFinite(predicted.confidence)
      ? Math.max(0.05, Math.min(1, predicted.confidence))
      : 0.5;
    return [{
      intentId: `${this.id}:${toolName}:${context.revision}`,
      toolName,
      arguments: toolArgs,
      confidence,
      source: this.id,
      requiredSlots,
      estimatedLatencyMs: toolName === 'read' ? 5 : 10,
      estimatedCost: 0,
      revision: context.revision,
    }];
  }
}
