import { BudgetManager, ContextualBandit } from './adaptive.ts';

export const STRATEGY_ARMS = Object.freeze({
  A0: Object.freeze({ id: 'A0', predictors: Object.freeze([]) }),
  A1: Object.freeze({ id: 'A1', predictors: Object.freeze(['rule']) }),
  A2: Object.freeze({ id: 'A2', predictors: Object.freeze(['rule', 'history', 'sequence']) }),
  A3: Object.freeze({ id: 'A3', predictors: Object.freeze(['rule', 'history', 'semantic']) }),
  A4: Object.freeze({ id: 'A4', predictors: Object.freeze(['rule', 'history', 'semantic', 'trajectory', 'model']) }),
  A5: Object.freeze({ id: 'A5', predictors: Object.freeze(['rule', 'history', 'trajectory']) }),
});

export interface AdaptiveSelection {
  readonly allowed: boolean;
  readonly arm: string;
  readonly predictors: readonly string[];
  readonly contextKey: string;
  readonly reason?: string;
}

export interface AdaptiveControllerOptions {
  readonly budget?: BudgetManager;
  readonly bandit?: ContextualBandit;
  readonly availableArms?: readonly string[];
  readonly lowRewardThreshold?: number;
  readonly failureWindow?: number;
  readonly cooldownUses?: number;
  readonly policyVersion?: string;
}

export interface AdaptiveControllerStats {
  readonly selections: number;
  readonly downgrades: number;
  readonly budgetRejected: number;
  readonly rewards: number;
}

interface SessionState {
  arm: string;
  contextKey: string;
  conservativeLeft: number;
  offLeft: number;
  lowRewards: number[];
}

function armPredictors(arm: string): readonly string[] {
  const entry = (STRATEGY_ARMS as Record<string, { predictors: readonly string[] }>)[arm];
  return entry ? entry.predictors : [];
}

/**
 * V0.8 adaptive mode controller (lightweight UCB1):
 * - selects a predictor subset per context bucket (A1 rule, A2 rule/history/sequence,
 *   A3 semantic, A5 trajectory; A4 model-assisted unavailable; A0 no prediction);
 * - consumes call/concurrency budget before prediction and releases concurrency on finish;
 * - updates arm rewards from matched formal outcomes and downgrades to A1 after
 *   consecutive low rewards, or to prediction-off for a cooldown after budget refusal.
 */
export class AdaptiveController {
  #budget: BudgetManager;
  #bandit: ContextualBandit;
  #arms: readonly string[];
  #lowThreshold: number;
  #failureWindow: number;
  #cooldownUses: number;
  #policyVersion: string;
  #sessions = new Map<string, SessionState>();
  #maxSessions = 128;
  #counters = { selections: 0, downgrades: 0, budgetRejected: 0, rewards: 0 };

  constructor(options: AdaptiveControllerOptions = {}) {
    this.#budget = options.budget ?? new BudgetManager({ maxCalls: 1000, maxConcurrent: 4, maxDepth: 3, maxTimeMs: 600000 });
    const preferred = ['A1', 'A3', 'A2', 'A5'];
    const requested = Array.isArray(options.availableArms) && options.availableArms.length > 0
      ? options.availableArms.filter((arm): arm is string => typeof arm === 'string' && armPredictors(arm).length > 0)
      : preferred;
    this.#arms = requested.length > 0 ? [...new Set(requested)] : ['A1'];
    this.#bandit = options.bandit ?? new ContextualBandit({ arms: this.#arms });
    this.#lowThreshold = typeof options.lowRewardThreshold === 'number' && Number.isFinite(options.lowRewardThreshold)
      ? Math.max(0, Math.min(1, options.lowRewardThreshold))
      : 0.25;
    const window = options.failureWindow ?? 3;
    this.#failureWindow = Number.isInteger(window) && window > 0 ? window : 3;
    const cooldown = options.cooldownUses ?? 3;
    this.#cooldownUses = Number.isInteger(cooldown) && cooldown > 0 ? cooldown : 3;
    this.#policyVersion = typeof options.policyVersion === 'string' && options.policyVersion.length > 0 ? options.policyVersion : 'v1';
  }
  #banditKey(contextKey: string): string { return `${this.#policyVersion}\u0000${contextKey}`; }

  #state(sessionId: string): SessionState {
    let state = this.#sessions.get(sessionId);
    if (!state) {
      if (this.#sessions.size >= this.#maxSessions) {
        const oldest = this.#sessions.keys().next().value;
        if (typeof oldest === 'string') this.#sessions.delete(oldest);
      }
      state = { arm: 'A1', contextKey: 'default', conservativeLeft: 0, offLeft: 0, lowRewards: [] };
    }
    this.#sessions.delete(sessionId);
    this.#sessions.set(sessionId, state);
    return state;
  }

  begin(sessionId: string, contextKey: string): AdaptiveSelection {
    if (typeof sessionId !== 'string' || sessionId.length === 0) {
      return { allowed: false, arm: 'A0', predictors: [], contextKey: 'default', reason: 'invalid-session' };
    }
    const key = typeof contextKey === 'string' && contextKey.length > 0 ? contextKey : 'default';
    const state = this.#state(sessionId);
    if (state.offLeft > 0) {
      state.offLeft -= 1;
      this.#counters.downgrades += 1;
      return { allowed: false, arm: 'A0', predictors: [], contextKey: key, reason: 'downgraded-off' };
    }
    if (state.conservativeLeft > 0) {
      state.conservativeLeft -= 1;
      state.arm = 'A1';
      state.contextKey = this.#banditKey(key);
      this.#counters.downgrades += 1;
      return { allowed: true, arm: 'A1', predictors: ['rule'], contextKey: key, reason: 'downgraded-conservative' };
    }
    const banditKey = this.#banditKey(key);
    const arm = this.#bandit.select(banditKey, this.#arms);
    const predictors = armPredictors(arm);
    state.arm = arm;
    state.contextKey = banditKey;
    if (predictors.length === 0) {
      return { allowed: true, arm: 'A0', predictors: [], contextKey: key };
    }
    const consumed = this.#budget.tryConsume(sessionId, { calls: 1, concurrent: 1, depth: 3 });
    if (!consumed) {
      this.#counters.budgetRejected += 1;
      state.offLeft = this.#cooldownUses;
      state.arm = 'A0';
      return { allowed: false, arm: 'A0', predictors: [], contextKey: key, reason: 'budget-exceeded' };
    }
    this.#counters.selections += 1;
    return { allowed: true, arm, predictors, contextKey: key };
  }

  finish(sessionId: string, elapsedMs = 0): void {
    this.#budget.release(sessionId, { concurrent: 1, depth: 3 });
    if (typeof elapsedMs === 'number' && Number.isFinite(elapsedMs) && elapsedMs > 0) {
      this.#budget.tryConsume(sessionId, { elapsedMs });
    }
  }

  recordOutcome(sessionId: string, reward: number): void {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return;
    if (typeof reward !== 'number' || !Number.isFinite(reward)) return;
    const state = this.#sessions.get(sessionId);
    if (!state || state.arm === 'A0') return;
    const clamped = Math.max(0, Math.min(1, reward));
    this.#bandit.update(state.contextKey, state.arm, clamped);
    this.#counters.rewards += 1;
    if (clamped < this.#lowThreshold) {
      state.lowRewards.push(clamped);
      if (state.lowRewards.length > this.#failureWindow) state.lowRewards.shift();
      if (state.lowRewards.length >= this.#failureWindow) {
        state.conservativeLeft = this.#cooldownUses;
        state.lowRewards = [];
        this.#counters.downgrades += 1;
      }
    } else if (clamped >= 0.5) {
      state.lowRewards = [];
    }
  }

  forceDowngrade(sessionId: string, mode: 'conservative' | 'off' = 'conservative'): void {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return;
    const state = this.#state(sessionId);
    if (mode === 'off') state.offLeft = this.#cooldownUses;
    else state.conservativeLeft = this.#cooldownUses;
    this.#counters.downgrades += 1;
  }

  /** Account actual tokens/currency from a model-assisted prediction and enforce hard budgets. */
  noteUsage(sessionId: string, usage: { tokens?: number; cost?: number } = {}): boolean {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return false;
    const tokens = typeof usage.tokens === 'number' && Number.isFinite(usage.tokens) ? Math.max(0, usage.tokens) : 0;
    const cost = typeof usage.cost === 'number' && Number.isFinite(usage.cost) ? Math.max(0, usage.cost) : 0;
    if (tokens === 0 && cost === 0) return true;
    const ok = this.#budget.tryConsume(sessionId, { tokens, cost });
    if (!ok) {
      this.#counters.budgetRejected += 1;
      const state = this.#state(sessionId);
      state.offLeft = this.#cooldownUses;
      state.arm = 'A0';
    }
    return ok;
  }

  clearSession(sessionId: string): void {
    this.#sessions.delete(sessionId);
  }

  stats(): AdaptiveControllerStats {
    return { ...this.#counters };
  }

  armStats(contextKey: string): ReturnType<ContextualBandit['stats']> {
    return this.#bandit.stats(this.#banditKey(contextKey));
  }
}

export function adaptiveContextKey(text: string, hasPaths = false, hasGit = false, historyCount = 0): string {
  const length = typeof text === 'string' ? text.trim().length : 0;
  const bucket = length < 12 ? 'short' : length < 48 ? 'medium' : 'long';
  return `${bucket}|path:${hasPaths ? 1 : 0}|git:${hasGit ? 1 : 0}|history:${historyCount > 0 ? 1 : 0}`;
}
