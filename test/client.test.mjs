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
    'conversation.composer.dock',
    'plugins.tab',
  ]);
  assert.equal(registrations.length, 3);

  const draft = registrations.find(({ options }) => options.id === 'dsh-speculative-draft');
  assert.ok(draft);
  assert.equal(draft.options.name, 'conversation.composer.dock');
  assert.equal(draft.options.order, 100);
  assert.equal(typeof draft.component, 'function');

  const status = registrations.find(({ options }) => options.id === 'dsh-speculative-status');
  assert.ok(status);
  assert.equal(status.options.name, 'conversation.composer.dock');
  assert.equal(status.options.order, 101);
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

  const status = registrations.find(({ options }) => options.id === 'dsh-speculative-status');
  assert.equal(textOf(status.component()), 'Speculative · reuse 3 · prefetched 2');

  const dashboard = registrations.find(({ options }) => options.id === 'dsh-speculative-dashboard');
  const text = textOf(dashboard.component());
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

test('proactive hints render only when enabled, stay quiet while typing, and fill editable draft on click', () => {
  const stats = {
    nextIntent: { proactiveHints: true, latestPredictions: [[{ id: 'p1', description: '检查相关测试与验收方式', confidence: 0.8, source: ['current-input'] }, { id: 'p2', description: '低置信度建议', confidence: 0.3, source: ['current-input'] }]] },
    reuse: { exactHits: 1, rangeHits: 0 },
  };
  let stateCalls = 0;
  let drafted = null;
  const fakeReact = {
    createElement(type, props, ...children) { return { type, props: props || {}, children: children.flat(Infinity) }; },
    useState() { stateCalls += 1; return stateCalls === 1 ? [stats, () => {}] : [false, () => {}]; },
    useEffect: () => {},
  };
  const mod = captured.factory(() => fakeReact);
  const registrations = [];
  mod.apply({ slots: { inject(name, cb) { return cb(); }, register(options, component) { registrations.push({ options, component }); return () => {}; } } });
  const status = registrations.find(({ options }) => options.id === 'dsh-speculative-status');
  const buttonsOf = (node) => !node ? [] : typeof node !== 'object' ? [] : node.type === 'button' ? [node] : (node.children || []).flatMap(buttonsOf);
  stateCalls = 0;
  const active = status.component({ useInput: (selector) => selector({ draft: '' }), inputActions: { setDraft: (text) => { drafted = text; } } });
  const buttons = buttonsOf(active);
  assert.ok(buttons.some((b) => b.children.includes('检查相关测试与验收方式')));
  assert.equal(buttons.some((b) => b.children.includes('低置信度建议')), false);
  assert.equal(buttons.some((b) => b.props['aria-label'] === '关闭建议'), true);
  buttons.find((b) => b.children.includes('检查相关测试与验收方式')).props.onClick();
  assert.equal(drafted, '检查相关测试与验收方式');
  stateCalls = 0;
  const whileTyping = status.component({ useInput: (selector) => selector({ draft: '用户正在输入' }), inputActions: { setDraft: () => { drafted = 'SHOULD_NOT_SET'; } } });
  assert.deepEqual(buttonsOf(whileTyping), []);
  assert.equal(drafted, '检查相关测试与验收方式');
});
