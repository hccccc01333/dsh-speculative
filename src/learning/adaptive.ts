export interface UtilityInput {
  readonly probability: number;
  readonly valueMs: number;
  readonly wasteMs: number;
  readonly cost: number;
  readonly penalty: number;
}

function nonNegative(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : fallback;
}

/**
 * Planning utility U(a)=p*V-(1-p)*W-C-Q (SPEC-0801). Authorization and safety
 * are hard constraints outside this scalar and must be checked separately.
 */
export function speculativeUtility(input: UtilityInput): number {
  const p = Math.max(0, Math.min(1, typeof input?.probability === 'number' && Number.isFinite(input.probability) ? input.probability : 0));
  const value = nonNegative(input?.valueMs);
  const waste = nonNegative(input?.wasteMs);
  const cost = nonNegative(input?.cost);
  const penalty = nonNegative(input?.penalty);
  return p * value - (1 - p) * waste - cost - penalty;
}

export interface BudgetLimits {
  readonly maxTokens?: number;
  readonly maxCost?: number;
  readonly maxCalls?: number;
  readonly maxConcurrent?: number;
  readonly maxDepth?: number;
  readonly maxTimeMs?: number;
}

export interface BudgetDelta {
  readonly tokens?: number;
  readonly cost?: number;
  readonly calls?: number;
  readonly concurrent?: number;
  readonly depth?: number;
  readonly elapsedMs?: number;
}

export interface BudgetSnapshot {
  readonly tokens: number;
  readonly cost: number;
  readonly calls: number;
  readonly concurrent: number;
  readonly depth: number;
  readonly elapsedMs: number;
}

const DIMENSIONS: readonly (keyof BudgetSnapshot)[] = ['tokens', 'cost', 'calls', 'concurrent', 'depth', 'elapsedMs'];
const LIMIT_NAMES: Readonly<Record<keyof BudgetSnapshot, keyof BudgetLimits>> = {
  tokens: 'maxTokens',
  cost: 'maxCost',
  calls: 'maxCalls',
  concurrent: 'maxConcurrent',
  depth: 'maxDepth',
  elapsedMs: 'maxTimeMs',
};

/**
 * Per-session hard budget accounting (SPEC-0803 foundation). All dimensions
 * are checked before any consumption; failed checks leave usage unchanged.
 */
export class BudgetManager {
  #limits: Partial<Record<keyof BudgetSnapshot, number>> = {};
  #usage = new Map<string, BudgetSnapshot>();
  #maxSessions: number;

  constructor(limits: BudgetLimits = {}, maxSessions = 64) {
    for (const key of DIMENSIONS) {
      const value = limits?.[LIMIT_NAMES[key]];
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0) this.#limits[key] = value;
    }
    this.#maxSessions = Number.isInteger(maxSessions) && maxSessions > 0 ? maxSessions : 64;
  }

  #current(sessionId: string): BudgetSnapshot {
    return this.#usage.get(sessionId) ?? { tokens: 0, cost: 0, calls: 0, concurrent: 0, depth: 0, elapsedMs: 0 };
  }

  #validate(sessionId: string): string {
    if (typeof sessionId !== 'string' || sessionId.length === 0) throw new TypeError('sessionId required');
    return sessionId;
  }

  tryConsume(sessionId: string, delta: BudgetDelta): boolean {
    const id = this.#validate(sessionId);
    const current = this.#current(id);
    const next: Record<string, number> = { ...current };
    for (const key of DIMENSIONS) {
      const amount = nonNegative(delta?.[key]);
      next[key] += amount;
      const limit = this.#limits[key];
      if (limit !== undefined && next[key] > limit) return false;
    }
    if (!this.#usage.has(id) && this.#usage.size >= this.#maxSessions) {
      const oldest = this.#usage.keys().next().value;
      if (typeof oldest === 'string') this.#usage.delete(oldest);
    }
    this.#usage.delete(id);
    this.#usage.set(id, next as unknown as BudgetSnapshot);
    return true;
  }

  consume(sessionId: string, delta: BudgetDelta): void {
    if (!this.tryConsume(sessionId, delta)) {
      const error = new Error('budget exceeded');
      (error as Error & { code?: string }).code = 'BUDGET_EXCEEDED';
      throw error;
    }
  }

  release(sessionId: string, delta: BudgetDelta): BudgetSnapshot {
    const id = this.#validate(sessionId);
    const current = this.#current(id);
    const next: Record<string, number> = { ...current };
    for (const key of DIMENSIONS) next[key] = Math.max(0, next[key] - nonNegative(delta?.[key]));
    if (this.#usage.has(id)) {
      this.#usage.delete(id);
      this.#usage.set(id, next as unknown as BudgetSnapshot);
    }
    return { ...next } as unknown as BudgetSnapshot;
  }

  usage(sessionId: string): BudgetSnapshot {
    return { ...this.#current(sessionId) };
  }

  remaining(sessionId: string): Partial<BudgetSnapshot> {
    const current = this.#current(this.#validate(sessionId));
    const out: Partial<Record<keyof BudgetSnapshot, number>> = {};
    for (const key of DIMENSIONS) {
      const limit = this.#limits[key];
      if (limit !== undefined) out[key] = Math.max(0, limit - current[key]);
    }
    return out;
  }

  reset(sessionId: string): void {
    this.#usage.delete(sessionId);
  }
}

interface ArmState {
  pulls: number;
  reward: number;
}

/**
 * Lightweight context-bucketed UCB1 bandit (SPEC-0802 alternative to LinUCB).
 * Each context key has independent arm statistics; selection is deterministic
 * given identical statistics. Rewards should be normalized to [0, 1].
 */
export class ContextualBandit {
  #arms: string[];
  #contexts = new Map<string, Map<string, ArmState>>();
  #maxContexts: number;
  #exploration: number;

  constructor(options: { arms?: readonly string[]; maxContexts?: number; exploration?: number } = {}) {
    const arms = Array.isArray(options.arms) && options.arms.length > 0
      ? options.arms.filter((arm): arm is string => typeof arm === 'string' && arm.length > 0)
      : ['A0', 'A1', 'A2', 'A3', 'A4', 'A5'];
    if (arms.length === 0) throw new TypeError('at least one bandit arm is required');
    this.#arms = [...new Set(arms)];
    const maxContexts = options.maxContexts ?? 256;
    this.#maxContexts = Number.isInteger(maxContexts) && maxContexts > 0 ? maxContexts : 256;
    const exploration = options.exploration ?? 2;
    this.#exploration = typeof exploration === 'number' && Number.isFinite(exploration) && exploration >= 0 ? exploration : 2;
  }

  #table(contextKey: string, create = true): Map<string, ArmState> | null {
    const key = typeof contextKey === 'string' && contextKey.length > 0 ? contextKey : 'default';
    let table = this.#contexts.get(key);
    if (!table && create) {
      if (this.#contexts.size >= this.#maxContexts) {
        const oldest = this.#contexts.keys().next().value;
        if (typeof oldest === 'string') this.#contexts.delete(oldest);
      }
      table = new Map();
      for (const arm of this.#arms) table.set(arm, { pulls: 0, reward: 0 });
      this.#contexts.set(key, table);
    }
    return table ?? null;
  }

  select(contextKey: string, allowedArms?: readonly string[]): string {
    const table = this.#table(contextKey, false);
    const allowed = Array.isArray(allowedArms)
      ? this.#arms.filter((arm) => allowedArms.includes(arm))
      : [...this.#arms];
    if (allowed.length === 0) throw new Error('no allowed arm available');
    if (!table) return allowed[0];
    let total = 0;
    for (const arm of this.#arms) total += table.get(arm)?.pulls ?? 0;
    let best = allowed[0];
    let bestScore = -Infinity;
    for (const arm of allowed) {
      const state = table.get(arm) ?? { pulls: 0, reward: 0 };
      if (state.pulls === 0) return arm;
      const mean = state.reward / state.pulls;
      const score = mean + Math.sqrt((this.#exploration * Math.log(total + 1)) / state.pulls);
      if (score > bestScore) {
        bestScore = score;
        best = arm;
      }
    }
    return best;
  }

  update(contextKey: string, arm: string, reward: number): void {
    if (!this.#arms.includes(arm)) throw new Error(`unknown bandit arm: ${arm}`);
    const value = typeof reward === 'number' && Number.isFinite(reward) ? Math.max(0, Math.min(1, reward)) : 0;
    const table = this.#table(contextKey, true);
    const state = table.get(arm) ?? { pulls: 0, reward: 0 };
    state.pulls += 1;
    state.reward += value;
    table.set(arm, state);
  }

  stats(contextKey: string): Readonly<Record<string, { pulls: number; meanReward: number }>> {
    const table = this.#table(contextKey, false);
    const out: Record<string, { pulls: number; meanReward: number }> = {};
    if (!table) return out;
    for (const arm of this.#arms) {
      const state = table.get(arm) ?? { pulls: 0, reward: 0 };
      out[arm] = { pulls: state.pulls, meanReward: state.pulls > 0 ? state.reward / state.pulls : 0 };
    }
    return out;
  }
}
