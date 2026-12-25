import type { ModelUsage } from '../learning/cost-accounting.ts';
import type { PredictionCandidate, PredictionContext, Predictor } from './types.ts';

export interface ModelPredictionResponse {
  readonly candidates?: readonly {
    readonly toolName?: string;
    readonly arguments?: Readonly<Record<string, unknown>>;
    readonly confidence?: number;
  }[];
  readonly usage?: ModelUsage;
}

export interface ModelPredictionProvider {
  predict(context: PredictionContext, options: { readonly signal: AbortSignal; readonly maxTokens: number }): Promise<ModelPredictionResponse>;
}

export interface ModelPredictorOptions {
  readonly provider?: ModelPredictionProvider | null;
  readonly id?: string;
  readonly maxTokens?: number;
  readonly maxCandidates?: number;
  readonly onUsage?: (sessionId: string, usage: ModelUsage) => void;
  readonly onError?: (error: unknown) => void;
}

const SAFE_TOOLS = new Set(['read', 'grep', 'glob', 'files.list', 'git.log', 'git.status', 'git.diff', 'git.show', 'workspace.resolve']);

function plainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * V0.8 model-assisted predictor adapter (A4). It performs no network/model call
 * itself: an explicitly injected local provider returns candidate tool calls
 * and actual token usage. Missing provider disables the predictor; provider
 * errors yield no candidates. Only read-only tool names/plain args accepted.
 * Token counts are recorded from the provider response, never invented.
 */
export class ModelPredictor implements Predictor {
  readonly id: string;
  #provider: ModelPredictionProvider | null;
  #maxTokens: number;
  #maxCandidates: number;
  #onUsage: ((sessionId: string, usage: ModelUsage) => void) | null;
  #onError: ((error: unknown) => void) | null;
  #calls = 0;
  #errors = 0;
  #tokens = 0;

  constructor(options: ModelPredictorOptions = {}) {
    this.id = typeof options.id === 'string' && options.id.length > 0 ? options.id : 'model';
    this.#provider = options.provider ?? null;
    this.#maxTokens = Number.isInteger(options.maxTokens) && options.maxTokens! > 0 ? Math.min(options.maxTokens!, 100000) : 512;
    this.#maxCandidates = Number.isInteger(options.maxCandidates) && options.maxCandidates! > 0 ? Math.min(options.maxCandidates!, 8) : 4;
    this.#onUsage = typeof options.onUsage === 'function' ? options.onUsage : null;
    this.#onError = typeof options.onError === 'function' ? options.onError : null;
  }

  get enabled(): boolean { return this.#provider !== null; }

  async predict(context: PredictionContext, signal: AbortSignal): Promise<readonly PredictionCandidate[]> {
    if (!this.#provider || signal?.aborted === true) return [];
    if (typeof context?.sessionId !== 'string' || context.sessionId.length === 0) return [];
    this.#calls += 1;
    try {
      const response = await this.#provider.predict(context, { signal, maxTokens: this.#maxTokens });
      if (signal?.aborted) return [];
      if (response?.usage && typeof response.usage === 'object') {
        this.#tokens += (response.usage.totalTokens ?? ((response.usage.inputTokens ?? 0) + (response.usage.outputTokens ?? 0)));
        try { this.#onUsage?.(context.sessionId, response.usage); } catch { /* accounting observer best-effort */ }
      }
      const out: PredictionCandidate[] = [];
      for (const raw of Array.isArray(response?.candidates) ? response.candidates : []) {
        const toolName = typeof raw?.toolName === 'string' ? raw.toolName : '';
        if (!SAFE_TOOLS.has(toolName) || !plainObject(raw?.arguments)) continue;
        const confidence = typeof raw.confidence === 'number' && Number.isFinite(raw.confidence)
          ? Math.max(0.05, Math.min(0.99, raw.confidence))
          : 0.6;
        out.push({
          intentId: `${this.id}:${context.revision}:${out.length}`,
          toolName,
          arguments: raw.arguments,
          confidence,
          source: this.id,
          requiredSlots: [],
          estimatedLatencyMs: 15,
          estimatedCost: response.usage?.totalTokens ?? 0,
          revision: context.revision,
          capability: 'model-assisted',
          speculativeExecutable: false,
        });
        if (out.length >= this.#maxCandidates) break;
      }
      return out;
    } catch (error) {
      this.#errors += 1;
      try { this.#onError?.(error); } catch { /* best-effort */ }
      return [];
    }
  }

  stats(): { enabled: boolean; calls: number; errors: number; tokens: number } {
    return { enabled: this.#provider !== null, calls: this.#calls, errors: this.#errors, tokens: this.#tokens };
  }
}
