import type { PredictionCandidate, PredictionContext, Predictor } from './types.ts';

export interface PredictionEngineOptions {
  readonly maxCandidates?: number;
  readonly sourceWeights?: Readonly<Record<string, number>>;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function stableArguments(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableArguments).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, item]) => `${JSON.stringify(key)}:${stableArguments(item)}`);
  return `{${entries.join(',')}}`;
}

/**
 * Predictor registry and weighted candidate fusion. Predictors run in
 * parallel; failures and aborts are isolated. Fusion takes the maximum
 * weighted confidence per normalized tool+arguments candidate instead of
 * summing probabilities.
 */
export class PredictionEngine {
  #predictors = new Map<string, Predictor>();
  #weights = new Map<string, number>();
  #maxCandidates: number;

  constructor(options: PredictionEngineOptions = {}) {
    const max = options.maxCandidates ?? 5;
    this.#maxCandidates = Number.isInteger(max) && max > 0 ? max : 5;
    if (options.sourceWeights && typeof options.sourceWeights === 'object') {
      for (const [source, weight] of Object.entries(options.sourceWeights)) {
        if (typeof weight === 'number' && Number.isFinite(weight) && weight >= 0) this.#weights.set(source, weight);
      }
    }
  }

  register(predictor: Predictor): void {
    if (!predictor || typeof predictor.id !== 'string' || predictor.id.length === 0 || typeof predictor.predict !== 'function') {
      throw new TypeError('predictor requires a non-empty id and predict(context, signal)');
    }
    if (this.#predictors.has(predictor.id)) throw new Error(`predictor already registered: ${predictor.id}`);
    this.#predictors.set(predictor.id, predictor);
  }

  setWeight(source: string, weight: number): void {
    if (typeof source !== 'string' || source.length === 0) throw new TypeError('source required');
    if (typeof weight !== 'number' || !Number.isFinite(weight) || weight < 0) throw new TypeError('weight must be a non-negative number');
    this.#weights.set(source, weight);
  }

  predictorIds(): readonly string[] {
    return [...this.#predictors.keys()];
  }

  async predict(
    context: PredictionContext,
    signal: AbortSignal,
    options: { readonly sources?: readonly string[] } = {},
  ): Promise<readonly PredictionCandidate[]> {
    if (signal?.aborted === true) return [];
    if (!context || typeof context.sessionId !== 'string' || context.sessionId.length === 0) return [];
    const entries = [...this.#predictors.entries()].filter(([id]) =>
      !Array.isArray(options.sources) || options.sources.includes(id),
    );
    const settled = await Promise.allSettled(
      entries.map(([, predictor]) => predictor.predict(context, signal)),
    );
    if (signal.aborted) return [];

    const fused = new Map<string, PredictionCandidate>();
    for (let i = 0; i < settled.length; i += 1) {
      const outcome = settled[i];
      if (outcome.status !== 'fulfilled' || !Array.isArray(outcome.value)) continue;
      const [, predictor] = entries[i];
      for (const raw of outcome.value as readonly PredictionCandidate[]) {
        if (!raw || typeof raw.toolName !== 'string' || raw.toolName.length === 0) continue;
        if (typeof raw.confidence !== 'number' || !Number.isFinite(raw.confidence)) continue;
        const source = typeof raw.source === 'string' && raw.source.length > 0 ? raw.source : predictor.id;
        const weight = this.#weights.get(source) ?? 1;
        const confidence = clamp(raw.confidence * weight, 0, 1);
        const args = raw.arguments && typeof raw.arguments === 'object' && !Array.isArray(raw.arguments)
          ? raw.arguments
          : {};
        const candidate: PredictionCandidate = {
          intentId: typeof raw.intentId === 'string' && raw.intentId.length > 0 ? raw.intentId : `${source}:${raw.toolName}`,
          toolName: raw.toolName,
          arguments: args,
          confidence,
          source,
          requiredSlots: Array.isArray(raw.requiredSlots)
            ? raw.requiredSlots.filter((slot): slot is string => typeof slot === 'string' && slot.length > 0)
            : [],
          estimatedLatencyMs: typeof raw.estimatedLatencyMs === 'number' && Number.isFinite(raw.estimatedLatencyMs)
            ? raw.estimatedLatencyMs
            : 0,
          estimatedCost: typeof raw.estimatedCost === 'number' && Number.isFinite(raw.estimatedCost)
            ? raw.estimatedCost
            : 0,
          revision: Number.isInteger(raw.revision) ? raw.revision : context.revision,
          ...(typeof raw.capability === 'string' ? { capability: raw.capability } : {}),
          ...(Array.isArray(raw.trajectory)
            ? { trajectory: raw.trajectory.filter((item): item is string => typeof item === 'string' && item.length > 0) }
            : {}),
          ...(typeof raw.speculativeExecutable === 'boolean' ? { speculativeExecutable: raw.speculativeExecutable } : {}),
          ...(raw.argumentsSource === 'memory' || raw.argumentsSource === 'derived' || raw.argumentsSource === 'blank'
            ? { argumentsSource: raw.argumentsSource }
            : {}),
          ...(Array.isArray(raw.dependencies)
            ? { dependencies: raw.dependencies.filter((item): item is string => typeof item === 'string' && item.length > 0) }
            : {}),
          ...(typeof raw.sharedTrajectory === 'boolean' ? { sharedTrajectory: raw.sharedTrajectory } : {}),
        };
        const key = `${candidate.toolName}|${stableArguments(candidate.arguments)}`;
        const existing = fused.get(key);
        if (!existing || candidate.confidence > existing.confidence) fused.set(key, candidate);
      }
    }

    return [...fused.values()]
      .sort((a, b) => b.confidence - a.confidence || (a.toolName < b.toolName ? -1 : a.toolName > b.toolName ? 1 : 0))
      .slice(0, this.#maxCandidates);
  }
}
