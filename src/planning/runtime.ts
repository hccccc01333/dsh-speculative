import { PlanCoordinator } from './planner.ts';
import type { PlanPrepareResult } from './planner.ts';
import type { PredictionCandidate } from '../prediction/types.ts';
import type { TaskStatus } from './task-graph.ts';

export interface PlanningRuntimeOptions {
  readonly maxSessions?: number;
  readonly maxRiskLevel?: number;
  readonly maxCost?: number;
  readonly maxLatencyMs?: number;
}

export interface PlanningRuntime {
  prepare(sessionId: string, revision: number, candidates: readonly PredictionCandidate[]): PlanPrepareResult | null;
  toolStarted(sessionId: string, toolName: string): number;
  toolFinished(sessionId: string, toolName: string, ok: boolean): number;
  details(): ReadonlyArray<{
    readonly id: string;
    readonly revision: number;
    readonly toolName: string;
    readonly status: TaskStatus;
    readonly dependencies: readonly string[];
    readonly confidence: number;
    readonly riskLevel: number;
    readonly estimatedLatencyMs: number;
    readonly estimatedCost: number;
    readonly requiredSlots: readonly string[];
  }>;
  clearSession(sessionId: string): void;
  stats(): Readonly<{
    sessions: number;
    revisions: number;
    tasks: number;
    ready: number;
    counts: Readonly<Record<TaskStatus, number>>;
  }>;
  close(): void;
}

/**
 * Per-session planning runtime: prediction candidates -> PlanCoordinator(s)
 * with revision ordering and bounded session retention. It prepares plans but
 * does not execute tools.
 */
export function createPlanningRuntime(options: PlanningRuntimeOptions = {}): PlanningRuntime {
  const maxSessions = Number.isInteger(options.maxSessions) && options.maxSessions > 0 ? options.maxSessions : 64;
  const coordinators = new Map<string, PlanCoordinator>();
  let revisions = 0;

  return {
    prepare(sessionId: string, revision: number, candidates: readonly PredictionCandidate[]): PlanPrepareResult | null {
      if (typeof sessionId !== 'string' || sessionId.length === 0) return null;
      if (!Number.isInteger(revision) || revision < 0) return null;
      let coordinator = coordinators.get(sessionId);
      if (!coordinator) {
        if (coordinators.size >= maxSessions) {
          const oldest = coordinators.keys().next().value;
          if (typeof oldest === 'string') coordinators.delete(oldest);
        }
        coordinator = new PlanCoordinator({
          revision: 0,
          maxRiskLevel: options.maxRiskLevel ?? 0.3,
          maxCost: options.maxCost,
          maxLatencyMs: options.maxLatencyMs,
        });
      }
      if (revision < coordinator.revision()) return null;
      const result = coordinator.prepare(revision, candidates ?? []);
      coordinators.delete(sessionId);
      coordinators.set(sessionId, coordinator);
      revisions += 1;
      return result;
    },

    clearSession(sessionId: string): void {
      coordinators.delete(sessionId);
    },

    toolStarted(sessionId: string, toolName: string): number {
      const coordinator = coordinators.get(sessionId);
      if (!coordinator || typeof toolName !== 'string' || toolName.length === 0) return 0;
      const task = coordinator.graph().all().find((node) => node.toolName === toolName && (node.status === 'ready' || node.status === 'planned'));
      if (!task) return 0;
      try {
        const graph = coordinator.graph();
        if (task.status === 'planned') graph.transition(task.id, 'ready');
        graph.transition(task.id, 'running');
        return 1;
      } catch {
        return 0;
      }
    },

    toolFinished(sessionId: string, toolName: string, ok: boolean): number {
      const coordinator = coordinators.get(sessionId);
      if (!coordinator || typeof toolName !== 'string' || toolName.length === 0) return 0;
      const task = coordinator.graph().all().find((node) => node.toolName === toolName && node.status === 'running');
      if (!task) return 0;
      try {
        coordinator.graph().transition(task.id, ok === true ? 'done' : 'failed');
        return 1;
      } catch {
        return 0;
      }
    },

    details() {
      const out: Array<{ id: string; revision: number; toolName: string; status: TaskStatus; dependencies: readonly string[]; confidence: number; riskLevel: number; estimatedLatencyMs: number; estimatedCost: number; requiredSlots: readonly string[] }> = [];
      // Return bounded aggregate task rows (hashed id, tool/status only; no args/paths/session ids).
      for (const coordinator of coordinators.values()) {
        for (const node of coordinator.graph().all()) {
          if (out.length >= 64) break;
          out.push({
            id: node.id,
            revision: node.revision,
            toolName: node.toolName,
            status: node.status,
            dependencies: [...node.dependencies],
            confidence: node.confidence,
            riskLevel: node.riskLevel,
            estimatedLatencyMs: node.estimatedLatencyMs,
            estimatedCost: node.estimatedCost,
            requiredSlots: [...node.requiredSlots],
          });
        }
      }
      return out;
    },

    stats() {
      const counts: Record<TaskStatus, number> = {
        planned: 0, ready: 0, running: 0, done: 0, failed: 0, cancelled: 0, stale: 0,
      };
      let tasks = 0;
      for (const coordinator of coordinators.values()) {
        const local = coordinator.graph().statusCounts();
        for (const key of Object.keys(counts) as TaskStatus[]) counts[key] += local[key];
        tasks += coordinator.graph().size();
      }
      return {
        sessions: coordinators.size,
        revisions,
        tasks,
        ready: counts.ready,
        counts,
      };
    },

    close(): void {
      coordinators.clear();
    },
  };
}
