export type SuggestionEvent = 'displayed' | 'clicked' | 'inserted' | 'edited' | 'submitted' | 'dismissed' | 'abandoned' | 'failed';

export const SUGGESTION_EVENT_WEIGHTS: Readonly<Record<SuggestionEvent, number>> = {
  displayed: 0,
  clicked: 0.05,
  inserted: 0.1,
  edited: 0,
  submitted: 1,
  dismissed: -0.8,
  abandoned: 0,
  failed: 0,
};

interface SuggestionState {
  readonly sessionId: string;
  readonly intentId: string;
  readonly first: SuggestionEvent;
  readonly seen: SuggestionEvent[];
  readonly weight: number;
  readonly settled: boolean;
  readonly updatedAt: number;
}

/**
 * Tracks suggestion events and settles preference once at the final effective
 * outcome. Click/insert are telemetry only: no stored positive preference is
 * awarded until an actual submission (or explicit dismissal). A failed insert
 * never counts as accepted.
 */
export class SuggestionFeedbackTracker {
  #now: () => number;
  #maxPending: number;
  #pending = new Map<string, SuggestionState>();
  #counters: Record<string, number> = { displayed: 0, clicked: 0, inserted: 0, edited: 0, submitted: 0, dismissed: 0, abandoned: 0, failed: 0, settled: 0, naturalHits: 0, rejectedInvalid: 0 };

  constructor({ now = () => Date.now(), maxPending = 512 }: { now?: () => number; maxPending?: number } = {}) {
    this.#now = now;
    this.#maxPending = Number.isInteger(maxPending) && maxPending > 0 ? maxPending : 512;
  }

  record(event: { sessionId: string; intentId: string; event: SuggestionEvent; natural?: boolean }): { recorded: boolean; weight: number; settled: boolean; first?: SuggestionEvent } {
    if (!event || typeof event.sessionId !== 'string' || event.sessionId.length === 0 || typeof event.intentId !== 'string' || event.intentId.length === 0 || !(event.event in SUGGESTION_EVENT_WEIGHTS)) {
      this.#counters.rejectedInvalid += 1;
      return { recorded: false, weight: 0, settled: false };
    }
    const key = `${event.sessionId}\u001f${event.intentId}`;
    const current = this.#pending.get(key);
    let state: SuggestionState;
    if (current) {
      state = { ...current, seen: [...new Set([...current.seen, event.event])], weight: SUGGESTION_EVENT_WEIGHTS[event.event], settled: current.settled, updatedAt: this.#now() };
    } else {
      if (this.#pending.size >= this.#maxPending) {
        // Bound pending telemetry: drop the oldest unfinished record and replace it with the new event.
        const oldest = this.#pending.keys().next().value;
        if (typeof oldest === 'string') this.#pending.delete(oldest);
      }
      state = { sessionId: event.sessionId, intentId: event.intentId, first: event.event, seen: [event.event], weight: SUGGESTION_EVENT_WEIGHTS[event.event], settled: false, updatedAt: this.#now() };
    }
    this.#counters[event.event] = (this.#counters[event.event] ?? 0) + 1;
    if (event.natural && event.event === 'submitted') this.#counters.naturalHits += 1;

    // Terminal outcomes settle once. An accepted insert followed by a later submitted is settled by the submitted weight only.
    const terminal: SuggestionEvent[] = ['submitted', 'dismissed'];
    const alreadySettled = state.settled;
    if (terminal.includes(event.event) && !alreadySettled) {
      state = { ...state, settled: true };
      this.#counters.settled += 1;
    } else if (terminal.includes(event.event) && alreadySettled) {
      this.#pending.set(key, state);
      return { recorded: true, weight: 0, settled: true, first: state.first };
    }
    // Failed/abandoned cleanup removes pending entry without any preference reward.
    if ((event.event === 'failed' || event.event === 'abandoned') && !state.settled) {
      this.#pending.delete(key);
      return { recorded: true, weight: 0, settled: false, first: state.first };
    }
    // "edited" is telemetry; if user then submits, caller should send submitted with edited outcome weight computed by caller.
    this.#pending.set(key, state);
    const effective = event.event === 'submitted'
      ? (state.seen.includes('edited') ? 0.5 : 1)
      : event.event === 'dismissed' ? -0.8 : 0;
    return { recorded: true, weight: effective, settled: state.settled, first: state.first };
  }

  /** Natural-language hit where the user typed the predicted need without clicking a suggestion. */
  naturalHit(sessionId: string, intentId: string): { recorded: boolean; weight: number } {
    const inserted = this.#pending.get(`${sessionId}\u001f${intentId}`)?.seen.includes('inserted');
    const result = this.record({ sessionId, intentId, event: 'submitted', natural: !inserted });
    return { recorded: result.recorded, weight: result.weight };
  }

  clearSession(sessionId: string): void {
    for (const key of [...this.#pending.keys()]) if (key.startsWith(`${sessionId}\u001f`)) this.#pending.delete(key);
  }
  clearAll(): void { this.#pending.clear(); }
  stats() { return { ...this.#counters, pending: this.#pending.size, maxPending: this.#maxPending }; }
}
