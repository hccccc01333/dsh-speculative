import type { ParsedIntent } from '../interaction/intent-parser.ts';

export interface PredictionContext {
  readonly sessionId: string;
  readonly revision: number;
  readonly text: string;
  readonly intent?: ParsedIntent;
  readonly paths?: readonly string[];
  readonly recentTools?: readonly string[];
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
  readonly trajectory?: readonly string[];
  readonly speculativeExecutable?: boolean;
  readonly argumentsSource?: 'memory' | 'derived' | 'blank';
  readonly dependencies?: readonly string[];
  readonly sharedTrajectory?: boolean;
}

export interface Predictor {
  readonly id: string;
  predict(context: PredictionContext, signal: AbortSignal): Promise<readonly PredictionCandidate[]>;
}
