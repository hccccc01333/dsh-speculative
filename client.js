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
        let selected = (!preview && hint?.kind === 'refine') || (state === 'ready' && hint?.kind === 'attachment') ? null : hint;
        const impact = preview?.impact;
        if (!guide && impact?.revision && impact.expiresAt > now && data.director?.revision && !data.director.manual &&
            typeof impact.text === 'string' && impact.text.startsWith(text) && impact.text.length <= 96) {
          const insert = impact.text.slice(text.length);
          if (insert) selected = { kind: 'completion', label: insert, insert, impact: impact.revision, until: impact.expiresAt };
        }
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
      return { kind: 'next', directed: data.director?.manual || item.source?.includes('session-transition') || item.source?.includes('document-task'),
        label: item.description, insert: item.description, id: item.id,
        state: ready ? 'ready' : running ? 'preparing' : '', until: Math.min(data.expiresAt, item.expiresAt || Infinity, plan?.expiresAt || Infinity) };
    }

    function alreadyAnswered(answer, key) {
      // Do not repeat an analysis, contradict a correction or present a
      // speculative local result after the assistant asks for clarification.
      if (/有误|不正确|无法|请确认|数据不足|不一致|incorrect|insufficient|please confirm/i.test(answer)) return true;
      return ({
        share: /占比|百分比|比重|[%％]|percentage|shares?\b/i,
        total: /合计|总计|平均|总量|总和|total|average|mean\b/i,
        spread: /相差|差额|差值|差距|多\s*\d|少\s*\d|difference|spread/i,
        pending: /待办|未完成|还需|进行中|pending|open tasks|remaining/i,
        owners: /负责人|分工|各自负责|by owner|assigned to/i,
      })[key]?.test(answer) ?? true;
    }

    function resultFeedback(sessionId, revision, item, event) {
      return fetch('/api/speculative/intent-feedback', { method: 'POST', credentials: 'same-origin',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({
          sessionId, draftInstance: instanceId, draftRevision: revision, revision: item.revision, key: item.key, event,
        }) }).catch(() => {});
    }

    function useDraft(sessionId, draft, revision, phase, optedIn, dialogueMode, dialogueTurn) {
      const burst = React.useRef(null);
      const [published, setPublished] = React.useState('');
      const active = phase === 'plain';
      const eligible = active && (draft.trim().length >= MIN_CHARS ||
        (optedIn && /^(继续|检查|审查|验证|回归)$/.test(draft)) ||
        /^(占比|差额|差值|合计|均值|待办|分工)$/.test(draft.trim()));
      const signature = JSON.stringify({ sessionId, instanceId, instanceStartedAt, revision, dialogueMode, dialogueTurn,
        phase: active ? 'plain' : 'busy', rawPhase: phase, text: eligible && dialogueMode && dialogueMode !== 'private' ? draft : '' });
      React.useEffect(() => {
        if (dialogueMode === 'private') { burst.current = null; setPublished(''); }
        if (!dialogueMode && eligible && burst.current?.id !== sessionId) burst.current = { id: sessionId, start: Date.now() };
        if (!sessionId || !Number.isSafeInteger(revision) || !dialogueMode || dialogueMode === 'private' || phase === 'adjudicating') return;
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
        return () => {
          clearTimeout(timer); controller.abort();
          if (eligible && ['collaborate', 'guide'].includes(dialogueMode)) {
            void fetch(ROUTE, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ sessionId, instanceId, revision, dialogueTurn, withdraw: true }) }).catch(() => {});
          }
        };
      }, [signature]);
      return published === signature;
    }

    function promptFeedback(sessionId, turn, revision, receipt, action) {
      if (!receipt) return;
      return fetch('/api/speculative/model-prompt', {
        method:'POST', credentials:'same-origin', headers:{'content-type':'application/json'},
        body:JSON.stringify({sessionId, instanceId, turn, revision, receipt, action}),
      }).then(async r => r.ok && (await r.json())?.ok === true).catch(() => false);
    }

    // The request survives the transition from a streaming answer to a closed
    // turn, but never a new editor revision, workspace or session.
    function useModelPrompt(enabled, sessionId, turn, revision, basis, multi) {
      const [result, setResult] = React.useState(null);
      React.useEffect(() => {
        setResult(null);
        if (!enabled || globalThis.document?.visibilityState === 'hidden') return;
        const controller = new AbortController();
        const cancel = () => controller.abort();
        const hidden = () => { cancel(); setResult(null); };
        globalThis.document?.addEventListener('visibilitychange', hidden);
        const timer = setTimeout(async () => {
          const { signal } = controller;
          if (signal.aborted) return;
          let final = false;
          const receive = value => {
            if (signal.aborted || final) return;
            const preview = typeof value?.preview === 'string';
            const prompt = preview ? value.preview : value?.prompt;
            if (typeof prompt !== 'string' || !prompt || prompt.length > 160 || privateText(prompt)) return;
            final = !preview;
            setResult({ basis, prompt, preview, receipt:value.receipt, until:value.expiresAt });
          };
          try {
            const response = await fetch('/api/speculative/model-prompt', {
              method: 'POST', credentials: 'same-origin', signal,
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ sessionId, instanceId, revision, turn, ...(multi ? {stream:true} : {}) }),
            });
            if (!response.ok) return;
            if (!response.headers?.get('content-type')?.includes('ndjson')) {
              receive(await response.json());
              return;
            }
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = '';
            while (!signal.aborted) {
              const {done, value} = await reader.read();
              if (done) break;
              const lines = (buffer + decoder.decode(value, {stream:true})).split('\n');
              buffer = lines.pop();
              for (const line of lines) if (line) receive(JSON.parse(line));
            }
          } catch { /* Keep local fallback. */ }
          finally { if (!final && !signal.aborted) setResult(null); }
        }, multi ? 120 : 260);
        return () => {
          clearTimeout(timer);
          globalThis.document?.removeEventListener('visibilitychange', hidden);
          cancel();
        };
      }, [enabled, sessionId, turn, revision, basis, multi]);
      return enabled && result?.basis === basis ? result : null;
    }

    function usePrediction(sessionId, revision, enabled, refresh, cwd, streaming, visualTurn) {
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
        if (Number.isSafeInteger(visualTurn)) query.set('visualTurn', String(visualTurn));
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
          if (valid && (streaming || data.draftPreview.dialogue?.phase === 'streaming' || data.draftPreview.state === 'preparing' || data.draftPreview.pending ||
            data.plans?.some(p => p.status === 'preparing'))) timer = setTimeout(update, streaming ? 850 : 350);
        };
        update();
        return () => { controller.abort(); clearTimeout(timer); };
      }, [sessionId, revision, enabled, refresh, cwd, changes, streaming, visualTurn]);
      return enabled && response?.cwd === cwd && response?.sessionId === sessionId && response.draftPreview?.revision === revision ? response : null;
    }

    function usePlaceholder(sessionId, question, inline = false) {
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
            }, () => h('span', { style: { color: 'light-dark(#536791,#b9c9eb)' } }, inline ? question : tr('建议 · ', 'Suggestion · ') + question));
            setMounted(question);
            return () => { remove(); if (live) setMounted(''); };
          });
        } catch { setMounted(''); }
        return () => { live = false; if (typeof dispose === 'function') dispose(); };
      }, [sessionId, question, inline]);
      return !!question && mounted === question;
    }

    const glyphs = {
      branch: 'M5 4v11a4 4 0 0 0 4 4h10M5 6a4 4 0 0 0 4 4h10m-3-3 3 3-3 3m0 3 3 3-3 3',
      copy: 'M9 9h11v12H9zM15 6V3H4v12h2',
      insert: 'M16 4l4 4M4 20l4.5-1L20 7.5 16.5 4 5 15.5 4 20Zm9 0h7',
      close: 'M6 6l12 12M18 6 6 18',
      check: 'm4 12 5 5 11-11',
      arrow: 'M20 5v8a2 2 0 0 1-2 2H4m6-6-6 6 6 6',
      file: 'M5 3h9l5 5v13H5zM14 3v6h5M9 13h6M9 17h4',
      tune: 'M3 7h3m4 0h11M3 17h11m4 0h3M6 4v6h4V4zM14 14v6h4v-6z',
      history: 'M3 11a9 9 0 1 1 2 7M3 5v6h6m3-4v6l4 2',
      inbox: 'M3 14 6 4h12l3 10v6H3zM3 14h5l2 3h4l2-3h5',
      pin: 'm14 3 7 7-3 1-5 5-1 4-8-8 4-1 5-5zM8 16l-5 5',
      idea: 'M3 12h5a4 4 0 0 0 4-4V5m0 14v-3a4 4 0 0 1 4-4h5M7 17l10-10',
      collapse: 'm5 5 7 6 7-6M5 19l7-6 7 6',
      expand: 'm5 9 7-6 7 6M5 15l7 6 7-6',
      add: 'M5 12h14M12 5v14',
    };
    function Cue({ icon, size = 16 }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', stroke: 'currentColor', fill: 'none',
        strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: false },
        h('path', { d: glyphs[icon] }));
    }
    const cue = (icon, size) => h(Cue, { icon, size });
    const uiBase = `
      /* Motion always belongs to the object that changed. No moving targets. */
      .dsh-measure{display:flex;gap:2px;height:6px;margin:8px 0;color:var(--ink)}
      .dsh-measure i{background:currentColor;border-radius:2px}
      .dsh-measure.difference{border-inline:2px solid;background:linear-gradient(currentColor,currentColor) center/100% 1px no-repeat}
      .dsh-continue .text-edit{min-width:0}
      .dsh-continue .text-edit textarea{width:100%}
      .dsh-strand{overflow-wrap:anywhere}
      .dsh-trace .entry[data-tone=ready] .dsh-strand span{border-bottom-style:solid}
      .dsh-trace .entry[data-fx="26"] .dsh-strand span{border:0;border-inline-start:4px solid var(--ink);padding-inline:8px;background:var(--soft)}
      .dsh-trace .entry[data-fx="59"] b{border-inline-start:2px solid var(--sub);padding-inline-start:6px}
      .dsh-trace .entry[data-fx="13"] b::before{content:"";display:inline-block;width:8px;height:8px;border-radius:50%;border:2px double;margin-inline-end:6px}
      .dsh-trace .entry[data-fx="30"] .dsh-strand span{border:none}
      @media(prefers-reduced-motion:no-preference){
        .dsh-measure,.dsh-dialogue .steps i,.dsh-trace .entry[data-fx="18"] b,.dsh-work .chain li::after,.dsh-trace .entry[data-fx="15"] b{animation:dsh-fold .24s ease-out both}
        .dsh-run footer strong,.dsh-trace .entry[data-fx="13"] b::before,.dsh-work tbody tr,.dsh-future .memory ol li,.dsh-work .chain li .badge{animation:dsh-join .18s ease-out}
        .dsh-work tbody tr:first-child{animation:none}
        .dsh-work tbody tr:nth-child(n+3){animation-delay:55ms}
      }
      @keyframes dsh-join{from{opacity:.15;transform:translateX(-5px) scaleX(.84)}}
      @keyframes dsh-unfold{from{opacity:.25;transform:translateY(3px)}}
      @keyframes dsh-withdraw{from{opacity:0;transform:scaleX(2.4)}}
      @keyframes dsh-weave{from{stroke-dashoffset:1}to{stroke-dashoffset:0}}
      @keyframes dsh-ink{from{box-shadow:inset 0 -2px var(--ink);background:var(--wash)}}
      @keyframes dsh-fold{from{clip-path:inset(0 46%);opacity:.25}}
      @keyframes dsh-fill{from{transform:scaleX(0)}}
      .dsh-future .material-line:before{content:"";height:2px;background:var(--ink);display:block;width:2em;margin-block-end:3px}
      .dsh-trace .route{display:flex;align-items:center;gap:8px;flex-wrap:wrap;line-height:1.45;padding-block:5px;min-width:0}
      .dsh-trace .route svg{color:var(--ink);flex:none;max-width:8vw}
      .dsh-trace .route .roles{display:grid;gap:2px;max-width:48%;color:var(--ink)}
      .dsh-trace .route .roles span{padding-inline:6px;border-inline-start:2px solid var(--ink);background:var(--soft)}
      .dsh-trace .route .roles span:only-child{color:var(--text)}
      .dsh-trace .route .end{max-width:48%;border-block-end:1px dashed var(--ink)}
      .dsh-trace .route[data-tone=used] .end{color:var(--ink);border-bottom-style:solid}
      .dsh-trace .route[data-tone=lost] .end{text-decoration:line-through}
      .dsh-continue .numeric{display:block;position:relative;height:4px;background:var(--soft);margin:3px 4px;border-radius:2px;overflow:hidden}
      .dsh-continue .numeric i{display:block;height:100%;background:var(--ink)}
      .dsh-continue .numeric[data-sign=negative] i{background:light-dark(#ac5b1f,#ffb782)}
      .dsh-continue .part:has(:checked){background:var(--soft)}
      .dsh-settings .capacity{display:flex;gap:3px;max-width:132px;margin-block-start:8px}
      .dsh-settings .capacity i{height:4px;flex:1;background:var(--wash);border-radius:3px}
      .dsh-settings .capacity i.live{background:var(--ink)}
      .dsh-future .ledger{display:flex;gap:5px 10px;flex-wrap:wrap;padding-block:4px}
      .dsh-future .ledger small{border-inline-start:2px solid var(--ink);padding-inline-start:6px}
      .dsh-future .path[data-state=preparing] .branch{border-inline-start:2px dashed var(--ink);padding-inline-start:8px}
      .dsh-future .path[data-state=ready] .branch{border-inline-start:2px solid var(--ink);padding-inline-start:8px}
      .dsh-future .path:is([data-state=expired],[data-state=failed]) .info{color:light-dark(#974417,#ffb780)}
      .dsh-future .memory summary::after{content:"";flex:none;width:7px;height:7px;border:1px solid var(--sub);border-radius:50%}
      .dsh-future .memory[data-mode=on] summary::after{background:var(--ink);border-color:var(--ink)}
      .dsh-future .memory[data-mode=paused] summary::after{border-radius:0;border-width:0 2px;width:3px}
      .dsh-future .replay{margin-inline-start:3px;border-inline-start:1px solid var(--line);padding-inline-start:12px}
      .dsh-future .replay>strong:before{content:"";display:inline-block;width:7px;height:7px;border-radius:50%;background:var(--ink);margin-inline: -16px 9px}
      .dsh-future .memo{border-inline-start:2px solid var(--ink);padding-inline-start:9px}
      .dsh-continue .loan-ratio{height:7px;background:var(--wash);overflow:hidden;border-radius:3px;margin-block:7px}
      .dsh-continue .loan-ratio i{height:100%;display:block;background:var(--ink)}
      .dsh-lab[data-lab=motion] .lab-track{overflow:visible}
      .dsh-lab[data-lab=motion] .lab-track div{position:relative}
      .dsh-lab[data-lab=motion] .lab-track div:after{content:"";position:absolute;inset-inline-end:-4px;top:50%;transform:translateY(-50%);background:var(--ink);width:9px;height:9px;border-radius:50%}
      @media(prefers-reduced-motion:no-preference){
        .dsh-dialogue .pieces:has(.piece+.piece) .piece{border-image:linear-gradient(var(--ink),transparent) 1}
        .dsh-guide .guide-reason{border-inline-start:1px dashed var(--ink);padding-inline-start:8px}
        .dsh-predict[data-kind=echo] .body{background:linear-gradient(var(--ink),var(--ink)) left bottom/100% 1px no-repeat}
        .dsh-work[data-work=edit] .text-edit{animation:dsh-unfold .18s ease-out}
        .dsh-future .workspace-memory[open] .item,.dsh-future .memory[open] .memo,.dsh-future .material-line{animation:dsh-unfold .18s ease-out}
        .dsh-work .chain li:focus-within .badge,.dsh-continue .options input:checked{animation:dsh-join .18s ease-out}
        .dsh-trace .route svg path,.dsh-future svg[data-map] line:not([stroke-dasharray]){stroke-dasharray:1;animation:dsh-weave .32s ease-out both}
        .dsh-trace .route .end,.dsh-trace .route .roles,.dsh-predict[data-kind=echo] .body,.dsh-dialogue .piece,.dsh-continue .plan,.dsh-work .chain li,.dsh-future .memo,.dsh-future .ledger small,.dsh-future .replay,.dsh-future .path.lead .kicker,.dsh-future .memory pre,.dsh-guide .guide-preview{animation:dsh-unfold .2s ease-out both}
        .dsh-continue .plan+.plan,.dsh-dialogue .piece+.piece{animation-delay:55ms}
        .dsh-predict:is([data-kind=change],[data-kind=correction],[data-kind=divergence]) .body,.dsh-future .path .info [data-impact],.dsh-work .part:has(:checked),.dsh-work .total,.dsh-lab .lab-result,.dsh-continue .options label:has(:checked),.dsh-future .path .pick[aria-pressed=true],.dsh-continue[data-kind=prepared] .prompt,.dsh-settings .choices button[aria-pressed=true]{animation:dsh-ink .32s ease-out}
        .dsh-work[data-merged=true] textarea,.dsh-work .join,.dsh-continue[data-kind=handoff] header,.dsh-future .memory .warn,.dsh-future .memory summary:after{animation:dsh-fold .21s ease-out}
        .dsh-work .numeric i,.dsh-continue .loan-ratio i,.dsh-settings .capacity .live,.dsh-future .material-line:before,.dsh-lab .lab-track>div{animation:dsh-fill .24s ease-out;transform-origin:left;transition:width .21s ease-out,margin-inline-start .21s ease-out}
        .dsh-work[data-work=edit] textarea:focus,.dsh-work td input:focus,.dsh-continue .options label,.dsh-future .path .pick{transition:background-color .16s ease-out}
      }

      :is(.dsh-future,.dsh-predict,.dsh-settings,.dsh-continue) {
        --ink:light-dark(#305dca,#a9c4ff); --on-ink:light-dark(#fff,#132856);
        --line:var(--dsw-alias-border-l1,color-mix(in srgb,currentColor 14%,transparent));
        --soft:color-mix(in srgb,var(--ink) 8%,transparent);
        --wash:color-mix(in srgb,var(--ink) 14%,transparent);
        --sub:var(--dsw-alias-label-secondary,light-dark(#606978,#b0b6c3));
        --text:var(--dsw-alias-label-primary,light-dark(#20242d,#f0f2f6));
        --hover:color-mix(in srgb,var(--text) 5%,transparent);
        box-sizing:border-box; min-width:0; font:inherit; color:var(--text); overflow-wrap:anywhere;
      }
      :is(.dsh-future,.dsh-predict,.dsh-settings,.dsh-continue) :focus-visible {outline:2px solid var(--ink);outline-offset:2px}
      :is(.dsh-future,.dsh-predict,.dsh-settings,.dsh-continue) svg {flex:none;vertical-align:middle}
      :is(.dsh-future,.dsh-predict) :is(button,summary) {cursor:pointer;min-height:30px;font:inherit;color:inherit;border-radius:8px;text-align:start}
      :is(.dsh-future,.dsh-predict) button {border:0;background:none;padding:5px 9px;display:inline-flex;align-items:center;justify-content:center;gap:6px;max-width:100%}
      :is(.dsh-future,.dsh-predict) button:disabled {opacity:.48;cursor:default}
      :is(.dsh-future,.dsh-predict) :is(button:enabled,summary):hover {background:var(--hover)}
      :is(.dsh-future,.dsh-predict) button[aria-pressed=true] {color:var(--ink);background:var(--wash)}
      :is(.dsh-future,.dsh-predict) :is(button.primary,.guide-buttons button:first-child) {background:var(--ink);color:var(--on-ink);font-weight:500;padding:6px 13px;border-radius:9px}
      :is(.dsh-future,.dsh-predict) :is(button.primary,.guide-buttons button:first-child):enabled:hover {background:color-mix(in srgb,var(--ink) 90%,var(--text))}
      :is(.dsh-future,.dsh-predict) :is(input,textarea) {font:inherit;min-width:0;padding:8px 10px;border-radius:9px;background:transparent;border:1px solid var(--line);color:var(--text)}
    `;
    const hintCSS = uiBase + `
      .dsh-predict {
        display:flex;align-items:center;flex-wrap:wrap;gap:3px 6px;container-type:inline-size;
        width:100%;margin:0 auto 4px;padding:5px 7px;font-size:13px;line-height:1.5;
        color:var(--sub);border-radius:14px;background:var(--soft)
      }
      .dsh-predict {width:calc(100% - 32px)}
      .dsh-predict .line {display:grid;place-items:center;width:25px;height:26px;color:var(--ink);flex:none}
      .dsh-predict .preparing svg {animation:dsh-breathe .36s ease-in-out 2 alternate}
      @keyframes dsh-breathe {from{opacity:.42}to{opacity:1}}
      @media(prefers-reduced-motion:reduce){.dsh-predict .preparing svg {animation:none}}
      .dsh-predict [role=status] {font-size:12px;color:var(--ink)}
      .dsh-predict [role=status]:empty {display:none}
      .dsh-predict .body {min-width:0;flex:1 1 110px;overflow-wrap:anywhere;color:var(--text);line-height:1.55}
      .dsh-predict button.body {justify-content:space-between;gap:8px;padding:4px 6px;font-weight:500}
      .dsh-predict button.body svg {color:var(--ink)}
      .dsh-predict button[data-prefix] {justify-content:flex-start;gap:0;color:var(--ink)}
      .dsh-predict button[data-prefix]::before {content:attr(data-prefix);color:var(--sub);white-space:pre;overflow:hidden;text-overflow:ellipsis;max-width:42%;font-weight:400}
      .dsh-predict button[data-prefix] svg {margin-inline-start:auto}
      .dsh-predict button.body:hover {color:var(--ink);background:var(--wash)}
      .dsh-predict .dismiss {margin-inline-start:auto;padding:5px;min-width:30px;color:var(--sub)}
      .dsh-predict .aside,.dsh-predict details.body {flex:1 0 100%;order:1;font-size:12px;padding-inline:8px}
      .dsh-predict summary {display:flex;align-items:center;gap:6px}
      .dsh-predict summary:before {content:"";height:5px;width:5px;transform:rotate(45deg);border:solid currentColor;border-width:1px 1px 0 0}
      .dsh-predict details[open]>summary:before {transform:rotate(135deg)}
      .dsh-predict .forecast {display:block;font-size:12px;color:var(--sub)}
      .dsh-predict.dsh-guide {display:grid;grid-template-columns:minmax(0,1fr);padding:12px 14px;gap:5px}
      .dsh-guide .guide-title,.dsh-guide .guide-buttons {display:flex;gap:5px 10px;align-items:center;flex-wrap:wrap}
      .dsh-guide strong {color:var(--ink);font-weight:600}
      .dsh-guide .guide-title,.dsh-guide .guide-preview {color:var(--text);font-size:14px}
      .dsh-guide .guide-reason {font-size:12px}
      .dsh-guide .guide-preview {padding:7px 0;font-weight:500}
      .dsh-guide .guide-buttons {margin-top:3px}
      .dsh-guide .guide-buttons button:last-child {margin-inline-start:auto}
      @container(max-width:365px){.dsh-predict .category {display:none}.dsh-predict .body {flex-basis:60px}}
    `;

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
      const trace = slot.feedback?.includes(text);
      const prompt = trace ? (/[\u3400-\u9fff]/.test(text)
        ? '找出支持「' + text + '」的访谈原话，注明出处。' : 'Find the original feedback supporting “' + text + '” and cite its source.')
        : /[\u3400-\u9fff]/.test(text)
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
      }, h('style',null,'@media(prefers-reduced-motion:no-preference){.dsh-explain{animation:dsh-explained .24s ease-out}@keyframes dsh-explained{from{box-shadow:inset 0 -2px currentColor}}}'), trace ? tr('查找原话', 'Find evidence') : tr('举例解释', 'Explain with an example'));
    }

    // Read only the latest public exchange. Reasoning, raw tool arguments and
    // hidden blocks are never included. Only public prose can enter a preview.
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
          /^\s*[/!]|直接给我最终|只给(?:结论|答案)|不要追问|不用解释|(?:不要|不用|无需)(?:再)?(?:建议|推荐|预测)|no suggestions|just the answer|no follow[- ]?ups?/i.test(request)) return skip;
      const records = nodes.slice(i + 1);
      if (records.some(n => n.interrupted || ['steering', 'model-retry', 'turn-error', 'turn-max-tokens', 'command'].includes(n.kind))) return skip;
      const messages = records.filter(n => n.kind === 'assistant' && n.turn === turn);
      if (boundary.status === 'open') {
        const visible = stream.partial?.blocks?.slice?.(-24);
        if (!stream.runningCalls?.length && Array.isArray(visible) && !visible.some(b => b.kind === 'tool-call')) {
          const prose = visible.filter(b => b.kind === 'text' && typeof b.text === 'string')
            .map(b => b.text.slice(0, 3000)).join('').slice(0, 3000).trim();
          if (prose && !privateText(prose)) return { key, phase: 'responding', turn, request, answer: prose };
        }
        if (messages.length || stream.runningCalls?.length ||
            stream.partial?.blocks?.some(b => b.kind === 'tool-call' || (b.kind === 'text' && b.text?.trim()))) return { key, phase: 'responding', turn };
        return { key, phase: 'waiting', turn, request, start: boundary.start.time };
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
      if (!answer || privateText(answer) || /<[^>\n]{0,12}DSML\b/i.test(answer) || !Number.isFinite(boundary.end.time)) return skip;
      return { key, phase: 'complete', request, answer, end: boundary.end.time, turn, seq: last.seq };
    }

    // Only challenge an explicit overall per-person amount. Itemized rates,
    // discounts, multiple group sizes and approximations are too ambiguous.
    function costCheck({ request, answer }) {
      if (!/人均|每人/.test(request) ||
          /(?:约|大概|估算|不含|不计|另付|不摊|免费|免单|折扣|优惠|补贴|自付|实付|区间|上下|至少|至多|每天|每晚|每月|[~～]|[0-9]\s*[-–至]\s*[0-9])/.test(request+answer)) return;
      const text = answer.replace(/\*{2}/g,'');
      const unique = matches => {
        const values = new Set(Array.from(matches,m=>Number(m[1])));
        if (values.size === 1) return values.values().next().value;
      };
      const count = unique((request+'\n'+text).matchAll(/(?<![\d.,])([1-9]\d{0,5})\s*人(?!次)/g));
      const total = unique(text.matchAll(/(?:总额|总预算|总费用|总计|总成本)(?:不变[，,]\s*)?(?:仍)?(?:为|是|[：:])?\s*(\d{1,8}(?:\.\d{1,2})?)\s*元/g));
      const stated = unique(text.matchAll(/(?:合计人均|人均(?:总计|合计|总费用|总成本|费用|成本|开销|预算)|每人(?:共计|共|合计))\s*(?:为|是|[：:])?\s*(\d{1,8}(?:\.\d{1,2})?)\s*元/g));
      if (!count || !total || stated == null) return;
      const cents = Math.round(total*100);
      const per = Math.round(cents/count);
      if (per === Math.round(stated*100)) return;
      const sign = cents%count ? '≈' : '=';
      return '请核对人均费用，'+total+' ÷ '+count+' '+sign+' '+per/100+' 元，回答中写的是 '+stated+' 元。';
    }

    // A blank composer has no prefix to match. Use evidence from the current
    // public exchange, never executable text or an arbitrary quoted instruction.
    function nextPrompt({ request, answer }, kind, fallback) {
      const zh = /[\u3400-\u9fff]/.test(request);
      const say = (cn, en) => zh ? cn : en;
      const context = request + '\n' + answer;
      const question = answer.slice(-160).split(/[。！\n]/).at(-1);
      if (/[?？]$/.test(question) && /餐饮|市内交通|meals|local transport/i.test(question)) {
        if (/门票|tickets/i.test(question))
          return say('把门票、餐饮和交通合起来，算出人均总预算。', 'Total the tickets, meals and transport per person.');
        return say('把餐饮和交通也算进去，按天列出预算。', 'Include meals and transport in a daily budget.');
      }
      if (/雨天|下雨|rainy/i.test(request) && /展馆|博物馆|museum/i.test(answer))
        return say('如果展馆约满了，给我一个不超预算的室内备选。', 'Suggest a backup indoor stop within budget if the museum is booked.');
      if (/销量|销售额|\bsales\b/i.test(context)) {
        const gap = answer.replaceAll('**','').match(/还差\s*(\d{1,7})\s*件/);
        if (gap) return say('把还差的 ' + gap[1] + ' 件按各区域销量占比分配。', 'Split the remaining ' + gap[1] + ' units by region using sales share.');
        if (/少报|补报|修正|更新后|corrected|revised/i.test(request))
          return say('比较修正前后的销量排名和占比变化。', 'Compare the rankings and shares before and after the correction.');
        if (/占比|份额|share|%/i.test(answer))
          return say('找出销量最低的区域，给出两条提升建议。', 'Suggest two ways to improve sales in the weakest region.');
        return say('按销量从高到低排序，算出各区域占比。', 'Rank the regions by sales and calculate each share.');
      }
      if (/预算|场地|人均|茶点|\bbudget\b/i.test(context) && /活动|读书会|茶点|场地|event budget/i.test(context)) {
        if (/人均|per person/i.test(answer))
          return say('如果预留一成应急费用，各项预算和人均费用要怎么调整？', 'How would a 10% contingency affect each item and the per-person budget?');
        return say('列出固定开支和可分配余额，先保留没有确定的项目。', 'List the fixed costs and remaining budget, leaving undecided items open.');
      }
      if (/报名表|报名问题/.test(request) && /稍后|下一步|之后/.test(request) && !/姓名|联系方式/.test(answer))
        return say('接下来做报名表，列出需要收集的信息，区分必填和选填。', 'Draft the registration form with required and optional fields.');
      if (kind==='trip' || /行程|旅行|景点|itinerary|travel plan/i.test(context))
        return say('把这份行程按天排好，列出每天的开销和总预算。', 'Break down the itinerary by day and total the costs.');
      if (kind==='tasks' || /内测|联调|会议纪要|会议记录|meeting notes|task dependencies/i.test(context))
        return /推迟|延期|delay/i.test(context)
          ? say('给出不影响原定日期的备选排期，标出需要确认的事项。', 'Suggest a fallback schedule and flag what needs confirmation.')
          : say('标出可以并行的任务，以及最可能拖慢进度的依赖。', 'Which tasks can run in parallel, and what could block them?');
      if (kind==='table') return say('找出表格里的异常值，解释它们对结论的影响。', 'Identify outliers in the table and explain their impact.');
      if (kind==='edit') return say('保留原意，把这版再精简一些。', 'Make this draft more concise without changing its meaning.');
      if (kind==='compare') return say('结合前面的限制，推荐一个方案并说明取舍。', 'Recommend an option given my constraints and explain the trade-offs.');
      if (kind==='plot') return say('解释参数变化对图像的影响，举两个例子。', 'Show two examples of how the parameters change the graph.');
      if (kind==='flow') return say('找出流程里可以合并或并行的步骤。', 'Which steps could be combined or run in parallel?');
      if (kind==='release') return say('列出还没有通过的发布检查项和验证方法。', 'List the remaining release checks and how to verify them.');
      if (kind==='debug' || kind==='impact' || /代码|重构|项目结构|性能瓶颈|code review|refactor/i.test(context))
        return say('给出最小改动方案和对应的回归测试。', 'Show the smallest viable change and its regression tests.');
      if (!fallback) return;
      if (/解释|原理|区别|为什么|如何理解|explain|how does|why is/i.test(request))
        return say('用一个具体的例子演示一下。', 'Walk me through a concrete example.');
      if (answer.length>=32 && !/[?？]$/.test(answer))
        return say('把上面的要点整理成一份简短的清单。', 'Turn the key points into a short checklist.');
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
      // A bold section heading or code span alone does not define a concept.
      const term = answer.match(/(?:「|“|《)([\p{L}\d _-]{2,26})(?:」|”|》)/u)?.[1]?.trim()
        || answer.match(/(?:\*\*|\x60)([\p{L}\d _-]{2,26})(?:\*\*|\x60)\s*(?=是指|指的是|是一种|means\b|refers to\b)/iu)?.[1]?.trim();
      const concept = (term && (!request.includes(term) || /解释|原理|什么意思|如何理解|explain|means/i.test(request)) ? term : null) || answer.match(/[\p{L}\d_-]{2,18}(?=是指|指的是| refers to| means )/u)?.[0];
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

    // DSH owns both roots. Only the dock sees the live editor and validates
    // writes. Match a mounted tail by its exact closing assistant sequence.
    const tails = new Map();
    const tailAddress = (session, turn, seq) => session && Number.isSafeInteger(turn) && Number.isSafeInteger(seq)
      ? JSON.stringify([session, turn, seq]) : null;

    function connectTail(address, side, endpoint) {
      if (!address) return;
      let pair = tails.get(address);
      if (!pair) tails.set(address, pair = {});
      pair[side] = endpoint;
      pair.dock?.(pair.tail || null);
      return () => {
        if (pair[side] !== endpoint) return;
        delete pair[side];
        if (pair.dock) pair.dock(null);
        else if (pair.tail) pair.tail.render(null);
        else tails.delete(address);
      };
    }

    function AnswerTail({ sessionId, turn, seq }) {
      const address = tailAddress(sessionId, turn?.turn, seq);
      const [view, render] = React.useState(null);
      React.useEffect(() => connectTail(address, 'tail', { address, render }), [address]);
      return view?.address === address ? view.content : null;
    }

    // Only short standalone labels from visible prose. Never interpret fenced
    // code, nested formatting, links or an incomplete list as action items.
    function answerItems(answer) {
      const headings = [], bullets = [];
      let fence = '';
      for (const raw of answer.split('\n')) {
        const line = raw.trim();
        const marker = line.match(/^(?:\x60{3,}|~{3,})/)?.[0];
        if (marker) {
          if (!fence) fence = marker;
          else if (line === fence) fence = '';
          continue;
        }
        if (fence || /^(?: {4}|\t)/.test(raw)) continue;
        const heading = line.match(/^#{1,5}\s+(.+)$/)?.[1] || line.match(/^\*\*(.+?)\*\*$/)?.[1];
        const bullet = line.match(/^(?:[-*+] |\d+[.)、]\s*)(?:\[[ xX]\]\s*)?(.+)$/)?.[1];
        const item = (heading || bullet)?.replace(/^\*\*(.+)\*\*$/, '$1').trim();
        if (item && item.length >= 2 && item.length <= 56 && !/[<>\[\]{}*\x60|\\]/.test(item) && !privateText(item)) {
          (heading ? headings : bullets).push(item);
        }
      }
      const items = [...new Set(headings.length >= 2 ? headings : bullets)];
      return items.length >= 2 && items.length <= 5 ? items : [];
    }

    // Turn-local labels and excerpts stay in the renderer. Only visible text
    // is eligible. Incomplete lists never supply made-up option names.
    function dialogueOptions(answer) {
      const rows = [];
      for (const line of answer.split('\n')) {
        const number = /^(\d+)([.、)])(\d?)/.exec(line);
        if (number && (number[1] !== String(rows.length + 1) || (number[2] === '.' && number[3]))) return [];
        const hit = /^(?:#{1,4}\s+|\*\*|(?:[1-5][.、)]\s*)|(?=方案\s*[一二三四五六七八九十\d]|Option \d))(.+?)(?:\*\*)?$/i.exec(line);
        if (hit) {
          const raw = hit[1].replace(/\*\*/g, '').trim();
          const parts = raw.split(/[。；]|\s+—\s+/);
          const title = parts.shift();
          if (!title || title.length > 70 || /[<>\[\]{}\x60|\\]/.test(raw)) return [];
          rows.push({ title, detail: parts.join(' · ').slice(0, 136) });
        } else if (line.trim() && rows.length && !/[<>\[\]\x60]/.test(line)) {
          const row = rows.at(-1);
          row.detail = [row.detail, line.trim()].filter(Boolean).join(' · ').slice(0, 200);
        }
      }
      const numbered = rows.filter(row => {
        const match = /^(?:方案\s*|Option\s+)([一二三四五六七八九十百零两\d]+)/i.exec(row.title);
        if (!match) return false;
        row.number = match[1];
        return true;
      });
      const options = numbered.length ? numbered : rows;
      if (numbered.some((row, i) => row.number !== '一二三四五'[i] && row.number !== String(i + 1))) return [];
      return options.length >= 2 && options.length <= 5 ? options : [];
    }

    const dialogueCSS = uiBase + `
      .dsh-dialogue {font-size:14px;line-height:1.5;padding-block:10px;container-type:inline-size;min-width:0}
      .dsh-dialogue .strand {display:flex;align-items:center;gap:8px;flex-wrap:wrap}
      .dsh-dialogue .strand small {color:var(--sub);font-size:12px}
      .dsh-dialogue .strand>svg {color:var(--ink)}
      .dsh-dialogue .close {margin-inline-start:auto;color:var(--sub)}
      .dsh-dialogue .paths {padding-block:5px;gap:3px}
      .dsh-dialogue .paths button {font-size:13px}
      .dsh-dialogue .paths button[aria-pressed=true] {font-weight:600}
      .dsh-dialogue .pieces {display:grid;grid-template-columns:repeat(auto-fit,minmax(min(178px,100%),1fr));gap:12px;margin-block:8px}
      .dsh-dialogue .piece {border-inline-start:2px solid var(--ink);padding-inline-start:11px;min-width:0}
      .dsh-dialogue .piece span {display:block;color:var(--sub);font-size:13px;margin-top:3px}
      .dsh-dialogue details {margin:5px 0 9px;font-size:13px}
      .dsh-dialogue details summary {color:var(--ink);padding:5px 0}
      .dsh-dialogue table {table-layout:fixed;border-collapse:collapse;width:100%;font-size:13px}
      .dsh-dialogue th,.dsh-dialogue td {padding:5px 6px;text-align:start;vertical-align:top;border-bottom:1px solid var(--line)}
      .dsh-dialogue td:empty:after {content:"—";color:var(--sub)}
      .dsh-dialogue th:first-child {width:22%}
      .dsh-dialogue .proposal {background:var(--soft);padding:10px 13px;border-radius:10px}
      .dsh-dialogue .proposal p {margin:5px 0 9px;font-weight:500}
      .dsh-dialogue .steps {display:flex;align-items:center;gap:7px;flex-wrap:wrap;font-size:13px;color:var(--ink)}
      .dsh-dialogue .steps i {height:1px;flex:1 1 15px;max-width:38px;background:currentColor;opacity:.3}
      .dsh-dialogue .strand .primary {margin-inline-start:auto;font-size:13px}
      .dsh-dialogue .warning {color:var(--text);font-size:13px;margin:4px 0}
      @container(max-width:405px){.dsh-dialogue .pieces{grid-template-columns:1fr}.dsh-dialogue .strand .primary{margin:0}}
    `;

    function DialoguePreview({ view, rows, draft, apply, dismiss, streaming, selection, motion }) {
      const [chosen, choose] = React.useState(selection.kind);
      const [opened, open] = React.useState(selection.open);
      const expanded = !!draft || !!chosen;
      const [busy, setBusy] = React.useState(false);
      const [failed, setFailed] = React.useState(false);
      const branch = view.branches.find(b => b.kind === chosen) ?? view.branches[0];
      const actions = {
        redirect: ['调整方向', 'Reconsider', '先保留已有成果，重新确认目标和约束。', 'Keep useful work and clarify the new goal and constraints.'],
        tests: ['验证方案', 'Verify', '先列出最小回归用例、预期结果和验收条件。', 'List minimal regression cases, expected results and acceptance criteria.'],
        design: ['设计推演', 'Explore design', '从用户路径出发，对照现有约束，给出可验证的交互原型。', 'Trace the user journey and propose a prototype that fits the constraints.'],
        risk: ['检查风险', 'Check risks', '逐项列出假设、验证依据和失败时的回退方式。', 'List assumptions, supporting evidence and a fallback for each risk.'],
        implement: ['实施路径', 'Implementation', '列出涉及的模块、修改顺序和对应测试，先给计划。', 'Outline the modules, changes and tests before implementing.'],
        explain: ['举例解释', 'Explain', '用一个具体例子解释原理，再指出适用边界。', 'Explain with a concrete example and identify its limits.'],
        release: ['发布检查', 'Release checks', '只核对发布条件和未完成项，等待确认。', 'Review release readiness and outstanding checks. Wait for confirmation.'],
        compare: ['方案对比', 'Compare', '按成本、依赖和风险比较方案，标出缺失的依据。', 'Compare cost, dependencies and risk. Flag missing evidence.'],
        merge: ['合并推演', 'Combine', '提取共用部分，列出冲突和取舍，再给出合并方案与验证步骤。', 'Identify shared parts, resolve trade-offs and propose a combined plan with checks.'],
      };
      const steps = {
        scope: ['范围','Scope'], regression: ['回归用例','Cases'], verify: ['验收','Verify'],
        constraints: ['约束','Constraints'], alternatives: ['备选路径','Alternatives'], prototype: ['原型','Prototype'],
        assumptions: ['假设','Assumptions'], evidence: ['依据','Evidence'], fallback: ['回退','Fallback'],
        changes: ['改动','Changes'], concept: ['概念','Concept'], example: ['示例','Example'], limits: ['边界','Limits'],
        cost: ['成本','Cost'], dependencies: ['依赖','Dependencies'], risk: ['风险','Risk'],
        common: ['共用部分','Shared parts'], conflicts: ['冲突','Conflicts'], approval: ['确认','Confirm'], retain: ['已有成果','Keep'],
      };
      const label = kind => tr(...actions[kind].slice(0, 2));
      const indices = view.selected.length ? view.selected : rows.map((_, i) => i + 1).slice(0, 3);
      const options = ['compare', 'merge', 'risk'].includes(branch.kind) ? indices.map(n => rows[n - 1]).filter(Boolean) : [];
      const dimensions = [
        ['cost', /成本|费用|资源|等待|开销|延迟|耗时|cost|latency|wait|resource/i],
        ['dependencies', /依赖|需要|必须|前提|依靠|depend|requir|prerequisite/i],
        ['risk', /风险|失效|失败|隔离|可能|冲突|risk|stale|fail|conflict/i],
      ];
      const facts = dimensions.map(([type, pattern]) => [type, options.map(o =>
        o.detail.split(/[。，；·,;]|\. /).map(x => x.trim()).find(s => pattern.test(s)))]);
      const description = tr(...actions[branch.kind].slice(2));
      const prefix = draft ? (/(?:[。！？.!?，,：:]|我想|我希望)$/.test(draft.trim()) ? '' : tr('，', '. ')) : '';
      const phrase = prefix + description;
      const button = (props, ...children) => h('button', { type: 'button', onMouseDown: e => e.preventDefault(), ...props }, ...children);
      const write = async () => {
        if (busy) return;
        setBusy(true);
        const ok = await apply(phrase);
        setFailed(!ok); setBusy(false);
      };
      return h('section', { className: 'dsh-future dsh-dialogue', 'data-kind': 'dialogue', 'aria-label': tr('对话推演', 'Dialogue preview') },
        motion?.(phrase, apply, dismiss, label(branch.kind)),
        h('style', null, dialogueCSS),
        h('div', { className: 'strand' }, cue('branch', 18),
          h('strong', null, view.conflict ? tr('可能要换个方向', 'Possible change of direction')
            : streaming ? tr('回答中的下一步', 'While the answer develops') : tr('沿着这个问题', 'Explore this question')),
          h('small', null, view.mode === 'local' ? tr('本地预览', 'Local preview') :
            view.mode === 'guide' ? tr('主动引导', 'Guided') : tr('实时协作', 'Shared intent')),
          button({ className: 'close', onClick: dismiss, 'aria-label': tr('关闭推演', 'Dismiss preview') }, cue('close'))),
        view.conflict && h('div', { className: 'warning' }, tr('已暂停冲突的预测准备。正在执行的任务仍由你控制。', 'Conflicting preparation paused. Running work remains under your control.')),
        h('div', { className: 'strand paths' }, ...view.branches.map(b => button({ key: b.kind,
          'aria-pressed': branch === b, onClick: () => { selection.kind = b.kind; choose(b.kind); setFailed(false); } }, label(b.kind)))),
        expanded && options.length > 0 && h('div', { className: 'pieces' }, ...options.map(o => h('div', { className: 'piece', key: rows.indexOf(o) },
          h('strong', null, o.title), o.detail && h('span', null, o.detail)))),
        expanded && options.length > 1 && h('details', { open: opened, onToggle: e => {
          selection.open = e.currentTarget.open; open(selection.open);
        } },
          h('summary', null, tr('核对成本、依赖与风险', 'Check costs, dependencies and risks')),
          h('table', null,
            h('thead', null, h('tr', null, h('th', null, tr('依据', 'Evidence')),
              ...options.map(o => h('th', { key: rows.indexOf(o) }, o.title)))),
            h('tbody', null, ...facts.map(([type, evidence]) =>
              h('tr', { key: type }, h('th', { scope: 'row' }, tr(...steps[type])),
                ...evidence.map((value, i) => h('td', { key: i }, value)))))),
          h('small', null, tr('摘自当前回复，横线表示未找到对应说明。', 'From this answer. A dash means no matching statement was found.'))),
        expanded && h('div', { className: 'proposal' },
          h('div', { className: 'steps' }, ...branch.steps.flatMap((step, i) => [
            i ? h('i', { key: i, 'aria-hidden': true }) : null, h('span', { key: step }, tr(...steps[step]))])),
          h('p', null, description),
          h('div', { className: 'strand' },
            h('small', { role: 'status' }, failed ? tr('内容已变化，请重新检查草稿。', 'Content changed. Check the draft.')
              : tr('只填入草稿，由你发送', 'Review before sending')),
            button({ className: 'primary', disabled: busy, onClick: write }, tr('采用这个方向', 'Use in draft'), cue('insert', 15)))));
    }

    const continuationCSS = uiBase + `
      .dsh-continue {container-type:inline-size;font-size:15px;line-height:1.55}
      .dsh-continue .sheet,.dsh-continue.dsh-lab {padding:14px 18px 16px;border-radius:16px;border:1px solid color-mix(in srgb,var(--ink) 21%,transparent);
        background:linear-gradient(105deg,var(--soft),transparent 87%)}
      .dsh-continue .bar,.dsh-continue .apply,.dsh-continue button,.dsh-continue label {display:flex;align-items:center;gap:8px}
      .dsh-continue .bar {color:var(--ink);margin-bottom:8px}
      .dsh-continue strong {font-size:15px;font-weight:600;flex:1}
      .dsh-continue button {font:inherit;font-size:14px;color:inherit;cursor:pointer;min-height:32px;justify-content:center;border:0;border-radius:9px;background:none;padding:4px 8px}
      .dsh-continue button:hover,.dsh-continue .options label:hover {background:var(--wash)}
      .dsh-continue .dismiss {color:var(--sub);width:32px}
      .dsh-continue .options {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px 12px;margin:0 0 14px}
      .dsh-continue .options label {box-sizing:border-box;padding:8px 10px;cursor:pointer;border-radius:9px;border:1px solid var(--line);min-height:42px}
      .dsh-continue .options label:has(:checked) {border-color:color-mix(in srgb,var(--ink) 30%,transparent);background:var(--soft)}
      .dsh-continue input {accent-color:var(--ink);width:17px;height:17px;flex:none;margin:0}
      .dsh-continue .apply {gap:16px}
      .dsh-continue .prompt {flex:1;font-size:16px;font-weight:500}
      .dsh-continue small {display:block;color:var(--sub);font-weight:400;font-size:13px;margin-top:3px}
      .dsh-continue .write {background:var(--ink);color:var(--on-ink);font-weight:500;min-height:36px;flex:none;padding:7px 14px}
      .dsh-continue .write:hover {background:color-mix(in srgb,var(--ink) 88%,var(--text))}
      .dsh-continue button:disabled {opacity:.5;cursor:default}
      .dsh-continue details {margin-top:9px;font-size:14px;color:var(--sub)}
      .dsh-continue summary {cursor:pointer;line-height:30px}
      .dsh-continue textarea {background:transparent;width:100%;font:inherit;color:inherit}
      .dsh-continue output {display:block;margin:14px 0;font-variant-numeric:tabular-nums}
      .dsh-continue .row {display:flex;justify-content:space-between;gap:6px}
      .dsh-continue .lab-result {font-size:26px}
      .dsh-continue .lab-track {overflow:hidden;background:var(--soft);height:10px;border-radius:4px;margin:3px 0 10px}
      .dsh-continue .lab-fields {display:grid;grid-template-columns:repeat(auto-fit,minmax(min(142px,100%),1fr));gap:10px}
      .dsh-continue .lab-fields label {display:block;font-size:13px;color:var(--sub)}
      .dsh-continue .lab-head {display:flex;gap:6px;align-items:baseline;flex-wrap:wrap}
      .dsh-continue .lab-head span {margin-inline-start:6px;color:var(--sub)}
      .dsh-continue .lab-head strong {flex:none}
      .dsh-continue label.lab-edit {display:grid;grid-template-columns:minmax(52px,16%) 1fr minmax(84px,19%);gap:12px;margin-bottom:8px}
      .dsh-continue .lab-edit .lab-track {margin:0}
      @media(prefers-reduced-motion:no-preference){.dsh-continue .lab-edit .lab-track>div {transition:width .16s ease,margin-inline-start .16s ease}}
      .dsh-continue .lab-fields input,.dsh-continue .lab-edit input {box-sizing:border-box;margin:3px 0 0;display:block;font:inherit;font-size:15px;width:100%;color:var(--text);
        background:transparent;border:1px solid var(--line);border-radius:7px;padding:4px 8px;height:34px}
      .dsh-continue .lab-edit input {text-align:end;margin:0;border-color:color-mix(in srgb,var(--text) 20%,transparent)}
      @container(max-width:520px){
        .dsh-continue .sheet {padding:10px 12px 12px}
        .dsh-continue .options {grid-template-columns:1fr;gap:5px;margin-bottom:10px}
        .dsh-continue .apply {flex-direction:column;align-items:stretch;gap:10px}
        .dsh-continue .bar {gap:4px;flex-wrap:wrap}
      }
    `;

    // Treat model output exclusively as data. Build a bounded, local view
    // model before showing an invitation. No HTML, code or tool dispatch.

    // Stream only structure already visible in this turn. Never infer execution
    // or completion from assistant prose.

    // Derive sections from an explicit request. Match only headings that
    // actually occur in this reply and leave unmatched sections unfilled.
    function requestOutline(request,answer=''){
      if(!request || request.length>512 || privateText(request) || privateText(answer) ||
        /不要|取消|无需|仅文字|禁止|no suggestions|text only/i.test(request))return;
      const match=request.match(/^(?:请)?(?:按章节分析|分别分析|逐项检查|按以下结构|按提纲回答|cover each|by section)\s*[：:]\s*(.+)$/i);
      if(!match)return;
      const parts=[...new Set(match[1].split(/[；;、]/).map(s=>s.trim()).filter(Boolean))];
      if(parts.length<2 || parts.length>6 || parts.some(s=>s.length>42))return;
      const lines=answer.slice(0,3000).split('\n');
      const heads=lines.map(s=>s.replace(/^\s*(?:#{1,4}|\d+[.)、]|[-*])\s*/,'').replaceAll('**','').trim());
      return h('div',{className:'ph-outline','data-request-outline':true},...parts.map((title,i)=>{
        const row=heads.findIndex(s=>s===title || (s.startsWith(title)&&/^[：:\s]/.test(s.slice(title.length))));
        const rest=row<0?'':heads[row].slice(title.length).replace(/^[：:\s]+/,'');
        const text=rest || (row>=0 && lines[row+1] && !/^(?:\d+[.)、]|#|[-*])/.test(lines[row+1].trim()) ? lines[row+1]:'');
        return h('div',{key:title,'data-filled':row>=0},h('small',null,String(i+1).padStart(2,'0')),
          h('strong',null,title),h('span',null,row>=0 ? text.slice(0,120)||tr('已出现','Visible'):tr('待展开','Pending')));
      }));
    }
    function liveShape(exchange) {
      const answer = exchange?.answer, request = exchange?.request;
      if (!answer || !request || answer.length >= 3000 || privateText(answer) || /DSML/i.test(answer) ||
          /仅文字|只要文字|不要.*(?:工具|互动|表格|建议)|text only|no (?:workspace|suggestions|tools)/i.test(request)) return;
      const lines = answer.split('\n');
      const changes = [];
      let diff = false;
      for (const line of lines) {
        if (/^\s*(?:\x60{3}|~~~)/.test(line)) diff = /^\s*(?:\x60{3}|~~~)diff\b/i.test(line);
        else if (diff && /^[+-](?![+-])/.test(line)) changes.push(line.slice(0,160));
      }
      if (changes.length) {
        const file=lines.find(s=>/^\+\+\+ (?:b\/)?[\w./-]{1,120}$/.test(s))?.slice(4).replace(/^b\//,'');
        const chunk=lines.findLast(s=>/^@@ -\d+(,\d+)? \+\d+(,\d+)? @@/.test(s));
        return {kind:'diff', changes:changes.slice(-12),file:file && !file.includes('..') && !file.startsWith('/')?file:null,
          line:chunk?.match(/\+(\d+)/)?.[1]};
      }
      if (/\x60{3}|~~~/.test(answer)) return;
      const complete = exchange.phase === 'complete';
      if (!complete && !answer.endsWith('|') && lines.at(-1)?.includes('|')) lines.pop();
      const rows = lines.map(s=>s.replace(/^\s*(?:#{1,5}\s+|(?:\d{1,2}[.)、]|[①-⑨])\s*)(.+)/,'$1'))
        .filter((s,i)=>s !== lines[i] && s).map(s=>s.replaceAll('**','').slice(0,52)).slice(0,6);
      const zh = /[\u3400-\u9fff]/.test(request);
      const count = answer.match(/([一二三四五六1-6])个(?:主要|核心)?问题/);
      const n = count && (Number(count[1]) || ' 一二三四五六'.indexOf(count[1]));
      let reply, genericReply = false;
      if (n && rows.length === n && !/不要修复|仅分析|只分析|不要改|不修改|无需修改/.test(request) && /代码|修复|项目|bug|测试|仓库/i.test(request))
        reply = '请逐项修复这'+count[1]+'个问题，并补充回归测试。';
      else if (/[?？]$/.test(answer) && !/删除|发布|授权|支付|deploy|delete|approve|purchase/i.test(answer.slice(-150))) {
        if (/测试|回归|tests?/i.test(answer.slice(-100))) reply = zh?'先列出测试范围和预期结果。':'Outline the test scope and expected results first.';
        else if (/方案|选项|option|prefer/i.test(answer.slice(-100))) reply = zh?'先比较各方案的成本和风险。':'Compare the costs and risks first.';
        else {
          genericReply = true;
          reply = zh?'先解释一下有哪些选择和取舍。':'Explain the choices and trade-offs first.';
        }
      }
      const spec = !complete && prepareWorkspace(request,lines.join('\n'));
      if (spec && ['table','compare','flow'].includes(spec.kind)) return {...spec,reply,genericReply};
      const requested=requestOutline(request,answer);
      if (requested || rows.length || n || reply) return {kind:'outline',rows,n,reply,genericReply,requested};
    }

    function spark(rows) {
      const indices=numericBars(rows).flatMap((v,i)=>v && !/^(id|编号|序号|邮编|年份|year)$/i.test(rows[0][i])?[i]:[]).slice(0,3);
      if(!indices.length)return null;
      return indices.length===1?seriesChart(rows,indices[0]):h('div',{className:'ph-series'},...indices.map(i=>seriesChart(rows,i)));
    }
    function seriesChart(rows,j){
      if (j<0) return null;
      const values = rows.slice(1).map(r=>parseFloat(r[j]));
      const lo = Math.min(0,...values), hi = Math.max(0,...values)|| (lo===0?1:0);
      const y = v=>4+36*(hi-v)/(hi-lo);
      const series = values.map((v,i)=>[4+152*i/Math.max(1,values.length-1),y(v)]);
      return h('figure',{className:'ds-spark',key:j},
        h('figcaption',null,rows[0][j], '  ',rows[1][j],' → ',rows.at(-1)[j]),
        h('svg',{viewBox:'0 0 160 44',width:160,height:44,'aria-hidden':true},
          h('path',{d:'M4 '+y(0)+' H156',stroke:'currentColor',opacity:.28}),
          h('polygon',{className:'ph-area',points:[[4,y(0)],...series,[156,y(0)]].join(' ')}),
          h('polyline',{points:series.join(' '),fill:'none',stroke:'currentColor',strokeWidth:1.8,pathLength:1}),
          ...series.map(([cx,cy],i)=>h('circle',{key:i,cx,cy,r:2.4,fill:'currentColor',className:'sp-value'}))));
    }


    function editedRows(rows,changes) {
      if(!changes || JSON.stringify(rows[0])!==changes.header)return rows;
      return rows.map((row,i)=>{
        const entry=changes.cells.get(i);
        if(!entry || row.length!==entry.source.length || row.some((x,j)=>x!==entry.source[j]))return row;
        return entry.values;
      });
    }
    function LiveCells({rows,carry,turn}) {
      const [,paint]=React.useState(0);
      const selected=editedRows(rows,carry.current?.turn===turn?carry.current:null);
      const change=(i,j,value)=>{
        const header=JSON.stringify(rows[0]);
        if(carry.current?.turn!==turn || carry.current.header!==header)carry.current={turn,header,cells:new Map()};
        const values=selected[i].slice();
        values[j]=value;
        carry.current.cells.set(i,{source:rows[i].slice(),values});
        paint(n=>n+1);
      };
      return h(React.Fragment,null,spark(selected),h('div',{style:{maxHeight:'180px',overflow:'auto'}},
        h('table',null,h('tbody',null,...selected.map((row,i)=>
          h('tr',{key:i},...row.map((cell,j)=>h(i?'td':'th',{key:j},!i?cell:
            h('input',{value:cell,'aria-label':String.fromCharCode(65+j)+(i+1),maxLength:160,
              onKeyDown:e=>e.stopPropagation(),onChange:e=>change(i,j,e.target.value)})))))))));
    }
    function acceptedInk(node,start,value){
      try{
        const doc=node.ownerDocument, win=doc.defaultView;
        if(!win?.CSS?.highlights || !win.Highlight || !win.matchMedia('(prefers-reduced-motion:no-preference)').matches)return;
        win.requestAnimationFrame(()=>{
          if(!node.isConnected || node.textContent.slice(start,start+value.length)!==value)return;
          const walker=doc.createTreeWalker(node,4),segments=[];
          let offset=0;
          for(let n=walker.nextNode();n;n=walker.nextNode()){
            const end=offset+n.length;
            if(end>start)segments.push({n,offset,end});
            if(end>=start+value.length)break;
            offset=end;
          }
          const groups=[], style=doc.createElement('style'),color=win.getComputedStyle(node).color;
          const pieces=win.Intl?.Segmenter?[...new win.Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(value)].map(g=>g.segment):Array.from(value);
          const size=Math.ceil(pieces.length/24);
          let pos=start;
          for(let i=0;i<pieces.length;i+=size){
            const end=pos+pieces.slice(i,i+size).join('').length;
            const first=segments.find(s=>s.offset<=pos&&pos<s.end),last=segments.find(s=>s.offset<end&&end<=s.end);
            if(!first||!last)return;
            const r=doc.createRange();
            r.setStart(first.n,pos-first.offset);r.setEnd(last.n,end-last.offset);
            groups.push({name:'dsh-ink-'+instanceId+'-'+i,key:new win.Highlight(r)});
            pos=end;
          }
          if(!groups.length)return;
          doc.head.appendChild(style);
          for(const g of groups)win.CSS.highlights.set(g.name,g.key);
          const begin=win.performance.now();
          const draw=now=>{
            if(now-begin>=215||!node.isConnected||node.textContent.slice(start,start+value.length)!==value){
              for(const g of groups)if(win.CSS.highlights.get(g.name)===g.key)win.CSS.highlights.delete(g.name);
              style.remove();return;
            }
            style.textContent=groups.map(({name},i)=>{
              const fade=Math.min(1,Math.max(0,(now-begin-100*i/groups.length)/110));
              return '::highlight('+name+'){color:color-mix(in srgb, #6688bb '+Math.round((1-fade)*100)+'%, '+color+')}';
            }).join('');
            win.requestAnimationFrame(draw);
          };
          win.requestAnimationFrame(draw);
        });
      }catch{/* Native insertion and undo remain authoritative. */}
    }

    function StreamView({ shape,carry,turn }) {
      const {kind,rows} = shape;
      let body;
      if(kind==='table' && carry)body=h(LiveCells,{rows,carry,turn});
      else if(kind==='diff') body=h(React.Fragment,null,
        shape.file && h('strong',null,shape.file,shape.line?' · L'+shape.line:''),
        shape.changes.map((s,i)=>h('code',{key:i,'data-add':s[0]==='+'},s)));
      else if(kind==='table') body=h(React.Fragment,null,spark(rows),
        h('table',null,h('tbody',null,...[rows[0],...rows.slice(1).slice(-3)].map((row,i)=>
          h('tr',{key:i?rows.indexOf(row):0},...row.map((cell,j)=>h(i?'td':'th',{key:j},cell)))))));
      else if(kind==='compare') body=h('div',{className:'ds-split'},...shape.plans.map((p,i)=>h('div',{key:i},p.name)));
      else if(kind==='flow') body=shape.steps.join(' → ');
      else if(shape.requested)body=shape.requested;
      else if(rows.length || shape.n) body=Array.from({length:Math.max(rows.length,shape.n||0)},(_,i)=>
        h('div',{key:i},h('small',null,i+1,'  '),rows[i]||h('i',{className:'ds-placeholder','aria-label':tr('待展开','Pending')}),h('em',null,rows[i]?tr('已出现','Visible'):tr('待展开','Pending'))));
      if (!body) return null;
      return h('section',{className:'ds-live', 'data-shape':kind},
        h('small',null,kind==='diff'?tr('改动建议 · 未应用','Suggested diff · not applied'):tr('回答结构','Reply outline')),body);
    }

    // Project a possible workspace before a response exists. These are local
    // directions, never tool results. Only an exact draft or current public turn
    // can supply material names. The reducer has no timers or network access.
    function outlook(input, exchange, preview) {
      const text = input?.trim();
      if (!text || text.length < 3 || text.length > 512 || privateText(text) ||
          /^(?:[!/@#]|不要|取消|只要|仅|别)|[\x60\r\n]|不必|禁止|不用|无需|不要|no (?:tools|preview|suggestions)|text only|do not\b/i.test(text)) return;
      const zh = /[\u3400-\u9fff]/.test(text);
      const choose = (a,b) => (zh ? a : b).split('|');
      const definitions = [
        ['outline',/^(?:请)?(?:按章节分析|分别分析|逐项检查|按以下结构|按提纲回答|cover each|by section)\s*[：:]/i,'回答提纲|章节|依据|结论','Outline|Sections|Evidence|Findings'],
        ['team',/并行|分工|团队(?!最近|讨论|会议)|多智能体|parallel|agent team/i,'并行分工|前端|后端|验证','Parallel plan|Frontend|Backend|Review'],
        ['release',/发布|上线|release|deploy/i,'发布复核|版本差异|持续集成|授权','Release review|Changes|CI|Approval'],
        ['impact',/改动影响|文件关系|change impact/i,'改动影响|来源|关联项|验证','Change impact|Sources|Links|Check'],
        ['performance',/(?:大文件|加载|打开).*(?:卡|慢|奇怪|内存|耗时|无响应)/,'性能分析|读取路径|资源占用|基准测试','Performance|Read path|Resources|Benchmark'],
        ['debug',/故障|排查|报错|诊断|debug|traceback/i,'故障诊断|复现条件|错误链路|恢复验证','Diagnosis|Reproduce|Trace|Retest'],
        ['compare',/方案|取舍|比较|对比|compare|alternatives/i,'方案对照|关键差异|成本|风险','Compare|Differences|Cost|Risk'],
        ['table',/销售|表格|数据分析|趋势|销量|table|sales|trend/i,'数据分析|明细|趋势|筛选','Data exploration|Values|Trend|Filter'],
        ['trip',/行程|旅行|旅游|itinerary|travel/i,'行程安排|日期|路线|预算','Itinerary|Days|Stops|Budget'],
        ['tasks',/任务依赖|管理任务|任务拆解|任务分解|task (?:board|dependencies)/i,'任务依赖|前置任务|并行项|验收','Dependencies|Prerequisites|Parallel|Checks'],
        ['plot',/函数|曲线|plot|graph/i,'函数试算|表达式|图形|参数','Function explorer|Formula|Curve|Parameter'],
        ['edit',/润色|写作|起草|改写|文案|rewrite|polish/i,'文字编辑|原文|修订|差异','Editor|Original|Revision|Diff'],
        ['flow',/工作流|步骤图|流程|自动化|workflow|automation/i,'流程预演|触发条件|步骤|结果','Workflow|Trigger|Steps|Outcome'],
        ['skill',/技能|插件|skills?|plugin/i,'能力匹配|本地技能|可用工具|权限','Capabilities|Skills|Tools|Permissions'],
        ['context',/上下文|组装材料|context|召回/i,'上下文组装|当前任务|相关材料|用量','Context|Goal|Evidence|Usage'],
        ['performance',/性能|瓶颈|延迟|慢查询|latency|performance/i,'性能分析|热点路径|资源占用|基准测试','Performance|Hot path|Resources|Benchmark'],
        ['security',/安全|权限|security/i,'安全审查|权限|数据流|边界','Security review|Permissions|Data flow|Boundaries'],
        ['tests',/测试|回归|tests?\b|coverage/i,'回归范围|受影响文件|相关测试|验证','Test scope|Changes|Tests|Verify'],
        ['project',/项目|代码库|仓库|架构|模块|project|repo\b|architecture/i,'项目分析|模块结构|依赖|风险','Project review|Modules|Dependencies|Risks'],
        ['read',/读取|预读|查看文件|查找|搜索|\bread\b|\bsearch\b/i,'文件定位|目标|读取|核对','Files|Target|Read|Check'],
      ];
      const match = definitions.find(([,pattern]) => pattern.test(text));
      if (!match) return;
      const [kind,,cn,en] = match;
      const [title,...lanes] = choose(cn,en);
      const scope = answerScope(exchange);
      const visible = (kind === 'tests' ? scope?.tests : scope?.source)?.filter(f => !privateText(f)).slice(0,3) || [];
      const ready = preview?.state === 'ready' ? (preview.files || []).filter(s => typeof s === 'string' &&
        /^[\w.-]{1,80}$/.test(s) && !privateText(s) && !s.startsWith('.')).slice(0,3) : [];
      const names = [...new Set([...ready,...visible.map(f=>f.split('/').pop())])].slice(0,3);
      if (kind === 'team') {
        const roles = [/(前端|frontend)/i,/(后端|backend)/i,/(测试|test)/i,/(审查|review)/i];
        const found = choose('前端|后端|测试|审查','Frontend|Backend|Tests|Review').filter((_,i)=>roles[i].test(text));
        lanes.splice(0,3,...(found.length>1?found.slice(0,4):choose('任务拆分|并行处理|集成验证','Split|Parallel|Integrate')));
      }
      const project = ready.includes('package.json') && preview?.project;
      if(project?.scripts?.length && kind==='project')lanes.splice(0,3,...project.scripts.slice(0,4));
      return {kind,title,lanes,names,ready,zh,project};
    }

    function contextualCompletion(prefix, model, exchange) {
      if (!model?.zh || !/^(?:请)?(?:帮我)?(?:分析|检查|看看|审查|梳理|评估)(?:一下)?(?:这个|当前|本|该)?(?:代码库|项目|仓库|工程|模块)(的)?(?:架构|性能|安全|测试)?$/.test(prefix)) return;
      const join = prefix.endsWith('的') ? '' : '的';
      const paths = model.names.filter(s => !prefix.includes(s));
      const scripts = model.project?.scripts || [];
      const hint = scripts.length ? '，结合 '+scripts.join('、')+' 脚本给出验证步骤' : paths[0] && '，重点检查 '+paths[0];
      const prior = answerScope(exchange);
      const specific = /架构|性能|安全|测试/.test(prefix);
      const focus = model.kind === 'performance' ? '瓶颈，按影响排序并给出可复现的验证步骤' :
        model.kind === 'tests' ? '覆盖范围，找出遗漏的回归场景' :
        model.kind === 'security' ? '边界，列出需要人工复核的权限' :
        specific ? '、模块依赖和潜在风险' :
        prior?.tests?.length && paths.length ? join+'改动影响和回归范围' : join+'架构、潜在风险和优化空间';
      const insert = focus + (hint || '') + (specific || hint ? '。' : '');
      const alternative = !specific && (prior?.tests?.length ? join+'测试覆盖，核对 '+prior.tests[0].split('/').pop() :
        join+'性能瓶颈和验证方法');
      return {kind:'completion',label:insert,insert,local:true,project:true,alternative,grounded:model.ready.length>0};
    }

    // One geometry for fork, merge and recovery. Paths intersect at a single
    // junction, so the graph stays legible at any column width.
    function wires(count, reverse, mode, verified) {
      const height = 32*count;
      return h('svg',{className:'ph-links',viewBox:'0 0 86 '+height,preserveAspectRatio:'none',
        style:{height,transform:reverse?'scaleX(-1)':undefined},'aria-hidden':true},
        ...Array.from({length:count},(_,i)=>{
          const d='M0 '+height/2+' C43 '+height/2+' 43 '+(i*32+16)+' 86 '+(i*32+16);
          return h('g',{key:i},h('path',{d,pathLength:1}),
            (verified ? verified.includes(i+1) : (!reverse || mode==='used') && ['ready','used','sent'].includes(mode)) && h('path',{className:'ph-carrier',d,pathLength:1,
              style:{animationDelay:i*40+'ms',animationDirection:reverse?'reverse':'normal'}}));
        }));
    }
    function network(start, nodes, end, mode, runs, verified) {
      const items=nodes.slice(0,6);
      if (!items.length) return null;
      return h('div',{className:'ph-net','data-phase':mode},
        h('b',null,start),wires(items.length,false,runs?'plan':mode),
        h('div',{className:'ph-stack'},...items.map((item,i)=>h('div',{key:runs?i:i+item,'data-run':runs?.[i]},
          h('i',{'aria-hidden':true}),h('span',{title:item},item)))),
        wires(items.length,true,runs?'plan':mode,verified),h('b',null,end));
    }

    function signatureIcon(kind) {
      const paths = {
        team:'M3 5h3c6 0 5 14 12 14h3M3 19h3C12 19 11 5 18 5h3M3 12h18',
        table:'M3 19h18M5 15V9m7 6V4m7 11v-3',
        read:'M6 3h8l4 4v14H6zM14 3v5h4M9 12h6m-6 4h4',
        context:'M2 7l10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5',
        resume:'M3 10a9 9 0 1 1 2 8M3 4v6h6M12 7v6l3 2',
        default:'M2 13h4l4-10 4 18 4-12 2 4h2'
      };
      return h('svg',{width:19,height:19,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.7,
        strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},h('path',{d:paths[kind]||paths.default}));
    }
    function ribbon(kind, title, status, mode, body, extra) {
      return h('section',{className:'ph-ribbon','data-scene':kind,'data-phase':mode},
        h('div',{className:'ph-head'},signatureIcon(kind),h('strong',null,title),h('span',null,status)),body,extra);
    }

    // Keep the dependencies editable. Forward links are rejected by the
    // board itself, so every edge here is a single pass over earlier rows.

    function prerequisites(v) {
      return [...new Set([v.requires,...(v.more||[])].filter(Boolean))];
    }
    function branchGraph(steps){
      return h('div',{className:'ph-ledger','data-flow-map':true},...steps.map((s,i)=>{
        const alternatives=s.split(/\s*[|｜]\s*/).map(a=>a.trim()).filter(Boolean).slice(0,5);
        return h('div',{key:i},h('b',null,i+1),alternatives.length>1 ?
          network(tr('分流','Fork'),alternatives,tr('汇合','Join'),'plan') : s);
      }));
    }
    function rangeMap(mark) {
      if(!mark?.ranges?.length || !mark.lines)return null;
      const bound=[...mark.ranges,[mark.start,mark.lines]];
      const first=Math.min(...bound.map(r=>r[0])),last=Math.max(...bound.map(r=>r[0]+r[1]));
      return h('div',{className:'ph-ledger','data-ranges':true},...bound.map(([start,len],i)=>
        h('div',{key:i},h('small',null,i===bound.length-1?tr('请求','Request'):tr('缓存','Cache')),
          h('span',{className:'ph-rail','data-hit':i===bound.length-1},
            h('i',{style:{left:100*(start-first)/(last-first)+'%',width:100*len/(last-first)+'%'}})),
          h('span',null,start+'–'+(start+len-1)))));
    }
    function workerReport(view) {
      const active=view.workers||[];
      const used=view.quoted?.filter(i=>active[i-1]==='done')||[];
      return h('div',{className:'ph-ledger'},
        !!used.length && h('div',{'data-quoted':true},tr('本轮回答引用过分支原句 ','Verbatim lines in this turn '),used.map(i=>'#'+i).join(' · ')),...active.map((s,i)=>{
        if(s==='running')return null;
        if(s==='done')return null;
        return h('details',{key:i,open:true},h('summary',null,tr('分支 ','Branch ')+(i+1)+' · '+
          (s==='failed'?tr('执行失败','Failed'):s==='stopped'?tr('已中断','Stopped'):tr('未收到结果','No result'))),
          tr('请查看该子任务的运行记录，确认原因后单独重试。','Check this worker’s log before retrying it.'));
      }));
    }
    function boardMap(state) {
      const {items,kind}=state;
      if (items.length<2) return null;
      const n=items.length, step=280/(n-1);
      const at=i=>10+step*i;
      const trip=kind==='trip';
      const stops=trip?items.map(v=>Number(v.cost)||0):[];
      const max=Math.max(1,...stops);
      const links=items.map(({requires,done},i)=>{
        const edges=kind==='tasks'?prerequisites(items[i]).map(x=>x-1):
          ['impact','debug','release'].includes(kind)?[]:[i-1];
        return edges.map(from=>{
        if(from<0||from>=i)return null;
        const a=at(from),b=at(i), y=from===i-1?32:32-Math.min(34,(i-from)*9);
        return h('path',{key:from+'-'+i,d:'M'+a+' 32 C'+a+' '+y+' '+b+' '+y+' '+b+' 32',
          pathLength:1,'data-done':done,strokeWidth:1.4,fill:'none'});});
      });
      return h('svg',{className:'ph-board-map',viewBox:'0 0 300 48','aria-hidden':true},
        ...links,...items.map(({done},i)=>h('g',{key:'node'+i,transform:'translate('+at(i)+',32)','data-done':done},
          trip && h('rect',{key:stops[i],x:-4,width:8,y:-9-19*stops[i]/max,height:19*stops[i]/max,rx:3}),
          h('circle',{r:8}),h('text',{textAnchor:'middle',fontSize:8,y:3},i+1))));
    }

    // A local numeric series can be plotted before sending. Never infer
    // missing measurements, timestamps, units or a trend from a single value.
    function draftSeries(text) {
      if (!/销售|销量|趋势|sales|trend/i.test(text)) return;
      const rows=[...text.matchAll(/(?:^|[，,、：: ])([\u3400-\u9fffA-Za-z]{1,8})\s*[:：=]?\s*(-?(?:0|[1-9]\d{0,8})(?:\.\d{1,4})?)(%|元|件|个|台)?(?=$|[，,、。 ])/gu)];
      if(rows.length<2 || rows.length>12 || rows.some(r=>r[3]!==rows[0][3]) ||
         (text.match(/-?\d+(?:\.\d+)?/g)||[]).length!==rows.length)return;
      return [[tr('项目','Item'),tr('数值','Values')+(rows[0][3]?' ('+rows[0][3]+')':'')],...rows.map(r=>[r[1],r[2]])];
    }

    function draftGlyph(kind) {
      const path={
        table:'M3 4H43V30H3Z M3 12H43M3 21H43M17 4V30M31 4V30',
        tasks:'M4 15H14L21 5H40M14 15L21 26H41M28 5V26',
        debug:'M4 30L14 18L19 24L30 6L42 16M25 5H31V11',
        trip:'M3 5Q21 4 13 16T24 27Q40 25 42 5M38 9L42 5L45 10',
        release:'M3 6H13V16H3ZM18 7H42M18 14H38M4 24L9 29L18 20M24 25H42',
        flow:'M2 10H14V22H2ZM14 16H31M31 10H43V22H31ZM22 12L26 16L22 20',
        edit:'M3 5H41M3 13H37M3 21H24M3 29H18M29 29L42 16L45 19L34 30Z',
        compare:'M3 4H19V29H3ZM26 4H42V29H26ZM7 11H15M7 17H15M30 11H38M30 22H38',
        context:'M2 4C26 4 16 16 41 16M2 16H41M2 29C26 29 16 16 41 16',
        performance:'M2 22L11 22L16 3L22 29L27 11L33 21L44 21',
      }[kind]||'M4 5H16V14H4ZM16 9H37V20M31 20H43V29H31ZM9 14V25H25';
      return h('svg',{className:'ph-glyph',viewBox:'0 0 48 34','aria-hidden':true},
        h('path',{d:path,fill:'none',pathLength:1,stroke:'currentColor',strokeWidth:1.6,strokeLinecap:'round',strokeLinejoin:'round'}));
    }

    // Parse only material the user has already put in this composer. No
    // assumed dates, prices, API results or file relationships.
    function fromDraft(kind,text) {
      const tail=text.split(/[：:]/).slice(1).join(':').trim();
      const parts=tail.split(/\s*(?:[；;、]|->|→)\s*/).filter(Boolean);
      if(kind==='table'){
        const rows=draftSeries(text);
        return rows && {kind,title:tr('数据试算','Explore values'),rows,alignment:['---','---:']};
      }
      if(!tail || tail.length>440)return;
      if(kind==='edit' && /https?:|[A-Za-z]:[\\/]/.test(text))return;
      if(kind==='edit')return {kind,title:tr('修订草稿','Revise text'),text:tail};
      if(kind==='compare' && parts.length>=2 && parts.length<=4){
        return {kind,title:tr('挑选与合并','Compare and combine'),plans:parts.map((item,i)=>{
          const [name,...rest]=item.split(/[：:]/);
          return {name:rest.length?name:tr('方案 ','Option ')+(i+1),
            parts:(rest.length?rest.join(':'):item).split(/[，,]/).map(value=>({value,checked:true}))};
        })};
      }
      if(kind==='flow' && parts.length>1 && parts.length<=10)
        return {kind,title:tr('安排步骤','Arrange steps'),steps:parts};
      if(['trip','tasks','debug','release','impact','tests'].includes(kind)){
        const input={trip:'安排旅行',tasks:'管理任务',debug:'排查错误',release:'准备发布',tests:'测试范围',impact:'改动影响'};
        const data=parts.map((p,i)=>(i+1)+'. '+p).join('\n');
        return taskBoard(input[kind],data);
      }
    }
    function DraftDesk({spec,apply,children}) {
      const [closed,close]=React.useState(false);
      if(closed)return null;
      return h('div',{className:'ph-desk','data-draft-desk':spec.kind},
        h(Workspace,{spec,automatic:true,dismiss:()=>close(true),insert:apply,originalPlot:children}));
    }
    function variations(prefix,scope) {
      if(prefix.length<8 || prefix.length>320 || /[。!?！？]$|发布|删除|安装|授权|付款|密码|密钥|执行命令|不要|无需|仅限|只需/.test(prefix))return;
      const candidates=[
        [/大文件|大文档|体积|加载|打开/,/卡|慢|奇怪|内存|耗时|性能|延迟|无响应/,'定位读取瓶颈，对比不同文件大小下的耗时和内存占用','检查缓存失效和重复读取'],
        [/报错|异常|失败|崩溃/,/偶尔|有时|并发|同时|随机|间歇/,'梳理复现条件，优先检查并发和时序问题','对比成功与失败时的日志'],
        [/测试|回归|用例/,/改了|修改|影响|改动|漏掉/,'根据改动范围找出需要补跑的用例','列出尚未覆盖的边界情况'],
        [/成本|预算|费用/,/方案|比较|对比|选择/,'按总成本和实施风险并排比较','列出影响预算的关键假设'],
        [/会议|讨论|沟通/,/记录|整理|总结|纪要/,'梳理结论、负责人和待确认事项','按时间顺序整理决策依据'],
        [/行程|旅行|旅游/,/老人|孩子|父母|小孩/,'减少换乘，预留休息时间并估算每天预算','优先安排步行距离短的路线'],
      ];
      const ranked=candidates.filter(([a,b])=>a.test(prefix)&&b.test(prefix))
        .sort((a,b)=>prefix.search(b[1])-prefix.search(a[1]));
      if(!ranked.length)return;
      const [, ,first,second]=ranked[0];
      const focus=ranked[0]===candidates[2] && scope?.tests?.[0]?.split('/').pop();
      const start=/[，,；：]$/.test(prefix)?'':'，';
      const add=s=>start+s+'。';
      if(prefix.includes(first.slice(0,6)))return;
      const insert=add(first+(focus?'，重点核对 '+focus:''));
      return {kind:'completion',label:insert,insert,local:true,alternative:add(ranked[1]?.[2]||second)};
    }
    function projectSurface(model,phase,request,preview,apply) {
      if (!model) return null;
      const {kind,title,lanes,names,ready}=model;
      const preparing=phase==='draft' && preview?.state==='preparing';
      const mode=phase==='sent'?'sent':ready.length?'ready':preparing?'running':'plan';
      const status=phase==='sent'?tr('已发送 · 等待结果','Sent · awaiting results'):
        ready.length?tr('已预读 '+ready.length+' 份','Prepared '+ready.length):
        preparing?tr('正在预读','Reading'):tr('候选方向','Possible direction');
      const body=kind==='outline'?requestOutline(request):model.project?.scripts?.length?network(tr('项目清单','Manifest'),lanes,kind==='project'?tr('项目脚本','Scripts'):title,kind==='project'?'ready':'plan'):
        kind==='team'?network(tr('拟并行','Proposed'),lanes,tr('集成验证','Integrate'),mode):
        h('div',{className:'ph-stages'},draftGlyph(kind),...lanes.map((s,i)=>h('span',{key:s},h('i',null),s)));
      const spec=kind==='plot' && taskBoard(request,'');
      const series=kind==='table' && draftSeries(request);
      const kit=apply && fromDraft(kind,request);
      const materials=names.length>0 && h('div',{className:'ph-files'},...names.map(name=>
        h('span',{key:name,'data-ready':ready.includes(name)},signatureIcon('read'),name,
          h('small',null,ready.includes(name)?tr('已预读','Read'):tr('上轮提及','Mentioned')))));
      return ribbon(kind,title,kit?tr('发送前可编辑','Edit before sending'):status,mode,
        kit?h(DraftDesk,{key:request,spec:kit,apply},series && spark(series)):spec?.kind==='plot'?h(QuickPlot,{key:request,spec}):series && spark(series)||body,materials);
    }
    function QuickPlot({spec}) {
      const [state,update]=React.useState(spec);
      return plotView(state,patch=>update({...state,...patch}));
    }
    const harnessCSS = `
      .ph-outline{display:grid;gap:7px;padding:6px 0}
      .ph-outline>div{display:grid;grid-template-columns:26px minmax(25%,1fr) minmax(28%,2fr);align-items:baseline;gap:9px;padding:7px;border-bottom:1px dashed var(--ph-fine)}
      .ph-outline small{font-variant-numeric:tabular-nums;color:var(--ph-blue)}
      .ph-outline span{font-size:13px;color:var(--ph-muted)}
      .ph-outline [data-filled=true]{color:var(--ph-jade);border-bottom-style:solid}
      .ds-live[data-shape=outline]>.ph-outline{grid-column:1/-1;display:grid}
      @media(prefers-reduced-motion:no-preference){.ph-outline [data-filled=true]{animation:ph-lock .22s ease-out both}}
      .ph-desk .dsh-work[data-work] {box-shadow:none;background:none;margin:0;padding:0}
      .ph-desk .dsh-work .desk {max-height:min(35vh,320px)!important;padding:3px 5px}
      .ph-desk .dsh-work .bar strong{font-size:12px;color:var(--ph-muted)}
      .ph-desk .dsh-work .ds-spark{margin-block:2px}
      .ph-desk .dsh-work .bar svg{display:none}
      .ph-desk .dsh-work .bar{padding:1px}
      .ph-ribbon .ph-ledger, .dsh-work .ph-ledger{display:grid;gap:5px;padding:7px 0;font-size:12px;font-variant-numeric:tabular-nums}
      .ph-ledger>div{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
      .ph-ledger :is(input,button,select){min-width:0;font:inherit;max-width:100%;color:inherit}
      .ph-ledger input[type=range]{flex:1;accent-color:var(--ph-blue)}
      .ph-ledger output{min-width:3em;text-align:right}
      .ph-ledger label{display:flex;align-items:center;gap:5px}
      .ph-ledger details{border-inline-start:2px solid var(--ph-gold);padding-inline-start:9px}
      .ph-ledger summary{cursor:pointer;font-weight:600}
      .ph-ledger .ph-rail{flex:1;min-width:76px;border-radius:5px;background:var(--ph-wash);height:9px;position:relative}
      .ph-ledger .ph-rail i{position:absolute;height:100%;background:var(--ph-blue);border-radius:5px}
      .ph-ledger .ph-rail[data-hit=true] i{background:var(--ph-jade)}
      .ph-stack>div[data-run=done]{height:18px;font-size:12px}
      .ph-stack>div[data-run=failed]{border-color:var(--ph-gold)}
      .ph-plot-tune{font-size:12px;display:grid;gap:4px;grid-template-columns:repeat(auto-fit,minmax(90px,1fr))}
      .ph-plot-tune input{max-width:100%;width:100%;accent-color:var(--ph-jade)}
      .dsh-work[data-work=plot] .ds-board{max-height:none;overflow:visible}
      .dsh-work[data-work=plot] .ds-board>svg{display:block;height:clamp(78px,14vh,126px)}
      .ds-board .ph-plot-tune label,.dsh-work .ds-board .ph-plot-tune label{
        display:grid;grid-template-columns:minmax(0,1fr);min-width:0;gap:4px;
        white-space:nowrap;font-variant-numeric:tabular-nums;overflow-wrap:normal}
      .ds-board .ph-plot-tune{gap:14px;margin-block:10px}
      .ds-board .ph-plot-tune input[type=range],.dsh-work .ds-board input[type=range]{
        margin:0;padding:0;border:0;min-width:0;background:transparent}
      .dsh-work .ds-board>label{display:flex;align-items:center;gap:8px}
      .dsh-work .ds-board>label input[type=range]{flex:1}
      .ds-board output{font-variant-numeric:tabular-nums;color:var(--ph-jade)}
      @container(max-width:360px){.ds-board .ph-plot-tune{gap:5px;grid-template-columns:repeat(3,minmax(0,1fr))}}
      .ds-live[data-shape=table] input{font:inherit;color:inherit;border:none;border-bottom:1px solid var(--ph-fine);background:transparent;min-width:56px;width:100%;padding:3px}
      .ds-live[data-shape=table] table{width:100%;table-layout:fixed}
      .ph-series{display:flex;gap:14px;flex-wrap:wrap}.ph-series figure{flex:1;min-width:112px;margin:0}
      .ph-series figure:nth-child(2){color:var(--ph-blue)!important}
      .ph-series figure:nth-child(3){color:var(--ph-gold)!important}
      .ph-paper{white-space:pre-wrap;max-height:130px;overflow:auto;padding:10px 13px;border-inline-start:2px solid var(--ph-jade);background:var(--ph-wash)}
      .ph-ledger [data-warn]{color:var(--ph-gold)}
      @media(prefers-reduced-motion:no-preference){
        .ds-spark .sp-value{transition:cx .3s ease,cy .3s ease;animation:sp-grow .25s ease-out;transform-origin:center;transform-box:fill-box}
        @keyframes sp-grow{from{opacity:0;transform:scale(.1)}}
        @keyframes ph-merge{from{transform:scaleX(.01);opacity:.2}}
        @keyframes ph-point{from{opacity:0;transform:translateY(10px)}}
        .ph-rail i{animation:ph-merge .42s ease-out both;transform-origin:left}
        .ph-stack>div[data-run=done]{transition:height .28s}
        .ph-ledger details[open]{animation:ph-lock .24s both}
        .ph-note span,.ph-ledger>div{animation:ph-lock .2s both}
        .ds-spark circle{animation:ph-point .24s ease-out}
        .ph-files span{transition:background .26s,border-color .26s}
      }

      :is(.ph-ribbon,.dsh-work,.ds-live,.dsh-trace,.ph-badge) {
        --ph-blue:var(--dsw-alias-state-business-primary,light-dark(#305ff2,#93b1ff));
        --ph-jade:light-dark(#00816f,#65dec7);--ph-gold:light-dark(#985600,#ffc16a);
        --ph-text:var(--dsw-alias-label-primary,light-dark(#172338,#e8edf8));
        --ph-muted:light-dark(#576882,#aab8cf);
        --ph-wash:color-mix(in srgb,var(--ph-blue) 5%,transparent);
        --ph-fine:color-mix(in srgb,var(--ph-muted) 20%,transparent);
      }
      .ph-ribbon,.ds-live[data-shape],.dsh-work[data-work]{
        color:var(--ph-text);font-family:inherit;line-height:1.55;font-size:14px;
        width:100%;box-sizing:border-box;min-width:0;position:relative;
        margin:6px 0 10px;padding:13px 18px 15px;border-radius:17px;
        background:linear-gradient(110deg,var(--ph-wash),transparent 86%),light-dark(#fbfcff,#20242e);
        box-shadow:inset 0 0 0 1px var(--ph-fine);overflow-wrap:anywhere;
        container-type:inline-size;
      }
      .ph-ribbon{--signal:var(--ph-blue)}
      .ph-ribbon:is([data-phase=used],[data-phase=ready]){--signal:var(--ph-jade)}
      .ph-ribbon:is([data-phase=lost],[data-phase=review]){--signal:var(--ph-gold)}
      @container(min-width:550px){.dsh-work[data-work] .columns:has(>:nth-child(3):last-child){grid-template-columns:repeat(3,minmax(0,1fr))}}
      .ph-board-map{display:block;width:100%;max-height:78px;overflow:visible}
      .ph-board-map path,.ph-board-map circle{stroke:var(--ph-blue);fill:none}
      .ph-board-map circle{fill:light-dark(white,#20242e)}
      .ph-board-map text{fill:var(--ph-text)}
      .ph-board-map rect,.ph-board-map [data-done=true] circle{fill:var(--ph-jade)}
      .ph-board-map [data-done=true] text{fill:light-dark(white,#141827)}
      .ph-board-map [data-done=true],.ph-board-map [data-done=true] circle{stroke:var(--ph-jade)}
      .ph-glyph{display:block;width:44px;height:33px;color:var(--signal);margin-inline-end:6px}
      .ph-stages{gap:12px}
      .dsh-work[data-work] .desk{box-shadow:none;padding:0;border:0;background:none}
      .dsh-work[data-work] .ds-spark,.ph-ribbon .ds-spark,.ds-live[data-shape] .ds-spark{margin:6px 0 12px;line-height:1.3;color:var(--ph-jade);font-size:15px}
      .ds-spark svg{flex:1;min-width:80px;height:54px;max-width:60%}
      .ds-spark .ph-area{fill:currentColor;opacity:.09}
      .ph-ribbon .ph-files:empty{display:none}
      .ph-ribbon .ph-net .ph-links path.ph-carrier{opacity:0}
      .ph-ribbon .ph-stack>div[data-run=failed]{background:color-mix(in srgb,var(--ph-gold) 9%,transparent)}
      .ph-ribbon .ph-stack>div[data-run=done]{justify-content:center}
      @media(prefers-reduced-motion:no-preference){
        .ph-glyph path,.ph-board-map path{stroke-dasharray:1;animation:ph-draw .38s ease-out both}
        .ph-board-map rect{transform-origin:bottom;transform-box:fill-box;animation:dsh-fill .25s ease-out}
        .ph-board-map [data-done=true] circle{animation:ph-lock .16s ease-out}
        .ph-ribbon .ph-stack>div[data-run=failed]{animation:ph-enter .28s ease-out}
      }
      @container(max-width:400px){.ph-glyph{display:none}}
      .ph-head{display:flex;gap:9px;align-items:center;line-height:22px}
      .ph-head>svg,.ph-head>span{color:var(--signal)}
      .ph-badge[data-receipt]{color:var(--ph-jade);padding:6px 0;font-size:14px}
      .ph-head>strong,.dsh-work[data-work] .bar strong{font-weight:600;font-size:15px;letter-spacing:.01em}
      .ph-head>span{margin-inline-start:auto;font-size:13px;text-align:end}
      .ph-stages,.ph-files,.ph-track{display:flex;align-items:center;gap:9px;flex-wrap:wrap;margin-top:12px}
      .ph-stages>span{display:flex;align-items:center;gap:7px;flex:1 1 auto}
      .ph-stages>span:not(:last-child)::after{content:'';flex:1;border-top:1px dashed var(--ph-fine);min-width:10px}
      .ph-stages i,.ph-stack i{width:7px;height:7px;box-sizing:border-box;flex:none;display:inline-block;border:1.5px solid var(--signal);border-radius:50%}
      .ph-files span,.ph-stack>div{display:flex;gap:6px;align-items:center;font-weight:500;font-size:13px;line-height:20px}
      .ph-files span{padding:3px 9px 3px 6px;border:1px dashed var(--ph-fine);border-radius:7px}
      .ph-files span[data-ready=true]{border:1px solid color-mix(in srgb,var(--ph-jade) 30%,transparent);background:color-mix(in srgb,var(--ph-jade) 6%,transparent)}
      .ph-files small,.ph-note{color:var(--ph-muted);font-size:12px}
      .ph-note{display:flex;flex-wrap:wrap;gap:5px 16px;margin-top:10px;align-items:center}
      .ph-files svg{height:15px;color:var(--signal)}
      .ph-net{display:grid;grid-template-columns:minmax(0,1fr) minmax(20px,.95fr) minmax(84px,1.4fr) minmax(20px,.95fr) minmax(0,1fr);
        align-items:center;gap:0;margin-top:10px;background:radial-gradient(circle at 1px 1px,var(--ph-fine) .65px,transparent .8px) 0 0/12px 12px}
      .ph-net b{font-size:13px;font-weight:550;text-align:center;line-height:1.45;color:var(--ph-text)}
      .ph-net .ph-links{display:block;width:100%;max-width:none;fill:none;stroke:var(--signal);stroke-width:1.4}
      .ph-net .ph-links path{vector-effect:non-scaling-stroke;opacity:.47}
      .ph-net[data-phase=plan] path{stroke-dasharray:.045 .047}
      .ph-links .ph-carrier{opacity:0;stroke-width:2.5;stroke-dasharray:.14 .86}
      .ph-stack>div{height:26px;margin:3px 0;border:1px dashed var(--signal);box-sizing:border-box;padding:0 8px;
        border-radius:8px;justify-content:center;background:light-dark(#fff,#20242e);min-width:0}
      .ph-stack span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .ph-net:not([data-phase=plan]) .ph-stack>div{border-style:solid;border-color:color-mix(in srgb,var(--signal) 42%,transparent)}
      .ph-net:not([data-phase=plan]) i,.ph-ribbon[data-phase=ready] .ph-stages i{background:var(--signal)}
      .ph-net .ph-stack>[data-run=done]{--signal:var(--ph-jade);color:var(--signal);background:transparent;border-color:transparent}
      .ph-net .ph-stack>:is([data-run=failed],[data-run=stopped],[data-run=unknown]){--signal:var(--ph-gold);color:var(--signal)}
      .ph-track{gap:5px;font-size:12px;color:var(--ph-muted)}
      .ph-track>span{display:inline-flex;align-items:center;gap:4px}
      .ph-track>span:not(:last-child)::after{content:'';width:12px;height:1px;background:var(--ph-fine)}
      .ph-track b{color:var(--signal);font-weight:550}
      .ph-capacity{display:flex;align-items:center;gap:12px;color:var(--ph-muted);font-size:12px;margin-top:9px}
      .ph-capacity div{flex:auto;display:flex;gap:2px;min-width:36px;height:6px;border-radius:8px;background:var(--ph-fine);overflow:hidden}
      .ph-capacity i{display:block;background:var(--signal);border-radius:6px}
       .dsh-trace .route[data-graph] svg{flex-shrink:1;max-width:none}.dsh-trace .route[data-graph] .ph-links path{stroke-dasharray:none;animation:none}.dsh-trace .route[data-graph] .ph-links .ph-carrier{stroke-dasharray:.14 .86}.dsh-trace .route[data-graph] .ph-net[data-phase=plan] path{stroke-dasharray:.045 .047}.ph-ribbon .ds-board>svg{max-height:96px!important}
      .ph-ribbon input[type=range],.dsh-work input[type=range]{accent-color:var(--ph-blue);vertical-align:middle}
      .dsh-work[data-work] .bar{gap:9px;padding:0 0 10px;color:var(--ph-text)}
      .dsh-work[data-work] .bar svg,.ds-live[data-shape]>small:first-child{color:var(--ph-blue);font-size:14px;font-weight:550}
      .dsh-work[data-work] table,.ds-live[data-shape] table{border-spacing:0 3px;font-size:14px;font-variant-numeric:tabular-nums}
      .dsh-work[data-work] :is(textarea,input:not([type=checkbox],[type=range])){border-radius:7px;line-height:1.6;padding:5px 8px;box-sizing:border-box}
      .dsh-work[data-work] button{border-radius:8px;padding:4px 10px}
      .dsh-work[data-work] button.write{background:var(--ph-blue);color:light-dark(white,#141827)}
      .dsh-work[data-work] .ds-spark,.ds-live[data-shape] .ds-spark{color:var(--ph-jade);width:100%;max-height:82px}
      .ds-live[data-shape=outline]{display:grid;grid-template-columns:auto 1fr;align-items:start;gap:4px 15px}
      .ds-live[data-shape=outline]>div{grid-column:2;display:flex;align-items:center;gap:9px}
      .ds-live[data-shape=outline]>div small{display:inline-grid;place-items:center;width:20px;height:20px;border-radius:50%;color:var(--ph-blue);background:var(--ph-wash);font-weight:600;flex:none}
      .ds-live[data-shape=outline]>div em{margin-left:auto;font-size:12px;white-space:nowrap;font-style:normal;color:var(--ph-muted)}
      .ds-live[data-shape] .ds-split>div{padding:10px 12px;font-weight:550;border-inline-start:3px solid var(--ph-blue);background:var(--ph-wash)}
      .ds-live[data-shape] .ds-split>div:nth-child(2){border-color:var(--ph-jade)}
      .dsh-trace .route[data-graph]{display:block;width:100%;margin:0;box-sizing:border-box}
      .dsh-trace .route[data-graph] .ph-ribbon{margin-top:4px}
      .dsh-trace .route[data-graph] .ph-net{font-size:14px}
      .dsh-trace .route[data-graph] span{max-width:none}
      .ph-badge{display:inline-flex;align-items:center;gap:4px;font-size:12px;color:var(--ph-blue)}
      .ph-badge svg{width:15px}
      @container(max-width:420px){
        .ph-net{grid-template-columns:minmax(0,1fr) 18px minmax(102px,1.6fr) 18px minmax(0,1fr)}
        .ph-head{gap:6px}.ph-head>strong{font-size:14px}.ph-head span,.ph-net b,.ph-stack>div{font-size:12px}
        .ph-stack>div{padding:0 4px;gap:4px}
        .ph-stages,.ph-stages>span{gap:4px;font-size:12px}
        .ds-live[data-shape=outline]>div{grid-column:1/-1}
      }
      @media(prefers-reduced-motion:no-preference){
        @keyframes ph-draw{from{stroke-dashoffset:1}to{stroke-dashoffset:0}}
        @keyframes ph-travel{0%{stroke-dashoffset:.14;opacity:0}16%,80%{opacity:1}100%{stroke-dashoffset:-1;opacity:0}}
        @keyframes ph-lock{from{opacity:.1;transform:translateY(9px) scale(.91)}}
        @keyframes ph-enter{from{opacity:0;clip-path:inset(0 0 60% 0 round 15px)}}
        @keyframes ph-signal{50%{box-shadow:0 0 0 5px var(--ph-wash)}}
        @keyframes ph-sweep{from{box-shadow:inset 0 0 0 1px var(--signal)}}
        @keyframes ph-tuck{from{transform:scaleY(1.2);opacity:.6}}
        @keyframes ph-parts{from{transform:translateX(8px) scaleX(.75)}}
        .ph-ribbon,.dsh-work[data-work]{animation:ph-enter .26s cubic-bezier(.2,.75,.25,1)}
        .ph-ribbon[data-phase=used]{animation:ph-sweep .32s}
        .ph-stack>div,.ph-files span,.ph-stages span{animation:ph-lock .22s ease-out both}
        .ph-stack>div:nth-child(2),.ph-stages span:nth-child(2){animation-delay:45ms}
        .ph-stack>div:nth-child(3),.ph-stages span:nth-child(3){animation-delay:90ms}
        .ph-net .ph-stack>[data-run=done],.ph-ribbon[data-phase=lost] .ph-net{animation:ph-tuck .28s}
        .ph-net .ph-stack>[data-run=running] i,.ph-ribbon[data-phase=running] .ph-head svg{animation:ph-signal 1.4s ease infinite;border-radius:50%}
        .ph-net .ph-links .ph-carrier,.dsh-trace .route[data-graph] .ph-links .ph-carrier{animation:ph-travel .46s ease-out both}
        .ph-net[data-phase=running] .ph-links .ph-carrier,.dsh-trace .route[data-graph] .ph-net[data-phase=running] .ph-links .ph-carrier{animation-duration:.44s}
        .ph-capacity i{transition:width .3s;animation:ph-parts .26s ease-out both}
        .ph-ribbon[data-phase=sent] .ph-stages span{animation:ph-parts .28s ease-out}
        .ds-board polyline{stroke-dasharray:1;animation:ph-draw .42s ease-out both}
      }
    `;
    const sceneCSS = harnessCSS + `
      .ds-live,.ds-flow,.ds-resume,.ds-spark,.ds-board{--beam:var(--dsw-alias-state-business-primary,light-dark(#265fdc,#90b2ff));--dim:var(--dsw-alias-label-secondary,GrayText);--edge:color-mix(in srgb,currentColor 15%,transparent);color:var(--dsw-alias-label-primary,inherit);font:inherit;font-size:var(--dsh-content-font-size-secondary,13px);line-height:1.6;min-width:0;overflow-wrap:anywhere}
      .ds-live,.ds-board{margin-block:6px;padding-block:6px;max-height:min(28vh,230px);overflow:auto;overscroll-behavior:contain}
      .ds-live[data-shape=outline]{padding-block:12px;row-gap:7px}
      .ds-live[data-shape=outline]>div{display:flex;gap:6px;align-items:center;max-width:100%}
      .ds-live[data-shape=outline]>div>small{display:inline-grid;place-items:center;border-radius:50%;min-width:18px;height:18px;font-variant-numeric:tabular-nums;background:color-mix(in srgb,var(--beam) 9%,transparent);color:var(--beam)}
      .ds-live[data-shape=outline] .ds-placeholder{width:6em}
      .ds-live small,.ds-board small,.ds-flow small,.ds-resume small{color:var(--dim);font-size:inherit}
      .ds-live code{display:block;white-space:pre-wrap;background:#e279581c}
      .ds-live code[data-add=true]{background:#20ac791a}
      .ds-live table{width:100%;text-align:start;border-collapse:collapse}
      .ds-live :is(th,td){text-align:start;padding:3px 6px;border-bottom:1px solid var(--edge)}
      .ds-split{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(135px,100%),1fr));gap:8px}
      .ds-split>div{padding-inline:10px;border-inline-start:2px solid var(--beam)}
      .ds-placeholder{display:inline-block;height:.45em;background:var(--edge);width:32%;border-radius:5px}
      .ds-spark{margin:0;display:flex;justify-content:space-between;align-items:center;gap:8px;color:var(--beam);font-variant-numeric:tabular-nums}
      .ds-spark svg{max-width:50%}
      @media(prefers-reduced-motion:no-preference){
        @keyframes ds-line{from{stroke-dashoffset:1}to{stroke-dashoffset:0}}
        @keyframes ds-open{from{opacity:0;transform:translateY(4px)}}
        @keyframes ds-converge{from{opacity:0;transform:translateX(-14px) scaleX(.93)}}
        .ds-live :is(tr,code),.ds-live>div,.ds-board>div,.ds-resume,.ds-flow{animation:ds-open .2s ease-out}
        .ds-spark polyline,.ds-flow path{stroke-dasharray:1;animation:ds-line .4s ease-out both}
        .ds-split>div,.ds-flow .ds-node,.ds-flow .ds-source{animation:ds-converge .36s both}
        .ds-spark circle{animation:ds-open .15s}
      }
    `;


    // Parse a small polynomial grammar, never execute text from a conversation.
    function polynomial(source) {
      const raw = source.match(/(?:^|[^\w])(?:y|f\s*\(\s*x\s*\))\s*=\s*([^\n，。；,;?？]+)/i)?.[1];
      if (!raw) return;
      const expr = raw.replace(/\s+/g,'').replaceAll('²','^2').replaceAll('−','-').toLowerCase();
      if (!expr.includes('x') || expr.length>70 || !/^[+\-\dx*.^]+$/.test(expr)) return;
      const terms=expr.match(/[+-]?[^+-]+/g);
      if (!terms || terms.join('')!==expr) return;
      const coeff=[0,0,0];
      for (const term of terms) {
        const m=term.match(/^([+-]?)(?:(\d+(?:\.\d+)?)\*?)?(x(?:\^2)?)?$/);
        if (!m || (!m[2] && !m[3]) || term.endsWith('*')) return;
        coeff[m[3]==='x'?1:m[3]?2:0]+=(m[1]==='-'?-1:1)*Number(m[2]||1);
      }
      if(coeff.every(v=>Math.abs(v)<=1000)) return coeff;
    }
    function taskBoard(request, answer) {
      const zh=/[\u3400-\u9fff]/.test(request);
      const name=(cn,en)=>zh?cn:en;
      const coeff=polynomial(request) || (/函数|曲线|plot|graph/i.test(request) && polynomial(answer));
      if(coeff) return {kind:'plot',title:name('函数试算','Function explorer'),coeff,x:1,preview:'x ∈ [−10, 10]'};
      const kind=/行程|旅行|旅游|itinerary|travel plan/i.test(request)?'trip':
        /任务依赖|任务管理|管理任务|任务拆解|任务分解|task (?:board|dependencies|breakdown)/i.test(request)?'tasks':
        /准备发布|发布门禁|发布检查|release (?:check|gate|plan)/i.test(request)?'release':
        /排查错误|诊断故障|排查异常|调试错误|diagnose|debug (?:the|this)/i.test(request)?'debug':
        /改动影响|文件关系|测试范围|change impact|test scope/i.test(request)?'impact':null;
      if (!kind) return;
      const title={trip:name('行程与预算','Itinerary and budget'),tasks:name('任务依赖','Task dependencies'),
        release:name('发布核对','Release review'),debug:name('排查路径','Diagnosis'),impact:name('改动与测试','Changes and tests')}[kind];
      // Prefer individual itinerary rows to headings, repeated subtotals or
      // commentary about the same expense. Keep uncertain ranges editable.
      const stops = kind === 'trip' ? answer.split('\n').map(s => s.trim().replace(/^\||\|$/g, '').split('|'))
        .filter(cells => cells.length >= 2 && /^\s*(?:\d{1,2}[:：]\d{2}|第.{1,3}天|Day \d|上午|下午|晚上)/i.test(cells[0]))
        .map(cells => cells.map(s => s.trim()).join(' · ')) : [];
      const lines=stops.length ? stops.slice(0, 10) : answer.split('\n').map(s=>s.match(/^\s*(?:#{1,4}\s+|(?:[-*+]|\d+[.)、])\s*|(?=第.{1,3}天|Day \d))(.{1,160})$/i)?.[1])
        .filter(line => line && (kind !== 'trip' || !/合计|总计|总预算|小计|\b(?:total|subtotal)\b/i.test(line))).slice(0,10);
      const scope=answerScope({phase:'complete',end:Date.now(),answer});
      const checks=kind==='release'? [name('核对版本差异','Check version changes'),name('核对测试与 CI','Verify tests and CI'),name('核对发布授权','Check release approval')]:
        kind==='debug'?[name('复现错误','Reproduce'),name('定位根因','Find the cause'),name('验证修复','Test the fix')]:[];
      const list=kind==='impact'?[...new Set([...scope.source,...scope.tests])].slice(0,10):lines;
      if (!list.length && !checks.length) return;
      const entries=list.length?list:checks;
      const items=entries.map((line,i)=>{
        const done=/^\[[xX]\]/.test(line);
        const amount=/\d\s*[-–—~至]\s*\d+(?:\.\d+)?\s*元|[¥￥]\s*\d+\s*[-–—~至]/.test(line) ? null : line.match(/(?:[¥￥]\s*(\d+(?:\.\d{1,2})?)|(\d+(?:\.\d{1,2})?)\s*元)/);
        const deps=(line.match(/(?:依赖|depends on)\s*#?(\d+(?:\s*[,，、+和]\s*#?\d+)*)/i)?.[1].match(/\d+/g)||[]).map(Number).filter(n=>n>0 && n<=i);
        const previous=deps[0];
        return {line:line.replace(/^\[[xX ]\]\s*/,''),done,requires:previous>0&&previous<=i?previous:0,
          more:deps.slice(1),cost:amount?(amount[1]||amount[2]):''};
      });
      return {kind,title,items,preview:entries[0],paths:scope.source.concat(scope.tests).slice(0,5),
        version:kind==='release' && (request+' '+answer).match(/\bv?\d+\.\d+\.\d+\b/)?.[0]};
    }

    function plotView(state,change) {
      const [c,b,a]=state.coeff;
      const y=x=>Math.round((a*x*x+b*x+c)*1e6)/1e6;
      const points=Array.from({length:101},(_,i)=>y(i/5-10));
      const max=Math.max(1,...points.map(Math.abs));
      const at=n=>55-n*49/max;
      return h('div',{className:'ds-board'},
        h('svg',{viewBox:'0 0 320 110',style:{width:'100%',maxHeight:136},role:'img','aria-label':'f(x)'},
          h('path',{d:'M0 '+at(0)+'H320 M160 0V110',stroke:'currentColor',opacity:.22}),
          h('polyline',{pathLength:1,points:points.map((n,i)=>i*3.2+','+at(n)).join(' '),stroke:'var(--beam)',strokeWidth:1.7,fill:'none'}),
          h('circle',{cx:160+16*state.x,cy:at(y(state.x)),r:4,fill:'var(--beam)'})),
        h('label',null,'x ',h('input',{type:'range','aria-label':'x',min:-10,max:10,step:.1,value:state.x,
          onChange:e=>change({x:Number(e.target.value)})})),h('output',null,'  f('+state.x+') = '+y(state.x)),
        h('div',{className:'ph-plot-tune'},...state.coeff.map((v,i)=>h('label',{key:i},['c','b','a'][i]+' = '+v,
          h('input',{type:'range','aria-label':['c','b','a'][i],min:Math.min(-10,v),max:Math.max(10,v),step:0.1,value:v,
            onChange:e=>change({coeff:state.coeff.map((n,j)=>i===j?Number(e.target.value):n)})})))));
    }
    function boardView(state,change,field) {
      const {kind,items}=state, trip=kind==='trip';
      function update(i,values){
        const next=items.map((v,j)=>i===j?{...v,...values}:{...v});
        for(const v of next) if(prerequisites(v).some(n=>!next[n-1].done)) v.done=false;
        change({items:next});
      }
      const costOk=items.every(v=>!v.cost || /^\d{1,9}(?:\.\d{1,2})?$/.test(v.cost));
      const total=items.reduce((sum,v)=>sum+Math.round(Number(v.cost)*100),0)/100;
      const up=items.filter(v=>v.done).length;
      return h('div',{className:'ds-board'},
        boardMap(state),
        h('small',null,state.version&&state.version+' · ',trip?
          (costOk?(tr('已填预算','Entered budget')+' ¥'+total.toFixed(2)):tr('请检查金额','Check amounts')):
          tr('本地清单','Local checklist')+' '+up+'/'+items.length+' · '+tr('勾选不代表执行','Checks do not execute tasks')),
        !trip && h('progress',{max:items.length,value:up,style:{width:'100%',height:5}}),
        kind==='debug' && h('div',null,...state.paths.map(file=>h('code',{key:file},file+' '))),
        ...items.map(({line,done,requires,cost},i)=>h('div',{key:i,style:{display:'flex',alignItems:'center',gap:8,marginBlock:4}},
          h('small',null,i+1),
          !trip && h('input',{type:'checkbox',checked:done,'aria-label':line,disabled:prerequisites(items[i]).some(n=>!items[n-1].done),
            onChange:e=>update(i,{done:e.target.checked})}),
          h('div',{style:{flex:1}},field(tr('项目 ','Item ')+(i+1),line,v=>update(i,{line:v}))),
          trip && h('button',{type:'button',disabled:i===0,'aria-label':tr('提前一天 ','Earlier ')+(i+1),onClick:()=>{
            const next=items.slice();[next[i-1],next[i]]=[next[i],next[i-1]];change({items:next});
          }},'↑'),
          kind==='tasks' && i>1 && h('details',null,h('summary',null,tr('多选','More')),
            ...items.slice(0,i).map((_,j)=>h('label',{key:j},h('input',{type:'checkbox',checked:prerequisites(items[i]).includes(j+1),
              onChange:e=>{
                const list=prerequisites(items[i]).filter(n=>n!==j+1);if(e.target.checked)list.push(j+1);
                update(i,{requires:list[0]||0,more:list.slice(1)});
              }}),j+1))),
          trip && h('div',{style:{width:'6em'}},field('¥ '+(i+1),cost,v=>update(i,{cost:v}),false,{placeholder:'¥',inputMode:'decimal'})),
          kind==='tasks' && i>0 && h('select',{value:requires,'aria-label':tr('依赖 ','Depends on ')+(i+1),onChange:e=>update(i,{requires:Number(e.target.value),more:[]})},
            h('option',{value:0},tr('独立','Independent')),...items.slice(0,i).map((_,k)=>h('option',{value:k+1,key:k},(k+1)+' → '+(i+1)))))));
    }

    function prepareWorkspace(request, answer) {
      if (answer.length >= 3000 || /(?:不要|无需|不用|禁止)(?:打开|生成)?(?:表格|流程图|工作区|工具|互动|计算)|仅文字|只要文字|text only|no (?:tools?|workspace|tables?|diagrams?)/i.test(request)) return;
      const zh = /[\u3400-\u9fff]/.test(request);
      const local = (cn, en) => zh ? cn : en;
      const original=request.split(/[：:]/).slice(1).join(':').trim();
      const editor = () => ({ kind: 'edit',original:original && !privateText(original)?original:undefined, title: local('文字编辑器', 'Text editor'), text: answer,
        preview: local('基于回答编辑，保留原文', 'Edit a local copy of the answer') });
      const edit = /润色|改写|起草|写一(?:封|份|段|篇)|文案|编辑器|rewrite|draft (?:a|an)|polish (?:this|the)/i.test(request);
      const board = !edit && taskBoard(request,answer);
      if (board) return board;
      if (/(?:^|\n)\s*(?:\x60{3}|~{3})/.test(answer)) return edit ? editor() : undefined;
      const lines = answer.split('\n').map(s => s.trim());
      const table = lines.findIndex(line => /^\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?$/.test(line));
      if (table > 0) {
        const split = line => line.replace(/^\||\|$/g, '').split('|').map(cell => cell.trim().replace(/^(\*\*|__)(.+)\1$/, '$2'));
        const rows = [split(lines[table - 1])];
        let i = table + 1;
        while (lines[i]?.includes('|')) rows.push(split(lines[i++]));
        const cols = rows[0].length;
        if (cols >= 2 && cols <= 6 && split(lines[table]).length === cols && rows.length > 1 && rows.length <= 13 &&
            rows.every(r => r.length === cols && r.every(cell => cell.length <= 160 && !cell.includes('\\')))) {
          return { kind: 'table', title: local('可编辑表格', 'Editable table'), rows, alignment: split(lines[table]),
            preview: rows[0].join('  /  ') };
        }
        return editor();
      }
      if (/流程图|步骤图|工作流|梳理流程|操作步骤|flow ?chart|workflow|process diagram/i.test(request)) {
        const chain = lines.find(line => /(?:→|->|⟶)/.test(line));
        const steps = chain ? chain.split(/\s*(?:→|->|⟶)\s*/) :
          lines.map(line => line.match(/^(?:\d+[.、)]\s*|[-*] )(.+)$/)?.[1]).filter(Boolean);
        if (steps.length >= 2 && steps.length <= 10 && steps.every(s => s.length && s.length <= 96)) {
          return { kind: 'flow', title: local('流程图', 'Flow diagram'), steps,
            preview: steps[0] + ' → ' + steps.at(-1) };
        }
        return { ...editor(), fallback: !edit };
      }
      const compare = /(?:方案|策略|版本|路线|选项|计划|设计稿|options?|plans?|alternatives?|proposals?|versions?)/i.test(request)
        || lines.filter(s => /^(?:#{1,5}\s*)?(?:\*\*)?(?:方案|option|plan|proposal)\s*[A-D一二三四甲乙丙丁1-4](?:[.、:：—\s*-]|$)/i.test(s)).length >= 2;
      if (compare) {
        const plans = [];
        let explicit = false;
        for (const line of lines) {
          if (!line) continue;
          const plain = line.replace(/^#{1,5}\s+|^\d+[.)、]\s*/, '').replaceAll('**', '');
          const numbered = plain.match(/^(?:方案|策略|版本|路线|选项|计划|option|plan|version|proposal)\s*([A-D一二三四甲乙丙丁1-4])(?:[.、:：—\s-]+(.*)|$)/i);
          const heading = /^#{1,5}\s+|^\*\*[^*]+\*\*$/.test(line);
          if (heading && plans.length && /^(建议|结论|总结|对比|recommendation|summary|conclusion)[：:]?$/i.test(plain)) break;
          if (numbered || (heading && !explicit)) {
            if (numbered && !explicit) { plans.length = 0; explicit = true; }
            const name = numbered?.[2]?.replace(/^[·•]\s*/, '').trim() || plain;
            plans.push({ name, parts: [] });
          } else if (plans.length && !/^(?:#{1,5}\s+|建议[：:]|结论[：:]|总结[：:])/.test(line)) {
            plans.at(-1).parts.push({ value: line.replace(/^[-*+]\s+/, ''), checked: true });
          }
        }
        if (plans.length >= 2 && plans.length <= 4 && plans.every(p => p.name.length <= 72 && p.parts.length <= 6)) {
          for (const p of plans) if (!p.parts.length) p.parts.push({ value: p.name, checked: true });
          return { kind: 'compare', title: local('方案对照', 'Compare plans'), plans,
            preview: plans.map(p => p.name).join('  /  ') };
        }
      }
      const formula = request.replace(/^(?:请)?(?:帮我)?(?:计算(?:一下)?|算一下|算算|试算|calculate|evaluate)\s*[:：]?\s*/i, '')
        .replace(/[？?=。]$/, '').trim();
      if ((formula !== request || /[+*×÷()]/.test(formula)) && formula.length <= 120 && /^[\d\s+*/×÷().−-]+$/.test(formula) && /[+*/×÷−-]/.test(formula) && /\d/.test(formula)) {
        return { kind: 'calc', title: local('计算器', 'Calculator'), formula, preview: formula };
      }
      if (edit) return editor();
    }

    function calculate(formula) {
      if (formula.length > 120) return;
      const tokens = formula.replaceAll('×', '*').replaceAll('÷', '/').replaceAll('−', '-')
        .match(/\d+(?:\.\d*)?|\.\d+|\S/g) || [];
      let pos = 0;
      function factor() {
        const t = tokens[pos++];
        if (t === '+' || t === '-') return (t === '-' ? -1 : 1) * factor();
        if (t === '(') {
          const n = sum();
          return tokens[pos++] === ')' ? n : NaN;
        }
        return /^\d|^\.\d/.test(t) ? Number(t) : NaN;
      }
      function product() {
        let n = factor();
        while (tokens[pos] === '*' || tokens[pos] === '/') {
          const op = tokens[pos++], b = factor();
          if (op === '/' && b === 0) return NaN;
          n = op === '*' ? n * b : n / b;
        }
        return n;
      }
      function sum() {
        let n = product();
        while (tokens[pos] === '+' || tokens[pos] === '-') n += (tokens[pos++] === '+' ? 1 : -1) * product();
        return n;
      }
      const value = sum();
      if (pos === tokens.length && Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER) {
        return String(Number.isInteger(value) ? value : Number(value.toPrecision(14)));
      }
    }

    const workspaceCSS = continuationCSS + `
      .dsh-work .desk {border:1px solid var(--line);border-radius:16px;padding:14px 16px;background:linear-gradient(125deg,var(--soft),transparent 75%)}
      .dsh-work .bar {margin:0;gap:10px}
      .dsh-work .bar strong {min-width:0;font-size:16px;line-height:1.5}
      .dsh-work .bar strong small {overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .dsh-work .bar button {flex:none}
      .dsh-work .stage {margin-top:14px}
      .dsh-work button {min-width:32px}
      .dsh-work .foot {display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:14px}
      .dsh-work .foot small {flex:1 1 110px;margin:0}
      .dsh-work :is(input:not([type=checkbox]),textarea) {box-sizing:border-box;display:block;min-width:0;width:100%;height:auto;border:1px solid var(--line);
        background:var(--hover);border-radius:8px;padding:8px 10px;color:var(--text);font:inherit;line-height:1.55;resize:vertical}
      .dsh-work textarea {field-sizing:content;min-height:44px;max-height:260px}
      .dsh-work .columns {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
      .dsh-work .plan {--tone:var(--ink);min-width:0}
      .dsh-work .plan:nth-child(even) {--tone:light-dark(#14796d,#85ddc8)}
      .dsh-work .plan:nth-child(3) {--tone:light-dark(#7852bb,#ccb3ff)}
      .dsh-work .plan h4 {display:flex;align-items:center;gap:9px;margin:0 0 6px;font-size:15px;font-weight:600}
      .dsh-work .badge {display:grid;place-items:center;background:var(--tone,var(--ink));color:var(--on-ink);width:24px;height:24px;flex:none;font-size:13px;border-radius:50%}
      .dsh-work .plan .part {display:flex;gap:8px;padding:4px 8px;align-items:flex-start;border-inline-start:2px solid var(--tone);background:color-mix(in srgb,var(--tone) 6%,transparent);margin-bottom:4px}
      .dsh-work .plan input {accent-color:var(--tone);margin-top:8px}
      .dsh-work .plan textarea {flex:1;padding:5px 2px;font-size:14px;background:none;border:none;min-height:32px;resize:none}
      .dsh-work .plan .part:not(:has(:checked)) {border-color:var(--line);background:none}
      .dsh-work .plan input:not(:checked)+textarea {color:var(--sub)}
      .dsh-work .plan textarea:hover {background:var(--hover)}
      .dsh-work .join {height:12px;margin:2px 25% 0;border:1px solid var(--sub);border-top:0;border-radius:0 0 8px 8px;opacity:.6}
      .dsh-work .chain {list-style:none;margin:0;padding:0}
      .dsh-work .chain li {position:relative;display:flex;align-items:center;gap:6px;margin-bottom:14px}
      .dsh-work .chain li:not(:last-child)::after {content:"↓";color:var(--ink);position:absolute;left:7px;top:100%;line-height:14px}
      .dsh-work .chain input {flex:1}
      .dsh-work .grid-wrap {overflow:auto;max-height:310px;border:1px solid var(--line);border-radius:9px}
      .dsh-work table {width:100%;border-collapse:collapse;table-layout:fixed;font-size:14px}
      .dsh-work :is(th,td) {padding:3px;border:1px solid var(--line)}
      .dsh-work th {background:var(--soft);font-weight:600}
      .dsh-work table input:not([type=checkbox]) {border:none;background:none;padding:5px}
      .dsh-work table input:focus-visible {outline-offset:-2px}
      .dsh-work .total {display:block;font-size:26px;font-variant-numeric:tabular-nums;margin-top:8px}
      @container(max-width:500px){
        .dsh-work .columns {grid-template-columns:1fr}
        .dsh-work .join {display:none}
        .dsh-work .desk {padding:10px}
        .dsh-work .bar {gap:4px}
        .dsh-work .bar strong {flex-basis:55%}
        .dsh-work .bar .write {order:3;width:100%;margin-top:6px}
        .dsh-work .chain li {gap:3px}
        .dsh-work .foot {padding-inline-end:30px}
      }
    `;

    function numericBars(rows) {
      // Keep textual identifiers, mixed units and incomplete columns unscaled.
      return rows[0].map((_, j) => {
        const cells = rows.slice(1).map(r => r[j].trim());
        if (cells.length < 2 || !cells.every(v => /^[-+]?(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?%?$/.test(v) &&
            v.endsWith('%') === cells[0].endsWith('%'))) return;
        const values = cells.map(parseFloat);
        const min = Math.min(...values, 0), span = Math.max(...values, 0) - min;
        if (!span) return;
        return values.map(n => ({ sign: n < 0 ? 'negative' : 'positive', width: Math.abs(n)*100/span+'%',
          marginInlineStart: (Math.min(0,n)-min)*100/span+'%' }));
      });
    }

    function Workspace({ spec, dismiss, insert, automatic = false,originalPlot }) {
      const [open, expand] = React.useState(automatic);
      const [filter, filterRows] = React.useState('');
      const [state, edit] = React.useState(spec);
      const [merged, review] = React.useState(null);
      const [lastMerge, remember] = React.useState(null);
      const [status, notify] = React.useState('');
      const [busy, pending] = React.useState(false);
      const { kind, title } = spec;
      const change = patch => { edit({ ...state, ...patch }); notify(''); };
      const button = (name, onClick, disabled = false, props = {}) =>
        h('button', { type: 'button', onClick, disabled: busy || disabled, ...props }, name);
      const field = (label, value, update, multi = false, props = {}) =>
        h(multi ? 'textarea' : 'input', { 'aria-label': label, value, disabled: busy, maxLength: 3000,
          ...(multi ? { rows: 2 } : { type: 'text' }), onChange: e => update(e.target.value), ...props });
      const primary = { className: 'write' };
      const header = h('div', { className: 'bar' }, cue(kind === 'edit' ? 'file' : kind === 'calc' ? 'tune' : 'branch', 19),
        h('strong', null, title, !open && h('small', null, spec.preview)),
        button(open ? tr('收起', 'Collapse') : tr('展开', 'Open'), () => expand(!open), false,
          { 'aria-expanded': open, ...(open ? {} : primary) }),
        button(cue('close'), dismiss, false, { className: 'dismiss', 'aria-label': tr('关闭工作区', 'Dismiss workspace') }));
      const root = body => h('section', { className: 'dsh-continue dsh-work', 'data-work': kind, 'data-merged': merged !== null, 'aria-label': title,
        onKeyDown: e => e.stopPropagation() }, h('style', null, workspaceCSS + sceneCSS + '.dsh-work .desk{max-height:min(55vh,520px);overflow:auto;overscroll-behavior:contain}.dsh-work .ds-filter{max-width:15em;margin-block:4px}.dsh-work .part[data-distinct=true]{border-inline-start:2px solid var(--ink)}'), h('div', { className: 'desk' }, header, body));
      if (!open) return root(null);

      let body, value = '', note = tr('仅在本地编辑', 'Local edits only'), back, previous;
      const comparing = kind === 'compare' && merged === null;
      if (kind==='plot') {
        body=plotView(state,change);
        const [c,b,a]=state.coeff,x=state.x;
        value='f('+x+') = '+Math.round((a*x*x+b*x+c)*1e6)/1e6;
      } else if (state.items) {
        body=boardView(state,change,field);
        value=state.items.map((v,i)=>(kind==='trip'?(i+1)+'. ':'- ['+(v.done?'x':' ')+'] ')+v.line+
          (kind==='trip' && v.cost?' · ¥'+v.cost:'')+(prerequisites(v).length?' ← '+prerequisites(v).join(','):'')).join('\n');
        if (kind==='trip' && state.items.some(v=>v.cost && !/^\d{1,9}(?:\.\d{1,2})?$/.test(v.cost))) value='';
      } else if (comparing) {
        const selected = state.plans.map(plan => plan.parts.filter(p => p.checked && p.value.trim()));
        const contributors = selected.filter(parts => parts.length).length;
        const lines = [...new Set(selected.flat().map(part => part.value.trim()))];
        note = tr('已选 ' + contributors + ' 个方案，共 ' + lines.length + ' 项', contributors + ' plans · ' + lines.length + ' items');
        if (contributors >= 2) value = lines.map(s => '- ' + s).join('\n');
        if (lastMerge && lastMerge.base !== value && lastMerge.edited !== lastMerge.base) {
          previous = button(tr('查看上次草稿', 'Previous draft'), () => { review(lastMerge.edited); notify(''); });
        }
        const columns = state.plans.map(({ name, parts }, i) => {
          const letter = String.fromCharCode(65 + i);
          const patch = (j, diff) => change({ plans: state.plans.map((p, k) => k !== i ? p : { ...p,
            parts: p.parts.map((part, l) => l !== j ? part : { ...part, ...diff }) }) });
          return h('div', { className: 'plan', key: i },
            h('h4', null, h('span', { className: 'badge' }, letter), name),
            ...parts.map(({ value, checked }, j) => {
              const id = letter + (j + 1);
              return h('div', { key: j, className: 'part', 'data-distinct': !state.plans.some((p,k)=>k!==i && p.parts.some(part=>part.value===value)) },
                h('input', { type: 'checkbox', checked, 'aria-label': tr('合并 ', 'Include ') + id,
                  onChange: e => patch(j, { checked: e.target.checked }) }),
                field(tr('编辑 ', 'Edit ') + id, value, v => patch(j, { value: v }), true, { rows: 1 }));
            }));
        });
        body = h('div', null, h('div', { className: 'columns' }, ...columns),
          columns.length === 2 && h('div', { className: 'join', 'aria-hidden': true }));
      } else if (kind === 'edit' || merged !== null) {
        value = merged ?? state.text;
        if (merged !== null) back = button(tr('返回对照', 'Compare'), () => {
          remember({ base: lastMerge.base, edited: merged });
          review(null); notify('');
        });
        body = h('div', {className:'text-edit'},
          spec.original && h('div',{className:'ph-paper'},tr('原文 · ','Original · '),spec.original),
          spec.original && h('div',{className:'ph-ledger'},...spec.original.split('\n').slice(0,10).map((line,i)=>
            line===value.split('\n')[i]?null:button(tr('恢复原文第 ','Restore line ')+(i+1),()=>{
              const next=value.split('\n');next[i]=line;change({text:next.join('\n')});
            },false,{key:i}))),
          field(merged !== null ? tr('合并草稿', 'Merged draft') : title, value, v => {
          if (merged === null) change({ text: v });
          else { review(v); notify(''); }
        }, true, { rows: 6, maxLength: MAX_TEXT }), changesInText(merged === null ? (spec.original||spec.text) : lastMerge?.base ?? '', value));
        note = tr('本地草稿 · ' + value.length + ' 字符', value.length + ' characters');
      } else if (kind === 'table') {
        const rows = state.rows, cols = rows[0].length, bars = numericBars(rows);
        const line = row => '| ' + row.map(s => s.replaceAll('|', '\\|')).join(' | ') + ' |';
        value = [line(rows[0]), line(spec.alignment), ...rows.slice(1).map(line)].join('\n');
        const match = row => !filter || row.some(c=>c.toLowerCase().includes(filter.toLowerCase()));
        const selected = [rows[0],...rows.slice(1).filter(match)];
        body = h('div', null, originalPlot && state===spec && !filter ? originalPlot : spark(selected),
          automatic && field(tr('筛选行','Filter rows'),filter,filterRows,false,{type:'search',placeholder:tr('筛选行','Filter rows'),className:'ds-filter'}),
          h('div', { className: 'grid-wrap' },
          h('table', { style: { minWidth: cols * 115 + 'px' } }, h('tbody', null,
            ...rows.map((row, i) => h('tr', { key: i, hidden: !!i && !match(row) }, ...row.map((cell, j) =>
              h(i ? 'td' : 'th', { key: j }, field(String.fromCharCode(65 + j) + (i + 1), cell, v => {
                const next = rows.slice();
                next[i] = row.slice(); next[i][j] = v;
                change({ rows: next });
              }, false, { maxLength: 160 }),
                bars[j]?.[i-1] && h('span',{className:'numeric','aria-hidden':true,'data-sign':bars[j][i-1].sign},
                  h('i',{style:{width:bars[j][i-1].width,marginInlineStart:bars[j][i-1].marginInlineStart}}))))))))),
          button(tr('＋ 添加行', '+ Add row'), () => change({ rows: [...rows, rows[0].map(() => '')] }), rows.length >= 13));
      } else if (kind === 'flow') {
        const steps = state.steps;
        value = steps.every(s => s.trim()) ? steps.join(' → ') : '';
        const move = (i, j) => {
          const next = steps.slice();
          [next[i], next[j]] = [next[j], next[i]];
          change({ steps: next });
        };
        body = h('div', null, steps.some(s=>/[|｜]/.test(s)) && branchGraph(steps),
          h('small',null,tr('用 | 分隔同一步的并行分支','Separate parallel branches with |')),
          h('ol', { className: 'chain' }, ...steps.map((step, i) => h('li', { key: i },
          h('span', { className: 'badge' }, i + 1),
          field(tr('步骤 ', 'Step ') + (i + 1), step, v => change({ steps: steps.map((s, j) => i === j ? v : s) }),
            false, { maxLength: 96 }),
          button('↑', () => move(i, i - 1), i === 0, { 'aria-label': tr('上移 ', 'Move up ') + (i + 1) }),
          button('↓', () => move(i, i + 1), i === steps.length - 1, { 'aria-label': tr('下移 ', 'Move down ') + (i + 1) })))),
          button(tr('＋ 添加步骤', '+ Add step'), () => change({ steps: [...steps, ''] }), steps.length >= 10));
      } else {
        const n = calculate(state.formula);
        if (n !== undefined) value = state.formula + ' = ' + n;
        note = tr('支持四则运算和括号', 'Basic arithmetic and parentheses');
        body = h('div', null, field(title, state.formula, formula => change({ formula }), false, { maxLength: 120 }),
          h('output', { className: 'total', key: String(n), 'aria-live': 'polite' }, n ?? tr('请检查算式', 'Check expression')));
      }
      const blocked = !value.trim() || value.length > MAX_TEXT;
      const copy = async () => {
        try { await navigator.clipboard.writeText(value); notify(tr('已复制', 'Copied')); }
        catch { notify(tr('无法复制，可填入草稿后复制。', 'Copy unavailable. Copy from the draft instead.')); }
      };
      const write = async () => {
        pending(true);
        try {
          if (!await insert(value)) notify(tr('请检查会话状态和草稿后重试。', 'Check the session and draft, then retry.'));
        } finally { pending(false); }
      };
      return root(h('div', { className: 'stage' }, body,
        h('div', { className: 'foot' }, back, previous, h('small', { role: 'status' },
          value.length > MAX_TEXT ? tr('内容过长，请精简', 'Shorten the result') : status || note),
          comparing ? button(tr('合并预览', 'Preview merge'), () => {
              const draft = lastMerge?.base === value ? lastMerge : { base: value, edited: value };
              remember(draft); review(draft.edited); notify('');
            }, blocked, primary)
            : h(React.Fragment, null, button(tr('复制', 'Copy'), copy, blocked),
              button(tr('填入草稿', 'Use in draft'), write, blocked, primary)))));
    }

    function Continuation({ items, hint, single, dismiss, insert, zh, feedback }) {
      const local = (cn, en) => zh ? cn : en;
      const [excluded, exclude] = React.useState([]);
      const [copy, setCopy] = React.useState('');
      const chosen = items.filter(item => !excluded.includes(item));
      const checklist = chosen.map(item => '- [ ] ' + item).join('\n');
      const alternate = chosen.length === 1 && single;
      const disabled = !!items.length && !chosen.length;
      const copyList = async () => {
        try {
          await navigator.clipboard.writeText(checklist);
          setCopy(checklist);
        } catch { setCopy('manual'); }
      };
      const title = items.length ? feedback ? local('改进清单', 'Improvements') : local('要点清单', 'Key points')
        : hint.anchor || local('下一步', 'Next step');
      return h('section', { className: 'dsh-continue', 'aria-label': title },
        h('style', null, continuationCSS),
        h('div', { className: 'sheet' },
          h('div', { className: 'bar' }, cue('branch', 19), h('strong', null, title),
            !!items.length && h('button', { type: 'button', disabled, onClick: copyList, 'aria-live': 'polite' },
              copy && copy === checklist ? local('已复制', 'Copied') : local('复制清单', 'Copy list'), cue('copy')),
            h('button', { type: 'button', className: 'dismiss', 'aria-label': local('关闭建议', 'Dismiss suggestion'), onClick: dismiss }, cue('close'))),
          !!items.length && h('div', { className: 'options', role: 'group', 'aria-label': local('选择要继续的内容', 'Choose items') },
            ...items.map(item => h('label', { key: item }, h('input', { type: 'checkbox', checked: chosen.includes(item),
              onChange: e => { setCopy(''); exclude(e.target.checked ? excluded.filter(x => x !== item) : [...excluded, item]); } }), item))),
          copy === 'manual' && h('textarea', { readOnly: true, value: checklist, 'aria-label': local('手动复制清单', 'Copy manually'), onFocus: e => e.target.select() }),
          h('div', { className: 'apply' },
            h('div', { className: 'prompt', 'aria-live': 'polite' }, alternate ? alternate.description : hint.label,
              !!items.length && h('small', { role: 'status' }, disabled ? local('请先选择一项', 'Select an item first')
                : local('将带上勾选的 ' + chosen.length + ' 项', 'Include ' + chosen.length + ' selected'))),
            h('button', { type: 'button', className: 'write', disabled, onClick: () => insert(chosen, alternate) },
              local('填入草稿', 'Use in draft'), cue('insert'))),
          hint.note && h('details', null, h('summary', null, local('换个角度', 'Explore')), hint.note)));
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

    const canvasStyles = uiBase + `
      .dsh-future {height:100%;overflow:auto;overscroll-behavior:contain;padding:16px clamp(12px,4%,28px) 36px;
        font-size:14px;line-height:1.55;container-type:inline-size;--paper:var(--dsw-alias-bg-layer-1,Canvas)}
      .dsh-future * {box-sizing:border-box}
      .dsh-future .row {display:flex;align-items:center;gap:6px;flex-wrap:wrap}
      .dsh-future .between {justify-content:space-between}
      .dsh-future strong {font-weight:600}
      .dsh-future small,.dsh-future .meta {font-size:12px;color:var(--sub);line-height:1.6}
      .dsh-future .accent {color:var(--ink)}
      .dsh-future .goal {font-size:14px;white-space:pre-wrap;line-height:1.65;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
      .dsh-future .context {margin-bottom:17px;color:var(--sub)}
      .dsh-future .context .goal {color:var(--text);margin-block:3px}
      .dsh-future .context button {font-size:12px}
      .dsh-future .empty {display:grid;gap:10px;padding:48px 10px;max-width:34em}
      .dsh-future .empty strong {font-size:18px}
      .dsh-future .empty>svg {color:var(--ink)}
      .dsh-future .flow {margin:0 0 6px;position:relative;padding:0}
      .dsh-future .path {position:relative;padding:3px 0 7px 26px}
      .dsh-future .path:before {content:"";position:absolute;left:6px;top:0;bottom:0;width:15px;border-left:1px solid color-mix(in srgb,var(--ink) 34%,transparent)}
      .dsh-future .path:first-child:before {top:23px}
      .dsh-future .path:last-child:before {height:23px;border-bottom:1px solid color-mix(in srgb,var(--ink) 34%,transparent);border-bottom-left-radius:10px}
      .dsh-future .path:only-child:before {display:none}
      .dsh-future .path:last-child:not(.lead):after {display:none}
      .dsh-future .path:after {content:"";position:absolute;width:7px;height:7px;left:3px;top:20px;box-sizing:border-box;border-radius:50%;background:var(--paper);border:1.5px solid var(--ink)}
      .dsh-future .path.lead:after,.dsh-future .path.pull:after {background:var(--ink);box-shadow:0 0 0 4px var(--wash)}
      .dsh-future .branch {min-width:0;position:relative;padding:2px 0 5px;border-radius:15px}
      .dsh-future .lead .branch {background:var(--soft);padding:12px 15px 14px;margin:0 0 6px}
      .dsh-future .lead .kicker {color:var(--ink);font-size:13px;font-weight:600;min-height:25px;padding-right:32px}
      .dsh-future .pick {font-size:14px;justify-content:flex-start;font-weight:500;text-align:start;line-height:1.5;min-height:36px;gap:9px;min-width:0;flex:1;padding:5px 6px;overflow-wrap:anywhere}
      .dsh-future .pick b {flex:none;font-weight:500;font-size:12px;color:var(--sub)}
      .dsh-future .lead .pick {font-size:18px;font-weight:600;padding-inline:0;min-height:34px;max-width:calc(100% - 32px)}
      .dsh-future .lead .pick b {display:none}
      .dsh-future .pick[aria-pressed=false] b {display:none}
      .dsh-future .lead .pick:hover {background:transparent;color:var(--ink)}
      .dsh-future .lead .pick[aria-pressed=true] {background:transparent;text-decoration:underline;text-underline-offset:5px}
      .dsh-future .lead .pop {position:absolute;right:10px;top:9px}
      .dsh-future .path .use {font-size:13px}
      .dsh-future .path:not(.lead) .use {font-size:0;gap:0;width:32px;height:32px;padding:0;color:var(--ink)}
      .dsh-future .info {font-size:13px;color:var(--sub);margin-inline:6px;white-space:pre-wrap}
      .dsh-future .lead .info {margin:2px 0 12px}
      .dsh-future .row.headline {flex-wrap:nowrap;gap:3px}
      .dsh-future .row.actions {font-size:13px;gap:4px}
      .dsh-future .pop {padding:0;min-width:32px;height:32px;color:var(--sub);font-weight:600;letter-spacing:1px;font-size:13px}
      .dsh-future .extras {margin-top:7px;padding-top:7px;border-top:1px solid var(--line);font-size:13px}
      .dsh-future .extras button,.dsh-future .tools button {font-size:13px}
      .dsh-future .item {margin-top:10px}
      .dsh-future .block {padding-block:10px}
      .dsh-future details {border-top:1px solid var(--line);padding-block:5px;min-width:0}
      .dsh-future details[open] {padding-bottom:14px}
      .dsh-future summary {display:flex;align-items:center;gap:9px;min-height:40px;padding:6px 5px;font-size:13px;font-weight:500}
      .dsh-future summary::-webkit-details-marker {display:none}
      .dsh-future summary svg {color:var(--sub)}
      .dsh-future summary small {margin-left:auto;min-width:0;text-align:end}
      .dsh-future summary:after {content:"";flex:none;width:6px;height:6px;margin:0 5px 0 3px;transform:rotate(45deg);border:solid var(--sub);border-width:1.5px 1.5px 0 0}
      .dsh-future details[open]>summary:after {transform:rotate(135deg)}
      .dsh-future .note:not(:empty) {padding:6px 0 12px;color:var(--ink);display:block}
      .dsh-future .pair span {min-width:0;flex:1 1 160px;overflow-wrap:anywhere}
      .dsh-future .pair {margin:4px 0 12px;padding:6px 8px;background:var(--hover);border-radius:10px;font-size:13px}
      .dsh-future .tools form {padding-block:9px}
      .dsh-future .tools form input {flex:1 1 150px}
      .dsh-future .warn {color:inherit;border-left:2px solid #bd8131;padding-left:7px}
      .dsh-future .memory .memo {border-inline-start:2px solid var(--ink);padding:4px 10px;white-space:pre-wrap}
      .dsh-future .memory ol {padding-left:22px;margin:6px 0}
      .dsh-future .workspace-memory .task-trail {list-style:none;border-inline-start:1px solid var(--line);margin:15px 6px;padding:0 0 0 15px}
      .dsh-future .task-trail li {position:relative;margin-bottom:17px}
      .dsh-future .task-trail li:before {content:"";position:absolute;inset-inline-start:-19px;top:8px;width:7px;height:7px;border-radius:50%;background:var(--sub)}
      .dsh-future .task-trail li:first-child:before {background:var(--ink);box-shadow:0 0 0 4px var(--wash)}
      .dsh-future .task-trail strong {display:block;font-size:16px;padding-block:2px}
      .dsh-future .workspace-memory .relations {display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,175px),1fr));max-height:240px;overflow:auto;font-variant-numeric:tabular-nums;line-height:2;color:var(--ink)}
      .dsh-future .workspace-memory .row button[aria-pressed=true] {box-shadow:inset 0 0 0 1px var(--ink);color:var(--ink)}
      .dsh-future .memory textarea,.dsh-future .memory pre {display:block;width:100%;font:inherit;line-height:1.55;padding:11px;border:1px solid var(--line);border-radius:9px;color:inherit;background:var(--hover);white-space:pre-wrap;overflow-wrap:anywhere;resize:vertical;margin:8px 0}
      .dsh-future .memory .row button,.dsh-future .tools form button {font-size:13px;background:var(--hover)}
      .dsh-future .memory .row button:first-child,.dsh-future .tools form button {color:var(--ink);background:var(--soft)}
      .dsh-future .memory .row button:hover {background:var(--wash)}
      .dsh-future .memory .row {margin-block:6px}
      .dsh-future .dsh-lab output {display:block;font-variant-numeric:tabular-nums;margin-block:10px}
      .dsh-future .lab-result {font-size:23px;color:var(--ink)}
      .dsh-future .lab-track {height:7px;background:var(--wash);margin-block:4px;border-radius:3px;overflow:hidden}
      .dsh-future .lab-fields {display:grid;grid-template-columns:repeat(auto-fit,minmax(min(115px,100%),1fr));gap:10px;margin-block:10px}
      .dsh-future .lab-fields label {font-size:12px;min-width:0}
      .dsh-future .lab-fields input {display:block;width:100%;font-size:13px;accent-color:var(--ink);margin-top:3px}
      .dsh-future .lab-fields [aria-invalid=true] {border-color:#bd8131}
      @container(max-width:330px) {
        .dsh-future .path {padding-left:18px}
        .dsh-future .lead .branch {padding-inline:10px}
        .dsh-future .lead .pick {font-size:16px;max-width:100%}
        .dsh-future .row.actions {gap:3px}
        .dsh-future .lead .pop {right:4px}
        .dsh-future .lead .kicker {padding-right:28px}
      }
    `;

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
        edges.push(h('line', { pathLength:1, key: a.id, x1: 151, y1: 85, x2: a.x, y2: a.y, stroke: 'currentColor', opacity: .24 }));
        for (const b of nodes.slice(i + 1)) {
          const source = a.sources.includes(b.id) || b.sources.includes(a.id);
          if (source || a.tasks.some(task => b.tasks.includes(task))) {
            edges.push(h('line', { pathLength:1, key: a.id + b.id, x1: a.x, y1: a.y, x2: b.x, y2: b.y,
              stroke: 'var(--ink)', strokeWidth: 1.5, strokeDasharray: source ? undefined : '3 4', opacity: .75 }));
          }
        }
      }
      return h('figure', { style: { margin: '6px 0 10px', textAlign: 'center' } },
        h('svg', { 'data-map':true, viewBox: '0 0 302 170', width: '100%', style: { display: 'block', maxHeight: 160 }, 'aria-hidden': true },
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
        const labels = rows.map((r, i) => r[1].trim() || String.fromCharCode(65 + i));
        return { kind: 'chart', unit, labels, title: tr('数据对比', 'Compare values'),
          fields: labels.map(label => label + ' (' + unit + ')'),
          values: rows.map(r => r[2]) };
      }
    }

    function InteractiveLab({ spec, dismiss }) {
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
      const reset = h('button', { type: 'button', onClick: () => update(spec.values) }, tr('还原参数', 'Reset values'));
      const close = dismiss && h('button', { type: 'button', className: 'dismiss',
        'aria-label': tr('关闭互动', 'Dismiss preview'), onClick: dismiss }, cue('close'));
      const header = dismiss && h('div', { className: 'bar' }, h('style', null, continuationCSS), cue('tune', 19),
        h('strong', null, spec.title + tr(' · 本地互动', ' · Local preview')), reset, close);
      const field = i => h('input', { type: motion ? 'range' : 'number', step: motion || loan && i === 2 ? 1 : 'any',
        min: bounds?.[i][0] ?? -1e10, max: bounds?.[i][1] ?? 1e10, value: values[i], 'aria-label': spec.fields[i], 'aria-invalid': invalid(values[i], i),
        onKeyDown: e => e.stopPropagation(),
        onChange: e => { const next = e.target.value; update(old => old.map((v, j) => j === i ? next : v)); } });
      const valid = !values.some(invalid);
      const low = Math.min(0, ...numbers), span = Math.max(0, ...numbers) - low || 1;
      if (dismiss && spec.kind === 'chart') {
        const { labels } = spec;
        const high = Math.max(...numbers);
        const winners = labels.filter((_, i) => numbers[i] === high);
        const leader = winners.join(tr('、', ', '));
        const edited = values.some((v, i) => v !== spec.values[i]);
        return h('section', { className: 'dsh-continue dsh-lab', 'data-lab': spec.kind }, header,
          h('output', { 'aria-live': 'polite' }, valid
            ? h('div', { className: 'lab-head' }, h('strong', { className: 'lab-result' }, String(high)),
              spec.unit, h('span', null, leader + (winners.length > 1 ? tr('并列最高', ' tied for first') : tr('最高', ' leads'))))
            : tr('请输入有效数值。', 'Enter valid values.')),
          ...labels.map((label, i) => h('label', { className: 'lab-edit', key: i },
            h('span', null, label), valid ? bar(100 * (Math.min(0, numbers[i]) - low) / span, 100 * Math.abs(numbers[i]) / span) : h('span'),
            field(i))),
          h('small', null, edited ? tr('正在本地试算，原回答保持不变。', 'Local changes only. The answer is unchanged.')
            : tr('修改右侧数值，即时对比。', 'Edit a value for a live comparison.')));
      }
      let result;
      if (!valid) {
        result = h('small', null, loan ? tr('请核对本金、年利率和整年期限。', 'Check principal, rate and whole years.') : tr('请输入有效数值。', 'Enter valid values.'));
      } else if (loan) {
        const [principal, rate, years] = numbers;
        const months = years * 12, r = rate / 1200;
        const payment = r === 0 ? principal / months : principal * r / -Math.expm1(-months * Math.log1p(r));
        result = h('div', null, h('strong', { className: 'lab-result', key: fmt(payment) }, '¥' + fmt(payment)),
          tr(' / 月', ' / month'),
          h('div',{className:'loan-ratio','aria-hidden':true}, h('i',{style:{width:100*principal/(months*payment)+'%'}})),
          h('small',null,tr('本金占还款总额 ','Principal share '),fmt(100*principal/(months*payment))+'%'),
          h('div', null, tr('总利息约 ', 'Total interest ≈ '), '¥' + fmt(Math.max(0, payment * months - principal))));
      } else if (motion) {
        const distance = numbers[0] * numbers[1];
        result = h('div', null, h('strong', { className: 'lab-result' }, fmt(distance) + ' m'),
          bar(0, distance / 30), h('small', null, '0 – 3,000 m'));
      } else {
        result = numbers.map((n, i) => h('div', { key: i, className: 'item' },
          h('div', { className: 'row between' }, spec.fields[i], h('strong', null, values[i])),
          bar(100 * (Math.min(0, n) - low) / span, 100 * Math.abs(n) / span)));
      }
      return h(dismiss ? 'section' : 'details', { className: dismiss ? 'dsh-continue dsh-lab' : 'dsh-lab', 'data-lab': spec.kind },
        header || h('summary', null, spec.title, h('small', null, tr(' · 本地互动', ' · Local preview'))),
        h('small', null, spec.example ? tr('示例参数，可调整。', 'Editable example values. ') : tr('请核对输入与单位。', 'Check inputs and units. '),
          loan ? tr('固定年利率，按月等额本息，不含其他费用。', 'Fixed annual rate, equal monthly payments, no other fees.')
            : motion ? tr('路程 = 速度 × 时间。', 'Distance = speed × time.') : tr('按同一单位比较，零为基准。', 'One unit, zero baseline.')),
        h('output', { 'aria-live': 'polite' }, result),
        h('div', { className: 'lab-fields' }, ...values.map((value, i) => h('label', { key: i },
          spec.fields[i], motion ? ' · ' + value : '',
          field(i)))),
        !dismiss && reset);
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

    function Handoff({ packet, zh, insert, dismiss, busy }) {
      const local = (cn, en) => zh ? cn : en;
      const lang = zh ? 'zh' : 'en';
      const reasons = {
        'local-change': ['已记录文件改动', 'Files changed'],
        'completed-sequence': ['你常在这一步之后继续', 'Based on repeated completed tasks'],
        'project-tests': ['项目中发现测试', 'Tests detected in this project'],
        'release-checks': ['发布前需复核', 'Pre-release review'],
        'requested-plan': ['根据当前任务整理', 'Based on the current task'],
        failure: ['上次工具调用失败', 'The last tool failed'],
      };
      const labels = {
        frontend: ['前端', 'Frontend'], backend: ['后端', 'Backend'], documentation: ['文档', 'Documentation'],
        validation: ['验证', 'Validation'], review: ['审查', 'Review'], investigation: ['排查', 'Investigation'],
        partition: ['拆分任务', 'Partition'], assign: ['分配', 'Assign'], 'review-outputs': ['验收', 'Review outputs'],
        'verify-tests': ['核对测试', 'Verify tests'], 'check-changes': ['检查改动', 'Check changes'],
        'review-release': ['复核发布条件', 'Review prerequisites'], 'verify-change': ['验证改动', 'Verify changes'],
        'inspect-failure': ['排查失败', 'Investigate failure'], 'confirm-release-readiness': ['核对发布条件', 'Verify release readiness'],
      };
      const row = (name, values, separator = ' · ') => values?.length ? h('div', null, h('dt', null, name),
        h('dd', null, values.map(v => Object.hasOwn(labels, v) ? local(...labels[v]) : v).join(separator))) : null;
      const reason = reasons[packet.reason];
      return h('section', { className: 'dsh-continue dsh-handoff', 'data-kind': 'handoff',
        'aria-label': local('下一步计划', 'Next task plan') },
        h('style', null, uiBase + `
          .dsh-handoff{margin:12px 0;border-inline-start:3px solid var(--ink);padding:4px 14px;line-height:1.55}
          .dsh-handoff>header,.dsh-handoff>footer{display:flex;align-items:center;flex-wrap:wrap;gap:6px 12px}
          .dsh-handoff small,.dsh-handoff dt{color:var(--sub);font-size:.9em}
          .dsh-handoff p,.dsh-handoff details{margin:7px 0}
          .dsh-handoff summary{cursor:pointer;color:var(--ink)}
          .dsh-handoff dl{background:var(--soft);border-radius:8px;margin:6px 0;padding:8px 12px}
          .dsh-handoff dl>div{display:grid;grid-template-columns:minmax(5em,28%) 1fr;gap:8px}
          .dsh-handoff dd{margin:0}
          .dsh-handoff button{cursor:pointer;padding:6px 10px;border-radius:8px;background:transparent;color:inherit;font:inherit;border:0}
          .dsh-handoff button:first-child{background:var(--ink);color:var(--on-ink)}
          .dsh-handoff button:hover{filter:brightness(1.1);text-decoration:underline}
        `),
        h('header', null, h('strong', null, packet.title[lang]), reason && h('small', null, local(...reason))),
        h('p', null, packet.draft[lang]),
        !!(packet.tools.length || packet.skill || packet.team || packet.workflow.length || packet.checks.length) &&
          h('details', null, h('summary', null, local('查看准备内容', 'Review plan')),
            h('dl', null, packet.context?.changed > 0 && row(local('改动', 'Changes'),
                [local('已记录 ' + packet.context.changed + ' 个文件', packet.context.changed + ' files tracked')]),
              row(local('待核对', 'Checks'), packet.checks),
              row(local('可用工具', 'Tools'), packet.tools), row(local('技能', 'Skill'), packet.skill && [packet.skill]),
              row(local('工作流', 'Workflow'), packet.workflow, ' → '),
              row(local('并行', 'Parallel'), packet.team?.parallel), row(local('随后', 'Afterwards'), packet.team?.after)),
            h('small', null, local('仅供参考。未执行工具或启动团队。', 'Proposal only. No tools or teams started.'))),
        h('footer', null, h('button', { type: 'button', disabled: busy, onClick: () => insert(packet.draft[lang]) },
          local('填入草稿', 'Use in draft')),
          dismiss && h('button', { type: 'button', onClick: dismiss }, local('忽略', 'Dismiss'))));
    }

    const memoryLabels = {
        'inspect-tests': ['验证结果', 'Verify results'], 'inspect-related-files': ['检查代码', 'Inspect code'],
        'key-points': ['提炼重点', 'Key points'], implementation: ['功能开发', 'Implementation'], tests: ['回归测试', 'Regression tests'],
        review: ['代码审查', 'Code review'], release: ['发布检查', 'Release checks'], report: ['工作报告', 'Report'],
        workflow: ['工作流', 'Workflow'], team: ['团队分工', 'Team'], plugins: ['插件', 'Plugins'],
        schedule: ['日程', 'Schedule'], context: ['整理上下文', 'Context'], 'propose-fix': ['分析故障', 'Diagnosis'],
        summarize: ['总结', 'Summary'], explain: ['解释', 'Explanation'], table: ['表格', 'Table'],
        analyze: ['分析', 'Analysis'], compare: ['对比', 'Comparison'], translate: ['翻译', 'Translation'],
        visualize: ['可视化', 'Visualization'], examples: ['示例', 'Examples'], exercise: ['练习', 'Exercise'],
        'continue-writing': ['续写', 'Writing'], 'revise-draft': ['修订', 'Revision'], read: ['阅读', 'Reading'],
      };

    // The list seat has only a session id. Keep a short-lived, in-memory bit,
    // never titles, paths, prompts or branch contents. No per-row requests.
    const pendingRows = new Map(), rowUpdates = new Set();
    function indicate(id, pending) {
      const before=pendingRows.has(id);
      if (!pending) pendingRows.delete(id);
      else {
        if (!before && pendingRows.size>=64) pendingRows.delete(pendingRows.keys().next().value);
        pendingRows.set(id,Date.now()+90000);
      }
      if (before!==pending || pending) for (const update of rowUpdates) update();
    }
    function SessionMark({sessionId}) {
      const [,refresh]=React.useState(0);
      React.useEffect(()=>{
        const update=()=>refresh(n=>n+1);
        rowUpdates.add(update);
        return ()=>rowUpdates.delete(update);
      },[sessionId]);
      const end=pendingRows.get(sessionId);
      React.useEffect(()=>{
        if(!end) return;
        const timer=setTimeout(()=>{
          if (pendingRows.get(sessionId)===end) indicate(sessionId,false);
        },Math.max(0,end-Date.now()));
        return ()=>clearTimeout(timer);
      },[sessionId,end]);
      if(!end || end<=Date.now()) return null;
      const label=tr('有待继续的任务','Pending handoff');
      return h('span',{title:label,'aria-label':label,role:'img',className:'ph-badge'},h('style',null,harnessCSS),signatureIcon('resume'));
    }
    function useReturn(sessionId,cwd,enabled) {
      const [saved,keep]=React.useState(null);
      React.useEffect(()=>{
        keep(null);
        if(!enabled || !sessionId || !cwd) return;
        const controller=new AbortController();
        const drop=()=>{controller.abort();keep(null);};
        fetch('/api/speculative/canvas?sessionId='+encodeURIComponent(sessionId),{credentials:'same-origin',signal:controller.signal})
          .then(r=>r.ok?r.json():null).then(data=>{
            if(!controller.signal.aborted && data?.sessionId===sessionId && data.longMemory?.mode==='on')
              keep({sessionId,cwd,m:data.longMemory});
          }).catch(()=>{});
        const timer=setTimeout(drop,60000);
        controls.add(drop);
        return ()=>{controller.abort();clearTimeout(timer);controls.delete(drop);};
      },[sessionId,cwd,enabled]);
      return enabled && saved?.sessionId===sessionId && saved.cwd===cwd ? saved.m : null;
    }
    function reviewLabel(key){
      const names={
        'review-change':['最近的变更待验证','Recent changes need verification'],
        'review-branch':['切换分支后重新核对','Recheck after branch switch'],
        retry:['上次测试失败','Previous tests failed'],incomplete:['测试报告不完整','Incomplete test report'],
        retest:['测试后又有变更','Changes after tests']
      };
      return tr(...(names[key]||['待核对','Needs review']));
    }
    function pathLabel(key){
      const names={tests:['回归测试','Tests'],fix:['修复问题','Fix'],review:['审查变更','Review'],performance:['性能优化','Optimize'],
        structure:['架构重构','Refactor'],team:['团队分工','Team'],workflow:['工作流','Workflow'],gate:['发布检查','Release checks']};
      return tr(...(names[key]||['预演','Preview']));
    }
    function returnPlan(m) {
      if (!m || m.mode!=='on') return;
      if(m.avoid!=='tests' && !m.open?.some(t=>t.pinned) && (m.pending || m.changedDependencies?.length)){
        const n=m.changedDependencies?.length;
        const title=m.pending?reviewLabel(m.pending.reason):tr('上游项目有更新','Upstream changes');
        const items=[n && tr(n+' 个依赖项目有变更',n+' dependencies changed'),m.pending && new Date(m.pending.at).toLocaleDateString(),
          tr('需要复核','Needs review')].filter(Boolean);
        const insert=n?tr('检查上游项目变更对当前工作区的影响，列出需要重跑的测试。',
          'Check how upstream changes affect this workspace and list tests to rerun.'):
          tr('请先核对当前分支和上次的验证记录，补齐缺少的回归测试。','Review the current branch and previous verification, then fill missing regression coverage.');
        return {title,items,insert,revision:m.revision};
      }
      if(m.review && /^\d+\.\d+\.\d+$/.test(m.review.version)){
        const {version,branch,jobs}=m.review;
        return {title:tr('上次验收 · 发布前需复核','Past checks · recheck before release'),revision:m.revision,
          items:[branch,'CI ×'+jobs,'v'+version],
          insert:tr('先复核 v'+version+' 的分支差异、CI 和发布门禁，确认后再合并、打标签并发布。',
            'Recheck the v'+version+' diff, CI and release gate before requesting approval to merge, tag and publish.')};
      }
      const task=m.open?.find(t=>t.task!==m.avoid);
      const next=task?.task || m.profile?.weekly?.find(t=>t.task!==m.avoid)?.task;
      const routine=m.profile?.routines?.find(t=>t.from!==m.avoid&&t.to!==m.avoid);
      const links=m.graph?.links?.length;
      const edges=m.graph?.edges?.length;
      if (!next && !routine && !links && !edges) return;
      const label=k=>memoryLabels[k]?tr(...memoryLabels[k]):tr('未完成任务','open work');
      const message=next && [task?.version,label(next)].filter(Boolean).join(' ');
      return {revision:m.revision, insert:message && tr('继续'+message+'，先核对当前进度和未完成项。',
          'Continue '+message+'. Check progress and outstanding work first.'),
        title:task?tr('待继续','Resume'):tr('工作区习惯','Workspace pattern'),
        items:[message,routine && (label(routine.from)+' → '+label(routine.to)+' ×'+routine.count),
          edges && tr('已知文件关系 '+edges,edges+' file links'),
          links && tr('关联工作区 '+links,links+' linked workspaces')].filter(Boolean)};
    }

    function WorkspaceMemoryPanel({ data: m, busy, send, insert }) {
      const [pending, confirm] = React.useState(null);
      const active = m.mode === 'on', paused = m.mode === 'paused';
      const labels = memoryLabels;
      const label = task => tr(...labels[task]);
      const title = item => [item.version, label(item.task)].filter(Boolean).join(' ');
      const button = (text, onClick, props) => h('button', { type: 'button', disabled: busy, onClick, ...props }, text);
      const change = (text, action, args = {}, ask = false) => button(text, () => {
        if (ask) return confirm({ text, command: { action, ...args }, revision: m.revision });
        confirm(null);
        return send({ action, ...args });
      });
      const status = active ? tr(m.open.length + ' 项待办', m.open.length + ' open') : paused ? tr('已暂停', 'Paused')
        : m.mode === 'off' ? tr('未开启', 'Off') : tr('不可用', 'Unavailable');
      const row = (...children) => h('div', { className: 'row' }, ...children);
      function task(item) {
        const reason = item.reason === 'planned' ? tr('已计划', 'Planned') : item.reason === 'failed'
          ? tr('上次操作失败', 'Last step failed') : tr('上次中断', 'Interrupted');
        const date = item.due ? tr('日期 ', 'Due ') + new Date(item.due).toLocaleDateString()
          : new Date(item.at).toLocaleDateString();
        const draft = tr('继续' + title(item) + '，先核对当前进度和未完成项。',
          'Continue ' + title(item) + '. Check progress and outstanding work first.');
        return h('li', { key: item.id },
          h('small', null, [item.pinned && tr('已置顶', 'Pinned'), reason, date].filter(Boolean).join(' · ')),
          h('strong', null, title(item)),
          row(button(tr('填入草稿', 'Draft next step'), () => insert(draft)),
            change(item.pinned ? tr('取消置顶', 'Unpin') : tr('置顶', 'Pin'), 'pin', { id: item.id }),
            change(tr('标记完成', 'Mark done'), 'done', { id: item.id }),
            change(tr('不再建议此类', 'Avoid this task type'), 'avoid', { task: item.task })));
      }
      const styles = { auto: tr('自动', 'Auto'), brief: tr('简洁', 'Brief'), detailed: tr('详细', 'Detailed') };
      const { graph, profile } = m;
      const top = active && m.open.find(t => t.task !== m.avoid);
      return h('details', { className: 'workspace-memory memory tools', 'data-mode':m.mode },
        h('summary', null, cue('branch'), tr('工作区记忆', 'Workspace memory'),
          h('small', null, top ? title(top) : status)),
        m.mode === 'unavailable' ? h('p', null, tr('暂时无法读取本地存储。', 'Local storage unavailable.'))
          : h(React.Fragment, null,
            m.writeFailed && h('p', { role: 'alert' }, tr('上次保存失败，记录可能不完整。', 'Last save failed. Some history may be missing.')),
            !active && h('p', null, paused
              ? tr('保留已有记忆，暂停记录和预测。', 'Saved history is retained. Learning and recall are paused.')
              : tr('仅在此工作区跨会话保存任务类别、版本、日期、表达偏好和依赖关系摘要。不保存聊天原文。可随时暂停或清除。',
                'Save task types, versions, dates, preferences and hashed dependencies across sessions in this workspace. No chat text is saved. Pause or forget anytime.')),
            row(active ? change(tr('暂停记忆', 'Pause memory'), 'pause') : paused
              ? change(tr('恢复记忆', 'Resume memory'), 'resume') : change(tr('开启工作区记忆', 'Enable workspace memory'), 'enable', {}, true),
              (active || paused) && change(tr('忘记此工作区', 'Forget workspace'), 'forget', {}, true)),
            active && h(React.Fragment, null,
              h('small', null, m.workspace + ' · ' + status + ' · ' + tr('最近完成 ' + m.samples + ' 项', m.samples + ' completed')),
              m.pending && row(h('strong',null,reviewLabel(m.pending.reason)),
                change(tr('标记已复核','Mark reviewed'),'resolveCheck',{id:m.pending.id},true)),
              m.changedDependencies?.length>0 && h('p',null,
                tr('有变更的上游工作区 ','Changed upstream workspaces ')+m.changedDependencies.join(' · ')),
              m.avoid && row(h('span', null, tr('已忽略 ', 'Ignoring ') + label(m.avoid)), change(tr('恢复建议', 'Allow again'), 'allow')),
              m.open.length ? h('ol', { className: 'task-trail' }, m.open.map(task))
                : h('p', null, tr('中断、失败和计划中的任务会出现在这里。', 'Interrupted, failed and planned tasks will appear here.')),
              h('details', null, h('summary', null, tr('习惯与偏好', 'Habits & preferences'),
                h('small', null, styles[m.style === 'auto' ? profile.preferred : m.style])),
                row(...Object.entries(styles).map(([style, text]) =>
                  button(text, () => send({ action: 'style', style }), { key: style, 'aria-pressed': m.style === style }))),
                profile.frequent.length > 0 && h('p', null, tr('常做任务 · ', 'Frequent · ') + profile.frequent.map(label).join(' / ')),
                ...(profile.directions||[]).map(item=>row(h('span',null,
                  tr('近 30 天接续 ','Continued in the past 30 days ')+pathLabel(item.route)+' × '+item.count))),
                ...profile.routines.map(r => row(h('span', null, label(r.from) + ' → ' + label(r.to) + ' × ' + r.count),
                  change(tr('不再建议此类', 'Avoid this task type'), 'avoid', { task: r.to }))),
                ...profile.weekly.map(r => row(h('span', null, tr('往周同一时段 · ', 'This time in previous weeks · ') + label(r.task) + ' × ' + r.count),
                  change(tr('不再建议此类', 'Avoid this task type'), 'avoid', { task: r.task }))),
                h('small', null, tr('最近 90 天，越近期的行为权重越高。', 'Last 90 days, weighted toward recent activity.')),
                row(change(tr('重置偏好与习惯', 'Reset preferences and habits'), 'resetProfile', {}, true))),
              h('details', null, h('summary', null, tr('项目与工作区关系', 'Project & workspace links'),
                h('small', null, tr(graph.nodes + ' 个模块', graph.nodes + ' modules'))),
                h('small', null, tr('编号代表本视图中的模块。箭头指向依赖项。', 'Numbers identify modules in this view. Arrows point to dependencies.')),
                graph.scripts.length > 0 && h('p', null, graph.scripts.join(' · ')),
                h('div', { className: 'relations' },
                  ...graph.links.map(l => h('div', { key: l.workspace }, l.direction === 'dependent'
                    ? l.workspace + ' → ' + m.workspace : m.workspace + ' → ' + l.workspace)),
                  ...graph.edges.map(e => h('div', { key: e.from + '-' + e.to },
                    (e.kind === 'test' ? tr('测试 ', 'Test ') : tr('模块 ', 'Module ')) + e.from + ' → ' + tr('模块 ', 'Module ') + e.to))),
                row(change(tr('清除关系', 'Clear links'), 'resetGraph', {}, true)))),
            pending?.revision === m.revision && pending && row(
              h('strong', { role: 'status' }, pending.text + '?'),
              button(tr('确认', 'Confirm'), () => { confirm(null); return send(pending.command); }),
              button(tr('取消', 'Cancel'), () => confirm(null)))));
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
      return h('details', { className: 'memory', open: !!(started || m.requested || m.workflow) },
        h('summary', null, cue('inbox'), tr('未来记忆', 'Future Memory'),
          h('small', { className: m.inbox.length ? 'accent' : '' },
            m.inbox.length ? tr('待继续 ', 'Pending ') + m.inbox.length :
            m.saved ? tr('已保存流程', 'Workflow saved') : m.pattern ? tr('发现重复流程', 'Repeated workflow') :
            m.next ? tr('查看习惯', 'View pattern') : tr('收件箱与工作流', 'Inbox and workflows'))),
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
      count(a.anticipated, '提前算好', 'Computed ahead');
      if (a.resultOffered) parts.push(tr('已提前展示', 'Shown before follow-up'));
      count(a.resultViews, '草稿匹配', 'Matched drafts');
      if (Number.isFinite(a.resultLeadMs)) parts.push(tr('首次展示前已就绪 ', 'Ready before first display ') + a.resultLeadMs + ' ms');
      if (a.resultCopied) parts.push(tr('已复制结果', 'Result copied'));
      if (a.resultMatched) parts.push(tr('下轮提问命中', 'Matched next request'));
      if (a.resultDismissed) parts.push(tr('已关闭结果', 'Result dismissed'));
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
        h('div', { className:'ledger' }, ...[name,...parts].filter(Boolean).map((s,i) =>
          h('small',{key:s,style:{animationDelay:Math.min(i,6)*32+'ms'}},s))),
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
      const [expanded, setExpanded] = React.useState('');
      const request = React.useRef(null);
      React.useEffect(() => {
        let disposed = false, timer, current, lastTurn, writing = false;
        const load = async (payload, verifyInsert) => {
          if (disposed || writing) return;
          const before = payload?.action === 'prioritize' && editors.get(sessionId)?.current;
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
              setFlowRequest(0); setExpanded('');
              select([]); setText(''); announce('');
            }
            setData(result);
            if (verifyInsert) return verifyInsert(result);
            if (result.result === 'ok') {
              const live = before && editors.get(sessionId)?.current;
              if (live?.idle && live.turn && live.turn === before.turn && live.rev === before.rev && live.cwd === cwd &&
                  result.priority === payload.ids[0] && result.director?.preferred) {
                live.showPriority(result.director.revision);
              }
              for (const refresh of refreshHints) refresh(sessionId);
              if (!payload?.longMemory) {
                setExpanded(''); select([]); setText('');
                if (payload?.memory) setFlowRequest(0);
              }
              const change = payload?.memory?.action;
              announce(change === 'save' ? tr('已保存到当前工作区', 'Saved for this workspace')
                : change === 'keep' ? tr('已放入「未来记忆」中的收件箱。', 'Added to the inbox in Future Memory.')
                : tr('画布已更新', 'Canvas updated'));
            } else if (result.result) {
              const messages = {
                clarify: ['请点选一个方向，合并时选两个。', 'Select one direction, or two to merge.'],
                stale: ['方向已更新，请重新选择。', 'Directions changed. Select again.'],
                unavailable: ['本地存储不可用，请重试。', 'Storage unavailable. Try again.'],
                limit: ['本轮方向或锁定数量已达上限。', 'Branch or pin limit reached.'],
                invalid: ['试试「保留」「取消」「合并」或「如果…」。', 'Try keep, cancel, merge or what if.'],
              };
              const problem = (payload?.memory || payload?.longMemory) && ({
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
      const emptyCanvas = () => h('div', { className: 'empty' }, cue('branch', 28), h('strong', null, tr('从一个问题开始', 'Start with a question')),
        h('small', { role: 'status' }, notice || (data
          ? tr('发送一条具体目标，画布会在本会话中展示后续方向。', 'Send a specific goal to see directions for this session.')
          : tr('正在读取当前目标…', 'Loading the goal…'))));
      if (!data?.goal && !data?.longMemory) return root(emptyCanvas());
      const lab = data.goal && labFor(data.goal);
      const branches = data.branches;
      const ids = selection.filter(id => branches.some(b => b.id === id && !b.archived));
      const action = (name, targets = ids) => request.current?.({ revision: data.revision, action: name, ids: targets });
      const button = (label, onClick, props = {}, icon = null) => h('button', { type: 'button', onClick, disabled: busy, ...props }, label, icon);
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
      const insert = (branch, fromMemory, memoryRevision, packet) => {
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
        if (packet) return request.current?.(null, fresh =>
          fresh.revision === data.revision && fresh.handoff?.revision === packet.revision &&
          fresh.handoff.expiresAt > Date.now() && Object.values(fresh.handoff.draft).includes(prompt)
            ? applyDraft(fresh) : announce(tr('计划已过期，请重新检查。', 'Plan changed. Review it again.')));
        if (memoryRevision) return request.current?.(null, fresh =>
          fresh.revision === data.revision && fresh.longMemory?.mode === 'on' && fresh.longMemory.revision === memoryRevision
            ? applyDraft(fresh) : announce(tr('记忆已更新，请重新检查。', 'Memory changed. Check again.')));
        return branch ? request.current?.(null, applyDraft) : verifyMemory(applyDraft);
      };
      const workspacePanel = data.longMemory && !data.folded && h(WorkspaceMemoryPanel, {
        data: data.longMemory, busy, insert: prompt => insert(null, prompt, data.longMemory.revision),
        send: change => request.current?.({ revision: data.revision,
          longMemory: { ...change, revision: data.longMemory.revision, confirm: true } }),
      });
      const packet = data.handoff;
      const relay = !data.folded && packet?.expiresAt > Date.now() && h(Handoff, {
        packet, busy, zh: tr(true, false), insert: prompt => insert(null, prompt, null, packet),
      });
      const receipt = data.receipt;
      const feedback = receipt && h('p', { className: 'meta', role: 'status' }, tr('任务接力 · ', 'Task handoff · '),
        ({ pending: tr('等待正式结果', 'Awaiting results'), interrupted: tr('已中断', 'Interrupted'),
          failed: tr('相关工具失败，需要复核', 'A relevant tool failed. Review required.'),
          invalidated: tr('核对后文件已改变，需重新检查', 'Files changed after checking. Recheck required.'),
          observed: tr('已收到相关工具结果，仍需核对结论', 'Tool results observed. Verify the conclusion.'),
          unverified: tr('尚无可核对的执行结果', 'No matching result to check') })[receipt.status],
        !!receipt.matched?.length && ' · ' + receipt.matched.join(' · '));
      if (!data.goal) return root(relay, feedback, workspacePanel, emptyCanvas());
      const paths = data.folded ? live.slice(0, 1) : live;
      const learned = memory?.next && paths.find(b => b.id === data.director?.learnedBranch);
      const lead = paths.find(b => b.id === data.priority) || (!magnet && learned) || paths[0];
      const ordered = lead ? [lead, ...paths.filter(b => b !== lead)] : [];
      const archived = branches.filter(b => b.archived);
      const node = b => {
        const main = b === lead;
        const selected = ids.includes(b.id);
        const open = expanded === b.id;
        const first = b.id === data.priority;
        const files = data.materials.filter(r => r.owners.includes(b.id) && r.capability === 'file.read');
        const verified = b.status === 'ready' && files.length > 0 && files.every(f => f.status === 'ready');
        const reason = first ? tr('已设为优先', 'Your priority')
          : learned === b ? tr('按你的习惯', 'From your routine')
          : b.sources.length ? tr('合并方向', 'Combined direction')
          : b.impact ? tr('假设推演', 'What if')
          : tr('下一步建议', 'Suggested next step');
        const facts = [
          learned === b && tr('之前有 ' + memory.next.count + ' 次这样继续', 'Chosen ' + memory.next.count + ' times before'),
          b.locked && canvasStatus('locked'),
          verified ? files.map(f => f.target).join(', ') + tr(' 已核验', ' verified')
            : b.status === 'context' ? tr('根据本轮对话', 'Based on this conversation')
            : b.status === 'unverified' ? tr('材料待核对', 'Materials not verified') : canvasStatus(b.status),
          b.sources.length > 0 && tr('来自 ', 'From ') + b.sources.map(letter).join(' + '),
        ].filter(Boolean);
        const more = button('•••', () => setExpanded(open ? '' : b.id), {
          className: 'pop', 'aria-expanded': open, title: tr('更多操作', 'More actions'),
          'aria-label': tr('更多操作，', 'More actions for ') + b.label,
        });
        const use = button(tr('填入草稿', 'Use in draft'), () => insert(b), {
          className: main ? 'use primary' : 'use', title: tr('填入草稿，不会发送', 'Insert without sending'),
          'aria-label': tr('填入草稿，', 'Use in draft, ') + b.label,
        }, cue('insert', 15));
        return h('div', { key: b.id, 'data-state':b.status, className: 'path' + (main ? ' lead' : '') +
          (magnet && b.pull !== 'alternative' ? ' pull' : ''), role: 'listitem' },
          h('div', { className: 'branch' },
            main && h('div', { className: 'row kicker' }, cue(first ? 'pin' : 'branch'), reason),
            h('div', { className: 'row headline' },
              button(h(React.Fragment, null, h('b', null, selected ? '✓' : letter(b.id)), b.label), () => {
                if (selected) select(ids.filter(i => i !== b.id));
                else if (ids.length < 2) select([...ids, b.id]);
                else { announce(tr('请先取消一个选择。', 'Deselect one direction first.')); return; }
                announce('');
              }, { className: 'pick', 'aria-pressed': selected, title: tr('选中方向，可合并两项', 'Select two directions to merge'),
                'aria-label': tr('选择方向 ', 'Select direction ') + letter(b.id) + ' ' + b.label }),
              !main && use, more),
            h('div', { className: 'info' },
              (main || open || b.locked || ['expired','failed','preparing'].includes(b.status)) &&
                h('small', { className: verified ? 'row accent' : '' }, verified && cue('check', 14), facts.join(' · ')),
              b.origin && h('div', null, tr('原目标 · ', 'Earlier goal · '), b.origin),
              b.impact && h('div', { 'data-impact':true, key:b.impact }, impactText(b.impact)),
              b.conflicts.length > 0 && h('div', { className: 'warn' }, tr('待确认 · 是否允许使用服务器？', 'Conflict · Is a server allowed?'))),
            main && h('div', { className: 'row actions' }, use,
              memory && button(tr('稍后', 'Later'), () => sendMemory({ action: 'keep', id: b.id }),
                { title: tr('放入未来收件箱', 'Keep in future inbox') }, cue('inbox', 15))),
            open && h('div', { className: 'row extras' },
              !first && button(tr('优先', 'First'), () => action('prioritize', [b.id])),
              button(b.locked ? tr('解锁', 'Unpin') : tr('保留', 'Keep'), () => action(b.locked ? 'unlock' : 'lock', [b.id])),
              !main && memory && button(tr('稍后', 'Later'), () => sendMemory({ action: 'keep', id: b.id })),
              button(tr('取消方向', 'Cancel direction'), () => action('cancel', [b.id])))));
      };
      const material = r => h('div', { className: 'item material-line', key: r.id + r.status },
        h('small', { className: 'accent' }, r.owners.map(letter).join(' + '), ' → '),
        r.target, h('small', null, ' · ', r.capability === 'file.glob' ? tr('查找', 'Find') : tr('读取', 'Read'),
          ' · ', canvasStatus(r.status), r.dependsOn.length ? tr(' · 依赖查找结果', ' · After discovery') : ''));
      return root(
        h('div', { className: 'context' },
          h('div', { className: 'row between' },
            h('span', { className: 'row meta' }, cue('history', 14), tr('正在讨论', 'In this conversation')),
            button(data.folded ? tr('展开', 'Expand') : tr('聚焦一个方向', 'Focus on one'), () => action(data.folded ? 'expand' : 'fold'),
              { title: tr('只看首选方向，填入时要求给出最终方案', 'Focus on the first direction and request a final plan') }, cue(data.folded ? 'expand' : 'collapse', 14))),
          h('div', { className: 'goal', title: data.goal }, data.goal)),
        data.folded && h('small', null, tr('填入时会要求给出最终方案，保留必要确认。', 'The draft requests a final plan with required confirmations.')),
        relay, feedback,
        magnet && !data.folded && paths.length > 0 && magneticField(paths, letter, ids),
        h('div', { className: 'flow', role: 'list', 'aria-label': tr('可选方向', 'Directions') }, ...ordered.map(node)),
        !paths.length && h('p', { className: 'meta' }, archived.length
          ? tr('可以从下方恢复方向，或直接继续对话。', 'Restore a direction below or keep chatting.')
          : tr('暂时没有合适的建议，可以继续对话。', 'No suggestion yet. Continue the conversation.')),
        !!ids.length && !data.folded && h('div', { className: 'row between pair' },
          h('span', null, ids.map(name).join(' + '), ids.length === 1 && tr('　再选一项可合并', ' · Select one more to merge')),
          button(tr('取消选择', 'Deselect'), () => select([])),
          ids.length === 2 && button(tr('合并', 'Merge'), () => action('merge'), { className: 'primary' })),
        h('small', { className: 'note', role: 'status' }, notice),
        data.director?.quiet && h('p', { className: 'meta' }, tr('最近关闭了几次提示，输入区暂缓推荐。', 'Suggestions paused after recent dismissals.')),
        lab && !data.folded && h(InteractiveLab, { spec: lab, key: data.turn }),
        workspacePanel,
        memory && !data.folded && h(MemoryPanel, { key: memory.token + ':' + flowRequest, memory, busy, send: sendMemory,
          requested: !!flowRequest, insert: prompt => insert(null, prompt), verify: verifyMemory }),
        !data.folded && h('details', { className: 'tools' },
          h('summary', null, cue('tune'), tr('调整方向', 'Adjust directions'), h('small', null, tr('合并、推演与排序', 'Merge, explore or sort'))),
          h('div', { className: 'row between' },
            h('small', null, tr('点击两个方向的标题即可合并。', 'Select two titles to merge directions.')),
            button(tr('查看关联', 'Magnet'), () => setMagnet(!magnet), { 'aria-pressed': magnet, title: tr('优先显示锁定、共享或相关方向', 'Bring pinned, shared and likely paths closer') })),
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
            h('button', { type: 'submit', disabled: busy || !text.trim() }, tr('应用', 'Apply'))),
          h('small', null, tr('可以试试「如果只用本地文件呢？」', 'Try “What if we work offline?”')))),
        data.materials.length > 0 && h('details', null,
          h('summary', null, cue('file'), tr('准备材料', 'Materials'), h('small', null, data.materials.length)),
          ...data.materials.map(material)),
        !data.folded && data.questions.length > 0 && h('details', null, h('summary', null, cue('branch'), tr('待确认', 'Open questions'), h('small', null, data.questions.length)),
          ...data.questions.map(q => h('div', { className: 'item', key: q }, q))),
        archived.length > 0 && h('details', null, h('summary', null, cue('inbox'), tr('已收起', 'Set aside'), h('small', null, archived.length)),
          ...archived.map(b => h('div', { className: 'row between item', key: b.id },
            h('span', null, letter(b.id), ' · ', b.label), button(tr('恢复', 'Restore'), () => action('restore', [b.id]))))),
        h('details', null, h('summary', null, cue('history'), tr('预测回放', 'Replay'), h('small', null, data.replay.length || tr('本轮', 'This turn'))),
          turnDetails(data.activity, data.director),
          !data.replay.length && h('small', null, tr('下一次发送后可回看实际选择。', 'Send another message to see what happened.')),
          ...data.replay.map((r, i) => h('div', { className: 'block item replay', key: i },
            h('strong', null, r.goal), turnDetails(r.activity),
            ...r.suggestions.map((s, j) => h('div', { key: j }, s.label, h('small', null, ' · ', canvasStatus(s.outcome), ' · ', canvasStatus(s.status), s.learned && tr(' · 已学习', ' · Learned')))),
            h('div', { className: 'item' }, tr('实际发送 → ', 'Sent → '), r.actual)))));
    }

    // DSH rc.5 exposes a revision-checked insertion action, but no ghost slot.
    // Scope the adapter to the dock's own composer. Never edit Lexical's DOM.
    const editorSelector = '[data-composer-card] [data-input-scroll] [data-composer-input]';
    function MotionDock(props) {
      const anchor = React.useRef(null);
      const [surface, setSurface] = React.useState(null);
      React.useLayoutEffect(() => {
        const seat = anchor.current?.closest('[data-composer-seat]');
        if (!seat) return;
        let editor, clean, frame;
        const connect = () => {
          const roots = seat.querySelectorAll(editorSelector);
          const node = roots.length === 1 ? roots[0] : null;
          if (node === editor) return;
          clean?.();
          editor = node;
          if (!node) { setSurface(null); return; }
          const doc = node.ownerDocument;
          let active = true;
          const sync = () => {
            if (!active) return;
            const focused = doc.activeElement === node;
            const selection = doc.getSelection();
            const collapsed = focused && selection?.isCollapsed && node.contains(selection.anchorNode);
            const offset = collapsed ? selection.anchorOffset : -1;
            const target = collapsed ? selection.anchorNode : null;
            setSurface(old => old?.node === node && old.focused === focused && old.offset === offset &&
              old.target === target ? old : { node, focused, offset, target });
          };
          const schedule = () => {
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(sync);
          };
          node.addEventListener('focus', sync);
          node.addEventListener('blur', schedule);
          doc.addEventListener('selectionchange', schedule);
          sync();
          clean = () => {
            active = false;
            cancelAnimationFrame(frame);
            node.removeEventListener('focus', sync);
            node.removeEventListener('blur', schedule);
            doc.removeEventListener('selectionchange', schedule);
          };
        };
        connect();
        const observer = new MutationObserver(changes => {
          if (!editor || !seat.contains(editor) ||
              changes.some(change => Array.from(change.addedNodes).some(n => n.matches?.(editorSelector) || n.querySelector?.(editorSelector)))) connect();
        });
        observer.observe(seat, { childList: true, subtree: true });
        return () => { observer.disconnect(); clean?.(); };
      }, [props.sessionId]);
      // DSH's input dock spans the pane. Mirror ChatView's padded scrollport
      // and nested column so percentage widths also resolve in embedded views.
      // The answer tail is already in that column and needs no further inset.
      return h('div', { ref: anchor, className: 'dsh-prediction-dock' },
        h('style', null, `
          .dsh-prediction-dock {
            box-sizing:border-box;min-width:0;width:100%;
            padding-inline:calc(var(--dsh-composer-side-clearance,16px) + 16px);
          }
          .dsh-prediction-dock > .dsh-prediction-column {
            display:flex;flex-direction:column;min-width:0;width:100%;margin-inline:auto;
            max-width:var(--dsh-chat-content-width,100%);gap:var(--dsh-composer-stack-gap,6px);
          }
          .dsh-prediction-dock:not(:has(> .dsh-prediction-column > :not(style,[hidden]))) {display:none}
        `),
        h('div', { className: 'dsh-prediction-column' }, h(SpeculativeStatus, { ...props, surface })));
    }

    function motionSpan(surface, actions, text, revision) {
      try {
        const node = surface.node;
        if (!node.isConnected || !node.isContentEditable || node.dataset.phase !== 'plain' ||
            node.matches('[data-composer-composing],[data-composer-chip-selected],[aria-expanded=true],[aria-disabled=true]') ||
            node.style.getPropertyValue('--dsh-composer-hint') || node.querySelector('[data-composer-chip],[data-composer-quote],[data-composer-command]') ||
            node.closest('[data-composer-card]')?.querySelector('[role=listbox],[role=menu],[aria-expanded=true]')) return null;
        const doc = node.ownerDocument;
        if (doc.activeElement !== node) return null;
        const sel = doc.getSelection();
        if (!sel?.isCollapsed || !node.contains(sel.anchorNode) || !sel.rangeCount) return null;
        const span = actions?.captureInsertion?.();
        if (!span || span.draftRev !== revision || span.start !== span.end || !Number.isSafeInteger(span.start) ||
            span.start < 0 || span.start > text.length || typeof actions.insertText !== 'function') return null;
        // Lexical selection and browser selection may update on separate ticks.
        if (!text.includes('\n')) {
          const range = sel.getRangeAt(0).cloneRange();
          range.setStart(node, 0);
          if (node.textContent !== text || range.toString().length !== span.start) return null;
        }
        return { ...span };
      } catch { return null; }
    }

    function firstSegment(value) {
      const part = value.match(/^[，、。；！？,;!?\s]*[^，、。；！？,;!?\s]+/u)?.[0];
      if (!part) return value;
      if (/^[。！？.!?]*$/u.test(value.slice(part.length))) {
        if (!/^\p{Script=Han}{8,}/u.test(part)) return value;
        const split = part.match(/^.{2,}?(?=相关的|对应的|的|并|然后|再|以及|是否)/u);
        if (split) return split[0];
        if (typeof Intl.Segmenter === 'function') {
          const words = new Intl.Segmenter('zh', { granularity: 'word' }).segment(part);
          for (const { index } of words) if (index >= 4 && index < part.length - 1) return part.slice(0, index);
        }
        return value;
      }
      return part;
    }

    // The only source for these excerpts is the visible completed answer.
    // Keep them distinct from files validated by the read-only scheduler.
    function answerScope(exchange) {
      if (exchange?.phase !== 'complete' || exchange.end + 90000 <= Date.now()) return;
      const answer = exchange.answer;
      const paths = Array.from(answer.matchAll(/(?:^|[\s(\x60])((?:[\w.-]+\/){0,6}[\w.-]+\.(?:[cm]?[jt]sx?|py|rs|go|java|vue|css|html|cpp|cs|rb))(?=$|[^\w])/g),
        match => match[1]).filter(path => path.length <= 110 && !path.includes('..'));
      const tests = paths.filter(path => /(^|[./_-])(?:tests?|spec)([./_-]|$)/i.test(path));
      const source = paths.filter(path => !tests.includes(path));
      const diff = answer.match(/\x60{3}diff\s*\n([\s\S]*?)\n\x60{3}/i)?.[1]
        ?.split('\n').filter(line => /^[+-](?![+-])/.test(line) && line.length <= 145).slice(0, 4);
      return { tests, source, diff, coding: paths.length || /修复|回归|改动|代码|bug fix|regression|code change/i.test(answer) };
    }

    function localCompletion(text, pos, exchange, preview) {
      const prefix = text.slice(0, pos), suffix = text.slice(pos);
      if (!prefix.trim() || (suffix && !/^[，。！？；,;.!?\s]/u.test(suffix)) || privateText(text) ||
          /[\r\n\x60]|(?:^|\s)[@#]|不要|不必|取消|禁止|do not\b/i.test(text)) return null;
      const project = !suffix && contextualCompletion(prefix,outlook(text,exchange,preview),exchange);
      if(project) return project;
      const scope = answerScope(exchange);
      const variant=!suffix && variations(prefix,scope);
      if(variant)return variant;
      const coding = scope?.coding;
      const options = [
        ...(coding ? ['先跑全量回归测试，检查这次修复。', '先看这次改动，再决定测试范围。', '只跑相关的回归测试。'] : []),
        ...(scope ? [followUp(exchange)?.insert] : []),
        '先看这次改动，再决定测试范围。', '先跑全量回归测试，检查是否有遗漏。',
        '继续分析这个问题，并给出具体的修改建议。', '请检查相关的回归测试，并说明测试范围。',
        'Summarize the changes and suggest the next step.', 'Review the changes and suggest regression tests.',
      ];
      const full = (prefix.length >= 2 || coding) && options.find(s => s?.startsWith(prefix) && s !== prefix);
      const fallback = !full && draftHint(prefix, [], '');
      let insert = full ? full.slice(pos) : fallback?.kind === 'completion' ? fallback.insert : '';
      if (suffix) {
        insert = insert.split(/[，。！？；,;!?]/u)[0];
        if (suffix.includes(insert)) return null;
      }
      if (!insert) return null;
      return { kind: 'completion', label: insert, insert, local: true,
        until: scope && full ? exchange.end + 90000 : undefined };
    }

    const motionCSS = [
      `
      @media(prefers-reduced-motion:no-preference){
        @keyframes ds-branch{0%{opacity:0;transform:translateY(-4px)}12%,76%{opacity:.85;transform:none}100%{opacity:0}}
        @keyframes ds-ink{from{clip-path:inset(0 calc(100% - var(--caret,0px)) 85% 0)}to{clip-path:inset(0)}}
        @keyframes ds-halo{50%{box-shadow:0 0 0 6px #528dff20,0 0 12px var(--accent)}}
        @keyframes ds-orbit{from{offset-distance:0%}to{offset-distance:100%}}
        @keyframes ds-set{from{background-color:#528dff20}to{background-color:transparent}}
        .dsh-motion:not(.searching) .forecast:not(.middle){animation:ds-ink .18s cubic-bezier(.2,.75,.3,1) both}
        .dsh-motion.searching .forecast .pulse{animation:ds-halo .74s ease-in-out infinite alternate}
        [data-composer-card]:has(.dsh-motion.preparing:not([hidden]))::after{
          content:"";position:absolute;pointer-events:none;inset:0 auto auto 0;width:56px;height:2px;border-radius:1px;
          background:linear-gradient(90deg,transparent,var(--dsw-alias-state-business-primary,#447fff));
          offset-path:inset(1px round 18px);animation:ds-orbit 1.65s linear infinite}
        [data-composer-input]:has(~ .dsh-motion.placed:not([hidden])){animation:ds-set .12s ease-out}
        .dsh-motion .other-path:not([hidden]){display:block;text-indent:0;color:var(--soft);font-size:.9em;animation:ds-branch 2.4s both}
      }
      @media(prefers-reduced-motion:reduce){.dsh-motion .other-path:not([hidden]){display:block;color:var(--soft);font-size:.9em;text-indent:0}}
      .dsh-motion:not(.preparing) .track{display:none}
      `,
      '.dsh-motion{--accent:var(--dsw-alias-state-business-primary,light-dark(#255fdd,#8cb0ff));--soft:var(--dsw-alias-label-secondary,light-dark(#57657d,#a8b4c8));color:var(--accent);pointer-events:none;user-select:none}',
      '[data-composer-card]:has(.dsh-motion:not([hidden])){outline:1px solid color-mix(in srgb,var(--dsw-alias-state-business-primary,#467cf5) 35%,transparent);outline-offset:1px}',
      '[data-composer-placeholder]:has(~ .dsh-motion:not([hidden])){visibility:hidden}',
      '.dsh-motion .forecast{position:absolute;box-sizing:border-box;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;pointer-events:none;color:color-mix(in srgb,var(--accent) 38%,var(--soft));opacity:.8;animation:dsh-reveal .26s ease-out both}',
      '.dsh-motion .forecast.middle{border-inline-start:2px solid var(--accent);padding-inline-start:6px}',
      '.dsh-motion .pulse{display:inline-block;width:4px;height:4px;margin:0 10px 3px;border-radius:50%;background:currentColor;box-shadow:-7px 0 currentColor,7px 0 currentColor;animation:dsh-pulse .36s ease-in-out alternate 2}',
      '.dsh-motion .track{position:absolute;inset:0 10px auto;height:2px;background:linear-gradient(90deg,transparent,var(--accent),transparent) no-repeat;background-size:36% 100%;animation:dsh-track .86s ease-in-out both}',
      '.dsh-motion .track.pending{animation-iteration-count:1}',
      '.dsh-motion .status{display:flex;align-items:center;gap:7px;padding:3px 14px 6px;font-size:13px;line-height:20px;white-space:nowrap}',
      '.dsh-motion .track.pending{height:1px}.dsh-motion .track.pending:after{content:"";display:block;border-top:1px dashed currentColor;opacity:.55}',
      '.dsh-motion .status:before{content:"";width:16px;height:16px;flex:none;background:currentColor;clip-path:polygon(0 49%,25% 49%,40% 4%,63% 80%,75% 45%,100% 45%,100% 54%,81% 54%,62% 100%,40% 30%,32% 58%,0 58%);animation:dsh-rise .22s ease-out}',
      '.dsh-motion.placed .status:before{clip-path:polygon(6% 53%,14% 45%,39% 69%,86% 19%,94% 27%,39% 85%)}',
      '.dsh-motion .status span{overflow:hidden;text-overflow:ellipsis}',
      '.dsh-motion.searching{animation:none}.dsh-motion.searching .status{animation:dsh-delay .1s step-end both}',
      '.dsh-motion.searching .status{position:absolute;right:10px;top:-3px;padding:0 3px;font-size:11px;line-height:14px;background:var(--dsw-alias-bg-layer-1,Canvas);border-radius:4px}',
      '.dsh-motion.searching .status:before{display:none}',
      '.dsh-motion button{all:unset;margin-inline-start:auto;pointer-events:auto;cursor:pointer;padding:1px 7px;border-radius:6px;background:color-mix(in srgb,currentColor 7%,transparent);white-space:nowrap}',
      '.dsh-motion button:hover,.dsh-motion button:focus-visible{outline:1px solid currentColor}',
      '.dsh-motion.empty-prompt .forecast{color:var(--soft);padding-inline-end:78px;animation-duration:.2s}',
      '.dsh-motion.empty-prompt .status{position:absolute;inset:0 0 auto auto;padding:1px 2px;color:var(--soft);font-size:12px}',
      '.dsh-motion[data-source=preview] .forecast{animation:none;opacity:.72}',
      '.dsh-motion[data-source=preview] .status small{color:var(--accent);font-size:12px}',
      '@media(prefers-reduced-motion:no-preference){.dsh-motion[data-source=preview] .forecast:after{content:"";display:inline-block;width:4px;height:4px;margin:0 0 3px 5px;border-radius:50%;background:var(--accent);animation:dsh-pulse .6s ease-in-out alternate infinite}}',
      '.dsh-motion.empty-prompt .status:before,.dsh-motion.empty-prompt .track{display:none}',
      '.dsh-motion.empty-prompt .status span{position:absolute;clip-path:inset(50%);width:1px;height:1px}',
      '.dsh-live-plan{display:flex;align-items:center;flex-wrap:wrap;gap:4px 12px;min-width:0;overflow-wrap:anywhere;color:var(--dsw-alias-label-secondary,inherit);font-size:var(--dsh-content-font-size-secondary,13px);line-height:1.6;padding:6px 0;animation:dsh-rise .22s ease-out}',
      '.dsh-live-plan strong{font-weight:500;color:var(--dsw-alias-state-business-primary,inherit)}',
      '.dsh-live-plan code{font-size:inherit;overflow-wrap:anywhere;border-bottom:1px dashed currentColor}',
      '.dsh-live-plan[data-stage=ready] code{border-bottom-style:solid}',
      '.dsh-live-plan[data-stage=packet] code{font-family:inherit}',
      '.dsh-motion .sp-material{border-inline-start:1px solid currentColor;padding-left:6px;max-width:12em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-state-business-primary,inherit)}@media(prefers-reduced-motion:no-preference){.dsh-motion .sp-material{animation:ds-branch-in .22s ease-out both}@keyframes ds-branch-in{from{opacity:0;transform:translateX(10px) scale(.9)}}}.dsh-motion .forecast.middle:before{content:"";position:absolute;left:0;top:0;width:min(100%,var(--caret));border-top:1px dashed currentColor}',
      '@media(prefers-reduced-motion:no-preference){.dsh-live-plan code,.dsh-motion .forecast.middle:before{animation:dsh-reveal .2s ease-out both}.dsh-live-plan code+code{animation-delay:45ms}}',
      '@keyframes dsh-pulse{from{opacity:.35;transform:scale(.75)}to{opacity:1;transform:scale(1.1)}}',
      '@keyframes dsh-delay{from{opacity:0}to{opacity:1}}',
      '@keyframes dsh-track{from{background-position:-60% 0;opacity:0}35%{opacity:.85}to{background-position:160% 0;opacity:0}}',
      '@keyframes dsh-reveal{from{clip-path:inset(0 100% 0 0);opacity:.35}to{clip-path:inset(0);opacity:.8}}',
      '@keyframes dsh-rise{from{opacity:0;transform:translateY(4px)}}',
      '@media(prefers-reduced-motion:reduce){.dsh-motion,.dsh-motion *,.dsh-live-plan{animation:none!important}.dsh-motion .track{display:none}}',
    ].join('');

    function motionPlan(hint, data, text, exchange) {
      const packet = hint.packet;
      const plan = hint.id && data?.plans?.find(p => p.intentId === hint.id && p.revision === data.revision && p.expiresAt > Date.now());
      const files = plan?.tasks?.filter(t => t.capability === 'file.read' && t.started)
        .map(t => t.arguments?.path?.split(/[\\/]/).pop()).filter(Boolean) || [];
      const assets = packet ? [...(packet.tools || []), ...(packet.workflow || []).map(stageName), ...(packet.skill ? [packet.skill] : []),
        ...(packet.team?.roles || []).map(stageName)] : files.length ? files : data?.draftPreview?.files || [];
      const title = packet?.title?.[hint.zh ? 'zh' : 'en'] || (hint.state === 'ready' ? tr('已预读', 'Prepared') :
        hint.state === 'preparing' ? tr('正在预读', 'Reading') : '');
      if (!title || !assets.length) {
        const scope = answerScope(exchange);
        if (!scope || !hint.insert) return null;
        const intention = text + hint.insert;
        const review = /先看|查看改动|review the changes|diff\b/i.test(intention);
        const testing = /测试|回归|用例|tests?|regression/i.test(intention);
        const names = review ? scope.source : testing ? scope.tests : [];
        const diff = review && scope.diff;
        if (!names.length && !diff?.length) return null;
        return h('div', { className: 'dsh-live-plan', 'data-stage':'change', key: review ? 'changes' : 'tests' },
          h('strong', null, review ? tr('改动预览', 'Change preview') : tr('相关测试', 'Related tests')),
          [...new Set(names)].slice(0, 3).map(name => h('code', { key: name }, name)),
          h('span', null, tr('来自上轮回答', 'From last reply')),
          diff && diff.map((line, i) => h('code', { key: i, style: { flexBasis: '100%', whiteSpace: 'pre-wrap',
            padding: '2px 8px', background: line[0] === '+' ? '#15966e1c' : '#dc60551c' } }, line)));
      }
      return h('div', { className: 'dsh-live-plan', 'data-stage': packet ? 'packet' : hint.state, key: title }, h('strong', null, title),
        [...new Set(assets)].slice(0, 4).map(name => h('code', { key: name }, name)),
        packet && h('span', null, tr('仅规划，尚未执行', 'Plan only')));
    }

    function mountMotion(node, view) {
      const doc = node.ownerDocument, host = node.parentElement;
      const layer = doc.createElement('div');
      layer.className = 'dsh-motion';
      const append = (tag, cls, label = '', parent = layer) => {
        const el = doc.createElement(tag);
        el.className = cls;
        el.textContent = label;
        parent.appendChild(el);
        return el;
      };
      const { phrase, pos, text, pending, message, partial } = view;
      if (!text && phrase && !view.material && !pending) layer.classList.add('empty-prompt');
      layer.setAttribute('data-source', view.preview ? 'preview' : view.model ? 'model' : 'local');
      if (view.searching) layer.classList.add('searching');
      if (view.preparing) layer.classList.add('preparing');
      if (view.placed) layer.classList.add('placed');
      const middle = pos < text.length;
      append('div', pending ? 'track pending' : 'track');
      const ghost = append('div', 'forecast' + (middle ? ' middle' : ''), phrase);
      ghost.setAttribute('aria-hidden', 'true');
      if (view.alternative && phrase && !middle) {
        const alt = append('span', 'other-path', '↳ ' + view.alternative, ghost);
        alt.addEventListener('animationend', () => { alt.hidden = true; if (alive) layout(); }, {once:true});
      }
      if (!phrase && pending) append('i', 'pulse', '', ghost);
      const space = append('div', 'space');
      const status = append('div', 'status');
      status.setAttribute('role', 'status');
      append('span', '', message, status);
      if(view.material && !middle && !view.searching){
        const chip=append('span','sp-material',view.material,status);
        chip.setAttribute('aria-hidden','true');
      }
      if (view.preview) append('small', '', tr('预测中', 'Predicting'), status);
      const button = phrase && !view.preview && append('button', '', view.model ? tr('模型 · Tab', 'AI · Tab') : tr('Tab 接受', 'Tab  Accept'), status);
      const listeners = new AbortController();
      let alive = true, checking = false, observer;
      const listen = (el, type, cb) => el.addEventListener(type, cb, { capture: true, signal: listeners.signal });
      const cancel = () => {
        alive = false;
        layer.hidden = true;
        listeners.abort();
        observer?.disconnect();
      };
      const valid = () => alive && node.parentElement === host && !layer.hidden && view.valid();
      // A tall draft can scroll independently of the editor selection. Do not
      // capture navigation keys or finish a pending insert for unseen text.
      const inView = () => {
        if (!alive || layer.hidden || node.parentElement !== host) return false;
        const port = node.closest('[data-input-scroll]');
        if (!port || !phrase) return true;
        const clip = port.getBoundingClientRect();
        const box = ghost.getBoundingClientRect();
        const viewport = doc.defaultView;
        return box.width > 0 && box.height > 0 &&
          box.top >= Math.max(0, clip.top) - 1 && box.bottom <= Math.min(viewport.innerHeight, clip.bottom) + 1 &&
          box.left >= Math.max(0, clip.left) - 1 && box.right <= Math.min(viewport.innerWidth, clip.right) + 1;
      };
      const visible = () => valid() && inView();
      const commit = one => {
        if (checking || !visible()) return;
        checking = true;
        Promise.resolve(view.accept(one && partial ? firstSegment(phrase) : phrase, visible))
          .catch(() => {}).finally(() => { checking = false; });
      };
      const layout = () => {
        if (!valid()) { cancel(); return; }
        const style = getComputedStyle(node);
        const left = parseFloat(style.paddingLeft) || 0, top = parseFloat(style.paddingTop) || 0;
        const line = parseFloat(style.lineHeight) || 24;
        const sel = doc.getSelection();
        const caret = sel.getRangeAt(0).getBoundingClientRect();
        const rect = node.getBoundingClientRect();
        const width = rect.width - left - (parseFloat(style.paddingRight) || 0);
        const x = text ? Math.max(0, caret.left - rect.left - left + 2) : 2;
        const y = text ? Math.max(top, caret.top - rect.top + (caret.height - line) / 2) : top;
        if (width < 40 || (text && !caret.height)) { cancel(); return; }
        const row = middle || x > width - 18 ? node.offsetHeight : y;
        Object.assign(ghost.style, {
          fontFamily: style.fontFamily, fontSize: style.fontSize, lineHeight: style.lineHeight,
          letterSpacing: style.letterSpacing, fontWeight: style.fontWeight,
          left: left + 'px', top: row + 'px', width: width + 'px',
          textIndent: (middle || row !== y ? 0 : x) + 'px',
        });
        ghost.style.setProperty?.('--caret', (middle || row !== y ? 0 : x)+'px');
        space.style.height = Math.max(0, Math.ceil(row + ghost.offsetHeight - node.offsetHeight + 3)) + 'px';
      };
      try {
        const scroll = node.closest('[data-input-scroll]');
        const atEnd = scroll && scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop <= 4;
        host.appendChild(layer);
        layout();
        if (!alive) { layer.remove(); return () => {}; }
        if (phrase && !middle && atEnd && ghost.offsetHeight + status.offsetHeight < scroll.clientHeight) {
          scroll.scrollTop = scroll.scrollHeight;
        }
        observer = new ResizeObserver(layout);
        observer.observe(node);
        for (const event of ['blur', 'compositionstart']) listen(node, event, cancel);
        listen(node, 'beforeinput', e => {
          // Retired text is inert and never part of the editor.
          if (!e.isComposing && !checking && phrase && visible() && e.inputType === 'insertText' &&
              e.data && !phrase.startsWith(e.data) && !doc.defaultView.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
            const ink = doc.createElement('i');
            // Keep this retirement trace independent of the editing layer.
            ink.setAttribute?.('aria-hidden','true');
            ink.textContent=phrase.slice(0,32);
            Object.assign(ink.style, {position:'absolute',pointerEvents:'none',top:ghost.style.top,
              left:'calc('+ghost.style.left+' + '+(ghost.style.textIndent || '0px')+')',height:ghost.style.lineHeight,
              maxWidth:'min(60%, 24em)',fontStyle:'normal',whiteSpace:'nowrap',overflow:'hidden',
              color:'var(--dsw-alias-label-tertiary,#8895a7)',userSelect:'none',transformOrigin:'left'});
            host.appendChild(ink);
            const fade = ink.animate?.([{opacity:.65,clipPath:'inset(0 0 0 0)'},{opacity:0,clipPath:'inset(0 0 0 100%)'}],{duration:160});
            if (fade) fade.onfinish = fade.oncancel = () => ink.remove();
            else ink.remove();
          }
          cancel();
        });
        listen(node, 'keydown', e => {
          if (e.isComposing || e.keyCode === 229 || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
          if (e.key === 'Escape') {
            if ((!phrase && !pending) || doc.activeElement !== node || !inView()) return;
            // The host can handle Escape first, or invalidate its insertion
            // span before the editor listener runs. Only retire our own ghost.
            const ownsKey = !e.defaultPrevented && valid();
            if (ownsKey) { e.preventDefault(); e.stopImmediatePropagation(); }
            cancel();
            view.dismiss(!ownsKey);
            return;
          }
          if (view.preview || e.defaultPrevented || !phrase || !['Tab', 'ArrowRight'].includes(e.key) ||
              (e.key === 'ArrowRight' && (middle || !partial)) || !visible()) return;
          e.preventDefault();
          e.stopImmediatePropagation();
          if (!e.repeat) commit(e.key === 'ArrowRight');
        });
        if (button) {
          button.type = 'button';
          button.tabIndex = -1;
          button.title = tr('接受预测，不发送。Esc 忽略', 'Accept without sending. Esc dismisses');
          button.setAttribute('aria-label', tr('插入预测 ', 'Insert prediction ') + phrase);
          listen(button, 'pointerdown', e => e.preventDefault());
          listen(button, 'click', () => commit(false));
        }
      } catch { cancel(); }
      return () => { cancel(); layer.remove(); };
    }

    function Motion({ node, view, children }) {
      const live = React.useRef(view);
      live.current = view;
      React.useLayoutEffect(() => mountMotion(node, {
        ...view, valid: () => live.current.valid(), accept: (...args) => live.current.accept(...args),
        dismiss: silent => live.current.dismiss(silent),
      }), [node, view.identity, view.pos, view.phrase, view.message, view.alternative, view.preparing, view.material]);
      return h(React.Fragment, null, h('style', null, motionCSS), children);
    }

    // Use native disclosure so new evidence never steals focus or reopens a closed row.
    const traceCSS = uiBase + `
      .dsh-trace{font-size:var(--dsh-content-font-size-secondary,13px);line-height:1.55;margin:6px 0;max-width:100%;font-variant-numeric:tabular-nums}
      .dsh-trace .route{font-size:var(--dsh-content-font-size,14px)}
      .dsh-trace summary{cursor:pointer;display:flex;align-items:center;gap:9px;min-height:32px;list-style:none}
      .dsh-trace summary::-webkit-details-marker{display:none}
      .dsh-trace summary::after{content:"";width:6px;height:6px;border:solid var(--sub);border-width:0 1.5px 1.5px 0;transform:rotate(45deg);margin:0 5px 3px auto;flex:none}
      .dsh-trace details[open] summary::after{transform:rotate(225deg);margin-block:4px 0}
      .dsh-trace summary:hover{color:var(--ink)}
      .dsh-trace .entry[data-fx="20"] b{border-block-end:3px double var(--line)}
      .dsh-trace .entry[data-fx="19"] b::before{content:"";display:inline-block;width:10px;height:8px;border:1px solid var(--ink);border-right:0;border-radius:8px 0 0 8px;margin-inline-end:6px}
      .dsh-trace .entry[data-fx="31"]{background:color-mix(in srgb,currentColor 7%,transparent)}
      .dsh-trace .entry[data-fx="21"]{border-inline-start:1px dashed var(--ink);padding-inline-start:6px}
      .dsh-trace .entry[data-fx="57"] b{border-block-end:2px solid var(--wash)}
      .dsh-trace .entry[data-fx="59"] b,.dsh-trace .entry[data-fx="57"] b{font-weight:500}
      .dsh-trace .entry[data-fx="54"]{border-block-end:1px solid var(--line)}
      .dsh-trace .entry[data-fx="23"]{color:var(--ink)}
      .dsh-trace .entry[data-fx="9"] b,.dsh-trace .entry[data-fx="10"] b{border-bottom:1px dashed var(--ink)}
      .dsh-trace .entry[data-fx="15"] b{border-inline-start:3px double var(--ink);padding-inline-start:8px}
      .dsh-trace summary strong{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:550}
      .dsh-trace small{font:inherit;color:var(--sub)}
      .dsh-trace .rail{display:flex;flex:none;gap:3px;color:var(--ink);align-items:center}
      .dsh-trace .rail i{display:block;box-sizing:border-box;width:10px;height:10px;border:1px dashed;border-radius:50%}
      .dsh-trace .rail i[data-tone=ready]{border-style:solid}
      .dsh-trace .rail i[data-tone=used]{border:0;background:currentColor;width:20px;border-radius:7px}
      .dsh-trace .rail i[data-tone=lost]{border:0;background:currentColor;height:2px;transform:rotate(-40deg)}
      .dsh-trace [data-tone=lost]{color:light-dark(#994611,#ffb780)}
      .dsh-trace .trail{overflow:auto;max-height:min(42vh,410px);padding:5px 4px 9px 11px;border-inline-start:1px solid var(--line);margin-inline-start:4px}
      .dsh-trace .entry{display:grid;grid-template-columns:minmax(5em,23%) minmax(0,1fr);gap:10px;padding-block:5px}
      .dsh-trace .entry>div,.dsh-strand{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;min-width:0}
      .dsh-strand span{position:relative;max-width:100%;padding-block:2px;border-block-end:1px dashed var(--ink)}
      .dsh-strand[data-shape=steps] span+span::before{content:"›";margin-inline-end:9px;color:var(--ink)}
      .dsh-strand[data-shape=lanes]{display:grid;border-inline:2px solid var(--ink);padding-inline:12px;margin:3px 0}
      .dsh-strand[data-shape=lanes] span{background:var(--soft);border:none;padding-inline:8px}
      .dsh-trace .slice{display:inline-flex;gap:2px;align-items:center;border-inline:2px solid var(--ink);padding:2px 4px;border-radius:4px}
      .dsh-trace .slice i{background:var(--ink);width:9px;height:5px}
      .dsh-trace .entry[data-tone=used] b{color:var(--ink);font-weight:550}
      .dsh-trace .meter{height:6px;flex:1 1 75px;max-width:190px;background:var(--wash);border-radius:4px;overflow:hidden}
      .dsh-trace .meter i{display:block;background:var(--ink);height:100%}
      .dsh-trace .meter[data-mode=critical] i{background:light-dark(#a94c15,#ffb780)}
      .dsh-trace .scope{padding-block-start:7px;border-top:1px solid var(--line);margin-block-start:6px}
      @media(max-width:540px){.dsh-trace summary small{display:none}.dsh-trace .entry{gap:6px}.dsh-trace .rail i:nth-child(n+4){display:none}}
      @media(prefers-reduced-motion:no-preference){
        .dsh-trace .rail i:last-child,.dsh-trace .slice i,.dsh-strand span,.dsh-trace .meter i{animation:dsh-join .26s ease-out both;transform-origin:left}
        .dsh-trace .rail i[data-tone=lost]:last-child{animation:dsh-withdraw .15s ease-out}
        .dsh-trace details[open] .trail,.dsh-trace summary strong{animation:dsh-unfold .18s ease-out both}
        .dsh-trace .meter i{transition:width .24s ease-out}
        .dsh-trace .entry[data-fx="19"] b,.dsh-trace .entry[data-fx="54"] b,.dsh-trace .entry[data-fx="21"] b,.dsh-trace .entry[data-fx="20"] b,.dsh-trace .entry[data-fx="57"] b{animation:dsh-join .22s ease-out}
        .dsh-trace .entry[data-tone=lost] b{animation:dsh-unfold .16s ease-out}
      }
    `;

    function strand(items, shape = 'steps') {
      if (!items?.length) return null;
      return h('div', { className: 'dsh-strand', 'data-shape': shape },
        ...items.map((s,i) => h('span', { key: i + ':' + s, style: { animationDelay: Math.min(i,5)*35+'ms' } }, s)));
    }

    const stageName = key => {
      const labels = {
        'verify-change':'核对改动', 'confirm-release-readiness':'核对发布条件', 'inspect-failure':'检查失败项', 'review-interruption':'核对中断原因',
        'confirmed-handoff':'已确认接力','confirmed-direction':'已确认方向', unfinished:'未完任务',
        exploration:'探索', implementation:'开发', verification:'验证', 'release-review':'发布复核',
        review:'审查', tests:'测试', blocked:'受阻', release:'发布', history:'历史会话', team:'团队', plugins:'插件',
        context:'上下文', report:'报告', schedule:'日程', workflow:'工作流', investigation:'排查',
        frontend:'前端', backend:'后端', documentation:'文档', validation:'验证',
        partition:'拆分任务', assign:'分配', 'review-outputs':'验收', 'verify-tests':'核对测试',
        'review-release':'复核发布条件', 'check-changes':'检查改动', 'check-error-and-permissions':'检查错误和权限',
        'inspect-installed':'检查安装', 'review-permissions':'核查权限', 'verify-scope':'确认范围',
        'locate-session':'定位会话', 'verify-workspace':'检查工作区', 'review-previous-steps':'回顾步骤',
        installed:'安装状态', publisher:'发布者', permissions:'权限', compatibility:'兼容性', confirmation:'确认',
        skill:'技能', route:'工具', next:'后续任务', failure:'故障', recovery:'恢复', receipt:'接力', changes:'改动',
      };
      return tr(Object.hasOwn(labels,key) ? labels[key] : key, key);
    };

    function traceRows(v, draft) {
      const rows = [];
      const add = (id, label, text, tone = 'plan', extra) => rows.push({ id, label, text, tone, extra });
      const p = v.plan;
      if (p) {
        add(51, tr('当前阶段','Phase'), stageName(p.phase), 'ready', h('small', null, p.date));
        if (p.unresolved?.length) add(51,tr('待核对','Open checks'),'', 'plan', strand(p.unresolved.map(stageName)));
        if (p.correction) add(6, tr('已排除','Excluded'), stageName(p.correction), 'lost');
        if (p.recovery?.length) add(49, tr('上次任务','Resume'), tr('先核对工作区','Recheck workspace'), 'plan', strand(p.recovery));
        if (p.workspace) add(50, tr('关联工作区','Workspaces'),
          tr('依赖 '+p.workspace.dependencies+' · 被依赖 '+p.workspace.dependents, p.workspace.dependencies+' dependencies · '+p.workspace.dependents+' dependents'));
        if (p.references) add(21, tr('历史检索','History'), tr(p.references+' 条相关记录',p.references+' references'), 'ready');
        if (p.context.length) add(17, tr('候选材料','Context'), '', 'plan', strand(p.context.map(stageName),'set'));
        if (p.tools.length) add(25, tr('可用工具','Tools'), '', 'plan', strand(p.tools.map(x => x.name),'set'));
        if (p.skills.length) add(26, tr('技能匹配','Skills'), '', 'plan', strand(p.skills,'set'));
        if (p.workflow?.length) add(27, tr('建议步骤','Workflow'), '', 'plan', strand(p.workflow.map(stageName)));
        if (p.team) {
          add(28, tr('建议并行','Parallel'), p.team.capability || tr('未发现团队工具','No team tool'), 'plan',
            strand(p.team.parallel.map(stageName),'lanes'));
          if (p.team.after.length) add(28, tr('随后','Then'), '', 'plan', strand(p.team.after.map(stageName)));
        }
        if (p.plugin) add(29, tr('插件待查','Plugin checks'), p.plugin.inspect ? tr('可检查','Inspection available') : tr('需手动检查','Manual checks'), 'plan',
          strand(p.plugin.checks.map(stageName)));
        if (p.routine) add(53, tr('重复流程','Learned'), tr('已观察 '+p.routine.observations+' 次',p.routine.observations+' observations'),'ready',strand(p.routine.tools));
        const weekly = p.tools.filter(t => t.reasons.includes('weekday'));
        if (weekly.length) add(52, tr('同星期习惯','Weekday'), '', 'plan', strand(weekly.map(x => x.name),'set'));
        for (const pref of p.preferences) add(54, tr('工具偏好','Preference'), pref.tool,
          pref.choice === 'avoid' ? 'lost' : 'ready', pref.choice === 'avoid' ? tr('避开','Avoid') : tr('优先','Prefer'));
      }
      if (v.injected) add(17,tr('本轮上下文','Context'),tr('已附加任务摘要','Task brief attached'),'ready');
      if (v.guided) add(23,tr('共享意图','Shared intent'),v.guided === 'guide' ? tr('已附加引导','Guidance attached') : tr('已附加意图','Intent attached'),'ready');
      if (v.pressure?.used > 0) {
        const {used, capacity, mode} = v.pressure;
        add(18, tr('上下文用量','Context use'), used.toLocaleString()+' / '+capacity.toLocaleString(), 'ready',
          h('div',{className:'meter','data-mode':mode},h('i',{style:{width:Math.min(100,used*100/capacity)+'%'}})));
      }
      if (v.pruned) add(18,tr('已裁剪','Pruned'),tr(v.pruned+' 项工具输出',v.pruned+' tool results'),'ready');
      if (draft?.idleReads) add(57,tr('空闲准备','Idle reads'),tr('已启动 '+draft.idleReads+' 次读取',draft.idleReads+' reads started'),'ready');
      for (const e of draft?.evidence ?? []) {
        if (e.owners>1) add(19,tr('共享材料','Shared evidence'),tr(e.owners+' 个意图共享一次准备',e.owners+' intents · one preparation'),'ready');
        const unit = { 'symbol-index':tr('个符号','symbols'), 'document-index':tr('个标题','headings'),
          'paper-sections':tr('个章节','sections'), 'table-schema':tr('个字段','fields') }[e.kind];
        if (unit && e.size) add(20,tr('结构索引','Index'),e.size+' '+unit,'ready',
          h('small',null,tr('覆盖 '+e.lines+' 行',e.lines+' lines covered')));
      }
      const b = v.budget;
      if (b.launched || b.skipped) add(60,tr('预读预算','Read budget'),
        tr('启动 '+b.launched+' · 在途 '+b.active+' · 跳过 '+b.skipped,b.launched+' started · '+b.active+' active · '+b.skipped+' skipped'),'ready');
      for (const reason of new Set(b.limits)) {
        const labels = { unused:'近期未使用', 'low-benefit':'收益低', limited:'降低并发', probe:'小范围重试', 'context-pressure':'上下文不足', capacity:'并发已满' };
        if (labels[reason]) add(59,tr('调整准备','Adaptive'),tr(labels[reason],reason),'lost');
      }
      const events = {
        'impact-plan':[16,'相关测试预读候选','Related test candidate','plan'],
        'impact-ready':[16,'已预读测试文件，未运行测试','Test file prepared, not executed','ready'],
        'impact-lost':[16,'测试材料已失效','Test evidence expired','lost'],
        unique:[14,'唯一文件候选','Unique file candidate','plan'],
        'unique-ready':[14,'候选文件已预读','Candidate read finished','ready'],
        'unique-miss':[14,'候选预读未完成','Candidate read unavailable','lost'],
        stream:[9,'流式预读候选','Stream candidate','plan'], sequence:[10,'下一次读取候选','Sequence candidate','plan'],
        foreground:[15,'在途任务未完成，前台继续','Foreground continued without waiting','ready'],
        shared:[15,'等到在途读取完成','Joined in-flight read','ready'], 'git-hit':[13,'已复用 Git 快照','Git snapshot reused','used'],
        'search-hit':[14,'已复用搜索结果','Search reused','used'], native:[11,'由宿主读取','Native read','ready'],
        exact:[11,'已复用读取','Read reused','used'], range:[12,'已复用范围','Range reused','used'], failed:[31,'读取失败','Read failed','lost'],
      };
      for (const m of v.marks) {
        const entry = events[m.event];
        if (!entry) continue;
        const [id, zh, en, tone] = entry;
        const line = m.start && m.lines ? 'L'+m.start+(m.lines===1?'':'–'+(m.start+m.lines-1)) :
          m.event === 'impact-plan' && m.start ? tr('引用行 ','Reference line ')+m.start : '';
        const pieces = m.segments > 1 ? tr(m.segments+' 段拼接',m.segments+' segments') : '';
        add(id,id===16?tr('改动影响','Test impact'):tr('读取记录','Evidence'),[m.event==='exact' && m.lines ? tr('已复用 '+m.lines+' 行',m.lines+' lines reused') : tr(zh,en),line,pieces,m.count>1?'×'+m.count:''].filter(Boolean).join(' · '),tone,
          m.lines>0 && h('span',{ className:'slice','aria-hidden':true }, ...Array.from({length:Math.min(m.segments || 1,8)},(_,i)=>
            h('i',{key:i,style:{animationDelay:35*i+'ms'}}))));
      }
      if (v.changed) add(16,tr('改动范围','Changes'),tr(v.changed+' 个文件有改动',v.changed+' files changed'),'ready');
      if (v.recent.length) add(32,tr('工具结果','Tool results'),'', 'ready', strand(v.recent.map(t=>
        (t.ok?'✓ ':'× ')+t.name+(t.count>1?' ×'+t.count:''))));
      if (v.recent.at(-1)?.ok === false) add(31,tr('检查失败项','Review error'),v.recent.at(-1).name+tr(' 失败',' failed'),'lost', strand(p?.alternatives));
      if (v.receipt) {
        const r = v.receipt, bad = ['failed','invalidated','interrupted'].includes(r.status);
        const names = { invalidated:'文件已变，需复核', failed:'工具失败', interrupted:'已中断', pending:'等待结果', observed:'收到结果，待复核', unverified:'缺少执行证据' };
        add(30,tr('任务接力','Handoff'),tr(names[r.status],r.status),bad?'lost':'ready',
          strand(r.expected.map(name=>(!bad && r.matched.includes(name)?'✓ ':'○ ')+name)));
      }
      return rows;
    }
    // A fork describes a proposed parallel plan. Only a real receipt closes a solid line.

    const flowCSS = sceneCSS + `
      .ds-flow{display:flex;gap:8px;align-items:center;flex-wrap:wrap;min-width:0;margin-block:4px}
      .ds-flow .ds-source,.ds-flow .ds-node{display:inline-flex;align-items:center;gap:4px;padding:1px 6px;border-inline-start:2px solid var(--beam);background:color-mix(in srgb,var(--beam) 6%,transparent)}
      .ds-flow [data-run=running]::before{content:"";width:6px;height:6px;border-radius:50%;background:var(--beam)}
      .ds-flow :is([data-run=failed],[data-run=stopped],[data-run=unknown]){border-color:#bd8b32;background:#d1942515}
      .ds-flow .ds-node[data-run=done]{background:transparent;border:0}
      .ds-flow .ds-group{display:grid;gap:3px}
      .ds-flow svg{color:var(--beam);flex:none}
      .ds-flow[data-mode=plan] .ds-source{border-inline-start-style:dashed}
      .ds-flow .ds-used{position:relative;height:4px;flex:1;min-width:40px;max-width:108px;border-radius:4px;overflow:hidden;background:var(--edge)}
      .ds-flow .ds-used i{display:block;height:100%;background:var(--beam)}
      .ds-flow strong{font-weight:500}
      .ds-flow .ds-retry{border-bottom:1px dashed var(--beam)}
      .ds-flow .ds-loss{border-bottom:1px dotted #bd8b32}
      @media(prefers-reduced-motion:no-preference){
        @keyframes ds-collapse{from{opacity:.4;transform:scaleX(1.12)}}
        @keyframes ds-seek{from{letter-spacing:.18em;opacity:.3}}
        @keyframes ds-flash{from{background:color-mix(in srgb,var(--beam) 18%,transparent)}}
        @keyframes ds-work-pulse{50%{box-shadow:0 0 0 4px color-mix(in srgb,var(--beam) 20%,transparent)}}
        .ds-flow [data-run=running]::before{animation:ds-work-pulse 1.4s ease-in-out infinite}
        .ds-flow .ds-node[data-run=done],.ds-flow .ds-loss,.ds-flow .ds-fold{animation:ds-collapse .28s}
        .ds-flow .ds-used i{transition:width .25s}
        .ds-flow .ds-retry{animation:ds-open .26s}
        .ds-flow[data-event^=unique] strong{animation:ds-seek .28s}
        .ds-flow[data-mode=used] strong{animation:ds-flash .18s}
        .dsh-live-plan[data-stage=ready] code{animation:ds-converge .23s both}
        .dsh-live-plan[data-stage=preparing] code{animation:ds-seek .21s}
      }
    `;

    function junction(n,merge=true) {
      const height=18*Math.min(5,n);
      return h('svg',{viewBox:'0 0 26 '+height,width:26,height,fill:'none','aria-hidden':true,
        style:{transform:merge?undefined:'scaleX(-1)'}},...Array.from({length:Math.min(n,5)},(_,i)=>
        h('path',{key:i,stroke:'currentColor',strokeWidth:1.3,pathLength:1,
          d:'M0 '+(9+i*18)+' C14 '+(9+i*18)+' 12 '+height/2+' 26 '+height/2})));
    }
    function contextFlow(v,draft) {
      const p=v.plan, fields=v.brief?.fields || [];
      const labels={task:'目标',day:'日期',skills:'技能',possibleTools:'工具',priorActions:'历史步骤',handoff:'任务接力',
        verify:'验证',prior:'上轮材料',nextTask:'下一步',resume:'未完任务',recommended:'推荐能力',checks:'检查项',project:'项目',
        previousSteps:'已知步骤',coverageToReview:'相关测试',pastPattern:'习惯',stages:'阶段',proposedRoles:'分工',workflow:'工作流'};
      const input=fields.length?fields:(p?.context||[]);
      const sources=[...new Set(input)].slice(0,5);
      const shared=draft?.evidence?.reduce((n,e)=>Math.max(n,e.owners||0),0)||0;
      if(!sources.length && !shared && !v.pruned && !v.pressure?.capacity) return null;
      const cap=v.pressure;
      return h('div',{className:'ds-flow','data-mode':fields.length?'used':'plan'},
        sources.length>0 && h('div',{className:'ds-group'},...sources.map((s,i)=>h('span',{key:s,className:'ds-source',
          style:{animationDelay:i*36+'ms'}},labels[s]?tr(labels[s],s):stageName(s)))),
        !!sources.length && junction(sources.length),
        h('strong',null,fields.length?tr('已附加摘要','Brief attached'):tr('候选材料','Candidates')),
        shared>1 && h('span',{className:'ds-fold'},tr('一份材料供 '+shared+' 个方向使用','One source for '+shared+' intents')),
        (v.brief?.compact||!!v.pruned) && h('span',{className:'ds-fold'},v.pruned?tr('已裁剪 '+v.pruned+' 项','Pruned '+v.pruned):tr('紧凑摘要','Compact brief')),
        !!cap?.capacity && h(React.Fragment,null,h('span',{className:'ds-used'},h('i',{style:{width:Math.min(100,100*cap.used/cap.capacity)+'%'}})),
          h('small',null,cap.used.toLocaleString(),' / ',cap.capacity.toLocaleString(),' tokens')));
    }
    function activeFlow(v) {
      const workers=v.workers;
      if(workers?.length){
        const end=workers.every(x=>x==='done');
        const states={running:tr('执行中','Running'),done:tr('已结束','Finished'),failed:tr('失败 · 待检查','Failed · review'),
          stopped:tr('中断','Stopped'),unknown:tr('结果未知','Unverified')};
        return h('div',{className:'ds-flow','data-event':'workers'},h('small',null,tr('子任务','Workers')),
          junction(workers.length,false), h('div',{className:'ds-group'},
            ...workers.map((x,i)=>h('span',{key:i,className:'ds-node','data-run':x},i+1,' ',states[x]))),
          end && junction(workers.length),end&&h('strong',null,tr('结果待复核','Review results')));
      }
      const m=v.marks.at(-1)?.event;
      const previous=v.recent.at(-1);
      const failed=previous?.ok===false;
      const alternatives=v.plan?.alternatives;
      if(failed && alternatives?.length) return h('div',{className:'ds-flow'},h('span',{className:'ds-loss'},previous.name),
        junction(1),h('span',{className:'ds-retry'},tr('可改用 ','Candidate '),alternatives.join(' · ')));
      const events={
        'impact-plan':['改动','相关测试候选','Changes','Test candidates'],
        'impact-ready':['改动','测试文件已预读','Changes','Test files prepared'],
        'impact-lost':['改动','旧材料已撤回','Changes','Evidence expired'],
        shared:['预读 + 正式请求','共享读取','Preparation + request','Shared read'],
        unique:['搜索','唯一候选','Search','Unique candidate'],
        'unique-ready':['唯一候选','已预读','Unique candidate','Prepared'],
        'unique-miss':['候选','未就绪','Candidate','Unavailable'],
        'search-hit':['搜索','已核验复用','Search','Verified reuse']};
      const pair=events[m];
      if(!pair) {
        const p=v.plan;
        if (!v.running || p?.team?.parallel?.length || m) return null;
        const routine=p?.routine;
        const available=routine?.tools?.filter(x=>typeof x==='string').slice(0,5);
        const steps=available?.length && routine.observations>1;
        const items=steps?available:p?.plugin?.checks?.map(stageName) || p?.skills;
        if(!items?.length) return null;
        const title=steps?tr('重复流程预演','Repeat preview'):p.plugin?tr('插件待核对','Check plugin'):tr('相关技能','Matching skills');
        return h('div',{className:'ds-flow','data-mode':'plan'},h('small',null,title),
          ...items.slice(0,5).map((name,i)=>h('span',{key:i,className:'ds-source',style:{animationDelay:i*45+'ms'}},name)),
          steps && h('small',null,tr('尚未触发','Not scheduled')));
      }
      return h('div',{className:'ds-flow','data-event':m,'data-mode':m.endsWith('hit')?'used':'plan',key:m},
        h('small',null,tr(pair[0],pair[2])),junction(m==='shared'?2:1),h('strong',{className:m.endsWith('lost')?'ds-loss':''},tr(pair[1],pair[3])));
    }

    function routePreview(v, lead) {
      const p = v.plan, t = p?.team;
      const roles = lead.tone !== 'lost' ? t?.parallel?.map(stageName) ?? [] : [];
      let origin, end, tone = 'plan';
      if (roles.length) {
        origin = tr('拟并行','Proposed');
        end = t.after.map(stageName).join(' + ') || tr('汇总','Collect');
      } else if (lead.tone === 'lost') {
        origin = lead.label;
        end = tr('重新核对','Recheck');
      } else if (lead.tone === 'used') {
        origin = lead.id === 13 ? 'Git' : lead.id === 14 ? tr('搜索','Search') : tr('读取','Read');
        end = tr('核验并复用','Verified reuse');
        tone = 'used';
      } else if (p?.workflow?.length) {
        origin = tr('拟定步骤','Proposed');
        end = p.workflow.slice(0,4).map(stageName).join(' › ');
      } else if (p?.skills?.length || (v.running && p?.tools?.length)) {
        origin = p.skills.length ? tr('候选技能','Skill') : tr('可能调用','Possible');
        end = p.skills[0] || p.tools[0].name;
      } else return null;
      const height = Math.max(15, roles.length * 21);
      const line = reverse => h('svg',{width:30,height,viewBox:'0 0 30 '+height,'aria-hidden':true,fill:'none',
        style:{transform:reverse?'scaleX(-1)':undefined}},
        ...Array.from({length:roles.length || 1},(_,i)=>h('path',{key:i,pathLength:1,stroke:'currentColor',strokeWidth:1.5,
          d:'M0 '+height/2+' C16 '+height/2+' 14 '+(i+.5)*height/(roles.length||1)+' 30 '+(i+.5)*height/(roles.length||1)})));
      return h('div',{className:'route','data-tone':tone,key:[origin,...roles,end].join('/')},
        h('small',null,origin),line(false),!!roles.length && h('div',{className:'roles'},...roles.map(x=>h('span',{key:x},x))),
        !!roles.length && line(true),h('span',{className:'end'},end));
    }

    function turnSurface(v,draft,lead,request,rows) {
      const p=v.plan;
      const failed=v.recent.at(-1)?.ok===false || lead.tone==='lost';
      const live=v.workers;
      const roles=p?.team?.parallel?.map(stageName);
      const labels={running:tr('执行中','Running'),done:tr('已结束','Finished'),failed:tr('失败 · 待检查','Failed · review'),stopped:tr('中断','Stopped'),unknown:tr('结果未知','Unverified')};
      const parts=rows.filter(r=>r.id>=9&&r.id<=16&&r.text).slice(-4);
      const history=parts.length>0 && h('div',{className:'ph-track'},...parts.map((r,i)=>h('span',{key:i+r.text},
        i===parts.length-1?h('b',null,r.text):r.text,r.id===12 && r.extra)));
      const cap=v.pressure;
      const meter=cap?.capacity>0 && h('div',{className:'ph-capacity'},h('div',null,
        h('i',{style:{width:Math.min(100,cap.used*100/cap.capacity)+'%'}})),
        h('span',null,cap.used.toLocaleString(),' / ',cap.capacity.toLocaleString(),' tokens'));
      const contextKeys=v.brief?.fields?.length?v.brief.fields:[...(p?.sources||[]),...(p?.context||[])];
      const sources=[...new Set(contextKeys)];
      const removed=contextKeys.length-sources.length;
      const attached=v.attachment;
      const info=outlook(request);
      const isContext=/上下文|context/i.test(request||'') || info?.kind==='context' || v.pruned || cap?.mode==='critical';
      const evidence = (draft?.evidence||[]).reduce((n,e)=>n+Math.max(0,(e.owners||0)-1),0);
      const flags=[
        removed && tr('归并 '+removed+' 个重复标签',removed+' sources merged by label'),
        attached && tr('第 '+attached.step+' 步 · 摘要 '+attached.chars+' 字符','Step '+attached.step+' · '+attached.chars+' chars'),
        v.pruned && tr('裁剪 '+v.pruned+' 项','Pruned '+v.pruned),
        v.brief?.compact && tr('紧凑摘要','Compact brief'),
        evidence && tr('共享 '+evidence+' 次','Shared ×'+evidence),
        p?.references && tr('召回 '+p.references+' 项',p.references+' references'),
        p?.skills?.length && p.skills.slice(0,2).join(' · '),
      ].filter(Boolean);
      const note=flags.length>0 && h('div',{className:'ph-note'},...flags.map(s=>h('span',{key:s},s)));
      let scene;
      if(live?.length) {
        const names={ui:tr('前端','UI'),api:tr('后端','API'),review:tr('审查','Review'),test:tr('测试','Test'),docs:tr('文档','Docs')};
        const ended=live.every(s=>s==='done');
        const running=live.includes('running');
        const mode=live.some(s=>!['done','running'].includes(s))?'lost':ended?'ready':'running';
        const stop=ended?tr('结果待复核','Review results'):running?tr('等待汇聚','Pending'):tr('检查分支','Check branches');
        scene=ribbon('team',tr('子任务','Workers'),tr('已结束 ','Finished ')+live.filter(s=>s==='done').length+' / '+live.length,mode,
          network(tr('当前任务','Task'),live.map((s,i)=>(names[v.roles?.[i]]||'#'+(i+1))+'  '+labels[s]),stop,mode,live,v.quoted),
          h(React.Fragment,null,workerReport(v),live.length>6 && h('div',{className:'ph-note'},live.slice(6).map((s,i)=>(i+7)+' '+labels[s]).join(' · '))));
      } else if(failed) {
        const fallback=p?.alternatives?.length?p.alternatives:[tr('核对路径','Check path'),tr('检查权限','Permissions')];
        scene=ribbon('recovery',lead.label,tr('需核对','Review'), 'lost',
          network(v.recent.at(-1)?.name||tr('失效','Expired'),fallback,tr('候选路径','Options'),'plan'),history);
      } else if (roles?.length && info?.kind!=='context') {
        scene=ribbon('team',tr('拟并行','Proposed'),tr('待授权','Awaiting approval'),'plan',
          network(tr('当前任务','Task'),roles,p.team.after.map(stageName).join(' + ')||tr('集成验证','Integrate'),'plan'),history);
      } else if (isContext && (sources.length || cap?.capacity)) {
        const mode=v.brief?.fields?.length?'ready':'plan';
        const fields={read:'文件读取',task:'目标',skills:'技能',date:'日期',possibleTools:'工具',priorActions:'历史步骤',handoff:'接力',verify:'核对',prior:'上轮材料',nextTask:'下一步',project:'项目',checks:'检查项',coverageToReview:'相关测试',stages:'阶段',proposedRoles:'分工',previousSteps:'先前步骤',preferences:'偏好'};
        scene=ribbon('context',tr('本轮上下文','Turn context'),mode==='ready'?tr('已附加摘要','Brief attached'):tr('候选材料','Candidate sources'),mode,
          network(tr('来源','Sources'),sources.map(s=>tr(fields[s]||stageName(s),s)),tr('本轮任务','Task'),mode),
          h(React.Fragment,null,meter,note));
      } else if (info?.kind==='skill'||info?.kind==='flow') {
        const items=[...(p?.skills||[]),...(p?.plugin?.checks||[]).map(stageName),...(p?.workflow||[]).map(stageName)];
        if(items.length)scene=ribbon(info.kind,info.title,tr('待核对','Review'),'plan',
          network(tr('本轮目标','Goal'),items,tr('候选步骤','Proposed'),'plan'),history);
      }
      if (!scene && parts.length) {
        const hit=lead.tone==='used';
        const mode=hit?'used':lead.tone==='ready'?'ready':'plan';
        const mark=v.marks.at(-1);
        const lanes=mark?.segments>1 ? Array.from({length:Math.min(mark.segments,4)},(_,i)=>tr('片段 ','Range ')+(i+1)):
          mark?.event==='shared'?tr('后台准备|正式请求','Preparation|Request').split('|'):
          [lead.text||lead.label];
        scene=ribbon('read',lead.label,hit?tr('已复用','Reused'):lead.tone==='ready'?tr('已记录','Observed'):tr('候选','Possible'),mode,
          network(mark?.event?.startsWith('impact')?tr('改动','Changes'):tr('材料','Evidence'),lanes,
            hit?tr('核验命中','Verified'):tr('本轮','Turn'),mode),h(React.Fragment,null,rangeMap(mark),v.searchSizes?.length>0 && h('div',{className:'ph-note'},tr('各次文件搜索匹配数 ','Matches per search '),v.searchSizes.join(' → ')),history));
      }
      if (!scene) return activeFlow(v)||routePreview(v,lead);
      return h('div',{className:'route','data-graph':true},scene);
    }
    const trailCSS=`
      .sp-replay{--blue:var(--dsw-alias-state-business-primary,#3778df);--jade:var(--dsw-alias-state-success-primary,#139684);
        color:var(--dsw-alias-label-primary,inherit);font-size:13px;line-height:1.55;margin:10px 0;container-type:inline-size}
      .sp-replay ol{list-style:none;padding:0;margin:0;display:grid;gap:1px}
      .sp-replay li{display:grid;grid-template-columns:3em 12px minmax(0,1fr);gap:10px;align-items:baseline;
        padding:5px 0;--tone:var(--blue);position:relative}
      .sp-replay li[data-kind=failed],.sp-replay li[data-kind=failedBranch],.sp-replay li[data-kind=invalidate]{--tone:#ba741e}
      .sp-replay li:is([data-kind=refresh],[data-kind=finished],[data-kind=quoted],[data-kind=hit]){--tone:var(--jade)}
      .sp-replay li:not(:last-child):before{position:absolute;content:"";left:calc(3em + 15px);top:19px;bottom:-12px;border-left:1px solid color-mix(in srgb,var(--tone) 30%, transparent)}
      .sp-replay li>i{display:inline-block;width:8px;height:8px;margin-left:2px;border-radius:50%;background:var(--tone)}
      .sp-replay time{text-align:right;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary,inherit);font-size:12px}
      .sp-replay b{font-weight:550}.sp-replay small{color:var(--dsw-alias-label-secondary,inherit);font-size:12px}
      .sp-replay .sp-parts{display:flex;gap:3px;max-width:460px;margin:7px 0}
      .sp-replay .sp-parts i{background:var(--blue);min-width:3px;height:6px;border-radius:2px;transform-origin:left}
      .sp-replay .sp-parts i:nth-child(even){background:var(--jade)}
      .sp-replay .sp-shares{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
      .sp-replay .sp-shares span{font-variant-numeric:tabular-nums;border-bottom:1px solid color-mix(in srgb,var(--tone) 40%, transparent)}
      @media(prefers-reduced-motion:no-preference){
        @keyframes sp-route{from{opacity:0;transform:translateX(-9px)}}
        @keyframes sp-fold{from{transform:scaleX(.12)}}
        @keyframes sp-retire{from{opacity:.2;transform:translateY(-6px)}}
        .sp-replay li{animation:sp-route .23s ease-out both}
        .sp-replay li:is([data-kind=cancel],[data-kind=invalidate]){animation:sp-retire .26s ease-out both}
        .sp-replay .sp-parts i,.sp-replay .sp-shares span{animation:sp-fold .38s cubic-bezier(.2,.7,.3,1) both}
        .ph-files [data-ready=true]{animation:sp-route .24s ease-out}
      }`;
    function replayPanel(view){
      if(!view.evidence?.length)return null;
      const labels={read:['已读','Read'],reread:['再次读取','Read again'],invalidate:['旧证据失效','Invalidated'],
        refresh:['读到新版本','Read again after edit'],change:['写入完成','Written'],search:['文件搜索','Search'],
        subsequent:['后续工具成功','Next successful tool'],failed:['工具失败','Tool failed'],
        branch:['分派','Assigned'],stopped:['中止','Stopped'],failedBranch:['执行失败','Failed'],finished:['分支结束','Branch finished'],
        quoted:['回答原句匹配','Exact output match'],compose:['上下文组装','Context assembly'],hit:['复用','Reuse'],range:['区间复用','Range reuse'],
        fallback:['原生回退','Fallback'],cancel:['取消预读','Cancelled'],expired:['已过期','Expired'],shared:['共享','Shared'],discard:['撤回','Discarded']};
      const fields={task:'目标',day:'日期',skills:'技能',possibleTools:'工具',priorActions:'历史',project:'项目',proposedRoles:'分工',
        coverageToReview:'测试',nextTask:'下一步',recommended:'推荐',previousSteps:'上次步骤',stages:'阶段',checks:'核对',resume:'接续'};
      return h('div',{className:'sp-replay','data-replay':true},
        h('ol',null,...view.evidence.map(e=>h('li',{key:e.n,'data-kind':e.kind},
          h('time',null,'#',e.n),h('i',null),h('div',null,
            h('div',{className:'sp-shares'},
              e.from && h('small',null,'#'+e.from+' →'),
              h('b',null,...[tr(...(labels[e.kind]||['事件','Event']))]),
              e.step && h('small',null,tr('第 '+e.step+' 步','Step '+e.step)),
              e.file && h('span',null,'F'+e.file,e.test?tr(' · 测试',' · test'):''),
              e.matched && h('small',null,tr('搜索命中','Search match')),
              e.lines>0 && h('small',null,e.lines,tr(' 行',' lines')),
              e.branch && h('span',null,'#'+e.branch),
              e.line && h('small',null,tr('消息第 '+e.line+' 行','Message line '+e.line)),
              e.refs?.length>0 && h('small',null,e.branch?tr('来自分支','From branch'):tr('相对导入','Imports')),
              ...(e.refs||[]).map(n=>h('span',{key:n},(e.branch?'#':'F')+n)),
              ...(e.ids||[]).map(n=>h('span',{key:n},'F'+n)),
              e.retained>0 && h('small',null,tr('重合 '+e.retained,e.retained+' retained'))),
            e.fields && h(React.Fragment,null,
              h('div',{className:'sp-parts'},...e.counts.map((n,i)=>h('i',{key:i,title:e.fields[i],style:{flex:n}}))),
              h('small',null,e.fields.map(k=>tr(fields[k]||k,k)).join(' · '),'  ',e.before!==e.chars?e.before+' → ':'',e.chars,tr(' 字符',' chars'),
                e.hits>0 && tr(' · 相关历史 '+e.hits,' · History '+e.hits),
                e.omitted.length>0 && tr(' · 省略 ',' · Omitted '),e.omitted.map(k=>tr(fields[k]||k,k)).join(' · '))))))),
        ...((view.previousActivity||[]).map(t=>h('small',{key:t.turn},tr('第 '+t.turn+' 轮  ','Turn '+t.turn+'  '),
          t.events.slice(-5).map(k=>tr(...(labels[k]||['事件','Event']))).join(' → '),' '))));
    }

    const pathCSS = `
      .dsh-paths{--blue:#3062db;--quiet:#586574;--green:#137457;--alert:#995900;--line:color-mix(in srgb,var(--blue) 28%,transparent);margin:10px 0 6px;width:100%;max-width:100%;align-self:stretch;min-width:0;box-sizing:border-box;container-type:inline-size;font:inherit;font-size:13px;line-height:1.55;color:inherit}
      .dsh-paths .path-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:3px;color:var(--quiet)}
      .dsh-paths .path-head b{color:var(--blue);font-weight:550}
      .dsh-paths .path-check{color:var(--alert);font-weight:550}
      .dsh-paths .path-merge{color:var(--green);display:flex;align-items:center;gap:7px}
      .dsh-paths .path-list{position:relative;display:grid;gap:1px;padding-inline-start:28px}
      .dsh-paths .path-list svg{position:absolute;inset:0 auto 0 0;width:28px;height:100%;overflow:visible;color:var(--blue)}
      .dsh-paths .path-list path{fill:none;stroke:var(--line);stroke-width:1.4;stroke-linecap:round;stroke-dasharray:3 3;vector-effect:non-scaling-stroke}
      .dsh-paths path[data-primary=true]{stroke:currentColor;stroke-dasharray:none}
      .dsh-paths .path-list button{color:inherit;display:grid;align-items:center;grid-template-columns:7px minmax(64px,auto) 1fr auto;gap:10px;border:0;margin:0;min-width:0;background:none;border-radius:6px;padding:6px 8px 6px 1px;font:inherit;text-align:start;cursor:pointer}
      .dsh-paths .path-list button:hover,.dsh-paths .path-list button:focus-visible{background:color-mix(in srgb,var(--blue) 6%,transparent)}
      .dsh-paths button:focus-visible{outline:2px solid var(--blue);outline-offset:1px}
      .dsh-paths button[aria-pressed=true] b{color:var(--blue)}
      .dsh-paths button b{font-weight:550}
      .dsh-paths button i{display:block;width:7px;height:7px;border-radius:50%;box-sizing:border-box;border:1px solid var(--blue)}
      .dsh-paths button[aria-pressed=true] i{background:var(--blue);box-shadow:0 0 0 4px color-mix(in srgb,var(--blue) 10%,transparent)}
      .dsh-paths button span,.dsh-paths button small{white-space:nowrap;text-overflow:ellipsis;overflow:hidden;color:var(--quiet);font-size:12px}
      .dsh-paths button small{max-width:16ch}
      .dsh-paths .path-merge svg{width:30px;height:19px;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round}
      @container(max-width:410px){.dsh-paths .path-list button{grid-template-columns:7px auto 1fr;gap:7px}.dsh-paths button small{display:none}}
      @media(prefers-color-scheme:dark){.dsh-paths{--blue:#8cb3ff;--quiet:#aeb9c8;--green:#78daba;--alert:#edbd77}}
      @media(prefers-reduced-motion:no-preference){
        .dsh-paths .path-list path,.dsh-paths .path-merge path{animation:dshDrawPath 390ms ease-out both}
        .dsh-paths button i,.dsh-paths button b{transition:background 110ms,color 110ms,box-shadow 180ms}
        .dsh-paths .path-merge b{animation:dshPathMerge 240ms ease-out both}
      }
      @keyframes dshDrawPath{from{stroke-dashoffset:40;opacity:0}to{stroke-dashoffset:0;opacity:1}}
      @keyframes dshPathMerge{from{opacity:0;transform:translateX(-7px)}to{opacity:1;transform:none}}
    `;
    function futurePaths(run,focus,pick,live,localSkill) {
      const labels={
        reproduce:['复现','Reproduce'],boundary:['边界','Boundaries'],regression:['回归','Regression'],isolate:['定位根因','Isolate'],
        'verify-fix':['验证修复','Verify'],baseline:['建立基线','Baseline'],'hot-path':['定位热点','Hot paths'],compare:['对比耗时','Compare'],
        imports:['模块依赖','Imports'],interfaces:['接口','Interfaces'],migration:['迁移顺序','Migration'],'failure-path':['异常路径','Failures'],
        changes:['变更','Changes'],acceptance:['验收','Acceptance'],ci:['CI','CI'],partition:['拆分','Partition'],dependencies:['依赖','Dependencies'],
        'review-outputs':['汇总','Review'],inputs:['输入','Inputs'],steps:['步骤','Steps'],validation:['核验','Validate'],
        cancellation:['取消','Cancellation'],dependents:['下游影响','Dependents'],
        contract:['保持调用约定','Keep contracts'],'no-partial':['失败不留半成品','No partial results'],
        'no-late-write':['取消后不回写','No late writes'],'linked-tests':['重跑关联测试','Rerun linked tests'],
        frontend:['前端','Frontend'],backend:['后端','Backend'],documentation:['文档','Docs'],investigation:['调查','Investigate'],
        failure:['有失败记录，建议先排查','Failure recorded. Investigate first.'],missing:['还没看到回归结果','No regression results observed'],
        stale:['变更后需要重新核验','Recheck after changes'],incomplete:['测试证据不完整','Incomplete test evidence']
      };
      const label=key=>labels[key]?tr(...labels[key]):pathLabel(key);
      const rows=run.candidates, n=rows.length, facts=run.context;
      const reasons=[facts.files && tr('已分析 '+facts.files+' 个文件',facts.files+' files analyzed'),
        facts.issues && tr('回答提到 '+facts.issues+' 个问题',facts.issues+' issues mentioned'),
        facts.linked && tr(facts.linked+' 处测试引用',facts.linked+' test references'),
        facts.async && tr(facts.async+' 行异步调用',facts.async+' async lines')].filter(Boolean);
      if(!n && !run.taken && !run.previous && !run.audit?.issue)return null;
      const merge=run.taken||run.previous?.interrupted;
      const active=rows.find(row=>row.key===focus) || run.taken;
      function detail(row) {
        if(row.waves?.length)return row.waves.map(group=>group.map(label).join(' + ')).join(' → ');
        if(row.steps?.length)return row.steps.join(' → ');
        return row.checks.map(label).join(' → ');
      }
      return h('section',{className:'dsh-paths','data-task-paths':run.turn,'aria-label':tr('下一步预演','Next steps')},
        h('style',null,pathCSS),
        merge && h('div',{className:'path-merge','data-path-joined':run.taken?.key||'resume'},
          h('svg',{viewBox:'0 0 32 20','aria-hidden':true},h('path',{d:'M2 2 Q10 2 15 10 H30 M2 18 Q10 18 15 10 M2 10 H15'})),
          h('b',null,run.taken?tr('已接续','Continuing')+' '+label(run.taken.key):tr('恢复中断任务','Resuming interrupted work')),
          run.taken?.checks.slice(0,3).map(label).join(' → ')),
        h('div',{className:'path-head'},
          n>0 && h('b',null,tr('下一步预演','Next steps')),
          reasons.length>0 && h('span',null,reasons.join(' · ')),
          localSkill && h('span',{className:'path-merge','data-skill-preload':true},
            localSkill.name+' · '+(localSkill.reused?tr('已复用','Reused'):tr('已预读 '+localSkill.lines+' 行','Read '+localSkill.lines+' lines'))),
          run.audit?.issue && h('span',{className:'path-check'},label(run.audit.issue)),
          run.audit?.test==='observed' && h('span',{className:'path-merge'},tr('已观察到测试通过','Passing test report observed')),
          run.audit?.ci && h('span',{className:run.audit.ci==='success'?'path-merge':'path-check'},
            tr('当前提交 CI ','CI on observed commit ')+({success:tr('通过','passed'),pending:tr('进行中','pending'),
              failure:tr('失败','failed'),incomplete:tr('未通过核验','incomplete')})[run.audit.ci]),
          run.receipt?.matched.length>0 && h('span',null,tr('已观察到 ','Observed ')+run.receipt.matched.join(' → ')),
          run.receipt?.failed>0 && h('span',{className:'path-check'},tr('工具失败 ','Tool errors ')+run.receipt.failed),
          run.audit?.switched && h('span',{className:'path-check'},reviewLabel('review-branch')),
          run.budget.mode!=='normal' && run.budget.deferred>0 && h('span',null,tr('已暂缓 '+run.budget.deferred+' 个方向',run.budget.deferred+' deferred'))),
        n>0 && (!merge || !live) && h('div',{className:'path-list'},
          h('svg',{viewBox:'0 0 28 '+n*32,preserveAspectRatio:'none','aria-hidden':true},
            ...rows.map((row,i)=>h('path',{key:row.key,'data-primary':focus===row.key,d:'M1 0 C1 '+(16+i*32)+' 6 '+(16+i*32)+' 28 '+(16+i*32)}))),
          ...rows.map(row=>h('button',{key:row.key,type:'button','data-path':row.key,'aria-pressed':focus===row.key,
            disabled:live,title:row.draft,onMouseDown:e=>e.preventDefault(),onClick:()=>pick(row.key)},
            h('i',{'aria-hidden':true}),h('b',null,label(row.key)),h('span',null,detail(row)),
            h('small',null,row.skill || (row.observations ? tr('已接续 ','Used ')+row.observations+'×' : row.tools.slice(0,2).join(' + ')))))),
        active?.cases?.length>0 && h('details',{className:'path-cases',key:active.key},
          h('summary',null,tr('用例草稿','Test design')+' ('+active.cases.length+')'),
          ...active.cases.map(([scenario,expect,count])=>h('div',{className:'path-merge',key:scenario},
            label(scenario)+' × '+count+' → '+label(expect)))));
    }

    function Trace({turn, draft, request, disclosure}) {
      const view = draft?.visual;
      if (!view || view.turn !== turn || !Array.isArray(view.marks) || !Array.isArray(view.recent) || !Array.isArray(view.budget?.limits)) return null;
      const rows = traceRows(view, draft);
      if (view.workers?.length) rows.push({id:28,label:tr('子任务','Workers'),tone:'ready',text:tr('子任务 ','Workers ')+view.workers.length});
      const recent = rows.filter(r => [9,10,11,12,13,14,15,16,30,31,59].includes(r.id));
      const lead = recent.at(-1) || rows.find(r=>[23,26,28,29,49,57].includes(r.id)) ||
        rows.find(r=>r.id===18 && view.pressure?.mode!=='normal') || rows.find(r=>r.id===51);
      if (!recent.length && !rows.some(r=>![18,51].includes(r.id)) && !view.pruned && view.pressure?.mode!=='critical') return null;
      if (!lead) return null;
      const rail = (recent.length ? recent : rows).slice(-5);
      const label = view.workers?.length ? tr('子任务记录','Worker activity') : lead.id === 18 ? lead.label+' · '+lead.text : lead.id === 28 ? tr('团队分工草案','Team proposal') :
        lead.text || lead.label;
      return h('section',{className:'dsh-continue dsh-trace'},
        h('style',null,traceCSS+flowCSS+trailCSS),
        turnSurface(view,draft,lead,request,rows),
        h('details',{ref:node=>{if(node && disclosure && node.open!==disclosure.open)node.open=disclosure.open;},
          onToggle:event=>{if(disclosure && event.currentTarget?.isConnected)disclosure.open=event.currentTarget.open;}},
          h('summary',{title:tr('本轮预测与实际结果','Turn predictions and results')},
          h('span',{className:'rail','aria-hidden':true},...rail.map((r,i)=>h('i',{key:i+r.text,'data-tone':r.tone}))),
          h('strong',{key:label,'data-tone':lead.tone},label),
          h('small',null,tr('本轮记录','Turn details'))),
        h('div',{className:'trail'},replayPanel(view),contextFlow(view,draft),
          ...rows.map((r,i)=>h('div',{className:'entry',key:r.id+'-'+i,'data-fx':r.id,'data-tone':r.tone},
            h('small',null,r.label),h('div',null,r.text && h('b',null,r.text),r.extra))),
          h('div',{className:'scope','data-fx':24}, h('small',null,
            tr('仅当前会话 · 工具成功不代表验收通过。','This session only. Tool success does not certify acceptance.'))),
          h('small',{'data-fx':62},tr('虚线为候选。预览不会启动团队、安装插件或额外调用模型。','Dashed items are proposals. Preview starts no teams, installations or extra model calls.')))));
    }

    // With proactive suggestions off, report only a confirmed hit from a
    // completed turn observed in this editor. Never read its messages.
    function useReceipt(sessionId,cwd,revision,turn,enabled) {
      const [item,show]=React.useState(null);
      React.useEffect(()=>{
        show(null);
        if(!enabled || !Number.isSafeInteger(turn))return;
        const controller=new AbortController();
        const params=new URLSearchParams({sessionId,draftInstance:instanceId,draftRevision:String(revision),receiptTurn:String(turn)});
        const timeout=setTimeout(()=>{controller.abort();show(null);},5500);
        fetch('/api/speculative/next-intents?'+params,{credentials:'same-origin',signal:controller.signal})
          .then(r=>r.ok?r.json():null).then(data=>{
            const d=data?.draftPreview;
            if(!controller.signal.aborted && data?.sessionId===sessionId && d?.instanceId===instanceId &&
               d.revision===revision && ['exact','range','git-hit','search-hit'].includes(d.receipt))
              show({sessionId,cwd,turn,revision,hit:d.receipt});
          }).catch(()=>{});
        return ()=>{controller.abort();clearTimeout(timeout);};
      },[sessionId,cwd,revision,turn,enabled]);
      if(!enabled||!item||item.sessionId!==sessionId||item.cwd!==cwd||item.revision!==revision||item.turn!==turn)return;
      const labels={'git-hit':tr('已复用 Git 快照','Git snapshot reused'),'search-hit':tr('已复用搜索结果','Search reused'),
        range:tr('已核验并复用文件范围','Verified range reused'),exact:tr('已核验并复用预读','Verified read reused')};
      return h('div',{className:'ph-badge','data-receipt':item.hit,role:'status'},
        h('style',null,harnessCSS),signatureIcon('read'),labels[item.hit]);
    }

    function SpeculativeStatus(props = {}) {
      const { sessionId, inputActions, surface } = props;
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
      // The host moves the preview from the dock to the answer tail. Keep
      // the user's choices across roots for this one draft and turn only.
      const dialogueSelection = React.useRef(null);
      const [copied, setCopied] = React.useState(null);
      const [requestedPriority, setRequestedPriority] = React.useState(null);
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
        const start = e => { if (e?.target?.closest?.('.dsh-guide,.dsh-work')) return; composingNow.current = true; setComposing(true); };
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
      const dialogueMode = override?.dialogueMode ?? (stats ? stats.nextIntent?.dialogueMode ?? 'local' : null);
      const optedIn = dialogueMode !== 'private' && (override?.enabled ?? stats?.nextIntent?.proactiveHints) === true &&
        !['off', 'shadow'].includes(stats?.nextIntent?.mode);
      const dialogueTurn = props.useChat?.(s => {
        if (!['guide', 'collaborate'].includes(dialogueMode)) return;
        const turn = s?.timeline?.turnOrder?.at(-1);
        if (Number.isSafeInteger(turn)) return turn;
      });
      const published = useDraft(sessionId, ordinary ? text : '', revision, state?.phase, optedIn, dialogueMode, dialogueTurn);
      React.useEffect(() => { setRewrite(null); }, [sessionId, cwd, revision, optedIn]);
      const safeEditor = !!sessionId && ordinary && !session?.removed &&
        !session?.promptError && !session?.lastAgentError && !session?.pendingSubmissions?.length &&
        !session?.subagent && !session?.awaitingFirstTurn && !session?.loadingOlder && !session?.openError;
      const available = safeEditor && optedIn;
      const enabled = available && !session?.running;
      const liveInput = surface && safeEditor && dialogueMode && dialogueMode !== 'private' &&
        !['off', 'shadow'].includes(stats?.nextIntent?.mode) && !privateText(text) && !/[\r\n\x60]|(?:^|\s)[/@#!]/.test(text);
      const caret = liveInput && motionSpan(surface, inputActions, text, revision);
      const local = !!(liveInput && text && text.length <= 512);
      const sourceTurn = props.useChat?.(s => {
        if (!enabled || !text) return;
        const turn = s?.timeline?.turnOrder?.at(-1);
        const boundary = s?.timeline?.turns?.get(turn);
        if (boundary?.status === 'closed' && boundary.end?.data?.reason?.kind === 'completed') return turn;
      });
      const passive=!!(surface && safeEditor && !optedIn && dialogueMode==='local' && published && !text && !session?.running &&
        !['off','shadow'].includes(stats?.nextIntent?.mode));
      const recentTurn=props.useChat?.(s=>{
        if(!passive)return;
        const n=s?.timeline?.turnOrder?.at(-1), t=s?.timeline?.turns?.get(n);
        if(t?.start?.time>=instanceStartedAt && t.status==='closed' && t.end?.data?.reason?.kind==='completed')return n;
      });
      const receipt=useReceipt(sessionId,cwd,revision,recentTurn,passive);
      const chat = props.useChat?.(s => optedIn ? s : null);
      const exchange = latestExchange(chat, sessionId, cwd);
      const turnKey = exchange?.key;
      const startup=useReturn(sessionId,cwd,!!surface && enabled && !text && (!exchange || exchange.phase==='skip') &&
        stats?.dashboardSettings?.localLearning===true && !session?.running);
      const comeback=returnPlan(startup);
      const feedback = exchange?.phase === 'complete' && /访谈|用户反馈|customer feedback|user feedback|interview/i.test(exchange.request);
      const editor = React.useRef(null);
      editor.current = { paths:enabled && !text ? answerScope(exchange) : null, canvasIdle: safeEditor && !session?.running && !text, idle: enabled && !text, rev: revision, cwd, turn: turnKey, actions: inputActions, composing: composingNow, feedback: feedback ? exchange.answer : null,
        showPriority: version => setRequestedPriority({ version, turnKey, revision }) };
      React.useEffect(() => {
        editors.set(sessionId, editor);
        return () => {
          if (editors.get(sessionId) === editor) editors.delete(sessionId);
          for(const update of documentUpdates)update(sessionId);
        };
      }, [sessionId]);
      React.useEffect(()=>{
        for(const update of documentUpdates)update(sessionId);
      },[sessionId,enabled,cwd,turnKey,revision,!!text,exchange?.phase]);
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
      const streaming = !!(available && session?.running && exchange?.phase === 'responding');
      const data = usePrediction(sessionId, revision, (enabled || streaming || waiting) && published, stats, cwd, streaming || waiting,
        surface && !text && exchange?.phase !== 'skip' ? exchange?.turn : undefined);

      React.useEffect(() => {
        if ((!available && !local) || !text) { previous.current = null; setDelta(''); setStable(null); return; }
        const timer = setTimeout(() => {
          const intent = interpret(text);
          const diff = difference(previous.current?.sessionId === sessionId && previous.current.cwd === cwd ? previous.current.intent : null, intent);
          previous.current = { sessionId, cwd, intent };
          setDelta(diff);
          setStable({ sessionId, cwd, revision, text });
        }, 165);
        return () => clearTimeout(timer);
      }, [available, local, sessionId, cwd, revision, text]);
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
      const address = enabled && exchange?.phase === 'complete'
        ? tailAddress(sessionId, exchange.turn, exchange.seq) : null;
      const [target, route] = React.useState(null);
      React.useEffect(() => connectTail(address, 'dock', route), [address]);
      const inline = !!address && target?.address === address;
      // Prepare once per completed answer before confirmation, even when
      // the optional turn tail has not mounted yet.
      const carryTable=React.useRef(null);
      React.useEffect(()=>{
        if(!available || carryTable.current?.turn!==turnKey)carryTable.current=null;
      },[available,turnKey]);
      const prepared = React.useRef(null);
      // Retain a count only for the draft that was actually confirmed. The
      // host can clear its editor several frames before the turn is mounted.
      const transfer = React.useRef(null);
      React.useEffect(()=>{
        if(!available || !surface || (text && (privateText(text)||transfer.current?.revision!==revision))) transfer.current=null;
        if(surface && available && text && data?.draftPreview?.state==='ready' && data.draftPreview.files?.length){
          transfer.current={sessionId,cwd,revision,text:text.trim(),n:data.draftPreview.files.length,until:Date.now()+6000};
        }
        if(!text && turnKey && transfer.current && exchange?.request){
          if(transfer.current.text!==exchange.request || transfer.current.until<Date.now()) transfer.current=null;
          else transfer.current.key=turnKey;
        }
      },[sessionId,cwd,available,revision,text,turnKey,data,exchange?.request,!!surface]);
      if (!address || retired.has(turnKey)) prepared.current = null;
      else if (prepared.current?.address !== address || prepared.current.answer !== exchange.answer ||
          prepared.current.request !== exchange.request) {
        prepared.current = { address, answer: exchange.answer, request: exchange.request,
          workspace: prepareWorkspace(exchange.request, exchange.answer) };
        const spec=prepared.current.workspace;
        if(spec?.kind==='table' && carryTable.current?.turn===turnKey)
          spec.rows=editedRows(spec.rows,carryTable.current);
      }
      let choice = enabled && settled ? chooseHint(text, data, delta) : null;
      const resume = React.useRef(null);
      const basis = JSON.stringify([sessionId, cwd, revision, turnKey]);
      const [pathChoice, choosePath] = React.useState(null);
      const lastPaths = React.useRef(null);
      const run=data?.draftPreview?.visual?.trajectory;
      const scopeKey=JSON.stringify([sessionId,cwd,turnKey]);
      const pathAllowed=!!(surface && available && !privateText(text) && !data?.director?.quiet && !data?.director?.manual &&
        !data?.director?.canvasOnly && !data?.draftPreview?.guidance?.muted && exchange?.phase!=='skip');
      if(!pathAllowed || lastPaths.current?.owner!==scopeKey)lastPaths.current=null;
      if(pathAllowed && !text && run?.turn===exchange?.turn && Array.isArray(run?.candidates))
        lastPaths.current={owner:scopeKey,run,until:Date.now()+90000};
      const trajectory=pathAllowed && lastPaths.current?.until>Date.now() && (!text?run===lastPaths.current.run:true) ? lastPaths.current.run : null;
      const selectedPath=trajectory?.candidates.find(row=>pathChoice?.basis===basis && row.key===pathChoice.key);
      const typedPath=text.trim() && trajectory?.candidates.find(row=>
        row.draft.startsWith(text) || ({tests:/测试|回归|test/i,fix:/修复|排查|fix/i,review:/审查|review/i,
          performance:/性能|耗时|performance/i,structure:/重构|架构|refactor/i,gate:/发布|验收|release/i,
          workflow:/工作流|workflow/i,team:/团队|分工|team/i})[row.key]?.test(text));
      const [suppressed, suppress] = React.useState('');
      const [accepted, acknowledge] = React.useState(null);
      const filled = React.useRef(null);
      React.useEffect(() => {
        if (!local || resume.current?.rev + 1 < revision) resume.current = null;
      }, [local, revision, sessionId, cwd]);
      React.useEffect(() => {
        if (!accepted) return;
        if (!accepted.partial) filled.current = { sessionId: accepted.sessionId, cwd: accepted.cwd, revision: accepted.revision, turnKey };
        const timer = setTimeout(() => acknowledge(null), 900);
        return () => clearTimeout(timer);
      }, [accepted, turnKey]);
      if (local && caret && settled && !data?.director?.quiet && !data?.director?.manual &&
          !data?.director?.canvasOnly && !data?.draftPreview?.guidance?.muted) {
        const carry = resume.current;
        const continuation = carry && carry.text === text && carry.sessionId === sessionId &&
          carry.cwd === cwd && carry.rev + 1 === revision && carry.pos === caret.start &&
          carry.turn === turnKey && carry.until > Date.now();
        const completion = continuation ? { kind: 'completion', label: carry.rest, insert: carry.rest,
          local: true, until: carry.until } : (optedIn && stats?.dashboardSettings?.localLearning===true && priorCompletion(text,caret.start,chat)) || localCompletion(text, caret.start, exchange, data?.draftPreview);
        if (caret.start < text.length || (!choice?.guidance && !choice?.impact && !choice?.id &&
            (completion?.learned || completion?.project || completion?.alternative || continuation || !choice?.insert || choice.kind === 'refine'))) {
          choice = completion ? { ...completion, state: choice?.state } : caret.start < text.length ? null : choice;
        }
      }
      if(typedPath && settled && caret?.start===text.length && typedPath.draft.startsWith(text) &&
          text.length>=2 && text.length<typedPath.draft.length && !choice?.guidance && !choice?.impact && !choice?.directed) {
        choice={kind:'completion',label:typedPath.key,insert:typedPath.draft.slice(text.length),local:true,until:lastPaths.current.until};
      }
      // Only a local answer produced on the PREVIOUS confirmed claim
      // qualifies. Never compute on demand and call that a prediction.
      const result = data?.draftPreview?.result;
      if (enabled && settled && text && result?.value && !result.automatic && data.director?.revision &&
          Number.isInteger(sourceTurn) && sourceTurn === result.turn &&
          result.revision === data.director?.revision && result.expiresAt > Date.now() &&
          !data.director.manual && !data.director.canvasOnly && !choice?.guidance && choice?.kind !== 'question') {
        choice = { kind: 'prepared', result, label: result.key, until: result.expiresAt };
      }
      // Explicitly prioritizing can request a new hint after editing. Never
      // re-enable unrelated suggestions from the same retired exchange.
      React.useEffect(() => { setRequestedPriority(null); }, [turnKey, revision, enabled]);
      const requested = !!requestedPriority && !text && requestedPriority.turnKey === turnKey && requestedPriority.revision === revision &&
        !!data?.director?.preferred && requestedPriority.version === data.director.revision && choice?.id === data.director.preferred;
      if (!text && chat) {
        const eligible = turnKey && (requested || !retired.has(turnKey));
        if (waiting && quietTurn === turnKey && eligible) choice = echoHint(exchange);
        else if (enabled && eligible && exchange.phase === 'complete') {
          const automatic = inline && !data?.director?.manual && !data?.director?.canvasOnly;
          const spec = automatic && labFor(exchange.request);
          const workspace = automatic && prepared.current?.workspace;
          const packet = automatic && !choice?.directed && data?.director?.revision && data.draftPreview?.handoff;
          const canOffer = packet && packet.turn === exchange.turn && packet.expiresAt > Date.now();
          if (stats?.nextIntent?.activity && !data) choice = null;
          else if (spec) choice = { kind: 'lab', spec };
          else if (workspace && !(workspace.fallback && canOffer)) choice = { kind: 'workspace', workspace };
          else if (automatic && !choice?.directed && result?.value && result.automatic && data.director?.revision &&
              result.turn === exchange.turn &&
              result.revision === data.director?.revision && result.expiresAt > Date.now() &&
              !alreadyAnswered(exchange.answer, result.key)) {
            choice = { kind: 'prepared', result, label: result.key, until: result.expiresAt };
          }
          else if (canOffer) {
            const zh = /[\u3400-\u9fff]/.test(exchange.request);
            choice = { kind: 'handoff', label: packet.revision, until: packet.expiresAt,
              insert: zh ? packet.draft.zh : packet.draft.en, packet, zh };
          }
          else if (!choice?.directed && !data?.director?.manual) choice = followUp(exchange) || choice;
        } else choice = null;
        if (choice?.until && choice.until <= Date.now()) choice = null;
      }
      if(comeback?.insert && !choice?.directed && !data?.director?.manual && !data?.director?.quiet && !data?.director?.canvasOnly)
        choice={kind:'resume',label:comeback.revision,insert:comeback.insert,local:true};
      const proactive = surface && available && !text && !retired.has(turnKey) && !data?.director?.manual &&
        !data?.director?.quiet && !data?.director?.canvasOnly;
      const shape = proactive && exchange?.answer && liveShape(exchange);
      if (shape?.reply && (streaming || (enabled && exchange.phase==='complete' && Date.now() < exchange.end+90000)) &&
          !choice?.directed && !['workspace','lab','handoff','prepared'].includes(choice?.kind))
        choice = {kind:'reply',label:shape.reply,insert:shape.reply,local:true,until:streaming?undefined:exchange.end+90000};
      // Keep the answer surface and the next draft independent. In particular,
      // a generated table is useful at the same time as a follow-up question.
      const [skippedPrompt, skipPrompt] = React.useState(null);
      const blank = proactive && enabled && exchange?.phase === 'complete' &&
        !data?.draftPreview?.guidance?.muted && skippedPrompt !== turnKey;
      const paired = choice?.kind === 'workspace' || choice?.kind === 'lab';
      const genericNext = choice?.kind === 'next' && !choice.directed &&
        /^(?:总结要点|总结一下|继续|下一步|summarize|continue)$/i.test(choice.insert?.trim());
      const suggest = !choice || paired || genericNext || choice.kind === 'reply' || choice.kind === 'followup';
      const multi = (override?.sessionPrompt ?? stats?.dashboardSettings?.sessionPrompt) === true;
      // DSH clears partial blocks before the committed message and idle flag
      // appear. Keep the same branch across those renders. Never reuse a
      // revision after typing, dismissing or changing the owning turn.
      const branch = React.useRef(null);
      const early = multi && proactive && streaming && exchange.answer?.length >= 48 &&
        /[。！？.!?；\n]/.test(exchange.answer) && !/[|｜]|DSML/i.test(exchange.answer) &&
        !/金额|预算|总额|人均|每人|表格|合计|统计|计算|budget|total|calculate|\btable\b/i.test(exchange.request);
      const checkCost = blank && !choice?.directed && (suggest || choice.kind === 'next') &&
        Date.now() < exchange.end+90000 && costCheck(exchange);
      // Preserve the revision check on prepared work until the user explicitly
      // selects another branch. Missing evidence stays visible in the answer.
      const guarded = choice?.packet || choice?.impact || choice?.kind==='prepared' || choice?.kind==='resume';
      const preferredPath=blank && !choice?.directed &&
        (selectedPath || (!guarded && trajectory?.audit?.issue && trajectory.candidates[0]));
      const allowed = !!(!preferredPath && !checkCost && proactive && published && suppressed !== basis && skippedPrompt !== turnKey &&
        !data?.draftPreview?.guidance?.muted && (override?.modelPrompt ?? stats?.dashboardSettings?.modelPrompt) === true);
      const canStart = allowed && !!data && (blank || early) && !choice?.directed && (suggest || choice.kind === 'next');
      const running = allowed && multi && branch.current?.basis === basis &&
        (session?.running || exchange?.phase === 'complete' || exchange?.phase === 'responding');
      React.useEffect(() => {
        if (canStart) branch.current = { basis, turn:exchange.turn };
        else if (!running) branch.current = null;
      }, [basis, canStart, running, exchange?.turn]);
      const active = useModelPrompt(!!(canStart || running), sessionId,
        exchange?.turn ?? (running ? branch.current.turn : undefined), revision, basis, multi);
      const sample = canStart ? active : null;
      const generated = sample?.prompt;
      if (checkCost || preferredPath || (blank && (suggest || generated ||
          (trajectory?.context?.issues && choice?.kind==='next' && !choice.directed))) || (early && generated)) {
        const prompt = nextPrompt(exchange, prepared.current?.workspace?.kind, !choice || paired);
        // Prefer a specific answer question over a generic checklist.
        const proposed = selectedPath?.draft || checkCost || preferredPath?.draft || generated ||
          (trajectory?.context?.issues || genericNext ? trajectory?.candidates[0]?.draft : null) || (shape?.reply && !shape.genericReply ? shape.reply : prompt || shape?.reply || trajectory?.candidates[0]?.draft);
        if (proposed && !exchange.request.includes(proposed) && !exchange.answer.includes(proposed)) {
          const proposal = { insert: proposed, local: true, model: !!generated,
            preview: !!sample && (sample.preview || !blank), receipt:sample?.receipt,
            ...(sample?.until ? {until:sample.until} : checkCost ? {until:exchange.end+90000} : {}) };
          choice = paired ? { ...choice, ...proposal, paired:true }
            : { kind:'reply', label:proposed, ...proposal };
        }
      }
      const dialogue = data?.draftPreview?.dialogue;
      if (available && settled && dialogue && dialogue.mode === dialogueMode && exchange?.turn === dialogue.turn &&
          !data.director?.manual && !data.director?.quiet && !data.director?.canvasOnly && exchange.answer &&
          !privateText(text) && !/\x60{3}|~~~/.test(exchange.answer) &&
          dialogue.branches?.length && ((text && dialogue.token && dialogue.draftRevision === revision && dialogue.expiresAt > Date.now()) ||
            (!text && streaming && dialogue.branches[0]?.source === 'answer' && !retired.has(turnKey)))) {
        const rows = dialogueOptions(exchange.answer);
        if (dialogue.selected.every(n => rows[n - 1]) && !choice?.impact && !['prepared','reply'].includes(choice?.kind)) {
          choice = { kind: 'dialogue', label: JSON.stringify([dialogue.token, dialogue.direction, dialogue.branches, rows]),
            rows, until: dialogue.expiresAt };
        }
      }
      if (data?.director?.quiet && !['question', 'change', 'divergence', 'correction', 'status'].includes(choice?.kind)) {
        choice = choice?.state ? { kind: 'status', label: '', state: choice.state } : null;
      }
      // Avoid chaining a second suggestion onto a just-completed draft.
      const done = filled.current;
      if (done && done.sessionId === sessionId && done.turnKey === turnKey && done.cwd === cwd &&
          done.revision + 1 === revision) {
        choice = choice?.state ? { kind: 'status', label: '', state: choice.state } : null;
      }
      const key = JSON.stringify([sessionId, cwd, revision, turnKey, data?.director?.revision, choice?.kind === 'next' ? data?.turnId : null, choice?.id, choice?.kind, choice?.label, choice?.model, choice?.preview, choice?.insert, choice?.impact, choice?.guidance?.token, caret?.start]);
      const ignored = !requested && hidden?.sessionId === sessionId && (hidden.key === key ||
        (choice?.id && choice.id === hidden.id) || (hidden.until > Date.now() && choice?.kind === hidden.kind));
      const hint = ignored || (surface && (suppressed === basis || privateText(text) ||
        choice?.insert && privateText(choice.insert))) ? null : choice;
      const pendingRelay=!!(available && !ignored && suppressed!==basis && !text && (hint?.packet || hint?.kind==='resume' || data?.draftPreview?.visual?.receipt?.status==='pending'));
      React.useEffect(()=>{
        if (!surface) return;
        if (!optedIn) {
          for(const id of pendingRows.keys()) indicate(id,false);
        } else indicate(sessionId,pendingRelay);
      },[sessionId,pendingRelay,optedIn,cwd,!!surface]);
      const checklist = inline && !text && hint?.kind === 'next' && exchange.answer.length < 3000
        ? answerItems(exchange.answer) : [];
      const span = hint?.insert && (caret || ((!surface || checklist.length) && capture(inputActions, text, revision)));
      const actionable = hint?.insert && !!span;
      const visible = !!hint && (hint.paired || !hint.insert || actionable) && (!hint.insert || text.length + hint.insert.length <= MAX_TEXT);
      const shownPrompt = React.useRef(null);
      const reportPrompt = action => {
        if (action === 'accepted' || action === 'dismissed') shownPrompt.current = null;
        return promptFeedback(sessionId, exchange?.turn, revision, hint?.receipt, action);
      };
      React.useEffect(() => {
        const old = shownPrompt.current;
        if (old && (old.turnKey !== turnKey || text || !multi)) {
          shownPrompt.current = null;
          if (multi && text && old.turnKey === turnKey) promptFeedback(sessionId, old.turn, old.revision, old.receipt, 'ignored');
        }
        if (visible && hint.receipt && !hint.preview && old?.receipt !== hint.receipt) {
          shownPrompt.current = {turnKey, turn:exchange.turn, revision, receipt:hint.receipt};
          reportPrompt('shown');
        }
      }, [visible, hint?.receipt, hint?.preview, turnKey, !!text, multi]);
      const next = visible && hint.kind === 'next';
      let content = null;
      const disclosure=React.useRef(null);
      if(!available||!turnKey)disclosure.current=null;
      else if(disclosure.current?.turnKey!==turnKey)disclosure.current={turnKey,open:false};
      const trail = surface && available && !text && !data?.director?.quiet && !data?.director?.manual &&
        !data?.director?.canvasOnly && Number.isSafeInteger(exchange?.turn) && exchange.phase !== 'skip' &&
        h(Trace, { key: turnKey, disclosure:disclosure.current,turn: exchange.turn, draft: data?.draftPreview, request: exchange.request });
      const paths = trajectory && !ignored && suppressed!==basis && (!text || typedPath) && !composing &&
        futurePaths(trajectory, typedPath?.key || selectedPath?.key ||
          trajectory.candidates.find(row=>row.draft===hint?.insert)?.key, key=>{
            const editor=editors.get(sessionId)?.current;
            if(editor?.rev!==revision || editor?.cwd!==cwd || editor?.turn!==turnKey || composingNow.current)return;
            choosePath({key,basis});
            surface.node?.focus?.({preventScroll:true});
          },!!session?.running || !!text,data?.draftPreview?.visual?.localSkill);
      const trace=paths ? h(React.Fragment,null,paths,trail) : trail;
      React.useEffect(() => {
        if (inline) target.render(content || trace ? { address,
          content: trace ? h(React.Fragment, null, trace, content) : content } : null);
      }, [target, address, key, visible, inputActions, exchange?.answer, data, hint?.until, copied, streaming, surface, accepted, pathChoice, text]);
      const idlePrompt = surface && !surface.focused && blank && hint?.insert && !privateText(hint.insert) ? hint.insert : '';
      const placeholder = usePlaceholder(sessionId, idlePrompt || (!surface && next && !inline && !hint.directed && !hint.state && hint.label.length <= 48 ? hint.label : ''), !!idlePrompt);
      current.current = visible ? { key, text, revision, sessionId, inputActions, conversationKey: turnKey } : null;
      React.useEffect(() => {
        if (!visible || !hint.until) return;
        const timer = setTimeout(() => setHidden({ sessionId, key }), Math.max(0, hint.until - Date.now()));
        return () => clearTimeout(timer);
      }, [key, visible, hint?.until]);
      React.useEffect(() => {
        if (visible && hint.kind === 'prepared' && displayed.current !== key) {
          displayed.current = key;
          resultFeedback(sessionId, revision, hint.result, 'result-shown');
          return;
        }
        const impression = hint?.id ? key : data?.director?.revision;
        if (visible && hint.insert && !hint.local && impression && displayed.current !== impression) {
          displayed.current = impression;
          postSuggestionEvent(sessionId, hint.id, 'displayed', data?.director?.revision);
        }
      }, [visible, key]);
      // Keep the same stage through typing and submission. A plan never
      // counts as preparation, even if it matches the next actual action.
      const openStage = surface && safeEditor && !ignored && suppressed!==basis && !data?.director?.manual &&
        !data?.director?.quiet && !data?.director?.canvasOnly && !data?.draftPreview?.guidance?.muted;
      const retainedDesk=React.useRef(null);
      const adjustingPlot=surface?.node?.ownerDocument?.activeElement?.closest?.('.ph-ribbon') &&
        surface.node.closest?.('[data-composer-seat]')?.contains?.(surface.node.ownerDocument.activeElement);
      const ownsDesk=retainedDesk.current===basis && !surface?.focused;
      const forecast = openStage && !(done && done.sessionId===sessionId && done.cwd===cwd && done.turnKey===turnKey && done.revision+1===revision) && local && settled && (adjustingPlot || ownsDesk || (caret && caret.start===text.length)) &&
        outlook(text, optedIn ? exchange : null, data?.draftPreview);
      const editable=enabled && forecast && fromDraft(forecast.kind,text);
      React.useEffect(()=>{
        retainedDesk.current=editable?basis:null;
      },[!!editable,basis]);
      const draftStage = forecast && (optedIn || forecast.kind==='project' || forecast.kind==='performance') &&
        projectSurface(forecast,'draft',text,data?.draftPreview,enabled ? value=>{
          const live=editors.get(sessionId)?.current;
          const add='\n'+tr('按照此稿：','Use this draft:')+'\n'+value;
          if(live?.rev!==revision || live.cwd!==cwd || live.turn!==turnKey || live.actions!==inputActions ||
            composingNow.current || !value || add.length+text.length>MAX_TEXT)return false;
          const span=capture(inputActions,text,revision);
          return !!span && inputActions.insertText(add,span)===true;
        }:null);
      const [nativeHome,homeSeat]=React.useState(false);
      const [nativeTurn,seat]=React.useState(null);
      const slotPreview=shape && !ignored && suppressed!==basis && streaming &&
        h(StreamView,{shape,carry:carryTable,turn:turnKey});
      const nativeAllowed=!!(surface && available && openStage && !privateText(text) && !composing);
      const category=nativeAllowed && classify(text && !text.startsWith('/') ? text : exchange?.request);
      const activeSkill=typedPath?.skill || selectedPath?.skill || trajectory?.taken?.skill || trajectory?.candidates[0]?.skill;
      React.useEffect(()=>{
        if(globalThis[hostKey]!==hostBridge)return;
        if(!optedIn){if(dialogueMode) {resetCatalog();notifyHost();}return;}
        if(!surface)return;
        if(optedIn && text.startsWith('/') && catalog?.sessionId===sessionId)return;
        const model=nativeAllowed?{category,activeSkill,turn:exchange?.turn,sessionId,resume:comeback,homeSeat,
          preview:slotPreview,locate:seat,key:turnKey}:null;
        publishHost(sessionId,model);
        return ()=>{
          if(hostViews.get(sessionId)===model){hostViews.delete(sessionId);notifyHost();}
        };
      },[sessionId,cwd,!!surface,nativeAllowed,optedIn,dialogueMode,text.startsWith('/'),category,activeSkill,comeback?.revision,turnKey,exchange?.answer,!!slotPreview]);
      const decorated = draftStage && h(React.Fragment,null,h('style',null,sceneCSS),draftStage);
      const suggestion = present();
      if (receipt && !suggestion) return receipt;
      if(editable)return decorated;
      if (forecast?.kind==='plot')return h(React.Fragment,null,decorated,adjustingPlot?null:suggestion);
      if (decorated && !suggestion) return decorated;
      if (decorated && suggestion.type!==Motion) return h(React.Fragment,null,decorated,suggestion);
      const moved=transfer.current;
      if(proactive && waiting && moved && moved.sessionId===sessionId && moved.cwd===cwd &&
          moved.text===exchange.request && moved.until>Date.now() && (!moved.key || moved.key===turnKey) && !trace?.props?.draft?.visual?.marks?.length)
        return h(React.Fragment,null,h('style',null,flowCSS),ribbon('read',tr('已发送','Sent'),tr('等待核验','Awaiting validation'),'sent',network(tr('预读','Prepared'),[tr(moved.n+' 份材料',moved.n+' items')],tr('本轮任务','Current turn'),'sent')),suggestion);
      if(!nativeHome && comeback && suppressed!==basis && !ignored && !data?.director?.manual && !data?.director?.quiet && !data?.director?.canvasOnly)
        return h(React.Fragment,null,h('style',null,flowCSS),ribbon('resume',comeback.title,tr('本地记忆 · 待核对','Local memory · review'),'review',
          network(tr('上次会话','Previous'),comeback.items,tr('当前工作区','Workspace'),'plan')),suggestion);
      const preview = nativeTurn!==turnKey && shape && !ignored && (streaming || shape.kind==='diff') && suppressed !== basis &&
        h(StreamView,{shape,carry:carryTable,turn:turnKey});
      if (openStage && proactive && (waiting || streaming) && !slotPreview && !preview && exchange.request && !data?.draftPreview?.visual?.marks?.length && !data?.draftPreview?.visual?.workers?.length) {
        const stage=projectSurface(outlook(exchange.request),'sent',exchange.request);
        if(stage) return h(React.Fragment,null,h('style',null,sceneCSS),stage,suggestion);
      }
      if (inline && preview) content = h(React.Fragment,null,h('style',null,sceneCSS),preview,content);
      if (!inline && preview) return h(React.Fragment,null,h('style',null,sceneCSS),preview,trace,suggestion);
      return trace && !inline ? h(React.Fragment, null, trace, suggestion) : suggestion;

      function present() {
        const motion = (phrase, accept, dismiss, message, partial = false, pending = false, searching = false) => {
          const valid = () => !composingNow.current && (!hint?.until || Date.now() < hint.until) &&
            motionSpan(surface, inputActions, text, revision)?.start === caret.start;
          const plan = justAccepted && !accepted.partial ? accepted.plan : hint && motionPlan(hint, data, text, exchange);
          if (inline && !hint?.paired && hint?.kind !== 'dialogue' && !decorated && !(hint?.packet && data?.draftPreview?.visual?.plan?.team)) content = plan;
          return h(Motion, { node: surface.node, view: { identity: key, phrase, model: hint?.model, preview: hint?.preview,
            material:optedIn && data?.draftPreview?.state==='ready' && data.draftPreview.files?.length ?
              tr('已备 '+data.draftPreview.files.length+' 份',data.draftPreview.files.length+' prepared'):null, alternative: hint?.alternative, preparing: hint?.state === 'preparing' && data?.draftPreview?.state === 'preparing', pos: caret.start, text, partial, searching, placed: justAccepted,
            message, pending, accept, valid, dismiss: silent => {
              resume.current = null;
              if (!silent && hint?.receipt) reportPrompt('dismissed');
              if (hint?.paired) { skipPrompt(turnKey); return; }
              suppress(basis);
              if (!silent) dismiss?.();
            } } },
            decorated || (!inline && plan));
        };
        const justAccepted = accepted && accepted.text === text && accepted.sessionId === sessionId &&
          accepted.cwd === cwd && accepted.revision + 1 === revision;
        if (!visible || justAccepted && !accepted.partial) {
          if (caret && suppressed !== basis) {
            if (justAccepted) return motion('', null, null, tr('已填入草稿，等待发送', 'Inserted · ready to edit'));
            if (local && !settled && caret.start === text.length && text.length >= 2)
              return motion('', null, null, tr('正在预测', 'Predicting'), false, true, true);
          }
          return null;
        }

        const event = name => { if (hint.insert && !hint.local) postSuggestionEvent(sessionId, hint.id, name, data?.director?.revision); };
        const hide = () => {
          setRequestedPriority(null);
          if (!text) retire(turnKey);
          const origin = returnFocus.current;
          returnFocus.current = null;
          if (origin?.sessionId === sessionId && origin.element.isConnected) {
            try { origin.element.focus({ preventScroll: true }); } catch { /* editor unmounted */ }
          }
          current.current = null;
          setHidden({ sessionId, key, id: hint.id, kind: hint.kind, until: surface ? 0 : Date.now() + 5000 });
        };
        const progress = data?.draftPreview?.retained ? tr('保留同一份在途读取','Keeping the same read') : hint.state === 'ready' ? tr('材料已就绪', 'Prepared') :
          hint.state === 'preparing' ? tr('正在准备', 'Preparing') : '';
        if (surface && caret && hint.kind === 'status') return motion('', null, hide, progress, false, hint.state === 'preparing');
        if (hint.kind === 'dialogue') {
          const identity = JSON.stringify([sessionId, cwd, turnKey, revision, dialogue.token]);
          if (identity !== dialogueSelection.current?.identity) {
            dialogueSelection.current = { identity, kind: '', open: false };
          }
          const apply = async (phrase, stillValid = () => true) => {
            const valid = () => current.current?.key === key && current.current.inputActions === inputActions &&
              current.current.text === text && !composingNow.current && stillValid() && (!hint.until || Date.now() < hint.until);
            if (!valid() || text.length + phrase.length > MAX_TEXT) return false;
            try {
              const query = new URLSearchParams({ sessionId, draftInstance: instanceId, draftRevision: String(revision) });
              const response = await fetch('/api/speculative/next-intents?' + query, { credentials: 'same-origin' });
              const fresh = response.ok && await response.json();
              const preview = fresh?.draftPreview;
              if (!valid() || fresh?.sessionId !== sessionId || preview?.instanceId !== instanceId ||
                  preview?.revision !== revision || fresh.director?.manual || fresh.director?.quiet ||
                  fresh.director?.revision !== data.director?.revision ||
                  !preview.dialogue || JSON.stringify({ ...preview.dialogue, phase: null }) !==
                    JSON.stringify({ ...dialogue, phase: null })) return false;
              const span = capture(inputActions, text, revision);
              if (!span || inputActions.insertText(phrase, span) !== true) return false;
              if (surface) acknowledge({ sessionId, cwd, revision, text: text + phrase });
              hide();
              return true;
            } catch { return false; }
          };
          content = h(DialoguePreview, { key, selection: dialogueSelection.current, view: dialogue, draft: text, rows: hint.rows, streaming, apply,
            motion: caret && text && caret.start === text.length ? motion : undefined,
            dismiss: () => { if (current.current?.key === key) hide(); } });
          return inline ? null : content;
        }
        if (hint.kind === 'prepared') {
          const item = hint.result;
          const title = {
            share: tr('各项占比', 'Shares'), spread: tr('最高与最低之差', 'Range'),
            total: tr('合计与均值', 'Total and mean'), pending: tr('未完成任务', 'Open tasks'),
            owners: tr('按负责人分组', 'By owner'),
          }[item.key];
          const copy = async () => {
            const valid = () => current.current?.key === key && Date.now() < item.expiresAt && !composingNow.current;
            if (!valid()) return;
            try {
              const params = new URLSearchParams({ sessionId, draftInstance: instanceId, draftRevision: String(revision) });
              const response = await fetch('/api/speculative/next-intents?' + params, { credentials: 'same-origin' });
              const fresh = response.ok && await response.json();
              const hit = fresh?.draftPreview?.result;
              if (!valid()) return;
              if (fresh.sessionId !== sessionId || fresh.draftPreview?.instanceId !== instanceId ||
                  fresh.draftPreview.revision !== revision || hit?.revision !== item.revision ||
                  hit.turn !== item.turn || hit.automatic !== item.automatic || hit.key !== item.key || hit.value !== item.value) return hide();
              await navigator.clipboard.writeText(item.value);
              resultFeedback(sessionId, revision, item, 'result-copied');
              if (valid()) setCopied({ key, ok: true });
            } catch { if (valid()) setCopied({ key, ok: false }); }
          };
          const close = () => {
            if (current.current?.key !== key) return;
            resultFeedback(sessionId, revision, item, 'result-dismissed');
            hide();
          };
          const copyLabel = copied?.key === key ? copied.ok ? tr('已复制', 'Copied') : tr('请手动复制', 'Copy manually') : tr('复制', 'Copy');
          if (inline && !text) {
            content = h('section', { className: 'dsh-continue', 'data-kind': 'prepared', 'aria-label': title },
              h('style', null, continuationCSS),
              h('div', { className: 'sheet' },
                h('div', { className: 'bar' }, cue('branch', 18), h('strong', null, title),
                  h('button', { type: 'button', onClick: copy }, copyLabel, cue('copy')),
                  h('button', { type: 'button', className: 'dismiss', 'aria-label': tr('关闭', 'Dismiss'), onClick: close }, cue('close'))),
                h('div', { className: 'prompt', style: { maxHeight: '8em', overflow: 'auto', userSelect: 'text' } }, item.value), resultScale(item),
                h('small', null, tr('根据你给出的数据，已在本地提前整理', 'Prepared locally from the data you supplied'))));
            return null;
          }
          return h('section', { className: 'dsh-predict', 'data-kind': 'prepared', 'aria-label': title },
            h('style', null, hintCSS), cue('check', 18),
            h('div', { className: 'body', role: 'status', style: { maxHeight: '9em', overflow: 'auto', userSelect: 'text' } },
              h('small', { style: { color: 'var(--ink)' } }, tr('上轮已备好 · ', 'Prepared last turn · '), title),
              h('div', { style: { fontSize: '15px', color: 'var(--text)' } }, item.value),resultScale(item)),
            h('button', { type: 'button', className: 'copy', onClick: copy }, copyLabel),
            h('button', { type: 'button', className: 'dismiss', 'aria-label': tr('关闭', 'Dismiss'), onClick: close }, cue('close')));
        }
        if (hint.guidance) {
          const g = hint.guidance;
          const editing = rewrite?.key === key;
          const content = editing ? rewrite.value.trim() : hint.insert;
          const pending = checking === key;
          const valid = () => current.current?.key === key && current.current.inputActions === inputActions &&
            !composingNow.current && !guidanceBusy.current;
          const respond = async (action, stillValid = () => true) => {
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
            if (action === 'dismiss' || !valid() || !stillValid() || alive.text !== current.current.text) return;
            if (!verified) { hide(); return; }
            const caret = capture(inputActions, text, revision);
            if (!caret || caret.start !== span.start || !content || text.length + content.length > MAX_TEXT) return;
            try {
              if (inputActions.insertText(content, caret) === true) {
                if (surface) acknowledge({ sessionId, cwd, revision, text: text + content });
                event('inserted'); hide();
              }
            } catch { /* Host changed selection or editor state during verification. */ }
          };
          if (surface && caret && !['divergence', 'correction'].includes(g.kind)) {
            return motion(content, (_, valid) => respond('verify', valid), () => respond('dismiss'),
              progress || hint.label, false, hint.state === 'preparing');
          }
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

        const accept = async (items = [], alternate, piece, stillValid = () => true) => {
          if (hint.preview) return;
          const id = alternate ? alternate.id : hint.id;
          const phrase = alternate ? alternate.description : hint.insert;
          const record = name => { if (!hint.local) postSuggestionEvent(sessionId, id, name, data?.director?.revision); };
          const valid = () => {
            const live = current.current;
            return live && live.key === key && live.text === text && live.inputActions === inputActions &&
              !composingNow.current && stillValid() && !(hint.until && hint.until <= Date.now());
          };
          if (!valid()) return;
          if (hint.receipt) {
            const checked = await reportPrompt('check');
            if (!valid()) return;
            if (!checked) { skipPrompt(turnKey); hide(); return; }
          }
          if (hint.grounded) {
            // Recheck identity, permissions and categories even on a partial
            // acceptance. No script command ever becomes an insertion.
            try {
              const query=new URLSearchParams({sessionId,draftInstance:instanceId,draftRevision:String(revision)});
              const res=await fetch('/api/speculative/next-intents?'+query,{credentials:'same-origin'});
              const fresh=res.ok && await res.json();
              const d=fresh?.draftPreview;
              const proposal=contextualCompletion(text,outlook(text,exchange,d),exchange);
              if(!valid() || fresh.sessionId!==sessionId || d?.instanceId!==instanceId || d.revision!==revision ||
                 fresh.director?.quiet || fresh.director?.manual || fresh.director?.canvasOnly ||
                 !proposal?.grounded || proposal.insert!==phrase) {
                if(valid())hide();
                return;
              }
            } catch {return;}
          }
          if (hint.kind==='resume') {
            try {
              const res=await fetch('/api/speculative/canvas?sessionId='+encodeURIComponent(sessionId),{credentials:'same-origin'});
              const data=res.ok && await res.json();
              const fresh=returnPlan(data.longMemory);
              if (!valid() || data.sessionId!==sessionId || fresh?.revision!==hint.label || fresh.insert!==phrase) {
                if(valid()) hide();
                return;
              }
            } catch { return; }
          }
          if ((hint.packet || hint.impact || hint.id || hint.kind === 'followup') && data?.director?.revision) {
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
                  (id && !fresh.predictions?.some(p => p.id === id && p.description === text + phrase && (!p.expiresAt || p.expiresAt > Date.now()))) ||
                  (hint.impact && (fresh.director.manual || fresh.draftPreview.impact?.revision !== hint.impact ||
                    fresh.draftPreview.impact.text !== text + phrase || !(fresh.draftPreview.impact.expiresAt > Date.now()))) ||
                  (hint.packet && (fresh.director.manual || fresh.director.canvasOnly ||
                    fresh.draftPreview.handoff?.revision !== hint.label ||
                    fresh.draftPreview.handoff.expiresAt <= Date.now() ||
                    fresh.draftPreview.handoff.draft[hint.zh ? 'zh' : 'en'] !== phrase)) ||
                  (!hint.packet && !hint.impact && !hint.id && (fresh.director.manual || fresh.predictions?.some(p => p.source?.includes('session-transition'))))) {
                hide(); return;
              }
            } catch { return; }
          }
          const prompt = piece || (items.length ? [phrase, ...items.map(item => '• ' + item)].join('\n') : phrase);
          record('clicked');
          const caret = surface && !items.length ? motionSpan(surface, inputActions, text, revision) : capture(inputActions, text, revision);
          let ok = false;
          if (caret && caret.start === span.start && text.length + prompt.length <= MAX_TEXT) {
            try { ok = inputActions.insertText(prompt, span) === true; } catch { /* stale or locked */ }
          }
          hide();
          if (!ok) { record('failed'); return; }
          if (hint.receipt) reportPrompt('accepted');
          if(surface)acceptedInk(surface.node,span.start,prompt);
          const result = text.slice(0, span.start) + prompt + text.slice(span.end);
          if (surface) {
            const rest = piece && phrase.slice(piece.length);
            resume.current = rest ? { sessionId, cwd, turn: turnKey, pos: span.start + piece.length, rest,
              text: result, rev: revision, until: Math.min(hint.until || Infinity, Date.now() + 15000) } : null;
            const plan = !rest && !hint.packet && !hint.state && motionPlan(hint, data, text, exchange);
            acknowledge({ sessionId, cwd, revision, text: result, partial: !!rest, plan });
          }
          insertion.current = { sessionId, revision, id, base: text, result };
          record('inserted');
        };
        const dismiss = () => { if (current.current?.key === key) { event('dismissed'); hide(); } };
        const inlinePrompt = () => {
          if (!surface || !caret || !actionable || checklist.length || privateText(hint.insert)) return null;
          const partial = !hint.preview && !hint.grounded && !hint.packet && !hint.impact && !hint.id && caret.start === text.length &&
            firstSegment(hint.insert) !== hint.insert;
          const state = hint.preview ? tr('下一句预测中', 'Predicting your next message') : justAccepted ? tr('已插入一段', 'Inserted a phrase') : progress ||
            (text ? tr('预测已就绪', 'Prediction ready') : tr('下一步已就绪', 'Next step ready'));
          return motion(hint.insert, (piece, valid) => accept([], null, piece, valid), dismiss,
            state + (partial ? tr('  ·  → 插入一段', '  ·  → Insert part') : ''),
            partial, hint.state === 'preparing');
        };
        const ghostInput = inlinePrompt();
        if (ghostInput && !hint.paired) return ghostInput;
        if (inline && hint.kind === 'handoff') {
          content = h(Handoff, { key, packet: hint.packet, zh: hint.zh, insert: () => accept(), dismiss });
          return null;
        }
        if (inline && hint.kind === 'workspace') {
          const insert = async value => {
            const valid = () => current.current?.key === key && current.current.inputActions === inputActions &&
              editors.get(sessionId)?.current?.canvasIdle && !composingNow.current && !!value.trim() && value.length <= MAX_TEXT;
            if (!valid()) return false;
            try {
              if (data?.director?.revision) {
                const query = new URLSearchParams({ sessionId, draftInstance: instanceId, draftRevision: String(revision) });
                const response = await fetch('/api/speculative/next-intents?' + query, { credentials: 'same-origin' });
                const fresh = response.ok && await response.json();
                if (!valid() || fresh?.sessionId !== sessionId || fresh.director?.revision !== data.director.revision ||
                    fresh.director.quiet || fresh.director.manual || fresh.director.canvasOnly ||
                    fresh.draftPreview?.revision !== revision || fresh.draftPreview?.instanceId !== instanceId) return false;
              }
              const caret = capture(inputActions, '', revision);
              if (!caret || inputActions.insertText(value, caret) !== true) return false;
              hide();
              return true;
            } catch { return false; }
          };
          content = h(Workspace, { key: turnKey, spec: hint.workspace, automatic: !!surface && !hint.workspace.fallback, insert, dismiss });
          return ghostInput;
        }
        if (inline && hint.kind === 'lab') {
          content = h(InteractiveLab, { key: turnKey, spec: hint.spec, dismiss });
          return ghostInput;
        }
        if (inline && actionable && (next || hint.kind === 'followup')) {
          const items = checklist;
          const single = !data?.director?.manual && data?.predictions?.some(p => p.id === hint.id && p.type === 'prioritize-feedback')
            && data.predictions.find(p => p.type === 'trace-feedback' && p.id && p.confidence >= .6 &&
              p.description && (!p.expiresAt || p.expiresAt > Date.now()));
          const continuation = h(Continuation, { key: JSON.stringify([sessionId, turnKey, revision, hint.id, items]), hint, items, single, insert: accept, dismiss,
            zh: /[\u3400-\u9fff]/.test(exchange.request), feedback });
          if (surface && items.length) {
            const ghost = caret && motion(hint.insert, (piece, valid) => accept([], null, piece, valid), dismiss,
              progress || tr('下一步已就绪', 'Next step ready'));
            content = h('details', { key: turnKey }, h('summary', { style: { cursor: 'pointer', fontSize: 13 } },
              tr('附上回答中的要点', 'Include points from the answer'), ' · ', String(items.length)), continuation);
            return ghost || null;
          }
          content = continuation;
          return null;
        }
        const labels = {
          echo: tr('我的理解', 'My reading'), followup: tr('可以追问', 'Follow-up'),
          next: tr('建议', 'Suggestion'), refine: tr('表达建议', 'Refine'), completion: tr('补全', 'Complete'),
          question: tr('待确认', 'Clarify'), attachment: tr('附件建议', 'Attachment'),
          intent: tr('我的理解', 'My reading'), change: tr('目标变化', 'Changed'), status: '',
        };
        const title = placeholder ? tr('填入下方建议', 'Insert suggestion below') : hint.label;
        return h('div', { className: 'dsh-predict', 'data-kind': hint.kind, role: 'group', 'aria-label': tr('输入建议', 'Input suggestion'),
          onFocusCapture: e => {
            if (e.currentTarget.contains(e.relatedTarget)) return;
            const element = e.relatedTarget;
            returnFocus.current = element?.isContentEditable && element.hasAttribute('data-composer-input')
              ? { element, sessionId } : null;
          } },
          h('style', null, hintCSS),
          h('i', { className: 'line ' + (hint.state || 'proposed'), 'aria-hidden': true },
            cue(hint.state === 'ready' ? 'check' : hint.state === 'preparing' ? 'file' : 'branch', 17)),
          h('span', { role: 'status', 'aria-live': 'polite', 'aria-atomic': true, className: progress ? '' : 'category' },
            progress || (placeholder ? '' : labels[hint.kind])),
          actionable ? h('button', { type: 'button', className: 'body', onMouseDown: e => e.preventDefault(),
            'data-prefix': hint.kind === 'completion' ? Array.from(text.split('\n').at(-1)).slice(-10).join('') : undefined,
            'aria-label': tr('插入 ', 'Insert ') + hint.insert, onClick: () => accept() }, title, cue('insert', 15))
            : hint.details?.length ? h('details', { className: 'body' }, h('summary', null, title),
              hint.details.filter(d => d !== title).map(d => h('div', { key: d }, d)))
            : h('span', { className: 'body' }, title,
              hint.tool ? h('span', { className: 'forecast' }, tr('工具预测 · ', 'Tool forecast · ') + hint.tool) : null),
          hint.note ? h('details', { className: 'aside', key },
            h('summary', null, tr('换个角度 · ', 'Explore · ') + hint.anchor), h('div', null, hint.note)) : null,
          actionable && hint.details?.length ? h('details', { className: 'body' },
            h('summary', null, tr('查看约束', 'Constraints')), hint.details.map(d => h('div', { key: d }, d))) : null,
          h('button', { type: 'button', className: 'dismiss', 'aria-label': tr('关闭建议', 'Dismiss suggestion'),
            onClick: dismiss }, cue('close')));
      }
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
      const [modelPrompt, setModelPrompt] = React.useState(saved.modelPrompt === true);
      const [multi, setMulti] = React.useState(saved.sessionPrompt === true);
      const [host, setHost] = React.useState(saved.hostPrompt === true);
      const sessionPrompt = modelPrompt && multi;
      const hostPrompt = sessionPrompt && host;
      function changeMulti(value) {
        setMulti(value);
        if (!value) setHost(false);
      }
      const network = modelPrompt || (!saved.modelPrompt && saved.allowNetworkPrediction === true);
      const extraModel = modelPrompt || (!saved.modelPrompt && saved.allowExtraModelPrediction === true);
      const [localLearning, setLocalLearning] = React.useState(saved.localLearning !== false);
      const [proactiveHints, setProactiveHints] = React.useState(saved.proactiveHints === true);
      const [dialogueMode, setDialogueMode] = React.useState(saved.dialogueMode ?? 'local');
      const [consent, setConsent] = React.useState(false);
      const requiresConsent = ['collaborate', 'guide'].includes(dialogueMode) && dialogueMode !== saved.dialogueMode;
      const [status, setStatus] = React.useState('');
      const [saving, setSaving] = React.useState(false);
      const current = props && typeof props.settings === 'object' && props.settings !== null ? props.settings : {};
      const config = {
        mode,
        backgroundConcurrency: concurrency,
        allowNetworkPrediction: network,
        allowExtraModelPrediction: extraModel,
        localLearning,
        proactiveHints, dialogueMode, modelPrompt, sessionPrompt, hostPrompt,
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
        if (saving || (requiresConsent && !consent)) return;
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
              proactiveHints, dialogueMode, confirmDialogue: consent, modelPrompt, confirmModelPrompt: modelPrompt, sessionPrompt, confirmSessionPrompt: sessionPrompt, hostPrompt, confirmHostPrompt: hostPrompt,
            }),
          }).then((response) => {
            if (!response.ok) throw new Error('Settings unavailable');
            return response.json();
          }).then(result => {
            for (const notify of controls) notify({ enabled: result.settings.proactiveHints === true, modelPrompt: result.settings.modelPrompt === true, sessionPrompt: result.settings.sessionPrompt === true, dialogueMode: result.settings.dialogueMode });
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
              setStatus(result.cleared ? tr('已清除学习记录', 'Learned preferences cleared') : tr('部分本地记录清除失败，请重试', 'Some records could not be cleared. Retry.'));
            })
            .catch(() => setStatus(tr('清除失败，请重试', 'Clear unavailable')));
        } catch {
          setStatus(tr('清除失败，请重试', 'Clear unavailable'));
        }
      };
      const option = (label, value, limit) => h('button', {
        type: 'button', 'aria-pressed': mode === value,
        onClick: () => { setMode(value); setConcurrency(limit); },
      }, label);
      const toggle = (title, note, checked, change) => h('label', { className: 'spec-row toggle' },
        h('span', null, h('strong', null, title), h('small', null, note)),
        h('input', { type: 'checkbox', role: 'switch', checked, onChange: e => change(e.target.checked) }));
      const modeNote = {
        conservative: tr('仅在输入或执行时准备，关闭空闲预读。', 'No idle preparation. Work starts during input or execution.'),
        balanced: tr('根据最近的复用和关闭记录调整预读与提示。', 'Adapts preparation and hints to recent reuse and dismissals.'),
        aggressive: tr('最多同时准备四项，可能占用更多本机资源。', 'Up to four simultaneous tasks. Uses more local resources.'),
      };
      return h('section', { className: 'dsh-settings', 'aria-label': tr('预测设置', 'Speculative settings') },
        h('style', null, uiBase + `
          .dsh-settings {font-size:14px;line-height:1.55}
          .dsh-settings .spec-row {display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:15px 0;border-top:1px solid var(--line)}
          .dsh-settings .toggle {flex-wrap:nowrap;cursor:pointer}
          .dsh-settings small {display:block;color:var(--sub);font-size:13px;margin-top:3px;line-height:1.55}
          .dsh-settings strong {font-weight:500}
          .dsh-settings .toggle input {appearance:none;flex:none;width:40px;height:24px;border:0;border-radius:16px;background:color-mix(in srgb,var(--text) 30%,transparent);cursor:pointer;margin:2px}
          .dsh-settings .toggle input:before {content:"";display:block;width:18px;height:18px;margin:3px;border-radius:50%;background:white;box-shadow:0 1px 2px #0002}
          .dsh-settings .toggle input:checked {background:#305dca}
          .dsh-settings .toggle input:checked:before {transform:translateX(16px)}
          @media(forced-colors:active){.dsh-settings .toggle input{appearance:auto}.dsh-settings .toggle input:before{display:none}}
          .dsh-settings button,.dsh-settings summary {font:inherit;cursor:pointer;color:inherit;min-height:32px;border-radius:8px;padding:6px 10px;font-size:13px}
          .dsh-settings button {background:transparent;border:1px solid var(--line)}
          .dsh-settings .choices {display:flex;flex-wrap:wrap;background:var(--hover);padding:3px;border-radius:11px}
          .dsh-settings .choices button {flex:1;border:0;color:var(--sub)}
          .dsh-settings button:hover,.dsh-settings summary:hover {background:var(--hover)}
          .dsh-settings button[aria-pressed=true] {background:var(--wash);color:var(--ink);font-weight:600}
          .dsh-settings button.save {background:var(--ink);color:var(--on-ink);padding:8px 20px;border:0}
          .dsh-settings button:disabled {opacity:.6}
          .dsh-settings details {font-size:13px;color:var(--sub);min-width:0}
          .dsh-settings details summary {padding-inline:2px}
          .dsh-settings pre {white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px}
          .dsh-settings .minor {display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:8px 0}
        `),
        toggle(tr('上下文预测与下一步建议', 'Context and next-step suggestions'),
          tr('回答后在空输入框显示下一句建议。Tab 填入草稿，→ 分段，Esc 忽略。不会自动发送。', 'Suggest the next prompt in the empty composer after a reply. Tab inserts, → accepts a phrase, Esc dismisses. Never auto-sends.'),
          proactiveHints, value => { setProactiveHints(value); if (!value) { setModelPrompt(false); changeMulti(false); } }),
        dialogueMode !== 'private' && current.modelPromptAllowed !== false &&
          toggle(tr('用当前会话模型预测下一句', 'Predict with the current chat model'),
            tr('同时开启下一步建议。空输入框会把本轮问题与回答节选发给当前模型，每轮最多额外请求一次，可能计费。不传草稿，不调用工具。', 'Also enables suggestions. With an empty composer, send this turn’s question and answer excerpts to the current model. Up to one extra, potentially billed request per turn. No drafts or tools.'),
            modelPrompt, value => { setModelPrompt(value); if (value) setProactiveHints(true); else changeMulti(false); }),
        modelPrompt && dialogueMode !== 'private' && toggle(
          tr('结合最近几轮，提前预测', 'Predict early with recent turns'),
          tr('允许同一模型额外参考本会话最近 4 轮问答节选和工具成败次数。回答中即可预览，完成后按 Tab 采纳。与单轮共用一次请求额度，输入费用可能增加。', 'Include up to four prior exchanges and tool outcome counts from this session. Preview during the answer and use Tab after verification. Same one-call limit, potentially more input tokens.'),
          sessionPrompt, changeMulti),
        sessionPrompt && dialogueMode !== 'private' && toggle(
          tr('复用主会话请求前缀', 'Reuse the chat request prefix'),
          tr('允许向同一模型再次发送本轮系统提示和工具声明，可能包含项目资料。不会执行工具。输入费用可能增加，缓存命中由服务商决定。', 'Resend system instructions and tool schemas to the same model. May include project data and increase input charges. No tool execution. Cache hits depend on the provider.'),
          hostPrompt, setHost),
        h('div', { className: 'spec-row' }, h('span', null, h('strong', null, tr('双向预测交互', 'Two-way prediction')),
          h('small', null, tr('输入建议控制预览显示。切换模式后从下一轮开始推演。', 'Hints control visibility. New mode applies to previews from the next turn.'))),
          h('select', { 'aria-label': tr('双向预测交互', 'Two-way prediction'), value: dialogueMode,
            style: { font: 'inherit', color: 'inherit', background: 'var(--hover)', border: '1px solid var(--line)', borderRadius: 8, padding: 7 },
            onChange: e => { setDialogueMode(e.target.value); if (e.target.value === 'private') { setModelPrompt(false); changeMulti(false); } setConsent(false); } },
            h('option', { value: 'local' }, tr('本地感知', 'Local context')),
            h('option', { value: 'collaborate' }, tr('实时协作', 'Shared intent')),
            h('option', { value: 'guide' }, tr('主动引导', 'Guided')),
            h('option', { value: 'private' }, tr('私密输入', 'Private input')))),
        h('small', null, dialogueMode === 'private' ? tr('关闭草稿采集和输入预测。', 'Disable draft capture and prediction.')
          : dialogueMode === 'local' ? tr('在本地推演，不向模型传递草稿意图。', 'Keep draft intent local.')
          : tr('后续模型请求可包含未发送草稿的意图类别。主动引导还可调整回答提纲。不会传递原文或增加请求次数，可能产生输入费用。', 'Later model steps can receive intent labels for unsent drafts. Guided mode also suggests an outline. No draft text or extra requests. Input costs may apply.')),
        requiresConsent && toggle(tr('允许传递意图', 'Share intent'), tr('已发送的类别无法撤回。', 'Sent labels cannot be recalled.'), consent, setConsent),
        toggle(tr('从建议反馈中学习', 'Learn from suggestions'),
          tr('按本会话反馈调整推荐。在未来画布中可单独开启工作区长期记忆。', 'Adapt to feedback in this session. Enable long-term workspace memory separately in Future Canvas.'),
          localLearning, setLocalLearning),
        h('div', { className: 'spec-row' },
          h('span', null, h('strong', null, tr('准备模式', 'Preparation mode')), h('small', null, modeNote[mode]),
            h('span',{className:'capacity','aria-hidden':true}, ...[1,2,3,4].map(i=>h('i',{key:i,
              className:i<=Math.min(concurrency, {conservative:1,balanced:2,aggressive:4}[mode])?'live':''})))),
          h('div', { role: 'group', className: 'choices', 'aria-label': tr('准备模式', 'Preparation mode') },
            option(tr('保守', 'Conservative'), 'conservative', 1), option(tr('均衡', 'Balanced'), 'balanced', 2),
            option(tr('积极', 'Aggressive'), 'aggressive', 4))),
        h('details', null, h('summary', null, tr('后台并发与设置详情', 'Concurrency and settings details')),
          h('label', { className: 'spec-row' }, tr('后台并发上限（受模式限制）', 'Concurrency limit (capped by mode)'),
            h('input', { type: 'number', min: 1, max: 8, value: concurrency,
              onChange: e => setConcurrency(Math.max(1, Math.min(8, Number(e.target.value) || 1))) })),
          h('button', { type: 'button', onClick: copy }, tr('复制 JSON', 'Copy JSON')), h('pre', null, json)),
        h('div', { className: 'minor' },
          h('button', { type: 'button', className: 'save', onClick: save, disabled: saving || (requiresConsent && !consent) }, tr('保存设置', 'Save settings')),
          h('small', { role: 'status' }, status)),
        h('details', null, h('summary', null, tr('清除学习记录', 'Clear learned preferences')),
          h('small', null, tr('将清除预测回放、缓存、所有工作区的长期记忆、偏好和保存的流程。原生对话和已下载的 Skill 不受影响。', 'Clears replay, caches, long-term memory, preferences and saved workflows in every workspace. Chats and downloaded Skills stay intact.')),
          h('div', { className: 'minor' }, h('button', { type: 'button', onClick: clearLearning }, tr('确认清除', 'Confirm clear')))));
    }

    function runDistribution(stats) {
      const harness = objectOf(stats.harnessPrediction);
      const feedback = objectOf(stats.nextIntent?.feedback);
      const items = [
        [tr('唯一候选预读','Unique candidate reads'),harness.prepared],
        [tr('唯一候选复用','Unique candidate reuse'),harness.reused],
        [tr('影响检查回退','Impact fallbacks'),harness.impact?.native],
      ];
      const peak = Math.max(1,...items.map(x=>countOf(x[1])));
      return h('div',{className:'dsh-run dsh-continue'},
        h('style',null,uiBase + `
          .dsh-run .run-row{display:grid;grid-template-columns:minmax(7em,28%) 1fr 4em;gap:12px;align-items:center;line-height:2}
          .dsh-run .run-row b{text-align:end;font-variant-numeric:tabular-nums}
          .dsh-run .numeric{height:7px}
          .dsh-run .run-row:last-of-type i{background:var(--sub)}
          .dsh-run footer{display:flex;flex-wrap:wrap;gap:5px 16px;color:var(--sub);margin-top:6px}
          .dsh-run footer strong{color:var(--text)}
        `),
        ...items.map(([name,n])=>h('div',{key:name,className:'run-row'},name,
          h('span',{className:'numeric','aria-hidden':true}, h('i',{style:{width:countOf(n)*100/peak+'%'}})), h('b',null,countOf(n)))),
        h('footer',null,...[['inserted',tr('填入','Inserted')],['edited',tr('改写','Edited')],
          ['submitted',tr('提交','Submitted')],['dismissed',tr('关闭','Dismissed')]].map(([key,name])=>
          h('span',{key},name+' ',h('strong',{key:countOf(feedback[key])},countOf(feedback[key]))))));
    }

    function changesInText(before, after) {
      if (before === after) return null;
      let head = 0, suffix = 0;
      const shared = Math.min(before.length, after.length);
      while (head < shared && before[head] === after[head]) head++;
      while (suffix < shared-head && before[before.length-1-suffix] === after[after.length-1-suffix]) suffix++;
      const end = head + Math.max(1, after.length-head-suffix);
      const size = Math.max(after.length, 1);
      return h('span',{className:'numeric','aria-hidden':true},h('i',{style:{
        marginInlineStart: Math.min(99,head*100/size)+'%', width:Math.max(1,Math.min(100,(end-head)*100/size))+'%' }}));
    }

    function resultScale(item) {
      if (!['share','spread','total'].includes(item.key)) return null;
      const shares = item.key === 'share' && Array.from(item.value.matchAll(/(\d+(?:\.\d+)?)%/g),match=>Number(match[1]));
      if (shares && shares.length && Math.abs(shares.reduce((a,b)=>a+b,0)-100)<.01) {
        return h('div',{className:'dsh-measure shares','aria-hidden':true},...shares.map((percent,i)=>
          h('i',{key:i,style:{width:percent+'%',opacity:1-i*.09}})));
      }
      return h('div',{className:'dsh-measure difference','aria-hidden':true});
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
          stats.dashboardSettings?.modelPrompt ? tr(' · 当前会话模型预测已开启', ' · Current chat model predictions on')
          : stats.settings?.extraModelCallsPerTurn === 0 && stats.settings?.networkPrediction === false
            ? tr(' · 本地预测，不额外调用模型', ' · Local predictions, no extra model calls')
            : tr(' · 请在诊断中核对网络与模型配置', ' · Check network and model settings in diagnostics')),
        h('h2', { style: { margin: 0, fontSize: '15px' } }, tr('输入与隐私', 'Personalization settings')),
        h(PluginSettings, { key: 'plugin-settings', settings: objectOf(stats.settings), savedSettings: objectOf(stats.dashboardSettings) }),
        h('h2', { style: { margin: 0, fontSize: '15px' } }, tr('本次运行', 'Work overview')),
        runDistribution(stats),
        stats.dashboardSettings?.sessionPrompt && stats.modelPrompts && h('div', {
          style:{ fontSize:'13px', lineHeight:1.7, color:COLORS.muted, fontVariantNumeric:'tabular-nums' }
        }, [
          [tr('节流跳过','Throttled'), stats.modelPrompts.throttled??0],
          [tr('精简请求','Compacted'), stats.modelPrompts.compacted??0],
          [tr('提前预测','Early calls'), stats.modelPrompts.early],
          [tr('已撤回','Withdrawn'), stats.modelPrompts.invalidated],
          [tr('已采纳','Accepted'), stats.modelPrompts.accepted],
          [tr('改写后发送','Edited'), stats.modelPrompts.edited],
          [tr('已忽略','Ignored'), stats.modelPrompts.ignored + stats.modelPrompts.dismissed],
          ...(stats.dashboardSettings.hostPrompt ? [
            [tr('沿用前缀','Host prefix'), stats.modelPrompts.hostRequests],
            [tr('回退精简','Compact fallbacks'), stats.modelPrompts.hostFallbacks],
            [tr('前缀请求缓存读取','Cache reads on prefix requests'), stats.modelPrompts.hostCacheReadTokens == null ? '—' : stats.modelPrompts.hostCacheReadTokens+' tok'],
          ] : []),
          [tr('缓存读取','Cache reads'), stats.modelPrompts.cacheReadTokens == null ? '—' : stats.modelPrompts.cacheReadTokens+' tok'],
        ].map(([k,v]) => k+' '+v).join('  ·  ')),
        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,130px),1fr))', gap: '12px' } },
          [cards[0], cards[1], metricCard(tr('额外预测调用', 'Extra prediction calls'), stats.cost?.predictionCalls ?? '—', 'calls')]),
        h('details', { style: { borderTop: '1px solid ' + COLORS.border, minWidth: 0, paddingTop: '12px' } },
          h('summary', { style: { cursor: 'pointer', fontWeight: 600 } }, tr('诊断与详细统计', 'Technical details')),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: '14px', paddingTop: '15px' } },
          h('div', { style: { display: 'flex', flexWrap: 'wrap' } }, [cards[2], cards[3], cards[4], cards[5]]),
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

    // The DSH document toolbar owns the path. Only match a workspace-relative
    // code file already visible in this editor. No disk access or global trail.
    const documentUpdates=new Set();
    function DocumentLens({sessionId,absolutePath}) {
      const [,refresh]=React.useState(0);
      React.useEffect(()=>{
        const changed=id=>{if(id===sessionId)refresh(n=>n+1);};
        documentUpdates.add(changed);
        return ()=>documentUpdates.delete(changed);
      },[sessionId]);
      const source=editors.get(sessionId)?.current;
      const [opened,show]=React.useState(null);
      React.useEffect(()=>{
        if(!source?.idle || !source.cwd || typeof absolutePath!=='string')return;
        const cwd=source.cwd, base=cwd.replaceAll('\\','/').replace(/\/$/,'')+'/';
        const file=absolutePath.replaceAll('\\','/');
        if(!file.startsWith(base))return;
        const relative=file.slice(base.length);
        if(!/^(?:[\w-]+\/){0,6}[\w.-]+\.(?:[cm]?[jt]sx?|py|rs|go|java)$/.test(relative) ||
           relative.includes('..') || privateText(relative))return;
        const controller=new AbortController();
        const timer=setTimeout(async()=>{
          try{
            const res=await fetch('/api/speculative/document',{method:'POST',headers:{'content-type':'application/json'},
              credentials:'same-origin',signal:controller.signal,body:JSON.stringify({sessionId,cwd,file:relative})});
            const counts=res.ok && await res.json();
            if(!controller.signal.aborted && counts?.lines>0)show({sessionId,absolutePath,counts,revision:source.rev,turn:source.turn});
          }catch{ /* A document preview never blocks editing. */ }
        },320);
        return ()=>{clearTimeout(timer);controller.abort();};
      },[sessionId,absolutePath,source?.idle,source?.cwd,source?.rev,source?.turn]);
      if (!source?.idle || !source.cwd || typeof absolutePath!=='string')return null;
      const base=source.cwd.replaceAll('\\','/').replace(/\/$/,'')+'/';
      const path=absolutePath.replaceAll('\\','/');
      if(!path.startsWith(base))return null;
      const target=path.slice(base.length);
      if(!/^(?:[\w-]+\/){0,6}[\w.-]+\.(?:[cm]?[jt]sx?|py|rs|go|java|vue|css|html|cpp|cs|rb)$/i.test(target) ||
         target.includes('..') || privateText(target)) return null;
      const tests=source.paths?.source.includes(target) ? source.paths.tests : [];
      const read=opened?.absolutePath===absolutePath && opened.sessionId===sessionId && opened.turn===source.turn &&
        opened.revision===source.rev && opened.counts;
      const related=tests.length>0;
      const prompt=tr('核对 '+target+' 的定义、引用和'+(related?tests.slice(0,2).join('、'):'相关测试')+'。',
        'Review definitions, references and '+(related?tests.slice(0,2).join(', '):'tests')+' for '+target+'.');
      const fill=()=>{
        const live=editors.get(sessionId)?.current;
        if(!live?.idle || live.cwd!==source.cwd || live.turn!==source.turn || live.rev!==source.rev ||
          live.composing.current || live.actions!==source.actions)return;
        const pos=capture(live.actions,'',live.rev);
        try{ if(pos)live.actions.insertText(prompt,pos); }catch{/* stale editor */}
      };
      return h('button',{type:'button',className:'ph-badge','data-file-prediction':true,title:prompt,
        style:{color:'var(--dsw-alias-state-business-primary,inherit)',display:'inline-flex',alignItems:'center',gap:5,whiteSpace:'nowrap',border:'none',cursor:'pointer',borderRadius:7,padding:'4px 8px',background:'color-mix(in srgb,currentColor 7%,transparent)'},
        onMouseDown:e=>e.preventDefault(),onClick:fill},signatureIcon('team'),read && h('span',{'data-symbols':read.definitions},
          tr('已读 '+read.lines+' 行 · 定义 '+read.definitions+' · 导入 '+read.imports,
             'Read '+read.lines+' lines · '+read.definitions+' declarations · '+read.imports+' imports')),related?tr('关联测试 '+tests.length,tests.length+' related tests'):tr('检查引用','Check references'));
    }

    // The optional rc.5 runtime mounts these views in the host React trees.
    // Only a closed vocabulary of capabilities may survive a page change.
    const hostKey=Symbol.for('dsh.predict.v5');
    const hostListeners=new Set();
    const hostViews=new Map();
    let catalog, catalogTimer;
    const capabilities=[
      ['表格分析','Spreadsheet analysis',/表格|销售|销量|excel|xlsx|spreadsheet/i,/spreadsheet|excel|xlsx|office|sheet|表格/i],
      ['文档整理','Documents',/文档|报告|写作|pdf|docx/i,/pdf|word|document|office|docx|文档/i],
      ['网页调研','Web research',/调研|检索|网页|搜索|search|browser/i,/browser|web|search|research|网页|搜索/i],
      ['回归检查','Regression checks',/用例|测试|回归|排查|test|debug/i,/test|review|debug|code|terminal|测试/i],
      ['发布复核','Release review',/发布|版本|release|github/i,/git|release|review|code/i],
      ['定期汇总','Periodic summary',/总结|汇总|日报|自动化|每天|每周|schedule/i,/report|summary|schedule|automation/i],
    ];
    function classify(value){
      if(!value || value.length>1800 || privateText(value) || /不要|禁止|无需|取消|do not|never /i.test(value))return;
      return capabilities.find(c=>c[2].test(value));
    }
    function rankCatalog(kind,rows,sessionId){
      const entry=catalog;
      if(!entry || entry.until<=Date.now() || (kind==='skills' && entry.sessionId!==sessionId) ||
        !Array.isArray(rows) || rows.length>1000)return rows;
      const first=[],rest=[],selected=[];
      for(const row of rows){
        const name=typeof row?.name==='string'?row.name.slice(0,180):'';
        (kind==='skills' && entry.activeSkill===name ? selected : entry.category?.[3].test(name)?first:rest).push(row);
      }
      return first.length || selected.length ? [...selected,...first,...rest]:rows;
    }
    function notifyHost(){for(const update of hostListeners)update();}
    function resetCatalog(){
      clearTimeout(catalogTimer);
      catalog=undefined;
    }
    function publishHost(owner,model){
      if(!model){hostViews.delete(owner);if(catalog?.sessionId===owner)resetCatalog();notifyHost();return;}
      hostViews.set(owner,model);
      resetCatalog();
      if(model.category || model.activeSkill){
        catalog={sessionId:model.sessionId,category:model.category,activeSkill:model.activeSkill,until:Date.now()+60000};
        catalogTimer=setTimeout(()=>{resetCatalog();notifyHost();},60000);
        catalogTimer.unref?.();
      }
      notifyHost();
    }
    const hostStyle=`
      .sp-native{--ink:var(--dsw-alias-state-business-primary,#3374de);color:inherit;min-width:0;
        text-align:start;font:inherit;line-height:1.55;font-size:13px;margin:10px 0;position:relative}
      .sp-native:not([data-native=answer]){padding:12px 16px;border-radius:14px;
        background:linear-gradient(108deg,color-mix(in srgb,var(--ink) 9%,transparent),transparent);
        border:1px solid color-mix(in srgb,var(--ink) 17%,transparent)}
      .sp-native strong{font-weight:550}.sp-native small{font:inherit;font-size:12px;opacity:.72}
      .sp-native .sp-stops{display:flex;gap:8px;align-items:center;flex-wrap:wrap;overflow-wrap:anywhere}
      .sp-native .sp-stops i{height:1px;width:20px;background:currentColor;opacity:.28}
      .sp-native button{background:none;color:var(--ink);border:0;padding:5px 0;cursor:pointer;font:inherit}
      .sp-native .ph-outline>div[data-filled=true]{opacity:.75}
      .sp-native .ph-outline{border-left:1px dashed color-mix(in srgb,var(--ink) 48%,transparent);padding-inline-start:12px}
      .sp-native[data-native=home]{max-width:540px;margin:0 auto 14px;display:flex;align-items:center;gap:14px;flex-wrap:wrap}.sp-native[data-native=plugins]{margin:10px 16px 0}.sp-native[data-native=answer] .ds-live{background:none;border:0;padding:0;margin:4px 0}.sp-native[data-native=answer] .ds-live>small{display:none}
      @media(prefers-reduced-motion:no-preference){
        @keyframes sp-enter{from{opacity:0;transform:translateY(4px)}}
        .sp-native{animation:sp-enter .24s ease-out}
        [data-streaming]:has(.sp-native) :is(h2,h3,li,tr){animation:sp-enter .18s ease-out}
      }`;
    function HostView({kind,sessionId,turn,start,packages}){
      const model=React.useSyncExternalStore(listener=>{hostListeners.add(listener);return ()=>hostListeners.delete(listener);},
        ()=>sessionId?hostViews.get(sessionId):catalog);
      const home=kind==='home' && model?.resume && model.homeSeat;
      React.useEffect(()=>{if(home){home(true);return ()=>home(false);}},[home]);
      const actual=kind==='answer' && model?.preview && model.turn===turn ? model.key:null;
      React.useEffect(()=>{
        if(!actual)return;
        model.locate(actual);
        return ()=>model.locate(prev=>prev===actual?null:prev);
      },[actual]);
      if(!model)return null;
      const stops=items=>h('div',{className:'sp-stops'},...items.flatMap((s,i)=>[
        i>0 && h('i',{key:'line'+i}),h('span',{key:i},s)]));
      let body;
      if(kind==='answer'){
        if(!Number.isInteger(turn)||model.turn!==turn || !model.preview)return null;
        body=model.preview;
      }else if(kind==='home'){
        if(!model.resume)return null;
        body=h(React.Fragment,null,h('strong',null,model.resume.title),stops(model.resume.items));
      }else{
        if(!model.category || model.until<=Date.now())return null;
        const [zh,en,,matches]=model.category;
        const title=tr(zh,en);
        if(kind==='schedule'){
          const plan=tr('请为「'+zh+'」拟定周期任务。先确认范围、时间和通知方式，等待我的明确确认后再创建。',
            'Plan a recurring '+en+' task. Ask about scope, timing and notifications. Wait for explicit confirmation before creation.');
          body=h(React.Fragment,null,h('strong',null,tr('从最近任务继续 · ','From the last task · '),title),
            stops([tr('核对范围','Scope'),tr('确定周期','Timing'),tr('确认后创建','Confirm')]),
            h('button',{type:'button',onClick:()=>{if(catalog===model && model.until>Date.now())start(plan);}},
              tr('在新会话中核对计划','Review in a new chat')));
        }else{
          const choices=packages?.filter(p=>typeof p.name==='string'&&matches.test(p.name)).slice(0,3);
          body=h(React.Fragment,null,h('strong',null,tr('最近任务 · ','Last task · '),title),
            choices?.length?stops(choices.map(p=>p.name)):h('small',null,tr('  ·  当前目录未发现名称匹配，请核对来源与权限。','  ·  No name match. Check origin and permissions.')));
        }
      }
      return h('section',{className:'sp-native','data-native':kind,'data-scene':kind==='home'?'resume':undefined},
        h('style',null,hostStyle+(kind==='answer'?sceneCSS:'')),body);
    }
    const hostBridge=Object.freeze({
      mount(kind,props){return h(HostView,{...props,kind});},
      hint(sessionId,name){
        return catalog?.sessionId===sessionId && catalog.until>Date.now() && typeof name==='string' && (catalog.activeSkill===name || catalog.category?.[3].test(name))
          ?tr('当前任务 · ','Current task · '):'';
      },
      rank(kind,rows,id){try{return rankCatalog(kind,rows,id);}catch{return rows;}}
    });
    function enableBridge(){
      if(!React.useSyncExternalStore || globalThis[hostKey])return;
      globalThis[hostKey]=hostBridge;
      return ()=>{
        if(globalThis[hostKey]===hostBridge)delete globalThis[hostKey];
        hostViews.clear();resetCatalog();notifyHost();
      };
    }

    // A repeatable suffix is valid only in the current visible session.
    function priorCompletion(text,pos,chat){
      if(pos!==text.length || pos<4 || pos>160 || privateText(text) || /[\r\n\x60/]|取消|不必|不要|禁止|仅限|只需/.test(text))return;
      const nodes=chat?.legacy?.nodes;
      if(!Array.isArray(nodes))return;
      const options=new Map();
      for(const node of nodes.slice(-64).reverse()){
        if(node.kind!=='user'||node.source?.kind!=='user'||node.time<instanceStartedAt||
          !Number.isFinite(node.time)||node.content?.length!==1||node.content[0]?.type!=='text')continue;
        const value=node.content[0].text;
        if(typeof value!=='string'||value.length>220 || !value.startsWith(text)||value===text||privateText(value)||
          /[\r\n\x60@#/:\\]|发布|发送|安装|删除|合并|授权|转账|执行|付款|密钥|账号|密码|\d{5}|delete|push|send|publish|merge|install|approve|deploy|pay\b/i.test(value))continue;
        const rest=value.slice(pos);
        if(rest.length<=90)options.set(rest,(options.get(rest)||0)+1);
      }
      const ranked=[...options].sort((a,b)=>b[1]-a[1]);
      if(!ranked.length || ranked[0][1]<2)return;
      const insert=ranked[0][0];
      return {kind:'completion',label:insert,insert,local:true,learned:true,
        alternative:ranked[1]?.[1]>=2?ranked[1][0]:undefined};
    }

    function registerSlots(ctx) {
      slots = ctx.slots;
      try { registerCanvas(ctx); } catch { /* Optional right sidebar. */ }
      ctx.slots.inject('conversation.input.dock', () =>
        ctx.slots.register(
          {
            name: 'conversation.input.dock',
            id: 'dsh-speculative-predictive',
            order: 20,
          },
          React.useLayoutEffect && globalThis.document?.createElement ? MotionDock : SpeculativeStatus,
        ),
      );
      try {
        ctx.slots.inject('conversation.chat.turnTail', () =>
          ctx.slots.register({ name: 'conversation.chat.turnTail', id: 'dsh-speculative-next', order: 80 }, AnswerTail));
      } catch { /* The input dock remains the fallback. */ }
      // Optional child slot contributed by the native Quote plugin.
      try {
        ctx.slots.inject('conversation.chat.selection-actions', () =>
          ctx.slots.register({ name: 'conversation.chat.selection-actions', id: 'dsh-speculative-example', order: 80 }, ExplainSelection));
      } catch { /* Quote is optional. Keep the composer and dashboard available. */ }
      try {
        ctx.slots.inject('sidebar.session.row.trailing',()=>ctx.slots.register({
          name:'sidebar.session.row.trailing',id:'dsh-speculative-resume',order:85},SessionMark));
      } catch { /* Workspace list is optional. */ }
      try {
        const name='sidebar.right.tab.document.actions';
        ctx.slots.inject(name,()=>ctx.slots.register({name,id:'dsh-speculative-file',order:85},DocumentLens));
      } catch { /* The document preview is optional. */ }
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
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        // DSH can still load the client bundle when the server plugin is disabled.
        // Probe once before mounting any composer observers, tabs or polling loops.
        if (!ctx.effect) return registerSlots(ctx);
        ctx.effect(() => {
          let disposed = false;
          let timer;
          let pending, detach;
          async function probe(attempt = 0) {
            pending = new AbortController();
            const timeout = setTimeout(() => pending.abort(), 5000);
            try {
              const response = await fetch(STATS_ROUTE, {
                credentials: 'same-origin', headers: { accept: 'application/json' }, signal: pending.signal,
              });
              if (response.status === 404) return;
              if (!response.ok) throw new Error('Stats unavailable');
              const stats = await response.json();
              if (stats?.settings?.enabled !== true) return;
            } catch {
              if (!disposed && attempt < 2) timer = setTimeout(() => probe(attempt + 1), 1000);
              return;
            } finally {
              clearTimeout(timeout);
            }
            if (!disposed) { detach=enableBridge();registerSlots(ctx); }
          }
          void probe();
          return () => {
            disposed = true;
            clearTimeout(timer);
            pending.abort();detach?.();
          };
        }, 'dsh-speculative:availability');
      },
    };
  },
});
