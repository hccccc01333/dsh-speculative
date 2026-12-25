export interface ModelUsage {
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly totalTokens?: number;
}

export interface CostAccountantOptions {
  readonly inputPricePerMillion?: number;
  readonly outputPricePerMillion?: number;
  readonly maxSessions?: number;
}

export interface CostTotals {
  modelCalls: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  costUsd: number;
  predictionCalls: number;
  predictionTokens: number;
  speculationJobs: number;
  speculationElapsedMs: number;
}

function nonNegative(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * Extracts token usage only when the host/frame actually provides numeric usage
 * fields. Never estimates or invents token counts.
 */
export function usageFromFrame(frame: any): ModelUsage | null {
  if (!frame || typeof frame !== 'object') return null;
  const usage = frame.usage && typeof frame.usage === 'object'
    ? frame.usage
    : frame.outcome?.usage && typeof frame.outcome.usage === 'object' ? frame.outcome.usage : null;
  if (!usage) return null;
  const input = nonNegative(usage.inputTokens ?? usage.input_tokens ?? usage.promptTokens ?? usage.prompt_tokens);
  const output = nonNegative(usage.outputTokens ?? usage.output_tokens ?? usage.completionTokens ?? usage.completion_tokens);
  const total = nonNegative(usage.totalTokens ?? usage.total_tokens);
  if (input === null && output === null && total === null) return null;
  const inTok = input ?? (total !== null && output !== null ? Math.max(0, total - output) : 0);
  const outTok = output ?? (total !== null && input !== null ? Math.max(0, total - input) : 0);
  return { inputTokens: inTok, outputTokens: outTok, totalTokens: total ?? inTok + outTok };
}

export class CostAccountant {
  #inputPrice: number;
  #outputPrice: number;
  #maxSessions: number;
  #sessions = new Map<string, CostTotals>();

  constructor(options: CostAccountantOptions = {}) {
    this.#inputPrice = nonNegative(options.inputPricePerMillion) ?? 0;
    this.#outputPrice = nonNegative(options.outputPricePerMillion) ?? 0;
    this.#maxSessions = Number.isInteger(options.maxSessions) && options.maxSessions! > 0 ? Math.min(options.maxSessions!, 1024) : 128;
  }

  #get(sessionId: string): CostTotals {
    let totals = this.#sessions.get(sessionId);
    if (!totals) {
      if (this.#sessions.size >= this.#maxSessions) {
        const oldest = this.#sessions.keys().next().value;
        if (typeof oldest === 'string') this.#sessions.delete(oldest);
      }
      totals = { modelCalls: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, costUsd: 0, predictionCalls: 0, predictionTokens: 0, speculationJobs: 0, speculationElapsedMs: 0 };
    }
    this.#sessions.delete(sessionId);
    this.#sessions.set(sessionId, totals);
    return totals;
  }

  recordModelUsage(sessionId: string, usage: ModelUsage): { tokens: number; costUsd: number } {
    const totals = this.#get(sessionId);
    const input = nonNegative(usage?.inputTokens) ?? 0;
    const output = nonNegative(usage?.outputTokens) ?? 0;
    const total = nonNegative(usage?.totalTokens) ?? input + output;
    const costUsd = (input * this.#inputPrice + output * this.#outputPrice) / 1_000_000;
    totals.modelCalls += 1;
    totals.inputTokens += input;
    totals.outputTokens += output;
    totals.totalTokens += total;
    totals.costUsd += costUsd;
    totals.predictionCalls += 1;
    totals.predictionTokens += total;
    return { tokens: total, costUsd };
  }

  recordSpeculation(sessionId: string, elapsedMs: number): void {
    const totals = this.#get(sessionId);
    totals.speculationJobs += 1;
    totals.speculationElapsedMs += nonNegative(elapsedMs) ?? 0;
  }

  snapshot(sessionId?: string): Readonly<Record<string, CostTotals | number>> {
    if (typeof sessionId === 'string') {
      const value = this.#sessions.get(sessionId);
      return { ...(value ?? { modelCalls: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, costUsd: 0, predictionCalls: 0, predictionTokens: 0, speculationJobs: 0, speculationElapsedMs: 0 }) };
    }
    const aggregate: CostTotals = { modelCalls: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, costUsd: 0, predictionCalls: 0, predictionTokens: 0, speculationJobs: 0, speculationElapsedMs: 0 };
    for (const totals of this.#sessions.values()) {
      for (const key of Object.keys(aggregate) as (keyof CostTotals)[]) aggregate[key] += totals[key];
    }
    return { sessions: this.#sessions.size, ...aggregate, inputPricePerMillion: this.#inputPrice, outputPricePerMillion: this.#outputPrice };
  }

  clearSession(sessionId: string): void { this.#sessions.delete(sessionId); }
  clear(): void { this.#sessions.clear(); }
}
