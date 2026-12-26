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

test('client module registers draft probe and speculative status in the composer dock', () => {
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
    'conversation.composer.dock',
    'conversation.input.overlay',
    'plugins.tab',
  ]);
  assert.equal(registrations.length, 3);

  const draft = registrations.find(({ options }) => options.id === 'dsh-speculative-draft');
  assert.ok(draft);
  assert.equal(draft.options.name, 'conversation.composer.dock');
  assert.equal(draft.options.order, 100);
  assert.equal(typeof draft.component, 'function');

  const status = registrations.find(({ options }) => options.id === 'dsh-speculative-predictive');
  assert.ok(status);
  assert.equal(status.options.name, 'conversation.input.overlay');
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
  const text = textOf(dashboard.component());
  assert.match(text, /Tracked saved ms 12\.500/);
  assert.match(text, /Scheduler work ms 981/);
  for (const expected of ['Speculative acceleration', 'v0.9.0-dev', 'Download diagnostics', 'Work overview', 'Current predictions', 'Next-step predictions', 'Personalization settings', 'Privacy & learning', 'Learned preferences', 'Technical details', 'Reuse caches', 'Prefetch jobs', 'Adaptive feedback', 'Prediction & adaptive control', 'Planning, scheduler & transactions', 'Recent scheduler jobs', 'Recent scheduler duration chart (ms, latest 8)', 'Task details (sanitized)', 'Tracked saved ms', 'Scheduler work ms', 'rule', '1.250']) {
    assert.equal(text.includes(expected), true, `missing ${expected}`);
  }
});

test('continuous typing still sends the latest draft by the 900ms max wait', async () => {
  const refs = [];
  let refIndex = 0;
  let cleanup = null;
  let scheduled = null;
  let sent = [];
  let state = { draft: 'abcd', draftRev: 1, phase: 'plain' };
  const realNow = Date.now;
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const realFetch = globalThis.fetch;
  let now = 1000;
  const fakeReact = {
    createElement: () => null,
    useRef(value) { if (!(refIndex in refs)) refs[refIndex] = { current: value }; return refs[refIndex++]; },
    useEffect(fn) { if (cleanup) cleanup(); cleanup = fn(); },
  };
  const mod = captured.factory(() => fakeReact);
  const registrations = [];
  mod.apply({ slots: { inject(name, cb) { return cb(); }, register(options, component) { registrations.push({ options, component }); return () => {}; } } });
  const draft = registrations.find(({ options }) => options.id === 'dsh-speculative-draft');
  Date.now = () => now;
  globalThis.setTimeout = (fn, ms) => { scheduled = { fn, ms }; return 1; };
  globalThis.clearTimeout = () => { scheduled = null; };
  globalThis.fetch = async (_url, options) => { sent.push(JSON.parse(options.body)); return { ok: true }; };
  try {
    const render = () => {
      refIndex = 0;
      draft.component({ sessionId: 's1', useInput: (selector) => selector(state) });
    };
    render();
    assert.equal(scheduled.ms, 350);
    now = 1500;
    state = { draft: 'abcde', draftRev: 2, phase: 'plain' };
    render();
    assert.equal(scheduled.ms, 350, 'debounce still waits for a quiet gap');
    now = 2000;
    state = { draft: 'abcdef', draftRev: 3, phase: 'plain' };
    render();
    assert.equal(scheduled.ms, 0, 'max wait forces latest draft out at 1000ms');
    scheduled.fn();
    await Promise.resolve();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].text, 'abcdef');
    assert.equal(sent[0].revision, 3);
  } finally {
    if (cleanup) cleanup();
    Date.now = realNow;
    globalThis.setTimeout = realSetTimeout;
    globalThis.clearTimeout = realClearTimeout;
    globalThis.fetch = realFetch;
  }
});

test('proactive hints stay session-scoped and report event lifecycle without premature acceptance', async () => {
  const stats = { nextIntent: { proactiveHints: true }, reuse: { exactHits: 1, rangeHits: 0 } };
  const sessions = {
    s1: { sessionId: 's1', revision: 7, predictions: [
      { id: 'n1', description: '继续创作德雷尔与奥古斯特的决战', confidence: 0.82, source: ['fiction'] },
      { id: 'n2', description: '低置信度建议', confidence: 0.3, source: ['fiction'] },
    ] },
    s2: { sessionId: 's2', revision: 3, predictions: [
      { id: 'c1', description: '检查 regionReuse 关闭后的回退行为', confidence: 0.79, source: ['coding'] },
    ], plans: [{ id: 'plan-2', intentId: 'c1', status: 'ready', tasks: [{ id: 't1', status: 'ready' }, { id: 't2', status: 'ready' }] }] },
  };
  const events = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target === '/api/speculative/stats') return { ok: false };
    if (target.startsWith('/api/speculative/next-intents')) {
      const sid = new URL('http://x' + target).searchParams.get('sessionId');
      return { ok: true, json: async () => sessions[sid] ?? { sessionId: sid, revision: null, predictions: [] } };
    }
    if (target === '/api/speculative/intent-feedback') {
      events.push(JSON.parse(options.body));
      return { ok: true, json: async () => ({ recorded: true }) };
    }
    return { ok: false };
  };
  try {
    let slots = [];
    let cursor = 0;
    let pendingEffects = [];
    let dirty = false;
    const fakeReact = {
      createElement(type, props, ...children) { return { type, props: props || {}, children: children.flat(Infinity) }; },
      useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], (value) => { slots[i] = typeof value === 'function' ? value(slots[i]) : value; dirty = true; }]; },
      useRef(initial) { const i = cursor++; if (!(i in slots)) slots[i] = { current: initial }; return slots[i]; },
      useEffect(fn, deps) { const i = cursor++; const prev = slots[i]; const same = prev && deps && prev.deps && deps.length === prev.deps.length && deps.every((value, index) => Object.is(value, prev.deps[index])); if (!same) pendingEffects.push({ i, fn, deps, prevCleanup: prev && prev.cleanup }); },
    };
    const mod = captured.factory(() => fakeReact);
    const registrations = [];
    mod.apply({ slots: { inject(name, cb) { return cb(); }, register(options, component) { registrations.push({ options, component }); return () => {}; } } });
    const status = registrations.find(({ options }) => options.id === 'dsh-speculative-predictive');
    slots[0] = stats;
    const flush = async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); };
    const render = async (props) => {
      for (let attempt = 0; attempt < 6; attempt += 1) {
        cursor = 0; pendingEffects = []; dirty = false;
        const tree = status.component(props);
        for (const pending of pendingEffects) {
          if (pending.i === 1) { slots[1] = { deps: pending.deps, cleanup: undefined }; continue; }
          if (typeof pending.prevCleanup === 'function') pending.prevCleanup();
          const cleanup = pending.fn();
          slots[pending.i] = { deps: pending.deps, cleanup };
        }
        await flush();
        if (!dirty) return tree;
      }
      throw new Error('render did not settle');
    };
    const buttonsOf = (node) => !node ? [] : typeof node !== 'object' ? [] : node.type === 'button' ? [node] : (node.children || []).flatMap(buttonsOf);
    const textOf = (node) => !node ? '' : typeof node !== 'object' ? String(node) : Array.isArray(node) ? node.map(textOf).join(' ') : (node.type === 'button' || node.type === 'span' || node.type === 'section' || node.type === 'div' ? textOf(node.children || []) : '');
    const propsFor = (sessionId, inputState, inputActions) => ({ sessionId, useInput: (selector) => selector(inputState), inputActions });
    let drafted = null;
    const input = { draft: '', phase: 'plain' };
    let active = await render(propsFor('s1', input, { setDraft: (text) => { drafted = text; } }));
    let buttons = buttonsOf(active);
    assert.ok(textOf(active).includes('Next steps'), 'redesigned suggestion card has a clear heading');
    assert.ok(buttons.some((b) => textOf(b).includes('继续创作德雷尔与奥古斯特的决战')));
    assert.equal(buttons.some((b) => textOf(b).includes('低置信度建议')), false);
    assert.equal(buttons.some((b) => b.props['aria-label'] === 'Dismiss suggestions'), true);
    buttons.find((b) => textOf(b).includes('继续创作德雷尔与奥古斯特的决战')).props.onClick();
    assert.equal(drafted, '继续创作德雷尔与奥古斯特的决战');
    assert.deepEqual(events.map((e) => e.event), ['displayed', 'clicked', 'inserted']);
    assert.equal(events.some((e) => e.outcome === 'accepted'), false, 'click/insert must not submit accepted outcome');

    input.draft = drafted;
    await render(propsFor('s1', input, { setDraft: () => { drafted = 'SHOULD_NOT_SET'; } }));
    input.draft = `${drafted}，请写得更克制`;
    await render(propsFor('s1', input, {}));
    input.phase = 'submitting';
    await render(propsFor('s1', input, {}));
    assert.deepEqual(events.map((e) => e.event), ['displayed', 'clicked', 'inserted', 'edited', 'submitted']);

    input.phase = 'plain'; input.draft = '';
    const switched = await render(propsFor('s2', input, { setDraft: (text) => { drafted = text; } }));
    buttons = buttonsOf(switched);
    assert.equal(buttons.some((b) => textOf(b).includes('继续创作德雷尔与奥古斯特的决战')), false, 'session A suggestion must not leak into session B');
    const codeButton = buttons.find((b) => textOf(b).includes('检查 regionReuse 关闭后的回退行为'));
    assert.ok(codeButton);
    assert.ok(textOf(codeButton).includes('Prepared 2/2'), 'progress comes from real plan task states');
    sessions.s2.plans[0].tasks.unshift({ capability: 'file.glob', status: 'discovered' });
    slots[0] = { ...stats };
    assert.match(textOf(await render(propsFor('s2', input, {}))), /Prepared 2\/2/);
    sessions.s2.plans = [{ ...sessions.s2.plans[0], status: 'expired' }];
    slots[0] = { ...stats };
    assert.doesNotMatch(textOf(await render(propsFor('s2', input, {}))), /Prepared|Preparing/);

    events.length = 0;
    const noHostActions = await render(propsFor('s2', input, {}));
    buttons = buttonsOf(noHostActions);
    buttons.find((b) => textOf(b).includes('检查 regionReuse 关闭后的回退行为')).props.onClick();
    const before = drafted;
    assert.deepEqual(events.map((e) => e.event), ['clicked', 'failed'], 'host without setDraft must not report inserted/accepted');
    assert.equal(drafted, before);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
