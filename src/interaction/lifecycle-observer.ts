import type { InteractionEventBus } from './events.ts';
import type { InteractionRevisionManager } from './revision-manager.ts';

export interface LifecycleObserverOptions {
  readonly bus: InteractionEventBus;
  readonly revisions: InteractionRevisionManager;
}

export interface InteractionLifecycleObservers {
  onSession(session: any, change: 'created' | 'disposed'): void;
  onAgentStatus(payload: any): void;
  onAgentDisposed(agent: any): void;
  dispose(): void;
}

/**
 * Maps verified public DSH lifecycle events onto the interaction protocol:
 * session/created|disposed -> session.changed
 * agent/status running/idle -> agent.started/finished
 * Events are memory-only and listener failures never propagate to DSH.
 */
export function createInteractionLifecycleObservers(
  options: LifecycleObserverOptions,
): InteractionLifecycleObservers {
  const { bus, revisions } = options;
  const lastAgentStatus = new Map<string, string>();

  const emit = (sessionId: string, type: 'session.changed' | 'agent.started' | 'agent.finished', payload: Record<string, unknown>): void => {
    try {
      bus.emit({
        sessionId,
        workspaceId: '',
        revision: revisions.get(sessionId)?.revision ?? 0,
        type,
        payload,
      });
    } catch {
      // Interaction observation must never influence session or agent lifecycle.
    }
  };

  return {
    onSession(session: any, change: 'created' | 'disposed'): void {
      const sessionId = session?.id;
      if (typeof sessionId !== 'string' || sessionId.length === 0) return;
      emit(sessionId, 'session.changed', { change });
    },

    onAgentStatus(payload: any): void {
      const agentId = payload?.agent?.id;
      const status = payload?.status;
      if (typeof agentId !== 'string' || agentId.length === 0 || typeof status !== 'string') return;
      if (lastAgentStatus.get(agentId) === status) return;
      lastAgentStatus.set(agentId, status);
      if (status === 'running') emit(agentId, 'agent.started', { status: 'running' });
      else if (status === 'idle') emit(agentId, 'agent.finished', { status: 'idle' });
    },

    onAgentDisposed(agent: any): void {
      const agentId = agent?.id;
      if (typeof agentId === 'string' && agentId.length > 0) lastAgentStatus.delete(agentId);
    },

    dispose(): void {
      lastAgentStatus.clear();
    },
  };
}
