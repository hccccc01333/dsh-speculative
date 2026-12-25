window.__ModuleLoader__.load({
  id: '@local/dsh-speculative',
  factory(require) {
    const React = require('react');

    const DEBOUNCE_MS = 350;
    const MAX_WAIT_MS = 900;
    const MIN_CHARS = 4;
    const MAX_TEXT = 8192;
    const ROUTE = '/api/speculative/draft';
    const STATS_ROUTE = '/api/speculative/stats';
    const STATS_POLL_MS = 5000;
    const PREFETCH_KEYS = ['prefetch', 'sequencePrefetch', 'streamPrefetch'];
    const COLORS = {
      text: 'var(--dsw-alias-label-primary, inherit)',
      muted: 'var(--dsw-alias-label-secondary, inherit)',
      border: 'var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.25))',
      surface: 'var(--dsw-alias-bg-layer-1, transparent)',
      accent: 'var(--dsw-alias-brand-primary, inherit)',
    };
    const instanceId = Math.random().toString(36).slice(2) + Date.now().toString(36);
    const instanceStartedAt = Date.now();
    const turnTailSubscribers = new Map();

    function registerTurnTail(sessionId, turnNumber, notify) {
      if (typeof sessionId !== 'string' || !sessionId || !Number.isInteger(turnNumber)) return () => {};
      let map = turnTailSubscribers.get(sessionId);
      if (!map) { map = new Map(); turnTailSubscribers.set(sessionId, map); }
      map.set(turnNumber, notify);
      for (const fn of map.values()) fn((value) => value + 1);
      return () => {
        const current = turnTailSubscribers.get(sessionId);
        if (!current || current.get(turnNumber) !== notify) return;
        current.delete(turnNumber);
        if (current.size === 0) turnTailSubscribers.delete(sessionId);
        else for (const fn of current.values()) fn((value) => value + 1);
      };
    }

    function isLatestTurnTail(sessionId, turnNumber) {
      const map = turnTailSubscribers.get(sessionId);
      if (!map || map.size === 0 || !Number.isInteger(turnNumber)) return true;
      let max = -Infinity;
      for (const key of map.keys()) if (key > max) max = key;
      return turnNumber >= max;
    }

    function countOf(value) {
      return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
    }

    function summarizeStats(data) {
      if (data === null || typeof data !== 'object') return null;
      const reuse = data.reuse !== null && typeof data.reuse === 'object' ? data.reuse : {};
      const gitReuse = data.gitReuse !== null && typeof data.gitReuse === 'object' ? data.gitReuse : {};
      const hits = countOf(reuse.exactHits) + countOf(reuse.rangeHits) + countOf(gitReuse.exactHits);
      let prefetched = 0;
      for (const key of PREFETCH_KEYS) {
        const bucket = data[key];
        if (bucket !== null && typeof bucket === 'object') prefetched += countOf(bucket.stored);
      }
      if (data.gitPrefetch !== null && typeof data.gitPrefetch === 'object') {
        prefetched += countOf(data.gitPrefetch.ok);
      }
      const ready = countOf(data.planning && typeof data.planning === 'object' ? data.planning.ready : 0);
      return hits + prefetched + ready > 0 ? { hits, prefetched, ready } : null;
    }

    function DraftProbe(props) {
      const { useInput, sessionId } = props;
      const draft = useInput((state) => state.draft);
      const revision = useInput((state) => state.draftRev);
      const phase = useInput((state) => state.phase);
      const lastSent = React.useRef(null);
      const burstStart = React.useRef(null);

      React.useEffect(() => {
        const text = typeof draft === 'string' ? draft : '';
        const trimmed = text.trim();
        const active = phase === 'plain';
        const eligible = active && trimmed.length >= MIN_CHARS;
        const payload = {
          sessionId,
          instanceId,
          revision: Number.isInteger(revision) ? revision : 0,
          instanceStartedAt,
          phase: active ? 'plain' : 'busy',
          rawPhase: typeof phase === 'string' ? phase : 'plain',
          text: eligible ? text.slice(0, MAX_TEXT) : '',
        };
        const signature = JSON.stringify(payload);
        if (lastSent.current === signature) {
          if (!eligible) burstStart.current = null;
          return undefined;
        }

        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        let delay = eligible ? DEBOUNCE_MS : 0;
        if (eligible) {
          if (burstStart.current === null || typeof burstStart.current !== 'number') burstStart.current = Date.now();
          const remaining = burstStart.current + MAX_WAIT_MS - Date.now();
          delay = Math.max(0, Math.min(DEBOUNCE_MS, remaining));
        } else {
          burstStart.current = null;
        }
        const timer = setTimeout(() => {
          lastSent.current = signature;
          burstStart.current = null;
          fetch(ROUTE, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: signature,
            ...(controller ? { signal: controller.signal } : {}),
          }).then(
            (response) => {
              if (!response.ok && lastSent.current === signature) lastSent.current = null;
            },
            () => {
              if (lastSent.current === signature) lastSent.current = null;
            },
          );
        }, delay);
        return () => {
          clearTimeout(timer);
          if (controller) controller.abort();
        };
      }, [sessionId, draft, revision, phase]);

      return null;
    }

    function useStatsPoll() {
      const [stats, setStats] = React.useState(null);
      React.useEffect(() => {
        let disposed = false;
        let timer = null;
        let controller = null;

        const refresh = () => {
          if (disposed) return;
          if (controller) controller.abort();
          const current = typeof AbortController === 'function' ? new AbortController() : null;
          controller = current;

          let request;
          try {
            request = fetch(STATS_ROUTE, {
              credentials: 'same-origin',
              headers: { accept: 'application/json' },
              ...(current ? { signal: current.signal } : {}),
            });
          } catch {
            return;
          }

          Promise.resolve(request)
            .then((response) => {
              if (!response || !response.ok) return undefined;
              return response.json();
            })
            .then((data) => {
              if (disposed || controller !== current || data === undefined) return;
              setStats(data);
            })
            .catch(() => {});
        };

        const schedule = () => {
          if (disposed) return;
          if (timer !== null) clearTimeout(timer);
          timer = setTimeout(() => {
            timer = null;
            tick();
          }, STATS_POLL_MS);
        };

        function tick() {
          if (disposed) return;
          refresh();
          schedule();
        }

        const onVisibilityChange = () => {
          if (typeof document !== 'undefined' && document.visibilityState === 'visible') tick();
        };

        tick();
        if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
          document.addEventListener('visibilitychange', onVisibilityChange);
        }

        return () => {
          disposed = true;
          if (timer !== null) clearTimeout(timer);
          if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
            document.removeEventListener('visibilitychange', onVisibilityChange);
          }
          if (controller) controller.abort();
        };
      }, []);

      return stats;
    }

    function objectOf(value) {
      return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {};
    }

    function numberText(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return '0';
      return Number.isInteger(value) ? String(value) : value.toFixed(3);
    }

    function postSuggestionEvent(sessionId, intentId, event) {
      if (typeof fetch !== 'function' || typeof sessionId !== 'string' || !sessionId || typeof intentId !== 'string' || !intentId) return;
      try {
        fetch('/api/speculative/intent-feedback', {
          method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId, intentId, event }),
        }).catch(() => {});
      } catch {
        // Feedback telemetry must never interfere with the composer.
      }
    }

    function SpeculativeStatus(props) {
      const rawStats = useStatsPoll();
      const summary = summarizeStats(rawStats);
      const [dismissed, setDismissed] = React.useState(false);
      const sessionId = props && typeof props.sessionId === 'string' ? props.sessionId : '';
      const turnNumber = props && props.turn && Number.isInteger(props.turn.turn) ? props.turn.turn : null;
      const [, forceTurnTailRender] = React.useState(0);
      const [intentState, setIntentState] = React.useState({ sessionId: '', predictions: [], plans: [], revision: -1 });
      const insertionRef = React.useRef(null);
      let draftText = '';
      let inputPhase = 'plain';
      try {
        if (props && typeof props.useInput === 'function') {
          draftText = props.useInput((state) => state.draft) || '';
          inputPhase = props.useInput((state) => state.phase) || 'plain';
        }
      } catch {
        draftText = '';
      }
      // Never read another session's state, even before the effect clears it.
      const currentIntentState = intentState && intentState.sessionId === sessionId ? intentState : { sessionId, predictions: [], plans: [], revision: -1 };
      const latest = Array.isArray(currentIntentState.predictions) ? currentIntentState.predictions : [];
      const recordedCount = rawStats && rawStats.nextIntent && rawStats.nextIntent.sessions && typeof rawStats.nextIntent.sessions.recorded === 'number' ? rawStats.nextIntent.sessions.recorded : 0;
      const latestTurn = isLatestTurnTail(sessionId, turnNumber);
      React.useEffect(() => registerTurnTail(sessionId, turnNumber, forceTurnTailRender), [sessionId, turnNumber]);
      React.useEffect(() => { setDismissed(false); }, [sessionId, turnNumber]);
      React.useEffect(() => {
        setIntentState({ sessionId, predictions: [], plans: [], revision: -1 });
        insertionRef.current = null;
        if (!sessionId || typeof fetch !== 'function') return undefined;
        let active = true;
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        const url = `/api/speculative/next-intents?sessionId=${encodeURIComponent(sessionId)}`;
        fetch(url, { credentials: 'same-origin', headers: { accept: 'application/json' }, ...(controller ? { signal: controller.signal } : {}) })
          .then((response) => (response && response.ok ? response.json() : null))
          .then((data) => {
            if (!active || !data || data.sessionId !== sessionId) return;
            setIntentState((current) => {
              if (!current || current.sessionId !== sessionId) return current;
              const incomingRevision = Number.isInteger(data.revision) ? data.revision : -1;
              if (Number.isInteger(current.revision) && incomingRevision < current.revision) return current;
              return { sessionId, predictions: Array.isArray(data.predictions) ? data.predictions : [], plans: Array.isArray(data.plans) ? data.plans : [], revision: incomingRevision, expiresAt: data.expiresAt };
            });
          }).catch(() => {});
        return () => { active = false; if (controller) controller.abort(); };
      }, [sessionId, recordedCount]);
      React.useEffect(() => {
        const pending = insertionRef.current;
        if (!pending || pending.sessionId !== sessionId) return;
        const trimmed = String(draftText || '').trim();
        if (inputPhase === 'submitting' || inputPhase === 'sending') {
          postSuggestionEvent(sessionId, pending.intentId, 'submitted');
          insertionRef.current = null;
        } else if (trimmed.length === 0) {
          postSuggestionEvent(sessionId, pending.intentId, 'abandoned');
          insertionRef.current = null;
        } else if (trimmed !== pending.text && !pending.edited) {
          pending.edited = true;
          postSuggestionEvent(sessionId, pending.intentId, 'edited');
        }
      }, [sessionId, draftText, inputPhase]);
      const suggestions = rawStats && rawStats.nextIntent && rawStats.nextIntent.proactiveHints === true && !dismissed && latestTurn && inputPhase === 'plain' && String(draftText || '').trim().length === 0
        ? latest.filter((item) => item && typeof item.description === 'string' && Number(item.confidence) >= 0.6).slice(0, 3)
        : [];
      React.useEffect(() => {
        for (const item of suggestions) postSuggestionEvent(sessionId, String(item.id || ''), 'displayed');
      }, [sessionId, suggestions.map((item) => item.id).join('|')]);
      const statusParts = [];
      if (summary) {
        if (summary.hits > 0) statusParts.push(`Reused ${summary.hits} result${summary.hits === 1 ? '' : 's'}`);
        if (summary.ready > 0) statusParts.push(`Prepared ${summary.ready} resource${summary.ready === 1 ? '' : 's'}`);
        else if (summary.prefetched > 0 && summary.hits === 0) statusParts.push('Preparing resources');
      }
      if (suggestions.length === 0) return null;
      return React.createElement(
        'section',
        { role: 'group', 'aria-label': 'Next-step suggestions', style: { display: 'flex', flexDirection: 'column', gap: '10px', padding: '12px 14px', borderRadius: '16px', border: `1px solid ${COLORS.border}`, background: COLORS.surface, boxShadow: '0 6px 20px rgba(15, 23, 42, 0.08)', pointerEvents: 'auto', width: '100%', boxSizing: 'border-box' } },
        React.createElement(
          'div',
          { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', minHeight: '24px' } },
          React.createElement('div', { style: { display: 'inline-flex', alignItems: 'center', gap: '7px', fontSize: '12px', fontWeight: 600, color: COLORS.text, letterSpacing: '0.01em' } },
            React.createElement('span', { style: { color: COLORS.accent, fontSize: '14px', lineHeight: 1 } }, '✦'),
            'Next steps',
          ),
          React.createElement('div', { style: { display: 'inline-flex', alignItems: 'center', gap: '8px' } },
            statusParts.length > 0 ? React.createElement('span', { role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true', style: { display: 'inline-flex', alignItems: 'center', gap: '5px', color: COLORS.muted, fontSize: '11px', lineHeight: 1.4, whiteSpace: 'nowrap' } },
              React.createElement('span', { style: { width: '5px', height: '5px', borderRadius: '50%', background: COLORS.accent, display: 'inline-block' } }),
              statusParts.join(' · '),
            ) : null,
            React.createElement('button', {
              key: 'dismiss', type: 'button', title: 'Hide suggestions for now', 'aria-label': 'Dismiss suggestions',
              onClick: () => {
                if (suggestions[0]) postSuggestionEvent(sessionId, String(suggestions[0].id || ''), 'dismissed');
                insertionRef.current = null;
                setDismissed(true);
              },
              style: { width: '24px', height: '24px', padding: 0, borderRadius: '7px', border: 'none', background: 'transparent', color: COLORS.muted, cursor: 'pointer', fontSize: '16px', lineHeight: '22px' },
            }, '×'),
          ),
        ),
        React.createElement(
          'div',
          { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '8px' } },
          suggestions.map((item, index) => {
            const plan = (Array.isArray(currentIntentState.plans) ? currentIntentState.plans : []).find((candidate) => candidate && candidate.intentId === item.id);
            const planTasks = plan && Array.isArray(plan.tasks) ? plan.tasks : [];
            const readyCount = planTasks.filter((task) => task && task.status === 'ready').length;
            let progressLabel = '';
            if (plan) {
              if (planTasks.length > 0) {
                if (readyCount === planTasks.length && plan.status === 'ready') progressLabel = `Prepared ${readyCount}/${planTasks.length}`;
                else if (plan.status === 'preparing' || readyCount > 0) progressLabel = `Preparing ${readyCount}/${planTasks.length}`;
              } else if (plan.status === 'ready') progressLabel = 'Context ready';
            }
            const ready = progressLabel === 'Context ready' || progressLabel.startsWith('Prepared');
            return React.createElement('button', {
              key: item.id || `suggestion-${index}`,
              type: 'button',
              title: `Source: ${Array.isArray(item.source) ? item.source.join(', ') : 'local'}${plan ? ` · plan ${plan.status}` : ''}`,
              onClick: () => {
                const intentId = String(item.id || '');
                postSuggestionEvent(sessionId, intentId, 'clicked');
                let inserted = false;
                try {
                  if (props && props.inputActions && typeof props.inputActions.setDraft === 'function') {
                    props.inputActions.setDraft(item.description);
                    inserted = true;
                  }
                } catch {
                  inserted = false;
                }
                if (inserted) {
                  postSuggestionEvent(sessionId, intentId, 'inserted');
                  insertionRef.current = { sessionId, intentId, text: item.description, edited: false };
                } else {
                  postSuggestionEvent(sessionId, intentId, 'failed');
                }
              },
              style: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', justifyContent: 'center', gap: '3px', width: '100%', minHeight: '56px', padding: '9px 11px', borderRadius: '10px', border: `1px solid ${COLORS.border}`, background: COLORS.surface, color: COLORS.text, cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit', boxSizing: 'border-box' },
            },
            React.createElement('span', { style: { fontSize: '13px', fontWeight: 500, color: COLORS.text, lineHeight: 1.35 } }, item.description),
            progressLabel ? React.createElement('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '11px', color: ready ? COLORS.accent : COLORS.muted, lineHeight: 1.3 } }, progressLabel) : null);
          }),
        ),
      );
    }

    function tableBlock(title, headers, rows, key) {
      return React.createElement(
        'div',
        { key, style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
        React.createElement(
          'h3',
          { style: { margin: 0, fontSize: '14px', fontWeight: 600, color: COLORS.text } },
          title,
        ),
        React.createElement(
          'div',
          {
            style: {
              overflowX: 'auto',
              border: `1px solid ${COLORS.border}`,
              borderRadius: '8px',
              background: COLORS.surface,
            },
          },
          React.createElement(
            'table',
            { style: { borderCollapse: 'collapse', width: '100%', fontSize: '12px' } },
            React.createElement(
              'thead',
              null,
              React.createElement(
                'tr',
                null,
                headers.map((header) =>
                  React.createElement(
                    'th',
                    {
                      key: header,
                      scope: 'col',
                      style: {
                        padding: '8px 10px',
                        textAlign: 'left',
                        fontWeight: 600,
                        color: COLORS.muted,
                        borderBottom: `1px solid ${COLORS.border}`,
                        whiteSpace: 'nowrap',
                      },
                    },
                    header,
                  ),
                ),
              ),
            ),
            React.createElement(
              'tbody',
              null,
              rows.map((row, index) =>
                React.createElement(
                  'tr',
                  { key: `${title}-${row[0]}-${index}` },
                  row.map((cell, cellIndex) =>
                    React.createElement(
                      'td',
                      {
                        key: cellIndex,
                        style: {
                          padding: '6px 10px',
                          borderBottom: `1px solid ${COLORS.border}`,
                          fontVariantNumeric: 'tabular-nums',
                          whiteSpace: 'nowrap',
                          color: cellIndex === 0 ? COLORS.text : COLORS.muted,
                        },
                      },
                      typeof cell === 'number' ? numberText(cell) : String(cell),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      );
    }

    function metricCard(label, value, key) {
      return React.createElement(
        'div',
        {
          key,
          style: {
            padding: '12px 14px',
            border: `1px solid ${COLORS.border}`,
            borderRadius: '8px',
            background: COLORS.surface,
            display: 'flex',
            flexDirection: 'column',
            gap: '2px',
          },
        },
        React.createElement('span', { style: { fontSize: '12px', color: COLORS.muted } }, label),
        React.createElement(
          'span',
          { style: { fontSize: '22px', fontWeight: 600, fontVariantNumeric: 'tabular-nums', color: COLORS.text } },
          numberText(value),
        ),
      );
    }

    function prefetchRow(name, bucket, isGit) {
      const data = objectOf(bucket);
      return [
        name,
        countOf(data.scheduled),
        isGit ? countOf(data.ok) : countOf(data.stored),
        countOf(data.skipped),
        countOf(data.filtered),
        countOf(data.stale),
        countOf(data.failed),
        countOf(data.cancelled),
        countOf(data.error),
        countOf(data.active),
      ];
    }

    function SettingsPrototype(props) {
      const saved = props && props.savedSettings && typeof props.savedSettings === 'object' ? props.savedSettings : {};
      const [mode, setMode] = React.useState(saved.mode || 'balanced');
      const [concurrency, setConcurrency] = React.useState(saved.backgroundConcurrency || 2);
      const [network, setNetwork] = React.useState(saved.allowNetworkPrediction === true);
      const [extraModel, setExtraModel] = React.useState(saved.allowExtraModelPrediction === true);
      const [localLearning, setLocalLearning] = React.useState(saved.localLearning !== false);
      const [proactiveHints, setProactiveHints] = React.useState(saved.proactiveHints === true);
      const [status, setStatus] = React.useState('');
      const current = props && typeof props.settings === 'object' && props.settings !== null ? props.settings : {};
      const config = {
        prototypeOnly: true,
        note: 'Preview settings only; this does not modify DSH configuration.',
        mode,
        backgroundConcurrency: concurrency,
        allowNetworkPrediction: network,
        allowExtraModelPrediction: extraModel,
        localLearning,
        proactiveHints,
        currentHostSettings: current,
      };
      const json = JSON.stringify(config, null, 2);
      const copy = () => {
        try {
          if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            navigator.clipboard.writeText(json).then(() => setStatus('Copied JSON'), () => setStatus('Copy unavailable'));
          } else {
            setStatus('Copy unavailable');
          }
        } catch {
          setStatus('Copy unavailable');
        }
      };
      const save = () => {
        try {
          fetch('/api/speculative/settings', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              mode,
              backgroundConcurrency: concurrency,
              allowNetworkPrediction: network,
              allowExtraModelPrediction: extraModel,
              localLearning,
              proactiveHints,
            }),
          }).then((response) => response.json()).then((result) => setStatus(result.persisted ? 'Saved to dashboard settings' : 'Saved in memory'))
            .catch(() => setStatus('Save unavailable'));
        } catch {
          setStatus('Save unavailable');
        }
      };
      const clearLearning = () => {
        try {
          fetch('/api/speculative/privacy/clear', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
            .then((response) => response.json())
            .then((result) => setStatus(result.cleared ? 'Learned preferences cleared' : 'Nothing to clear'))
            .catch(() => setStatus('Clear unavailable'));
        } catch {
          setStatus('Clear unavailable');
        }
      };
      const option = (label, active, onClick, key) =>
        React.createElement(
          'button',
          {
            key,
            type: 'button',
            onClick,
            'aria-pressed': active,
            style: {
              padding: '4px 10px',
              borderRadius: '6px',
              border: `1px solid ${active ? COLORS.accent : COLORS.border}`,
              background: active ? COLORS.surface : 'transparent',
              color: active ? COLORS.accent : COLORS.text,
              cursor: 'pointer',
              fontSize: '12px',
            },
          },
          label,
        );
      return React.createElement(
        'section',
        { 'aria-label': 'Speculative settings prototype', style: { border: `1px solid ${COLORS.border}`, borderRadius: '8px', padding: '14px', display: 'flex', flexDirection: 'column', gap: '10px' } },
        React.createElement('h3', { style: { margin: 0, fontSize: '14px', fontWeight: 600 } }, 'Settings prototype'),
        React.createElement('div', { style: { color: COLORS.muted, fontSize: '12px' } }, 'Plugin-local preferences only. Host DSH configuration is not overwritten.'),
        React.createElement(
          'div',
          { style: { display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' } },
          React.createElement('span', null, 'Mode'),
          option('Conservative', mode === 'conservative', () => { setMode('conservative'); setProactiveHints(false); }, 'conservative'),
          option('Balanced', mode === 'balanced', () => { setMode('balanced'); setProactiveHints(false); }, 'balanced'),
          option('Aggressive', mode === 'aggressive', () => { setMode('aggressive'); setProactiveHints(true); }, 'aggressive'),
        ),
        React.createElement(
          'label',
          { style: { display: 'flex', gap: '8px', alignItems: 'center', fontSize: '12px' } },
          'Background concurrency',
          React.createElement('input', {
            type: 'number', min: 1, max: 8, value: concurrency,
            onChange: (event) => setConcurrency(Math.max(1, Math.min(8, Number(event.target.value) || 1))),
            style: { width: '56px' },
          }),
        ),
        React.createElement(
          'div',
          { style: { display: 'flex', flexWrap: 'wrap', gap: '12px', fontSize: '12px' } },
          React.createElement('label', null, React.createElement('input', { type: 'checkbox', checked: network, onChange: (event) => setNetwork(event.target.checked) }), ' Allow network prediction'),
          React.createElement('label', null, React.createElement('input', { type: 'checkbox', checked: extraModel, onChange: (event) => setExtraModel(event.target.checked) }), ' Allow extra model prediction'),
          React.createElement('label', null, React.createElement('input', { type: 'checkbox', checked: localLearning, onChange: (event) => setLocalLearning(event.target.checked) }), ' Local learning'),
          React.createElement('label', null, React.createElement('input', { type: 'checkbox', checked: proactiveHints, onChange: (event) => setProactiveHints(event.target.checked) }), ' Proactive next-step hints'),
        ),
        React.createElement('pre', { style: { margin: 0, padding: '10px', overflow: 'auto', border: `1px solid ${COLORS.border}`, borderRadius: '6px', fontSize: '11px', background: COLORS.surface } }, json),
        React.createElement('div', { style: { display: 'flex', gap: '8px', alignItems: 'center' } },
          React.createElement('button', { type: 'button', onClick: save, style: { padding: '4px 10px', borderRadius: '6px', border: `1px solid ${COLORS.accent}`, background: COLORS.surface, color: COLORS.text, cursor: 'pointer', fontSize: '12px' } }, 'Save prototype settings'),
          React.createElement('button', { type: 'button', onClick: copy, style: { padding: '4px 10px', borderRadius: '6px', border: `1px solid ${COLORS.border}`, background: COLORS.surface, color: COLORS.text, cursor: 'pointer', fontSize: '12px' } }, 'Copy JSON'),
          React.createElement('button', { type: 'button', onClick: clearLearning, style: { padding: '4px 10px', borderRadius: '6px', border: `1px solid ${COLORS.border}`, background: COLORS.surface, color: COLORS.text, cursor: 'pointer', fontSize: '12px' } }, 'Clear learned preferences'),
          React.createElement('span', { style: { color: COLORS.muted, fontSize: '12px' } }, status),
        ),
      );
    }

    function SpeculativeDashboard() {
      const stats = useStatsPoll();
      const pageStyle = {
        display: 'flex',
        flexDirection: 'column',
        gap: '20px',
        padding: '24px 28px 40px',
        maxWidth: '980px',
        margin: '0 auto',
        width: '100%',
        boxSizing: 'border-box',
        color: COLORS.text,
        fontFamily: 'inherit',
        fontSize: '13px',
        lineHeight: 1.5,
      };
      const header = React.createElement(
        'header',
        { style: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' } },
        React.createElement('h2', { style: { margin: 0, fontSize: '20px', fontWeight: 600 } }, 'Speculative acceleration'),
        React.createElement(
          'span',
          { style: { color: COLORS.muted, fontSize: '12px' } },
          stats && typeof stats.version === 'string' ? `v${stats.version}` : '',
        ),
        React.createElement(
          'a',
          {
            href: '/api/speculative/diagnostics',
            download: 'dsh-speculative-diagnostics.json',
            style: { color: COLORS.accent, fontSize: '12px', textDecoration: 'none' },
          },
          'Download diagnostics',
        ),
      );

      if (!stats) {
        return React.createElement(
          'section',
          { style: pageStyle, 'aria-label': 'Speculative acceleration dashboard' },
          header,
          React.createElement('div', { style: { color: COLORS.muted } }, 'Waiting for Host statistics…'),
        );
      }

      const reuse = objectOf(stats.reuse);
      const hits = countOf(reuse.exactHits) + countOf(reuse.rangeHits) + countOf(objectOf(stats.gitReuse).exactHits);
      let prefetched = 0;
      for (const key of PREFETCH_KEYS) prefetched += countOf(objectOf(stats[key]).stored);
      if (stats.gitPrefetch !== null && typeof stats.gitPrefetch === 'object') {
        prefetched += countOf(stats.gitPrefetch.ok);
      }
      const staleDrops = countOf(reuse.staleDrops) + countOf(objectOf(stats.gitReuse).staleDrops);
      const activeJobs =
        countOf(objectOf(stats.prefetch).active) +
        countOf(objectOf(stats.sequencePrefetch).active) +
        countOf(objectOf(stats.streamPrefetch).active) +
        countOf(objectOf(stats.gitPrefetch).active);
      const cards = [
        metricCard('Reuse hits', hits, 'hits'),
        metricCard('Prefetched results', prefetched, 'prefetched'),
        metricCard('Stale drops', staleDrops, 'stale'),
        metricCard('Active jobs', activeJobs, 'active'),
        metricCard('Tracked saved ms', numberText(objectOf(stats.performance).trackedSavedMs), 'saved'),
        metricCard('Scheduler work ms', numberText(objectOf(stats.scheduler).totalDurationMs), 'work'),
      ];

      const reuseHeaders = ['Cache', 'Entries', 'Lookups', 'Exact hits', 'Range hits', 'Misses', 'Stores', 'Stale drops'];
      const reuseRows = [
        [
          'read',
          countOf(reuse.entries),
          countOf(reuse.lookups),
          countOf(reuse.exactHits),
          countOf(reuse.rangeHits),
          countOf(reuse.misses),
          countOf(reuse.stores),
          countOf(reuse.staleDrops),
        ],
      ];
      if (stats.gitReuse !== null && typeof stats.gitReuse === 'object') {
        const gitReuse = objectOf(stats.gitReuse);
        reuseRows.push([
          'git-log',
          countOf(gitReuse.entries),
          countOf(gitReuse.lookups),
          countOf(gitReuse.exactHits),
          countOf(gitReuse.rangeHits),
          countOf(gitReuse.misses),
          countOf(gitReuse.stores),
          countOf(gitReuse.staleDrops),
        ]);
      }

      const prefetchHeaders = ['Source', 'Scheduled', 'Stored / ok', 'Skipped', 'Filtered', 'Stale', 'Failed', 'Cancelled', 'Error', 'Active'];
      const prefetchRows = [
        prefetchRow('Draft file', stats.prefetch, false),
        prefetchRow('Sequence', stats.sequencePrefetch, false),
        prefetchRow('Stream', stats.streamPrefetch, false),
      ];
      if (stats.gitPrefetch !== null && typeof stats.gitPrefetch === 'object') {
        prefetchRows.push(prefetchRow('Git log', stats.gitPrefetch, true));
      }

      const feedbackEntries = Object.entries(objectOf(stats.feedback)).sort(([a], [b]) => a.localeCompare(b));
      const feedbackRows = feedbackEntries.map(([source, entry]) => {
        const data = objectOf(entry);
        return [source, countOf(data.stored), countOf(data.hits), numberText(data.score), numberText(data.weight)];
      });
      if (feedbackRows.length === 0) feedbackRows.push(['No feedback samples yet', 0, 0, '0.500', '1.000']);

      const features = Object.entries(objectOf(stats.features))
        .filter(([, enabled]) => enabled === true)
        .map(([name]) => name);
      const sessions = `Draft sessions ${countOf(objectOf(stats.draft).sessions)} · history sessions ${countOf(objectOf(stats.history).sessions)} · sequence sessions ${countOf(objectOf(stats.sequence).sessions)}`;
      const prediction = objectOf(stats.prediction);
      const adaptive = objectOf(prediction.adaptive);
      const outcomes = objectOf(prediction.outcomes);
      const planning = objectOf(stats.planning);
      const scheduler = objectOf(stats.scheduler);
      const transactions = objectOf(stats.transactions);
      const predictionRows = [
        ['Prediction calls', countOf(prediction.predictions)],
        ['Candidates produced', countOf(prediction.candidates)],
        ['Outcome accepted', countOf(outcomes.accepted)],
        ['Outcome rejected', countOf(outcomes.rejected)],
        ['Adaptive selections', countOf(adaptive.selections)],
        ['Adaptive downgrades', countOf(adaptive.downgrades)],
        ['Budget rejections', countOf(adaptive.budgetRejected)],
        ['Adaptive rewards', countOf(adaptive.rewards)],
        ['Prediction errors', countOf(prediction.errors)],
      ];
      const runtimeRows = [
        ['Planning sessions', countOf(planning.sessions)],
        ['Planning tasks', countOf(planning.tasks)],
        ['Planning ready', countOf(planning.ready)],
        ['Scheduler submitted', countOf(scheduler.submitted)],
        ['Scheduler completed', countOf(scheduler.completed)],
        ['Scheduler preempted', countOf(scheduler.preempted)],
        ['Scheduler active / queued', `${countOf(scheduler.active)} / ${countOf(scheduler.queued)}`],
        ['Transactions open', countOf(transactions.open)],
        ['Transactions committed', countOf(transactions.committed)],
        ['Transactions aborted', countOf(transactions.aborted)],
        ['Transactions staged', countOf(transactions.staged)],
      ];
      const recentJobs = Array.isArray(scheduler.recent) ? scheduler.recent.slice(-8).reverse() : [];
      const recentRows = recentJobs.map((job) => {
        const entry = objectOf(job);
        return [
          String(countOf(entry.sequence)),
          String(entry.priority ?? 'normal'),
          `${numberText(entry.durationMs)} ms`,
          String(entry.outcome ?? 'unknown'),
        ];
      });
      if (recentRows.length === 0) recentRows.push(['—', '—', '—', 'No completed jobs yet']);
      const maxRecentDuration = Math.max(1, ...recentJobs.map((job) => Number(objectOf(job).durationMs) || 0));
      const durationChart = React.createElement(
        'div',
        { 'aria-label': 'Recent scheduler duration chart', style: { border: `1px solid ${COLORS.border}`, borderRadius: '8px', padding: '12px', display: 'flex', flexDirection: 'column', gap: '4px' } },
        React.createElement('h3', { style: { margin: 0, fontSize: '14px', fontWeight: 600 } }, 'Recent scheduler duration chart (ms, latest 8)'),
        ...(recentJobs.length === 0
          ? [React.createElement('div', { key: 'empty', style: { color: COLORS.muted, fontSize: '12px' } }, 'No duration samples yet')]
          : recentJobs.map((job, index) => {
              const entry = objectOf(job);
              const duration = Number(entry.durationMs) || 0;
              const width = Math.max(2, Math.min(100, Math.round((duration / maxRecentDuration) * 100)));
              return React.createElement(
                'div',
                { key: `bar-${index}`, style: { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '11px' } },
                React.createElement('span', { style: { width: '92px', color: COLORS.muted } }, `#${countOf(entry.sequence)} ${String(entry.priority ?? '')}`),
                React.createElement('div', { style: { flex: 1, background: COLORS.surface, borderRadius: '3px', overflow: 'hidden' } },
                  React.createElement('div', { style: { width: `${width}%`, height: '10px', background: COLORS.accent } })),
                React.createElement('span', { style: { width: '118px', textAlign: 'right' } }, `${numberText(duration)} ms · ${String(entry.outcome ?? '')}`),
              );
            })),
      );
      const taskDetails = Array.isArray(stats.planningDetails) ? stats.planningDetails.slice(-12).reverse() : [];
      const taskRows = taskDetails.map((task) => {
        const entry = objectOf(task);
        return [
          String(entry.id ?? '').slice(0, 16),
          String(entry.toolName ?? ''),
          String(entry.status ?? ''),
          String(countOf(entry.revision)),
          numberText(entry.estimatedLatencyMs),
        ];
      });
      if (taskRows.length === 0) taskRows.push(['—', '—', 'No tasks prepared yet', '—', '—']);
      const nextIntent = objectOf(stats.nextIntent);
      const idleInfo = objectOf(stats.idlePreparation);
      const predictionStatus = countOf(idleInfo.busy) > 0 ? 'Preparing' : countOf(idleInfo.queued) > 0 ? 'Queued' : 'Predicted';
      const intentSessions = objectOf(nextIntent.sessions);
      const intentFeedback = objectOf(nextIntent.feedback);
      const currentPredictionRows = [
        ['Active prediction sessions', `${countOf(intentSessions.sessions)} session(s)`, `Mode ${String(nextIntent.mode ?? 'off')}`],
        ['Recorded predictions', countOf(intentSessions.recorded), predictionStatus],
        ['Suggestion events', `clicked ${countOf(intentFeedback.clicked)} · inserted ${countOf(intentFeedback.inserted)}`, `submitted ${countOf(intentFeedback.submitted)} · settled ${countOf(intentFeedback.settled)}`],
        ['Preparation plans', `active ${countOf(objectOf(objectOf(stats.intentPreparation).statusCounts).preparing)} preparing · ${countOf(objectOf(stats.intentPreparation).activePlans)} active`, `tasks ${countOf(objectOf(stats.intentPreparation).tasks)} · shared ${countOf(objectOf(stats.intentPreparation).sharedTasks)}`],
        ['Prepared evidence', `completed ${countOf(objectOf(stats.intentPreparation).completed)} · metadata ${countOf(objectOf(stats.intentPreparation).metadata)}`, `stored refs ${countOf(objectOf(objectOf(objectOf(stats.intentPreparation).evidence)).entries)}`],
      ];
      const learned = objectOf(nextIntent.learnedPreferences);
      const privacyRows = Object.entries(learned).map(([key, value]) => {
        const entry = objectOf(value);
        return [key, countOf(entry.accepted), countOf(entry.rejected)];
      });
      if (privacyRows.length === 0) privacyRows.push(['No learned preferences yet', 0, 0]);

      return React.createElement(
        'section',
        { style: pageStyle, 'aria-label': 'Speculative acceleration dashboard' },
        header,
        React.createElement('h2', { style: { margin: 0, fontSize: '15px', fontWeight: 600 } }, 'Work overview'),
        React.createElement('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '12px' } }, cards),
        React.createElement('h2', { style: { margin: 0, fontSize: '15px', fontWeight: 600 } }, 'Current predictions'),
        tableBlock('Next-step predictions (aggregate)', ['Metric', 'Value', 'Status'], currentPredictionRows, 'next-intents'),
        React.createElement('h2', { style: { margin: 0, fontSize: '15px', fontWeight: 600 } }, 'Personalization settings'),
        React.createElement(SettingsPrototype, { key: 'settings-prototype', settings: objectOf(stats.settings), savedSettings: objectOf(stats.dashboardSettings) }),
        React.createElement('h2', { style: { margin: 0, fontSize: '15px', fontWeight: 600 } }, 'Privacy & learning'),
        tableBlock('Learned preferences', ['Intent', 'Accepted', 'Rejected'], privacyRows, 'learned-preferences'),
        React.createElement('div', { style: { color: COLORS.muted, fontSize: '12px' } }, `Extra model tokens: ${numberText(objectOf(stats.cost).totalTokens)} · persistence: ${String(objectOf(stats.settings).persistentLearning ?? false)} · network prediction: ${String(objectOf(stats.settings).networkPrediction ?? false)}`),
        React.createElement('h2', { style: { margin: '8px 0 0', fontSize: '15px', fontWeight: 600 } }, 'Technical details'),
        tableBlock('Reuse caches', reuseHeaders, reuseRows, 'reuse'),
        tableBlock('Prefetch jobs', prefetchHeaders, prefetchRows, 'prefetch'),
        tableBlock('Adaptive feedback', ['Source', 'Stored', 'Hits', 'Score', 'Weight'], feedbackRows, 'feedback'),
        tableBlock('Prediction & adaptive control', ['Metric', 'Value'], predictionRows, 'prediction'),
        tableBlock('Planning, scheduler & transactions', ['Metric', 'Value'], runtimeRows, 'runtime'),
        tableBlock('Recent scheduler jobs', ['Seq', 'Priority', 'Duration', 'Outcome'], recentRows, 'recent-jobs'),
        durationChart,
        tableBlock('Task details (sanitized)', ['Task', 'Tool', 'Status', 'Rev', 'Est. ms'], taskRows, 'task-details'),
        React.createElement(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: '8px', color: COLORS.muted, fontSize: '12px' } },
          React.createElement('span', null, sessions),
          features.length > 0
            ? React.createElement(
                'div',
                { style: { display: 'flex', flexWrap: 'wrap', gap: '6px' } },
                features.map((feature) =>
                  React.createElement(
                    'span',
                    {
                      key: feature,
                      style: {
                        padding: '2px 8px',
                        borderRadius: '999px',
                        border: `1px solid ${COLORS.border}`,
                        color: COLORS.accent,
                        fontSize: '11px',
                      },
                    },
                    feature,
                  ),
                ),
              )
            : null,
        ),
      );
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.composer.dock', () =>
          ctx.slots.register(
            {
              name: 'conversation.composer.dock',
              id: 'dsh-speculative-draft',
              order: 100,
            },
            DraftProbe,
          ),
        );
        ctx.slots.inject('conversation.chat.turnTail', () =>
          ctx.slots.register(
            {
              name: 'conversation.chat.turnTail',
              id: 'dsh-speculative-next-steps',
              order: 50,
            },
            SpeculativeStatus,
          ),
        );
        ctx.slots.inject('plugins.tab', () =>
          ctx.slots.register(
            {
              name: 'plugins.tab',
              id: 'dsh-speculative-dashboard',
              order: 100,
              label: 'Speculative',
            },
            SpeculativeDashboard,
          ),
        );
      },
    };
  },
});
