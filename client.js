window.__ModuleLoader__.load({
  id: '@local/dsh-speculative',
  factory(require) {
    const React = require('react');

    const DEBOUNCE_MS = 350;
    const MIN_CHARS = 4;
    const MAX_TEXT = 8192;
    const ROUTE = '/api/speculative/draft';
    const STATS_ROUTE = '/api/speculative/stats';
    const STATS_POLL_MS = 5000;
    const PREFETCH_KEYS = ['prefetch', 'sequencePrefetch', 'streamPrefetch'];
    const instanceId = Math.random().toString(36).slice(2) + Date.now().toString(36);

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
      return hits + prefetched > 0 ? { hits, prefetched } : null;
    }

    function DraftProbe(props) {
      const { useInput, sessionId } = props;
      const draft = useInput((state) => state.draft);
      const revision = useInput((state) => state.draftRev);
      const phase = useInput((state) => state.phase);
      const lastSent = React.useRef(null);

      React.useEffect(() => {
        const text = typeof draft === 'string' ? draft : '';
        const trimmed = text.trim();
        const active = phase === 'plain';
        const eligible = active && trimmed.length >= MIN_CHARS;
        const payload = {
          sessionId,
          instanceId,
          revision: Number.isInteger(revision) ? revision : 0,
          phase: active ? 'plain' : 'busy',
          text: eligible ? text.slice(0, MAX_TEXT) : '',
        };
        const signature = JSON.stringify(payload);
        if (lastSent.current === signature) return undefined;

        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        const timer = setTimeout(() => {
          lastSent.current = signature;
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
        }, eligible ? DEBOUNCE_MS : 0);
        return () => {
          clearTimeout(timer);
          if (controller) controller.abort();
        };
      }, [sessionId, draft, revision, phase]);

      return null;
    }

    function SpeculativeStatus() {
      const [summary, setSummary] = React.useState(null);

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
              setSummary(summarizeStats(data));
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

      if (!summary) return null;
      return React.createElement(
        'span',
        {
          role: 'status',
          'aria-live': 'polite',
          'aria-atomic': 'true',
          style: {
            color: 'inherit',
            opacity: 0.65,
            fontSize: '12px',
            lineHeight: 1.4,
            pointerEvents: 'none',
            userSelect: 'none',
            whiteSpace: 'nowrap',
          },
        },
        `Speculative · reuse ${summary.hits} · prefetched ${summary.prefetched}`,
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
        ctx.slots.inject('conversation.composer.dock', () =>
          ctx.slots.register(
            {
              name: 'conversation.composer.dock',
              id: 'dsh-speculative-status',
              order: 101,
            },
            SpeculativeStatus,
          ),
        );
      },
    };
  },
});
