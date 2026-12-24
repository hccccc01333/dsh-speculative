import { speculation } from '../prefetch.js';
import type { InteractionEventBus } from './events.ts';
import type { InteractionRevisionManager } from './revision-manager.ts';

export interface ToolObserverOptions {
  readonly bus: InteractionEventBus;
  readonly revisions: InteractionRevisionManager;
}

/**
 * Returns a tools/execute waterfall observer that emits memory-only
 * tool.started / tool.finished interaction events for formal (non-speculative)
 * tool calls. It never changes the result and never breaks on event errors.
 */
export function createToolInteractionObserver(
  options: ToolObserverOptions,
): (exec: any, next: () => Promise<any>) => Promise<any> {
  const { bus, revisions } = options;
  return async function observeTool(exec: any, next: () => Promise<any>): Promise<any> {
    const agentId = exec?.agent?.id;
    if (typeof agentId !== 'string' || agentId.length === 0 || speculation.getStore()) {
      return next();
    }
    const tool = typeof exec.name === 'string' && exec.name.length > 0 ? exec.name : 'unknown';
    const callId =
      typeof exec.callId === 'string'
        ? exec.callId
        : typeof exec.id === 'string'
          ? exec.id
          : null;
    const revision = revisions.get(agentId)?.revision ?? 0;
    const emit = (type: 'tool.started' | 'tool.finished', payload: Record<string, unknown>): void => {
      try {
        bus.emit({
          sessionId: agentId,
          workspaceId: '',
          revision,
          type,
          payload,
        });
      } catch {
        // Interaction observation must never break a formal tool call.
      }
    };

    emit('tool.started', { tool, callId });
    try {
      const result = await next();
      emit('tool.finished', { tool, callId, ok: result?.isError === false });
      return result;
    } catch (error) {
      emit('tool.finished', {
        tool,
        callId,
        ok: false,
        error: error instanceof Error ? error.name : 'error',
      });
      throw error;
    }
  };
}
