import { speculation } from '../prefetch.js';
import type { InteractionEventBus } from './events.ts';
import type { InteractionRevisionManager } from './revision-manager.ts';

export interface ToolObserverOptions {
  readonly bus: InteractionEventBus;
  readonly revisions: InteractionRevisionManager;
  readonly onToolStarted?: (sessionId: string, toolName: string, args: Readonly<Record<string, unknown>> | undefined, callId: string) => void;
  readonly onToolFinished?: (sessionId: string, toolName: string, ok: boolean, callId: string) => void;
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
  const onToolStarted = typeof options.onToolStarted === 'function' ? options.onToolStarted : null;
  const onToolFinished = typeof options.onToolFinished === 'function' ? options.onToolFinished : null;
  let localSequence = 0;
  return async function observeTool(exec: any, next: () => Promise<any>): Promise<any> {
    const agentId = exec?.agent?.id;
    if (typeof agentId !== 'string' || agentId.length === 0 || speculation.getStore()) {
      return next();
    }
    const tool = typeof exec.name === 'string' && exec.name.length > 0 ? exec.name : 'unknown';
    const hostCallId =
      typeof exec.callId === 'string'
        ? exec.callId
        : typeof exec.id === 'string'
          ? exec.id
          : null;
    const callId = hostCallId ?? `local-${++localSequence}`;
    if (hostCallId === null) {
      try { exec.__specCallId = callId; } catch { /* frozen exec: local id still passed via callbacks */ }
    }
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
    if (onToolStarted) {
      try {
        const args = exec?.arguments && typeof exec.arguments === 'object' && !Array.isArray(exec.arguments)
          ? exec.arguments as Readonly<Record<string, unknown>>
          : undefined;
        onToolStarted(agentId, tool, args, callId);
      } catch {
        // Start observers must never change a formal tool call.
      }
    }
    try {
      const result = await next();
      const ok = result?.isError === false;
      emit('tool.finished', { tool, callId, ok });
      if (onToolFinished) {
        try {
          onToolFinished(agentId, tool, ok, callId);
        } catch {
          // Outcome observers must never change a formal tool result.
        }
      }
      return result;
    } catch (error) {
      emit('tool.finished', {
        tool,
        callId,
        ok: false,
        error: error instanceof Error ? error.name : 'error',
      });
      if (onToolFinished) {
        try {
          onToolFinished(agentId, tool, false, callId);
        } catch {
          // Outcome observers must never mask the original tool error.
        }
      }
      throw error;
    }
  };
}
