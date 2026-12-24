export type TransactionStatus = 'open' | 'validating' | 'committed' | 'aborted';

export interface SpeculativeTransaction {
  readonly id: string;
  readonly sessionId: string;
  readonly revision: number;
  readonly taskIds: readonly string[];
  readonly status: TransactionStatus;
  readonly createdAt: number;
  readonly committedAt?: number;
  readonly abortReason?: string;
}

export interface StagedResult {
  readonly taskId: string;
  readonly value: unknown;
  readonly storedAt: number;
  readonly meta?: unknown;
}

export interface TransactionValidationContext {
  readonly currentRevision: number;
  readonly allowed?: boolean;
  readonly reason?: string;
}

export interface TransactionValidationResult {
  readonly committed: boolean;
  readonly transaction: SpeculativeTransaction;
  readonly reason?: string;
}

export interface TransactionManagerOptions {
  readonly maxTransactions?: number;
  readonly now?: () => number;
}

interface InternalTransaction {
  id: string;
  sessionId: string;
  revision: number;
  taskIds: string[];
  status: TransactionStatus;
  createdAt: number;
  committedAt?: number;
  abortReason?: string;
  staged: Map<string, StagedResult>;
}

function cloneValue<T>(value: T): T {
  if (value === undefined) return value;
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value);
    } catch {
      // Fall through to the JSON clone for non-structured-cloneable values.
    }
  }
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    return value;
  }
}

/**
 * V0.5 speculative transaction foundation (SPEC-0501/0502): results are staged
 * in memory and are only exposed as committedResults after revision and
 * optional validation checks pass. New revisions supersede older transactions.
 */
export class TransactionManager {
  #transactions = new Map<string, InternalTransaction>();
  #sequence = 0;
  #maxTransactions: number;
  #now: () => number;

  constructor(options: TransactionManagerOptions = {}) {
    const max = options.maxTransactions ?? 128;
    this.#maxTransactions = Number.isInteger(max) && max > 0 ? max : 128;
    this.#now = typeof options.now === 'function' ? options.now : () => Date.now();
  }

  #snapshot(tx: InternalTransaction): SpeculativeTransaction {
    return {
      id: tx.id,
      sessionId: tx.sessionId,
      revision: tx.revision,
      taskIds: [...tx.taskIds],
      status: tx.status,
      createdAt: tx.createdAt,
      ...(tx.committedAt !== undefined ? { committedAt: tx.committedAt } : {}),
      ...(tx.abortReason !== undefined ? { abortReason: tx.abortReason } : {}),
    };
  }

  #abortInternal(tx: InternalTransaction, reason: string): SpeculativeTransaction {
    if (tx.status !== 'committed' && tx.status !== 'aborted') {
      tx.status = 'aborted';
      tx.abortReason = reason;
    }
    return this.#snapshot(tx);
  }

  begin(input: { sessionId: string; revision: number; taskIds: readonly string[] }): SpeculativeTransaction {
    if (typeof input?.sessionId !== 'string' || input.sessionId.length === 0) throw new TypeError('sessionId required');
    if (!Number.isInteger(input.revision) || input.revision < 0) throw new TypeError('revision must be a non-negative integer');
    if (!Array.isArray(input.taskIds)) throw new TypeError('taskIds array required');
    for (const tx of this.#transactions.values()) {
      if (tx.sessionId === input.sessionId && (tx.status === 'open' || tx.status === 'validating')) {
        this.#abortInternal(tx, 'superseded-by-revision');
      }
    }
    const tx: InternalTransaction = {
      id: `tx-${++this.#sequence}`,
      sessionId: input.sessionId,
      revision: input.revision,
      taskIds: [...new Set(input.taskIds.filter((id): id is string => typeof id === 'string' && id.length > 0))],
      status: 'open',
      createdAt: this.#now(),
      staged: new Map(),
    };
    this.#transactions.set(tx.id, tx);
    while (this.#transactions.size > this.#maxTransactions) {
      const oldestId = this.#transactions.keys().next().value;
      if (typeof oldestId !== 'string' || oldestId === tx.id) break;
      this.#transactions.delete(oldestId);
    }
    return this.#snapshot(tx);
  }

  #require(id: string): InternalTransaction {
    const tx = this.#transactions.get(id);
    if (!tx) throw new Error(`unknown transaction: ${id}`);
    return tx;
  }

  registerTasks(id: string, taskIds: readonly string[]): SpeculativeTransaction {
    const tx = this.#require(id);
    if (tx.status !== 'open' && tx.status !== 'validating') {
      throw new Error(`transaction cannot register tasks: ${tx.status}`);
    }
    for (const taskId of taskIds ?? []) {
      if (typeof taskId === 'string' && taskId.length > 0 && !tx.taskIds.includes(taskId)) tx.taskIds.push(taskId);
    }
    return this.#snapshot(tx);
  }

  openForSession(sessionId: string): SpeculativeTransaction | null {
    let latest: InternalTransaction | null = null;
    for (const tx of this.#transactions.values()) {
      if (tx.sessionId === sessionId && (tx.status === 'open' || tx.status === 'validating')) latest = tx;
    }
    return latest ? this.#snapshot(latest) : null;
  }

  stageResult(id: string, taskId: string, value: unknown, meta?: unknown): StagedResult {
    const tx = this.#require(id);
    if (tx.status !== 'open') throw new Error(`transaction is not open: ${tx.status}`);
    if (typeof taskId !== 'string' || taskId.length === 0) throw new TypeError('taskId required');
    if (!tx.taskIds.includes(taskId)) throw new Error(`task is not part of transaction: ${taskId}`);
    const stored: StagedResult = Object.freeze({
      taskId,
      value: cloneValue(value),
      storedAt: this.#now(),
      ...(meta === undefined ? {} : { meta: cloneValue(meta) }),
    });
    tx.staged.set(taskId, stored);
    return {
      taskId: stored.taskId,
      value: cloneValue(stored.value),
      storedAt: stored.storedAt,
      ...(stored.meta === undefined ? {} : { meta: cloneValue(stored.meta) }),
    };
  }

  beginValidation(id: string): SpeculativeTransaction {
    const tx = this.#require(id);
    if (tx.status !== 'open' && tx.status !== 'validating') {
      throw new Error(`transaction cannot enter validation: ${tx.status}`);
    }
    tx.status = 'validating';
    return this.#snapshot(tx);
  }

  validate(id: string, context: TransactionValidationContext): TransactionValidationResult {
    const tx = this.#require(id);
    if (tx.status !== 'open' && tx.status !== 'validating') {
      throw new Error(`transaction cannot be validated: ${tx.status}`);
    }
    tx.status = 'validating';
    if (!context || !Number.isInteger(context.currentRevision)) {
      this.#abortInternal(tx, 'invalid-validation-context');
      return { committed: false, transaction: this.#snapshot(tx), reason: 'invalid-validation-context' };
    }
    if (context.currentRevision !== tx.revision) {
      this.#abortInternal(tx, 'revision-changed');
      return { committed: false, transaction: this.#snapshot(tx), reason: 'revision-changed' };
    }
    if (context.allowed === false) {
      const reason = typeof context.reason === 'string' && context.reason.length > 0 ? context.reason : 'validation-rejected';
      this.#abortInternal(tx, reason);
      return { committed: false, transaction: this.#snapshot(tx), reason };
    }
    tx.status = 'committed';
    tx.committedAt = this.#now();
    return { committed: true, transaction: this.#snapshot(tx) };
  }

  commit(id: string): SpeculativeTransaction {
    const tx = this.#require(id);
    if (tx.status !== 'validating') throw new Error(`transaction must be validating to commit: ${tx.status}`);
    tx.status = 'committed';
    tx.committedAt = this.#now();
    return this.#snapshot(tx);
  }

  abort(id: string, reason = 'aborted'): SpeculativeTransaction {
    const tx = this.#require(id);
    if (tx.status === 'committed') throw new Error('cannot abort a committed transaction');
    if (tx.status === 'aborted') return this.#snapshot(tx);
    return this.#abortInternal(tx, reason);
  }

  get(id: string): SpeculativeTransaction | null {
    const tx = this.#transactions.get(id);
    return tx ? this.#snapshot(tx) : null;
  }

  latestCommittedForSession(sessionId: string): SpeculativeTransaction | null {
    let latest: InternalTransaction | null = null;
    for (const tx of this.#transactions.values()) {
      if (tx.sessionId === sessionId && tx.status === 'committed') latest = tx;
    }
    return latest ? this.#snapshot(latest) : null;
  }

  stagedResults(id: string): StagedResult[] {
    const tx = this.#require(id);
    return [...tx.staged.values()].map((item) => ({
      taskId: item.taskId,
      value: cloneValue(item.value),
      storedAt: item.storedAt,
      ...(item.meta === undefined ? {} : { meta: cloneValue(item.meta) }),
    }));
  }

  /** Only committed transactions expose results to formal consumers. */
  committedResults(id: string): StagedResult[] {
    const tx = this.#transactions.get(id);
    if (!tx || tx.status !== 'committed') return [];
    return [...tx.staged.values()].map((item) => ({
      taskId: item.taskId,
      value: cloneValue(item.value),
      storedAt: item.storedAt,
      ...(item.meta === undefined ? {} : { meta: cloneValue(item.meta) }),
    }));
  }

  abortBySession(sessionId: string, reason = 'session-aborted'): number {
    let count = 0;
    for (const tx of this.#transactions.values()) {
      if (tx.sessionId !== sessionId) continue;
      if (tx.status === 'open' || tx.status === 'validating') {
        this.#abortInternal(tx, reason);
        count += 1;
      }
    }
    return count;
  }

  clearSession(sessionId: string): number {
    const count = this.abortBySession(sessionId, 'session-disposed');
    for (const [id, tx] of [...this.#transactions]) {
      if (tx.sessionId === sessionId) this.#transactions.delete(id);
    }
    return count;
  }

  stats(): Readonly<{ transactions: number; open: number; validating: number; committed: number; aborted: number; staged: number }> {
    const counts = { open: 0, validating: 0, committed: 0, aborted: 0 };
    let staged = 0;
    for (const tx of this.#transactions.values()) {
      counts[tx.status] += 1;
      staged += tx.staged.size;
    }
    return { transactions: this.#transactions.size, ...counts, staged };
  }
}
