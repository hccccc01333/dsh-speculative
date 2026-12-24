export type TaskStatus = 'planned' | 'ready' | 'running' | 'done' | 'failed' | 'cancelled' | 'stale';

export interface TaskInput {
  readonly id?: string;
  readonly revision?: number;
  readonly toolName: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly dependencies?: readonly string[];
  readonly branchIds?: readonly string[];
  readonly confidence: number;
  readonly riskLevel?: number;
  readonly estimatedLatencyMs?: number;
  readonly estimatedCost?: number;
  readonly requiredSlots?: readonly string[];
  readonly status?: TaskStatus;
}

export interface TaskNode {
  readonly id: string;
  readonly revision: number;
  readonly toolName: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly dependencies: readonly string[];
  readonly branchIds: readonly string[];
  readonly confidence: number;
  readonly riskLevel: number;
  readonly estimatedLatencyMs: number;
  readonly estimatedCost: number;
  readonly requiredSlots: readonly string[];
  readonly status: TaskStatus;
}

export interface TaskGraphDiff {
  readonly addedNodes: readonly TaskNode[];
  readonly removedNodes: readonly TaskNode[];
  readonly changedNodes: readonly TaskNode[];
  readonly retainedNodes: readonly TaskNode[];
  readonly invalidatedDescendants: readonly TaskNode[];
}

export interface ReadinessContext {
  readonly currentRevision: number;
  readonly allowedRiskLevel?: number;
  readonly budgetRemainingCost?: number;
  readonly budgetRemainingMs?: number;
  readonly authorized?: (node: TaskNode) => boolean;
  readonly completedIds?: readonly string[];
}

const TRANSITIONS: Readonly<Record<TaskStatus, readonly TaskStatus[]>> = {
  planned: ['ready', 'cancelled', 'stale'],
  ready: ['running', 'planned', 'cancelled', 'stale'],
  running: ['done', 'failed', 'cancelled', 'stale'],
  done: [],
  failed: ['planned', 'cancelled'],
  cancelled: ['planned'],
  stale: ['planned', 'cancelled'],
};

function cloneValue<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function stableArguments(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableArguments).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, item]) => `${JSON.stringify(key)}:${stableArguments(item)}`);
  return `{${entries.join(',')}}`;
}

export function taskSignature(toolName: string, args: Readonly<Record<string, unknown>>): string {
  return `${toolName}|${stableArguments(args ?? {})}`;
}

function uniqueStrings(values: readonly unknown[] | undefined): string[] {
  const out: string[] = [];
  for (const value of values ?? []) {
    if (typeof value === 'string' && value.length > 0 && !out.includes(value)) out.push(value);
  }
  return out;
}

function cloneNode(node: TaskNode): TaskNode {
  return {
    ...node,
    args: cloneValue(node.args),
    dependencies: [...node.dependencies],
    branchIds: [...node.branchIds],
    requiredSlots: [...node.requiredSlots],
  };
}

function finiteNumber(value: unknown, fallback: number, min = -Infinity, max = Infinity): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

/**
 * V0.3 task graph foundation: executable node states, shared task merging,
 * incremental diff with descendant invalidation, and safety/budget readiness
 * checks. It performs no tool execution itself.
 */
export class TaskGraph {
  #nodes = new Map<string, TaskNode>();
  #bySignature = new Map<string, string>();
  #revision: number;
  #sequence = 0;

  constructor(revision = 0) {
    this.#revision = Number.isInteger(revision) && revision >= 0 ? revision : 0;
  }

  revision(): number {
    return this.#revision;
  }

  size(): number {
    return this.#nodes.size;
  }

  get(id: string): TaskNode | null {
    const node = this.#nodes.get(id);
    return node ? cloneNode(node) : null;
  }

  all(): readonly TaskNode[] {
    return [...this.#nodes.values()].map(cloneNode);
  }

  statusCounts(): Readonly<Record<TaskStatus, number>> {
    const counts: Record<TaskStatus, number> = {
      planned: 0, ready: 0, running: 0, done: 0, failed: 0, cancelled: 0, stale: 0,
    };
    for (const node of this.#nodes.values()) counts[node.status] += 1;
    return counts;
  }

  #buildNode(input: TaskInput, id: string, revision: number, status: TaskStatus): TaskNode {
    if (typeof input?.toolName !== 'string' || input.toolName.length === 0) throw new TypeError('toolName required');
    if (!input.args || typeof input.args !== 'object' || Array.isArray(input.args)) throw new TypeError('args object required');
    return {
      id,
      revision,
      toolName: input.toolName,
      args: cloneValue(input.args),
      dependencies: uniqueStrings(input.dependencies),
      branchIds: uniqueStrings(input.branchIds),
      confidence: finiteNumber(input.confidence, 0, 0, 1),
      riskLevel: finiteNumber(input.riskLevel, 0, 0, 1),
      estimatedLatencyMs: finiteNumber(input.estimatedLatencyMs, 0, 0),
      estimatedCost: finiteNumber(input.estimatedCost, 0, 0),
      requiredSlots: uniqueStrings(input.requiredSlots),
      status,
    };
  }

  addTask(input: TaskInput): TaskNode {
    const id = typeof input?.id === 'string' && input.id.length > 0
      ? input.id
      : `task-${++this.#sequence}`;
    if (this.#nodes.has(id)) throw new Error(`task already exists: ${id}`);
    const node = this.#buildNode(input, id, this.#revision, input.status ?? 'planned');
    this.#nodes.set(id, node);
    this.#bySignature.set(taskSignature(node.toolName, node.args), id);
    return cloneNode(node);
  }

  /**
   * Adds a task or merges it into an existing shared node with the same tool
   * name and normalized arguments (SPEC-0303). Branches share one execution.
   */
  addOrMergeTask(input: TaskInput): TaskNode {
    const signature = taskSignature(input.toolName, input.args ?? {});
    const existingId = this.#bySignature.get(signature);
    if (!existingId) return this.addTask(input);
    const existing = this.#nodes.get(existingId);
    if (!existing) throw new Error(`task signature index inconsistent: ${signature}`);
    const merged: TaskNode = {
      ...existing,
      revision: Math.max(existing.revision, Number.isInteger(input.revision) ? Number(input.revision) : existing.revision),
      branchIds: uniqueStrings([...existing.branchIds, ...(input.branchIds ?? [])]),
      dependencies: uniqueStrings([...existing.dependencies, ...(input.dependencies ?? [])]),
      requiredSlots: uniqueStrings([...existing.requiredSlots, ...(input.requiredSlots ?? [])]),
      confidence: Math.max(existing.confidence, finiteNumber(input.confidence, existing.confidence, 0, 1)),
      riskLevel: Math.max(existing.riskLevel, finiteNumber(input.riskLevel, existing.riskLevel, 0, 1)),
      estimatedLatencyMs: Math.max(existing.estimatedLatencyMs, finiteNumber(input.estimatedLatencyMs, existing.estimatedLatencyMs, 0)),
      estimatedCost: Math.max(existing.estimatedCost, finiteNumber(input.estimatedCost, existing.estimatedCost, 0)),
    };
    this.#nodes.set(existingId, merged);
    return cloneNode(merged);
  }

  /**
   * Applies a new desired task list at a new revision. Retained nodes keep
   * their status, changed/removed nodes and every transitive dependent are
   * invalidated (status stale), added nodes begin planned unless invalid.
   */
  applyUpdate(revision: number, inputs: readonly TaskInput[]): TaskGraphDiff {
    if (!Number.isInteger(revision) || revision < 0) throw new TypeError('revision must be a non-negative integer');
    const old = new Map(this.#nodes);
    const next = new Map<string, TaskNode>();
    for (const input of inputs ?? []) {
      const id = typeof input?.id === 'string' && input.id.length > 0
        ? input.id
        : `task-${++this.#sequence}`;
      if (next.has(id)) throw new Error(`duplicate task id in update: ${id}`);
      next.set(id, this.#buildNode(input, id, revision, 'planned'));
    }

    const added: TaskNode[] = [];
    const removed: TaskNode[] = [];
    const changed: TaskNode[] = [];
    const retained: TaskNode[] = [];
    const seeds: string[] = [];

    for (const [id, previous] of old) {
      const candidate = next.get(id);
      if (!candidate) {
        removed.push(previous);
        seeds.push(id);
        continue;
      }
      const sameShape = previous.toolName === candidate.toolName
        && taskSignature(previous.toolName, previous.args) === taskSignature(candidate.toolName, candidate.args)
        && stableArguments(previous.dependencies) === stableArguments(candidate.dependencies)
        && stableArguments(previous.branchIds) === stableArguments(candidate.branchIds)
        && previous.confidence === candidate.confidence
        && previous.riskLevel === candidate.riskLevel
        && stableArguments(previous.requiredSlots) === stableArguments(candidate.requiredSlots);
      if (!sameShape) {
        changed.push(candidate);
        seeds.push(id);
      } else {
        retained.push({ ...previous, revision });
      }
    }
    for (const [id, candidate] of next) {
      if (!old.has(id)) added.push(candidate);
    }

    const dependents = new Map<string, string[]>();
    for (const [id, node] of [...old, ...next]) {
      for (const dependency of node.dependencies) {
        const list = dependents.get(dependency) ?? [];
        if (!list.includes(id)) list.push(id);
        dependents.set(dependency, list);
      }
    }
    const changedIds = new Set(changed.map((node) => node.id));
    const invalidatedIds = new Set<string>();
    const queue = [...seeds];
    while (queue.length > 0) {
      const current = queue.shift();
      if (typeof current !== 'string') break;
      for (const dependent of dependents.get(current) ?? []) {
        if (!next.has(dependent) || changedIds.has(dependent) || invalidatedIds.has(dependent)) continue;
        invalidatedIds.add(dependent);
        queue.push(dependent);
      }
    }

    this.#nodes = new Map();
    this.#bySignature = new Map();
    const invalidatedDescendants: TaskNode[] = [];
    for (const [id, previous] of old) {
      const candidate = next.get(id);
      if (!candidate) continue; // removed
      if (changed.some((node) => node.id === id)) {
        this.#nodes.set(id, { ...candidate, revision, status: 'planned' });
        continue;
      }
      if (invalidatedIds.has(id)) {
        const stale: TaskNode = { ...previous, revision, status: 'stale' };
        this.#nodes.set(id, stale);
        invalidatedDescendants.push(cloneNode(stale));
        continue;
      }
      this.#nodes.set(id, { ...previous, revision });
    }
    for (const candidate of added) {
      if (invalidatedIds.has(candidate.id)) {
        const stale: TaskNode = { ...candidate, revision, status: 'stale' };
        this.#nodes.set(candidate.id, stale);
        invalidatedDescendants.push(cloneNode(stale));
      } else {
        this.#nodes.set(candidate.id, { ...candidate, revision, status: 'planned' });
      }
    }
    for (const node of this.#nodes.values()) {
      this.#bySignature.set(taskSignature(node.toolName, node.args), node.id);
    }
    this.#revision = revision;

    return {
      addedNodes: added.map(cloneNode),
      removedNodes: removed.map(cloneNode),
      changedNodes: changed.map(cloneNode),
      retainedNodes: retained.filter((node) => !invalidatedIds.has(node.id)).map(cloneNode),
      invalidatedDescendants,
    };
  }

  #isReady(node: TaskNode, context: ReadinessContext): boolean {
    if (node.status !== 'planned') return false;
    if (node.revision !== context.currentRevision) return false;
    const completedIds = new Set(context.completedIds ?? []);
    for (const dependency of node.dependencies) {
      const dep = this.#nodes.get(dependency);
      if (!dep ? !completedIds.has(dependency) : dep.status !== 'done' && !completedIds.has(dependency)) return false;
    }
    for (const slot of node.requiredSlots) {
      const value = node.args[slot];
      if (value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0)) return false;
    }
    const allowedRiskLevel = finiteNumber(context.allowedRiskLevel, 1, 0, 1);
    if (node.riskLevel > allowedRiskLevel) return false;
    const budgetCost = finiteNumber(context.budgetRemainingCost, Infinity, 0);
    const budgetMs = finiteNumber(context.budgetRemainingMs, Infinity, 0);
    if (node.estimatedCost > budgetCost || node.estimatedLatencyMs > budgetMs) return false;
    if (typeof context.authorized === 'function') {
      try {
        if (!context.authorized(cloneNode(node))) return false;
      } catch {
        return false;
      }
    }
    return true;
  }

  readyNodes(context: ReadinessContext): TaskNode[] {
    return [...this.#nodes.values()].filter((node) => this.#isReady(node, context)).map(cloneNode);
  }

  markReady(context: ReadinessContext): TaskNode[] {
    const ready = this.readyNodes(context);
    for (const node of ready) {
      this.#nodes.set(node.id, { ...node, status: 'ready' });
    }
    return ready.map((node) => ({ ...node, status: 'ready' as const }));
  }

  transition(id: string, to: TaskStatus): TaskNode {
    const node = this.#nodes.get(id);
    if (!node) throw new Error(`unknown task: ${id}`);
    if (node.status === to) return cloneNode(node);
    if (!TRANSITIONS[node.status].includes(to)) throw new Error(`invalid task transition: ${node.status} -> ${to}`);
    const updated: TaskNode = { ...node, status: to };
    this.#nodes.set(id, updated);
    return cloneNode(updated);
  }

  cancel(id: string): TaskNode {
    return this.transition(id, 'cancelled');
  }
}
