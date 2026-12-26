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
    'plugins.tab',
  ]);
  assert.equal(registrations.length, 2);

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
  const events = [], posts = [], insertions = [], bindings = new Map(), hooks = [];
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
  captured.factory(() => react).apply({ slots: {
    inject(name, cb) { if (placeholder || !name.endsWith('placeholder')) return cb(); },
    register(options, component) {
      bindings.set(options.name, { options, component });
      return () => bindings.delete(options.name);
    },
  } });
  const input = { phase: 'plain', draftRev: 1, draft: '', queue: [], attachmentIds: [], occurrences: [] };
  const session = { running: false };
  const fixture = { events, posts, insertions, bindings, input, session, enabled, id: 'alpha', data: {} };
  const actions = {
    captureInsertion() {
      const end = fixture.caret ?? input.draft.length;
      return { start: fixture.start ?? end, end, draftRev: fixture.rev ?? input.draftRev };
    },
    insertText(suffix, span) {
      if (fixture.fail) return false;
      insertions.push({ suffix, span });
      input.draft += suffix;
      input.draftRev++;
      return true;
    },
    submit() { assert.fail('automatic submit'); },
    setDraft() { assert.fail('whole-draft replacement'); },
    addAttachments() { assert.fail('automatic upload'); },
  };
  fixture.actions = actions;
  const original = globalThis.fetch;
  globalThis.fetch = async (target, options = {}) => {
    const url = new URL(String(target), 'http://test');
    const path = url.pathname.split('/').pop();
    const payload = options.body && JSON.parse(options.body);
    let result;
    if (path === 'stats') result = { nextIntent: { proactiveHints: fixture.enabled } };
    if (path === 'draft') {
      posts.push(payload);
      result = { ok: true, revision: payload.revision };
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
    globalThis.fetch = original;
  });
  fixture.render = async (ms = 0) => {
    for (let pass = 0; pass < 20; pass++) {
      cursor = 0; effects = []; dirty = false;
      tree = bindings.get('conversation.input.dock').component({
        sessionId: fixture.id, useInput: select => select(input), useSession: select => select(session),
        inputActions: fixture.actions, useSessionStatus: select => select(new Map([[fixture.id, { pendingInteraction: fixture.pending }]])),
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
