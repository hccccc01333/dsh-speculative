export interface IdlePreparerOptions {
  readonly delayMs?: number;
  readonly cooldownMs?: number;
  readonly onIdle: (sessionId: string, signal: AbortSignal) => void | Promise<void>;
  readonly setTimer?: (fn: () => void, ms: number) => any;
  readonly clearTimer?: (timer: any) => void;
  readonly now?: () => number;
}

interface IdleState {
  controller?: AbortController;
  timer: any;
  scheduledAt: number;
  lastFiredAt: number;
  firedForCurrentIdle: boolean;
}

/**
 * Product-level low-cost idle preparation gate. It only wakes after an agent
 * running→idle event has been stable for delayMs, with no newer draft/user
 * activity. Any new typing, submitted draft, tool start, model start, session
 * disposal or switch cancels the pending timer. At most one callback per idle
 * period and one per cooldown; callback failures are swallowed.
 */
export function createIdlePreparer(options: IdlePreparerOptions) {
  if (typeof options?.onIdle !== 'function') throw new TypeError('onIdle required');
  const delayMs = Number.isFinite(options.delayMs) && options.delayMs! > 0 ? options.delayMs! : 1500;
  const cooldownMs = Number.isFinite(options.cooldownMs) && options.cooldownMs! >= 0 ? options.cooldownMs! : 5000;
  const setTimer = typeof options.setTimer === 'function' ? options.setTimer : (fn: () => void, ms: number) => setTimeout(fn, ms);
  const clearTimer = typeof options.clearTimer === 'function' ? options.clearTimer : (timer: any) => clearTimeout(timer);
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const sessions = new Map<string, IdleState>();
  let disposed = false;
  let scheduled = 0, fired = 0, cancelled = 0, errors = 0, busy = 0;

  const clearPending = (sessionId: string, countCancelled = true): void => {
    const state = sessions.get(sessionId);
    if (!state) return;
    state.controller?.abort();
    state.controller = undefined;
    if (state.timer !== null) {
      try { clearTimer(state.timer); } catch { /* timer best-effort */ }
      state.timer = null;
      if (countCancelled) cancelled += 1;
    }
    state.firedForCurrentIdle = false;
  };

  const stateOf = (sessionId: string): IdleState => {
    let state = sessions.get(sessionId);
    if (!state) {
      if (sessions.size >= 128) {
        const oldest = sessions.keys().next().value!;
        clearPending(oldest);
        sessions.delete(oldest);
      }
      state = { timer: null, scheduledAt: 0, lastFiredAt: -Infinity, firedForCurrentIdle: false };
      sessions.set(sessionId, state);
    }
    return state;
  };

  const cancel = (sessionId: string): void => { clearPending(sessionId, true); };

  const notify = (event: any): void => {
    if (disposed || !event || typeof event.sessionId !== 'string' || event.sessionId.length === 0) return;
    const sessionId = event.sessionId;
    const type = event.type;
    if (type === 'agent.finished') {
      const state = stateOf(sessionId);
      if (state.firedForCurrentIdle) return;
      clearPending(sessionId, false);
      if (now() - state.lastFiredAt < cooldownMs) return;
      scheduled += 1;
      state.scheduledAt = now();
      state.timer = setTimer(() => {
        state.timer = null;
        if (disposed || state.firedForCurrentIdle) return;
        if (now() - state.scheduledAt + 1 < delayMs) return;
        state.firedForCurrentIdle = true;
        state.lastFiredAt = now();
        fired += 1;
        busy += 1;
        const controller = state.controller = new AbortController();
        Promise.resolve()
          .then(() => controller.signal.aborted ? undefined : options.onIdle(sessionId, controller.signal))
          .catch(() => { errors += 1; })
          .finally(() => {
            if (state.controller === controller) state.controller = undefined;
            busy -= 1;
          });
      }, delayMs);
      return;
    }
    if (type === 'draft.changed') {
      const payload = event.payload ?? {};
      const hasText = typeof payload.text === 'string' ? payload.text.trim().length > 0 : false;
      const chars = typeof payload.chars === 'number' && payload.chars > 0;
      if (hasText || chars) clearPending(sessionId, true);
      return;
    }
    if (['draft.submitted', 'agent.started', 'tool.started', 'model.stream.started', 'session.changed', 'workspace.changed'].includes(type)) {
      clearPending(sessionId, true);
    }
  };

  return {
    notify,
    cancel,
    clear(sessionId: string) { cancel(sessionId); sessions.delete(sessionId); },
    clearAll() { for (const id of sessions.keys()) cancel(id); sessions.clear(); },
    dispose(): void {
      disposed = true;
      for (const id of [...sessions.keys()]) clearPending(id, false);
      sessions.clear();
    },
    stats() { return { scheduled, fired, cancelled, errors, busy, trackedSessions: sessions.size }; },
  };
}
