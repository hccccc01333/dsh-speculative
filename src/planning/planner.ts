import { createHash } from 'node:crypto';
import { TaskGraph, taskSignature } from './task-graph.ts';
import type { ReadinessContext, TaskGraphDiff, TaskInput, TaskNode, TaskStatus } from './task-graph.ts';
import type { PredictionCandidate } from '../prediction/types.ts';

const TOOL_RISK: Readonly<Record<string, number>> = {
  'workspace.resolve': 0.02,
  'read': 0.05,
  'files.list': 0.05,
  'git.log': 0.1,
  'grep': 0.1,
  'files.search': 0.1,
};

const DEPENDENT_TOOLS = new Set(['files.list', 'git.log', 'grep', 'files.search', 'read']);

export function taskIdFor(toolName: string, args: Readonly<Record<string, unknown>>): string {
  return `task-${createHash('sha256').update(taskSignature(toolName, args ?? {})).digest('hex').slice(0, 12)}`;
}

/**
 * Converts unified prediction candidates into TaskGraph inputs. IDs are
 * derived from normalized tool+arguments so identical tasks survive revision
 * updates and merge across predictor branches. Non-root tasks depend on the
 * workspace.resolve node when it is present in the same candidate set.
 */
export function planTasksFromCandidates(
  revision: number,
  candidates: readonly PredictionCandidate[],
): TaskInput[] {
  if (!Number.isInteger(revision) || revision < 0) throw new TypeError('revision must be a non-negative integer');
  const rootCandidate = (candidates ?? []).find((candidate) => candidate?.toolName === 'workspace.resolve');
  const rootId = rootCandidate ? taskIdFor('workspace.resolve', rootCandidate.arguments ?? {}) : null;
  const planned = new Map<string, {
    toolName: string;
    args: Record<string, unknown>;
    dependencies: string[];
    branchIds: string[];
    confidence: number;
    riskLevel: number;
    estimatedLatencyMs: number;
    estimatedCost: number;
    requiredSlots: string[];
  }>();

  for (const candidate of candidates ?? []) {
    if (!candidate || typeof candidate.toolName !== 'string' || candidate.toolName.length === 0) continue;
    const toolName = candidate.toolName;
    const args = candidate.arguments && typeof candidate.arguments === 'object' && !Array.isArray(candidate.arguments)
      ? candidate.arguments as Record<string, unknown>
      : {};
    const id = taskIdFor(toolName, args);
    const dependencies: string[] = [];
    if (rootId && id !== rootId && DEPENDENT_TOOLS.has(toolName)) dependencies.push(rootId);
    const branch = typeof candidate.source === 'string' && candidate.source.length > 0 ? candidate.source : 'unknown';
    const confidence = typeof candidate.confidence === 'number' && Number.isFinite(candidate.confidence)
      ? Math.max(0, Math.min(1, candidate.confidence))
      : 0;
    const latency = typeof candidate.estimatedLatencyMs === 'number' && Number.isFinite(candidate.estimatedLatencyMs)
      ? Math.max(0, candidate.estimatedLatencyMs)
      : 0;
    const cost = typeof candidate.estimatedCost === 'number' && Number.isFinite(candidate.estimatedCost)
      ? Math.max(0, candidate.estimatedCost)
      : 0;
    const requiredSlots = Array.isArray(candidate.requiredSlots)
      ? candidate.requiredSlots.filter((slot): slot is string => typeof slot === 'string' && slot.length > 0)
      : [];
    const existing = planned.get(id);
    if (!existing) {
      planned.set(id, {
        toolName,
        args: { ...args },
        dependencies,
        branchIds: [branch],
        confidence,
        riskLevel: TOOL_RISK[toolName] ?? 0.2,
        estimatedLatencyMs: latency,
        estimatedCost: cost,
        requiredSlots: [...requiredSlots],
      });
    } else {
      for (const dependency of dependencies) if (!existing.dependencies.includes(dependency)) existing.dependencies.push(dependency);
      if (!existing.branchIds.includes(branch)) existing.branchIds.push(branch);
      for (const slot of requiredSlots) if (!existing.requiredSlots.includes(slot)) existing.requiredSlots.push(slot);
      existing.confidence = Math.max(existing.confidence, confidence);
      existing.riskLevel = Math.max(existing.riskLevel, TOOL_RISK[toolName] ?? 0.2);
      existing.estimatedLatencyMs = Math.max(existing.estimatedLatencyMs, latency);
      existing.estimatedCost = Math.max(existing.estimatedCost, cost);
    }
  }

  return [...planned.entries()].map(([id, task]) => ({ id, ...task }));
}

export interface PlanCoordinatorOptions {
  readonly revision?: number;
  readonly maxRiskLevel?: number;
  readonly maxCost?: number;
  readonly maxLatencyMs?: number;
  readonly authorized?: (node: TaskNode) => boolean;
  readonly graph?: TaskGraph;
}

export interface PlanPrepareResult {
  readonly revision: number;
  readonly diff: TaskGraphDiff;
  readonly newlyReady: readonly TaskNode[];
  readonly ready: readonly TaskNode[];
  readonly counts: Readonly<Record<TaskStatus, number>>;
}

export interface PlanTransitionResult {
  readonly task: TaskNode;
  readonly newlyReady: readonly TaskNode[];
  readonly ready: readonly TaskNode[];
  readonly counts: Readonly<Record<TaskStatus, number>>;
}

/**
 * V0.3 plan coordinator: prediction candidates -> TaskGraph update -> READY
 * marking. It never executes a tool; callers complete/cancel nodes through
 * this object.
 */
export class PlanCoordinator {
  #graph: TaskGraph;
  #revision: number;
  #options: PlanCoordinatorOptions;

  constructor(options: PlanCoordinatorOptions = {}) {
    this.#options = options;
    this.#revision = Number.isInteger(options.revision) && options.revision >= 0 ? options.revision : 0;
    this.#graph = options.graph ?? new TaskGraph(this.#revision);
  }

  revision(): number {
    return this.#revision;
  }

  graph(): TaskGraph {
    return this.#graph;
  }

  #context(revision: number): ReadinessContext {
    return {
      currentRevision: revision,
      allowedRiskLevel: this.#options.maxRiskLevel ?? 0.3,
      budgetRemainingCost: this.#options.maxCost ?? Infinity,
      budgetRemainingMs: this.#options.maxLatencyMs ?? Infinity,
      authorized: this.#options.authorized,
    };
  }

  #ready(): TaskNode[] {
    return this.#graph.all().filter((node) => node.status === 'ready');
  }

  prepare(revision: number, candidates: readonly PredictionCandidate[]): PlanPrepareResult {
    const tasks = planTasksFromCandidates(revision, candidates);
    const diff = this.#graph.applyUpdate(revision, tasks);
    this.#revision = revision;
    const newlyReady = this.#graph.markReady(this.#context(revision));
    return {
      revision,
      diff,
      newlyReady,
      ready: this.#ready(),
      counts: this.#graph.statusCounts(),
    };
  }

  complete(id: string, ok = true): PlanTransitionResult {
    let node = this.#graph.get(id);
    if (!node) throw new Error(`unknown task: ${id}`);
    if (node.status === 'ready') {
      this.#graph.transition(id, 'running');
      node = this.#graph.get(id);
    }
    if (!node || node.status !== 'running') {
      throw new Error(`task must be ready or running to complete: ${id}`);
    }
    const task = this.#graph.transition(id, ok ? 'done' : 'failed');
    const newlyReady = this.#graph.markReady(this.#context(this.#revision));
    return {
      task,
      newlyReady,
      ready: this.#ready(),
      counts: this.#graph.statusCounts(),
    };
  }

  cancel(id: string): PlanTransitionResult {
    const task = this.#graph.cancel(id);
    const newlyReady = this.#graph.markReady(this.#context(this.#revision));
    return {
      task,
      newlyReady,
      ready: this.#ready(),
      counts: this.#graph.statusCounts(),
    };
  }
}
