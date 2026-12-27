import test from 'node:test';
import assert from 'node:assert/strict';

let captured;
globalThis.window = {
  __ModuleLoader__: {
    load(spec) {
      captured = spec;
    }
  }
};
await import('../client.js');

test('Web activates slots only for a live enabled backend and ignores late probes after disposal', async t => {
  const calls = [];
  let respond;
  t.mock.method(globalThis, 'fetch', (path, options) => {
    calls.push({ path, options });
    return new Promise(resolve => { respond = resolve; });
  });
  for (const mode of ['missing', 'disabled', 'disposed', 'enabled']) {
    const slots = [];
    let dispose;
    const mod = captured.factory(() => ({}));
    mod.apply({
      effect(start) { dispose = start(); },
      inject() { slots.push('canvas'); },
      slots: { inject(name) { slots.push(name); } },
    });
    assert.deepEqual(slots, []);
    assert.equal(calls.at(-1).path, '/api/speculative/stats');
    if (mode === 'disposed') {
      dispose();
      assert.equal(calls.at(-1).options.signal.aborted, true);
    }
    respond(mode === 'missing' ? new Response(null, { status: 404 })
      : Response.json({ settings: { enabled: mode !== 'disabled' } }));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(slots.length, mode === 'enabled' ? 7 : 0);
    dispose();
  }
  assert.equal(calls.length, 4);
});

test('client module uses one input dock for both drafts and suggestions', () => {
  assert.equal(captured.id, '@local/dsh-speculative');
  const fakeReact = {
    createElement: () => null,
    useRef: (value) => ({ current: value }),
    useEffect: () => {}
  };
  const mod = captured.factory((name) => {
    assert.equal(name, 'react');
    return fakeReact;
  });
  assert.deepEqual(mod.inject, ['slots']);

  const injectedSlots = [];
  const registrations = [];
  const ctx = {
    slots: {
      inject(name, callback) {
        injectedSlots.push(name);
        return callback();
      },
      register(options, component) {
        registrations.push({ options, component });
        return () => {};
      }
    }
  };
  mod.apply(ctx);

  assert.deepEqual(injectedSlots, [
    'conversation.input.dock',
    'conversation.chat.turnTail',
    'conversation.chat.selection-actions',
    'sidebar.session.row.trailing',
    'sidebar.right.tab.document.actions',
    'plugins.tab',
  ]);
  assert.equal(registrations.length, 6);

  const status = registrations.find(({ options }) => options.id === 'dsh-speculative-predictive');
  assert.ok(status);
  assert.equal(status.options.name, 'conversation.input.dock');
  assert.equal(status.options.order, 20);
  assert.equal(typeof status.component, 'function');

  const dashboard = registrations.find(({ options }) => options.id === 'dsh-speculative-dashboard');
  assert.ok(dashboard);
  assert.equal(dashboard.options.name, 'plugins.tab');
  assert.equal(dashboard.options.order, 100);
  assert.equal(dashboard.options.label, 'Speculative');
  assert.equal(typeof dashboard.component, 'function');
});

test('status and dashboard components render aggregate stats with a stub React', () => {
  const sample = {
    version: '0.9.0-dev',
    features: { draftEnabled: true, prefetchEnabled: true, sequenceEnabled: false },
    reuse: { entries: 2, lookups: 3, exactHits: 1, rangeHits: 1, misses: 1, stores: 2, staleDrops: 0 },
    gitReuse: { entries: 1, lookups: 0, exactHits: 1, rangeHits: 0, misses: 0, stores: 1, staleDrops: 0 },
    draft: { sessions: 1 },
    history: { sessions: 2 },
    sequence: { sessions: 0 },
    prefetch: { scheduled: 2, stored: 1, skipped: 1, filtered: 0, stale: 0, failed: 0, cancelled: 0, error: 0, active: 0 },
    sequencePrefetch: null,
    streamPrefetch: null,
    gitPrefetch: { scheduled: 1, ok: 1, failed: 0, skipped: 0, cancelled: 0, stale: 0, error: 0, active: 0 },
    feedback: { rule: { stored: 2, hits: 2, score: 0.75, weight: 1.25 } },
    performance: { trackedSavedMs: 12.5 },
    scheduler: { totalDurationMs: 981 },
  };
  const fakeReact = {
    createElement(type, props, ...children) {
      return { type, props, children: children.flat(Infinity) };
    },
    useState: () => [sample, () => {}],
    useEffect: () => {},
    useRef: (value) => ({ current: value }),
  };
  const mod = captured.factory(() => fakeReact);
  const registrations = [];
  mod.apply({
    slots: {
      inject(name, callback) {
        return callback();
      },
      register(options, component) {
        registrations.push({ options, component });
        return () => {};
      },
    },
  });
  const textOf = (node) => {
    if (node === null || node === undefined || node === false) return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(textOf).join(' ');
    return textOf(node.children);
  };

  const status = registrations.find(({ options }) => options.id === 'dsh-speculative-predictive');
  assert.equal(status.component(), null, 'status/next-steps area stays hidden with no active suggestions');

  const dashboard = registrations.find(({ options }) => options.id === 'dsh-speculative-dashboard');
  const page = dashboard.component();
  const settings = page.children.find(c => c?.props?.savedSettings);
  const states = [];
  let cursor = 0;
  fakeReact.useState = initial => {
    const cell = states[cursor++] ??= { value: initial };
    return [cell.value, value => { cell.value = value; }];
  };
  const renderSettings = () => {
    cursor = 0;
    return settings.type(settings.props);
  };
  const controls = renderSettings();
  assert.deepEqual(elements(controls, 'input').filter(i => i.props.role === 'switch').map(i => i.props.checked), [false, false, true]);
  const switches = view => elements(view, 'input').filter(i => i.props.role === 'switch');
  switches(controls)[1].props.onChange({ target: { checked: true } });
  assert.deepEqual(switches(renderSettings()).map(i => i.props.checked), [true, true, false, true]);
  switches(renderSettings())[2].props.onChange({ target: {checked:true} });
  assert.deepEqual(switches(renderSettings()).map(i => i.props.checked), [true, true, true, false, true]);
  switches(renderSettings())[3].props.onChange({ target: {checked:true} });
  assert.deepEqual(switches(renderSettings()).map(i=>i.props.checked),[true,true,true,true,true]);
  switches(renderSettings())[2].props.onChange({ target: {checked:false} });
  switches(renderSettings())[2].props.onChange({ target: {checked:true} });
  assert.equal(switches(renderSettings())[3].props.checked,false);
  switches(controls)[0].props.onChange({ target: { checked: false } });
  assert.deepEqual(switches(renderSettings()).map(i => i.props.checked), [false, false, true]);
  assert.equal(guideButton(controls, 'Balanced').props['aria-pressed'], true);
  guideButton(controls, 'Conservative').props.onClick();
  const updated = renderSettings();
  assert.equal(guideButton(updated, 'Conservative').props['aria-pressed'], true);
  assert.equal(elements(updated, 'input').find(i => i.props.type === 'number').props.value, 1);
  const modePicker = elements(controls, 'select')[0];
  assert.equal(modePicker.props.value, 'local');
  modePicker.props.onChange({ target: { value: 'guide' } });
  const shared = renderSettings();
  assert.equal(guideButton(shared, 'Save settings').props.disabled, true);
  switches(shared)[2].props.onChange({ target: { checked: true } });
  assert.equal(guideButton(renderSettings(), 'Save settings').props.disabled, false);
  const privacy = elements(controls, 'details').find(d => guideButton(d, 'Confirm clear'));
  assert.ok(privacy && !privacy.props?.open);
  assert.match(textOf(privacy), /saved workflows in every workspace/);
  assert.match(textOf(page), /Extra prediction calls/);
  const diagnostics = page.children.find(c => c?.type === 'details');
  assert.equal(diagnostics.props.open, undefined);
  assert.match(textOf(diagnostics), /Download diagnostics/);
  const text = textOf(page);
  assert.doesNotMatch(text, /Extra model tokens/);
  assert.match(text, /Tracked saved ms 12\.500/);
  assert.match(text, /Scheduler work ms 981/);
  for (const expected of ['Speculative acceleration', 'v0.9.0-dev', 'Download diagnostics', 'Work overview', 'Current predictions', 'Next-step predictions', 'Personalization settings', 'Privacy & learning', 'Learned preferences', 'Technical details', 'Reuse caches', 'Prefetch jobs', 'Adaptive feedback', 'Prediction & adaptive control', 'Planning, scheduler & transactions', 'Recent scheduler jobs', 'Recent scheduler duration chart (ms, latest 8)', 'Task details (sanitized)', 'Tracked saved ms', 'Scheduler work ms', 'rule', '1.250']) {
    assert.equal(text.includes(expected), true, `missing ${expected}`);
  }
});

// Run the real hook effects against a deterministic DSH editor and clock.
function composer(t, { enabled = true, placeholder = true } = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  const events = [], posts = [], insertions = [], bindings = new Map(), dockHooks = [], panelHooks = [];
  let hooks = dockHooks, definition;
  let cursor, effects, dirty, tree;
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity) }),
    useRef(value) { return hooks[cursor++] ??= { current: value }; },
    useState(value) {
      const cell = hooks[cursor++] ??= { value };
      return [cell.value, next => {
        const result = typeof next === 'function' ? next(cell.value) : next;
        if (!Object.is(result, cell.value)) { cell.value = result; dirty = true; }
      }];
    },
    useEffect(fn, deps) {
      const i = cursor++, old = hooks[i];
      if (deps && old && deps.every((v, j) => Object.is(v, old.deps[j]))) return;
      effects.push(() => { old?.cleanup?.(); hooks[i] = { deps, cleanup: fn() }; });
    },
  };
  captured.factory(() => react).apply({
    inject(deps, fn) {
      assert.deepEqual(deps, ['sidebarRightTabs']);
      fn({ slots: this.slots, effect: f => f(), sidebarRightTabs: { register(value) { definition = value; } } });
    },
    slots: {
      inject(name, cb) { if (placeholder || !name.endsWith('placeholder')) return cb(); },
      register(options, component) {
        bindings.set(options.name, { options, component });
        return () => bindings.delete(options.name);
      },
    },
  });
  const input = { phase: 'plain', draftRev: 1, draft: '', queue: [], attachmentIds: [], occurrences: [] };
  const session = { running: false };
  const fixture = { definition, guidanceRequests: [], canvasRequests: [], events, posts, insertions, bindings, input, session, enabled, id: 'alpha', data: {} };
  const actions = {
    captureInsertion() {
      const end = fixture.caret ?? input.draft.length;
      return { start: fixture.start ?? end, end, draftRev: fixture.rev ?? input.draftRev };
    },
    insertText(suffix, span) {
      if (fixture.fail) return false;
      insertions.push({ suffix, span });
      input.draft = input.draft.slice(0, span.start) + suffix + input.draft.slice(span.end);
      input.draftRev++;
      return true;
    },
    submit() { assert.fail('automatic submit'); },
    setDraft() { assert.fail('whole-draft replacement'); },
    addAttachments() { assert.fail('automatic upload'); },
  };
  fixture.unmount = () => {
    for (const hook of hooks) hook?.cleanup?.();
    hooks.length = 0;
  };
  fixture.actions = actions;
  const original = globalThis.fetch;
  globalThis.fetch = async (target, options = {}) => {
    const url = new URL(String(target), 'http://test');
    const path = url.pathname.split('/').pop();
    const payload = options.body && JSON.parse(options.body);
    let result;
    if (path === 'stats') result = { dashboardSettings:{localLearning:fixture.learning===true,modelPrompt:!!fixture.generate, sessionPrompt:!!fixture.stream}, nextIntent: { proactiveHints: fixture.enabled, dialogueMode: fixture.dialogueMode ?? 'local' } };
    if (path === 'draft') {
      posts.push(payload);
      result = { ok: true, revision: payload.revision };
    }
    if (path === 'canvas') {
      const sessionId = url.searchParams.get('sessionId');
      fixture.canvasRequests.push({ sessionId, payload, signal: options.signal });
      if (fixture.delayCanvas) await fixture.delayCanvas.promise;
      const base = { status: 'ready', tasks: ['shared'], sources: [], conflicts: [], pull: 'shared' };
      result = { sessionId, memory: fixture.memory, revision: fixture.canvasRevision ?? 'v1', turn: 1, goal: fixture.labGoal || 'Goal', replay: [], ...fixture.timeline, questions: [], materials: [],
        branches: [{ ...base, id: 'a', label: 'Compare options', value: 'positive' },
          { ...base, id: 'b', label: 'Pick one', value: 'unknown' }] };
    }
    if (path === 'guidance') {
      fixture.guidanceRequests.push(payload);
      if (fixture.guidanceWait) await fixture.guidanceWait.promise;
      result = { valid: fixture.guidanceValid !== false };
    }
    if (path === 'model-prompt') {
      if (fixture.stream && !payload.action) return fixture.stream(payload, options.signal);
      result = await fixture.generate(payload, options.signal);
    }
    if (path === 'intent-feedback') events.push(payload.event);
    if (path === 'next-intents') {
      const params = url.searchParams;
      result = { sessionId: params.get('sessionId'), revision: 7, expiresAt: Date.now() + 30000,
        predictions: [], ...fixture.data, draftPreview: { instanceId: params.get('draftInstance'),
          revision: Number(params.get('draftRevision')), ...fixture.preview } };
      if (fixture.delay) await fixture.delay.promise;
    }
    return { ok: true, json: async () => result };
  };
  t.after(() => {
    for (const hook of hooks) hook?.cleanup?.();
    for (const hook of panelHooks) hook?.cleanup?.();
    globalThis.fetch = original;
  });
  fixture.panel = async visible => {
    const child = bindings.get('sidebar.right.pane.tab').component({
      sessionId: fixture.id, useTabInfo: () => ({ tab: { visible } }),
    });
    if (!child) {
      for (const hook of panelHooks) hook?.cleanup?.();
      panelHooks.length = 0;
      return null;
    }
    for (let pass = 0; pass < 6; pass++) {
      cursor = 0; effects = []; dirty = false;
      // The editor can render while the sidebar is waiting on a response.
      hooks = panelHooks;
      let root;
      try {
        root = child.type(child.props);
        effects.forEach(fn => fn());
      } finally { hooks = dockHooks; }
      for (let i = 0; i < 10; i++) await Promise.resolve();
      if (!dirty) return root;
    }
    assert.fail('canvas render loop');
  };
  fixture.tail = (seq = 12, turn = 1) => {
    const tailHooks = [], viewHooks = [];
    const run = (component, props, state) => {
      hooks = state;
      cursor = 0; effects = [];
      try {
        const node = component(props);
        effects.forEach(fn => fn());
        return node;
      } finally { hooks = dockHooks; }
    };
    const read = () => {
      const widget = run(bindings.get('conversation.chat.turnTail').component, { sessionId: fixture.id, turn: { turn }, seq }, tailHooks);
      return typeof widget?.type === 'function' ? run(widget.type, widget.props, viewHooks) : widget;
    };
    read.close = () => { for (const hook of tailHooks) hook?.cleanup?.(); };
    t.after(read.close);
    read();
    return read;
  };
  fixture.renderDock = () => {
    const widget = tree;
    const componentHooks = [];
    return () => {
      hooks = componentHooks; cursor = 0;
      try { return widget.type(widget.props); } finally { hooks = dockHooks; }
    };
  };
  fixture.workspacePanel = async (longMemory, overrides = {}) => {
    fixture.timeline = { longMemory, ...overrides };
    const widget = (await fixture.panel(true)).children.find(n => n?.props?.data?.revision === longMemory.revision);
    assert.ok(widget);
    const componentHooks = [];
    return () => {
      hooks = componentHooks;
      cursor = 0;
      try { return widget.type(widget.props); } finally { hooks = dockHooks; }
    };
  };
  fixture.memoryPanel = async values => {
    fixture.memory = { token: 'current', inbox: [], ...values };
    const panel = await fixture.panel(true);
    const widget = panel.children.find(n => n?.props?.memory);
    assert.ok(widget);
    const componentHooks = [];
    return () => {
      hooks = componentHooks;
      cursor = 0;
      try { return widget.type(widget.props); } finally { hooks = dockHooks; }
    };
  };
  fixture.lab = async goal => {
    await fixture.panel(false);
    fixture.labGoal = goal;
    const widget = (await fixture.panel(true)).children.find(n => n?.props?.spec);
    if (!widget) return;
    const componentHooks = [];
    return () => {
      hooks = componentHooks;
      cursor = 0;
      try { return widget.type(widget.props); } finally { hooks = dockHooks; }
    };
  };
  fixture.render = async (ms = 0) => {
    for (let pass = 0; pass < 20; pass++) {
      cursor = 0; effects = []; dirty = false;
      tree = bindings.get('conversation.input.dock').component({
        sessionId: fixture.id, useChat: select => select(fixture.chat), useInput: select => select(input), useSession: select => select(session),
        inputActions: fixture.actions, surface: fixture.surface, useSessionStatus: select => select(new Map([[fixture.id, { pendingInteraction: fixture.pending }]])),
        useSessions: select => select({ byId: { [fixture.id]: { cwd: fixture.cwd } } }),
      });
      effects.forEach(fn => fn());
      t.mock.timers.tick(pass === 0 ? ms : 0);
      for (let i = 0; i < 12; i++) await Promise.resolve();
      if (!dirty) return tree;
    }
    assert.fail('composer render loop');
  };
  fixture.type = async (text, ms = 360) => {
    input.draftRev++;
    input.draft = text;
    return fixture.render(ms);
  };
  fixture.button = () => tree?.children.find(c => c?.type === 'button' && c.props.className === 'body');
  fixture.mountMotion = (motion = tree) => {
    let remove;
    react.useLayoutEffect = fn => { remove = fn(); };
    motion.type(motion.props);
    return remove;
  };
  fixture.dismiss = () => tree.children.at(-1).props.onClick();
  fixture.placeholder = () => bindings.get('conversation.input.placeholder');
  fixture.hint = () => tree?.props['data-kind'];
  return fixture;
}

test('continuous typing publishes once by the 900 ms deadline and never publishes a stale draft', async t => {
  const c = composer(t);
  await c.type('abcd', 320);
  await c.type('abcde', 320);
  await c.type('abcdef', 259);
  assert.equal(c.posts.length, 0);
  await c.render(1);
  assert.deepEqual(c.posts.map(p => [p.text, p.revision]), [['abcdef', 4]]);
});

function suggest(c) {
  c.data.predictions = [
    { id: 'ignored', description: '低置信度建议', confidence: 0.3 },
    { id: 'n1', description: '检查相关测试与验收方式', confidence: 0.82 },
  ];
}

test('one session-scoped question stays a placeholder until explicitly accepted', async t => {
  const c = composer(t);
  suggest(c);
  await c.render();
  const slot = c.placeholder();
  assert.ok(slot.options.select({ sessionId: 'alpha' }));
  assert.equal(slot.options.select({ sessionId: 'beta' }), null);
  assert.match(slot.component().children[0], /检查相关测试/);
  assert.equal(c.input.draft, '');
  assert.deepEqual(c.events, ['displayed']);
  const accept = c.button().props.onClick;
  accept(); accept();
  await c.render();
  assert.equal(c.insertions.length, 1);
  assert.equal(c.placeholder(), undefined);
  await c.type(c.input.draft + '，分两步');
  c.input.phase = 'sending';
  await c.render();
  c.input.phase = 'plain'; c.session.promptError = { message: 'rejected' };
  assert.equal(await c.render(), null);
  assert.deepEqual(c.events, ['displayed', 'clicked', 'inserted', 'edited']);
});

test('native placeholder fallback, insert refusal, dismissal and expiry are quiet', async t => {
  const c = composer(t, { placeholder: false });
  suggest(c);
  await c.render();
  assert.equal(c.button().children[0], '检查相关测试与验收方式');
  c.fail = true;
  c.button().props.onClick();
  assert.deepEqual(c.events, ['displayed', 'clicked', 'failed']);
  assert.equal(await c.render(), null);
  c.id = 'beta';
  c.data.expiresAt = Date.now() + 180;
  await c.render();
  const stale = c.button().props.onClick;
  assert.equal(await c.render(200), null);
  stale();
  assert.equal(c.insertions.length, 0);
  c.id = 'gamma'; c.data.expiresAt = Date.now() + 30000;
  await c.render();
  c.dismiss();
  assert.equal(await c.render(5000), null);
  assert.equal(c.events.at(-1), 'dismissed');
});

test('an edit immediately removes the empty suggestion, partial predictions only insert their missing suffix', async t => {
  const c = composer(t);
  suggest(c);
  await c.render();
  const late = c.button().props.onClick;
  await c.type('检查相关', 1);
  assert.equal(c.placeholder(), undefined);
  late();
  assert.equal(c.insertions.length, 0);
  await c.render(360);
  assert.equal(c.hint(), 'completion');
  assert.equal(c.button().props['data-prefix'], '检查相关');
  assert.equal(c.button().children[0], '测试与验收方式');
  c.button().props.onClick();
  assert.deepEqual(c.insertions[0], { suffix: '测试与验收方式', span: { start: 4, end: 4, draftRev: 2 } });
  await c.type('检查相关');
  assert.equal(c.button(), undefined, 'undo should not immediately resurface the same suffix');
});

test('stale caret, stale revision, range selection and unavailable editor cannot replace text', async t => {
  const c = composer(t);
  await c.render();
  await c.type('请用一个生活');
  assert.equal(c.button().children[0], '中的例子解释');
  c.caret = 1;
  c.button().props.onClick();
  c.caret = null; c.rev = 1;
  assert.equal(await c.type('并补充对应'), null);
  c.rev = null; c.start = 0;
  assert.equal(await c.type('请用一个生活'), null);
  c.start = null; c.actions = {};
  assert.equal(await c.type('请帮我分'), null);
  assert.equal(c.insertions.length, 0);
});

test('off by default and silent for IME, commands, attachments, chips, pending approval and queued prompts', async t => {
  const c = composer(t, { enabled: false });
  suggest(c);
  assert.equal(await c.render(), null);
  assert.equal(await c.type('请用一个生活'), null);
  c.enabled = true;
  await c.render(5001);
  for (const [field, value] of Object.entries({ composing: true, menuOpen: true, attachmentIds: ['attachment'],
      occurrences: [{ offset: 1 }], queue: ['queued'], claim: { name: 'command' }, phase: 'sending' })) {
    const before = c.input[field]; c.input[field] = value;
    assert.equal(await c.render(380), null, field);
    c.input[field] = before;
  }
  for (const draft of ['/请用一个生活', ' @请用一个生活', 'hello @file']) assert.equal(await c.type(draft), null);
  c.session.running = true;
  assert.equal(await c.type('请用一个生活'), null);
  assert.equal(c.insertions.length, 0);
});

test('late prediction cannot cross a session switch or update a newer draft', async t => {
  const c = composer(t);
  suggest(c);
  const deferred = c.delay = Promise.withResolvers();
  await c.render();
  c.delay = null; c.data = {}; c.id = 'beta';
  await c.render();
  deferred.resolve();
  assert.equal(await c.render(), null);
  c.preview = { revision: 1, state: 'ready' };
  assert.equal(await c.type('已经明确的问题。'), null);
});

test('real preparation states only, no readiness from queued, expired or partial work', async t => {
  const c = composer(t);
  suggest(c);
  const task = { capability: 'file.read', status: 'preparing' };
  const plan = { intentId: 'n1', revision: 7, status: 'preparing', tasks: [task], expiresAt: Date.now() + 60000 };
  c.data.plans = [plan];
  const status = async () => (await c.render(5000)).children[2].children[0];
  assert.equal(await status(), '');
  task.started = true;
  assert.equal(await status(), 'Preparing');
  plan.status = task.status = 'ready';
  assert.equal(await status(), 'Prepared');
  plan.status = 'expired';
  assert.equal(await status(), '');
  c.preview = { state: 'ready' };
  assert.equal((await c.type('请读取 demo.txt')).children[2].children[0], 'Prepared');
});

test('one actionable refinement for learning, fiction, office work and coding, no forced attachments', async t => {
  const c = composer(t);
  await c.render();
  for (const [draft, match] of [['请解释递归原理', /例子/], ['续写这个故事', /视角/],
    ['帮我写一份周报', /团队/], ['修复登录问题', /回归测试/]]) {
    await c.type(draft);
    assert.equal(c.hint(), 'refine');
    assert.match(c.button().children[0], match);
  }
  await c.type('请上传附件 sales.csv');
  assert.equal(c.hint(), 'attachment');
  assert.equal(c.button(), undefined);
  assert.equal(c.insertions.length, 0);
  assert.equal(await c.type('你好，今天好吗？'), null);
});

test('attachment hints preserve the named file and respect explicit refusal', async t => {
  const c = composer(t);
  await c.render();
  for (const [text, name] of [
    ['请总结附件 年度分析报告.pdf', '年度分析报告.pdf'],
    ['请分析附件 “2026 年度分析报告.pdf”', '2026 年度分析报告.pdf'],
    ['请上传附件销售分析.xlsx', '销售分析.xlsx'],
    ['Summarize "annual report.pdf"', 'annual report.pdf'],
    ['请分析 docs/总结.md', '总结.md'],
  ]) {
    const tree = await c.type(text);
    assert.equal(c.hint(), 'attachment');
    assert.ok(JSON.stringify(tree).includes(name), text);
    assert.equal(c.button(), undefined);
  }
  for (const text of ['请分析 report.pdf，不用上传', '不上传附件 report.pdf', '不需要上传附件 sales.csv',
    "Don't upload report.pdf", 'Summarize report.pdf without uploading']) {
    await c.type(text);
    assert.notEqual(c.hint(), 'attachment', text);
  }
});

test('complex goals expose constraints and meaningful changes without inventing task cancellation', async t => {
  const c = composer(t);
  await c.render();
  const tree = await c.type('分析结构与性能，保留原有功能');
  assert.equal(c.hint(), 'intent');
  assert.match(JSON.stringify(tree), /保留原有功能/);
  assert.match(JSON.stringify(await c.type('分析结构，保留原有功能')), /Removed 性能/);
  await c.type('重新设计软件，保留原有流程');
  assert.equal(c.hint(), 'question');
  assert.match(c.button().props['aria-label'], /只调整视觉/);
  await c.type('请不要修改文件，直接修改文件');
  assert.equal(c.hint(), 'question');
  assert.equal(c.button(), undefined);
});

test('keyboard acceptance restores only the initiating editor and never owns a Tab key binding', async t => {
  const c = composer(t);
  await c.render();
  const view = await c.type('请用一个生活');
  let focused = 0;
  view.props.onFocusCapture({
    currentTarget: { contains: () => false },
    relatedTarget: { isContentEditable: true, isConnected: true,
      hasAttribute: name => name === 'data-composer-input', focus: () => { focused++; } },
  });
  assert.equal(c.button().props.onKeyDown, undefined);
  assert.match(JSON.stringify(view), /prefers-reduced-motion/);
  assert.match(JSON.stringify(view), /focus-visible/);
  c.button().props.onClick();
  assert.equal(focused, 1);
  assert.equal(c.input.draft, '请用一个生活中的例子解释');
});

test('workspace changes and pending permission revoke visible actions even at an identical revision', async t => {
  const c = composer(t);
  await c.render();
  c.cwd = '/alpha';
  await c.type('请用一个生活');
  const click = c.button().props.onClick;
  c.cwd = '/beta';
  assert.equal(await c.render(), null);
  click();
  await c.render(200);
  assert.ok(c.button());
  c.pending = true;
  assert.equal(await c.render(), null);
  assert.equal(c.insertions.length, 0);
});

test('a suggestion disappears on the next keystroke and on opt-out without changing the draft', async t => {
  const c = composer(t);
  await c.render();
  await c.type('请用一个生活');
  const accept = c.button().props.onClick;
  assert.equal(await c.type('请用一个生活中', 1), null);
  accept();
  await c.render(200);
  assert.equal(c.button().children[0], '的例子解释');
  c.enabled = false;
  assert.equal(await c.render(5001), null);
  assert.equal(c.input.draft, '请用一个生活中');
  assert.equal(c.insertions.length, 0);
});

function exchange(c, { request = '请分析 sample.txt 的结构，保留原有功能', answer = '「认知负荷」是工作记忆承担的负担。',
  turn = 1, reason = 'completed', at = Date.now() } = {}) {
  const start = { seq: turn * 10, time: at };
  const end = reason ? { data: { reason: { kind: reason } }, time: at } : undefined;
  const user = { kind: 'user', seq: start.seq + 1, messageId: 'u' + turn, time: at, source: { kind: 'user' },
    content: [{ type: 'text', text: request }] };
  const nodes = [user];
  if (reason) nodes.push({ kind: 'assistant', messageId: 'a' + turn, turn, seq: start.seq + 2,
    blocks: [{ kind: 'reasoning', text: 'PRIVATE_REASONING' }, { kind: 'text', text: answer }] });
  c.session.running = !reason;
  c.chat = {
    timeline: { turnOrder: [turn], turns: new Map([[turn, { turn, start, end, status: reason ? 'closed' : 'open' }]]) },
    legacy: { nodes, partial: null, runningCalls: [] },
  };
  return c.chat.legacy;
}

test('a quiet wait shows one goal and a forecast, never a tool result or reasoning', async t => {
  const c = composer(t);
  const stream = exchange(c, { reason: null });
  await c.render();
  assert.equal(await c.render(349), null);
  const echo = await c.render(1);
  assert.equal(c.hint(), 'echo');
  assert.match(JSON.stringify(echo), /Tool forecast.*sample\.txt/);
  assert.doesNotMatch(JSON.stringify(echo), /Prepared|Preparing/);
  assert.equal(c.button(), undefined);
  stream.partial = { blocks: [{ kind: 'reasoning', text: 'PRIVATE_REASONING' }] };
  assert.doesNotMatch(JSON.stringify(await c.render()), /PRIVATE_REASONING/);
  stream.partial.blocks.push({ kind: 'text', text: 'First visible token' });
  assert.equal(await c.render(), null);
  assert.equal(c.insertions.length, 0);
  assert.deepEqual(c.events, []);
});

test('native tools, retries, permissions and direct answers take priority over an echo', async t => {
  const c = composer(t);
  const stream = exchange(c, { reason: null });
  await c.render();
  stream.runningCalls = [{ name: 'read' }];
  assert.equal(await c.render(500), null);
  stream.runningCalls = [];
  stream.nodes.push({ kind: 'model-retry' });
  assert.equal(await c.render(500), null);
  exchange(c, { turn: 2, reason: null, request: '请直接给我最终方案，不要修改文件' });
  assert.equal(await c.render(500), null);
  exchange(c, { turn: 3, reason: null, request: '检查 sample.txt，禁止读取文件' });
  const echo = await c.render(500);
  assert.equal(c.hint(), 'echo');
  assert.doesNotMatch(JSON.stringify(echo), /Tool forecast/);
  c.pending = true;
  assert.equal(await c.render(), null);
});

test('only one grounded follow-up, with an optional note and editable insertion', async t => {
  const c = composer(t);
  suggest(c);
  exchange(c);
  const tree = await c.render();
  assert.equal(c.hint(), 'followup');
  assert.match(c.button().children[0], /认知负荷/);
  assert.equal(tree.children.filter(n => n?.type === 'details').length, 1);
  assert.equal(c.placeholder(), undefined);
  assert.doesNotMatch(JSON.stringify(tree), /PRIVATE_REASONING|检查相关测试/);
  const accept = c.button().props.onClick;
  accept(); accept();
  assert.equal(c.insertions.length, 1);
  assert.match(c.input.draft, /认知负荷/);
  assert.deepEqual(c.events, []);
  assert.ok(c.posts.every(p => !p.text.includes('认知负荷')));
});

test('partial, interrupted, historic, secret or retried messages cannot revive an earlier question', async t => {
  const c = composer(t);
  suggest(c);
  for (const reason of ['error', 'blocked', 'aborted', 'interrupted', 'max-tokens']) {
    exchange(c, { reason });
    assert.equal(await c.render(), null, reason);
  }
  for (const mutate of [
    stream => { stream.nodes.pop(); },
    stream => { stream.nodes.at(-1).interrupted = true; },
    stream => { delete stream.nodes.at(-1).messageId; },
    stream => { stream.nodes.at(-1).blocks.pop(); },
    stream => { stream.nodes.push({ kind: 'model-retry' }); },
    stream => { stream.nodes[0].time -= 5000; },
    stream => { stream.nodes[0].source.kind = 'automation'; },
    stream => { stream.nodes[0].content[0].text = 'token=private'; },
    stream => { stream.nodes.at(-1).blocks[1].text = 'API_KEY=secret'; },
  ]) {
    mutate(exchange(c));
    assert.equal(await c.render(), null);
  }
});

test('dismissal, changing turns, draft edits and scrolling history revoke old actions', async t => {
  const c = composer(t);
  exchange(c);
  await c.render();
  const old = c.button().props.onClick;
  c.dismiss();
  assert.equal(await c.render(5000), null);
  exchange(c, { turn: 2, answer: '两种方案各有取舍。' });
  await c.render(5001);
  old();
  assert.equal(c.insertions.length, 0);
  assert.match(c.button().children[0], /换一个方案/);
  await c.type('新问题');
  assert.equal(await c.type(''), null);
  exchange(c, { turn: 3 });
  await c.render();
  c.session.loadingOlder = true;
  assert.equal(await c.render(), null);
  c.session.loadingOlder = false;
  assert.equal(await c.render(), null);
});

test('difficulty cues offer a simpler explanation and avoid repeating an existing example', async t => {
  const c = composer(t);
  exchange(c, { request: '我还是没听懂', answer: '以下是一个更简短的说明。' });
  await c.render();
  assert.match(c.button().children[0], /比喻/);
  exchange(c, { turn: 2, answer: '「认知负荷」是工作记忆承担的负担。比如同时看几份表格。' });
  await c.render();
  assert.match(c.button().children[0], /认知负荷.*边界/);
  assert.equal(await c.render(90001), null);
});

test('native quote extension rechecks the selected text and editor before inserting', async t => {
  const c = composer(t);
  exchange(c);
  await c.render();
  let text = '工作记忆', cleared = 0;
  const props = { sessionId: c.id, readText: () => text, clearSelection: () => cleared++, dismiss() {} };
  const action = () => c.bindings.get('conversation.chat.selection-actions').component(props);
  const stale = action();
  text = '其他选区';
  stale.props.onClick();
  assert.equal(c.insertions.length, 0);
  text = 'token=secret';
  assert.equal(action(), null);
  text = '工作记忆';
  const active = action();
  await c.type('已有草稿');
  active.props.onClick();
  assert.equal(c.insertions.length, 0);
  assert.equal(action(), null);
  await c.type('');
  action().props.onClick();
  assert.equal(cleared, 1);
  assert.equal(c.insertions.length, 1);
  assert.match(c.input.draft, /工作记忆/);
});

test('turn hints and native selection extensions are silent by default', async t => {
  const c = composer(t, { enabled: false });
  exchange(c);
  assert.equal(await c.render(), null);
  const action = c.bindings.get('conversation.chat.selection-actions').component;
  assert.equal(action({ sessionId: c.id, readText: () => 'example' }), null);
  exchange(c, { turn: 2, reason: null });
  assert.equal(await c.render(600), null);
});

test('older loaded prompts are never attributed to a later turn without a user message', async t => {
  const c = composer(t);
  const stream = exchange(c, { turn: 2, reason: null });
  stream.nodes[0].seq = 11;
  c.chat.timeline.turnOrder.unshift(1);
  c.chat.timeline.turns.set(1, { end: { seq: 17 } });
  await c.render();
  assert.equal(await c.render(800), null);
});

test('the optional tail and Quote surfaces can be absent without affecting input or dashboard', () => {
  const installed = [];
  captured.factory(() => ({ createElement() {} })).apply({ slots: {
    inject(name, fn) {
      if (name.startsWith('conversation.chat.')) throw new Error('Optional slot not installed');
      fn();
    },
    register({ name }) { installed.push(name); },
  } });
  assert.deepEqual(installed, ['conversation.input.dock', 'sidebar.session.row.trailing', 'sidebar.right.tab.document.actions', 'plugins.tab']);
});

test('short waits stay quiet and forecasts expire without generating any draft', async t => {
  const c = composer(t);
  exchange(c, { request: '查看提交历史和 git log', reason: null });
  await c.render();
  assert.equal(await c.render(300), null);
  assert.match(JSON.stringify(await c.render(60)), /commit history/);
  assert.equal(await c.render(12000), null);
  assert.equal(c.insertions.length, 0);
  assert.ok(c.posts.every(post => post.text === ''));
});

test('a new answer or changed caret cannot be overwritten by a stale follow-up', async t => {
  const c = composer(t);
  exchange(c, { answer: 'The root cause was a regression.', request: 'What broke?' });
  await c.render();
  const stale = c.button().props.onClick;
  assert.match(c.button().children[0], /regression test/);
  exchange(c, { turn: 2, answer: 'There are risks and limitations.', request: 'Can I use this?' });
  await c.render();
  stale();
  assert.match(c.button().children[0], /edge case/);
  c.rev = 10;
  c.button().props.onClick();
  assert.deepEqual(c.insertions, []);
});

test('returning to a remounted composer does not replay a visible question', async t => {
  const c = composer(t);
  exchange(c);
  await c.render();
  assert.equal(c.hint(), 'followup');
  c.unmount();
  assert.equal(await c.render(), null);
  exchange(c, { turn: 2 });
  await c.render();
  assert.equal(c.hint(), 'followup');
});

test('a confused reader gets a different strategy after an example', async t => {
  const c = composer(t);
  exchange(c, { request: '请解释认知负荷，我还是没听懂', answer: '「认知负荷」是工作记忆承担的负担。比如同时阅读多个表格。' });
  await c.render();
  assert.match(c.button().children[0], /比喻|分两步/);
  assert.doesNotMatch(c.button().children[0], /生活中的例子/);
  exchange(c, { turn: 2, request: "I don't understand", answer: '“Latency” means delay. For example, consider a slow reply.' });
  await c.render();
  assert.match(c.button().children[0], /analogy|two steps/);
});

test('optional native guide opens only on demand and stops requests on hiding the tab', async t => {
  const c = composer(t, { enabled: false });
  await c.render();
  assert.equal(c.canvasRequests.length, 0);
  const registration = c.bindings.get('sidebar.right.pane.tab');
  assert.equal(registration.options.key, c.definition.id);
  assert.equal(c.definition.guide[0].title(), 'Future Canvas');
  assert.equal(await c.panel(false), null);
  assert.equal(c.canvasRequests.length, 0);
  c.delayCanvas = Promise.withResolvers();
  await c.panel(true);
  assert.equal(c.canvasRequests.length, 1);
  assert.equal(c.canvasRequests[0].sessionId, c.id);
  assert.equal(await c.panel(false), null);
  assert.ok(c.canvasRequests[0].signal.aborted);
  c.delayCanvas.resolve();
  await c.render(9000);
  assert.equal(c.canvasRequests.length, 1);
  assert.equal(c.insertions.length, 0);
});

test('canvas is keyboard accessible and inserts only into a safe empty composer even with proactive hints off', async t => {
  const c = composer(t, { enabled: false });
  await c.render();
  const all = (node, type) => node?.children ? [...(node.type === type ? [node] : []), ...node.children.flatMap(n => all(n, type))] : [];
  const click = (root, label) => all(root, 'button').find(b => b.children[0] === label).props.onClick();
  let panel = await c.panel(true);
  const input = all(panel, 'input')[0];
  let submitted = 0;
  const enter = isComposing => input.props.onKeyDown({ key: 'Enter', nativeEvent: { isComposing }, stopPropagation() {},
    preventDefault() {}, currentTarget: { form: { requestSubmit() { submitted++; } } } });
  enter(true);
  assert.equal(submitted, 0);
  enter(false);
  assert.equal(submitted, 1);
  click(panel, 'Magnet');
  panel = await c.panel(true);
  assert.equal(all(panel, 'svg').length, 1);
  assert.ok(all(panel, 'line').some(l => l.props.strokeDasharray));
  assert.deepEqual(all(panel, 'circle').map(c => c.props.r), [20, 15, 11]);
  assert.ok(all(panel, 'button').some(b => b.props['aria-pressed'] === false));
  await c.type('my own draft');
  await click(panel, 'Use in draft');
  assert.equal(c.input.draft, 'my own draft');
  await c.type('');
  c.pending = { type: 'approval' };
  await c.render();
  await click(panel, 'Use in draft');
  assert.equal(c.insertions.length, 0);
  c.pending = null;
  await c.render();
  await click(panel, 'Use in draft');
  assert.equal(c.insertions.length, 1);
  assert.equal(c.input.draft, 'Goal\nCompare options');
  assert.equal(c.events.length, 0);
  input.props.onChange({ target: { value: 'what if offline?' } });
  panel = await c.panel(true);
  all(panel, 'form')[0].props.onSubmit({ preventDefault() {} });
  assert.deepEqual(c.canvasRequests.at(-1).payload, { text: 'what if offline?', ids: [], revision: 'v1' });
});

test('canvas rechecks the live revision, editor and tab before inserting a direction', async t => {
  const c = composer(t, { enabled: false });
  await c.render();
  const find = node => node?.type === 'button' && node.children[0] === 'Use in draft'
    ? node : node?.children?.map(find).find(Boolean);
  const click = async () => find(await c.panel(true)).props.onClick();
  await c.panel(true);
  c.canvasRevision = 'changed-by-another-tab';
  await click();
  assert.equal(c.insertions.length, 0, 'old branch after another tab edited the canvas');
  c.delayCanvas = Promise.withResolvers();
  const pending = click();
  await c.render();
  await c.type('started typing');
  c.delayCanvas.resolve();
  await pending;
  assert.equal(c.input.draft, 'started typing');
  await c.type('');
  c.delayCanvas = Promise.withResolvers();
  const panel = await c.panel(true);
  const closing = find(panel).props.onClick();
  await c.panel(false);
  c.delayCanvas.resolve();
  await closing;
  assert.equal(c.insertions.length, 0);
});

function elements(root, kind) {
  if (!root?.children) return [];
  return [...(root.type === kind ? [root] : []), ...root.children.flatMap(c => elements(c, kind))];
}
function guideButton(root, label) {
  return elements(root, 'button').find(b => b.children[0] === label);
}
const earlierGuide = { token: 'proof-1', kind: 'recall', label: 'Keep the earlier requirement?',
  reason: 'You previously asked for first person.', evidence: 'confirmed', insert: ', keep first person' };

test('one grounded composer check shows a reason, permits a correction and never sends it as telemetry', async t => {
  const c = composer(t);
  await c.render();
  c.preview = { guidance: earlierGuide, state: 'ready' };
  let tree = await c.type('Continue the story');
  assert.equal(c.hint(), 'recall');
  assert.match(JSON.stringify(tree), /previously asked/);
  assert.match(JSON.stringify(tree), /Prepared/);
  assert.equal(c.button(), undefined);
  guideButton(tree, 'Edit').props.onClick();
  tree = await c.render();
  const input = elements(tree, 'input')[0];
  input.props.onChange({ target: { value: ', try third person' } });
  tree = await c.render();
  await guideButton(tree, 'Insert edit').props.onClick();
  assert.equal(c.input.draft, 'Continue the story, try third person');
  assert.equal(c.guidanceRequests[0].action, 'correct');
  assert.ok(!JSON.stringify(c.guidanceRequests).includes('third person'));
  assert.deepEqual(c.events, []);
});

test('guidance waits for verification, ignores stale responses and respects host rejection', async t => {
  const c = composer(t);
  await c.render();
  c.preview = { guidance: earlierGuide };
  c.guidanceWait = Promise.withResolvers();
  let tree = await c.type('Continue the story');
  const pending = guideButton(tree, 'Use in draft').props.onClick();
  await c.type('Actually something else');
  c.guidanceWait.resolve();
  await pending;
  assert.equal(c.insertions.length, 0);
  c.guidanceValid = false;
  tree = await c.type('Continue this chapter');
  await guideButton(tree, 'Use in draft').props.onClick();
  assert.equal(c.insertions.length, 0);
});

test('dismiss mutes matching fallback refinements and enabled checks insert only at the end', async t => {
  const c = composer(t);
  await c.render();
  c.preview = { guidance: earlierGuide };
  const tree = await c.type('Continue the story');
  await guideButton(tree, 'Dismiss').props.onClick();
  assert.equal(c.guidanceRequests[0].action, 'dismiss');
  c.preview = { guidance: { muted: true } };
  assert.equal(await c.type('Continue the story longer', 5500), null);
  c.preview = { guidance: earlierGuide };
  c.caret = 1;
  assert.equal(await c.type('Continue this story later'), null);
  c.caret = undefined;
  const changed = await c.type('Continue the story again');
  await guideButton(changed, 'Use in draft').props.onClick();
  assert.equal(c.input.draft, 'Continue the story again, keep first person');
});

test('monthly mortgage calculator handles zero interest, invalid inputs and reset locally', async t => {
  const c = composer(t);
  const lab = await c.lab('房贷100万元，年利率3.1%，贷款期限30年');
  let tree = lab();
  assert.equal(tree.props['data-lab'], 'mortgage');
  assert.match(JSON.stringify(tree), /4,270\.16/);
  assert.deepEqual(elements(tree, 'input').map(i => i.props.value), ['1000000', '3.1', '30']);
  elements(tree, 'input')[1].props.onChange({ target: { value: '0' } });
  assert.match(JSON.stringify(lab()), /2,777\.78/);
  assert.ok(elements(lab(),'i').some(i=>i.props.style?.width==='100%'));
  for (const value of ['', '-1', 'NaN', '3.2', '101']) {
    elements(lab(), 'input')[2].props.onChange({ target: { value } });
    assert.ok(elements(lab(), 'input')[2].props['aria-invalid']);
    assert.doesNotMatch(JSON.stringify(elements(lab(), 'output')), /¥|NaN|Infinity/);
  }
  elements(lab(), 'button')[0].props.onClick();
  assert.match(JSON.stringify(lab()), /4,270\.16/);
  assert.equal(c.insertions.length, 0);
  assert.equal(c.canvasRequests.length, 1);
});

test('lab recognizes only comparable values and rescales signed and zero observations without division by zero', async t => {
  const c = composer(t);
  for (const goal of ['比较：去年12件，今年24人', '比较：2026-01-01，2026-02-01', '变速运动中速度与路程的关系', '房贷等额本金', '房贷100万元，月利率0.25%，30年',
    '不要图表，比较：第一组10元，第二组20元', '普通对话']) {
    assert.equal(await c.lab(goal), undefined);
  }
  const lab = await c.lab('对比利润：春季-5万元，夏季15万元');
  const tree = lab();
  assert.equal(tree.props['data-lab'], 'chart');
  assert.match(JSON.stringify(tree), /25%/);
  assert.match(JSON.stringify(tree), /75%/);
  for (const input of elements(tree, 'input')) input.props.onChange({ target: { value: '0' } });
  assert.doesNotMatch(JSON.stringify(lab()), /Infinity|NaN/);
  assert.equal(c.insertions.length, 0);
});

test('constant-speed experiment updates from labeled sliders without changing chat or invoking tools', async t => {
  const c = composer(t);
  const lab = await c.lab('匀速运动中速度如何影响路程？');
  assert.equal(lab().props['data-lab'], 'motion');
  assert.match(JSON.stringify(lab()), /50 m/);
  const [speed, time] = elements(lab(), 'input');
  assert.equal(speed.props.type, 'range');
  speed.props.onChange({ target: { value: '12' } });
  time.props.onChange({ target: { value: '4' } });
  assert.match(JSON.stringify(lab()), /48 m/);
  assert.equal(c.canvasRequests.length, 1);
  assert.equal(c.posts.length, 0);
  assert.equal(c.insertions.length, 0);
});

test('mortgage preview never drops months from an explicit term or accepts a conflicting rate basis', async t => {
  const c = composer(t);
  for (const term of ['30年6个月', '30 年半', '30年零6月', '360个月', '30年，按月计息，月息0.2%']) {
    assert.equal(await c.lab('房贷100万元，年利率3.1%，期限' + term), undefined, term);
  }
});

test('chart preserves grouped thousands and never invents observations from ambiguous commas', async t => {
  const c = composer(t);
  for (const goal of ['对比数据：春季1,200，夏季2,300', 'Compare: Spring 1,200, Summer 2,300']) {
    const lab = await c.lab(goal);
    assert.deepEqual(elements(lab(), 'input').map(i => i.props.value), ['1200', '2300']);
  }
  assert.equal(await c.lab('比较：1,200,300'), undefined);
  const plain = await c.lab('比较：1, 200, 300');
  assert.deepEqual(elements(plain(), 'input').map(i => i.props.value), ['1', '200', '300']);
});

function memoryButton(render, label) {
  const button = elements(render(), 'button').find(b => b.children[0] === label);
  assert.ok(button, label);
  return button.props;
}

test('memory starts an editable workflow without saving, submitting or creating a Skill', async t => {
  const c = composer(t, { enabled: false });
  await c.render();
  const render = await c.memoryPanel({ recent: ['Read', 'Summarize'], requested: true });
  const field = elements(render(), 'textarea')[0];
  assert.equal(field.props.value, 'Read\nSummarize');
  field.props.onChange({ target: { value: 'Read' } });
  assert.equal(memoryButton(render, 'Keep in session').disabled, true);
  field.props.onChange({ target: { value: 'Read\n  Compare  \nVerify' } });
  await memoryButton(render, 'Keep in session').onClick();
  assert.deepEqual(c.canvasRequests.at(-1).payload.memory,
    { token: 'current', action: 'workflow', steps: ['Read', 'Compare', 'Verify'] });
  assert.equal(c.insertions.length, 0);
  assert.equal(elements(render(), 'pre').length, 0);
});

test('saving across sessions needs its own confirmation and cannot implicitly create a Skill', async t => {
  const c = composer(t);
  await c.render();
  const render = await c.memoryPanel({ workflow: ['Read','Compare'], available: true, savedRevision: 'prior' });
  const count = c.canvasRequests.length;
  memoryButton(render, 'Save across sessions').onClick();
  assert.equal(c.canvasRequests.length, count);
  assert.equal(elements(render(), 'pre').length, 0);
  await memoryButton(render, 'Confirm workspace save').onClick();
  assert.deepEqual(c.canvasRequests.at(-1).payload.memory,
    { token: 'current', action: 'save', confirm: true, savedRevision: 'prior' });
  assert.equal(c.insertions.length, 0);
});

test('Skill preview requires confirmation, denies automatic invocation and cannot outlive clear', async t => {
  const c = composer(t);
  await c.render();
  const render = await c.memoryPanel({ workflow: ['Read','Compare'] });
  memoryButton(render, 'Generate Skill').onClick();
  assert.equal(elements(render(), 'pre').length, 0);
  await memoryButton(render, 'Confirm preview').onClick();
  const markdown = elements(render(), 'pre')[0].children[0];
  assert.match(markdown, /^---\nname: dsh-workflow\n/);
  assert.match(markdown, /disable-model-invocation: true/);
  assert.match(markdown, /1\. Read\n2\. Compare/);
  assert.equal(c.canvasRequests.filter(r => r.payload).length, 0);
  const create = t.mock.method(URL, 'createObjectURL', () => 'unused');
  c.memory = undefined;
  await memoryButton(render, 'Confirm SKILL.md download').onClick();
  assert.equal(create.mock.callCount(), 0);
  assert.equal(c.insertions.length, 0);
});

test('resume validates the live inbox and never overwrites typed text or submits', async t => {
  const c = composer(t, { enabled: false });
  await c.render();
  const item = { id: 'interrupted', text: 'Check notes', tools: ['read'], kind: 'resume' };
  const render = await c.memoryPanel({ inbox: [item] });
  const resume = () => memoryButton(render, 'Resume in draft').onClick();
  c.delayCanvas = Promise.withResolvers();
  const pending = resume();
  await c.type('keep my text');
  c.delayCanvas.resolve();
  await pending;
  assert.equal(c.input.draft, 'keep my text');
  assert.equal(c.insertions.length, 0);
  await c.type('');
  await resume();
  assert.match(c.input.draft, /Recheck current materials.*\nCheck notes/);
  assert.equal(c.insertions.length, 1);
  assert.equal(c.events.length, 0);
});

test('2.0 gives explicit canvas choice precedence over learned transitions, confidence and generic follow-ups', async t => {
  const c = composer(t);
  exchange(c);
  c.data = {
    director: { revision: 'a', manual: true, preferred: 'p2' },
    predictions: [
      { id: 'p1', description: 'Explain again', confidence: 0.98, source: ['session-transition'] },
      { id: 'p2', description: 'Use a worked example', confidence: 0.5 },
    ],
  };
  await c.render();
  assert.equal(c.hint(), 'next');
  assert.match(c.button().props['aria-label'], /Use a worked example/);
  await c.button().props.onClick();
  assert.equal(c.input.draft, 'Use a worked example');
  assert.equal(c.insertions.length, 1);
});

test('2.0 learned next action wins over an unrelated follow-up and rechecks cancellation before insertion', async t => {
  const c = composer(t);
  exchange(c);
  c.data = { director: { revision: 'before' }, predictions: [
    { id: 'default', description: 'Another angle', confidence: 0.95 },
    { id: 'learned', description: 'Quiz me', confidence: 0.86, source: ['session-transition'] },
  ] };
  await c.render();
  assert.match(c.button().props['aria-label'], /Quiz me/);
  c.data = { director: { revision: 'after', manual: true }, predictions: [] };
  await c.button().props.onClick();
  assert.equal(c.input.draft, '');
  assert.equal(c.insertions.length, 0);
  assert.ok(!c.events.includes('inserted'));
});

test('quiet turns suppress proactive prompts but keep verified progress and the explicit canvas available', async t => {
  const c = composer(t);
  exchange(c);
  c.data = { director: { revision: 'q', quiet: true } };
  assert.equal(await c.render(), null);
  c.preview = { state: 'ready', guidance: { token: 'old', kind: 'need', label: 'Audience', insert: ' for readers' } };
  await c.type('Write a summary');
  assert.equal(c.hint(), 'status');
  assert.equal(c.button(), undefined);
  c.timeline = {
    director: { quiet: true, reduced: true },
    activity: { outcome: 'completed', idleReads: 1, range: 1, native: 1, elapsedMs: 13 },
    replay: [{ goal: 'Earlier', actual: 'Next', suggestions: [], activity: { outcome: 'aborted', elapsedMs: null } }],
  };
  const panel = JSON.stringify(await c.panel(true));
  for (const part of ['Idle reads 1', 'Range reuse 1', 'Native reads 1', '13 ms', 'Interrupted', 'Suggestions paused', 'limited to one task']) {
    assert.ok(panel.includes(part), part);
  }
  assert.ok(!panel.includes('null ms'));
});

test('a conflicting constraint outranks a completion even during reduced prompting', async t => {
  const c = composer(t);
  suggest(c);
  await c.render();
  c.data.director = { revision: 'guided', quiet: true };
  c.preview = { guidance: { ...earlierGuide, kind: 'divergence' } };
  await c.type('检查相关');
  assert.equal(c.hint(), 'divergence');
  assert.equal(c.button(), undefined);
  assert.equal(c.input.draft, '检查相关');
});

test('a new manual decision revokes an already visible conversational suggestion', async t => {
  const c = composer(t);
  exchange(c);
  c.data = { director: { revision: 'a' } };
  await c.render();
  assert.equal(c.hint(), 'followup');
  c.data = { director: { revision: 'b', manual: true, canvasOnly: true } };
  await c.button().props.onClick();
  assert.equal(c.insertions.length, 0);
});

test('the canvas exposes one primary action and keeps branch management local until confirmed', async t => {
  const c = composer(t);
  await c.render();
  let panel = await c.panel(true);
  const byClass = cls => elements(panel, 'button').filter(b => b.props.className === cls);
  assert.equal(byClass('use primary').length, 1);
  assert.equal(byClass('use').length, 1);
  assert.equal(guideButton(panel, 'First'), undefined);
  assert.equal(guideButton(panel, 'Keep'), undefined);
  byClass('pop')[1].props.onClick();
  panel = await c.panel(true);
  assert.ok(guideButton(panel, 'First'));
  assert.ok(guideButton(panel, 'Keep'));
  assert.equal(byClass('pop')[1].props['aria-expanded'], true);
  byClass('pick')[0].props.onClick();
  panel = await c.panel(true);
  assert.equal(guideButton(panel, 'Merge'), undefined);
  byClass('pick')[1].props.onClick();
  panel = await c.panel(true);
  assert.match(JSON.stringify(panel), /Compare options \+ Pick one/);
  assert.ok(guideButton(panel, 'Merge'));
  guideButton(panel, 'Deselect').props.onClick();
  panel = await c.panel(true);
  assert.equal(guideButton(panel, 'Merge'), undefined);
  assert.equal(c.canvasRequests.filter(r => r.payload).length, 0);
  assert.equal(c.insertions.length, 0);
});

test('a learned direction can lead without expanding memory, and an explicit priority wins', async t => {
  const c = composer(t);
  c.timeline = { director: { learnedBranch: 'b' } };
  c.memory = { token: 'm', inbox: [], next: { count: 2, total: 3, text: 'Pick one' } };
  await c.render();
  const lead = panel => elements(panel, 'button').find(b => b.props.className === 'use primary').props['aria-label'];
  const panel = await c.panel(true);
  assert.match(lead(panel), /Pick one/);
  assert.match(JSON.stringify(panel), /Chosen 2 times before/);
  const renderMemory = await c.memoryPanel(c.memory);
  assert.equal(renderMemory().props.open, false);
  await c.panel(false);
  c.timeline.priority = 'a';
  assert.match(lead(await c.panel(true)), /Compare options/);
});

test('formatting alone does not turn a heading into a concept or displace a document action', async t => {
  const c = composer(t);
  exchange(c, { request: '分析用户访谈', answer: '**缩短首次配置**\n\n把五项减少到两项。' });
  await c.render();
  assert.equal(c.hint(), undefined);
  c.data.predictions = [{ id: 'sort', confidence: 0.7, source: ['document-task'], description: '按用户影响和改动成本排出优先级' }];
  await c.render(5000);
  assert.equal(c.hint(), 'next');
  assert.equal(c.placeholder(), undefined);
  assert.equal(c.button().children[0], '按用户影响和改动成本排出优先级');
  assert.equal(c.input.draft, '');
});

test('only a newly prioritized suggestion can return after typing and clearing a draft', async t => {
  const c = composer(t);
  exchange(c);
  await c.render();
  assert.equal(c.hint(), 'followup');
  await c.type('My own idea');
  await c.type('');
  assert.equal(c.hint(), undefined);
  let panel = await c.panel(true);
  elements(panel, 'button').filter(b => b.props.className === 'pop')[1].props.onClick();
  panel = await c.panel(true);
  const director = { manual: true, preferred: 'p', revision: 'manual-2' };
  c.data = { director, predictions: [{ id: 'p', description: 'Pick one', confidence: .71 }] };
  c.timeline = { result: 'ok', priority: 'b', director };
  await guideButton(panel, 'First').props.onClick();
  await c.render();
  assert.equal(c.button().children[0], 'Pick one');
  assert.equal(c.input.draft, '');
  c.dismiss();
  assert.equal(await c.render(6000), null);
});

function interviewTail(c) {
  exchange(c, { request: '分析用户访谈', answer: '**缩短首次配置**\n\n让步骤更少。\n\n**让导出更容易发现**\n\n显示入口。' });
  c.data = { director: { revision: 'r' }, predictions: [
    { id: 'rank', type: 'prioritize-feedback', source: ['document-task'], description: '排优先级', confidence: .7 },
    { id: 'trace', type: 'trace-feedback', source: ['document-task'], description: '查访谈原话', confidence: .64 },
  ] };
  return c.tail();
}

test('the latest matching answer owns the checklist and sends only checked items into a draft', async t => {
  const c = composer(t);
  const old = c.tail(11);
  const read = interviewTail(c);
  assert.equal(await c.render(), null);
  assert.equal(old(), null);
  assert.equal(c.placeholder(), undefined);
  assert.equal(elements(read(), 'input').length, 2);
  assert.match(JSON.stringify(read()), /排优先级/);
  assert.doesNotMatch(JSON.stringify(read()), /PRIVATE_REASONING/);
  elements(read(), 'input')[0].props.onChange({ target: { checked: false } });
  assert.match(JSON.stringify(read()), /查访谈原话/);
  const insert = () => elements(read(), 'button').find(b => b.props.className === 'write');
  elements(read(), 'input')[1].props.onChange({ target: { checked: false } });
  assert.ok(insert().props.disabled);
  elements(read(), 'input')[1].props.onChange({ target: { checked: true } });
  await insert().props.onClick();
  assert.equal(c.input.draft, '查访谈原话\n• 让导出更容易发现');
  await c.render();
  assert.equal(read(), null);
});

test('inline controls validate the current revision and yield to typing, dismissal and explicit priority', async t => {
  const c = composer(t);
  const read = interviewTail(c);
  Object.assign(c.data.director, { manual: true, preferred: 'rank' });
  await c.render();
  elements(read(), 'input')[0].props.onChange({ target: { checked: false } });
  assert.match(JSON.stringify(read()), /排优先级/);
  const stale = elements(read(), 'button').find(b => b.props.className === 'write');
  await c.type('自己的文本');
  assert.equal(read(), null);
  await stale.props.onClick();
  assert.equal(c.input.draft, '自己的文本');
  assert.equal(c.insertions.length, 0);
});

test('a chat tail has no independent poll and falls back to the dock on unmount', async t => {
  const c = composer(t);
  exchange(c);
  const read = c.tail();
  assert.equal(await c.render(), null);
  assert.match(JSON.stringify(read()), /认知负荷/);
  assert.equal(c.canvasRequests.length, 0);
  read.close();
  await c.render();
  assert.equal(c.hint(), 'followup');
});

test('inline charts respond locally to changed values, preserve the draft and honor dismissal', async t => {
  const c = composer(t);
  const read = c.tail();
  exchange(c, { request: '对比销量：春季24件，夏季36件，秋季42件', answer: '秋季最高。' });
  await c.render();
  assert.equal(read().props['data-lab'], 'chart');
  elements(read(), 'input')[1].props.onChange({ target: { value: '57' } });
  assert.match(JSON.stringify(elements(read(), 'output')), /57/);
  assert.equal(c.input.draft, '');
  elements(read(), 'button').find(b => b.props.className === 'dismiss').props.onClick();
  await c.render();
  assert.equal(read(), null);
});

test('a tail stays quiet by default even on a chart request', async t => {
  const c = composer(t, { enabled: false });
  const read = c.tail();
  exchange(c, { request: '对比销量：甲12件，乙13件', answer: '乙多一件。' });
  await c.render();
  assert.equal(read(), null);
});

test('a changed direction revokes a checked follow-up, and copying the list is local', async t => {
  const c = composer(t);
  const read = interviewTail(c);
  const clipboard = Object.getOwnPropertyDescriptor(globalThis.navigator, 'clipboard');
  const copies = [];
  Object.defineProperty(globalThis.navigator, 'clipboard', { configurable: true,
    value: { writeText: async value => copies.push(value) } });
  t.after(() => {
    if (clipboard) Object.defineProperty(globalThis.navigator, 'clipboard', clipboard);
    else delete globalThis.navigator.clipboard;
  });
  await c.render();
  elements(read(), 'input')[1].props.onChange({ target: { checked: false } });
  await guideButton(read(), '复制清单').props.onClick();
  assert.deepEqual(copies, ['- [ ] 缩短首次配置']);
  c.data = { director: { revision: 'cancelled' }, predictions: [] };
  await elements(read(), 'button').find(b => b.props.className === 'write').props.onClick();
  assert.equal(c.insertions.length, 0);
  await c.render();
  assert.equal(read(), null);
});

test('inline extraction ignores code, links and reasoning while the native selection keeps context', async t => {
  const c = composer(t);
  const read = interviewTail(c);
  exchange(c, { request: '分析用户访谈', answer: [
    '~~~', '**Hidden**', '~~~', '## 查找文件', '## 改进搜索', '**[link](file)**',
  ].join('\n') });
  await c.render();
  const labels = elements(read(), 'label').map(x => x.children[1]);
  assert.deepEqual(labels, ['查找文件', '改进搜索']);
  const action = c.bindings.get('conversation.chat.selection-actions').component({
    sessionId: c.id, readText: () => '改进搜索',
  });
  action.props.onClick();
  assert.match(c.input.draft, /支持「改进搜索」的访谈原话/);
});

async function workspace(t, request, answer, kind) {
  const c = composer(t);
  const read = c.tail();
  exchange(c, { request, answer });
  c.data.director = { revision: 'active' };
  await c.render();
  assert.equal(read()?.props['data-work'], kind);
  assert.equal(elements(read(), 'input').length + elements(read(), 'textarea').length, 0);
  const button = name => guideButton(read(), name).props;
  button('Open').onClick();
  const update = (type, i, value) => elements(read(), type)[i].props.onChange({ target: { value } });
  return { c, read, button, update };
}

test('a workspace is prepared once, preserves edits on collapse and merges selected, unique plan items', async t => {
  const { c, read, button, update } = await workspace(t, '给出两个方案',
    '**方案 A：精简**\n- 更少的设置\n- 收集反馈\n**方案 B：演示**\n- 展示示例\n- 收集反馈', 'compare');
  assert.equal(elements(read(), 'textarea').length, 4);
  const check = (i, checked) => elements(read(), 'input')[i].props.onChange({ target: { checked } });
  check(0, false);
  check(1, false);
  assert.equal(button('Preview merge').disabled, true);
  check(1, true);
  update('textarea', 2, '可编辑的示例');
  button('Collapse').onClick();
  assert.equal(elements(read(), 'textarea').length, 0);
  await c.render(5500);
  button('Open').onClick();
  button('Preview merge').onClick();
  assert.equal(elements(read(), 'textarea')[0].props.value, '- 收集反馈\n- 可编辑的示例');
  assert.equal(c.input.draft, '');
  update('textarea', 0, '最终选择');
  button('Compare').onClick();
  button('Preview merge').onClick();
  assert.equal(elements(read(), 'textarea')[0].props.value, '最终选择');
  button('Compare').onClick();
  check(0, true);
  button('Previous draft').onClick();
  assert.equal(elements(read(), 'textarea')[0].props.value, '最终选择');
  await button('Use in draft').onClick();
  assert.equal(c.input.draft, '最终选择');
  assert.equal(c.insertions.length, 1);
});

test('editable Markdown tables retain alignment and escape cell separators', async t => {
  const { c, read, button, update } = await workspace(t, 'Make a table', '| Task | Time |\n| :--- | ---: |\n| Test | Mon |', 'table');
  button('+ Add row').onClick();
  assert.equal(elements(read(), 'tr').length, 3);
  update('input', 4, 'Review | edit');
  update('input', 5, 'Wed');
  await button('Use in draft').onClick();
  assert.equal(c.input.draft, '| Task | Time |\n| :--- | ---: |\n| Test | Mon |\n| Review \\| edit | Wed |');
});

test('flow workspaces reorder, rename and extend actual steps before insertion', async t => {
  const { c, read, button, update } = await workspace(t, 'Make a flowchart', 'Review → Collect → Ship', 'flow');
  button('↓').onClick();
  update('input', 2, 'Test');
  button('+ Add step').onClick();
  assert.equal(button('Use in draft').disabled, true);
  update('input', 3, 'Ship');
  assert.equal(elements(read(), 'li').length, 4);
  await button('Use in draft').onClick();
  assert.equal(c.input.draft, 'Collect → Review → Test → Ship');
});

test('workspace expression evaluation is restricted to arithmetic and never submits', async t => {
  const { c, read, button, update } = await workspace(t, '计算 (125 + 75) × 6', '1200', 'calc');
  assert.equal(elements(read(), 'output')[0].children[0], '1200');
  for (const formula of ['1/0', '1 2', '2 +', 'Math.random()', '((1)', '3 ** 2']) {
    update('input', 0, formula);
    assert.equal(button('Use in draft').disabled, true);
  }
  update('input', 0, '-5+3*6÷2');
  await button('Use in draft').onClick();
  assert.equal(c.input.draft, '-5+3*6÷2 = 4');
});

test('editing is local and a late workspace write cannot replace a new draft', async t => {
  const { c, button, update } = await workspace(t, '起草一封信', '亲爱的朋友', 'edit');
  update('textarea', 0, '新内容');
  c.delay = Promise.withResolvers();
  const write = button('Use in draft').onClick();
  await c.type('just typed');
  c.delay.resolve();
  await write;
  assert.equal(c.input.draft, 'just typed');
  assert.equal(c.insertions.length, 0);
});

test('workspace writes fail closed on a changed policy, and retry after a valid recheck', async t => {
  const { c, button } = await workspace(t, 'Draft an invitation', 'Please join us.', 'edit');
  c.data = { director: { revision: 'elsewhere', manual: true } };
  await button('Use in draft').onClick();
  assert.equal(c.insertions.length, 0);
  c.data = { director: { revision: 'active' } };
  await button('Use in draft').onClick();
  assert.equal(c.input.draft, 'Please join us.');
});

test('workspace inference respects suppression, manual priority and structural boundaries', async t => {
  const c = composer(t);
  const read = c.tail();
  const options = { request: '给两个方案', answer: '**方案 A**\n- 试用\n**方案 B**\n- 指引' };
  for (const overrides of [
    { request: '仅文字，给两个方案' },
    { answer: '~~~\n' + options.answer + '\n~~~' },
    { answer: 'token=secret\n' + options.answer },
    { answer: options.answer + 'a'.repeat(3010) },
    { reason: 'aborted' },
    { request: '2026-12-26', answer: 'Saturday' },
  ]) {
    exchange(c, { ...options, ...overrides });
    await c.render();
    assert.equal(read()?.props['data-work'], undefined);
  }
  exchange(c, options);
  c.data = { director: { revision: 'manual', manual: true, canvasOnly: true } };
  await c.render(6000);
  assert.equal(read()?.props['data-work'], undefined);
});

test('a computed next result can appear before typing, yields immediately and matches only its own turn', async t => {
  const c = composer(t);
  const read = c.tail();
  exchange(c, { request: '分析销量：东区40件，西区60件', answer: '西区高于东区。' });
  c.data.director = { revision: 'early' };
  const result = { automatic: true, turn: 1, key: 'share', value: '东区 40%，西区 60%', expiresAt: Date.now() + 10000, revision: 'early' };
  c.preview = { result };
  assert.equal(await c.render(), null);
  assert.equal(read().props['data-kind'], 'prepared');
  assert.match(JSON.stringify(read()), /东区 40%/);
  assert.deepEqual(c.events, ['result-shown']);
  await c.type('下');
  assert.notEqual(c.hint(), 'prepared');
  c.preview = { result: { ...result, automatic: false } };
  await c.type('各项占比是多少');
  assert.equal(read(), null);
  assert.equal(c.hint(), 'prepared');
  assert.equal(c.input.draft, '各项占比是多少');
  c.preview = { result: { ...result, turn: 7, automatic: false } };
  await c.type('各项占比是多少？');
  assert.notEqual(c.hint(), 'prepared');
  assert.equal(c.insertions.length, 0);
});

test('an answered question does not trigger a duplicate local result', async t => {
  const c = composer(t);
  const read = c.tail();
  exchange(c, { request: '分析销量：东区40件，西区60件', answer: '西区占比为 60%。' });
  c.data.director = { revision: 'd' };
  c.preview = { result: { automatic: true, turn: 1, key: 'share', value: '40% / 60%', expiresAt: Date.now() + 10000, revision: 'd' } };
  await c.render();
  assert.equal(read(), null);
  assert.equal(c.events.length, 0);
});

for (const stale of [false, true]) {
  test('2.1 verified change impact only inserts the current suffix, stale=' + stale, async t => {
    const c = composer(t);
    c.data.director = { revision: 'same' };
    c.preview = { impact: { revision: 'proof', expiresAt: Date.now() + 10000, text: '检查这次改动对 1 个相关测试文件的影响。' } };
    await c.render();
    await c.type('检查');
    const button = c.button();
    assert.equal(button.children[0], '这次改动对 1 个相关测试文件的影响。');
    if (stale) c.preview = { impact: { ...c.preview.impact, revision: 'other' } };
    await button.props.onClick();
    assert.deepEqual(c.insertions.map(i => i.suffix), stale ? [] : ['这次改动对 1 个相关测试文件的影响。']);
  });
}

test('2.2 a predicted handoff from 继续 only appends the reviewed words and never starts the proposed activity', async t => {
  const c = composer(t);
  c.data.director = { revision: 'same' };
  const suffix = '核对发布条件和未完成的验收项。';
  c.preview = { impact: { revision: 'turn-7', expiresAt: Date.now() + 10000, text: '继续' + suffix } };
  await c.render();
  await c.type('继续');
  assert.equal(c.button().children[0], suffix);
  assert.deepEqual(c.insertions, []);
  await c.button().props.onClick();
  assert.equal(c.insertions.length, 1);
  assert.equal(c.insertions[0].suffix, suffix);
  assert.equal(c.insertions[0].span.start, 2);
});

test('2.2 short Chinese task and impact prefixes reach the server without sending unrelated short input', async t => {
  const c = composer(t);
  await c.render();
  for (const text of ['继续', '检查', '审查', '验证', '回归', '其它', '42']) {
    await c.type(text);
    assert.equal(c.posts.at(-1).text, ['其它', '42'].includes(text) ? '' : text);
  }
});

test('2.2 short handoff prefixes remain unpublished when proactive hints are off', async t => {
  const c = composer(t);
  c.enabled = false;
  await c.render();
  await c.type('继续');
  assert.equal(c.posts.at(-1).text, '');
});

test('workspace memory requires a second click to opt in and sends both revisions', async t => {
  const c = composer(t);
  await c.render();
  const render = await c.workspacePanel({ mode: 'off', revision: 'off1' }, { goal: undefined, branches: [] });
  const count = c.canvasRequests.length;
  memoryButton(render, 'Enable workspace memory').onClick();
  assert.equal(c.canvasRequests.length, count);
  await memoryButton(render, 'Confirm').onClick();
  assert.deepEqual(c.canvasRequests.at(-1).payload, { revision: 'v1',
    longMemory: { revision: 'off1', confirm: true, action: 'enable' } });
});

test('workspace memory renders routines and links, and rechecks revision before drafting', async t => {
  const c = composer(t, { enabled: false });
  await c.render();
  const m = { mode: 'on', revision: 'active1', workspace: 'abcd1234', samples: 3, style: 'auto',
    profile: { preferred: 'brief', frequent: ['review'], routines: [{ from: 'review', to: 'tests', count: 2 }], weekly: [] },
    open: [{ task: 'tests', id: 'task', version: 'V2.3', at: Date.now(), reason: 'interrupted' }],
    graph: { nodes: 2, scripts: ['test'], links: [{ workspace: '87654321', direction: 'dependency' }],
      edges: [{ from: 1, to: 2, kind: 'test' }] } };
  const render = await c.workspacePanel(m);
  assert.match(JSON.stringify(render()), /abcd1234 → 87654321/);
  const draft = () => memoryButton(render, 'Draft next step').onClick();
  c.timeline = { longMemory: { mode: 'off', revision: 'off2' } };
  await draft();
  assert.equal(c.insertions.length, 0);
  c.timeline = { longMemory: m };
  await draft();
  assert.match(c.input.draft, /V2.3 Regression tests/);
  assert.equal(c.insertions.length, 1);
  assert.equal(c.events.length, 0);
});

const options24 = '**方案一 · 立即运行**\n\n成本低。\n\n**方案二 · 本地预读**\n\n依赖索引，风险是过期。\n\n**方案三 · 共享缓存**\n\n成本较高，需要隔离。';
function preview24(c, running = true) {
  const s = exchange(c, { request: '给出三个可行的方案', reason: running ? null : 'completed', answer: options24 });
  if (running) s.partial = { blocks: [{ kind: 'reasoning', text: 'SECRET_REASONING' }, { kind: 'text', text: options24 }] };
  c.data = { director: { revision: 'turn-one' } };
  c.preview = { dialogue: { token: 'chosen', mode: 'local', expiresAt: Date.now() + 15000, turn: 1,
    phase: running ? 'streaming' : 'complete', selected: [2, 3], draftRevision: 2, branches: [
      { kind: 'merge', steps: ['common', 'conflicts', 'verify'], source: 'draft' },
      { kind: 'risk', steps: ['assumptions', 'evidence', 'fallback'], source: 'answer' },
    ] } };
  return s;
}

test('2.4 streaming composer compares just the named options, supports switching and never auto-sends', async t => {
  const c = composer(t);
  preview24(c);
  await c.render();
  const draft = '第二个方案如果和第三个结合';
  await c.type(draft);
  const render = c.renderDock();
  const preview = render();
  assert.equal(preview.props['data-kind'], 'dialogue');
  assert.match(JSON.stringify(preview), /本地预读.*共享缓存/);
  assert.doesNotMatch(JSON.stringify(preview), /SECRET_REASONING|立即运行/);
  assert.equal(elements(preview, 'td').length, 6);
  assert.equal(c.insertions.length, 0);
  guideButton(preview, 'Check risks').props.onClick();
  await guideButton(render(), 'Use in draft').props.onClick();
  assert.equal(c.insertions.length, 1);
  assert.ok(c.input.draft.startsWith(draft));
  assert.match(c.input.draft, /assumptions/);
  assert.deepEqual(c.events, []);
});

test('2.4 completed dialogue belongs to the matching message and rejects stale drafts, cursor changes and revoked modes', async t => {
  const c = composer(t);
  preview24(c, false);
  const read = c.tail();
  const other = c.tail(11);
  await c.render();
  assert.equal(await c.type('第二个和第三个结合'), null);
  assert.equal(other(), null);
  const use = () => guideButton(read(), 'Use in draft').props.onClick();
  c.caret = 0;
  await use();
  assert.equal(c.insertions.length, 0);
  c.caret = undefined;
  const old = c.preview.dialogue;
  c.preview = { dialogue: { ...old, token: 'different' } };
  await use();
  assert.equal(c.insertions.length, 0);
  c.preview = { dialogue: old };
  c.delay = Promise.withResolvers();
  const pending = use();
  await c.type('改个方向', 10);
  c.delay.resolve();
  await pending;
  assert.equal(c.insertions.length, 0);
  assert.equal(read(), null);
});

test('2.4 private input never posts a draft, and live previews reject stale or sensitive output', async t => {
  const c = composer(t);
  c.dialogueMode = 'private';
  preview24(c);
  await c.render();
  assert.equal(await c.type('第二个和第三个结合'), null);
  assert.equal(c.posts.length, 0);
});

test('2.4 rolling stream shows no hidden blocks and has no draft action before explicit expansion', async t => {
  const c = composer(t);
  const s = preview24(c);
  c.preview.dialogue = { ...c.preview.dialogue, token: undefined, selected: [], draftRevision: undefined,
    branches: [c.preview.dialogue.branches[1]] };
  await c.render();
  const render = c.renderDock();
  assert.equal(guideButton(render(), 'Use in draft'), undefined);
  guideButton(render(), 'Check risks').props.onClick();
  assert.ok(guideButton(render(), 'Use in draft'));
  s.partial.blocks[1].text = 'password=abcdef';
  assert.equal(await c.render(), null);
  assert.equal(c.insertions.length, 0);
});

test('2.4 shared edits carry their turn and withdraw immediately on a new keystroke, before debounce', async t => {
  const c = composer(t);
  c.dialogueMode = 'guide';
  preview24(c);
  await c.render();
  await c.type('先不要发布');
  const sent = c.posts.at(-1);
  assert.equal(sent.dialogueTurn, 1);
  assert.equal(sent.dialogueMode, 'guide');
  await c.type('先不要发布，我想', 5);
  const withdrawn = c.posts.at(-1);
  assert.equal(withdrawn.withdraw, true);
  assert.equal(withdrawn.revision, sent.revision);
  assert.equal(withdrawn.text, undefined);
  await c.render(350);
  assert.equal(c.posts.at(-1).text, '先不要发布，我想');
});

test('2.4 missing or out-of-order alternatives do not silently change the selected option numbers', async t => {
  const c = composer(t);
  const s = preview24(c);
  s.partial.blocks[1].text = options24.replace('方案二', '方案五');
  await c.render();
  assert.equal(await c.type('第二个和第三个结合'), null);
});

test('2.4 selected branch and evidence table survive handoff from running dock to completed answer', async t => {
  const c = composer(t);
  preview24(c);
  const read = c.tail();
  await c.render();
  await c.type('第二个方案如果和第三个结合');
  const render = c.renderDock();
  guideButton(render(), 'Check risks').props.onClick();
  elements(render(), 'details')[0].props.onToggle({ currentTarget: { open: true } });
  const at = c.chat.timeline.turns.get(1).start.time;
  exchange(c, { request: '给出三个可行的方案', answer: options24, at });
  c.preview.dialogue = { ...c.preview.dialogue, phase: 'complete' };
  await c.render();
  assert.equal(guideButton(read(), 'Check risks').props['aria-pressed'], true);
  assert.equal(elements(read(), 'details')[0].props.open, true);
  await guideButton(read(), 'Use in draft').props.onClick();
  assert.match(c.input.draft, /assumptions/);
});

test('2.4 skipped list numbers or decimal labels cannot redirect a comparison to different options', async t => {
  const c = composer(t);
  for (const answer of ['1. Alpha\n3. Gamma\n4. Delta', '1.1 Alpha\n1.2 Beta\n1.3 Gamma', 'Option 1: Aaa\nOption 2: Bbb\nOption 30: Ccc']) {
    const s = preview24(c);
    c.preview.dialogue.draftRevision = c.input.draftRev + 1;
    s.partial.blocks[1].text = answer;
    await c.render();
    assert.equal(await c.type('第二个和第三个结合'), null);
  }
});

function nextPlan25() {
  return { revision: 'relay-1', turn: 1, expiresAt: Date.now() + 300000,
    task: 'review', reason: 'local-change', tools: ['read'], workflow: [], skill: 'review-skill',
    checks: ['verify-change'], title: { en: 'Review changes', zh: '审查改动' },
    draft: { en: 'Review the changes.', zh: '请审查改动。' } };
}

test('2.5 answer tail shows a prepared step, rechecks it, and inserts only an editable draft', async t => {
  const c = composer(t);
  exchange(c, { request: 'Implement this feature', answer: 'The work is complete.' });
  const read = c.tail();
  c.data = { director: { revision: 'v1' } };
  c.preview = { handoff: nextPlan25() };
  await c.render();
  assert.equal(read()?.props['data-kind'], 'handoff');
  assert.match(JSON.stringify(read()), /review-skill/);
  assert.equal(c.input.draft, '');
  await guideButton(read(), 'Use in draft').props.onClick();
  assert.equal(c.input.draft, 'Review the changes.');
});

test('2.5 superseded handoffs cannot write in either the canvas or chat', async t => {
  const c = composer(t);
  exchange(c, { request: 'Implement this feature', answer: 'The work is complete.' });
  const read = c.tail();
  c.data = { director: { revision: 'v1' } };
  c.preview = c.timeline = { handoff: nextPlan25() };
  await c.render();
  const tail = guideButton(read(), 'Use in draft');
  const panel = (await c.panel(true)).children.find(node => node?.props?.packet);
  const use = guideButton(panel.type(panel.props), 'Use in draft');
  c.preview = c.timeline = { handoff: { ...nextPlan25(), revision: 'relay-2' } };
  await tail.props.onClick();
  await use.props.onClick();
  assert.equal(c.insertions.length, 0);
});

test('2.5 suggested team plan takes precedence over a fallback editor, preserving real flow charts', async t => {
  const c = composer(t);
  const request = '为前端和后端制定团队工作流，最后审查和验收';
  exchange(c, { request, answer: '已梳理当前工作范围。' });
  const read = c.tail();
  c.data = { director: { revision: 'v1' } };
  c.preview = { handoff: { ...nextPlan25(), task: 'team', reason: 'requested-plan',
    team: { parallel: ['frontend', 'backend'], after: ['review'] },
    workflow: ['partition', 'assign', 'review-outputs'] } };
  await c.render();
  assert.equal(read()?.props['data-kind'], 'handoff');
  assert.match(JSON.stringify(read()), /前端 · 后端/);
  exchange(c, { request, answer: '前端 → 审查 → 验收' });
  await c.render();
  assert.match(JSON.stringify(read()), /流程图/);
  assert.equal(c.insertions.length, 0);
});

// Emulate the browser selection separately from DSH's revision-checked actions.
function motionComposer(t, settings) {
  const c = composer(t, settings);
  const node = new EventTarget();
  const doc = {
    activeElement: node,
    defaultView: { innerHeight: 800, innerWidth: 600 },
    getSelection: () => ({
      isCollapsed: !c.selected, anchorNode: node, rangeCount: 1,
      getRangeAt: () => ({
        cloneRange() { return this; }, setStart() {},
        toString: () => c.input.draft.slice(0, c.domPos ?? c.caret ?? c.input.draft.length),
        getBoundingClientRect: () => ({ height: 20, top: 0, left: 12 }),
      }),
    }),
    createElement() {
      return Object.assign(new EventTarget(), { style: {}, classList: { add() {} }, appendChild() {}, setAttribute() {},
        getBoundingClientRect: () => c.box,
        offsetHeight: 24, remove() { c.removed = true; } });
    },
  };
  Object.assign(node, {
    parentElement: doc.createElement(), ownerDocument: doc, isConnected: true, isContentEditable: true,
    contains: n => n === node, matches: () => !!c.menu, querySelector: () => null,
    closest: selector => selector === '[data-input-scroll]' && c.clip ? { getBoundingClientRect: () => c.clip } : null,
    dataset: { phase: 'plain' }, style: { getPropertyValue: () => '' },
    getBoundingClientRect: () => ({ top: 0, left: 0, width: 400 }),
  });
  Object.defineProperty(node, 'textContent', { get: () => c.input.draft });
  c.surface = { node, focused: true };
  c.key = (key, modifiers = {}) => !node.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key, ...modifiers }));
  const savedStyle = globalThis.getComputedStyle, savedResize = globalThis.ResizeObserver;
  globalThis.getComputedStyle = () => ({ lineHeight: '24px' });
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  t.after(() => { globalThis.getComputedStyle = savedStyle; globalThis.ResizeObserver = savedResize; });
  return c;
}

test('3.0 local ghost, segmented continuation and Tab change only the draft without proactive suggestions', async t => {
  const c = motionComposer(t, { enabled: false });
  await c.render();
  assert.equal((await c.type('先看', 40)).props.view.pending, true);
  const ghost = await c.render(160);
  assert.equal(ghost.props.view.phrase, '这次改动，再决定测试范围。');
  assert.equal(c.input.draft, '先看');
  const cleanup = c.mountMotion();
  assert.equal(c.key('ArrowRight'), true);
  cleanup();
  assert.equal(c.input.draft, '先看这次改动');
  assert.equal((await c.render(200)).props.view.phrase, '，再决定测试范围。');
  const dispose = c.mountMotion();
  assert.equal(c.key('Tab'), true);
  assert.equal(c.input.draft, '先看这次改动，再决定测试范围。');
  dispose();
  assert.equal(c.key('Tab'), false);
  assert.equal(c.removed, true);
  assert.deepEqual(c.events, []);
});

test('3.0 a full acceptance waits for editing instead of immediately offering another prediction', async t => {
  const c = motionComposer(t);
  await c.render();
  await c.type('先看');
  const dispose = c.mountMotion();
  assert.equal(c.key('Tab'), true);
  dispose();
  c.preview = { guidance: { kind: 'need', label: 'Check tests', insert: '，说明结果', token: 'late' } };
  assert.equal((await c.render(200)).props.view.phrase, '');
  assert.equal(await c.render(1600), null);
  assert.equal(c.input.draft, '先看这次改动，再决定测试范围。');
  assert.equal((await c.type('请修复这个问题')).props.view.phrase, '，说明结果');
});

test('3.0 keys belong to the focused host only while the same collapsed selection is eligible', async t => {
  const c = motionComposer(t);
  await c.render();
  await c.type('先看');
  const cleanup = c.mountMotion();
  for (const opt of [{ ctrlKey: true }, { isComposing: true }, { shiftKey: true }, { altKey: true }, { keyCode: 229 }, { metaKey: true }])
    assert.equal(c.key('Tab', opt), false);
  assert.equal(c.key('Enter'), false);
  for (const field of ['menu', 'selected']) {
    c[field] = true;
    assert.equal(c.key('Tab'), false);
    c[field] = false;
  }
  c.domPos = 1;
  assert.equal(c.key('Tab'), false);
  c.domPos = 2;
  c.surface.node.ownerDocument.activeElement = null;
  assert.equal(c.key('ArrowRight'), false);
  c.surface.node.ownerDocument.activeElement = c.surface.node;
  c.surface.node.dispatchEvent(new Event('compositionstart'));
  assert.equal(c.key('Tab'), false);
  assert.deepEqual(c.insertions, []);
  cleanup();
});

test('3.0 clipped predictions cannot claim keys or finish a delayed verification after scrolling', async t => {
  const c = motionComposer(t);
  c.clip = { left: 0, top: 200, right: 370, bottom: 500 };
  c.box = { left: 4, top: 440, right: 350, bottom: 510, width: 346, height: 70 };
  suggest(c);
  c.data.director = { revision: 'one' };
  await c.render();
  const cleanup = c.mountMotion();
  assert.equal(c.key('Tab'), false);
  assert.equal(c.key('Escape'), false);
  c.box.bottom = 490;
  c.delay = Promise.withResolvers();
  assert.equal(c.key('Tab'), true);
  c.box.top = 190;
  c.delay.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(c.insertions, []);
  cleanup();
});

test('3.0 inserting before punctuation preserves the existing suffix and normal arrow navigation', async t => {
  const c = motionComposer(t);
  await c.render();
  c.caret = 2;
  const view = await c.type('先看，再决定测试范围。');
  assert.equal(view.props.view.phrase, '这次改动');
  const cleanup = c.mountMotion();
  assert.equal(c.key('ArrowRight'), false);
  assert.equal(c.key('Tab'), true);
  assert.equal(c.input.draft, '先看这次改动，再决定测试范围。');
  cleanup();
  assert.equal(await c.type('先看这次改动'), null);
});

test('3.0 Escape during prediction suppresses late completion and a later revision can predict', async t => {
  const c = motionComposer(t);
  await c.render();
  await c.type('先看', 25);
  const cleanup = c.mountMotion();
  assert.equal(c.key('Escape'), true);
  assert.equal(await c.render(1200), null);
  cleanup();
  assert.equal((await c.type('先看这次')).props.view.phrase, '改动，再决定测试范围。');
  assert.deepEqual(c.insertions, []);
});

test('3.0 grounded preview follows intent, drops old files and never renders answer markup as HTML', async t => {
  const c = motionComposer(t);
  exchange(c, { answer: '已修复 src/store.js 和 test/store.test.mjs\n\x60\x60\x60diff\n-old\n+<b>new</b>\n\x60\x60\x60' });
  await c.render();
  const tail = c.tail();
  await c.render();
  assert.match(JSON.stringify(tail()), /store.test.mjs/);
  await c.type('先');
  assert.match(JSON.stringify(tail()), /store.test.mjs/);
  await c.type('先看');
  const snapshot = JSON.stringify(tail());
  assert.match(snapshot, /src\/store.js/);
  assert.match(snapshot, /<b>new/);
  assert.doesNotMatch(snapshot, /store.test.mjs|dangerouslySetInnerHTML|PRIVATE_REASONING/);
  await c.type('随便聊聊');
  assert.equal(tail(), null);
});

test('3.0 private drafts, native commands, selections and attachments yield no local ghost', async t => {
  const c = motionComposer(t, { enabled: false });
  await c.render();
  for (const text of ['/先看', '@先看', '密码：123 请用一个生活', '继续\n先看', '先看其他', '先看，已经有这次改动']) {
    assert.equal(await c.type(text), null);
  }
  c.input.attachmentIds = ['f'];
  assert.equal(await c.type('先看'), null);
  c.input.attachmentIds = [];
  c.dialogueMode = 'private';
  await c.render(5100);
  assert.equal(await c.type('先看'), null);
});

test('3.0 superseded keyboard acceptance cannot write after blur or a menu opening during verification', async t => {
  const c = motionComposer(t);
  suggest(c);
  c.data.director = { revision: 'one' };
  await c.render();
  const cleanup = c.mountMotion();
  c.delay = Promise.withResolvers();
  assert.equal(c.key('Tab'), true);
  c.surface.node.dispatchEvent(new Event('blur'));
  c.delay.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(c.insertions, []);
  cleanup();
});

test('3.0 task handoff replaces the button strip with one checked prediction and plan facts', async t => {
  const c = motionComposer(t);
  exchange(c, { request: 'Implement this change', answer: 'Done.' });
  const read = c.tail();
  c.data.director = { revision: 'v1' };
  c.preview = { handoff: nextPlan25() };
  const view = await c.render();
  assert.equal(view.props.view.phrase, 'Review the changes.');
  assert.match(JSON.stringify(read()), /review-skill/);
  assert.doesNotMatch(JSON.stringify(read()), /button/);
  const cleanup = c.mountMotion();
  assert.equal(c.key('ArrowRight'), false);
  c.preview.handoff.revision = 'different';
  assert.equal(c.key('Tab'), true);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(c.insertions, []);
  cleanup();
});

test('3.0 local completion continues during an answer and revokes on permission or losing focus', async t => {
  const c = motionComposer(t);
  exchange(c, { reason: null });
  await c.render();
  assert.equal((await c.type('先看')).props.view.phrase, '这次改动，再决定测试范围。');
  c.pending = true;
  assert.equal(await c.render(), null);
  c.pending = false;
  c.surface.node.ownerDocument.activeElement = null;
  assert.equal(await c.render(300), null);
});

test('3.0 partial continuation does not survive a draft edit or a workspace switch', async t => {
  const c = motionComposer(t);
  await c.render();
  await c.type('Summarize the');
  const dispose = c.mountMotion();
  assert.equal(c.key('ArrowRight'), true);
  assert.equal(c.input.draft, 'Summarize the changes');
  dispose();
  c.cwd = '/unrelated';
  await c.type('unrelated');
  assert.equal(await c.render(200), null);
  assert.equal(c.insertions.length, 1);
});

function traceFixture(marks = []) {
  return { turn: 1, running: false, marks, recent: [{name:'read',ok:true,count:1}], changed:0,
    injected:true, guided:'guide', pressure:{used:8000, capacity:10000, mode:'prepare'}, pruned:3,
    budget:{launched:3,active:1,skipped:2,limits:['unused','limited']},
    plan:{phase:'verification',date:'2026-12-27',context:['route'], skills:['test-planner'],
      tools:[{name:'read', reasons:['weekday']}], preferences:[{tool:'read',choice:'prefer'}], workflow:['partition','assign'],
      team:{capability:'subagent',parallel:['frontend','backend'],after:['validation']},
      routine:{observations:3,tools:['glob','read']},workspace:{dependencies:1,dependents:0},recovery:['glob'],references:2,
      plugin:{checks:['installed','permissions','compatibility'],inspect:true}},
  };
}

test('3.1 turn tail maps real evidence, limits and forecasts to separate rows without actions', async t => {
  const c = motionComposer(t);
  const events = ['stream','sequence','unique','unique-ready','shared','git-hit','search-hit','impact-plan','impact-ready','native','range'];
  const v = traceFixture(events.map(event=>({event,count:1})));
  Object.assign(v.marks.at(-1),{start:4,lines:6,segments:3});
  c.preview = { visual:v, idleReads:1, evidence:[{kind:'symbol-index',size:3,lines:30,owners:2}] };
  exchange(c);
  const tail = c.tail();
  await c.render(800);
  const widget = tail().children.find(x=>x?.props?.draft?.visual);
  const render = () => widget.type(widget.props);
  const tree = render();
  const ids = elements(tree,'div').map(x=>x.props['data-fx']);
  for (const id of [9,10,11,12,13,14,15,16,17,18,19,20,21,23,24,25,26,27,28,29,32,49,50,51,52,53,54,57,59,60])
    assert.ok(ids.includes(id), 'missing surface '+id);
  assert.equal(elements(tree,'button').length,0);
  const route = elements(tree,'div').find(el=>el.props.className==='route');
  const paths=elements(route,'path').filter(x=>x.props.pathLength===1);
  assert.equal(paths.length,4);
  assert.equal(elements(route,'path').length,5); // fork, merge and team icon
  assert.equal(elements(tree,'path').length,6);
  assert.ok(elements(tree,'b').some(x=>x.children.join('').includes('L4–9 · 3 segments')));
  assert.ok(elements(tree,'i').some(x=>x.props.style?.width==='80%'));
  assert.match(elements(tree,'style')[0].children.join(''), /prefers-reduced-motion:no-preference/);
  assert.deepEqual(c.insertions,[]);
  v.turn++;
  assert.equal(render(),null);
});

test('3.1 failure and invalidated handoffs never render a completed check or a fake reuse', async t => {
  const c = motionComposer(t);
  const v = traceFixture([{event:'impact-lost',count:1}]);
  v.receipt = { status:'invalidated', expected:['read','glob'], matched:['read'] };
  v.recent = [{name:'read',count:1,ok:false}];
  c.preview = {visual:v};
  exchange(c);
  const tail = c.tail();
  await c.render(800);
  const widget = tail().children.find(x=>x?.props?.draft?.visual);
  const tree = widget.type(widget.props);
  const rows = elements(tree,'div').filter(d=>d.props['data-fx']);
  for (const id of [16,30,31]) assert.ok(rows.some(r=>r.props['data-fx']===id && r.props['data-tone']==='lost'));
  assert.ok(!rows.some(r=>r.props['data-tone']==='used'));
  assert.ok(elements(tree,'span').some(n=>n.children.includes('○ read')));
  await c.type('新的问题');
  assert.equal(tail(),null);
});

test('3.1 numeric columns keep a common zero, skip identifiers and withdraw on mixed units',async t=>{
  const {read,update,c}=await workspace(t,'Make a table','| Ref | Score |\n| --- | --- |\n| 001 | -2 |\n| 002 | 6 |','table');
  const bars=()=>elements(read(),'span').filter(s=>s.props.className==='numeric');
  assert.deepEqual(bars().map(s=>s.props['data-sign']),['negative','positive']);
  assert.deepEqual(bars().map(s=>s.children[0].props.style.width),['25%','75%']);
  update('input',3,'20%');
  assert.equal(bars().length,0);
  update('input',5,'80%');
  assert.deepEqual(bars().map(s=>s.children[0].props.style.width),['25%','100%']);
  assert.equal(c.input.draft,'');
});

test('3.1 text revisions reveal only the edited region and preserve the original answer',async t=>{
  const {read,update,c}=await workspace(t,'Rewrite this text','One small change','edit');
  const marker=()=>elements(read(),'span').find(s=>s.props.className==='numeric');
  assert.equal(marker(),undefined);
  update('textarea',0,'One large change');
  assert.equal(marker().children[0].props.style.width,'31.25%');
  update('textarea',0,'One small change');
  assert.equal(marker(),undefined);
  assert.equal(c.input.draft,'');
});

test('3.1 the live dock follows DSH chat geometry and an empty dock leaves no composer gap', t => {
  const previous = globalThis.document;
  globalThis.document = { createElement() {} };
  t.after(() => {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  });
  const react = {
    createElement: (type, props, ...children) => ({type, props, children}),
    useLayoutEffect() {}, useRef: current => ({current}), useState: initial => [initial, () => {}],
  };
  let dock;
  captured.factory(() => react).apply({slots:{
    inject(name, install) { if (name === 'conversation.input.dock') install(); },
    register(options, component) { dock = component; },
  }});
  const root = dock({sessionId:'chat'});
  const [style, column] = root.children;
  const css = style.children.join('').replace(/\s+/g,'');
  // Embedded chat widths are percentages of the padded container.
  assert.equal(root.props.className, 'dsh-prediction-dock');
  assert.equal(column.props.className, 'dsh-prediction-column');
  assert.equal(column.children[0].props.sessionId, 'chat');
  assert.ok(css.includes('padding-inline:calc(var(--dsh-composer-side-clearance,16px)+16px)'));
  assert.ok(css.includes('max-width:var(--dsh-chat-content-width,100%)'));
  assert.ok(css.includes('margin-inline:auto'));
  assert.ok(css.includes(':not(:has(>.dsh-prediction-column>:not(style,[hidden]))){display:none}'));
});

test('3.1 host-owned Escape retires the visible ghost without claiming the key or recording a rejection', async t => {
  const c = motionComposer(t);
  await c.render();
  await c.type('先看');
  const node = c.surface.node;
  node.addEventListener('keydown', e => e.preventDefault(), {once:true});
  const cleanup = c.mountMotion();
  let passed = false;
  node.addEventListener('keydown', () => { passed = true; });
  c.key('Escape');
  assert.equal(passed,true);
  assert.equal(await c.render(800),null);
  assert.equal(c.events.length,0);
  assert.equal(c.input.draft,'先看');
  assert.deepEqual(c.insertions,[]);
  cleanup();
});

test('3.1 Escape can hide a stale preview without taking over native navigation', async t => {
  const c = motionComposer(t);
  await c.render();
  await c.type('先看');
  const cleanup = c.mountMotion();
  c.domPos = 1;
  assert.equal(c.key('Tab'), false);
  assert.equal(c.key('Escape'), false);
  c.domPos = 2;
  assert.equal(await c.render(800),null);
  assert.deepEqual(c.insertions,[]);
  cleanup();
});

test('3.2 project intent branches at the caret, rewrites with the prefix and never submits', async t=>{
  const c=motionComposer(t,{enabled:false});
  await c.render();
  const first=await c.type('帮我分析这个项目');
  assert.equal(first.props.view.phrase,'的架构、潜在风险和优化空间');
  assert.match(first.props.view.alternative,/性能/);
  const revised=await c.type('帮我分析这个项目性能');
  assert.match(revised.props.view.phrase,/^瓶颈/);
  assert.ok(!revised.props.view.alternative);
  const release=c.mountMotion();
  assert.equal(c.key('Tab'),true);
  release();
  assert.match(c.input.draft,/项目性能瓶颈/);
  assert.equal(c.insertions.length,1);
  assert.equal(await c.type('取消分析这个项目'),null);
});

test('3.2 stream uses only text blocks, proposes a reply without submitting and yields on intent changes',async t=>{
  const c=motionComposer(t);
  const s=exchange(c,{reason:null,request:'请检查项目代码'});
  s.partial={blocks:[{kind:'reasoning',text:'PRIVATE_REASONING'},{kind:'text',text:'发现三个问题：\n1. 内存占用\n2. 缓存失效\n3. 并发冲突\n是否补充测试？'}]};
  const clean=tree=>JSON.stringify(tree,(key,value)=>key==='node'?undefined:value);
  const tree=await c.render(400);
  assert.match(clean(tree),/内存占用/);
  assert.match(clean(tree),/这三个问题/);
  assert.doesNotMatch(clean(tree),/PRIVATE_REASONING/);
  assert.doesNotMatch(clean(await c.type('先看')),/缓存失效/);
  assert.equal(c.insertions.length,0);
});

test('3.2 live numeric rows yield a trend only with two complete comparable values',async t=>{
  const c=motionComposer(t);
  const s=exchange(c,{reason:null,request:'销售表格'});
  const show=async value=>{
    s.partial={blocks:[{kind:'text',text:'|区域|销量|\n|---|---|\n|甲|33|\n|乙|'+value}]};
    const root=await c.render(400);
    const item=root?.children?.find(n=>n?.props?.shape);
    const tree=item && item.type(item.props);
    const live=tree?.children.find(n=>n?.props?.carry);
    return live ? live.type(live.props) : tree;
  };
  assert.doesNotMatch(JSON.stringify(await show('2'))||'',/ds-spark/);
  assert.match(JSON.stringify(await show('20|')),/ds-spark/);
  assert.doesNotMatch(JSON.stringify(await show('20%|')),/ds-spark/);
  s.runningCalls=[{}];
  assert.doesNotMatch(JSON.stringify(await show('20|'))||'',/ds-spark/);
});

test('3.2 local quadratic explorer rejects code and updates a sampled value',async t=>{
  const {read,update}=await workspace(t,'画出函数 y=2x²-3x+1','这是一个二次函数。','plot');
  update('input',0,'10');
  assert.match(JSON.stringify(read()),/171/);
});

test('3.2 executable input is not a plot',async t=>{
  const c=composer(t);
  const tail=c.tail();
  exchange(c,{request:'画出函数 y=x+alert(1)',answer:'无可用表达式'});
  await c.render();
  assert.doesNotMatch(JSON.stringify(tail())||'',/ds-board/);
});

test('3.2 trip edits recompute the budget without retaining an invalid total',async t=>{
  const {read,update}=await workspace(t,'安排两天旅行行程','第一天 景点 120元\n第二天 公园 ￥35.50','trip');
  assert.match(JSON.stringify(read()),/155\.50/);
  update('input',1,'40');
  assert.match(JSON.stringify(read()),/75\.50/);
  update('input',1,'oops');
  assert.doesNotMatch(JSON.stringify(read()),/75\.50/);
});

test('3.2 task dependencies block unfinished successors and invalidate descendants',async t=>{
  const {read,update}=await workspace(t,'管理任务','1. 调研\n2. 开发 依赖1\n3. 验收 依赖2','tasks');
  const checks=()=>elements(read(),'input').filter(n=>n.props.type==='checkbox');
  assert.equal(checks()[1].props.disabled,true);
  for(let i=0;i<3;i++)checks()[i].props.onChange({target:{checked:true}});
  assert.equal(checks()[2].props.checked,true);
  checks()[0].props.onChange({target:{checked:false}});
  assert.equal(checks()[2].props.checked,false);
});

test('3.2 running and failed workers cannot be confused with proposed roles or completed work',async t=>{
  const c=motionComposer(t);
  const v=traceFixture();
  v.workers=['running','failed'];
  v.pruned=0;
  v.brief={fields:['task','skills','priorActions'],compact:true};
  c.preview={visual:v};
  exchange(c);
  const tail=c.tail();
  await c.render(800);
  const w=tail().children.find(x=>x?.props?.draft?.visual);
  const render=()=>JSON.stringify(w.type(w.props));
  assert.match(render(),/Failed · review/);
  assert.match(render(),/Compact brief/);
  assert.doesNotMatch(render(),/Review results/);
  v.workers=['done','done'];
  assert.match(render(),/Review results/);
});

const findSurface = (tree,name) => elements(tree,'section').find(x=>x.props['data-scene']===name);

test('4.0 a project forecast ranks verified scripts and withdraws on a contradictory edit',async t=>{
  const c=motionComposer(t);
  await c.render();
  c.preview={state:'ready',files:['package.json'],project:{scripts:['test','lint'],links:2}};
  const first=await c.type('请梳理当前仓库',900);
  assert.match(first.props.view.phrase,/test、lint/);
  assert.equal(findSurface(first,'project').props['data-phase'],'ready');
  const revised=await c.type('请梳理当前仓库性能',900);
  assert.match(revised.props.view.phrase,/瓶颈/);
  assert.ok(findSurface(revised,'performance'));
  assert.equal(findSurface(await c.type('不要分析项目'),'project'),undefined);
  assert.equal(c.insertions.length,0);
});

test('4.0 revalidates a manifest when Tab races a project change',async t=>{
  const c=motionComposer(t);
  await c.render();
  c.preview={state:'ready',files:['package.json'],project:{scripts:['test']}};
  const v=await c.type('帮我分析这个项目',860);
  assert.match(v.props.view.phrase,/test/);
  const stop=c.mountMotion();
  c.preview={state:'idle'};
  assert.equal(c.key('Tab'),true);
  await c.render(100);
  stop();
  assert.equal(c.insertions.length,0);
});

test('4.0 a forecast can use paths mentioned in a recent answer without marking them ready',async t=>{
  const c=motionComposer(t);
  exchange(c,{request:'分析代码',answer:'请检查 src/store.ts 和 test/store.test.ts。'});
  await c.render();
  const v=await c.type('评估当前项目',850);
  assert.match(v.props.view.phrase,/store\.ts/);
  assert.equal(findSurface(v,'project').props['data-phase'],'plan');
  assert.doesNotMatch(v.props.view.phrase,/已预读/);
});

test('4.0 numeric forecasts plot only complete comparable measurements before sending',async t=>{
  const c=motionComposer(t);
  await c.render();
  const graph=async s=>elements(await c.type(s,900),'figure').length;
  assert.equal(await graph('销量：华东25件，华南60件'),1);
  assert.equal(await graph('销量：华东25件，华南60元'),0);
  assert.equal(await graph('销量：华东25件'),0);
  assert.equal(await graph('销量：华东25件，华南60件，token=private'),0);
  assert.equal(c.insertions.length,0);
});

test('4.0 maps isolated intents to distinct draft surfaces without a tool result',async t=>{
  const c=motionComposer(t);
  await c.render();
  for(const [s,name] of [['团队分工','team'],['请润色这段','edit'],['安排旅行','trip'],['管理任务','tasks'],['分析表格','table'],
    ['排查错误','debug'],['比较方案','compare'],['准备发布','release'],['生成工作流','flow'],['组装上下文','context'],
    ['画函数 y=x²','plot'],['插件检查','skill'],['阅读测试','tests'],['查找文件','read']]){
    const scene=findSurface(await c.type(s,520),name);
    assert.equal(scene?.props['data-phase'],'plan',s);
  }
  assert.equal(c.insertions.length,0);
});

test('4.0 no draft workspace on menu, selection, private mode or quiet policy',async t=>{
  const c=motionComposer(t);
  await c.render();
  c.menu=true;
  assert.ok(!findSurface(await c.type('分析项目'),'project'));
  c.menu=false;c.selected=true;
  assert.ok(!findSurface(await c.type('分析这个项目'),'project'));
  c.selected=false;c.data={director:{quiet:true}};
  assert.ok(!findSurface(await c.type('分析这个项目性能',900),'performance'));
  c.dialogueMode='private';
  await c.render(5500);
  assert.ok(!findSurface(await c.type('帮我分析这个项目'),'project'));
});

test('4.0 trace shows deduplicated candidates and separates compact context from mere plans',async t=>{
  const c=motionComposer(t), v=traceFixture([{event:'exact',count:1,lines:4}]);
  v.plan.team=undefined;
  v.plan.sources=['task','skills','skills','read'];
  c.preview={visual:v};
  exchange(c,{request:'组装上下文',answer:'完成。'});
  const tail=c.tail();
  await c.render(900);
  const w=tail().children.find(x=>x?.props?.draft?.visual);
  const graph=()=>findSurface(w.type(w.props),'context');
  assert.equal(graph().props['data-phase'],'plan');
  assert.match(JSON.stringify(graph()),/sources merged/);
  v.brief={fields:['task','skills'],compact:true};
  assert.equal(graph().props['data-phase'],'ready');
  assert.match(JSON.stringify(graph()),/Compact brief/);
  assert.ok(elements(graph(),'i').some(i=>i.props.style?.width==='80%'));
});

test('4.0 real workers supersede role proposals and keep the failing path visible',async t=>{
  const c=motionComposer(t),v=traceFixture();
  v.budget.limits=[];
  c.preview={visual:v};exchange(c,{request:'请规划并行团队'});
  const tail=c.tail();await c.render(900);
  const w=tail().children.find(x=>x?.props?.draft?.visual);
  const graph=()=>findSurface(w.type(w.props),'team');
  assert.equal(graph().props['data-phase'],'plan');
  v.workers=['running','done'];
  assert.equal(graph().props['data-phase'],'running');
  v.workers=['failed','done'];
  assert.equal(graph().props['data-phase'],'lost');
  assert.doesNotMatch(JSON.stringify(graph()),/Review results/);
});

test('4.0 dependency diagram reflects edited links and manual completion',async t=>{
  const {read,update}=await workspace(t,'管理任务','1. 调研\n2. 开发 依赖1\n3. 验收 依赖2','tasks');
  const diagram=()=>elements(read(),'svg').find(n=>n.props.className==='ph-board-map');
  assert.equal(elements(diagram(),'path').length,2);
  update('select',1,'0');
  assert.equal(elements(diagram(),'path').length,1);
  elements(read(),'input').find(n=>n.props.type==='checkbox').props.onChange({target:{checked:true}});
  assert.equal(elements(diagram(),'g').filter(n=>n.props['data-done']).length,1);
});

test('4.0 document header is scoped to the active workspace and cannot overwrite a changed draft', async t=>{
  const c=motionComposer(t);
  c.cwd='/workspace';
  exchange(c,{request:'检查文件',answer:'检查 src/router.ts 和 test/router.test.ts。'});
  await c.render();
  const slot=c.bindings.get('sidebar.right.tab.document.actions').component;
  const lens=absolutePath=>slot({sessionId:c.id,absolutePath});
  assert.equal(lens('/workspace-other/src/router.ts'),null);
  assert.equal(lens('/workspace/../other.ts'),null);
  assert.equal(lens('/workspace/.env'),null);
  const button=lens('/workspace/src/router.ts');
  assert.match(button.props.title,/router.test.ts/);
  await c.type('这是草稿');
  button.props.onClick();
  assert.equal(c.insertions.length,0);
  assert.equal(lens('/workspace/src/router.ts'),null);
});

test('4.0 default receipt exposes only an observed hit for this fresh turn and goes away on typing', async t=>{
  const c=motionComposer(t,{enabled:false});
  const stream=exchange(c);
  c.preview={receipt:'range'};
  const v=await c.render(800);
  assert.ok(stream);
  assert.equal(v?.props['data-receipt'],'range');
  assert.equal(c.insertions.length,0);
  assert.equal((await c.type('hello'))?.props?.['data-receipt'],undefined);
});

test('4.1 different wording predicts a bounded alternative without writing',async t=>{
  const c=motionComposer(t); await c.render();
  const item=await c.type('我每次打开大文件就会卡住，内存也涨得很快',900);
  assert.match(item.props.view.phrase,/读取瓶颈/);
  assert.match(item.props.view.alternative,/缓存/);
  assert.equal(c.insertions.length,0);
  assert.ok(!(await c.type('不要分析打开大文件的性能',900))?.props?.view?.phrase);
});
test('4.1 draft workspaces contain real user fields and stale inserts fail closed',async t=>{
  const c=motionComposer(t); await c.render();
  const screen=await c.type('分析销量：华东25件，华南60件',900);
  const desk=findSurface(screen,'table').children.find(n=>n?.props?.spec);
  assert.deepEqual([...desk.props.spec.rows[1]],['华东','25']);
  await c.type('分析销量：华东25件，华南60元',900);
  assert.equal(desk.props.apply('旧数据'),false);
  assert.equal(c.insertions.length,0);
});
test('4.1 tasks require all predecessors, regardless of the order checked',async t=>{
  const {read,update}=await workspace(t,'管理任务','1. 开始\n2. 调研\n3. 汇报 依赖1,2','tasks');
  const check=()=>elements(read(),'input').filter(n=>n.props.type==='checkbox'&&n.props['aria-label']);
  for(const i of [1,0]){
    assert.equal(check()[2].props.disabled,true);
    check()[i].props.onChange({target:{checked:true}});
  }
  assert.equal(check()[2].props.disabled,false);
  check()[2].props.onChange({target:{checked:true}});
  check()[1].props.onChange({target:{checked:false}});
  assert.equal(check()[2].props.checked,false);
});
test('4.1 streaming edits follow exact source rows only',async t=>{
  const c=motionComposer(t),s=exchange(c,{reason:null,request:'销售表格'});
  const show=async value=>{
    s.partial={blocks:[{kind:'text',text:'|区域|销量|\n|---|---|\n|甲|'+value+'|\n|乙|20|'}]};
    const root=await c.render(400);
    const item=root.children.find(n=>n?.props?.shape);
    const live=item.type(item.props).children.find(n=>n?.props?.carry);
    return elements(live.type(live.props),'input').find(n=>n.props['aria-label']==='B2');
  };
  (await show('10')).props.onChange({target:{value:'99'}});
  assert.equal((await show('10')).props.value,'99');
  assert.equal((await show('12')).props.value,'12');
});
test('4.1 verified spans are scaled to their own line positions',async t=>{
  const c=motionComposer(t),v=traceFixture([{event:'range',start:11,lines:20,segments:2,count:1,ranges:[[1,20],[21,20]]}]);
  v.plan.team=undefined;v.pruned=0;v.pressure=undefined;
  c.preview={visual:v};exchange(c,{request:'查看范围'});
  const tail=c.tail();await c.render(850);
  const w=tail().children.find(x=>x?.props?.draft?.visual);
  const bars=elements(w.type(w.props),'i').map(n=>n.props?.style).filter(s=>s?.left);
  assert.ok(bars.some(s=>s.left==='25%' && s.width==='50%'));
});
test('4.1 change a polynomial coefficient on the live plot without evaluating code',async t=>{
  const {read}=await workspace(t,'画函数 y=2x²-3x+1','试算。','plot');
  const slider=elements(read(),'input').filter(n=>n.props.type==='range');
  assert.deepEqual(slider.map(v=>v.props['aria-label']),['x','c','b','a']);
  slider.at(-1).props.onChange({target:{value:'-10'}});
  assert.match(JSON.stringify(elements(read(),'output')),/-12/);
});

test('4.1 pre-arranges only explicit requested headings, then fills matched ones',async t=>{
  const c=motionComposer(t);await c.render();
  const request='按章节分析：内存占用；缓存失效；并发冲突';
  const early=findSurface(await c.type(request,900),'outline');
  assert.equal(elements(early,'div').filter(n=>n.props['data-filled']===false).length,3);
  await c.type('',900);
  const d=c,s=exchange(c,{request,reason:null});
  s.partial={blocks:[{kind:'text',text:'1. 内存占用：继续排查。\n2. 无关条目'}]};
  const item=(await d.render(400)).children.find(n=>n?.props?.shape);
  const shape=item.type(item.props);
  assert.equal(elements(shape,'div').filter(n=>n.props['data-filled']===true).length,1);
});
test('4.1 each comparable column has its own series and unit',async t=>{
  const {read}=await workspace(t,'分析表格','|城市|销量|变化|\n|---|---|---|\n|甲|2|10%|\n|乙|4|12%|','table');
  assert.equal(elements(read(),'figure').length,2);
});

test('5.0 learns a repeated visible suffix in the active session only',async t=>{
  const c=motionComposer(t);
  c.learning=true;
  await c.render();
  const request='把会议结论按照负责人和交付日期分类';
  exchange(c,{request});
  const rows=c.chat.legacy.nodes;
  rows.unshift({...rows[0],messageId:'earlier'});
  const learned=await c.type('把会议结论按照',900);
  assert.equal(learned.props.view.phrase,'负责人和交付日期分类');
  const clean=c.mountMotion();assert.ok(c.key('Tab'));clean();
  assert.equal(c.input.draft,request);
});
test('5.0 repetition never completes sensitive or destructive instructions',async t=>{
  const c=motionComposer(t);
  c.learning=true;
  await c.render();
  exchange(c,{request:'请把遗留的数据全部删除'});
  const rows=c.chat.legacy.nodes;
  rows.unshift({...rows[0],messageId:'earlier'});
  const item=await c.type('请把遗留的',900);
  assert.doesNotMatch(item?.props?.view?.phrase||'',/删除/);
});

test('empty composer offers an editable next prompt alongside a generated workspace', async t => {
  const c = motionComposer(t);
  c.tail();
  exchange(c, {request:'分析销量：华东25件，华南60件', answer:'| 区域 | 销量 | 占比 |\n| --- | --- | --- |\n| 华东 | 25 | 29% |'});
  const view = await c.render();
  assert.match(view.props.view.phrase, /销量最低/);
  assert.equal(c.input.draft, '');
  const dispose = c.mountMotion();
  assert.ok(c.key('Tab'));
  assert.equal(c.input.draft, view.props.view.phrase);
  assert.equal(c.insertions.length, 1);
  dispose();
});

test('a blank draft uses the completed turn, does not write on display and yields to typing', async t => {
  const c = motionComposer(t);
  c.tail();
  exchange(c, {request:'离目标还差多少？', answer:'当前总销量 **140 件**，还差 **20 件**。'});
  const view = await c.render();
  assert.match(view.props.view.phrase, /20 件/);
  assert.equal(c.input.draft, '');
  assert.deepEqual(c.insertions, []);
  const old = view.props.view;
  await c.type('换个方向');
  await old.accept(old.phrase, () => true);
  assert.equal(c.input.draft, '换个方向');
  assert.equal(await c.type(''), null);
  c.tail(22,2);
  exchange(c, {turn:2,request:'只剩两天，去掉龙井。',answer:'需要我把餐饮和市内交通也按每天估算一下吗？'});
  assert.match((await c.render()).props.view.phrase, /餐饮和交通/);
});

test('no zero-input prediction for sensitive, interrupted, tool markup or opted-out turns', async t => {
  const c = motionComposer(t);
  for (const [i, opts] of [
    {request:'分析销量，不要建议'}, {answer:'密码：123 还差 25 件'}, {reason:'aborted'},
    {answer:'<｜｜DSML｜｜ invoke name="bash">解释销量变化</｜｜DSML｜｜ invoke>'},
  ].entries()) {
    exchange(c,{turn:i+1, request:'解释销量',answer:'还差 25 件。',...opts});
    assert.equal(await c.render(),null);
  }
  exchange(c,{turn:5,request:'解释销量',answer:'还差 25 件。'});
  c.data.director = { quiet:true };
  assert.equal((await c.render())?.props?.view,undefined);
});

test('Escape hides an empty suggestion without closing the editable table or reviving the suggestion on blur', async t => {
  const c = motionComposer(t);
  const read = c.tail();
  exchange(c, {request:'分析销量',answer:'| 区域 | 销量 |\n| --- | --- |\n| 华东 | 25 |'});
  const view = await c.render();
  assert.match(view.props.view.phrase, /从高到低/);
  const dispose = c.mountMotion();
  assert.ok(c.key('Escape'));
  dispose();
  assert.equal(await c.render(), null);
  c.surface.focused=false;
  c.surface.node.ownerDocument.activeElement=null;
  await c.render();
  assert.equal(c.placeholder(), undefined);
  assert.ok(read().children.some(child => child?.props?.spec?.kind === 'table'));
  assert.deepEqual(c.insertions, []);
});

test('unfocused empty composer shows passive text only, never accepts a stale suggestion', async t => {
  const c = motionComposer(t);
  c.tail();
  exchange(c, {request:'更新后的销售额',answer:'华北销量修正后是 55 件。'});
  const first = await c.render();
  assert.match(first.props.view.phrase,/修正前后/);
  c.surface.focused=false;
  c.surface.node.ownerDocument.activeElement=null;
  await c.render();
  assert.equal(c.placeholder().component().children[0],first.props.view.phrase);
  assert.equal(c.placeholder().options.select({sessionId:'another'}), null);
  await first.props.view.accept(first.props.view.phrase, first.props.view.valid);
  assert.equal(c.input.draft,'');
  c.input.composing=true;
  await c.render();
  assert.equal(c.placeholder(),undefined);
});

test('local-only basic completion mode does not enable unsolicited empty prompts', async t => {
  const c=motionComposer(t,{enabled:false});
  exchange(c,{request:'分析销量',answer:'销量还差 25 件。'});
  assert.equal(await c.render(),null);
  assert.equal(c.placeholder(),undefined);
  assert.equal(c.insertions.length,0);
});

test('empty composer follows the latest constraint rather than a generic answer keyword', async t => {
  const c = motionComposer(t);
  const examples = [
    ['改去室内展馆，预算 40 元。','雨天参观博物馆。需要把门票、餐饮和交通合起来吗？',/门票、餐饮和交通/],
    ['保留雨天安排，去掉龙井。','第二天去展馆。需要我把餐饮和交通按每天估算一下吗？',/按天列出预算/],
    ['接口推迟了，给团队写一句风险提醒。','接口延期影响联调，周五内测存在风险。',/备选排期/],
    ['What are our sales figures?', 'The western region has a 20% share.',/weakest region/],
  ];
  for (const [i,[request,answer,expected]] of examples.entries()) {
    c.tail(10*(i+1)+2,i+1);
    exchange(c,{turn:i+1,request,answer});
    const tree = await c.render();
    assert.match(tree.props.view.phrase,expected);
    assert.equal(c.input.draft,'');
  }
});

test('an opted-in, completed turn upgrades a local suggestion with the chat model, never auto-sends', async t => {
  const c = motionComposer(t);
  c.tail();
  const requests = [];
  const prompt = '请按各区域销量占比拆分缺口。';
  c.generate = payload => { requests.push(payload); return { prompt }; };
  exchange(c, { request: '离目标还差多少？', answer: '当前总销量 140 件，还差 20 件。' });
  const local = await c.render();
  assert.match(local.props.view.phrase, /20 件/);
  assert.equal(requests.length, 0);
  const upgrade = await c.render(300);
  assert.equal(upgrade.props.view.model, true);
  assert.equal(upgrade.props.view.phrase, prompt);
  assert.deepEqual(Object.keys(requests[0]).sort(), ['instanceId', 'revision', 'sessionId', 'turn']);
  await c.render(5000);
  assert.equal(requests.length, 1);
  assert.equal(c.input.draft, '');
  const remove = c.mountMotion();
  assert.ok(c.key('Tab'));
  assert.equal(c.input.draft, prompt);
  assert.deepEqual(c.events, []);
  remove();
});

test('typing while a model prompt is pending aborts it and a late reply cannot return', async t => {
  const c = motionComposer(t);
  c.tail();
  let signal, finish;
  c.generate = (_, s) => { signal = s; return new Promise(resolve => { finish = resolve; }); };
  exchange(c, { request: '目标还差多少？', answer: '还差 20 件。' });
  await c.render();
  await c.render(300);
  assert.equal(signal.aborted, false);
  await c.type('换个方向');
  assert.ok(signal.aborted);
  finish({ prompt: '请计算销售额。' });
  await c.render(300);
  assert.equal(c.input.draft, '换个方向');
  assert.equal(await c.type(''), null);
});

test('itinerary uses time slots once and ignores overlapping summary and ranged costs', async t => {
  const {read} = await workspace(t, '安排杭州旅行行程',
    '## 一日行程 280 元\n| 时间 | 地点 | 费用 |\n|---|---|---|\n| 08:00–11:30 | 灵隐 | 70 元 |\n| 12:00 | 龙井 | 90 元 |\n| 15:00 | 西湖 | 120 元 |\n| 下午 | 餐食 | 25–30 元 |\n- 西湖门票 120 元\n- 合计 280 元', 'trip');
  assert.match(JSON.stringify(read()), /280\.00/);
  assert.equal(elements(read(), 'input').length, 8);
});

test('table editor removes emphasis markers from whole cells', async t => {
  const {read} = await workspace(t, '分析表格', '|区域|销售|\n|---|---|\n|**合计**|**140**|', 'table');
  assert.doesNotMatch(JSON.stringify(read()), /\*\*合计\*\*/);
  assert.match(JSON.stringify(read()), /合计/);
});

test('5.1 provisional text cannot be accepted, survives the DSH commit gap and becomes a single editable prompt',async t=>{
  const c=motionComposer(t);
  c.tail();
  const request='请介绍青禾读书会的目标。';
  const answer='青禾读书会鼓励成员用阅读交流观点。我们会讨论如何共同选书、共享笔记，并在每次见面时交换读书心得，做好活动准备。';
  const events=[];
  c.generate = payload => { events.push(payload.action); return {ok:true}; };
  const streams=[];
  c.stream = (payload,signal) => {
    const stream={payload,signal};
    streams.push(stream);
    return new Response(new ReadableStream({ start(ctrl) {
      stream.send = frame => ctrl.enqueue(new TextEncoder().encode(JSON.stringify(frame)+'\n'));
      stream.close = () => ctrl.close();
    }}),{headers:{'content-type':'application/x-ndjson'}});
  };
  const open=exchange(c,{request,reason:null});
  open.partial={blocks:[{kind:'text',text:answer}]};
  await c.render();
  await c.render(200);
  assert.equal(streams.length,1);
  const first=streams[0];
  assert.equal(first.payload.stream,true);
  first.send({preview:'请列一份准备清单'});
  await c.render();
  const tree=await c.render();
  const preview = tree.props.view ? tree : tree.children.find(child => child?.props?.view?.preview);
  assert.equal(preview?.props.view.preview,true);
  const unmount=c.mountMotion(preview);
  assert.equal(c.key('Tab'),false);
  assert.equal(c.input.draft,'');
  unmount();
  open.partial=null;
  await c.render();
  exchange(c,{request,answer});
  c.session.running=true;
  await c.render();
  c.session.running=false;
  await c.render();
  assert.equal(first.signal.aborted,false);
  const prompt='请列一份准备清单，把选书放在最前面。';
  first.send({prompt,receipt:'new',expiresAt:Date.now()+60000});
  first.close();
  await c.render(200);
  const final=await c.render();
  assert.equal(streams.length,1);
  assert.equal(final.props.view.phrase,prompt);
  const remove=c.mountMotion();
  assert.ok(c.key('Tab'));
  await c.render();
  assert.equal(c.input.draft,prompt);
  assert.deepEqual(events,['shown','check','accepted']);
  remove();
});

test('5.1 a clear cost discrepancy takes priority locally without sampling or sending',async t=>{
  const c=motionComposer(t);
  c.tail();
  const requests=[];
  c.generate = payload => { requests.push(payload); return {prompt:'请起草邀请函。'}; };
  exchange(c,{request:'现在人数改为25人，其他条件不变。请用两句话说清调整后的总额和人均费用，不用工具。',
    answer:'调整后总额不变，仍为900元，其中场地300元、书400元、茶点200元，按25人计算，人均书费16元、人均茶点费8元。若把场地费也摊到每人，场地人均12元，三项合计人均24元。'});
  await c.render();
  const view=await c.render(500);
  assert.match(view.props.view.phrase,/900 ÷ 25 = 36 元.+24 元/);
  assert.deepEqual(requests,[]);
  assert.equal(c.input.draft,'');
  const remove=c.mountMotion();
  assert.ok(c.key('Tab'));
  assert.equal(c.input.draft,view.props.view.phrase);
  assert.deepEqual(c.events,[]);
  remove();
});

for (const answer of ['总额900元，人均费用36元。','总额900元，人均书费16元，人均茶点费8元。',
  '总额900元，20人参加，人均费用45元。','总额900元，扣除补贴后，人均费用24元。',
  '总额900元，调整后的总额600元，人均费用24元。','总额900元，人均费用约35元。']) {
  test('5.1 does not override the next prompt for '+answer,async t=>{
    const c=motionComposer(t);
    c.tail();
    exchange(c,{request:'请按25人计算人均费用。',answer});
    assert.doesNotMatch((await c.render())?.props?.view?.phrase??'',/请核对人均费用/);
  });
}

test('6.0 a local branch is editable, respects a missing test report and never dispatches by itself',async t=>{
  const c=motionComposer(t),v=traceFixture();
  const draft='补充回归测试并核对影响范围。';
  v.trajectory={turn:1,context:{files:2,issues:3},budget:{deferred:0},audit:{issue:'missing'},
    candidates:[{key:'tests',draft,checks:['reproduce','boundary'],tools:['read']},
      {key:'performance',draft:'定位性能瓶颈，比较优化前后的耗时。',checks:['baseline','compare'],tools:['grep']}]};
  c.preview={visual:v};
  const requests=[];
  c.generate=payload=>{requests.push(payload);return {prompt:'模拟'};};
  exchange(c,{request:'分析项目',answer:'我发现三个问题，已全部完成。'});
  const tail=c.tail();
  await c.render();
  const active=await c.render(450);
  assert.equal(active.props.view.phrase,draft);
  assert.deepEqual(requests,[]);
  const buttons=elements(tail(),'button').filter(b=>b.props['data-path']);
  assert.deepEqual(buttons.map(b=>b.props['data-path']),['tests','performance']);
  buttons[1].props.onClick();
  const chosen=await c.render();
  assert.equal(chosen.props.view.phrase,v.trajectory.candidates[1].draft);
  assert.equal(c.input.draft,'');
  const remove=c.mountMotion();
  assert.ok(c.key('Tab'));
  assert.equal(c.input.draft,chosen.props.view.phrase);
  assert.deepEqual(c.events,[]);
  remove();
});

test('6.0 a missing check cannot overwrite an already prepared, revision-guarded handoff',async t=>{
  const c=motionComposer(t), visual=traceFixture();
  exchange(c,{request:'Implement this change',answer:'Done.'});
  c.tail();
  c.data.director={revision:'v1'};
  visual.trajectory={turn:1,context:{files:1},audit:{issue:'missing'},budget:{deferred:0},
    candidates:[{key:'tests',draft:'Add tests.',checks:['boundary'],tools:['read']}]};
  c.preview={visual,handoff:nextPlan25()};
  await c.render();
  const result=await c.render(450);
  assert.equal(result.props.view.phrase,'Review the changes.');
  const remove=c.mountMotion();
  c.preview.handoff.revision='changed';
  assert.equal(c.key('Tab'),true);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(c.insertions,[]);
  remove();
});
