import type { ParsedIntent } from '../interaction/intent-parser.ts';

export interface PredictionContext {
  readonly sessionId: string;
  readonly revision: number;
  readonly text: string;
  readonly intent?: ParsedIntent;
  readonly paths?: readonly string[];
}

export interface PredictionCandidate {
  readonly intentId: string;
  readonly toolName: string;
  readonly arguments: Readonly<Record<string, unknown>>;
  readonly confidence: number;
  readonly source: string;
  readonly requiredSlots: readonly string[];
  readonly estimatedLatencyMs: number;
  readonly estimatedCost: number;
  readonly revision: number;
  readonly capability?: string;
}

export interface Predictor {
  readonly id: string;
  predict(context: PredictionContext, signal: AbortSignal): Promise<readonly PredictionCandidate[]>;
}
