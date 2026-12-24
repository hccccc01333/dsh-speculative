import { speculation } from '../prefetch.js';
import { AsyncScheduler } from './scheduler.ts';
import type { JobPriority } from './scheduler.ts';

export interface ToolSchedulerOptions {
  readonly scheduler: AsyncScheduler;
  readonly priority?: JobPriority;
}

/**
 * tools/execute waterfall wrapper for formal (non-speculative) tool calls.
 * Formal work is queued at foreground priority by default, so it can preempt
 * background speculative jobs on the shared scheduler. Calls made inside an
 * active speculation scope pass through: they are already scheduled by the
 * tool adapter and must not be queued twice.
 */
export function createScheduledToolExecutor(
  options: ToolSchedulerOptions,
): (exec: any, next: () => Promise<any>) => Promise<any> {
  if (!(options?.scheduler instanceof AsyncScheduler)) throw new TypeError('AsyncScheduler required');
  const scheduler = options.scheduler;
  const priority: JobPriority = options.priority === 'background' || options.priority === 'normal' || options.priority === 'foreground'
    ? options.priority
    : 'foreground';
  return async function scheduledTool(exec: any, next: () => Promise<any>): Promise<any> {
    if (speculation.getStore()) return next();
    return scheduler.submit({ priority, run: () => next() });
  };
}
