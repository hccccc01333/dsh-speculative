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
