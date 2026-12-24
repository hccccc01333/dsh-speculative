import type { InteractionEventBus } from './events.ts';
import type { InteractionRevisionManager } from './revision-manager.ts';

export interface ModelStreamObserverOptions {
  readonly bus: InteractionEventBus;
  readonly revisions: InteractionRevisionManager;
}

/**
 * Maps public agent/assistant-stream frames into the unified interaction bus.
 * Only start/end metadata is published; chunk text and tool arguments are not
 * copied onto the event bus. Errors are contained.
 */
export function createModelStreamObserver(
  options: ModelStreamObserverOptions,
): (payload: any) => void {
  const { bus, revisions } = options;
  return function observeModelStream(payload: any): void {
    const agentId = payload?.agent?.id;
    const frame = payload?.frame;
    if (typeof agentId !== 'string' || agentId.length === 0 || !frame || typeof frame !== 'object') return;
    if (frame.type !== 'start' && frame.type !== 'end') return;
    const latest = revisions.get(agentId)?.revision;
    const frameRevision = Number.isInteger(frame.revision) ? frame.revision : 0;
    const revision = typeof latest === 'number' ? latest : frameRevision;
    try {
      if (frame.type === 'start') {
        bus.emit({
          sessionId: agentId,
          workspaceId: '',
          revision,
          type: 'model.stream.started',
          payload: {
            attemptId: typeof frame.attemptId === 'string' ? frame.attemptId : null,
            frameRevision,
            turn: Number.isInteger(frame.turn) ? frame.turn : null,
            step: Number.isInteger(frame.step) ? frame.step : null,
          },
        });
      } else {
        bus.emit({
          sessionId: agentId,
          workspaceId: '',
          revision,
          type: 'model.stream.ended',
          payload: {
            attemptId: typeof frame.attemptId === 'string' ? frame.attemptId : null,
            frameRevision,
            outcome: typeof frame.outcome?.kind === 'string' ? frame.outcome.kind : 'unknown',
          },
        });
      }
    } catch {
      // Observation must never interfere with model streaming.
    }
  };
}
