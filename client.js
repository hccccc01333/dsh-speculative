window.__ModuleLoader__.load({
  id: '@local/dsh-speculative',
  factory(require) {
    const React = require('react');

    const DEBOUNCE_MS = 350;
    const MAX_WAIT_MS = 900;
    const MIN_CHARS = 3;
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
              if (!response || !response.ok) return null;
              return response.json();
            })
            .then((data) => {
              if (disposed || controller !== current || data === undefined) return;
              setStats(data);
            })
            .catch(() => { if (!disposed && controller === current) setStats(null); });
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

    function postSuggestionEvent(sessionId, intentId, event, revision) {
      if (!intentId && !['displayed', 'inserted', 'dismissed'].includes(event)) return;
      if (typeof fetch !== 'function' || typeof sessionId !== 'string' || !sessionId || (!intentId && !revision)) return;
      try {
        fetch('/api/speculative/intent-feedback', {
          method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId, intentId, event, revision }),
        }).catch(() => {});
      } catch {
        // Feedback telemetry must never interfere with the composer.
      }
    }

    // DSH loads this entry as an isolated browser module.
    const h = React.createElement;
    const tr = (zh, en) => /^zh/i.test(globalThis.document?.documentElement?.lang || 'en') ? zh : en;
    const controls = new Set();
    const refreshHints = new Set();
    let slots;

    function plainInput(input) {
      return input?.phase === 'plain' && typeof input.draft === 'string' && input.draft.length <= MAX_TEXT &&
        Number.isSafeInteger(input.draftRev) && !input.claim && !input.attachmentIds?.length &&
        !input.occurrences?.length && !input.queue?.length && !input.composing &&
        !input.menuOpen && !/^\s*[/!]|(?:^|\s)[@#][^\s]*$/u.test(input.draft);
    }

    function capture(actions, draft, revision) {
      try {
        const span = actions?.captureInsertion?.();
        if (typeof actions.insertText === 'function' && span?.draftRev === revision &&
            span.start === span.end && span.end === draft.length) return { ...span };
      } catch { /* The editor may already be disposed. */ }
      return null;
    }

    function interpret(text) {
      const pieces = text.split(/[，。；！？\n,;!?]/u).map(p => p.trim()).filter(Boolean);
      const constraints = pieces.filter(p => /^(?:但|并且|请)?(?:不|只|保留|限制|禁止|必须|最多|至少|避免|without\b|keep\b|only\b|do not\b)/i.test(p));
      const goal = pieces.find(p => !constraints.includes(p)) || '';
      const topics = ['性能','结构','兼容性','交互','视觉','测试','风险','预算','时间线','人物','结局','原理','例子',
        'performance','structure','tests','budget','risks'].filter(t => text.toLowerCase().includes(t));
      return { goal: goal.slice(0, 52), constraints, topics, complex: !!(goal && (constraints.length || topics.length >= 2 || pieces.length >= 3)) };
    }

    function difference(before, now) {
      if (!before || !(before.complex || now.complex)) return '';
      if (!now.complex && !before.topics.some(t => now.topics.includes(t)) && !before.goal.startsWith(now.goal) && !now.goal.startsWith(before.goal)) return '';
      const old = [...before.topics, ...before.constraints];
      const next = [...now.topics, ...now.constraints];
      const removed = old.filter(t => !next.includes(t));
      const added = next.filter(t => !old.includes(t));
      if (!removed.length && !added.length && before.goal && now.goal &&
          !now.goal.startsWith(before.goal) && !before.goal.startsWith(now.goal) && before.goal !== now.goal) {
        return before.goal.slice(0, 22) + ' → ' + now.goal.slice(0, 22);
      }
      return [removed.length && tr('移除 ', 'Removed ') + removed.join('、').slice(0, 34),
        added.length && tr('新增 ', 'Added ') + added.join('、').slice(0, 34)].filter(Boolean).join(' · ');
    }

    const phrases = [
      '请用一个生活中的例子解释', '用一个具体的例子说明', '请一步一步解释', '请帮我分析',
      '请检查相关的回归测试', '并补充对应的回归测试', '并给出具体的修改建议',
      '保留原有功能', '不改变现有交互流程', '请将以下内容整理成表格', '并列出下一步行动',
      '请续写下一段', '保持原有的叙述视角', 'Explain with a concrete example',
      'Please summarize the key points', 'and add regression tests', 'without changing the public API',
    ];

    function attachmentName(text) {
      if (!/附件|上传|附上|attach|upload|总结|分析|对比|提取|阅读|summarize|compare/i.test(text) ||
          /(?:不需要|不用|不要|无需|禁止|别|不)(?:再)?(?:上传|附上|附件)|(?:do not|don['’]t|without)\s+(?:upload|attach)/i.test(text)) return '';
      // Strip only an introductory request. Verbs inside filenames are data.
      const rest = text.replace(/^(?:请)?(?:帮我)?(?:上传|附上|总结|分析|对比|提取|阅读)(?:一下)?(?:附件)?|^附件/u, '');
      const quoted = rest.match(/["'“《「]([^"'\r\n“”《》「」]{1,240})["'”》」]/u);
      const candidate = quoted ? quoted[1].split(/[\\/]/).pop() :
        rest.match(/(?:^|[\/\\\s:：，,])([^\s\/\\<>:"'“”《》,，。]{1,64}\.[a-z]{2,5})(?=$|[\s,，。！？?!]|[\u4e00-\u9fa5])/i)?.[1];
      return candidate && candidate.length <= 70 && /\.(?:pdf|docx?|xlsx?|csv|pptx?|png|jpe?g|txt|md|js|ts|py)$/i.test(candidate)
        ? candidate : '';
    }

    function draftHint(text, context, delta) {
      const say = (cn, en) => /[\u3400-\u9fff]/u.test(text) ? cn : en;
      const intent = interpret(text);
      const details = intent.complex ? [
        tr('目标 ', 'Goal ') + intent.goal,
        ...intent.constraints.slice(0, 3).map(c => tr('约束 ', 'Constraint ') + c.slice(0, 48)),
        delta,
      ].filter(Boolean) : [];
      const inference = context.find(p => p.confidence >= 0.65 && p.description && !text.includes(p.description));
      if (intent.complex && inference) details.push(tr('可能还需要 ', 'Possible next step · ') + inference.description.slice(0, 54));
      const make = (kind, label, insert = '') => ({ kind, label, insert, details: [...new Set(details)] });
      const clean = text.trim();
      if (clean.length < 3 || /(?:https?:\/\/|password\s*=|api[_-]?key\s*=|\x60{3})/i.test(text)) return null;
      if (/重新设计|改版|redesign/i.test(clean) && /不改.*交互|保留.*流程|keep.*flow/i.test(clean) && !/只调整视觉|visual changes only/i.test(clean))
        return make('question', say('保留原有流程，只调整视觉吗？', 'Keep the existing flow and change only the visuals?'),
          say('，只调整视觉样式', ', visual changes only'));
      if (/不(?:要)?修改|禁止修改|do not (?:edit|change)/i.test(clean) && /直接修改|直接改写|apply changes/i.test(clean))
        return make('question', say('修改要求有冲突。需要直接改动文件吗？', 'The editing instructions conflict. Should files be changed?'));
      if (/^(帮我|请|请帮我)?(优化|改进|分析|修改)(一下)?(这个|它)?[。？]?$/u.test(clean))
        return make('question', '想处理哪个对象，期望得到什么结果？');
      const file = attachmentName(clean);
      if (file) return make('attachment', say('可用附件按钮选择 ', 'Use Attach to select ') + file);

      let best = '';
      let length = 0;
      for (const description of [...context.map(p => p.description), ...phrases]) {
        if (!description || description.length > 96 || text.includes(description)) continue;
        for (let n = Math.min(text.length, description.length - 1); n >= 3 && n > length; n--) {
          if (text.slice(-n).toLowerCase() === description.slice(0, n).toLowerCase()) {
            best = description.slice(n);
            length = n;
            break;
          }
        }
      }
      if (best) return make('completion', best, best);
      if (delta) return make('change', delta);
      if (intent.complex) return make('intent', intent.goal + (intent.constraints.length ? ' · ' + intent.constraints[0] : ''));
      if (/[。！？.!?]$/.test(clean) || clean.length < 5) return null;
      let refinement;
      if (/解释|讲解|教我|原理|explain/i.test(clean) && !/例子|举例|example|类比/i.test(clean))
        refinement = say('，用一个生活中的例子说明', ', with an everyday example');
      else if (/续写|小说|故事|continue (the|this) story/i.test(clean) && !/视角|人称|point of view/i.test(clean))
        refinement = say('，保持原有的叙述视角', ', keeping the same point of view');
      else if (/周报|月报|汇报|会议纪要|weekly report|meeting notes/i.test(clean) && !/汇报对象|受众|面向|读者|audience|who will read|团队|经理|领导|客户/i.test(clean))
        refinement = say('，面向团队，列出结论和下一步行动', ' for the team, with decisions and next steps');
      else if (/修复|重构|fix (the |a )?bug|refactor/i.test(clean) && !/测试|用例|test/i.test(clean))
        refinement = say('，并补充对应的回归测试', ' and add regression tests');
      return refinement ? make('refine', refinement, refinement) : null;
    }

    function chooseHint(text, data, delta) {
      const now = Date.now();
      const predictions = data?.expiresAt > now && Array.isArray(data.predictions)
        ? data.predictions.filter(p => p && (p.confidence >= 0.6 || p.id === data.director?.preferred) && typeof p.description === 'string' &&
          p.description.trim() && p.id && (!p.expiresAt || p.expiresAt > now)) : [];
      if (text) {
        const preview = data?.draftPreview;
        const relevant = (preview?.predictions || []).filter(p => p?.confidence >= 0.6);
        const hint = draftHint(text, relevant.concat(predictions.filter(p => p.description.startsWith(text))), delta);
        if (hint?.kind === 'completion') hint.id = predictions.find(p => p.description === text + hint.insert)?.id;
        const state = preview?.state;
        const guide = preview?.guidance;
        let selected = !preview && hint?.kind === 'refine' ? null : hint;
        if (guide?.muted) selected = null;
        else if (guide?.token && guide.insert && hint?.kind !== 'question' &&
          (['divergence', 'correction'].includes(guide.kind) || !['completion', 'attachment', 'change'].includes(hint?.kind))) {
          selected = { kind: guide.kind, label: guide.label, insert: guide.insert, guidance: guide };
        }
        return state === 'preparing' || state === 'ready' ? { ...(selected || { kind: 'status', label: '' }), state } : selected;
      }
      if (data?.director?.canvasOnly) return null;
      const item = predictions.find(p => p.id === data?.director?.preferred)
        ?? predictions.find(p => p.source?.includes('session-transition'))
        ?? predictions.sort((a, b) => b.confidence - a.confidence)[0];
      if (!item || item.description.length > 96) return null;
      const plan = data.plans?.find(p => p.intentId === item.id && p.revision === data.revision && p.expiresAt > now);
      const reads = plan?.tasks?.filter(t => t.capability === 'file.read') || [];
      const ready = plan?.status === 'ready' && reads.length && reads.every(t => t.status === 'ready');
      const running = plan?.status === 'preparing' && plan.tasks.some(t => t.status === 'preparing' && t.started);
      return { kind: 'next', directed: data.director?.manual || item.source?.includes('session-transition'),
        label: item.description, insert: item.description, id: item.id,
        state: ready ? 'ready' : running ? 'preparing' : '', until: Math.min(data.expiresAt, item.expiresAt || Infinity, plan?.expiresAt || Infinity) };
    }

    function useDraft(sessionId, draft, revision, phase) {
      const burst = React.useRef(null);
      const [published, setPublished] = React.useState('');
      const active = phase === 'plain';
      const eligible = active && draft.trim().length >= MIN_CHARS;
      const signature = JSON.stringify({ sessionId, instanceId, instanceStartedAt, revision,
        phase: active ? 'plain' : 'busy', rawPhase: phase, text: eligible ? draft : '' });
      React.useEffect(() => {
        if (!sessionId || !Number.isSafeInteger(revision) || phase === 'adjudicating') return;
        const controller = new AbortController();
        let delay = 0;
        if (eligible) {
          if (burst.current?.id !== sessionId) burst.current = { id: sessionId, start: Date.now() };
          delay = Math.max(0, Math.min(DEBOUNCE_MS, burst.current.start + MAX_WAIT_MS - Date.now()));
        } else burst.current = null;
        const post = async () => {
          burst.current = null;
          try {
            const response = await fetch(ROUTE, { method: 'POST', credentials: 'same-origin',
              headers: { 'content-type': 'application/json' }, body: signature, signal: controller.signal });
            const data = response.ok && await response.json();
            if (active && !controller.signal.aborted && data?.ok && data.revision === revision) setPublished(signature);
          } catch { /* Host editing remains available. */ }
        };
        if (!active) { post(); return; }
        const timer = setTimeout(post, delay);
        return () => { clearTimeout(timer); controller.abort(); };
      }, [signature]);
      return published === signature;
    }

    function usePrediction(sessionId, revision, enabled, refresh, cwd) {
      const [response, setResponse] = React.useState(null);
      const [changes, changed] = React.useState(0);
      React.useEffect(() => {
        const invalidate = id => {
          if (id && id !== sessionId) return;
          setResponse(null);
          changed(n => n + 1);
        };
        refreshHints.add(invalidate);
        return () => refreshHints.delete(invalidate);
      }, [sessionId]);
      React.useEffect(() => {
        if (!enabled) { setResponse(null); return; }
        const controller = new AbortController();
        let timer;
        const query = new URLSearchParams({ sessionId, draftInstance: instanceId, draftRevision: String(revision) });
        const update = async () => {
          let data;
          try {
            const res = await fetch('/api/speculative/next-intents?' + query, { credentials: 'same-origin', signal: controller.signal });
            if (res.ok) data = await res.json();
          } catch { /* A failed refresh revokes the previous status. */ }
          if (controller.signal.aborted) return;
          const valid = data?.sessionId === sessionId && data.draftPreview?.instanceId === instanceId &&
            data.draftPreview?.revision === revision;
          setResponse(valid ? { ...data, cwd } : null);
          if (valid && (data.draftPreview.state === 'preparing' || data.draftPreview.pending ||
            data.plans?.some(p => p.status === 'preparing'))) timer = setTimeout(update, 350);
        };
        update();
        return () => { controller.abort(); clearTimeout(timer); };
      }, [sessionId, revision, enabled, refresh, cwd, changes]);
      return enabled && response?.cwd === cwd && response?.sessionId === sessionId && response.draftPreview?.revision === revision ? response : null;
    }

    function usePlaceholder(sessionId, question) {
      const [mounted, setMounted] = React.useState('');
      React.useEffect(() => {
        if (!question) { setMounted(''); return; }
        let live = true;
        let dispose;
        try {
          dispose = slots.inject('conversation.input.placeholder', () => {
            if (!live) return;
            const remove = slots.register({
              name: 'conversation.input.placeholder', id: 'speculative-' + sessionId, order: 90,
              select: owner => live && owner.sessionId === sessionId ? owner : null,
            }, () => h('span', null, tr('建议 · ', 'Suggestion · ') + question));
            setMounted(question);
            return () => { remove(); if (live) setMounted(''); };
          });
        } catch { setMounted(''); }
        return () => { live = false; if (typeof dispose === 'function') dispose(); };
      }, [sessionId, question]);
      return !!question && mounted === question;
    }

    const hintCSS = [
      '.dsh-predict.dsh-guide{display:grid;grid-template-columns:minmax(0,1fr);gap:3px;box-sizing:border-box;width:100%;max-width:720px;margin-inline:auto;padding:6px 12px;border-inline-start:2px solid light-dark(#4c60b4,#a1b4ff);font-size:12px;overflow-wrap:anywhere}',
      '.dsh-guide .guide-title,.dsh-guide .guide-buttons{display:flex;gap:4px 10px;align-items:center;flex-wrap:wrap}.dsh-guide strong{font-weight:600;color:light-dark(#394fa3,#b7c7ff)}.dsh-guide .guide-preview,.dsh-guide .guide-title{color:var(--dsw-alias-label-primary,inherit);font-size:13px}',
      '.dsh-guide .guide-buttons button:first-child{background:color-mix(in srgb,currentColor 9%,transparent);color:var(--dsw-alias-label-primary,inherit)}.dsh-guide .guide-buttons button:last-child{margin-inline-start:auto}.dsh-guide input{color:inherit;background:transparent;border:1px solid currentColor;padding:5px;min-width:0;border-radius:6px;font:inherit}',
      '.dsh-predict {display:flex;align-items:center;gap:8px;min-width:0;max-width:100%;margin-inline:clamp(0px,4%,38px);font:inherit;font-size:13px;line-height:1.45;padding:4px 2px;color:var(--dsw-alias-label-secondary,inherit);container-type:inline-size}',
      '.dsh-predict button,.dsh-predict summary{color:inherit;font:inherit;cursor:pointer;background:none;border:0;padding:4px 6px;border-radius:6px;text-align:start}',
      '.dsh-predict button:hover,.dsh-predict summary:hover{background:color-mix(in srgb,currentColor 8%,transparent)}',
      '.dsh-predict :focus-visible{outline:2px solid currentColor;outline-offset:2px}',
      '.dsh-predict .body{min-width:0;flex:0 1 auto;overflow-wrap:anywhere;color:var(--dsw-alias-label-primary,inherit)}',
      '.dsh-predict button[aria-label]:last-child{margin-inline-start:auto;min-width:28px;font-size:16px;text-align:center}',
      '.dsh-predict button.body::after{content:" ＋";opacity:.65}',
      '.dsh-predict .category{flex:none}',
      '.dsh-predict .line{height:2px;width:22px;background:currentColor;flex:none;border-radius:2px}',
      '.dsh-predict .proposed{background:none;border-top:2px dashed currentColor;height:0}',
      '.dsh-predict .ready{background:light-dark(#5755bd,#b5b3ff)}',
      '.dsh-predict .preparing{background:#7584d4;animation:dsh-breathe 1.6s ease-in-out infinite alternate}',
      '@keyframes dsh-breathe{from{opacity:.35}to{opacity:1}}',
      '.dsh-predict:is([data-kind="followup"],[data-kind="echo"]){box-sizing:border-box;width:100%;max-width:720px;margin-inline:auto}',
      '.dsh-predict[data-kind="followup"]{flex-wrap:wrap;gap:3px 8px;background:linear-gradient(90deg,color-mix(in srgb,#7878d8 9%,transparent),transparent 94%);border-radius:10px;padding-inline:10px;animation:dsh-arrive .2s ease-out}',
      '.dsh-predict[data-kind="followup"] button.body{flex:1 1 150px;min-width:0}',
      '.dsh-predict .aside{flex-basis:100%;order:1;padding-inline-start:28px;font-size:12px;overflow-wrap:anywhere}',
      '.dsh-predict .aside summary{display:list-item;padding-inline:0}',
      '.dsh-predict .forecast{display:block;font-size:12px;border-inline-start:1px dashed currentColor;padding-inline-start:8px;margin-block:4px}',
      '@keyframes dsh-arrive{from{opacity:.65;transform:translateY(2px)}to{opacity:1;transform:none}}',
      '@media(prefers-reduced-motion:reduce){.dsh-predict .line,.dsh-predict[data-kind="followup"]{animation:none}}',
      '@container(max-width:390px){.dsh-predict:not([data-kind="echo"],[data-kind="followup"]) .category{display:none}.dsh-predict .line{width:12px}}',
    ].join('\n');

    // Only the mounted composer may admit an insertion. Never attach listeners
    // to DSH's transcript or copy selected text to the prediction service.
    const editors = new Map();
    const retired = new Set();
    function retire(key) {
      if (!key) return;
      retired.add(key);
      if (retired.size > 128) retired.delete(retired.values().next().value);
    }

    function privateText(text) {
      return /https?:\/\/|password\s*[:=]|(?:api[_-]?key|token|密钥|密码)\s*[:=：]|bearer\s+\S+|-----BEGIN |[\u0000-\u0008]/i.test(text);
    }

    function selectedText(props) {
      try {
        const text = props.readText?.()?.trim();
        if (text && text.length <= 80 && !privateText(text) && !/[\r\n]/.test(text)) return text;
      } catch { /* DSH may have released the selection. */ }
      return '';
    }

    function ExplainSelection(props) {
      const editor = editors.get(props.sessionId);
      const slot = editor?.current;
      if (!slot?.idle || !props.readText) return null;
      const text = selectedText(props);
      if (!text) return null;
      const prompt = /[\u3400-\u9fff]/.test(text)
        ? '请用一个具体的例子解释「' + text + '」。'
        : 'Could you explain “' + text + '” with a concrete example?';
      return h('button', { type: 'button', className: 'dsh-explain',
        style: { font: 'inherit', color: 'inherit', background: 'transparent', border: 0, cursor: 'pointer', padding: '4px 8px' },
        onPointerDown: e => e.preventDefault(),
        onClick: () => {
          const live = editors.get(props.sessionId)?.current;
          if (!live?.idle || live.rev !== slot.rev || live.cwd !== slot.cwd ||
              live.actions !== slot.actions || live.turn !== slot.turn || selectedText(props) !== text || live.composing.current) return;
          const span = capture(live.actions, '', live.rev);
          if (!span) return;
          try {
            if (live.actions.insertText(prompt, span) !== true) return;
            retire(live.turn);
            props.clearSelection?.();
            props.dismiss?.();
          } catch { /* Leave the native Quote action available. */ }
        },
      }, tr('举例解释', 'Explain with an example'));
    }

    // Read only the latest public exchange. Reasoning, raw tool arguments and
    // partial text never become suggestion material or leave the renderer.
    function latestExchange(chat, sessionId, cwd) {
      const order = chat?.timeline?.turnOrder;
      if (!Array.isArray(order) || !order.length) return null;
      const turn = order.at(-1);
      const boundary = chat.timeline.turns?.get?.(turn);
      const stream = chat?.legacy;
      if (!boundary?.start || !Array.isArray(stream?.nodes)) return null;
      if (!Number.isSafeInteger(boundary.start.seq)) return null;
      const key = JSON.stringify([sessionId, cwd, turn, boundary.start.seq]);
      const skip = { key, phase: 'skip' };
      const nodes = stream.nodes.slice(-64);
      const i = nodes.findLastIndex(n => n.kind === 'user');
      const user = nodes[i];
      const previousEnd = order.length > 1 ? chat.timeline.turns.get(order.at(-2))?.end?.seq : undefined;
      if (!user?.messageId || user.source?.kind !== 'user' || !Number.isSafeInteger(user.seq) ||
          (previousEnd != null && user.seq <= previousEnd) || !Array.isArray(user.content) ||
          !Number.isFinite(user.time) || user.time < instanceStartedAt ||
          user.content.some(b => b.type !== 'text')) return skip;
      const request = user.content.map(b => b.text).join(' ').trim();
      if (!request || request.length > 1800 || privateText(request) ||
          /^\s*[/!]|直接给我最终|只给(?:结论|答案)|不要追问|不用解释|just the answer|no follow[- ]?ups?/i.test(request)) return skip;
      const records = nodes.slice(i + 1);
      if (records.some(n => n.interrupted || ['steering', 'model-retry', 'turn-error', 'turn-max-tokens', 'command'].includes(n.kind))) return skip;
      const messages = records.filter(n => n.kind === 'assistant' && n.turn === turn);
      if (boundary.status === 'open') {
        if (messages.length || stream.runningCalls?.length ||
            stream.partial?.blocks?.some(b => b.kind === 'tool-call' || (b.kind === 'text' && b.text?.trim()))) return { key, phase: 'responding' };
        return { key, phase: 'waiting', request, start: boundary.start.time };
      }
      const last = messages.at(-1);
      if (boundary.status !== 'closed' || boundary.end?.data?.reason?.kind !== 'completed' ||
          !last?.messageId || !Number.isSafeInteger(last.seq) || last.seq <= user.seq || !Array.isArray(last.blocks) ||
          last.blocks.some(b => b.kind === 'tool-call') || stream.partial || stream.runningCalls?.length) return skip;
      let answer = '';
      for (const block of last.blocks) {
        if (block.kind !== 'text' || typeof block.text !== 'string') continue;
        answer += block.text.slice(0, 3000 - answer.length);
        if (answer.length >= 3000) break;
      }
      answer = answer.trim();
      if (!answer || privateText(answer) || !Number.isFinite(boundary.end.time)) return skip;
      return { key, phase: 'complete', request, answer, end: boundary.end.time };
    }

    function echoHint({ request, start }) {
      const parsed = interpret(request);
      const target = request.match(/(?:^|[\s"'“《])([\w\-\u3400-\u9fff.]{1,48}\.(?:js|ts|py|md|txt|json|csv))(?=$|[\s"'”》，。])/i)?.[1];
      const read = target && /读取|查看|检查|分析|read|inspect|review/i.test(request) &&
        !/禁止|不要|无需|不读|不看|不访问|do not|don't|without/i.test(request);
      const git = /git log|提交历史/i.test(request) && !/禁止|不要|无需|不查|do not|don't|without/i.test(request);
      if (!parsed.goal || !Number.isFinite(start) || (!read && !git && !parsed.complex)) return null;
      const label = [parsed.goal, parsed.constraints[0]?.slice(0, 32)].filter(Boolean).join(' · ');
      const tool = read ? tr('可能读取 ', 'May read ') + target : git ? tr('可能查询提交历史', 'May inspect commit history') : '';
      return { kind: 'echo', label, tool, until: start + 12000 };
    }

    function followUp({ request, answer, end }) {
      const zh = /[\u3400-\u9fff]/.test(request);
      const local = (cn, en) => zh ? cn : en;
      const confused = /没(?:听|看)?懂|不理解|听不明白|还是不明白|太抽象|confused|don't understand|too abstract/i.test(request);
      const term = answer.match(/(?:「|“|《|\*\*|\x60)([\p{L}\d _-]{2,26})(?:」|”|》|\*\*|\x60)/u)?.[1]?.trim();
      const concept = term || answer.match(/[\p{L}\d_-]{2,18}(?=是指|指的是| refers to| means )/u)?.[0];
      let prompt, note, anchor;
      const hasExample = /例如|比如|举例|for (?:example|instance)|such as/i.test(answer);
      if (confused && hasExample) {
        anchor = concept || local('刚才的解释', 'The explanation');
        prompt = local('能换个比喻，分两步说明吗？', 'Could you use an analogy and explain it in two steps?');
        note = local('从熟悉的事物开始，再联系到原来的概念。', 'Start with something familiar, then relate it to the original concept.');
      } else if (concept && hasExample) {
        anchor = concept;
        prompt = local('「' + concept + '」的适用边界在哪里？', 'When does “' + concept + '” stop applying?');
        note = local('可以试着找一个看似相似、结论却不同的反例。', 'Try a counterexample where a similar situation leads to a different outcome.');
      } else if (confused || concept) {
        anchor = concept || local('刚才的解释', 'The explanation');
        prompt = concept ? local('能用生活中的例子解释「' + concept + '」吗？', 'Could you illustrate “' + concept + '” with an everyday example?')
          : local('能换个比喻，分两步说明吗？', 'Could you use an analogy and explain it in two steps?');
        note = confused ? local('换一种讲法，从熟悉的场景开始。', 'Start with a familiar situation and work through it slowly.')
          : local('用一个具体场景检验这个概念的适用范围。', 'Try the concept in a concrete situation to see where it applies.');
      } else if (/权衡|取舍|优缺点|方案[一二AB]|trade-?offs?|pros and cons/i.test(answer)) {
        anchor = local('方案取舍', 'Trade-offs');
        prompt = local('在什么条件下应该换一个方案？', 'When would the other option work better?');
        note = local('可以比较成本、风险和切换条件。', 'Compare cost, risk and the conditions for switching.');
      } else if (/修复|回归|根因|异常|regression|root cause|bug fix/i.test(answer)) {
        anchor = local('验证修复', 'Verification');
        prompt = local('能给出覆盖这个问题的最小回归用例吗？', 'What minimal regression test would catch this issue?');
        note = local('先复现原问题，再验证修复结果。', 'Reproduce the original failure and check the fix.');
      } else if (/风险|局限|边界条件|limitation|risk|edge case/i.test(answer)) {
        anchor = local('适用边界', 'Limits');
        prompt = local('最容易忽略的边界情况是什么？', 'Which edge case is easiest to overlook?');
        note = local('检查前提不成立时会发生什么。', 'Consider what happens when an assumption fails.');
      }
      if (!prompt || request.includes(prompt) || answer.includes(prompt)) return null;
      return { kind: 'followup', label: prompt, insert: prompt, note, anchor, until: end + 90000 };
    }

    const canvasTitle = () => tr('未来画布', 'Future Canvas');
    function ForkIcon({ size = 20 }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, 'aria-hidden': true },
        h('path', { d: 'M5 7v10m0-2c0-6 14-1 14-8' }),
        ...[[5, 5], [19, 5], [5, 19]].map(([cx, cy]) => h('circle', { key: cx + ':' + cy, cx, cy, r: 2.3 })));
    }

    function registerCanvas(ctx) {
      // The native guide is the only entry point. No automatic rightbar open.
      const id = '@local/dsh-speculative/future-canvas';
      const name = 'sidebar.right.pane.tab';
      ctx.inject?.(['sidebarRightTabs'], child => {
        if (!child.sidebarRightTabs?.register) return;
        child.effect(() => child.sidebarRightTabs.register({
          id, kind: 'dsh-speculative-future', title: canvasTitle,
          guide: [{ id: 'canvas', title: canvasTitle, order: 65, icon: ForkIcon,
            description: () => tr('比较方向、检查材料与回看预测', 'Compare directions, materials and outcomes') }],
        }), 'dsh-speculative:canvas-type');
        child.effect(() => child.slots.inject(name, () => child.slots.register({ name, key: id }, CanvasTab)),
          'dsh-speculative:canvas-body');
      });
    }

    function CanvasTab({ sessionId, useTabInfo, useSessions }) {
      const { tab } = useTabInfo();
      const cwd = useSessions?.(s => s.byId[sessionId]?.cwd);
      return tab.visible && sessionId ? h(Canvas, { sessionId, cwd, key: JSON.stringify([sessionId, cwd]) }) : null;
    }

    const canvasStyles = [
      '.dsh-future .dsh-lab output{display:block;font-variant-numeric:tabular-nums;margin-block:10px}.dsh-future .lab-result{font-size:23px;color:var(--ink);letter-spacing:-.02em}.dsh-future .lab-track{height:7px;background:var(--wash);margin-block:4px;border-radius:3px;overflow:hidden}',
      '.dsh-future .lab-fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(115px,100%),1fr));gap:10px;margin-block:10px}.dsh-future .lab-fields label{font-size:12px;min-width:0}.dsh-future .lab-fields input{display:block;width:100%;font-size:13px;accent-color:var(--ink);margin-top:3px}.dsh-future .lab-fields [aria-invalid=true]{border-color:#bd8131}',
      '.dsh-future{height:100%;min-width:0;overflow:auto;box-sizing:border-box;overscroll-behavior:contain;padding:18px 16px 24px;font:inherit;font-size:13px;line-height:1.55;color:' + COLORS.text + ';overflow-wrap:anywhere;--line:' + COLORS.border + ';--ink:light-dark(#425cc5,#a9b9ff);--paper:var(--dsw-alias-bg-layer-1,Canvas);--wash:color-mix(in srgb,var(--ink) 9%,transparent)}',
      '.dsh-future *{box-sizing:border-box}.dsh-future .row{display:flex;align-items:center;gap:6px;flex-wrap:wrap}.dsh-future .between{justify-content:space-between}',
      '.dsh-future small{font-size:12px;color:' + COLORS.muted + '}.dsh-future strong{font-weight:600}.dsh-future .goal{font-size:16px;margin:8px 0 12px;white-space:pre-wrap}',
      '.dsh-future button,.dsh-future input{font:inherit;background:transparent;color:inherit;border:1px solid var(--line);border-radius:7px;padding:5px 9px;min-width:0}.dsh-future button{cursor:pointer;line-height:1.45;font-size:12px}',
      '.dsh-future button:disabled{opacity:.55;cursor:default}.dsh-future button:hover,.dsh-future button[aria-pressed=true]{background:var(--wash);color:var(--ink);border-color:var(--ink)}.dsh-future :focus-visible{outline:2px solid var(--ink);outline-offset:2px}',
      '.dsh-future .path{position:relative;padding:10px 0 10px 21px;margin-left:5px;border-left:1px solid var(--line)}.dsh-future .path:before{content:"";position:absolute;top:23px;left:0;width:16px;border-top:1px solid var(--line)}',
      '.dsh-future .path:after{content:"";width:7px;height:7px;position:absolute;top:20px;left:-4px;border-radius:50%;background:currentColor}.dsh-future .pull:after{background:var(--ink);box-shadow:0 0 0 4px var(--wash)}',
      '.dsh-future .pick{display:flex;text-align:left;gap:7px;padding:6px 8px;width:100%;border-color:transparent;font-weight:500;font-size:13px;overflow-wrap:anywhere}.dsh-future .pick b,.dsh-future .accent{color:var(--ink)}',
      '.dsh-future .info{margin:5px 0 8px 8px}.dsh-future .actions{margin-left:8px}.dsh-future details,.dsh-future .block{border-top:1px solid var(--line);padding:12px 0}.dsh-future summary{cursor:pointer;font-weight:500}',
      '.dsh-future .memory{margin-top:10px;overflow-wrap:anywhere}.dsh-future .memo{border-left:2px solid var(--ink);padding-left:10px;white-space:pre-wrap}.dsh-future .memory ol{padding-left:23px;margin:6px 0}.dsh-future .memory textarea,.dsh-future .memory pre{box-sizing:border-box;display:block;width:100%;font:inherit;line-height:1.5;padding:8px;border:1px solid var(--line);color:inherit;background:var(--wash);white-space:pre-wrap;overflow-wrap:anywhere;resize:vertical;margin:6px 0}',
      '.dsh-future .item{margin-top:9px}.dsh-future form{padding:10px 0}.dsh-future form input{flex:1 1 135px;padding:7px 8px}.dsh-future .warn{color:inherit;border-left:2px solid #bd8131;padding-left:7px}',
    ].join('');

    function canvasStatus(status) {
      const labels = {
        ready: ['已核验', 'Verified'], context: ['会话上下文', 'Session context'], pending: ['待准备', 'Pending'],
        unverified: ['未核验', 'Unverified'], archived: ['已收起', 'Set aside'], skipped: ['已跳过', 'Skipped'],
        failed: ['准备失败', 'Failed'], expired: ['已失效', 'Expired'], partial: ['部分就绪', 'Partial'],
        preparing: ['准备中', 'Preparing'], cancelling: ['正在取消', 'Stopping'], cancelled: ['已取消', 'Cancelled'],
        discovered: ['已定位', 'Located'], simulation: ['沙盘假设', 'What if'], priority: ['优先', 'First'],
        locked: ['已锁定', 'Pinned'], shared: ['共用材料', 'Shared'], likely: ['较相关', 'Likely'], alternative: ['备选', 'Alternative'],
        hit: ['命中', 'Matched'], changed: ['转向', 'Changed course'], unused: ['未采用', 'Unused'],
      };
      return tr(...(labels[status] ?? labels.unverified));
    }

    function impactText(key) {
      const impacts = {
        local: ['改用本地存储与计算。需确认多端同步和设备容量。', 'Use local storage and computation. Check sync and device capacity.'],
        server: ['可集中同步。需评估托管费用、权限与数据边界。', 'Centralized sync is possible. Review hosting costs, permissions and data boundaries.'],
        offline: ['需预先缓存依赖，联网步骤延后并处理同步冲突。', 'Cache dependencies, defer network steps and resolve sync conflicts.'],
        budget: ['先保留必要步骤，对比固定费用和按量费用。', 'Keep essential steps and compare fixed and usage costs.'],
        review: ['暂未识别具体影响。请对照原目标核对前提和验收条件。', 'Impact unknown. Check assumptions and acceptance criteria against the goal.'],
      };
      return tr(...impacts[key]);
    }

    function magneticField(paths, letter, selected) {
      // Elliptical rings keep the map readable in a narrow right pane. Distance
      // tracks intent confidence. Only a positive planner estimate enlarges a node.
      const nodes = paths.map((b, i) => {
        const angle = -Math.PI / 2 + i * 2 * Math.PI / paths.length;
        const scale = b.pull === 'priority' ? .59 : b.relevance === 'near' ? .72 : b.relevance === 'mid' ? .85 : 1;
        return { ...b, x: 151 + 128 * scale * Math.cos(angle), y: 85 + 66 * scale * Math.sin(angle) };
      });
      const edges = [];
      for (const [i, a] of nodes.entries()) {
        edges.push(h('line', { key: a.id, x1: 151, y1: 85, x2: a.x, y2: a.y, stroke: 'currentColor', opacity: .24 }));
        for (const b of nodes.slice(i + 1)) {
          const source = a.sources.includes(b.id) || b.sources.includes(a.id);
          if (source || a.tasks.some(task => b.tasks.includes(task))) {
            edges.push(h('line', { key: a.id + b.id, x1: a.x, y1: a.y, x2: b.x, y2: b.y,
              stroke: 'var(--ink)', strokeWidth: 1.5, strokeDasharray: source ? undefined : '3 4', opacity: .75 }));
          }
        }
      }
      return h('figure', { style: { margin: '6px 0 10px', textAlign: 'center' } },
        h('svg', { viewBox: '0 0 302 170', width: '100%', style: { display: 'block', maxHeight: 160 }, 'aria-hidden': true },
          ...[1, .72].map(scale => h('ellipse', { key: scale, cx: 151, cy: 85, rx: 128 * scale, ry: 66 * scale,
            stroke: 'currentColor', strokeOpacity: .12, fill: 'none' })),
          ...edges,
          h('circle', { cx: 151, cy: 85, r: 20, fill: 'var(--ink)' }),
          h('text', { x: 151, y: 89, fontSize: 11, fill: 'white', textAnchor: 'middle' }, tr('目标', 'Goal')),
          ...nodes.map(b => h('g', { key: b.id, transform: 'translate(' + b.x + ' ' + b.y + ')' },
            h('title', null, b.label),
            h('circle', { r: b.value === 'positive' ? 15 : 11, stroke: 'var(--ink)', strokeWidth: b.locked ? 3 : 1,
              fill: selected.includes(b.id) || b.pull === 'priority' ? 'var(--ink)' : 'var(--paper)' }),
            h('text', { y: 4, textAnchor: 'middle', fontWeight: 600, fontSize: 11,
              fill: selected.includes(b.id) || b.pull === 'priority' ? 'white' : 'var(--ink)' }, letter(b.id))))),
        h('figcaption', null, h('small', null, tr('近处更相关 · 大点预计可节时 · 虚线共用材料', 'Nearer means more relevant · Larger means potential savings · Dashes link shared work'))));
    }

    // Only fixed, local controls. No generated HTML, scripts, tool invocations
    // or backchannel from the widgets to the session or the draft.
    function labFor(goal) {
      if (!goal || /不要图|不用图|不要计算|无需计算|不要实验|仅文字|只要文字|no chart|no calculator/i.test(goal)) return;
      if (/房贷|按揭|住房贷款|mortgage/i.test(goal) && !/等额本金|提前还款|浮动利率|月利率|月息|日利率|日息|美元|港币|欧元|[$€]|组合贷|monthly (?:interest|rate)|daily rate/.test(goal)) {
        // This calculator supports whole years only. Never round a stated term down.
        if (/年\s*(?:半|零?\s*\d+\s*(?:个)?月)|\d+\s*个月|\d+\s*months?\b/i.test(goal)) return;
        const amount = goal.match(/(?:贷款|本金|房贷|按揭|贷)\s*(?:金额)?\s*[:：]?\s*(\d+(?:\.\d+)?)\s*(万|元)/);
        const rate = goal.match(/(?:年利率|利率|年息)\s*[:：]?\s*(\d+(?:\.\d+)?)\s*[%％]/);
        const years = goal.match(/(?:^|[^\d.])(\d{1,2})\s*年(?!利|息)/);
        const explicit = [amount && Number(amount[1]) * (amount[2] === '万' ? 10000 : 1), rate?.[1], years?.[1]];
        const example = !/\d/.test(goal);
        return { kind: 'mortgage', title: tr('房贷试算', 'Mortgage calculator'),
          fields: [tr('本金（元）', 'Principal (CNY)'), tr('年利率（%）', 'Annual rate (%)'), tr('期限（年）', 'Years')],
          values: example ? ['1000000', '3.1', '30'] : explicit.map(v => String(v ?? '')), example };
      }
      if (/匀速|速度.*(?:路程|时间)|路程.*速度|constant speed/i.test(goal) && !/加速|变速|减速|圆周|accelerat/i.test(goal)) {
        return { kind: 'motion', title: tr('匀速运动实验', 'Constant speed experiment'),
          fields: [tr('速度（米/秒）', 'Speed (m/s)'), tr('时间（秒）', 'Time (s)')], values: ['5', '10'], example: true };
      }
      if (/对比|比较|柱状图|条形图|compare|bar chart/i.test(goal)) {
        // Require a delimited numeric list. Never mix currencies, percentages
        // and counts or guess that parts of a date represent observations.
        // Keep thousands together before splitting observations. Ambiguous
        // bare groups such as 1,200,300 become one value, so no chart appears.
        const list = goal.split(/[：:]/).at(-1).trim().replace(/[。！!?？]$/, '')
          .replace(/(?<![\d.])\d{1,3}(?:,\d{3})+(?!\d)/g, n => n.replaceAll(',', ''))
          .split(/[,，、;；\n]/);
        if (list.length < 2 || list.length > 6) return;
        const rows = list.map(part => part.trim().match(/^([^\d.,+\-]{0,12}?)\s*([+-]?\d{1,10}(?:\.\d{1,4})?)\s*(件|元|万元|人|个|台|%|次|kg|km)?$/i));
        if (rows.some(r => !r || r[3] !== rows[0][3])) return;
        const unit = rows[0][3] || tr('数值', 'Value');
        return { kind: 'chart', title: tr('数据对比', 'Compare values'),
          fields: rows.map((r, i) => (r[1].trim() || String.fromCharCode(65 + i)) + ' (' + unit + ')'),
          values: rows.map(r => r[2]) };
      }
    }

    function InteractiveLab({ spec }) {
      const [values, update] = React.useState(spec.values);
      const loan = spec.kind === 'mortgage', motion = spec.kind === 'motion';
      const bounds = loan ? [[1, 1e10], [0, 100], [1, 100]] : motion ? [[0, 50], [0, 60]] : null;
      const invalid = (v, i) => {
        const [min, max] = bounds?.[i] || [-1e10, 1e10];
        return !/^[+-]?(?:\d+|\d*\.\d{1,6})$/.test(v) || Number(v) < min || Number(v) > max ||
          (loan && i === 2 && !Number.isInteger(Number(v)));
      };
      const numbers = values.map(Number);
      const fmt = n => n.toLocaleString('en-US', { maximumFractionDigits: 2 });
      const bar = (start, width, key) => h('div', { key, className: 'lab-track', 'aria-hidden': true },
        h('div', { style: { marginInlineStart: start + '%', width: width + '%', background: 'var(--ink)', height: '100%' } }));
      let result;
      if (values.some(invalid)) {
        result = h('small', null, loan ? tr('请核对本金、年利率和整年期限。', 'Check principal, rate and whole years.') : tr('请输入有效数值。', 'Enter valid values.'));
      } else if (loan) {
        const [principal, rate, years] = numbers;
        const months = years * 12, r = rate / 1200;
        const payment = r === 0 ? principal / months : principal * r / -Math.expm1(-months * Math.log1p(r));
        result = h('div', null, h('strong', { className: 'lab-result' }, '¥' + fmt(payment)),
          tr(' / 月', ' / month'), h('div', null, tr('总利息约 ', 'Total interest ≈ '), '¥' + fmt(Math.max(0, payment * months - principal))));
      } else if (motion) {
        const distance = numbers[0] * numbers[1];
        result = h('div', null, h('strong', { className: 'lab-result' }, fmt(distance) + ' m'),
          bar(0, distance / 30), h('small', null, '0 – 3,000 m'));
      } else {
        const low = Math.min(0, ...numbers), span = Math.max(0, ...numbers) - low || 1;
        result = numbers.map((n, i) => h('div', { key: i, className: 'item' },
          h('div', { className: 'row between' }, spec.fields[i], h('strong', null, values[i])),
          bar(100 * (Math.min(0, n) - low) / span, 100 * Math.abs(n) / span)));
      }
      return h('details', { className: 'dsh-lab', 'data-lab': spec.kind },
        h('summary', null, spec.title, h('small', null, tr(' · 本地互动', ' · Local preview'))),
        h('small', null, spec.example ? tr('示例参数，可调整。', 'Editable example values. ') : tr('请核对输入与单位。', 'Check inputs and units. '),
          loan ? tr('固定年利率，按月等额本息，不含其他费用。', 'Fixed annual rate, equal monthly payments, no other fees.')
            : motion ? tr('路程 = 速度 × 时间。', 'Distance = speed × time.') : tr('按同一单位比较，零为基准。', 'One unit, zero baseline.')),
        h('output', { 'aria-live': 'polite' }, result),
        h('div', { className: 'lab-fields' }, ...values.map((value, i) => h('label', { key: i },
          spec.fields[i], motion ? ' · ' + value : '',
          h('input', { type: motion ? 'range' : 'number', step: motion || loan && i === 2 ? 1 : 'any',
            min: bounds?.[i][0] ?? -1e10, max: bounds?.[i][1] ?? 1e10, value, 'aria-invalid': invalid(value, i),
            onKeyDown: e => e.stopPropagation(),
            onChange: e => { const next = e.target.value; update(old => old.map((v, j) => j === i ? next : v)); } })))),
        h('button', { type: 'button', onClick: () => update(spec.values) }, tr('还原参数', 'Reset values')));
    }

    function skillText(steps) {
      return [
        '---', 'name: dsh-workflow', 'description: Run my reviewed workflow when I explicitly request it.',
        'disable-model-invocation: true', 'user-invocable: true', '---', '',
        tr('# 我的工作流', '# My workflow'), '',
        tr('先确认本次目标、材料与权限。缺少输入时先询问。写入、联网或产生费用前分别征得同意。',
          'Confirm the goal, materials and permissions. Ask for missing inputs and obtain consent before writes, network access or charges.'), '',
        ...steps.map((step, i) => (i + 1) + '. ' + step), '',
        tr('说明结果和仍待确认的事项。', 'Report the result and any unresolved questions.'), '',
      ].join('\n');
    }

    function MemoryPanel({ memory: m, busy, send, verify, insert, requested }) {
      const available = m.pattern?.steps || m.recent;
      const started = (requested || m.requested) && available;
      const [mode, setMode] = React.useState(started ? 'edit' : '');
      const [draft, setDraft] = React.useState(started ? available.join('\n') : '');
      const [preview, setPreview] = React.useState('');
      const [error, setError] = React.useState('');
      const button = (title, run, disabled = false) => h('button', { type: 'button', disabled: busy || disabled, onClick: run }, title);
      const row = (...children) => h('div', { className: 'row item' }, ...children);
      const edit = steps => { setDraft(steps.join('\n')); setMode('edit'); setPreview(''); setError(''); };
      const steps = draft.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      const invalid = steps.length < 2 || steps.length > 6 || steps.some(s => s.length > 100);
      const cancel = button(tr('取消', 'Cancel'), () => setMode(''));
      const use = steps => insert(steps.map((s, i) => (i + 1) + '. ' + s).join('\n'));
      const same = m.workflow && JSON.stringify(m.workflow) === JSON.stringify(m.saved);
      const flow = (title, list) => list && h('div', { className: 'item' },
        h('strong', null, title),
        h('ol', null, ...list.map((s, i) => h('li', { key: i }, s))),
        row(button(tr('填入流程', 'Use workflow'), () => use(list)), button(tr('编辑', 'Edit'), () => edit(list))));
      // An export is a user-initiated download. No project path or executable
      // operation is accepted from the chat, workflow text or host API.
      const download = () => verify(() => {
        try {
          const url = URL.createObjectURL(new Blob([preview], { type: 'text/markdown;charset=utf-8' }));
          try {
            const link = document.createElement('a');
            link.href = url;
            link.download = 'SKILL.md';
            link.click();
          } finally { setTimeout(() => URL.revokeObjectURL(url), 10000); }
          setMode('');
        } catch { setError(tr('下载不可用，请复制预览内容。', 'Download unavailable. Copy the preview.')); }
      });
      return h('details', { className: 'memory', open: !!(started || m.pattern || m.next || m.workflow || m.inbox.length) },
        h('summary', null, tr('未来记忆', 'Future Memory'),
          h('small', null, ' · ', tr('收件箱 ', 'Inbox '), m.inbox.length,
            m.pattern && tr(' · 发现重复流程', ' · Repeated workflow'), m.saved && tr(' · 已保存', ' · Saved'))),
        m.next && h('div', { className: 'item' }, h('strong', { className: 'accent' }, tr('接下来可能要做', 'Likely next step')),
          h('div', null, m.next.text),
          row(h('small', null, tr('此前出现 ', 'Observed '), m.next.count, ' / ', m.next.total, tr(' 次', ' times after this action')),
            button(tr('填入草稿', 'Use in draft'), () => insert(m.next.text)))),
        h('div', { className: 'item' }, h('strong', null, tr('未来收件箱', 'Future inbox')),
          !m.inbox.length && h('small', null, tr(' · 暂存方向和中断任务仅本会话可见。', ' · Parked ideas and interruptions stay in this session.'))),
        ...m.inbox.map(item => h('div', { className: 'memo item', key: item.id },
          h('small', null, item.kind === 'resume' ? tr('上次未完成 · 继续前重新核对材料', 'Interrupted · recheck materials first') : tr('稍后处理', 'For later'),
            item.tools.length > 0 && ' · ' + item.tools.join(', ')),
          h('div', null, item.text),
          row(button(item.kind === 'resume' ? tr('恢复到草稿', 'Resume in draft') : tr('填入草稿', 'Use in draft'),
            () => insert(item.kind === 'resume' ? tr('请重新核对当前材料，继续未完成的任务：', 'Recheck current materials and resume:') + '\n' + item.text : item.text)),
          button(tr('移出收件箱', 'Dismiss'), () => send({ action: 'dismiss', id: item.id }))))),
        h('div', { className: 'block item' }, h('strong', null, tr('工作流', 'Workflow')),
          m.pattern && h('small', null, tr(' · 已重复 ', ' · Repeated '), m.pattern.count, tr(' 次', ' times')),
          available ? h('div', { className: 'item' }, available.join(' → ')) :
            h('small', null, tr(' · 连续完成两个可识别步骤后可起草。', ' · Complete two recognized steps to start a draft.')),
          available && mode !== 'edit' && row(button(tr('起草工作流', 'Draft workflow'), () => edit(available))),
          flow(same ? tr('已保存到工作区', 'Saved for workspace') : tr('本会话流程', 'Session workflow'), m.workflow),
          !same && flow(tr('此工作区已保存', 'Saved for workspace'), m.saved),
          h('small', null, tr('仅从已完成的步骤起草。不读取项目文件，不调用模型。使用时填入草稿。',
            'Drafted from completed steps without reading project files or calling a model. Review before sending.')),
          m.workflow && !mode && row(!same && button(tr('跨会话保存', 'Save across sessions'), () => setMode('save'), !m.available),
            button(tr('生成 Skill', 'Generate Skill'), () => setMode('skill'))),
          m.workflow && !m.available && h('small', null, tr('当前宿主不支持跨会话保存。', 'Workspace storage unavailable.')),
          mode === 'edit' && h('div', { className: 'item' },
            h('label', null, tr('每行一步，2 至 6 步，每步最多 100 字。请勿填写敏感信息。', '2–6 lines, up to 100 characters each. Omit sensitive data.'),
              h('textarea', { rows: 5, value: draft, maxLength: 606, disabled: busy, onKeyDown: e => e.stopPropagation(), onChange: e => setDraft(e.target.value) })),
            row(button(tr('仅本会话使用', 'Keep in session'), () => send({ action: 'workflow', steps }), invalid), cancel)),
          mode === 'save' && h('div', { className: 'warn item' },
            tr('将以上步骤存入 DSH 本地存储，替换此工作区的已存流程。清除学习记录可清空所有已存流程。',
              'Replace the saved workflow for this workspace in local DSH storage. Clearing learning removes all saved workflows.'),
            row(button(tr('确认跨会话保存', 'Confirm workspace save'), () => { setMode(''); send({ action: 'save', confirm: true, savedRevision: m.savedRevision }); }), cancel)),
          mode === 'skill' && h('div', { className: 'item' },
            tr('根据本会话流程在本地生成预览，不写文件。', 'Create a local preview from the session workflow. No file will be written.'),
            row(button(tr('确认生成预览', 'Confirm preview'), () => verify(() => { setPreview(skillText(m.workflow)); setMode('export'); })), cancel)),
          mode === 'export' && h('div', { className: 'item' },
            h('pre', null, preview),
            h('small', null, tr('保存到浏览器下载位置。检查后可手动放入项目 .dsh/skills/dsh-workflow/SKILL.md，仅手动调用。',
              'Saves to browser downloads. After review, place in .dsh/skills/dsh-workflow/SKILL.md for manual use.')),
            row(button(tr('确认下载 SKILL.md', 'Confirm SKILL.md download'), download), cancel)),
          error && h('small', { role: 'alert' }, error)));
    }

    function turnDetails(a, policy) {
      if (!a) return null;
      const parts = [];
      const count = (n, zh, en) => { if (n) parts.push(tr(zh, en) + ' ' + n); };
      count(a.idleReads, '空闲预读', 'Idle reads');
      count(a.adjustments, '画布调整', 'Canvas changes');
      count(a.exact, '完整复用', 'Exact reuse');
      count(a.range, '范围复用', 'Range reuse');
      count(a.native, '原生读取', 'Native reads');
      count(a.failed, '读取失败', 'Failed reads');
      if (Number.isFinite(a.elapsedMs)) parts.push(tr('正式读取共 ', 'Read time ') + a.elapsedMs + ' ms');
      if (a.inserted) parts.push(tr('已填入建议', 'Suggestion inserted'));
      if (a.dismissed) parts.push(tr('已关闭建议', 'Suggestion dismissed'));
      const name = { running: tr('进行中', 'In progress'), completed: tr('已完成', 'Completed'),
        failed: tr('未完成', 'Incomplete'), aborted: tr('已中断', 'Interrupted') }[a.outcome];
      return h('div', { className: 'item' },
        h('small', null, [name, ...parts].filter(Boolean).join(' · ')),
        policy?.reduced && h('div', null, h('small', null, tr('最近三次准备后均未复用，空闲时只安排一项任务。', 'No prepared hits after three attempts. Idle work is limited to one task.'))),
        policy?.quiet && h('div', null, h('small', null, tr('最近多次关闭建议，暂缓主动推荐。画布仍可使用。', 'Suggestions paused after repeated dismissals. Canvas stays available.'))));
    }

    function Canvas({ sessionId, cwd }) {
      const [data, setData] = React.useState(null);
      const [selection, select] = React.useState([]);
      const [text, setText] = React.useState('');
      const [notice, announce] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      const [flowRequest, setFlowRequest] = React.useState(0);
      const [magnet, setMagnet] = React.useState(false);
      const request = React.useRef(null);
      React.useEffect(() => {
        let disposed = false, timer, current, lastTurn, writing = false;
        const load = async (payload, verifyInsert) => {
          if (disposed || writing) return;
          clearTimeout(timer);
          current?.abort();
          const controller = current = new AbortController();
          if (payload || verifyInsert) { writing = true; setBusy(true); }
          try {
            const response = await fetch('/api/speculative/canvas?sessionId=' + encodeURIComponent(sessionId), {
              credentials: 'same-origin', signal: controller.signal,
              ...(payload ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) } : {}),
            });
            if (!response.ok) throw Error();
            const result = await response.json();
            if (disposed || controller !== current || result.sessionId !== sessionId) return;
            if (result.turn !== lastTurn) {
              lastTurn = result.turn;
              setFlowRequest(0);
              select([]); setText(''); announce('');
            }
            setData(result);
            if (verifyInsert) return verifyInsert(result);
            if (result.result === 'ok') {
              for (const refresh of refreshHints) refresh(sessionId);
              if (payload?.memory) setFlowRequest(0);
              select([]); setText(''); announce(payload?.memory?.action === 'save' ? tr('已保存到当前工作区', 'Saved for this workspace') : tr('画布已更新', 'Canvas updated'));
            } else if (result.result) {
              const messages = {
                clarify: ['请点选一个方向，合并时选两个。', 'Select one direction, or two to merge.'],
                stale: ['方向已更新，请重新选择。', 'Directions changed. Select again.'],
                unavailable: ['本地存储不可用，请重试。', 'Storage unavailable. Try again.'],
                limit: ['本轮方向或锁定数量已达上限。', 'Branch or pin limit reached.'],
                invalid: ['试试「保留」「取消」「合并」或「如果…」。', 'Try keep, cancel, merge or what if.'],
              };
              const problem = payload?.memory && ({
                invalid: ['请检查步骤长度、敏感内容或方向。', 'Check step length, sensitive content or direction.'],
                stale: ['记忆已更新，请重新检查。', 'Memory changed. Check again.'],
                limit: ['已达到工作区保存上限。', 'Workspace storage limit reached.'],
              })[result.result] || messages[result.result];
              announce(tr(...problem));
            }
          } catch {
            if (!disposed && controller === current) {
              setData(null);
              announce(tr('画布暂时不可用，稍后自动重试。', 'Canvas unavailable. Retrying shortly.'));
            }
          } finally {
            if (!disposed && controller === current) {
              if (writing) { writing = false; setBusy(false); }
              timer = setTimeout(() => load(), 4000);
            }
          }
        };
        request.current = load;
        load();
        return () => { disposed = true; request.current = null; clearTimeout(timer); current?.abort(); };
      }, [sessionId, cwd]);

      const root = (...children) => h('section', { className: 'dsh-future', 'aria-label': canvasTitle() },
        h('style', null, canvasStyles), ...children);
      if (!data?.goal) return root(h(ForkIcon, {}), h('div', { className: 'goal' }, canvasTitle()),
        h('small', { role: 'status' }, notice || (data
          ? tr('发送一条具体目标，画布会在本会话中展示后续方向。', 'Send a specific goal to see directions for this session.')
          : tr('正在读取当前目标…', 'Loading the goal…'))));
      const lab = labFor(data.goal);
      const branches = data.branches;
      const ids = selection.filter(id => branches.some(b => b.id === id));
      const action = (name, targets = ids) => request.current?.({ revision: data.revision, action: name, ids: targets });
      const button = (label, onClick, props = {}) => h('button', { type: 'button', onClick, disabled: busy, ...props }, label);
      const name = id => branches.find(b => b.id === id)?.label;
      const weight = ['priority', 'locked', 'shared', 'likely', 'alternative'];
      const live = branches.filter(b => !b.archived);
      if (magnet || data.folded) live.sort((a, b) => weight.indexOf(a.pull) - weight.indexOf(b.pull));
      const letter = id => String.fromCharCode(65 + branches.findIndex(b => b.id === id));
      const memory = data.memory;
      const sendMemory = change => request.current?.({ revision: data.revision, memory: { token: memory.token, ...change } });
      const verifyMemory = callback => request.current?.(null, fresh => {
        if (fresh.revision !== data.revision || fresh.memory?.token !== memory.token ||
            JSON.stringify(fresh.memory.saved) !== JSON.stringify(memory.saved)) {
          return announce(tr('记忆已更新，请重新检查。', 'Memory changed. Check again.'));
        }
        return callback();
      });
      const insert = (branch, fromMemory) => {
        const slot = editors.get(sessionId)?.current;
        const blocked = () => announce(tr('请等待会话空闲并清空输入框，再填入。', 'Wait for an idle session and an empty composer.'));
        if (!slot?.canvasIdle || slot.cwd !== cwd || slot.composing.current) return blocked();
        const prompt = fromMemory || [
          branch.origin || data.goal, branch.sources.length ? branch.sources.map(name).join(' + ') : branch.label,
          branch.conflicts.length ? tr('请先确认服务器约束冲突。', 'Confirm conflicting server constraints first.') : '',
          data.folded ? tr('直接给我最终方案，保留必要确认与权限步骤。', 'Give the final plan, retaining necessary confirmations and permissions.') : '',
        ].filter(Boolean).join('\n');
        // A clear, a new turn or another tab's edit can precede the next poll.
        // Use the tab's cancellable GET and recapture the editor after it returns.
        const applyDraft = fresh => {
          if (branch && (fresh.revision !== data.revision || !fresh.branches.some(b => b.id === branch.id && !b.archived))) {
            return announce(tr('方向已更新，请重新选择。', 'Directions changed. Select again.'));
          }
          const live = editors.get(sessionId)?.current;
          if (!live?.canvasIdle || live.cwd !== cwd || live.rev !== slot.rev ||
              live.actions !== slot.actions || live.composing.current) return blocked();
          const span = capture(live.actions, '', live.rev);
          try {
            if (span && live.actions.insertText(prompt, span) === true) {
              return announce(tr('已填入草稿，请检查后发送。', 'Draft inserted. Review before sending.'));
            }
          } catch { /* A native input transition can invalidate the captured range. */ }
          blocked();
        };
        return branch ? request.current?.(null, applyDraft) : verifyMemory(applyDraft);
      };
      const node = b => h('div', { key: b.id, className: 'path' + (magnet && b.pull !== 'alternative' ? ' pull' : ''), role: 'listitem' },
        button(h(React.Fragment, null, h('b', null, letter(b.id)), b.label), () => {
          if (ids.includes(b.id)) select(ids.filter(i => i !== b.id));
          else if (ids.length < 2) select([...ids, b.id]);
          else { announce(tr('请先取消一个选择。', 'Deselect one direction first.')); return; }
          announce('');
        }, { className: 'pick', 'aria-pressed': ids.includes(b.id) }),
        h('div', { className: 'info' },
          h('small', { className: b.status === 'ready' ? 'accent' : '' }, [canvasStatus(b.status), b.locked && canvasStatus('locked'),
            (magnet || b.pull === 'priority') && b.pull !== 'locked' && canvasStatus(b.pull),
            b.sources.length && tr('来自 ', 'From ') + b.sources.map(letter).join(' + ')].filter(Boolean).join(' · ')),
          b.origin && h('div', null, tr('原目标 · ', 'Earlier goal · '), b.origin),
          b.impact && h('div', null, impactText(b.impact)),
          b.conflicts.length > 0 && h('div', { className: 'warn' }, tr('待确认 · 是否允许使用服务器？', 'Conflict · Is a server allowed?'))),
        h('div', { className: 'row actions' },
          button(b.locked ? tr('解锁', 'Unpin') : tr('保留', 'Keep'), () => action(b.locked ? 'unlock' : 'lock', [b.id])),
          button(tr('优先', 'First'), () => action('prioritize', [b.id])),
          button(tr('取消', 'Cancel'), () => action('cancel', [b.id])),
          button(tr('填入草稿', 'Use in draft'), () => insert(b)),
          memory && button(tr('稍后', 'Later'), () => sendMemory({ action: 'keep', id: b.id }),
            { title: tr('放入未来收件箱', 'Keep in future inbox') })));
      const archived = branches.filter(b => b.archived);
      const paths = data.folded ? live.slice(0, 1) : live;
      const material = r => h('div', { className: 'item', key: r.id },
        h('small', { className: 'accent' }, r.owners.map(letter).join(' + '), ' → '),
        r.target, h('small', null, ' · ', r.capability === 'file.glob' ? tr('查找', 'Find') : tr('读取', 'Read'),
          ' · ', canvasStatus(r.status), r.dependsOn.length ? tr(' · 依赖查找结果', ' · After discovery') : ''));
      return root(
        h('div', { className: 'row between' },
          h('strong', { className: 'row' }, h(ForkIcon, {}), tr('当前目标', 'Current goal')),
          h('div', { className: 'row' },
            button(tr('磁场', 'Magnet'), () => setMagnet(!magnet), { 'aria-pressed': magnet, title: tr('优先显示锁定、共享或相关方向', 'Bring pinned, shared and likely paths closer') }),
            button(data.folded ? tr('展开', 'Expand') : tr('最终方案', 'Final plan'), () => action(data.folded ? 'expand' : 'fold')))),
        h('div', { className: 'goal' }, data.goal),
        turnDetails(data.activity, data.director),
        memory && !data.folded && h(MemoryPanel, { key: memory.token + ':' + flowRequest, memory, busy, send: sendMemory,
          requested: !!flowRequest, verify: verifyMemory, insert: prompt => insert(null, prompt) }),
        lab && !data.folded && h(InteractiveLab, { spec: lab, key: data.turn }),
        magnet && paths.length > 0 && magneticField(paths, letter, ids),
        data.folded ? h('small', null, tr('只显示首选方向。必要确认与权限请求仍保留。', 'Showing the first path. Confirmations and permission prompts stay visible.'))
          : h('small', null, tr('点击方向选中，选择两个可合并', 'Select a direction or pick two to merge')),
        h('div', { role: 'list' }, ...paths.map(node)),
        h('form', { onSubmit: e => {
          e.preventDefault();
          if (memory && !busy && /^(?:以后都(?:按|按照|用)这个流程来?|以后都这样做|生成工作流|保存这个流程|draft workflow)[。!！]?$/i.test(text.trim())) {
            setFlowRequest(n => n + 1); setText(''); announce(tr('请在未来记忆中检查流程。', 'Review the steps in Future Memory.'));
            return;
          }
          if (text.trim() && !busy) request.current?.({ text: text.trim(), ids, revision: data.revision });
        } },
          h('div', { className: 'row' },
            h('input', { value: text, maxLength: 180, disabled: busy, 'aria-label': tr('画布指令', 'Canvas command'),
              placeholder: tr('如果不使用服务器呢？', 'What if we go offline?'),
              onKeyDown: e => { e.stopPropagation(); if (e.key === 'Enter' && !e.nativeEvent?.isComposing && e.keyCode !== 229) {
                e.preventDefault(); e.currentTarget.form?.requestSubmit();
              } },
              onChange: e => setText(e.target.value) }),
            h('button', { type: 'submit', disabled: busy || !text.trim() }, tr('应用', 'Apply')),
            button(tr('合并', 'Merge'), () => action('merge'), { disabled: busy || ids.length !== 2 })),
          h('small', { role: 'status' }, notice || tr('仅本地 · 试试保留、取消或「如果…」沙盘推演', 'Local only · Try keep, cancel or what if'))),
        data.materials.length > 0 && h('div', { className: 'block' }, h('strong', null, tr('准备材料', 'Materials')), ...data.materials.map(material)),
        !data.folded && data.questions.length > 0 && h('details', null, h('summary', null, tr('未决问题', 'Open questions')),
          ...data.questions.map(q => h('div', { className: 'item', key: q }, q))),
        archived.length > 0 && h('details', null, h('summary', null, tr('已收起', 'Set aside'), ' · ', archived.length),
          ...archived.map(b => h('div', { className: 'row between item', key: b.id },
            h('span', null, letter(b.id), ' · ', b.label), button(tr('恢复', 'Restore'), () => action('restore', [b.id]))))),
        h('details', null, h('summary', null, tr('预测回放', 'Replay'), ' · ', data.replay.length),
          !data.replay.length && h('small', null, tr('下一次发送后可回看实际选择。', 'Send another message to see what happened.')),
          ...data.replay.map((r, i) => h('div', { className: 'block item', key: i },
            h('strong', null, r.goal), turnDetails(r.activity),
            ...r.suggestions.map((s, j) => h('div', { key: j }, s.label, h('small', null, ' · ', canvasStatus(s.outcome), ' · ', canvasStatus(s.status), s.learned && tr(' · 已学习', ' · Learned')))),
            h('div', { className: 'item' }, tr('实际发送 → ', 'Sent → '), r.actual)))));
    }

    function SpeculativeStatus(props = {}) {
      const { sessionId, inputActions } = props;
      const state = props.useInput?.(s => s);
      const session = props.useSession?.(s => s) ?? props.session;
      const pending = props.useSessionStatus?.(s => s.get(sessionId)?.pendingInteraction);
      const cwd = props.useSessions?.(s => s.byId[sessionId]?.cwd);
      const text = state?.draft ?? '';
      const revision = state?.draftRev;
      const [rewrite, setRewrite] = React.useState(null);
      const [checking, setChecking] = React.useState(null);
      const guidanceBusy = React.useRef(false);
      const [composing, setComposing] = React.useState(false);
      const [override, setOverride] = React.useState(null);
      const stats = useStatsPoll();
      const [hidden, setHidden] = React.useState(null);
      const [stable, setStable] = React.useState(null);
      const [delta, setDelta] = React.useState('');
      const previous = React.useRef(null);
      const current = React.useRef(null);
      const insertion = React.useRef(null);
      const displayed = React.useRef('');
      const composingNow = React.useRef(false);
      const returnFocus = React.useRef(null);
      React.useEffect(() => {
        controls.add(setOverride);
        const start = e => { if (e?.target?.closest?.('.dsh-guide')) return; composingNow.current = true; setComposing(true); };
        const end = () => { composingNow.current = false; setComposing(false); };
        globalThis.document?.addEventListener('compositionstart', start, true);
        globalThis.document?.addEventListener('compositionend', end, true);
        return () => {
          controls.delete(setOverride);
          globalThis.document?.removeEventListener('compositionstart', start, true);
          globalThis.document?.removeEventListener('compositionend', end, true);
          // DSH may dispose the entire dock on navigation instead of changing
          // sessionId in place. Retire only a question that was actually shown.
          retire(current.current?.conversationKey);
          current.current = null;
        };
      }, []);
      React.useEffect(() => { if (stats) setOverride(null); }, [stats]);
      const ordinary = plainInput(state) && !composing && !pending;
      const published = useDraft(sessionId, ordinary ? text : '', revision, state?.phase);
      const optedIn = (override ?? stats?.nextIntent?.proactiveHints) === true && !['off', 'shadow'].includes(stats?.nextIntent?.mode);
      React.useEffect(() => { setRewrite(null); }, [sessionId, cwd, revision, optedIn]);
      const safeEditor = !!sessionId && ordinary && !session?.removed &&
        !session?.promptError && !session?.lastAgentError && !session?.pendingSubmissions?.length &&
        !session?.subagent && !session?.awaitingFirstTurn && !session?.loadingOlder && !session?.openError;
      const available = safeEditor && optedIn;
      const enabled = available && !session?.running;
      const chat = props.useChat?.(s => optedIn && !text ? s : null);
      const exchange = latestExchange(chat, sessionId, cwd);
      const turnKey = exchange?.key;
      const editor = React.useRef(null);
      editor.current = { canvasIdle: safeEditor && !session?.running && !text, idle: enabled && !text, rev: revision, cwd, turn: turnKey, actions: inputActions, composing: composingNow };
      React.useEffect(() => {
        editors.set(sessionId, editor);
        return () => { if (editors.get(sessionId) === editor) editors.delete(sessionId); };
      }, [sessionId]);
      // Keep dismissals through remounts. Do not revive a hint after typing,
      // switching workspaces, scrolling back, or replaying an interrupted turn.
      const seen = React.useRef(null);
      React.useEffect(() => {
        if (seen.current && (text || !optedIn || session?.loadingOlder || seen.current !== turnKey)) {
          retire(seen.current);
          seen.current = null;
        }
        if (turnKey && available && !text) seen.current = turnKey;
      }, [sessionId, turnKey, text, optedIn, available, session?.loadingOlder]);
      const [quietTurn, setQuietTurn] = React.useState(null);
      const waiting = available && !text && session?.running && exchange?.phase === 'waiting';
      React.useEffect(() => {
        if (!waiting) { setQuietTurn(null); return; }
        const timeout = setTimeout(() => setQuietTurn(turnKey), 350);
        return () => clearTimeout(timeout);
      }, [turnKey, waiting]);
      const data = usePrediction(sessionId, revision, enabled && published, stats, cwd);

      React.useEffect(() => {
        if (!enabled || !text) { previous.current = null; setDelta(''); setStable(null); return; }
        const timer = setTimeout(() => {
          const intent = interpret(text);
          const diff = difference(previous.current?.sessionId === sessionId && previous.current.cwd === cwd ? previous.current.intent : null, intent);
          previous.current = { sessionId, cwd, intent };
          setDelta(diff);
          setStable({ sessionId, cwd, revision, text });
        }, 165);
        return () => clearTimeout(timer);
      }, [enabled, sessionId, cwd, revision, text]);
      React.useEffect(() => {
        if (!delta) return;
        const timer = setTimeout(() => setDelta(''), 4000);
        return () => clearTimeout(timer);
      }, [delta]);
      React.useEffect(() => {
        const item = insertion.current;
        if (!item) return;
        if (item.sessionId !== sessionId) { insertion.current = null; return; }
        if (state?.phase !== 'plain') { item.sending = true; return; }
        if (revision === item.revision) return;
        if (!text || text === item.base) {
          if (!item.sending && item.id) postSuggestionEvent(sessionId, item.id, 'abandoned');
          insertion.current = null;
        } else if (item.id && item.result !== text && !item.edited) {
          item.edited = true;
          postSuggestionEvent(sessionId, item.id, 'edited');
        }
      }, [sessionId, revision, state?.phase, text]);

      const settled = !text || (stable?.sessionId === sessionId && stable.cwd === cwd && stable.revision === revision && stable.text === text);
      let choice = enabled && settled ? chooseHint(text, data, delta) : null;
      if (!text && chat) {
        const eligible = turnKey && !retired.has(turnKey);
        if (waiting && quietTurn === turnKey && eligible) choice = echoHint(exchange);
        else if (enabled && eligible && exchange.phase === 'complete') {
          if (stats?.nextIntent?.activity && !data) choice = null;
          else if (!choice?.directed && !data?.director?.manual) choice = followUp(exchange) || choice;
        } else choice = null;
        if (choice?.until && choice.until <= Date.now()) choice = null;
      }
      if (data?.director?.quiet && !['question', 'change', 'divergence', 'correction', 'status'].includes(choice?.kind)) {
        choice = choice?.state ? { kind: 'status', label: '', state: choice.state } : null;
      }
      const key = JSON.stringify([sessionId, cwd, revision, turnKey, data?.director?.revision, choice?.kind === 'next' ? data?.turnId : null, choice?.id, choice?.kind, choice?.label, choice?.guidance?.token]);
      const ignored = hidden?.sessionId === sessionId && (hidden.key === key ||
        (choice?.id && choice.id === hidden.id) || (hidden.until > Date.now() && choice?.kind === hidden.kind));
      const hint = ignored ? null : choice;
      const span = hint?.insert && capture(inputActions, text, revision);
      const actionable = hint?.insert && !!span;
      const visible = !!hint && (!hint.insert || actionable) && (!hint.insert || text.length + hint.insert.length <= MAX_TEXT);
      const next = visible && hint.kind === 'next';
      const placeholder = usePlaceholder(sessionId, next && hint.label.length <= 48 ? hint.label : '');
      current.current = visible ? { key, text, revision, sessionId, inputActions, conversationKey: turnKey } : null;
      React.useEffect(() => {
        if (!visible || !hint.until) return;
        const timer = setTimeout(() => setHidden({ sessionId, key }), Math.max(0, hint.until - Date.now()));
        return () => clearTimeout(timer);
      }, [key, visible, hint?.until]);
      React.useEffect(() => {
        const impression = hint?.id ? key : data?.director?.revision;
        if (visible && hint.insert && impression && displayed.current !== impression) {
          displayed.current = impression;
          postSuggestionEvent(sessionId, hint.id, 'displayed', data?.director?.revision);
        }
      }, [visible, key]);
      if (!visible) return null;

      const event = name => { if (hint.insert) postSuggestionEvent(sessionId, hint.id, name, data?.director?.revision); };
      const hide = () => {
        if (!text) retire(turnKey);
        const origin = returnFocus.current;
        returnFocus.current = null;
        if (origin?.sessionId === sessionId && origin.element.isConnected) {
          try { origin.element.focus({ preventScroll: true }); } catch { /* editor unmounted */ }
        }
        current.current = null;
        setHidden({ sessionId, key, id: hint.id, kind: hint.kind, until: Date.now() + 5000 });
      };
      const progress = hint.state === 'ready' ? tr('材料已就绪', 'Prepared') :
        hint.state === 'preparing' ? tr('正在准备', 'Preparing') : '';
      if (hint.guidance) {
        const g = hint.guidance;
        const editing = rewrite?.key === key;
        const content = editing ? rewrite.value.trim() : hint.insert;
        const pending = checking === key;
        const valid = () => current.current?.key === key && current.current.inputActions === inputActions &&
          !composingNow.current && !guidanceBusy.current;
        const respond = async action => {
          if (!valid()) return;
          const alive = current.current;
          if (action === 'dismiss') { event('dismissed'); hide(); }
          guidanceBusy.current = true;
          setChecking(key);
          let verified = false;
          try {
            const response = await fetch('/api/speculative/guidance', {
              method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ sessionId, instanceId, revision, token: g.token, action }),
            });
            verified = response.ok && (await response.json()).valid === true;
          } catch { /* Leave the user's draft intact. */ }
          finally { guidanceBusy.current = false; setChecking(null); }
          if (action === 'dismiss' || !valid() || alive.text !== current.current.text) return;
          if (!verified) { hide(); return; }
          const caret = capture(inputActions, text, revision);
          if (!caret || caret.start !== span.start || !content || text.length + content.length > MAX_TEXT) return;
          try {
            if (inputActions.insertText(content, caret) === true) { event('inserted'); hide(); }
          } catch { /* Host changed selection or editor state during verification. */ }
        };
        const names = {
          recall: tr('之前的要求', 'Earlier request'), divergence: tr('范围核对', 'Scope check'),
          need: tr('可能遗漏', 'Possible omission'), task: tr('补充步骤', 'Next step'),
          correction: tr('上次的纠正', 'Previous correction'), adapt: tr('回答形式', 'Format'),
          capability: tr('可用能力', 'Try this'),
        };
        const control = (label, onClick, extra) => h('button', { type: 'button', disabled: pending,
          onMouseDown: e => e.preventDefault(), onClick, ...extra }, label);
        return h('div', { className: 'dsh-predict dsh-guide', 'data-kind': g.kind, role: 'group',
          'aria-label': tr('写作前核对', 'Draft review') },
          h('style', null, hintCSS),
          h('div', { className: 'guide-title', role: 'status' },
            h('strong', null, names[g.kind]), h('span', null, g.label), progress && h('small', null, progress)),
          h('div', { className: 'guide-reason' }, g.reason),
          editing ? h('input', { 'aria-label': tr('改写补充内容', 'Edit suggested text'), value: rewrite.value, maxLength: 200,
            onChange: e => setRewrite({ key, value: e.target.value }), disabled: pending,
            onKeyDown: e => {
              e.stopPropagation();
              if (e.nativeEvent?.isComposing || e.keyCode === 229) return;
              if (e.key === 'Escape') setRewrite(null);
              if (e.key === 'Enter') { e.preventDefault(); if (content) respond('correct'); }
            } }) : h('div', { className: 'guide-preview' }, hint.insert.replace(/^[，, ]+/, '')),
          h('div', { className: 'guide-buttons' },
            control(editing ? tr('插入改写', 'Insert edit') : tr('填入草稿', 'Use in draft'), () => respond(editing ? 'correct' : 'verify'),
              { disabled: pending || !content || text.length + content.length > MAX_TEXT }),
            control(editing ? tr('取消改写', 'Cancel edit') : tr('改写', 'Edit'), () => setRewrite(editing ? null : { key, value: hint.insert })),
            control(tr('忽略', 'Dismiss'), () => respond('dismiss'), { title: tr('本会话不再提示这一项', 'Mute this suggestion in this session') })));
      }

      const accept = async () => {
        const valid = () => {
          const live = current.current;
          return live && live.key === key && live.text === text && live.inputActions === inputActions &&
            !composingNow.current && !(hint.until && hint.until <= Date.now());
        };
        if (!valid()) return;
        if ((hint.id || hint.kind === 'followup') && data?.director?.revision) {
          // A separate tab can cancel or reprioritize a branch while the
          // composer still holds its previous recommendation.
          try {
            const query = new URLSearchParams({ sessionId, draftInstance: instanceId, draftRevision: String(revision) });
            const response = await fetch('/api/speculative/next-intents?' + query, { credentials: 'same-origin' });
            const fresh = response.ok && await response.json();
            if (!valid()) return;
            if (fresh?.sessionId !== sessionId || fresh.director?.revision !== data.director.revision ||
                fresh.director.quiet || fresh.draftPreview?.revision !== revision ||
                fresh.draftPreview?.instanceId !== instanceId ||
                (hint.id && !fresh.predictions?.some(p => p.id === hint.id && p.description === text + hint.insert)) ||
                (!hint.id && (fresh.director.manual || fresh.predictions?.some(p => p.source?.includes('session-transition'))))) {
              hide(); return;
            }
          } catch { return; }
        }
        event('clicked');
        const caret = capture(inputActions, text, revision);
        let ok = false;
        if (caret && caret.start === span.start && text.length + hint.insert.length <= MAX_TEXT) {
          try { ok = inputActions.insertText(hint.insert, span) === true; } catch { /* stale or locked */ }
        }
        hide();
        if (!ok) { event('failed'); return; }
        insertion.current = { sessionId, revision, id: hint.id, base: text, result: text + hint.insert };
        event('inserted');
      };
      const labels = {
        echo: tr('我的理解', 'My reading'), followup: tr('可以追问', 'Follow-up'),
        next: tr('建议', 'Suggestion'), refine: tr('表达建议', 'Refine'), completion: tr('补全', 'Complete'),
        question: tr('待确认', 'Clarify'), attachment: tr('附件建议', 'Attachment'),
        intent: tr('我的理解', 'My reading'), change: tr('目标变化', 'Changed'), status: '',
      };
      const title = placeholder ? tr('采用建议', 'Use suggestion') : hint.label;
      return h('div', { className: 'dsh-predict', 'data-kind': hint.kind, role: 'group', 'aria-label': tr('输入建议', 'Input suggestion'),
        onFocusCapture: e => {
          if (e.currentTarget.contains(e.relatedTarget)) return;
          const element = e.relatedTarget;
          returnFocus.current = element?.isContentEditable && element.hasAttribute('data-composer-input')
            ? { element, sessionId } : null;
        } },
        h('style', null, hintCSS),
        h('i', { className: 'line ' + (hint.state || 'proposed'), 'aria-hidden': true }),
        h('span', { role: 'status', 'aria-live': 'polite', 'aria-atomic': true, className: progress ? '' : 'category' },
          progress || (placeholder ? '' : labels[hint.kind])),
        actionable ? h('button', { type: 'button', className: 'body', onMouseDown: e => e.preventDefault(),
          'aria-label': tr('插入 ', 'Insert ') + hint.insert, onClick: accept }, title)
          : hint.details?.length ? h('details', { className: 'body' }, h('summary', null, title),
            hint.details.filter(d => d !== title).map(d => h('div', { key: d }, d)))
          : h('span', { className: 'body' }, title,
            hint.tool ? h('span', { className: 'forecast' }, tr('工具预测 · ', 'Tool forecast · ') + hint.tool) : null),
        hint.note ? h('details', { className: 'aside', key },
          h('summary', null, tr('换个角度 · ', 'Explore · ') + hint.anchor), h('div', null, hint.note)) : null,
        actionable && hint.details?.length ? h('details', { className: 'body' },
          h('summary', null, tr('查看约束', 'Constraints')), hint.details.map(d => h('div', { key: d }, d))) : null,
        h('button', { type: 'button', 'aria-label': tr('关闭建议', 'Dismiss suggestion'),
          onClick: () => { if (current.current?.key === key) { event('dismissed'); hide(); } } }, '×'));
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
            padding: '4px 14px',
            borderInlineStart: '2px solid ' + COLORS.border,
            display: 'flex',
            flexDirection: 'column',
            gap: '2px',
          },
        },
        React.createElement('span', { style: { fontSize: '12px', color: COLORS.muted } }, label),
        React.createElement(
          'span',
          { style: { fontSize: '22px', fontWeight: 600, fontVariantNumeric: 'tabular-nums', color: COLORS.text } },
          key === 'saved' && !countOf(value) ? tr('暂无样本', 'No samples') : numberText(value),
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

    function PluginSettings(props) {
      const saved = props && props.savedSettings && typeof props.savedSettings === 'object' ? props.savedSettings : {};
      const [mode, setMode] = React.useState(saved.mode || 'balanced');
      const [concurrency, setConcurrency] = React.useState(saved.backgroundConcurrency || 2);
      const network = saved.allowNetworkPrediction === true;
      const extraModel = saved.allowExtraModelPrediction === true;
      const [localLearning, setLocalLearning] = React.useState(saved.localLearning !== false);
      const [proactiveHints, setProactiveHints] = React.useState(saved.proactiveHints === true);
      const [status, setStatus] = React.useState('');
      const [saving, setSaving] = React.useState(false);
      const current = props && typeof props.settings === 'object' && props.settings !== null ? props.settings : {};
      const config = {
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
        if (saving) return;
        setSaving(true);
        setStatus(tr('正在保存…', 'Saving…'));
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
          }).then((response) => {
            if (!response.ok) throw new Error('Settings unavailable');
            return response.json();
          }).then(result => {
            for (const notify of controls) notify(result.settings.proactiveHints === true);
            setStatus(result.persisted ? tr('设置已保存', 'Settings saved') : tr('已保存，本次运行有效', 'Saved in memory'));
          })
            .catch(() => setStatus(tr('保存失败，请重试', 'Save unavailable'))).finally(() => setSaving(false));
        } catch {
          setSaving(false);
          setStatus(tr('保存失败，请重试', 'Save unavailable'));
        }
      };
      const clearLearning = () => {
        try {
          fetch('/api/speculative/privacy/clear', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
            .then((response) => response.json())
            .then(result => {
              for (const refresh of refreshHints) refresh();
              setStatus(result.cleared ? tr('已清除学习记录', 'Learned preferences cleared') : tr('工作流清除失败，请重试', 'Could not clear workflows. Retry.'));
            })
            .catch(() => setStatus(tr('清除失败，请重试', 'Clear unavailable')));
        } catch {
          setStatus(tr('清除失败，请重试', 'Clear unavailable'));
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
              padding: '6px 14px',
              borderRadius: '8px',
              border: '1px solid transparent',
              fontWeight: active ? 600 : 400,
              background: active ? 'color-mix(in srgb, #6574db 16%, transparent)' : 'transparent',
              color: active ? COLORS.text : COLORS.muted,
              cursor: 'pointer',
              fontSize: '12px',
            },
          },
          label,
        );
      return React.createElement(
        'section',
        { 'aria-label': 'Speculative settings', style: { display: 'grid', gap: '14px', minWidth: 0 } },
        h('style', null, '.spec-row{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;line-height:1.55}.spec-row input{accent-color:#5364cc;min-height:18px;min-width:18px}.spec-row small{display:block;font-size:12px;color:var(--dsw-alias-label-secondary,inherit)}'),
        h('label', { className: 'spec-row' },
          h('span', null, h('strong', null, tr('输入补全与下一步建议', 'Completions and next-step hints')),
            h('small', null, tr('在本地核对遗漏和之前的要求，显示工具预测与追问。采用只填入草稿。', 'Local checks for missing steps and earlier requests, tool forecasts and follow-ups. Review drafts before sending.'))),
          h('input', { type: 'checkbox', checked: proactiveHints, onChange: e => setProactiveHints(e.target.checked) })),
        h('label', { className: 'spec-row' },
          h('span', null, tr('从建议反馈中学习', 'Learn from suggestions'),
            h('small', null, tr('根据成功完成的步骤和主动关闭记录调整排序，开启未来记忆。', 'Enable Future Memory and rank suggestions using completed steps and dismissals.'))),
          h('input', { type: 'checkbox', checked: localLearning, onChange: e => setLocalLearning(e.target.checked) })),
        h('div', { className: 'spec-row', style: { paddingTop: '14px', borderTop: '1px solid ' + COLORS.border } },
          tr('准备模式', 'Preparation mode'),
          h('div', { role: 'group', 'aria-label': tr('准备模式', 'Preparation mode'), style: { padding: '3px', borderRadius: '10px', background: 'color-mix(in srgb, currentColor 5%, transparent)' } },
            option(tr('保守', 'Conservative'), mode === 'conservative', () => { setMode('conservative'); setConcurrency(1); }, 'conservative'),
            option(tr('均衡', 'Balanced'), mode === 'balanced', () => { setMode('balanced'); setConcurrency(2); }, 'balanced'),
            option(tr('积极', 'Aggressive'), mode === 'aggressive', () => { setMode('aggressive'); setConcurrency(4); }, 'aggressive'))),
        h('label', { className: 'spec-row' }, tr('后台并发上限（受模式限制）', 'Concurrency limit (capped by mode)'),
          h('input', { type: 'number', min: 1, max: 8, value: concurrency,
            onChange: e => setConcurrency(Math.max(1, Math.min(8, Number(e.target.value) || 1))),
            style: { width: '64px', borderRadius: '7px', padding: '5px', color: 'inherit', background: COLORS.surface, border: '1px solid ' + COLORS.border } })),
        React.createElement('details', null,
          React.createElement('summary', { style: { cursor: 'pointer', fontSize: '12px' } }, tr('设置诊断 · JSON', 'Settings diagnostics · JSON')),
          React.createElement('button', { type: 'button', onClick: copy, style: { padding: '4px 10px', borderRadius: '6px', border: `1px solid ${COLORS.border}`, background: COLORS.surface, color: COLORS.text, cursor: 'pointer', fontSize: '12px' } }, tr('复制 JSON', 'Copy JSON')),
          React.createElement('pre', { style: { margin: 0, padding: '10px', overflow: 'auto', fontSize: '11px' } }, json)),
        React.createElement('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' } },
          React.createElement('button', { type: 'button', onClick: save, disabled: saving, style: { padding: '8px 16px', borderRadius: '8px', border: 'none', background: '#4b58bd', color: '#fff', cursor: 'pointer', fontSize: '12px' } }, tr('保存设置', 'Save settings')),
          h('small', null, tr('清除范围包括所有工作区已保存的流程，已下载的 Skill 文件不受影响。', 'Clearing also resets workflows saved for all workspaces. Downloaded Skill files are unaffected.')),
          React.createElement('button', { type: 'button', onClick: clearLearning, style: { padding: '7px 12px', borderRadius: '6px', border: `1px solid ${COLORS.border}`, background: COLORS.surface, color: COLORS.text, cursor: 'pointer', fontSize: '12px' } }, tr('清除学习记录', 'Clear learned preferences')),
          h('span', { role: 'status' }, status),
        ),
      );
    }

    function SpeculativeDashboard() {
      const stats = useStatsPoll();
      const pageStyle = {
        display: 'flex',
        flexDirection: 'column',
        gap: '20px',
        padding: '20px clamp(12px, 4%, 28px) 32px',
        maxWidth: '740px',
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
        React.createElement('h2', { style: { margin: 0, fontSize: '20px', fontWeight: 600 } }, tr('预测加速', 'Speculative acceleration')),
        React.createElement(
          'span',
          { style: { color: COLORS.muted, fontSize: '12px' } },
          stats && typeof stats.version === 'string' ? `v${stats.version}` : '',
        ),
      );

      if (!stats) {
        return React.createElement(
          'section',
          { style: pageStyle, 'aria-label': 'Speculative acceleration dashboard' },
          header,
          React.createElement('div', { style: { color: COLORS.muted } }, tr('正在读取运行数据…', 'Waiting for host statistics…')),
        );
      }

      const reuse = objectOf(stats.reuse);
      const hits = countOf(reuse.exactHits) + countOf(reuse.rangeHits) + countOf(objectOf(stats.gitReuse).exactHits)
        + countOf(stats.committedResults?.readHits) + countOf(stats.committedResults?.gitHits);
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
        metricCard(tr('复用次数', 'Reuse hits'), hits, 'hits'),
        metricCard(tr('预读结果', 'Prefetched results'), prefetched, 'prefetched'),
        metricCard('Stale drops', staleDrops, 'stale'),
        metricCard('Active jobs', activeJobs, 'active'),
        metricCard(tr('记录节省时间（毫秒）', 'Tracked saved ms'), objectOf(stats.performance).trackedSavedMs, 'saved'),
        metricCard('Scheduler work ms', objectOf(stats.scheduler).totalDurationMs ?? objectOf(stats.performance).schedulerTotalDurationMs, 'work'),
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
      const predictionStatus = countOf(idleInfo.busy) > 0 ? 'Preparing' : countOf(objectOf(stats.scheduler).queued) > 0 ? 'Queued' : 'Predicted';
      const intentSessions = objectOf(nextIntent.sessions);
      const intentFeedback = objectOf(nextIntent.feedback);
      const activity = objectOf(nextIntent.activity);
      const currentPredictionRows = [
        [tr('回放中的正式读取', 'Reads in replay'), tr('预读复用 ', 'Prepared hits ') + countOf(activity.preparedHits),
          tr('原生读取 ', 'Native ') + countOf(activity.native) + ' · ' + tr('失败 ', 'Failed ') + countOf(activity.failed)],
        [tr('累计读取耗时', 'Total read time'), Number.isFinite(activity.elapsedMs) ? activity.elapsedMs + ' ms' : '—',
          tr('当前和近期轮次 ', 'Current and recent turns ') + countOf(activity.turns)],
        [tr('建议出现的轮次', 'Turns with suggestions'), countOf(activity.displayed),
          tr('填入 ', 'Inserted ') + countOf(activity.inserted) + ' · ' + tr('关闭 ', 'Dismissed ') + countOf(activity.dismissed)],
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
        h('div', { style: { color: COLORS.muted, fontSize: '13px' } },
          stats.settings?.enabled === false ? tr('插件已停用', 'Plugin disabled') : tr('插件已启用', 'Plugin enabled'),
          stats.settings?.extraModelCallsPerTurn === 0 && stats.settings?.networkPrediction === false
            ? tr(' · 本地预测，不额外调用模型', ' · Local predictions, no extra model calls')
            : tr(' · 请在诊断中核对网络与模型配置', ' · Check network and model settings in diagnostics')),
        h('h2', { style: { margin: 0, fontSize: '15px' } }, tr('输入与隐私', 'Personalization settings')),
        h(PluginSettings, { key: 'plugin-settings', settings: objectOf(stats.settings), savedSettings: objectOf(stats.dashboardSettings) }),
        h('h2', { style: { margin: 0, fontSize: '15px' } }, tr('本次运行', 'Work overview')),
        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,140px),1fr))', gap: '8px' } }, [cards[0], cards[1], cards[4]]),
        h('details', { style: { borderTop: '1px solid ' + COLORS.border, minWidth: 0, paddingTop: '12px' } },
          h('summary', { style: { cursor: 'pointer', fontWeight: 600 } }, tr('诊断与详细统计', 'Technical details')),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: '14px', paddingTop: '15px' } },
          h('div', { style: { display: 'flex', flexWrap: 'wrap' } }, [cards[2], cards[3], cards[5]]),
        React.createElement(
          'a',
          {
            href: '/api/speculative/diagnostics',
            download: 'dsh-speculative-diagnostics.json',
            style: { color: COLORS.accent, fontSize: '12px', textDecoration: 'none' },
          },
          tr('下载诊断', 'Download diagnostics'),
        ),
          h('strong', null, 'Current predictions'),
          tableBlock('Next-step predictions (aggregate)', ['Metric', 'Value', 'Status'], currentPredictionRows, 'next-intents'),
          h('strong', null, 'Privacy & learning'),
          tableBlock('Learned preferences', ['Intent', 'Accepted', 'Rejected'], privacyRows, 'learned-preferences'),
          h('span', null, 'Reported model tokens (all activity) ' + numberText(objectOf(stats.cost).totalTokens) + ' · Persistent learning ' + Boolean(stats.settings?.persistentLearning) + ' · Network prediction ' + Boolean(stats.settings?.networkPrediction)),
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
        )),
      );
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        slots = ctx.slots;
        try { registerCanvas(ctx); } catch { /* Optional right sidebar. */ }
        ctx.slots.inject('conversation.input.dock', () =>
          ctx.slots.register(
            {
              name: 'conversation.input.dock',
              id: 'dsh-speculative-predictive',
              order: 20,
            },
            SpeculativeStatus,
          ),
        );
        // Optional child slot contributed by the native Quote plugin.
        try {
          ctx.slots.inject('conversation.chat.selection-actions', () =>
            ctx.slots.register({ name: 'conversation.chat.selection-actions', id: 'dsh-speculative-example', order: 80 }, ExplainSelection));
        } catch { /* Quote is optional. Keep the composer and dashboard available. */ }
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
