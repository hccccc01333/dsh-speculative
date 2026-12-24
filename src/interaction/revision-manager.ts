import { InteractionEventBus } from './events.ts';
import type { EventEnvelope } from './events.ts';
import { parseIncrementalIntent } from './intent-parser.ts';
import type { ParsedIntent } from './intent-parser.ts';

export interface DraftObservation {
  readonly sessionId: string;
  readonly workspaceId?: string;
  readonly revision: number;
  /** Normalized Host phase: "plain" or another busy value. */
  readonly phase?: string;
  /** Optional Client phase before normalization: plain | adjudicating | claimed | submitting | sending. */
  readonly rawPhase?: string | null;
  readonly text?: string;
}

export interface DraftChangedPayload {
  readonly phase: string;
  readonly rawPhase: string | null;
  readonly text: string;
  readonly chars: number;
  readonly intent: ParsedIntent;
}

export interface DraftCancelledPayload {
  readonly reason: 'empty-draft';
}

export interface DraftSubmittedPayload {
  readonly rawPhase: string;
  readonly chars: number;
  readonly intent: ParsedIntent;
}

interface SessionState {
  revision: number;
  phase: string;
  rawPhase: string | null;
  text: string;
  intent: ParsedIntent;
}

export interface InteractionRevisionManagerOptions {
  readonly bus: InteractionEventBus;
  readonly maxSessions?: number;
  readonly slotHints?: Readonly<Record<string, readonly string[]>>;
}

/**
 * Version manager for draft observations. It ignores stale revisions, emits
 * memory-only typed envelopes for each effective draft change, derives the
 * incremental intent for that revision, and clears session event state on
 * disposal or eviction. It never writes draft text to logs or storage.
 */
export class InteractionRevisionManager {
  #bus: InteractionEventBus;
  #sessions = new Map<string, SessionState>();
  #maxSessions: number;
  #slotHints: Readonly<Record<string, readonly string[]>>;

  constructor(options: InteractionRevisionManagerOptions) {
    if (!(options?.bus instanceof InteractionEventBus)) throw new TypeError('bus must be an InteractionEventBus');
    this.#bus = options.bus;
    const maxSessions = options.maxSessions ?? 64;
    this.#maxSessions = Number.isInteger(maxSessions) && maxSessions > 0 ? maxSessions : 64;
    this.#slotHints = options.slotHints && typeof options.slotHints === 'object' ? options.slotHints : {};
  }

  observe(observation: DraftObservation): EventEnvelope[] {
    if (typeof observation?.sessionId !== 'string' || observation.sessionId.length === 0) return [];
    const sessionId = observation.sessionId;
    const revision = Number.isInteger(observation.revision) && observation.revision >= 0 ? observation.revision : 0;
    const phase = typeof observation.phase === 'string' && observation.phase.length > 0 ? observation.phase : 'plain';
    const rawPhase = typeof observation.rawPhase === 'string' && observation.rawPhase.length > 0
      ? observation.rawPhase
      : null;
    const text = typeof observation.text === 'string' ? observation.text : '';
    const previous = this.#sessions.get(sessionId);

    if (previous && revision < previous.revision) return [];
    if (
      previous &&
      revision === previous.revision &&
      phase === previous.phase &&
      rawPhase === previous.rawPhase &&
      text === previous.text
    ) {
      return [];
    }

    if (!previous && this.#sessions.size >= this.#maxSessions) {
      const oldest = this.#sessions.keys().next().value;
      if (typeof oldest === 'string') {
        this.#sessions.delete(oldest);
        this.#bus.clear(oldest);
      }
    }

    const intent = parseIncrementalIntent(text, { slotHints: this.#slotHints });
    const emitted: EventEnvelope[] = [];
    emitted.push(
      this.#bus.emit<DraftChangedPayload>({
        sessionId,
        workspaceId: typeof observation.workspaceId === 'string' ? observation.workspaceId : '',
        revision,
        type: 'draft.changed',
        payload: {
          phase,
          rawPhase,
          text,
          chars: text.length,
          intent,
        },
      }),
    );

    if (previous && previous.text.trim().length > 0 && phase === 'plain' && text.trim().length === 0) {
      emitted.push(
        this.#bus.emit<DraftCancelledPayload>({
          sessionId,
          workspaceId: typeof observation.workspaceId === 'string' ? observation.workspaceId : '',
          revision,
          type: 'draft.cancelled',
          payload: { reason: 'empty-draft' },
        }),
      );
    }

    if (
      previous &&
      previous.phase === 'plain' &&
      (rawPhase === 'submitting' || rawPhase === 'sending') &&
      !(previous.rawPhase === rawPhase)
    ) {
      const submittedText = text.trim().length > 0 ? text : previous.text;
      const submittedIntent = submittedText === text ? intent : previous.intent;
      emitted.push(
        this.#bus.emit<DraftSubmittedPayload>({
          sessionId,
          workspaceId: typeof observation.workspaceId === 'string' ? observation.workspaceId : '',
          revision,
          type: 'draft.submitted',
          payload: { rawPhase, chars: submittedText.length, intent: submittedIntent },
        }),
      );
    }

    this.#sessions.delete(sessionId);
    this.#sessions.set(sessionId, { revision, phase, rawPhase, text, intent });
    return emitted;
  }

  get(sessionId: string): Readonly<{ revision: number; phase: string; rawPhase: string | null; chars: number; intent: ParsedIntent }> | null {
    const state = this.#sessions.get(sessionId);
    if (!state) return null;
    return {
      revision: state.revision,
      phase: state.phase,
      rawPhase: state.rawPhase,
      chars: state.text.length,
      intent: state.intent,
    };
  }

  clear(sessionId: string): void {
    this.#sessions.delete(sessionId);
    this.#bus.clear(sessionId);
  }

  size(): number {
    return this.#sessions.size;
  }
}
