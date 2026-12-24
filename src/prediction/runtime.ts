import { PredictionEngine } from './engine.ts';
import { HistoryPredictor } from './history-predictor.ts';
import { PredictionHistoryStore } from './history-store.ts';
import { NGramPredictor } from './ngram-predictor.ts';
import type { NGramModel } from './ngram-predictor.ts';
import { RulePredictor } from './rule-predictor.ts';
import type { PredictionCandidate, PredictionContext } from './types.ts';

export interface PredictionRuntimeOptions {
  readonly filePath?: string;
  readonly slotHints?: Readonly<Record<string, readonly string[]>>;
  readonly ngramModel?: NGramModel;
}

export interface PredictionRuntime {
  predict(context: PredictionContext): Promise<readonly PredictionCandidate[]>;
  stats(): Readonly<{
    predictors: readonly string[];
    predictions: number;
    candidates: number;
    errors: number;
    history: 'sqlite' | 'memory';
  }>;
  close(): void;
}

/**
 * Instantiates the V0.2 predictor engine with Rule, History and optional
 * N-gram adapters. Persistent SQLite failures fall back to an in-memory
 * history; complete runtime failure returns null so callers keep the plugin
 * working without prediction.
 */
export function createPredictionRuntime(options: PredictionRuntimeOptions = {}): PredictionRuntime | null {
  let history: PredictionHistoryStore | null = null;
  let persistent = false;
  const requested = typeof options.filePath === 'string' && options.filePath.length > 0 ? options.filePath : ':memory:';
  if (requested !== ':memory:') {
    try {
      history = new PredictionHistoryStore({ filePath: requested });
      persistent = true;
    } catch {
      history = null;
      persistent = false;
    }
  }
  if (!history) {
    try {
      history = new PredictionHistoryStore();
    } catch {
      return null;
    }
  }

  const engine = new PredictionEngine({ maxCandidates: 5, sourceWeights: { rule: 1, history: 0.8, sequence: 0.9 } });
  engine.register(new RulePredictor({ slotHints: options.slotHints }));
  engine.register(new HistoryPredictor({ store: history }));
  if (options.ngramModel) {
    try {
      engine.register(new NGramPredictor({ model: options.ngramModel }));
    } catch {
      // Keep the engine usable if the optional model adapter is invalid.
    }
  }
  const counters = { predictions: 0, candidates: 0, errors: 0 };
  const store = history;

  return {
    async predict(context: PredictionContext): Promise<readonly PredictionCandidate[]> {
      counters.predictions += 1;
      try {
        const results = await engine.predict(context, new AbortController().signal);
        counters.candidates += results.length;
        return results;
      } catch {
        counters.errors += 1;
        return [];
      }
    },
    stats() {
      return {
        predictors: engine.predictorIds(),
        predictions: counters.predictions,
        candidates: counters.candidates,
        errors: counters.errors,
        history: persistent ? 'sqlite' as const : 'memory' as const,
      };
    },
    close(): void {
      try {
        store.close();
      } catch {
        // Disposal is best-effort.
      }
    },
  };
}
