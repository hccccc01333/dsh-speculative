import { PredictionEngine } from './engine.ts';
import { HistoryPredictor } from './history-predictor.ts';
import { PredictionHistoryStore } from './history-store.ts';
import { NGramPredictor } from './ngram-predictor.ts';
import type { NGramModel } from './ngram-predictor.ts';
import { RulePredictor } from './rule-predictor.ts';
import { SemanticPredictor } from './semantic-predictor.ts';
import { TrajectoryPredictor } from './trajectory-predictor.ts';
import { AdaptiveController, adaptiveContextKey } from '../learning/adaptive-controller.ts';
import { AttributionTracker } from '../learning/attribution.ts';
import type { PredictionCandidate, PredictionContext } from './types.ts';
import type { Predictor } from './types.ts';

export interface PredictionRuntimeOptions {
  readonly filePath?: string;
  readonly slotHints?: Readonly<Record<string, readonly string[]>>;
  readonly ngramModel?: NGramModel;
  readonly trajectoryModel?: TrajectoryPredictor;
  readonly readPaths?: (sessionId: string) => readonly string[];
  readonly adaptive?: AdaptiveController;
  readonly onPredictionWrong?: (sessionId: string) => void;
  readonly modelPredictor?: Predictor | null;
  readonly attribution?: AttributionTracker;
  readonly extraModelCallsPerTurn?: number;
}

export interface PredictionRuntime {
  predict(context: PredictionContext): Promise<readonly PredictionCandidate[]>;
  recordOutcome(sessionId: string, toolName: string, ok: boolean): number;
  beginFormalCall(sessionId: string, callId: string | null | undefined, toolName: string, args?: unknown): string;
  finishFormalCall(sessionId: string, callId: string | null | undefined, toolName: string, ok: boolean): ReturnType<AttributionTracker['finishCall']>;
  noteService(sessionId: string, callId: string | null | undefined, service: 'native' | 'exact' | 'derived' | 'joined'): void;
  clearSession(sessionId: string): void;
  stats(): Readonly<{
    predictors: readonly string[];
    predictions: number;
    candidates: number;
    errors: number;
    outcomes: Readonly<{ accepted: number; rejected: number }>;
    adaptive: Readonly<{ selections: number; downgrades: number; budgetRejected: number; rewards: number }> | null;
    modelPredictor?: unknown | null;
    attribution?: unknown;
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
  if (typeof options.readPaths === 'function') {
    try {
      engine.register(new SemanticPredictor({ pathProvider: options.readPaths }));
    } catch {
      // Semantic predictor is optional.
    }
  }
  if (options.ngramModel) {
    try {
      engine.register(new NGramPredictor({ model: options.ngramModel }));
    } catch {
      // Keep the engine usable if the optional model adapter is invalid.
    }
  }
  if (options.trajectoryModel) {
    try {
      engine.register(options.trajectoryModel);
    } catch {
      // Keep the engine usable if the optional trajectory model is invalid.
    }
  }
  if (options.modelPredictor) {
    try {
      engine.register(options.modelPredictor);
    } catch {
      // Model-assisted prediction stays unavailable on invalid/duplicate predictor registration.
    }
  }
  const counters = { predictions: 0, candidates: 0, errors: 0 };
  const outcomes = { accepted: 0, rejected: 0 };
  const store = history;
  const pending = new Map<string, { contextText: string; candidates: PredictionCandidate[]; arm: string | null }>();
  const modelTurnBudget = new Map<string, { revision: number; count: number }>();
  const attribution = options.attribution ?? new AttributionTracker();
  const maxPending = 64;

  return {
    async predict(context: PredictionContext): Promise<readonly PredictionCandidate[]> {
      counters.predictions += 1;
      let adaptiveStarted = false;
      try {
        let predictorSources;
        let arm = null;
        if (options.adaptive) {
          let historyCount = 0;
          try {
            historyCount = typeof options.readPaths === 'function' ? options.readPaths(context.sessionId).length : 0;
          } catch {
            historyCount = 0;
          }
          const contextKey = adaptiveContextKey(
            context.text ?? '',
            Array.isArray(context.paths) && context.paths.length > 0,
            /\bgit\b/i.test(context.text ?? ''),
            historyCount,
          );
          const selection = options.adaptive.begin(context.sessionId, contextKey);
          if (!selection.allowed || selection.predictors.length === 0) return [];
          adaptiveStarted = true;
          arm = selection.arm;
          predictorSources = selection.predictors;
        }
        const startedAt = Date.now();
        const recentTools = options.trajectoryModel?.recentTools(context.sessionId);
        let effectiveSources = predictorSources;
        if (options.modelPredictor && (typeof options.extraModelCallsPerTurn === 'number' || predictorSources === undefined)) {
          const limit = typeof options.extraModelCallsPerTurn === 'number' && Number.isFinite(options.extraModelCallsPerTurn)
            ? Math.max(0, Math.floor(options.extraModelCallsPerTurn)) : Infinity;
          const sessionKey = context.sessionId;
          let budget = modelTurnBudget.get(sessionKey);
          if (!budget || budget.revision !== context.revision) {
            budget = { revision: context.revision, count: 0 };
            modelTurnBudget.set(sessionKey, budget);
            while (modelTurnBudget.size > 128) { const oldest = modelTurnBudget.keys().next().value; if (typeof oldest !== 'string') break; modelTurnBudget.delete(oldest); }
          }
          const baseSources = effectiveSources ?? engine.predictorIds();
          if (baseSources.includes('model') && budget.count >= limit) {
            effectiveSources = baseSources.filter((source) => source !== 'model');
          } else if (baseSources.includes('model')) {
            budget.count += 1;
          }
        }
        const results = await engine.predict(
          recentTools && recentTools.length > 0 ? { ...context, recentTools } : context,
          new AbortController().signal,
          effectiveSources ? { sources: effectiveSources } : undefined,
        );
        if (adaptiveStarted) options.adaptive.finish(context.sessionId, Date.now() - startedAt);
        counters.candidates += results.length;
        if (results.length > 0 && typeof context?.sessionId === 'string') attribution.observePrediction(context.sessionId, results);
        if (adaptiveStarted && results.length === 0) {
          try {
            options.adaptive.recordOutcome(context.sessionId, 0);
          } catch {
            // Adaptive feedback is best-effort.
          }
        }
        if (results.length > 0 && typeof context?.sessionId === 'string' && context.sessionId.length > 0) {
          pending.delete(context.sessionId);
          pending.set(context.sessionId, {
            contextText: context.text ?? '',
            candidates: [...results],
            arm,
          });
          while (pending.size > maxPending) {
            const oldest = pending.keys().next().value;
            if (typeof oldest !== 'string') break;
            pending.delete(oldest);
          }
        }
        return results;
      } catch {
        if (adaptiveStarted) {
          try {
            options.adaptive.finish(context.sessionId, 0);
          } catch {
            // Ignore adaptive cleanup failure.
          }
        }
        counters.errors += 1;
        return [];
      }
    },
    recordOutcome(sessionId: string, toolName: string, ok: boolean): number {
      if (typeof sessionId !== 'string' || sessionId.length === 0 || typeof toolName !== 'string') return 0;
      const entry = pending.get(sessionId);
      if (!entry) return 0;
      const index = entry.candidates.findIndex((candidate) => candidate.toolName === toolName);
      if (index < 0) return 0;
      const candidate = entry.candidates[index];
      try {
        store.record({
          sessionId,
          contextText: entry.contextText,
          predictorId: candidate.source,
          toolName,
          confidence: candidate.confidence,
          accepted: ok === true,
          latencySavedMs: null,
          extraCost: candidate.estimatedCost,
          createdAt: Date.now(),
        });
      } catch {
        return 0;
      }
      entry.candidates.splice(index, 1);
      if (entry.candidates.length === 0) pending.delete(sessionId);
      try {
        options.adaptive?.recordOutcome(sessionId, ok === true ? 1 : 0);
      } catch {
        // Adaptive feedback must not alter prediction-history accounting.
      }
      if (ok === true) outcomes.accepted += 1;
      else {
        outcomes.rejected += 1;
        try { options.onPredictionWrong?.(sessionId); } catch { /* best-effort rollback */ }
      }
      return 1;
    },
    clearSession(sessionId: string): void {
      pending.delete(sessionId);
      attribution.clearSession(sessionId);
      options.adaptive?.clearSession(sessionId);
    },
    beginFormalCall(sessionId: string, callId: string | null | undefined, toolName: string, args?: unknown): string {
      return attribution.beginCall({ sessionId, callId, toolName, args });
    },
    finishFormalCall(sessionId: string, callId: string | null | undefined, toolName: string, ok: boolean) {
      const outcome = attribution.finishCall({ sessionId, callId, toolName, ok });
      if (outcome.prediction !== 'unknown' && outcome.reward !== null) {
        try { options.adaptive?.recordOutcome(sessionId, outcome.reward); } catch { /* attribution rewards are best-effort */ }
      }
      if ((outcome.prediction === 'wrong' || outcome.prediction === 'expired') && outcome.service === 'native') {
        try { options.onPredictionWrong?.(sessionId); } catch { /* best-effort rollback */ }
      }
      if (outcome.verified) outcomes.accepted += 1;
      else if (outcome.prediction !== 'unknown') outcomes.rejected += 1;
      return outcome;
    },
    noteService(sessionId: string, callId: string | null | undefined, service: 'native' | 'exact' | 'derived' | 'joined') {
      if (typeof callId === 'string' && callId.length > 0) attribution.noteService(sessionId, callId, service);
    },
    stats() {
      return {
        predictors: engine.predictorIds(),
        predictions: counters.predictions,
        candidates: counters.candidates,
        errors: counters.errors,
        outcomes: { accepted: outcomes.accepted, rejected: outcomes.rejected },
        adaptive: options.adaptive ? options.adaptive.stats() : null,
        modelPredictor: options.modelPredictor && typeof (options.modelPredictor as { stats?: () => unknown }).stats === 'function'
          ? (options.modelPredictor as { stats: () => unknown }).stats()
          : null,
        history: persistent ? 'sqlite' as const : 'memory' as const,
        attribution: attribution.stats(),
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
