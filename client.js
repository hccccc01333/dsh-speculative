window.__ModuleLoader__.load({
  id: '@local/dsh-speculative',
  factory(require) {
    const React = require('react');

    const DEBOUNCE_MS = 350;
    const MIN_CHARS = 4;
    const MAX_TEXT = 8192;
    const ROUTE = '/api/speculative/draft';
    const instanceId = Math.random().toString(36).slice(2) + Date.now().toString(36);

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

        const timer = setTimeout(() => {
          lastSent.current = signature;
          fetch(ROUTE, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: signature,
          }).then(
            (response) => {
              if (!response.ok) lastSent.current = null;
            },
            () => {
              lastSent.current = null;
            },
          );
        }, eligible ? DEBOUNCE_MS : 0);
        return () => clearTimeout(timer);
      }, [sessionId, draft, revision, phase]);

      return null;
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
      },
    };
  },
});
