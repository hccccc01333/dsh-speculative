export const INTERACTION_EVENTS = [
  'draft.changed',
  'draft.composition.started',
  'draft.composition.ended',
  'draft.submitted',
  'draft.cancelled',
  'session.changed',
  'workspace.changed',
  'agent.started',
  'agent.finished',
  'tool.started',
  'tool.finished',
  'model.stream.started',
  'model.stream.ended',
  'task.graph.updated',
] as const;

export type InteractionEvent = (typeof INTERACTION_EVENTS)[number];

export interface EventEnvelope<T = unknown> {
  readonly eventId: string;
  readonly sessionId: string;
  readonly workspaceId: string;
  readonly revision: number;
  readonly timestamp: number;
  readonly type: InteractionEvent;
  readonly payload: T;
}

export interface EmitInteractionInput<T = unknown> {
  readonly sessionId: string;
  readonly workspaceId?: string;
  readonly revision: number;
  readonly type: InteractionEvent;
  readonly payload: T;
}

export interface InteractionEventBusOptions {
  readonly maxEvents?: number;
  readonly maxPerSession?: number;
  readonly now?: () => number;
}

/**
 * Bounded in-memory event bus for versioned interaction events.
 * It never persists payloads; draft payloads may contain unsent text and must
 * stay local to the Host process unless a subscriber explicitly handles them.
 */
export class InteractionEventBus {
  #events: EventEnvelope[] = [];
  #listeners = new Set<(event: EventEnvelope) => void>();
  #sequence = 0;
  #maxEvents: number;
  #maxPerSession: number;
  #now: () => number;

  constructor(options: InteractionEventBusOptions = {}) {
    const maxEvents = options.maxEvents ?? 512;
    const maxPerSession = options.maxPerSession ?? 128;
    this.#maxEvents = Number.isInteger(maxEvents) && maxEvents > 0 ? maxEvents : 512;
    this.#maxPerSession = Number.isInteger(maxPerSession) && maxPerSession > 0 ? maxPerSession : 128;
    this.#now = typeof options.now === 'function' ? options.now : () => Date.now();
  }

  emit<T = unknown>(input: EmitInteractionInput<T>): EventEnvelope<T> {
    if (!INTERACTION_EVENTS.includes(input.type)) throw new TypeError(`unknown interaction event: ${String(input.type)}`);
    if (typeof input.sessionId !== 'string' || input.sessionId.length === 0) {
      throw new TypeError('interaction event requires a non-empty sessionId');
    }
    if (!Number.isInteger(input.revision) || input.revision < 0) {
      throw new TypeError('interaction event requires a non-negative integer revision');
    }

    const event: EventEnvelope<T> = Object.freeze({
      eventId: `evt-${++this.#sequence}`,
      sessionId: input.sessionId,
      workspaceId: typeof input.workspaceId === 'string' ? input.workspaceId : '',
      revision: input.revision,
      timestamp: this.#now(),
      type: input.type,
      payload: input.payload,
    });
    this.#events.push(event);
    this.#trim(input.sessionId);
    for (const listener of [...this.#listeners]) {
      try {
        listener(event);
      } catch {
        // Observation listeners must never break the producer or other listeners.
      }
    }
    return event;
  }

  #trim(sessionId: string): void {
    while (this.#events.length > this.#maxEvents) this.#events.shift();
    while (this.#events.filter((event) => event.sessionId === sessionId).length > this.#maxPerSession) {
      const index = this.#events.findIndex((event) => event.sessionId === sessionId);
      if (index < 0) break;
      this.#events.splice(index, 1);
    }
  }

  subscribe(listener: (event: EventEnvelope) => void): () => void {
    if (typeof listener !== 'function') throw new TypeError('listener must be a function');
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  events(sessionId?: string): readonly EventEnvelope[] {
    if (typeof sessionId === 'string') {
      return this.#events.filter((event) => event.sessionId === sessionId);
    }
    return [...this.#events];
  }

  count(sessionId?: string): number {
    return typeof sessionId === 'string'
      ? this.#events.filter((event) => event.sessionId === sessionId).length
      : this.#events.length;
  }

  clear(sessionId?: string): void {
    if (typeof sessionId === 'string') {
      this.#events = this.#events.filter((event) => event.sessionId !== sessionId);
    } else {
      this.#events = [];
    }
  }

  size(): number {
    return new Set(this.#events.map((event) => event.sessionId)).size;
  }
}
