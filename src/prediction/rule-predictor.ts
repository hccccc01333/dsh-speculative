import { parseIncrementalIntent } from '../interaction/intent-parser.ts';
import type { ParsedIntent } from '../interaction/intent-parser.ts';
import type { PredictionCandidate, PredictionContext, Predictor } from './types.ts';

interface ToolMapping {
  readonly toolName: string;
  readonly latencyMs: number;
  readonly requiredSlots: readonly string[];
}

const TOOL_MAPPINGS: Readonly<Record<string, ToolMapping>> = {
  'file.read': { toolName: 'read', latencyMs: 5, requiredSlots: ['file_path'] },
  'git.log': { toolName: 'git.log', latencyMs: 30, requiredSlots: [] },
  'git.status': { toolName: 'git.status', latencyMs: 25, requiredSlots: [] },
  'git.diff': { toolName: 'git.diff', latencyMs: 30, requiredSlots: [] },
  'git.show': { toolName: 'git.show', latencyMs: 30, requiredSlots: [] },
  'files.search': { toolName: 'grep', latencyMs: 20, requiredSlots: ['pattern'] },
  'files.list': { toolName: 'files.list', latencyMs: 8, requiredSlots: [] },
  'workspace.resolve': { toolName: 'workspace.resolve', latencyMs: 4, requiredSlots: [] },
};

export interface RulePredictorOptions {
  readonly id?: string;
  readonly slotHints?: Readonly<Record<string, readonly string[]>>;
}

/**
 * First V0.2 predictor: maps the incremental rule/schema intent into typed
 * PredictionCandidates. It performs no I/O and no model call.
 */
export class RulePredictor implements Predictor {
  readonly id: string;
  #slotHints: Readonly<Record<string, readonly string[]>>;

  constructor(options: RulePredictorOptions = {}) {
    this.id = typeof options.id === 'string' && options.id.length > 0 ? options.id : 'rule';
    this.#slotHints = options.slotHints && typeof options.slotHints === 'object' ? options.slotHints : {};
  }

  async predict(context: PredictionContext, signal: AbortSignal): Promise<readonly PredictionCandidate[]> {
    if (signal?.aborted === true) return [];
    const intent: ParsedIntent = context.intent ?? parseIncrementalIntent(context.text ?? '', { slotHints: this.#slotHints });
    if (!Number.isFinite(intent.confidence) || intent.confidence <= 0) return [];
    const paths = Array.isArray(context.paths) && context.paths.length > 0
      ? context.paths
      : Array.isArray(intent.arguments.paths) ? intent.arguments.paths : [];
    const candidates: PredictionCandidate[] = [];
    let index = 0;
    for (const capability of intent.candidateTools) {
      const mapping = TOOL_MAPPINGS[capability];
      if (!mapping) continue;
      let toolArgs: Record<string, unknown> = {};
      let capabilitySlots = [...mapping.requiredSlots];
      let toolName = mapping.toolName;
      let latencyMs = mapping.latencyMs;
      if (capability === 'file.read') {
        if (paths.length === 0 || typeof paths[0] !== 'string' || paths[0].length === 0) continue;
        toolArgs = { file_path: paths[0] };
      } else if (capability === 'git.log') {
        const limit = Number.isInteger(intent.arguments.limit) ? Number(intent.arguments.limit) : 20;
        toolArgs = { limit };
      } else if (capability === 'files.search') {
        const query = typeof intent.arguments.query === 'string' ? intent.arguments.query.trim() : '';
        if (query.length === 0) continue;
        toolArgs = { pattern: query };
        capabilitySlots = ['pattern'];
        if (/[*?[\]{}]/.test(query) && !/\s/.test(query)) {
          toolName = 'glob';
          latencyMs = 12;
        }
      }
      const confidence = Math.max(0.05, Math.min(1, intent.confidence - index * 0.03));
      candidates.push({
        intentId: `${this.id}:${capability}:${context.revision}`,
        toolName,
        arguments: toolArgs,
        confidence,
        source: this.id,
        requiredSlots: capabilitySlots,
        estimatedLatencyMs: latencyMs,
        estimatedCost: 0,
        revision: context.revision,
        capability,
      });
      index += 1;
    }
    return candidates;
  }
}
