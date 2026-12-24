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
    const COLORS = {
      text: 'var(--dsw-alias-label-primary, inherit)',
      muted: 'var(--dsw-alias-label-secondary, inherit)',
      border: 'var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.25))',
      surface: 'var(--dsw-alias-bg-layer-1, transparent)',
      accent: 'var(--dsw-alias-brand-primary, inherit)',
    };
    const instanceId = Math.random().toString(36).slice(2) + Date.now().toString(36);
    const instanceStartedAt = Date.now();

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

    function SpeculativeStatus() {
      const summary = summarizeStats(useStatsPoll());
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
        `Speculative · reuse ${summary.hits} · prefetched ${summary.prefetched}` +
          (summary.ready > 0 ? ` · prepared ${summary.ready}` : ''),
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

      return React.createElement(
        'section',
        { style: pageStyle, 'aria-label': 'Speculative acceleration dashboard' },
        header,
        React.createElement('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '12px' } }, cards),
        tableBlock('Reuse caches', reuseHeaders, reuseRows, 'reuse'),
        tableBlock('Prefetch jobs', prefetchHeaders, prefetchRows, 'prefetch'),
        tableBlock('Adaptive feedback', ['Source', 'Stored', 'Hits', 'Score', 'Weight'], feedbackRows, 'feedback'),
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
