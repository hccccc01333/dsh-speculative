import { AsyncLocalStorage } from 'node:async_hooks';

export type JobPriority = 'background' | 'normal' | 'foreground';

export interface ScheduledJob<T = unknown> {
  readonly signal?: AbortSignal;
  readonly id?: string;
  readonly priority?: JobPriority;
  readonly timeoutMs?: number;
  readonly cost?: number;
  run(signal: AbortSignal): Promise<T>;
}

export interface AsyncSchedulerOptions {
  readonly maxConcurrent?: number;
  readonly maxQueued?: number;
  readonly maxCost?: number;
  readonly historyLimit?: number;
}

export interface SchedulerRecentJob {
  readonly sequence: number;
  readonly priority: JobPriority;
  readonly durationMs: number;
  readonly outcome: 'completed' | 'failed' | 'timed-out' | 'cancelled' | 'preempted';
}

export interface SchedulerStats {
  readonly submitted: number;
  readonly completed: number;
  readonly failed: number;
  readonly cancelled: number;
  readonly timedOut: number;
  readonly preempted: number;
  readonly active: number;
  readonly queued: number;
  readonly activeCost: number;
  readonly recent: readonly SchedulerRecentJob[];
  readonly totalDurationMs: number;
  readonly durationTotals: Readonly<Record<'completed' | 'failed' | 'timed-out' | 'cancelled' | 'preempted', number>>;
}

interface QueuedEntry {
  readonly job: ScheduledJob;
  readonly id: string;
  readonly priority: JobPriority;
  readonly cost: number;
  readonly sequence: number;
  readonly resolve: (value: unknown) => void;
  readonly reject: (reason: unknown) => void;
}

interface ActiveEntry extends QueuedEntry {
  readonly controller: AbortController;
  readonly startedAt: number;
  timer: ReturnType<typeof setTimeout> | null;
  timedOut: boolean;
  cancelled: boolean;
  preempting: boolean;
}

const PRIORITY_RANK: Readonly<Record<JobPriority, number>> = {
  background: 1,
  normal: 2,
  foreground: 3,
};

function positiveInteger(value: unknown, fallback: number): number {
  return Number.isInteger(value) && (value as number) > 0 ? value as number : fallback;
}

/**
 * Bounded in-process async scheduler (SPEC-0403 foundation): concurrency and
 * cost caps, priority ordering, timeout, cancellation and cooperative
 * preemption of lower-priority active work by higher-priority queued work.
 * It does not execute tools itself; callers provide run(signal).
 */
export class AsyncScheduler {
  #maxConcurrent: number;
  #maxQueued: number;
  #maxCost: number;
  #queue: QueuedEntry[] = [];
  #active = new Map<string, ActiveEntry>();
  #sequence = 0;
  #closed = false;
  #idleWaiters: Array<() => void> = [];
  #recent: SchedulerRecentJob[] = [];
  #historyLimit: number;
  #durationTotals: Record<'completed' | 'failed' | 'timed-out' | 'cancelled' | 'preempted', number> = {
    completed: 0, failed: 0, 'timed-out': 0, cancelled: 0, preempted: 0,
  };
  #counters = { submitted: 0, completed: 0, failed: 0, cancelled: 0, timedOut: 0, preempted: 0 };

  constructor(options: AsyncSchedulerOptions = {}) {
    this.#maxConcurrent = positiveInteger(options.maxConcurrent, 2);
    this.#maxQueued = positiveInteger(options.maxQueued, 128);
    this.#maxCost = typeof options.maxCost === 'number' && Number.isFinite(options.maxCost) && options.maxCost >= 0
      ? options.maxCost
      : Infinity;
    this.#historyLimit = positiveInteger(options.historyLimit, 32);
  }

  /** Apply a new concurrency limit at runtime (product preset modes). */
  setMaxConcurrent(limit: number): number {
    if (typeof limit === 'number' && Number.isFinite(limit) && limit >= 1) {
      this.#maxConcurrent = Math.max(1, Math.min(16, Math.floor(limit)));
      this.#pump();
    }
    return this.#maxConcurrent;
  }

  submit<T>(job: ScheduledJob<T>): Promise<T> {
    if (this.#closed) return Promise.reject(new Error('scheduler closed'));
    if (!job || typeof job.run !== 'function') return Promise.reject(new TypeError('job.run is required'));
    const priority: JobPriority = job.priority === 'background' || job.priority === 'foreground' ? job.priority : 'normal';
    const cost = typeof job.cost === 'number' && Number.isFinite(job.cost) && job.cost >= 0 ? job.cost : 0;
    if (cost > this.#maxCost) return Promise.reject(new Error('job cost exceeds scheduler capacity'));
    const id = typeof job.id === 'string' && job.id.length > 0 ? job.id : `job-${++this.#sequence}`;
    if (this.#active.has(id) || this.#queue.some((entry) => entry.id === id)) {
      return Promise.reject(new Error(`job id already exists: ${id}`));
    }
    if (this.#queue.length >= this.#maxQueued) return Promise.reject(new Error('scheduler queue full'));
    const timeoutMs = typeof job.timeoutMs === 'number' && Number.isFinite(job.timeoutMs) && job.timeoutMs > 0
      ? job.timeoutMs
      : undefined;

    if (job.signal?.aborted) return Promise.reject(new Error('scheduler job cancelled'));
    const cancel = () => this.cancel(id);
    const result = new Promise<T>((resolve, reject) => {
      const queued: QueuedEntry = {
        // The previous job's completion may pump the queue in a different
        // speculation scope. Preserve the context of the submitting caller.
        job: { ...job, timeoutMs, run: AsyncLocalStorage.bind((signal: AbortSignal) => job.run(signal)) },
        id,
        priority,
        cost,
        sequence: ++this.#sequence,
        resolve: resolve as (value: unknown) => void,
        reject,
      };
      this.#counters.submitted += 1;
      this.#queue.push(queued);
      job.signal?.addEventListener('abort', cancel, { once: true });
      this.#queue.sort((a, b) => PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority] || a.sequence - b.sequence);
      this.#pump();
    });
    return job.signal ? result.finally(() => job.signal?.removeEventListener('abort', cancel)) : result;
  }

  #activeCost(): number {
    let total = 0;
    for (const entry of this.#active.values()) total += entry.cost;
    return total;
  }

  #pump(): void {
    if (this.#closed) {
      if (this.#active.size === 0 && this.#queue.length === 0) {
        const waiters = this.#idleWaiters.splice(0);
        for (const resolve of waiters) resolve();
      }
      return;
    }
    while (this.#queue.length > 0) {
      const next = this.#queue[0];
      if (this.#active.size >= this.#maxConcurrent) break;
      if (this.#activeCost() + next.cost > this.#maxCost) break;
      this.#queue.shift();
      this.#start(next);
    }
    if (this.#queue.length > 0) this.#maybePreempt();
    if (this.#active.size === 0 && this.#queue.length === 0) {
      const waiters = this.#idleWaiters.splice(0);
      for (const resolve of waiters) resolve();
    }
  }

  #maybePreempt(): void {
    const waiting = this.#queue[0];
    if (!waiting) return;
    const candidates = [...this.#active.values()]
      .filter((entry) => !entry.preempting && !entry.cancelled && !entry.timedOut
        && PRIORITY_RANK[entry.priority] < PRIORITY_RANK[waiting.priority])
      .sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || a.startedAt - b.startedAt || a.sequence - b.sequence);
    const victim = candidates[0];
    if (!victim) return;
    victim.preempting = true;
    this.#counters.preempted += 1;
    victim.controller.abort(new Error('scheduler job preempted'));
  }

  #start(entry: QueuedEntry): void {
    const controller = new AbortController();
    const active: ActiveEntry = {
      ...entry,
      controller,
      startedAt: Date.now(),
      timer: null,
      timedOut: false,
      cancelled: false,
      preempting: false,
    };
    this.#active.set(entry.id, active);
    const timeoutMs = typeof entry.job.timeoutMs === 'number' && Number.isFinite(entry.job.timeoutMs) && entry.job.timeoutMs > 0
      ? entry.job.timeoutMs
      : undefined;
    if (timeoutMs !== undefined) {
      active.timer = setTimeout(() => {
        if (!this.#active.has(entry.id) || active.timedOut || active.cancelled || active.preempting) return;
        active.timedOut = true;
        this.#counters.timedOut += 1;
        controller.abort(new Error('scheduler job timed out'));
      }, timeoutMs);
    }

    Promise.resolve()
      .then(() => {
        entry.job.signal?.throwIfAborted();
        return entry.job.run(controller.signal);
      })
      .then(
        (value) => {
          this.#finish(active, null, value);
        },
        (error) => {
          this.#finish(active, error ?? new Error('scheduler job failed'), undefined);
        },
      );
  }

  #finish(active: ActiveEntry, error: unknown, value: unknown): void {
    if (active.timer) clearTimeout(active.timer);
    if (!this.#active.delete(active.id)) return;
    const wasAborted = active.cancelled || active.timedOut || active.preempting;
    const outcome: SchedulerRecentJob['outcome'] = active.timedOut
      ? 'timed-out'
      : active.cancelled
        ? 'cancelled'
        : active.preempting
          ? 'preempted'
          : error !== null ? 'failed' : 'completed';
    const durationMs = Math.max(0, Date.now() - active.startedAt);
    this.#durationTotals[outcome] += durationMs;
    this.#recent.push(Object.freeze({
      sequence: active.sequence,
      priority: active.priority,
      durationMs,
      outcome,
    }));
    while (this.#recent.length > this.#historyLimit) this.#recent.shift();
    if (active.timedOut) {
      active.reject(new Error('scheduler job timed out'));
    } else if (active.cancelled) {
      active.reject(new Error('scheduler job cancelled'));
    } else if (active.preempting) {
      active.reject(new Error('scheduler job preempted'));
    } else if (error !== null) {
      this.#counters.failed += 1;
      active.reject(error);
    } else {
      if (!wasAborted) this.#counters.completed += 1;
      active.resolve(value);
    }
    this.#pump();
    if (this.#active.size === 0 && this.#queue.length === 0) {
      const waiters = this.#idleWaiters.splice(0);
      for (const resolve of waiters) resolve();
    }
  }

  cancel(id: string): boolean {
    const active = this.#active.get(id);
    if (active) {
      if (active.cancelled || active.timedOut || active.preempting) return false;
      active.cancelled = true;
      this.#counters.cancelled += 1;
      active.controller.abort(new Error('scheduler job cancelled'));
      return true;
    }
    const index = this.#queue.findIndex((entry) => entry.id === id);
    if (index >= 0) {
      const [entry] = this.#queue.splice(index, 1);
      this.#counters.cancelled += 1;
      entry.reject(new Error('scheduler job cancelled'));
      this.#pump();
      return true;
    }
    return false;
  }

  drain(): Promise<void> {
    if (this.#active.size === 0 && this.#queue.length === 0) return Promise.resolve();
    return new Promise((resolve) => {
      this.#idleWaiters.push(resolve);
    });
  }

  close(reason = 'scheduler closed', options: { abortActive?: boolean } = {}): void {
    if (this.#closed) return;
    this.#closed = true;
    const queued = this.#queue.splice(0);
    for (const entry of queued) {
      this.#counters.cancelled += 1;
      entry.reject(new Error(reason));
    }
    if (options?.abortActive === false) return;
    for (const entry of this.#active.values()) {
      if (entry.cancelled || entry.timedOut || entry.preempting) continue;
      entry.cancelled = true;
      this.#counters.cancelled += 1;
      entry.controller.abort(new Error(reason));
    }
  }

  stats(): SchedulerStats {
    return {
      ...this.#counters,
      active: this.#active.size,
      queued: this.#queue.length,
      activeCost: this.#activeCost(),
      recent: [...this.#recent],
      totalDurationMs: Object.values(this.#durationTotals).reduce((sum, value) => sum + value, 0),
      durationTotals: { ...this.#durationTotals },
    };
  }
}
