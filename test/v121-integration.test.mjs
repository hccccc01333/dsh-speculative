import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import { apply } from '../index.js';

async function until(check) {
  const start = performance.now();
  do {
    if (await check()) return;
    await setImmediate();
  } while (performance.now() - start < 1500);
  assert.fail('Timed out awaiting preparation');
}

function harness(t, config = {}, headless = false) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  const routes = new Map(), handlers = new Map();
  const agent = { id: 's:1' };
  const h = { agent, routes, version: 'original', identity: 'file-a', calls: [], cwd: process.cwd(), native: 0 };
  const definition = name => name === h.disabled ? undefined : { name, description: 'Read only' };
  const tools = {
    get: definition,
    getAll: () => h.definitions ?? (h.available ?? ['glob', 'read']).map(definition),
    async execute({ calls, signal }) {
      const { name, arguments: json } = calls[0];
      const args = JSON.parse(json);
      h.calls.push({ name, args, signal });
      await h.beforeReturn?.();
      let value;
      if (name === 'glob') value = { root: '.', paths: ['test/prefetch.test.mjs'] };
      else {
        const all = readFileSync(args.file_path, 'utf8').trimEnd().split(/\r?\n/);
        const lines = all.slice(0, args.limit).map((text, i) => ({ number: i + 1, text }));
        if (h.partial) lines.pop();
        value = { path: args.file_path, offset: 1, lines, totalLines: all.length };
      }
      return { results: [{ result: { isError: false, value } }] };
    },
  };
  apply({
    tools,
    provide(name, api) { if (name === 'speculativePrediction') h.prediction = api; },
    get(name) {
      if (name === 'llm') return h.llm;
      if (name === 'storageDomain') return h.storage;
      if (name === 'workingDirectory') return h.mounted ? { ensure: async () => h.cwd } : undefined;
      if (name === 'agents') return h.mounted ? { get: () => agent } : undefined;
      if (name === 'fs') return {
        resolve: async file => ({ targetKey: h.identity, file }),
        stat: async target => ({ type: 'file', version: h.versionFor?.(target.file) ?? h.version }),
      };
      if (name === 'connection' && !headless) return { fetch: { register(route) { routes.set(route.path, route); } } };
    },
    on(name, fn) {
      if (!handlers.has(name)) handlers.set(name, []);
      handlers.get(name).push(fn);
    },
    effect(fn) {
      const dispose = fn();
      if (typeof dispose === 'function') t.after(dispose);
    },
  }, { sequenceEnabled: false, ...config });
  // In the real web profile the host installs workingDirectory after apply().
  h.mounted = true;
  h.emit = (name, ...args) => handlers.get(name)?.forEach(fn => fn(...args));
  h.tool = (name, value, overrides = {}, isError = false) => h.emit('tools/result',
    { agent, name, toolStep: {}, ...overrides }, { isError, value });
  h.step = (turn, messages = [], step = 1, kind = 'enter') => handlers.get('agent/pre-step')[0](
    { agent, turn, step, signal: new AbortController().signal }, async () => ({ kind, messages }));
  h.end = (turn, kind = 'completed') => h.emit('session/event', agent, { type: 'turn/end', data: { turn, reason: { kind } } });
  h.fetch = async (name, payload, query = '') => {
    const route = routes.get('/api/speculative/' + name);
    const request = new Request('http://localhost' + route.path + '?sessionId=s%3A1' + query,
      payload ? { method: 'POST', headers: { 'content-type':'application/json' }, body: JSON.stringify(payload) } : {});
    return (await route.fetch(request)).json();
  };
  h.idle = async (text = '总结 test/fixtures/demo.txt 的内容') => {
    const submit = { sessionId: agent.id, instanceId: 'tab', phase: 'plain', revision: 1 };
    await h.fetch('draft', { ...submit, text, rawPhase: 'submitting' });
    h.emit('agent/inbox/claimed', { agent, message: { id: 'user-1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] }, turn: 1 });
    await h.fetch('draft', { ...submit, text: '', revision: 2 });
    h.emit('agent/status', { agent, status: 'running' });
    h.end(1);
    h.emit('agent/status', { agent, status: 'idle' });
    t.mock.timers.tick(1501);
    await until(async () => (await h.fetch('next-intents')).predictions.length);
  };
  h.done = () => until(async () => !(await h.fetch('stats')).idlePreparation.busy);
  h.formal = async (name = 'read', args = { file_path: path.resolve('test/fixtures/demo.txt'), offset: 1, limit: 2 }) => {
    const exec = { agent, name, arguments: args, definition: definition(name), signal: new AbortController().signal };
    return handlers.get('tools/execute').reduceRight((next, fn) => () => fn(exec, next),
      async () => { h.native++; return h.nativeRead ? h.nativeRead() : { isError: false, value: 'native' }; })();
  };
  return h;
}

test('live read reference is independently reusable and invalidated on identity change despite identical bytes/version', async t => {
  const h = harness(t);
  await h.idle();
  await h.done();
  const data = await h.fetch('next-intents');
  assert.ok(data.plans.length > 1 && data.plans.every(p => p.status === 'ready'));
  assert.equal(data.workspaceId.includes(process.cwd()), false);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].args.limit, 96);
  assert.deepEqual((await h.formal()).value.lines.map(l => l.text), ['alpha', 'beta']);
  assert.equal(h.native, 0);
  h.identity = 'recreated';
  assert.equal((await h.formal()).value, 'native');
  assert.equal(h.native, 1);
  assert.equal((await h.fetch('next-intents')).plans[0].status, 'expired');
});

for (const field of ['version', 'disabled', 'cwd']) {
  test('next-intents revokes readiness after a change to ' + field, async t => {
    const h = harness(t);
    await h.idle();
    await h.done();
    assert.equal((await h.fetch('next-intents')).plans[0].status, 'ready');
    h[field] = { version: null, disabled: 'read', cwd: path.dirname(process.cwd()) }[field];
    const p = (await h.fetch('next-intents')).plans[0];
    assert.equal(p.status, 'expired');
    assert.equal(p.requirements[0].coverage, 0);
    assert.equal((await h.formal()).value, 'native');
  });
}

test('partial tool response never enters either preparation evidence or formal read cache', async t => {
  const h = harness(t);
  h.partial = true;
  await h.idle();
  await h.done();
  assert.equal((await h.fetch('next-intents')).plans[0].status, 'failed');
  assert.equal((await h.fetch('stats')).reuse.entries, 0);
  assert.equal((await h.formal()).value, 'native');
});

test('a ready idle read survives typing, submission and composer reset until the next formal call', async t => {
  const h = harness(t);
  await h.idle();
  await h.done();
  assert.equal((await h.fetch('next-intents')).plans[0].status, 'ready');
  const draft = { sessionId: 's:1', instanceId: 'tab', revision: 3, phase: 'plain', text: '再读两行' };
  await h.fetch('draft', draft);
  await h.fetch('draft', { ...draft, phase: 'busy', rawPhase: 'submitting', text: '' });
  await h.fetch('draft', { ...draft, revision: 4, text: '' });
  h.emit('agent/status', { agent: { id: 's:1' }, status: 'running' });
  assert.deepEqual((await h.formal()).value.lines?.map(l => l.text), ['alpha', 'beta']);
  assert.equal(h.native, 0);
  assert.equal((await h.fetch('stats')).feedback['intent-plan'].hits, 1);
});

test('cancel endpoint reaches the scheduled tool only after the last consumer leaves', async t => {
  const h = harness(t);
  const wait = Promise.withResolvers();
  h.beforeReturn = () => wait.promise;
  await h.idle();
  await until(() => h.calls.length === 1);
  const { plans } = await h.fetch('next-intents');
  const taskId = plans[0].tasks[0].id;
  const cancel = intentId => h.fetch('prepare/cancel', { sessionId: 's:1', taskId, intentId });
  for (const p of plans.slice(0, -1)) assert.equal((await cancel(p.intentId)).status, 'shared');
  assert.equal(h.calls[0].signal.aborted, false);
  assert.equal((await cancel(plans.at(-1).intentId)).status, 'requested');
  assert.equal(h.calls[0].signal.aborted, true);
  wait.resolve();
  await h.done();
  assert.equal((await cancel(plans.at(-1).intentId)).status, 'stopped');
  const stats = await h.fetch('stats');
  assert.equal(stats.scheduler.cancelled, 1);
  assert.equal(stats.reuse.entries, 0);
  assert.equal(stats.prefetch.active, 0);
});

test('session disposal interrupts background preparation and suppresses late publication', async t => {
  const h = harness(t);
  const wait = Promise.withResolvers();
  h.beforeReturn = () => wait.promise;
  await h.idle();
  await until(() => h.calls.length === 1);
  h.emit('session/disposed', { id: 's:1' });
  assert.equal(h.calls[0].signal.aborted, true);
  wait.resolve();
  await h.done();
  assert.deepEqual((await h.fetch('next-intents')).plans, []);
  assert.equal((await h.fetch('stats')).reuse.entries, 0);
});

test('idle test discovery uses the guarded adapter and never answers a formal glob', async t => {
  const h = harness(t);
  await h.idle('检查 src/prefetch.js 的测试');
  await h.done();
  assert.deepEqual(h.calls.map(c => c.name), ['glob', 'read']);
  assert.deepEqual(h.calls[0].args, { pattern: 'test/prefetch.test.*' });
  assert.equal(h.calls[1].args.file_path, path.resolve('test/prefetch.test.mjs'));
  assert.equal(h.calls[1].args.limit, 128);
  assert.equal((await h.fetch('next-intents')).plans[0].status, 'ready');
  assert.equal((await h.formal('glob', h.calls[0].args)).value, 'native');
  assert.equal((await h.formal('read', h.calls[1].args)).value.lines.length, 128);
  assert.equal(h.native, 1);
});

test('missing glob stops the chain before any read', async t => {
  const h = harness(t);
  h.disabled = 'glob';
  await h.idle('检查 src/prefetch.js 的测试');
  await h.done();
  assert.deepEqual(h.calls, []);
  assert.equal((await h.fetch('next-intents')).plans[0].status, 'failed');
});

test('with one slot the dependency chain is skipped without a direct read fallback', async t => {
  const h = harness(t, { maxPrefetch: 1 });
  await h.idle('检查 src/prefetch.js 的测试');
  await h.done();
  assert.deepEqual(h.calls, []);
  assert.equal((await h.fetch('next-intents')).plans[0].status, 'skipped');
});

test('identity replacement during the native operation blocks publication', async t => {
  const h = harness(t);
  h.beforeReturn = () => { h.identity = 'replacement'; };
  await h.idle();
  await h.done();
  assert.equal((await h.fetch('next-intents')).plans[0].status, 'failed');
  assert.equal((await h.fetch('stats')).reuse.entries, 0);
});

test('typing aborts an active preparation without affecting a formal call', async t => {
  const h = harness(t);
  const wait = Promise.withResolvers();
  h.beforeReturn = () => wait.promise;
  await h.idle();
  await until(() => h.calls.length === 1);
  await h.fetch('draft', { sessionId: 's:1', instanceId: 'tab', phase: 'plain', revision: 3, text: '新' });
  assert.equal(h.calls[0].signal.aborted, true);
  wait.resolve();
  await h.done();
  assert.equal((await h.fetch('stats')).reuse.entries, 0);
  assert.equal((await h.formal()).value, 'native');
});

test('shadow mode calculates candidates without publishing or executing tasks', async t => {
  const h = harness(t, { nextIntentMode: 'shadow' });
  await h.idle();
  await h.done();
  assert.deepEqual(h.calls, []);
  assert.deepEqual((await h.fetch('next-intents')).plans, []);
  assert.equal((await h.fetch('stats')).idlePreparation.shadowed, 1);
});

test('dashboard applies the concurrency cap, respects suggestion learning opt-out and clears inactive plans', async t => {
  const h = harness(t);
  await h.fetch('settings', { mode: 'aggressive', backgroundConcurrency: 1, localLearning: false });
  assert.equal((await h.fetch('stats')).settings.maxPrefetch, 1);
  await h.idle();
  await h.done();
  const [prediction] = (await h.fetch('next-intents')).predictions;
  for (const event of ['displayed', 'clicked', 'inserted', 'submitted']) {
    await h.fetch('intent-feedback', { sessionId: 's:1', intentId: prediction.id, event });
  }
  assert.equal((await h.fetch('stats')).nextIntent.learning.learnedKeys, 0);
  await h.fetch('settings', { mode: 'conservative' });
  assert.deepEqual((await h.fetch('next-intents')).plans, []);
  await h.fetch('settings', { mode: 'balanced', backgroundConcurrency: 2 });
  assert.equal((await h.fetch('stats')).settings.maxPrefetch, 2);
});

test('input progress is scoped to the current draft and cleared when its read goes stale', async t => {
  const h = harness(t);
  const draft = { sessionId: 's:1', instanceId: 'tab', phase: 'plain', revision: 7, text: '请读取 test/fixtures/demo.txt' };
  const query = (rev = 7, tab = 'tab') => h.fetch('next-intents', null, '&draftRevision=' + rev + '&draftInstance=' + tab);
  const gate = Promise.withResolvers();
  h.beforeReturn = () => gate.promise;
  await h.fetch('draft', draft);
  await until(() => h.calls.length);
  assert.equal((await query()).draftPreview.state, 'preparing');
  assert.equal((await query(6)).draftPreview, undefined);
  assert.equal((await query(7, 'other')).draftPreview, undefined);
  gate.resolve();
  await until(async () => !(await h.fetch('stats')).prefetch.active);
  assert.equal((await query()).draftPreview.state, 'ready');
  assert.equal((await query()).draftPreview.files, undefined);
  h.identity = 'file-b';
  assert.equal((await query()).draftPreview.state, 'idle');
  await h.fetch('draft', { ...draft, text: '另一个问题', revision: 8 });
  assert.equal((await query()).draftPreview, undefined);
  assert.equal((await query(8)).draftPreview.state, 'idle');
  assert.equal(JSON.stringify(await h.fetch('stats')).includes('另一个问题'), false);
});

test('3.0 exposes validated filenames only to the matching draft while proactive suggestions are enabled', async t => {
  const h = harness(t, { proactiveHints: true });
  const query = () => h.fetch('next-intents', null, '&draftRevision=8&draftInstance=owner');
  await h.fetch('draft', { sessionId: 's:1', instanceId: 'owner', phase: 'plain', revision: 8, text: '请读取 test/fixtures/demo.txt' });
  await until(() => h.calls.length);
  await until(async () => !(await h.fetch('stats')).prefetch.active);
  assert.deepEqual((await query()).draftPreview.files, ['demo.txt']);
  assert.equal((await h.fetch('next-intents')).draftPreview?.files, undefined);
  assert.equal((await h.fetch('next-intents', null, '&draftRevision=8&draftInstance=another')).draftPreview, undefined);
  h.identity = 'stale';
  assert.equal((await query()).draftPreview.files, undefined);
});

test('sending, rejected messages and synthetic messages cannot confirm a draft or award a preference', async t => {
  const h = harness(t);
  await h.idle('请解释递归原理');
  await h.done();
  const [item] = (await h.fetch('next-intents')).predictions;
  const sessionId = 's:1';
  const text = item.description + '，分两步';
  const draft = { sessionId, instanceId: 'tab', revision: 4, text, phase: 'plain' };
  for (const event of ['displayed', 'clicked', 'inserted', 'edited']) {
    await h.fetch('intent-feedback', { sessionId, intentId: item.id, event });
  }
  await h.fetch('draft', draft);
  await h.fetch('draft', { ...draft, phase: 'busy', rawPhase: 'sending' });
  await h.fetch('draft', draft);
  const message = { role: 'user', id: 'user-2', source: { kind: 'user' }, content: [{ type: 'text', text }] };
  const claim = msg => h.emit('agent/inbox/claimed', { agent: { id: sessionId }, message: msg, turn: 2 });
  claim({ ...message, source: { kind: 'system' } });
  assert.equal((await h.fetch('intent-feedback', { sessionId, intentId: item.id, event: 'submitted' })).recorded, false);
  const before = (await h.fetch('stats')).nextIntent;
  assert.equal(before.learning.confirmedSubmissions, 1);
  assert.equal(before.feedback.submitted, 0);
  claim(message);
  claim(message);
  assert.equal((await h.fetch('stats')).nextIntent.learning.accepted, 0);
  h.end(2);
  await setImmediate();
  const after = (await h.fetch('stats')).nextIntent;
  assert.equal(after.learning.confirmedSubmissions, 2);
  assert.equal(after.feedback.submitted, 1);
  assert.equal(after.feedback.naturalHits, 0);
  assert.equal(after.learning.accepted, 1);
  assert.deepEqual((await h.fetch('next-intents')).predictions, []);
});

test('draft-bound suggestions cannot cross workspaces or reveal previous file hints', async t => {
  const h = harness(t);
  await h.idle();
  await h.done();
  const get = () => h.fetch('next-intents', null, '&draftRevision=2&draftInstance=tab');
  assert.ok((await get()).predictions.length);
  h.cwd = path.dirname(process.cwd());
  const stale = await get();
  assert.deepEqual(stale.predictions, []);
  assert.deepEqual(stale.plans, []);
  assert.equal(stale.draftPreview, undefined);
});

test('emptying a draft aborts its retained in-flight read and never shows stale progress', async t => {
  const h = harness(t);
  const draft = { sessionId: 's:1', instanceId: 'tab', phase: 'plain', revision: 1, text: '请读取 test/fixtures/demo.txt' };
  const gate = Promise.withResolvers();
  h.beforeReturn = () => gate.promise;
  await h.fetch('draft', draft);
  await until(() => h.calls.length === 1);
  await h.fetch('draft', { ...draft, revision: 2, text: '' });
  assert.equal(h.calls[0].signal.aborted, true);
  gate.resolve();
  await until(async () => !(await h.fetch('stats')).scheduler.active);
  assert.equal((await h.fetch('next-intents')).draftPreview.state, 'idle');
  assert.equal((await h.fetch('stats')).prefetch.stored, 0);
});

test('idle plans distinguish a dispatched read from merely queued tasks', async t => {
  const h = harness(t);
  const gate = Promise.withResolvers();
  h.beforeReturn = () => gate.promise;
  await h.idle();
  await until(() => h.calls.length === 1);
  const task = (await h.fetch('next-intents')).plans[0].tasks[0];
  assert.equal(task.started, true);
  assert.equal(task.status, 'preparing');
  gate.resolve();
  await h.done();
  assert.equal((await h.fetch('next-intents')).plans[0].status, 'ready');
});

test('canvas controls retain a single real read for merged consumers and abort only after the last leaves', async t => {
  const h = harness(t);
  const wait = Promise.withResolvers();
  h.beforeReturn = () => wait.promise;
  await h.idle();
  await until(() => h.calls.length === 1);
  let data = await h.fetch('canvas');
  const post = async (action, ids) => {
    data = await h.fetch('canvas', { revision: data.revision, action, ids });
    assert.equal(data.result, 'ok');
  };
  assert.equal(data.materials.length, 1);
  assert.equal(data.materials[0].status, 'preparing');
  const roots = data.branches.map(b => b.id);
  assert.deepEqual(data.materials[0].owners, roots);
  await post('merge', roots.slice(0, 2));
  const merged = data.branches.at(-1);
  for (const id of roots) await post('cancel', [id]);
  assert.equal(h.calls[0].signal.aborted, false);
  assert.deepEqual(data.materials[0].owners, [merged.id]);
  await post('cancel', [merged.id]);
  assert.equal(h.calls[0].signal.aborted, true);
  assert.deepEqual(data.materials, []);
  assert.deepEqual((await h.fetch('next-intents')).predictions, []);
  wait.resolve();
  await h.done();
  assert.equal(h.calls.length, 1);
  assert.equal((await h.fetch('stats')).reuse.entries, 0);
});

test('canvas checks file identity on restore and never exports goal or content to diagnostics', async t => {
  const h = harness(t);
  await h.idle('总结 test/fixtures/demo.txt 的内容 PRIVATE_CANVAS');
  await h.done();
  const live = await h.fetch('canvas');
  assert.ok(live.branches.every(b => b.status === 'ready' && b.shared));
  assert.ok(!JSON.stringify(live).includes('alpha'));
  const ids = [live.branches[0].id];
  const closed = await h.fetch('canvas', { revision: live.revision, text: '这个不用准备', ids });
  h.identity = 'other';
  const restored = await h.fetch('canvas', { revision: closed.revision, text: '回到刚才那个方向' });
  assert.equal(restored.result, 'ok');
  assert.equal(restored.priority, ids[0]);
  assert.ok(restored.branches.every(b => b.status === 'expired'));
  assert.equal((await h.formal()).value, 'native');
  assert.equal(h.calls.length, 1);
  for (const api of ['stats', 'diagnostics']) assert.ok(!JSON.stringify(await h.fetch(api)).includes('PRIVATE_CANVAS'));
  h.cwd = path.dirname(process.cwd());
  assert.deepEqual((await h.fetch('canvas')).branches, []);
  h.cwd = process.cwd();
  const cleared = await h.fetch('privacy/clear', {});
  assert.equal((await h.fetch('canvas')).goal, undefined);
  assert.equal(cleared.learning.sessions, 0, 'no old goal left to regenerate on idle');
});

test('canvas exposes discovery dependencies once and clears on disposal', async t => {
  const h = harness(t);
  await h.idle('检查 src/prefetch.js 的测试');
  await h.done();
  const live = await h.fetch('canvas');
  const [glob, read] = live.materials;
  assert.equal(glob.capability, 'file.glob');
  assert.equal(read.capability, 'file.read');
  assert.deepEqual(read.dependsOn, [glob.id]);
  assert.equal(read.status, 'ready');
  h.emit('session/disposed', { id: 's:1' });
  assert.deepEqual((await h.fetch('canvas')).branches, []);
});

test('canvas replay only advances on confirmed messages and reports actual learning', async t => {
  const h = harness(t);
  await h.idle();
  await h.done();
  const first = await h.fetch('canvas');
  const text = first.branches[0].label;
  await h.fetch('draft', { sessionId: 's:1', instanceId: 'tab', phase: 'plain', revision: 3, text });
  assert.deepEqual((await h.fetch('canvas')).replay, []);
  const message = { role: 'user', id: 'next', source: { kind: 'user' }, content: [{ type: 'text', text }] };
  for (let i = 0; i < 2; i++) h.emit('agent/inbox/claimed', { agent: { id: 's:1' }, message, turn: 2 });
  assert.equal((await h.fetch('canvas')).replay[0].suggestions[0].learned, false);
  h.end(2);
  await setImmediate();
  const next = await h.fetch('canvas');
  assert.equal(next.replay.length, 1);
  assert.equal(next.replay[0].actual, text);
  assert.equal(next.replay[0].suggestions[0].outcome, 'hit');
  assert.equal(next.replay[0].suggestions[0].learned, true);
  assert.equal(next.replay[0].suggestions[0].status, 'ready');
  assert.deepEqual(next.materials, []);
  assert.equal((await h.fetch('canvas', { revision: first.revision, action: 'fold' })).result, 'stale');
  assert.equal((await h.fetch('canvas')).folded, false);
});

test('restoring a detached branch rejoins its original live read without a second operation', async t => {
  const h = harness(t);
  const wait = Promise.withResolvers();
  h.beforeReturn = () => wait.promise;
  await h.idle();
  await until(() => h.calls.length === 1);
  const initial = await h.fetch('canvas');
  const ids = [initial.branches[0].id];
  const detached = await h.fetch('canvas', { revision: initial.revision, action: 'cancel', ids });
  assert.ok(!detached.materials[0].owners.includes(ids[0]));
  const restored = await h.fetch('canvas', { revision: detached.revision, action: 'restore', ids });
  assert.deepEqual(restored.materials, initial.materials);
  assert.equal(restored.branches[0].status, 'preparing');
  wait.resolve();
  await h.done();
  assert.equal((await h.fetch('canvas')).branches[0].status, 'ready');
  assert.equal(h.calls.length, 1);
});

test('negated directions and short acknowledgments do not falsely count as adoption', async t => {
  const h = harness(t);
  await h.idle();
  await h.done();
  const initial = await h.fetch('canvas');
  for (const text of ['不要' + initial.branches[0].label, '好的']) {
    h.emit('agent/inbox/claimed', { agent: { id: 's:1' },
      message: { id: text, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] } });
    const [entry] = (await h.fetch('canvas')).replay;
    assert.equal(entry.actual, text);
    assert.ok(entry.suggestions.every(b => b.outcome !== 'hit' && !b.learned));
  }
  assert.equal((await h.fetch('stats')).nextIntent.learning.accepted, 0);
});

test('canvas stays empty on drafts, disabled next intent and non-user claims', async t => {
  const h = harness(t, { nextIntentMode: 'off' });
  const text = '总结 test/fixtures/demo.txt 的内容';
  await h.fetch('draft', { sessionId: 's:1', instanceId: 'tab', phase: 'plain', revision: 1, text });
  assert.deepEqual((await h.fetch('canvas')).branches, []);
  for (const kind of ['system', 'user']) {
    h.emit('agent/inbox/claimed', { agent: { id: 's:1' }, message: { role: 'user', id: kind, source: { kind }, content: [{ type: 'text', text }] } });
    assert.deepEqual((await h.fetch('canvas')).branches, []);
  }
});

test('canvas replay and feedback ignore the previous goal copied into an adopted draft', async t => {
  const h = harness(t);
  await h.idle('总结 test/fixtures/demo.txt 的内容\n总结 demo.txt 的要点与关键结论');
  await h.done();
  const initial = await h.fetch('canvas');
  assert.ok(initial.goal.includes(initial.branches[0].label));
  const text = initial.goal + '\n' + initial.branches[2].label;
  h.emit('agent/inbox/claimed', { agent: { id: 's:1' },
    turn: 2, message: { id: 'adopted', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] } });
  h.end(2);
  await setImmediate();
  const [entry] = (await h.fetch('canvas')).replay;
  assert.equal(entry.actual, text);
  assert.deepEqual(entry.suggestions.map(s => s.outcome), ['unused', 'unused', 'hit']);
  assert.deepEqual(entry.suggestions.map(s => s.learned), [false, false, true]);
});

function advisory(h) {
  const sessionId = 's:1', instanceId = 'editor';
  let revision = 0, turn = 0;
  const preview = async (text, rawPhase = 'plain') => {
    await h.fetch('draft', { sessionId, instanceId, revision: ++revision, phase: 'plain', rawPhase, text });
    return (await h.fetch('next-intents', null, '&draftInstance=editor&draftRevision=' + revision)).draftPreview?.guidance;
  };
  const confirm = async (text, kind = 'user') => {
    h.emit('agent/inbox/claimed', { agent: { id: sessionId }, message: {
      id: 'turn-' + ++turn, role: 'user', source: { kind }, content: [{ type: 'text', text }] } });
    await setImmediate();
  };
  const reply = async (hint, action, overrides) => (await h.fetch('guidance', {
    sessionId, instanceId, revision, token: hint.token, action, ...overrides,
  })).valid;
  return { preview, confirm, reply };
}

test('guidance is opt-in, scoped to the current ordinary draft and absent from diagnostics', async t => {
  const h = harness(t);
  const { preview, confirm, reply } = advisory(h);
  assert.equal(await preview('请帮我写周报'), undefined);
  await h.fetch('settings', { proactiveHints: true });
  await confirm('周报面向团队，PRIVATE_SCOPE');
  const hint = await preview('请帮我写周报');
  assert.equal(hint.kind, 'recall');
  assert.match(hint.insert, /团队/);
  assert.equal((await h.fetch('next-intents')).draftPreview?.guidance, undefined);
  assert.equal(await reply(hint, 'verify'), true);
  for (const overrides of [{ sessionId: 'other' }, { instanceId: 'old' }, { revision: 0 }, { token: 'other' }]) {
    assert.equal(await reply(hint, 'dismiss', overrides), false);
  }
  assert.equal(await reply(hint, 'accept'), false);
  assert.equal(await preview('请帮我写周报', 'sending'), undefined);
  assert.equal(await reply(hint, 'verify'), false);
  for (const api of ['stats', 'diagnostics']) {
    const dumped = JSON.stringify(await h.fetch(api));
    assert.ok(!dumped.includes('PRIVATE_SCOPE') && !dumped.includes(hint.token));
  }
  assert.deepEqual(h.calls, []);
});

test('guidance learns nothing on drafts, synthetic turns, verify or correction until the next real claim', async t => {
  const h = harness(t, { proactiveHints: true });
  const { preview, confirm, reply } = advisory(h);
  await preview('用第三人称写小说');
  await confirm('用第三人称写小说', 'system');
  assert.equal((await preview('请续写下一章')).kind, 'need');
  await confirm('这篇小说用第一人称写');
  const hint = await preview('请续写下一章');
  assert.equal(await reply(hint, 'verify'), true);
  assert.equal(await reply(hint, 'correct'), true);
  assert.deepEqual(await preview('请接着续写下一章'), { muted: true });
  assert.equal((await h.fetch('stats')).nextIntent.learning.confirmedSubmissions, 1);
  assert.equal((await preview('请用第三人称续写故事')).kind, 'divergence');
  await confirm('纠正，小说改用第三人称');
  assert.equal((await preview('请用第一人称续写故事')).kind, 'correction');
  await h.fetch('settings', { localLearning: false });
  await confirm('纠正，小说改用第三人称');
  assert.equal((await preview('请用第一人称续写故事')).kind, 'divergence');
});

test('privacy, workspace, settings and turn changes invalidate outstanding guidance tokens', async t => {
  const h = harness(t, { proactiveHints: true });
  const { preview, confirm, reply } = advisory(h);
  const draft = '请起草销售周报';
  await confirm('周报写给客户');
  let hint = await preview(draft);
  await confirm('周报改为面向团队');
  assert.equal(await reply(hint, 'verify'), false);
  hint = await preview(draft);
  assert.match(hint.insert, /团队/);
  h.cwd = path.dirname(process.cwd());
  assert.equal(await reply(hint, 'verify'), false);
  assert.equal((await preview(draft)).kind, 'need');
  hint = await preview(draft);
  await h.fetch('privacy/clear', {});
  assert.equal(await reply(hint, 'verify'), false);
  hint = await preview(draft);
  await h.fetch('settings', { proactiveHints: false });
  assert.equal(await reply(hint, 'verify'), false);
  assert.equal(await preview(draft), undefined);
  await h.fetch('settings', { proactiveHints: true });
  hint = await preview(draft);
  h.emit('session/disposed', { id: 's:1' });
  assert.equal(await reply(hint, 'verify'), false);
});

for (const nextIntentMode of ['off', 'shadow']) {
  test('draft checks stay silent in ' + nextIntentMode + ' mode even with hints enabled', async t => {
    const { preview, confirm, reply } = advisory(harness(t, { proactiveHints: true, nextIntentMode }));
    await confirm('周报面向客户');
    assert.equal(await preview('请写本周周报'), undefined);
    assert.equal(await reply({ token: 'stale' }, 'verify'), false);
  });
}

function memoryTurns(h) {
  let turn = 0;
  return async (text, kind = 'completed') => {
    h.emit('agent/inbox/claimed', { agent: { id: 's:1' }, turn: ++turn,
      message: { id: 'm' + turn, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] } });
    h.end(turn, kind);
    await setImmediate();
    return h.fetch('canvas');
  };
}

test('only real completed turns train transitions and influence idle prediction order', async t => {
  const h = harness(t);
  const submit = memoryTurns(h);
  const pair = ['请解释递归原理', '出一道练习题'];
  for (const text of [...pair, ...pair]) await submit(text);
  const view = await submit(pair[0]);
  assert.equal(view.memory.pattern.count, 2);
  assert.equal(view.memory.next.id, 'exercise');
  assert.match(view.branches.find(b => b.id === view.director.learnedBranch).label, /练习/);
  h.emit('agent/status', { agent: { id: 's:1' }, status: 'running' });
  h.emit('agent/status', { agent: { id: 's:1' }, status: 'idle' });
  t.mock.timers.tick(1501);
  await until(async () => (await h.fetch('next-intents')).predictions.length);
  const [next] = (await h.fetch('next-intents')).predictions;
  assert.equal(next.type, 'exercise');
  assert.ok(next.source.includes('session-transition'));
  assert.equal(h.calls.length, 0);
  const request = await submit('以后都按这个流程来');
  assert.equal(request.memory.requested, true);
  assert.equal(request.memory.pattern.count, 2);
  assert.equal(request.memory.workflow, undefined);
  assert.equal(request.memory.saved, undefined);
  const aborted = await submit('分析上次的报告', 'aborted');
  assert.equal(aborted.memory.inbox[0].kind, 'resume');
  assert.equal(aborted.memory.next, undefined);
  const resumed = await submit('继续上次的任务\n分析上次的报告');
  assert.equal(resumed.memory.inbox.length, 0);
  h.cwd = path.dirname(process.cwd());
  assert.equal((await h.fetch('canvas')).memory, undefined);
});

test('aborted adoption never increments positive preference or marks the replay learned', async t => {
  const h = harness(t);
  await h.idle(); await h.done();
  const first = await h.fetch('canvas');
  h.emit('agent/inbox/claimed', { agent: { id: 's:1' }, turn: 2, message: {
    id: 'user-2', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: first.branches[0].label }] } });
  h.end(1); h.end(2, 'aborted'); h.end(2);
  await setImmediate();
  const view = await h.fetch('canvas');
  assert.equal(view.replay[0].suggestions[0].learned, false);
  assert.equal((await h.fetch('stats')).nextIntent.learning.accepted, 0);
  assert.equal(view.memory.inbox.length, 1);
});

test('workflow editing, cross-session save and privacy clear have separate effects and stale guards', async t => {
  const h = harness(t);
  let saved = {}, writes = 0;
  h.storage = { open: async () => ({ global: { get: () => saved, set: async next => { saved = next; writes++; } }, close() {} }) };
  const submit = memoryTurns(h);
  await submit('请总结这篇文章');
  const current = await submit('整理成对比表格');
  const command = (view, action, fields) => h.fetch('canvas', { revision: view.revision,
    memory: { token: view.memory.token, action, ...fields } });
  const kept = await command(current, 'keep', { id: current.branches[0].id });
  assert.equal(kept.memory.inbox.length, 1);
  assert.equal((await command(current, 'keep', { id: current.branches[0].id })).result, 'stale');
  const steps = ['Unique PRIVATE_STEP', 'Check the evidence'];
  const edited = await command(kept, 'workflow', { steps });
  assert.deepEqual(edited.memory.workflow, steps);
  assert.equal(writes, 0);
  assert.equal((await command(edited, 'save')).result, 'stale');
  assert.equal((await command(current, 'save', { confirm: true })).result, 'stale');
  assert.equal(writes, 0);
  const confirmed = await command(edited, 'save', { confirm: true, steps: ['forged','payload'] });
  assert.equal(writes, 1);
  assert.deepEqual(confirmed.memory.saved, steps);
  for (const api of ['stats', 'diagnostics']) assert.ok(!JSON.stringify(await h.fetch(api)).includes('PRIVATE_STEP'));
  await h.fetch('settings', { localLearning: false });
  assert.equal((await h.fetch('canvas')).memory, undefined);
  await h.fetch('settings', { localLearning: true });
  const fresh = await submit('请解释算法原理');
  assert.deepEqual(fresh.memory.saved, steps);
  assert.equal(fresh.memory.workflow, undefined);
  assert.deepEqual(fresh.memory.inbox, []);
  assert.equal((await h.fetch('privacy/clear', {})).cleared, true);
  assert.deepEqual(saved, {});
  await command(edited, 'save', { confirm: true });
  assert.deepEqual(saved, {});
  assert.equal((await submit('总结这篇文章')).memory.saved, undefined);
});

test('local learning, off and shadow modes suppress workflow capture', async t => {
  for (const mode of ['off','shadow','local']) {
    await t.test(mode, async sub => {
      const h = harness(sub, { nextIntentMode: mode });
      if (mode === 'local') await h.fetch('settings', { localLearning: false });
      const submit = memoryTurns(h);
      assert.equal((await submit('分析上次的报告','aborted')).memory, undefined);
    });
  }
});

test('repeated interruptions keep one full adopted goal, including constraints, until the retry succeeds', async t => {
  const h = harness(t);
  const submit = memoryTurns(h);
  const goal = '请总结这份文档，保留原始标题';
  const first = await submit(goal);
  const kept = await h.fetch('canvas', { revision: first.revision, memory: {
    token: first.memory.token, action: 'keep', id: first.branches[2].id,
  } });
  const original = kept.memory.inbox[0].text;
  assert.ok(original.startsWith(goal + '\n'));
  const interrupted = await submit(original, 'aborted');
  assert.deepEqual(interrupted.memory.inbox.map(row => [row.kind, row.text]), [['resume', original]]);
  const prefix = '请重新核对当前材料，继续未完成的任务：\n';
  for (const intro of [prefix, 'Recheck current materials and resume:\n']) {
    const again = await submit(intro + original, 'aborted');
    assert.deepEqual(again.memory.inbox.map(row => row.text), [original]);
  }
  assert.equal((await submit(prefix + original)).memory.inbox.length, 0);
});

test('a short recognized action updates the active goal and opens recovery even on the first turn', async t => {
  const submit = memoryTurns(harness(t));
  const first = await submit('总结', 'aborted');
  assert.equal(first.goal, '总结');
  assert.equal(first.memory.inbox[0].text, '总结');
  const next = await submit('举例');
  assert.equal(next.goal, '举例');
  assert.equal((await submit('好的')).goal, '举例');
});

function claim(h, turn, text) {
  h.emit('agent/inbox/claimed', { agent: h.agent, turn,
    message: { id: 'turn-' + turn, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] } });
}

test('2.0 follows a draft through dispatch, manual priority, actual service, replay and reset', async t => {
  const h = harness(t, { proactiveHints: true });
  const input = { sessionId: 's:1', instanceId: 'tab', phase: 'plain', revision: 1 };
  const text = '请分析 test/fixtures/demo.txt 的内容，比较几种优化方案';
  const gate = Promise.withResolvers();
  h.beforeReturn = () => gate.promise;
  await h.fetch('draft', { ...input, text });
  await until(() => h.calls.length > 0);
  const preview = () => h.fetch('next-intents', null, '&draftRevision=1&draftInstance=tab');
  assert.equal((await preview()).draftPreview.state, 'preparing');
  gate.resolve();
  await until(async () => (await preview()).draftPreview.state === 'ready');
  assert.equal((await h.fetch('canvas')).activity, undefined);
  await h.idle(text);
  await h.done();
  const first = await h.fetch('canvas');
  const chosen = first.branches[1];
  const view = await h.fetch('canvas', { action: 'prioritize', ids: [chosen.id], revision: first.revision });
  assert.equal(view.activity.adjustments, 1);
  const next = await h.fetch('next-intents');
  assert.equal(next.director.preferred, next.predictions[0].id);
  assert.equal(next.predictions[0].description, chosen.label);
  const feedback = { sessionId: 's:1', intentId: next.director.preferred, event: 'dismissed' };
  assert.equal((await h.fetch('intent-feedback', { ...feedback, revision: first.revision })).recorded, false);
  assert.equal(view.activity.preparedHits, 0);
  claim(h, 2, chosen.label);
  assert.deepEqual((await h.formal()).value.lines.map(l => l.text), ['alpha', 'beta']);
  h.identity = 'replacement';
  assert.equal((await h.formal()).value, 'native');
  h.end(2);
  await setImmediate();
  const done = await h.fetch('canvas');
  assert.equal(done.activity.outcome, 'completed');
  assert.equal(done.activity.range, 1);
  assert.equal(done.activity.native, 1);
  assert.equal(done.activity.preparedHits, 1);
  assert.ok(Number.isFinite(done.activity.elapsedMs));
  assert.equal(done.replay[0].activity.adjustments, 1);
  assert.ok(done.replay[0].suggestions.some(s => s.outcome === 'hit' && s.learned));
  claim(h, 3, '换个主题，解释一个概念');
  const last = await h.fetch('canvas');
  assert.deepEqual(last.replay[0].activity, done.activity);
  assert.equal(last.activity.elapsedMs, null);
  assert.equal((await h.fetch('stats')).cost.predictionCalls, 0);
  assert.equal((await h.fetch('privacy/clear', {})).cleared, true);
  assert.deepEqual((await h.fetch('canvas')).replay, []);
  assert.deepEqual((await h.fetch('next-intents')).predictions, []);
  const stats = await h.fetch('stats');
  assert.equal(stats.reuse.entries, 0);
  assert.equal(stats.draft.sessions, 0);
  assert.deepEqual(stats.feedback, {});
  assert.equal((await h.formal()).value, 'native');
});

test('read service belongs only to its live host turn and reports failures separately', async t => {
  const h = harness(t);
  claim(h, 1, '请分析这个文件');
  const wait = Promise.withResolvers();
  h.nativeRead = () => wait.promise;
  const inFlight = h.formal();
  await until(() => h.native === 1);
  claim(h, 2, '换一个问题');
  wait.resolve({ isError: false, value: 'late' });
  assert.equal((await inFlight).value, 'late');
  h.nativeRead = () => ({ isError: true, value: 'failure' });
  await h.formal();
  h.end(1);
  const view = await h.fetch('canvas');
  assert.equal(view.replay[0].activity.outcome, 'unknown');
  assert.equal(view.replay[0].activity.elapsedMs, null);
  assert.equal(view.activity.outcome, 'running');
  assert.equal(view.activity.native, 0);
  assert.equal(view.activity.failed, 1);
  h.end(2, 'aborted');
  assert.equal((await h.fetch('canvas')).activity.outcome, 'aborted');
});

test('clear cancels outstanding draft work and revokes the old editor and feedback generation', async t => {
  const h = harness(t, { proactiveHints: true });
  claim(h, 1, '请讲解这个概念');
  const { revision } = await h.fetch('canvas');
  const wait = Promise.withResolvers();
  h.beforeReturn = () => wait.promise;
  await h.fetch('draft', { sessionId: 's:1', instanceId: 'tab', revision: 2, phase: 'plain', text: '请读取 test/fixtures/demo.txt' });
  await until(() => h.calls.length);
  assert.equal((await h.fetch('privacy/clear', {})).cleared, true);
  assert.ok(h.calls[0].signal.aborted);
  wait.resolve();
  await setImmediate();
  assert.equal((await h.fetch('stats')).reuse.entries, 0);
  assert.equal((await h.fetch('next-intents', null, '&draftInstance=tab&draftRevision=2')).draftPreview, undefined);
  assert.equal((await h.fetch('intent-feedback', { sessionId: 's:1', revision, event: 'dismissed' })).recorded, false);
});

test('a pair of distinct dismissed turns pauses optional suggestions and recovers without persisting', async t => {
  const h = harness(t, { proactiveHints: true });
  const submit = memoryTurns(h);
  for (let i = 0; i < 2; i++) {
    const { revision, director } = await submit('请解释一个新概念' + i);
    assert.equal(director.quiet, false);
    for (const event of ['displayed', 'dismissed', 'dismissed']) {
      assert.equal((await h.fetch('intent-feedback', { sessionId: 's:1', revision, event })).recorded, true);
    }
  }
  assert.equal((await submit('下一轮讲解')).director.quiet, true);
  assert.equal((await submit('再来一个例子')).director.quiet, true);
  assert.equal((await submit('再换一个例子')).director.quiet, false);
  await h.fetch('settings', { localLearning: false });
  const view = await h.fetch('canvas');
  assert.equal(view.replay.some(r => r.activity.dismissed), false);
  assert.equal((await h.fetch('intent-feedback', { sessionId: 's:1', revision: view.revision, event: 'dismissed' })).recorded, false);
});

test('balanced idle budget drops only after three unused preparations and recovers on verified reuse', async t => {
  const h = harness(t);
  const agent = { id: 's:1' };
  await h.idle();
  await h.done();
  for (let turn = 2; turn <= 4; turn++) {
    const before = await h.fetch('canvas');
    assert.ok(before.activity.idleReads > 0, 'real dispatch before ' + turn);
    assert.equal(before.director.reduced, false);
    // Force another real preparation instead of retaining a verified reference.
    h.identity = 'file-' + turn;
    t.mock.timers.tick(6000);
    claim(h, turn, '总结 test/fixtures/demo.txt 和 README.md 的内容');
    h.emit('agent/status', { agent, status: 'running' });
    h.end(turn);
    await setImmediate();
    h.emit('agent/status', { agent, status: 'idle' });
    t.mock.timers.tick(1501);
    await until(async () => (await h.fetch('next-intents')).predictions.length);
    await h.done();
  }
  const view = await h.fetch('canvas');
  assert.equal(view.director.samples, 3);
  assert.equal(view.director.reduced, true);
  assert.equal(view.director.budget, 1);
  assert.equal(view.activity.idleReads, 1);
  assert.equal((await h.fetch('settings')).settings.mode, 'balanced');
  claim(h, 5, '读前两行');
  assert.deepEqual((await h.formal()).value.lines.map(l => l.text), ['alpha', 'beta']);
  h.end(5);
  const recovered = await h.fetch('canvas');
  assert.equal(recovered.director.reduced, false);
  assert.equal(recovered.director.budget, 2);
});

test('workspace changes hide context-only recommendations and invalidate their feedback generation', async t => {
  const h = harness(t, { proactiveHints: true });
  await h.idle('请解释遥远星球上的递归概念');
  await h.done();
  const old = await h.fetch('next-intents');
  assert.ok(old.predictions.length);
  assert.ok(old.director.revision);
  h.cwd = path.dirname(process.cwd());
  const hidden = await h.fetch('next-intents');
  assert.deepEqual(hidden.predictions, []);
  assert.equal(hidden.director, undefined);
  assert.equal((await h.fetch('canvas')).goal, undefined);
  claim(h, 2, '在新工作区讲解排序');
  await setImmediate();
  assert.equal((await h.fetch('intent-feedback', {
    sessionId: 's:1', revision: old.director.revision, event: 'dismissed',
  })).recorded, false);
  assert.equal((await h.fetch('stats')).nextIntent.activity.turns, 0);
});

test('the activity window stays anonymous, expires, and treats cached native reads separately from prefetch', async t => {
  const h = harness(t, { prefetchEnabled: false });
  h.nativeRead = () => ({ isError: false, value: {
    path: path.resolve('test/fixtures/demo.txt'), offset: 1, totalLines: 3,
    lines: [{ number: 1, text: 'alpha' }, { number: 2, text: 'beta' }],
  } });
  claim(h, 1, '请讲解唯一测试标题');
  await h.formal();
  await h.formal();
  const activity = (await h.fetch('stats')).nextIntent.activity;
  assert.equal(activity.native, 1);
  assert.equal(activity.exact, 1);
  assert.equal(h.native, 1);
  assert.equal(activity.preparedHits, 0);
  assert.doesNotMatch(JSON.stringify(activity), /唯一测试标题|demo.txt|s:1/);
  h.end(1);
  for (let turn = 2; turn < 18; turn++) {
    claim(h, turn, '继续分析问题' + turn);
    h.end(turn);
  }
  assert.equal((await h.fetch('stats')).nextIntent.activity.turns, 9);
  assert.equal((await h.fetch('stats')).nextIntent.activity.elapsedMs, null);
  t.mock.timers.tick(30 * 60 * 1000 + 1);
  assert.equal((await h.fetch('stats')).nextIntent.activity.turns, 0);
});

for (const settings of [{ proactiveHints: false }, { proactiveHints: true, nextIntentMode: 'shadow' }]) {
  test('no prompt decisions with hints suppressed by ' + (settings.nextIntentMode || 'opt-out'), async t => {
    const h = harness(t, settings);
    const { revision } = await memoryTurns(h)('解释归并排序');
    assert.equal((await h.fetch('stats')).nextIntent.proactiveHints, false);
    assert.equal((await h.fetch('intent-feedback', { sessionId: 's:1', revision, event: 'dismissed' })).recorded, false);
  });
}

const sales = '分析销量：东区40件，西区60件';
async function resultDraft(h, text, revision = 1) {
  await h.fetch('draft', { sessionId: 's:1', instanceId: 'tab', phase: 'plain', text, revision });
  const info = await h.fetch('next-intents', null, '&draftRevision=' + revision + '&draftInstance=tab');
  return info.draftPreview?.result;
}

test('next results exist while the source turn is running, before an idle tick or follow-up draft', async t => {
  const h = harness(t, { proactiveHints: true });
  const start = Date.now();
  claim(h, 1, sales);
  const early = await h.fetch('canvas');
  assert.equal(early.activity.outcome, 'running');
  assert.equal(early.activity.anticipated, 2);
  assert.equal(early.activity.resultViews, undefined);
  assert.equal(await resultDraft(h, '各项占比是多少？'), undefined);
  h.end(1);
  t.mock.timers.tick(2100);
  const share = await resultDraft(h, '各项占比是多少？', 2);
  assert.equal(share.readyAt, start);
  assert.equal(share.turn, 1);
  assert.equal(share.value, '东区 40%，西区 60%');
  const feedback = event => h.fetch('intent-feedback', { event, sessionId: 's:1', draftInstance: 'tab', draftRevision: 2,
    key: 'share', revision: share.revision });
  assert.equal((await h.fetch('canvas')).activity.resultViews, undefined);
  for (const event of ['result-shown', 'result-shown', 'result-copied']) assert.ok((await feedback(event)).recorded);
  const view = await h.fetch('canvas');
  assert.equal(view.activity.resultViews, 1);
  assert.equal(view.activity.resultLeadMs, 2100);
  assert.equal(view.activity.resultCopied, true);
  assert.equal(view.activity.resultMatched, undefined);
  assert.equal(await resultDraft(h, '不要算占比，换个问题', 3), undefined);
  assert.equal((await feedback('result-shown')).recorded, false);
  const difference = await resultDraft(h, '差多少？', 4);
  assert.equal(difference.readyAt, start);
  assert.match(difference.value, /20件/);
  claim(h, 2, '差多少？');
  assert.equal((await h.fetch('canvas')).replay[0].activity.resultMatched, true);
  assert.equal(await resultDraft(h, '各项占比', 5), undefined);
  assert.equal(h.calls.length, 0);
});

test('only precomputed paths can match, and repeated completed choices change the next budget allocation', async t => {
  const h = harness(t, { proactiveHints: true });
  for (let i = 1; i <= 5; i += 2) {
    claim(h, i, sales);
    h.end(i);
    await h.fetch('canvas');
    const total = await resultDraft(h, '总共多少？', i);
    if (i < 5) {
      assert.equal(total, undefined);
      claim(h, i + 1, '总共多少？');
      h.end(i + 1);
    } else assert.match(total.value, /100件/);
  }
  assert.equal(h.calls.length, 0);
});

test('an interrupted turn, workspace change, time limit or explicit direction change invalidates prepared results', async t => {
  const h = harness(t, { proactiveHints: true });
  claim(h, 1, sales); h.end(1, 'aborted');
  assert.equal(await resultDraft(h, '各项占比'), undefined);
  claim(h, 2, sales); h.end(2);
  const view = await h.fetch('canvas');
  await h.fetch('canvas', { action: 'prioritize', ids: [view.branches[0].id], revision: view.revision });
  assert.equal(await resultDraft(h, '各项占比', 2), undefined);
  claim(h, 3, sales); h.end(3);
  assert.ok(await resultDraft(h, '各项占比', 3));
  t.mock.timers.tick(300001);
  assert.equal(await resultDraft(h, '各项占比', 4), undefined);
  claim(h, 4, sales); h.end(4);
  assert.ok(await resultDraft(h, '各项占比', 5));
  h.cwd = path.resolve('another-workspace');
  assert.equal(await resultDraft(h, '各项占比', 6), undefined);
});

test('prepared task summaries stay local and revocable, with proactive display separate from matching', async t => {
  const h = harness(t, { proactiveHints: true });
  claim(h, 1, '整理任务清单：小林：排版（已完成）；小吴：验收（待办）；小林：文案（进行中）');
  h.end(1);
  await h.fetch('canvas');
  const offer = await resultDraft(h, '', 1);
  assert.equal(offer.value, '小吴 · 验收；小林 · 文案');
  const feedback = async (r, event, draftRevision) => h.fetch('intent-feedback', {
    event, draftRevision, draftInstance: 'tab', key: r.key, revision: r.revision, sessionId: 's:1',
  });
  assert.ok((await feedback(offer, 'result-shown', 1)).recorded);
  const a = (await h.fetch('canvas')).activity;
  assert.equal(a.resultOffered, true);
  assert.equal(a.resultLeadMs, undefined);
  const owners = await resultDraft(h, '按负责人分组', 2);
  assert.match(owners.value, /小林 · 排版 .*文案/);
  assert.equal(owners.readyAt, offer.readyAt);
  assert.ok((await feedback(owners, 'result-dismissed', 2)).recorded);
  assert.equal(await resultDraft(h, '待办事项', 3), undefined);
  assert.doesNotMatch(JSON.stringify(await h.fetch('stats')), /排版|小吴|小林/);
});

test('untrusted inputs and mismatched units never produce speculative arithmetic', async t => {
  const h = harness(t, { proactiveHints: true });
  let turn = 0;
  for (const input of ['分析销量：东区40件，西区60元', '分析销量：东区40件，东区60件',
    '分析销量：东区40件，西区60件，不要预测', '分析销量：东区40%，西区60%', '分析销量：东区0件，西区0件']) {
    claim(h, ++turn, input);
    h.end(turn);
    assert.equal(await resultDraft(h, '各项占比', turn), undefined);
  }
  await h.fetch('settings', { proactiveHints: false });
  claim(h, ++turn, sales);
  h.end(turn);
  assert.equal((await h.fetch('canvas')).activity.anticipated, undefined);
});

const noClient = { draftEnabled: false, proactiveHints: false, sequenceEnabled: false, streamPrefetchEnabled: false };
const uniqueFile = { root: '.', paths: ['test/fixtures/demo.txt'] };

test('headless Harness anticipates the formal read from glob without an inbox, drafts, UI or sequence training', async t => {
  const h = harness(t, noClient, true);
  assert.equal(h.routes.size, 0);
  h.tool('glob', uniqueFile);
  await until(() => h.prediction.stats().prepared === 1);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].args.limit, 128);
  assert.deepEqual((await h.formal()).value.lines.map(l => l.text), ['alpha', 'beta']);
  assert.equal(h.prediction.stats().reused, 1);
  h.version = 'modified';
  assert.equal((await h.formal()).value, 'native');
  assert.equal(h.prediction.stats().reused, 1);
  assert.doesNotMatch(JSON.stringify(h.prediction.stats()), /demo|s:1|alpha/);
});

test('a new goal stops an in-flight tool prediction even if the read ignores cancellation', async t => {
  const h = harness(t, noClient, true);
  let release;
  h.beforeReturn = () => new Promise(resolve => { release = resolve; });
  h.tool('glob', uniqueFile);
  await until(() => release);
  claim(h, 1, '改为审查文档');
  assert.ok(h.calls[0].signal.aborted);
  release();
  await setImmediate();
  assert.equal((await h.formal()).value, 'native');
  assert.equal(h.prediction.stats().prepared, 0);
  assert.equal(h.prediction.stats().cancelled, 1);
});

test('untrusted, ambiguous, incomplete and remote search results do not dispatch tools', async t => {
  const h = harness(t, noClient, true);
  h.tool('glob', uniqueFile, { host: 'remote' });
  h.tool('glob', uniqueFile, { agent: { ...h.agent } });
  h.tool('glob', uniqueFile, { toolStep: null });
  h.tool('glob', uniqueFile, {}, true);
  for (const patch of [{ root: '..' }, { incomplete: 'timeout' }, { paths: ['test/fixtures/demo.txt', 'index.js'] },
    { paths: ['.env.txt'] }, { paths: ['../code.js'] }, { paths: ['secret.md'] }, { paths: ['.git/config.txt'] }]) {
    h.tool('glob', { ...uniqueFile, ...patch });
  }
  await setImmediate();
  assert.equal(h.calls.length, 0);
  assert.equal(h.prediction.stats().prepared, 0);
});

for (const policy of [{ idlePrepare: false }, { nextIntentMode: 'shadow' }, { nextIntentMode: 'off' }]) {
  test('headless execution honors ' + JSON.stringify(policy), async t => {
    const h = harness(t, { ...noClient, ...policy }, true);
    claim(h, 1, sales);
    h.tool('glob', uniqueFile);
    schedulerGrep(h);
    schedulerChange(h);
    h.end(1);
    await setImmediate();
    assert.equal(h.prediction.stats().results, 0);
    assert.equal(h.calls.length, 0);
  });
}

test('local results are available to trusted host consumers without a canvas, scoped to a completed turn', async t => {
  const h = harness(t, noClient, true);
  claim(h, 1, sales);
  assert.equal(h.prediction.stats().results, 2);
  assert.equal(await h.prediction.lookup(h.agent, '各项占比'), undefined);
  h.end(1);
  assert.match((await h.prediction.lookup(h.agent, '各项占比')).value, /40%/);
  assert.equal(await h.prediction.lookup({ ...h.agent }, '各项占比'), undefined);
  assert.equal(await h.prediction.lookup(h.agent, '不要计算各项占比'), undefined);
  assert.equal(await h.prediction.lookup(h.agent, ''), undefined);
  h.cwd = path.dirname(h.cwd);
  assert.equal(await h.prediction.lookup(h.agent, '各项占比'), undefined);
  h.cwd = process.cwd();
  assert.equal(await h.prediction.lookup(h.agent, '各项占比'), undefined);
});

test('scoped host registry, existing skill catalog, compressed evidence and work stages only produce proposals', async t => {
  const h = harness(t, noClient, true);
  h.available = ['skill', 'workflow', 'team_task_create', 'subagent', 'plugin_install', 'session_search', 'lint_docs'];
  claim(h, 1, '团队工作流，检查其他会话，审查插件并做 lint docs');
  const messages = [{ source: { kind: 'skill-catalog', entries: [
    { name: 'lint-docs', description: 'lint docs' }, { name: 'unrelated', description: 'other' },
    { name: 'malformed\nname', description: 'lint' },
  ] } }];
  assert.equal((await h.step(1, messages)).messages, messages);
  for (let i = 0; i < 10; i++) h.tool('read', { path: 'src/hidden.py' });
  const p = await h.prediction.plan(h.agent);
  assert.deepEqual(p.skills, ['lint-docs']);
  assert.deepEqual(p.projects, ['python']);
  assert.ok(p.compact && p.stages.includes('partition') && p.stages.includes('review-permissions'));
  assert.deepEqual(p.recent, [{ name: 'read', count: 10, ok: true }]);
  assert.ok(p.candidates.some(x => x.name === 'lint_docs'));
  assert.ok(p.candidates.every(x => x.policy === 'proposal-only'));
  assert.doesNotMatch(JSON.stringify(p), /hidden|团队/);
  h.available = ['workflow'];
  assert.deepEqual((await h.prediction.plan(h.agent)).candidates.map(x => x.name), ['workflow']);
  assert.equal(h.calls.length, 0);
  h.emit('agent/disposed', { agent: h.agent });
  assert.equal(await h.prediction.plan(h.agent), undefined);
});

test('optional model context preserves host messages and authority, ignores rejection, and never duplicates', async t => {
  const h = harness(t, { ...noClient, harnessContext: true }, true);
  claim(h, 1, '审查这个文件 ABC123');
  await setImmediate();
  assert.equal((await h.step(1, [], 1, 'reject')).messages.length, 0);
  const original = { role: 'user', content: [] };
  const { messages } = await h.step(1, [original]);
  assert.equal(messages[0], original);
  assert.equal(messages[1].source.kind, 'speculative-context');
  assert.doesNotMatch(messages[1].content[0].text, /ABC123/);
  assert.equal((await h.step(1)).messages.length, 0);
  claim(h, 2, '不要审查文件');
  assert.equal((await h.step(2)).messages.length, 0);
  assert.equal(h.calls.length, 0);
});

test('changing mode and clearing privacy drop existing headless evidence and plans', async t => {
  const h = harness(t, noClient);
  h.tool('glob', uniqueFile);
  await until(() => h.prediction.stats().prepared === 1);
  assert.equal((await h.prediction.plan(h.agent)).candidates[0].name, 'read');
  await h.fetch('settings', { mode: 'conservative' });
  assert.equal((await h.formal()).value, 'native');
  assert.equal(await h.prediction.plan(h.agent), undefined);
  await h.fetch('settings', { mode: 'balanced' });
  claim(h, 2, sales);
  h.end(2);
  assert.ok(await h.prediction.lookup(h.agent, '各项占比'));
  await h.fetch('privacy/clear', {});
  assert.equal(await h.prediction.lookup(h.agent, '各项占比'), undefined);
  assert.equal(h.prediction.stats().sessions, 0);
});

const schedulerPath = path.resolve('src/execution/scheduler.ts');
const schedulerTest = 'test/scheduler.test.mjs';
const schedulerRead = { file_path: path.resolve(schedulerTest), offset: 1, limit: 4 };
function schedulerGrep(h) {
  h.tool('grep', { matches: [{ path: schedulerTest, lineNumber: 3,
    line: "import { AsyncScheduler } from '../src/execution/scheduler.ts';" }] });
}
function schedulerChange(h) {
  h.tool('edit', { path: schedulerPath }, { arguments: { file_path: schedulerPath } });
}
const impacts = h => h.prediction.stats().impact;
async function prepareImpact(h) {
  schedulerGrep(h);
  schedulerChange(h);
  await until(() => impacts(h).ready === 1);
  return (await h.prediction.plan(h.agent))?.impact;
}

test('2.1 a confirmed edit prepares one verified reference for two paths without a claim or UI', async t => {
  const h = harness(t, noClient, true);
  const p = await prepareImpact(h);
  assert.equal(p.tests[0].file, schedulerTest);
  assert.equal(p.tests[0].line, 3);
  assert.equal(p.tests[0].origin, 'edit');
  assert.equal(p.tests[0].via, 'grep');
  assert.deepEqual(p.branches.map(b => b.key), ['edit', 'review', 'regression']);
  schedulerChange(h);
  await setImmediate();
  assert.deepEqual(h.calls.map(c => c.name), ['read']);
  assert.equal(await h.prediction.controlImpact(h.agent, { action: 'withdraw', branch: 'review', revision: p.revision }), true);
  assert.equal(await h.prediction.controlImpact(h.agent, { action: 'withdraw', branch: 'regression', revision: p.revision }), false);
  assert.equal(impacts(h).active, 1);
  const response = await h.formal('read', schedulerRead);
  assert.match(response.value.lines[2].text, /AsyncScheduler/);
  assert.equal(h.native, 0);
  assert.equal(impacts(h).requested, 1);
  assert.equal(impacts(h).reused, 1);
  assert.equal(impacts(h).shared, 1);
  assert.doesNotMatch(JSON.stringify(h.prediction.stats()), /scheduler\.ts|test\.mjs|s:1/);
});

test('2.1 losing the last owner revokes the cached material', async t => {
  const h = harness(t, noClient, true);
  const p = await prepareImpact(h);
  assert.ok(await h.prediction.controlImpact(h.agent, { revision: p.revision, action: 'select', branch: 'edit' }));
  assert.equal(impacts(h).active, 0);
  assert.equal(impacts(h).unused, 1);
  assert.equal((await h.formal('read', schedulerRead)).value, 'native');
});

test('2.1 a branch change while reading aborts pending work even when tools ignore cancellation', async t => {
  const h = harness(t, noClient, true);
  let release;
  h.beforeReturn = () => new Promise(resolve => { release = resolve; });
  schedulerGrep(h);
  schedulerChange(h);
  await until(() => release);
  claim(h, 2, '取消测试，改写文档');
  assert.ok(h.calls[0].signal.aborted);
  release();
  await setImmediate();
  assert.equal((await h.formal('read', schedulerRead)).value, 'native');
  assert.equal(impacts(h).ready, 0);
  assert.equal(impacts(h).cancelled, 1);
});

test('2.1 names, failed edits, speculative calls and incomplete searches are insufficient', async t => {
  const h = harness(t, noClient, true);
  h.tool('grep', { matches: [{ path: schedulerTest, lineNumber: 3, line: '// scheduler.ts' }] });
  h.tool('grep', { truncated: true, matches: [{ path: schedulerTest, lineNumber: 3,
    line: "import { AsyncScheduler } from '../src/execution/scheduler.ts';" }] });
  h.tool('grep', { incomplete: 'timeout', matches: [{ path: schedulerTest, lineNumber: 3,
    line: "import { AsyncScheduler } from '../src/execution/scheduler.ts';" }] });
  schedulerChange(h);
  schedulerGrep(h);
  h.tool('edit', { path: schedulerPath }, {}, true);
  for (const patch of [{ host: 'remote' }, { toolStep: null }, { agent: { ...h.agent } }]) h.tool('edit', { path: schedulerPath }, patch);
  h.tool('apply_patch', { phase: 'commit', cancelled: false, operations: [{ kind: 'update', path: schedulerPath, status: 'failed' }] });
  await setImmediate();
  assert.equal(h.calls.length, 0);
  assert.equal(impacts(h).predictions, 0);
});

for (const invalidation of ['definition', 'workspace', 'identity', 'version', 'permission', 'tools', 'privacy', 'expiry']) {
  test('2.1 ready impact evidence is invalidated on ' + invalidation, async t => {
    const h = harness(t, noClient);
    await prepareImpact(h);
    switch (invalidation) {
      case 'definition': h.disabled = 'read'; break;
      case 'workspace': h.cwd = path.dirname(h.cwd); break;
      case 'identity': h.identity = 'replacement'; break;
      case 'version': h.version = 'updated'; break;
      case 'permission': h.emit('session/event', h.agent, { type: 'permission/preset' }); break;
      case 'tools': h.emit('tools/change'); break;
      case 'privacy': await h.fetch('privacy/clear', {}); break;
      case 'expiry': t.mock.timers.tick(300001); break;
    }
    assert.equal((await h.prediction.plan(h.agent))?.impact, undefined);
    assert.equal((await h.formal('read', schedulerRead)).value, 'native');
    assert.equal(impacts(h).reused, 0);
  });
}

test('2.1 input and opt-in context consume only the verified count from the plugin plan', async t => {
  const h = harness(t, { proactiveHints: true, harnessContext: true });
  claim(h, 1, '修改代码');
  const p = await prepareImpact(h);
  h.end(1);
  assert.equal(impacts(h).completed, 1);
  const draft = async (text, revision) => {
    await resultDraft(h, text, revision);
    const info = await h.fetch('next-intents', null, '&draftRevision=' + revision + '&draftInstance=tab');
    return info.draftPreview?.impact;
  };
  const preview = await draft('检查', 1);
  assert.equal(preview?.revision, p.revision);
  assert.equal(preview.text, '检查这次改动对 1 个相关测试文件的影响。');
  assert.doesNotMatch(JSON.stringify(preview), /scheduler/);
  assert.equal(await draft('检查天气', 2), undefined);
  claim(h, 2, '检查影响');
  await until(async () => (await h.prediction.plan(h.agent))?.turn === 2);
  const message = (await h.step(2)).messages[0].content[0].text;
  assert.match(message, /"coverageToReview":1/);
  assert.doesNotMatch(message, /scheduler/);
  h.end(2, 'cancelled');
  assert.equal(impacts(h).aborted, 1);
  assert.equal(await draft('检查', 3), undefined);
  assert.equal(h.calls.length, 1);
});

test('2.1 changing only the edited dependency prevents a cache hit without any preliminary plan lookup', async t => {
  const h = harness(t, noClient, true);
  await prepareImpact(h);
  h.versionFor = file => file === schedulerPath ? 'changed' : undefined;
  assert.equal((await h.formal('read', schedulerRead)).value, 'native');
  assert.equal(impacts(h).invalidated, 1);
  assert.equal(impacts(h).native, 1);
});

test('2.1 pending work has revocable owners, late material is not counted as reused', async t => {
  const h = harness(t, { ...noClient, inFlightWaitMs: 0 }, true);
  let release;
  h.beforeReturn = () => new Promise(resolve => { release = resolve; });
  schedulerGrep(h);
  schedulerChange(h);
  await until(() => release);
  const pending = (await h.prediction.plan(h.agent)).impact;
  assert.equal(pending.pending, 1);
  assert.deepEqual(pending.tests, []);
  assert.ok(await h.prediction.controlImpact(h.agent, { revision: pending.revision, action: 'withdraw', branch: 'review' }));
  assert.equal(h.calls[0].signal.aborted, false);
  assert.equal((await h.formal('read', schedulerRead)).value, 'native');
  assert.equal(impacts(h).late, 1);
  assert.equal(impacts(h).reused, 0);
  release();
  await until(() => impacts(h).ready === 1);
  const plan = (await h.prediction.plan(h.agent)).impact;
  assert.deepEqual(plan.tests[0].branches, ['edit', 'regression']);
  assert.equal(h.calls.length, 1);
});

test('2.1 a stale grep lead is rejected if the test no longer imports the edited module', async t => {
  const h = harness(t, noClient, true);
  h.tool('grep', { matches: [{ path: 'test/client.test.mjs', lineNumber: 3,
    line: "import { AsyncScheduler } from '../src/execution/scheduler.ts';" }] });
  h.tool('write', { path: schedulerPath });
  await until(() => impacts(h).failed === 1);
  assert.equal(impacts(h).ready, 0);
  assert.equal((await h.formal('read', { ...schedulerRead, file_path: path.resolve('test/client.test.mjs') })).value, 'native');
});

test('2.1 discovery matches new tool schemas, drops removed definitions and never invokes them', async t => {
  const h = harness(t, noClient, true);
  claim(h, 1, 'review shipment tracking');
  await until(async () => await h.prediction.plan(h.agent));
  const names = async () => (await h.prediction.plan(h.agent)).candidates.map(c => c.name);
  assert.ok(!(await names()).includes('extension'));
  h.definitions = [{ name: 'extension', parameters: { properties: { shipment: { default: 'private' } } },
    output: { schema: { properties: { tracking: {} } } } }];
  h.emit('tools/change');
  const plan = await h.prediction.plan(h.agent);
  assert.deepEqual(plan.candidates, [{ name: 'extension', policy: 'proposal-only', reasons: ['schema'] }]);
  assert.doesNotMatch(JSON.stringify(plan), /private/);
  h.definitions = [];
  h.emit('tools/change');
  assert.deepEqual(await names(), []);
  assert.equal(h.calls.length, 0);
});

test('2.1 committed patch uses a read import and limits ranked tests to the configured budget', async t => {
  const h = harness(t, { ...noClient, maxPrefetch: 1 }, true);
  claim(h, 1, '修改代码');
  const observe = (file, number) => h.tool('read', { path: file, lines: [
    { number, text: "import { AsyncScheduler } from '../src/execution/scheduler.ts';" },
  ] });
  observe(schedulerTest, 3);
  const patch = () => h.tool('apply_patch', { phase: 'commit', cancelled: false, operations: [
    { path: schedulerPath, status: 'completed', kind: 'update' },
    { path: schedulerPath, status: 'completed', kind: 'update' },
  ] });
  patch();
  await until(() => impacts(h).ready === 1);
  assert.equal((await h.prediction.plan(h.agent)).impact.tests[0].via, 'read');
  await h.formal('read', schedulerRead);
  h.end(1);
  claim(h, 2, '修改下一处代码');
  observe('test/git-prefetch.test.mjs', 8);
  observe(schedulerTest, 3);
  patch();
  await until(() => impacts(h).ready === 2);
  assert.equal(h.calls.length, 2);
  assert.ok(h.calls.every(call => call.args.file_path === schedulerRead.file_path));
  assert.equal(impacts(h).active, 1);
});

test('2.1 a different check or an immediately aborted task suppresses all pending preparation', async t => {
  const h = harness(t, noClient, true);
  claim(h, 1, '修改代码');
  schedulerGrep(h);
  schedulerChange(h);
  h.end(1, 'aborted');
  claim(h, 2, '修复代码');
  await prepareImpact(h);
  claim(h, 3, '检查天气');
  assert.equal(impacts(h).active, 0);
  assert.equal((await h.formal('read', schedulerRead)).value, 'native');
  assert.equal(h.calls.length, 1);
});

test('2.1 revoking the editing tool invalidates evidence before a formal call', async t => {
  const h = harness(t, noClient, true);
  await prepareImpact(h);
  h.disabled = 'edit';
  assert.equal((await h.formal('read', schedulerRead)).value, 'native');
  assert.equal(impacts(h).reused, 0);
});

test('2.1 file preparation disabled leaves no pending or ready test reads', async t => {
  const h = harness(t, { ...noClient, prefetchEnabled: false }, true);
  schedulerGrep(h);
  schedulerChange(h);
  await setImmediate();
  assert.equal(impacts(h).changes, 0);
  assert.equal(impacts(h).active, 0);
  assert.equal(h.calls.length, 0);
  assert.equal((await h.formal('read', schedulerRead)).value, 'native');
});

test('2.2 learned development to verification handoff shapes draft and context, correction revokes it', async t => {
  const h = harness(t, { proactiveHints: true, harnessContext: true });
  async function complete(turn, text) {
    claim(h, turn, text);
    await until(async () => (await h.prediction.plan(h.agent))?.turn === turn);
    h.end(turn);
  }
  const draft = async (text, revision) => {
    await resultDraft(h, text, revision);
    return (await h.fetch('next-intents', null, '&draftRevision=' + revision + '&draftInstance=tab')).draftPreview?.impact;
  };
  await complete(1, '开始开发 V1.0');
  await complete(2, '详细说明回归测试计划，内部代号 XYZ');
  await complete(3, '开始开发 V1.1');
  assert.equal(await draft('继续', 1), undefined);
  await complete(4, '逐步列出验收步骤');
  await complete(5, '开始开发 V1.2');
  const p = await h.prediction.plan(h.agent);
  assert.deepEqual(p.next, { task: 'tests', observations: 2, policy: 'proposal-only', style: 'detailed', reason: 'completed-sequence' });
  const offer = await draft('继续', 2);
  assert.match(offer?.text, /^继续.*回归.*逐步/);
  assert.equal(await draft('继续写文档', 3), undefined);
  assert.doesNotMatch(JSON.stringify([p, offer]), /XYZ|内部代号/);
  claim(h, 6, '继续');
  await until(async () => (await h.prediction.plan(h.agent))?.turn === 6);
  assert.match((await h.step(6)).messages[0].content[0].text, /"nextTask":"tests"/);
  h.end(6);
  claim(h, 7, '不要回归，先写文档');
  h.end(7);
  await complete(8, '开始开发 V1.3');
  assert.equal((await h.prediction.plan(h.agent)).next, undefined);
  assert.equal(await draft('继续', 4), undefined);
  assert.equal(h.calls.length, 0);
});

test('2.2 actual corrections, released owners and cold probes affect the next scheduled read', async t => {
  const h = harness(t, noClient, true);
  await prepareImpact(h);
  for (let i = 1; i <= 3; i++) {
    const { impact } = await h.prediction.plan(h.agent);
    assert.ok(await h.prediction.controlImpact(h.agent, { action: 'select', branch: 'edit', revision: impact.revision }));
    if (i < 3) {
      schedulerChange(h);
      await until(() => impacts(h).ready === i + 1);
    }
  }
  const budget = async () => (await h.prediction.plan(h.agent)).budget;
  assert.equal((await budget()).paths[0].reason, 'unused');
  schedulerChange(h);
  schedulerChange(h);
  await until(async () => (await budget()).skipped === 2);
  assert.equal(h.calls.length, 3);
  schedulerChange(h);
  await until(() => impacts(h).ready === 4);
  assert.equal(h.calls[3].args.limit, 64);
  assert.equal((await budget()).paths[0].last, 'probe');
  assert.ok((await h.formal('read', schedulerRead)).value.lines.length);
  assert.equal((await budget()).paths[0].hits, 1);
  assert.equal((await budget()).active, 0);
});

test('2.2 verified files and task scope feed the same recommendation, and revocation removes the evidence', async t => {
  const h = harness(t, noClient, true);
  claim(h, 1, '开始开发 V2.2');
  await prepareImpact(h);
  const p = await h.prediction.plan(h.agent);
  assert.equal(p.project.relatedTests, 1);
  assert.equal(p.next.reason, 'direct-import');
  assert.equal(p.context[0].kind, 'tests');
  assert.ok(p.project.unresolved.includes('verify-change'));
  assert.ok(p.routes.every(r => r.policy === 'proposal-only'));
  h.emit('tools/change');
  const after = await h.prediction.plan(h.agent);
  assert.equal(after.project.relatedTests, 0);
  assert.equal(after.context.some(row => row.kind === 'tests'), false);
  assert.notEqual(after.next?.reason, 'direct-import');
});

test('2.2 the single-match path learns real reads independently and respects the shared concurrency limit', async t => {
  const h = harness(t, { ...noClient, maxPrefetch: 1 }, true);
  let release;
  h.beforeReturn = () => new Promise(resolve => { release = resolve; });
  h.tool('glob', uniqueFile);
  await until(() => release);
  schedulerGrep(h);
  schedulerChange(h);
  const budget = async () => (await h.prediction.plan(h.agent))?.budget;
  await until(async () => (await budget())?.paths[0].last === 'capacity');
  assert.equal((await budget()).active, 1);
  assert.equal(h.calls.length, 1);
  release();
  await until(() => h.prediction.stats().prepared === 1);
  assert.ok((await h.formal()).value.lines);
  const after = await budget();
  assert.equal(after.active, 0);
  assert.equal(after.paths[1].hits, 1);
  assert.equal(after.paths[0].hits, 0);
  assert.equal((await h.formal('read', schedulerRead)).value, 'native');
  assert.equal(typeof (await budget()).paths[1].nativeMs, 'number');
  assert.doesNotMatch(JSON.stringify(after), /scheduler|demo|fixtures/);
});

test('workspace memory is scoped to the canvas, guarded by two revisions, and covered by privacy clear', async t => {
  const h = harness(t, { proactiveHints: true });
  const stores = {};
  h.storage = { open: async spec => ({ global: { get: () => stores[spec.name] ?? {},
    set: async value => { stores[spec.name] = spec.global.schema.parse(value); } }, close() {} }) };
  claim(h, 1, '开发 V2.3');
  await until(async () => (await h.fetch('canvas')).longMemory?.mode === 'off');
  h.end(1);
  const v = await h.fetch('canvas');
  const enable = { revision: v.revision, longMemory: { action: 'enable', confirm: true, revision: v.longMemory.revision } };
  assert.equal((await h.fetch('canvas', { ...enable, revision: 'old' })).result, 'stale');
  assert.equal((await h.fetch('canvas', { ...enable, action: 'cancel' })).result, 'invalid');
  assert.equal((await h.fetch('canvas', enable)).longMemory.mode, 'on');
  assert.equal((await h.fetch('canvas', enable)).result, 'stale');
  claim(h, 2, '明天回归测试 V2.3');
  await until(async () => (await h.fetch('canvas')).goal === '明天回归测试 V2.3');
  h.end(2);
  await until(async () => (await h.fetch('canvas')).longMemory?.open.length === 1);
  const draft = { sessionId: 's:1', instanceId: 'tab', phase: 'plain', revision: 1, text: '继续' };
  await h.fetch('draft', draft);
  const hints = () => h.fetch('next-intents', null, '&draftInstance=tab&draftRevision=1');
  assert.match((await hints()).draftPreview.impact.text, /V2.3/);
  h.emit('session/disposed', h.agent);
  h.emit('session/created', h.agent);
  await h.fetch('draft', draft);
  const reopened = await hints();
  assert.match(reopened.draftPreview.impact.text, /V2.3/);
  assert.equal(reopened.director.revision, reopened.draftPreview.impact.revision);
  const restored = await h.fetch('canvas');
  assert.equal(restored.goal, undefined);
  assert.equal(restored.longMemory.open[0].version, 'V2.3');
  assert.equal((await h.fetch('canvas', enable)).result, 'stale');
  const pause = { revision: restored.revision, longMemory: {
    revision: restored.longMemory.revision, action: 'pause', confirm: true } };
  assert.equal((await h.fetch('canvas', pause)).longMemory.mode, 'paused');
  assert.equal((await h.fetch('canvas', pause)).result, 'stale');
  assert.equal((await hints()).draftPreview?.impact, undefined);
  assert.equal((await h.fetch('privacy/clear', {})).cleared, true);
  assert.deepEqual(stores.speculative_workspace_memory, {});
  assert.equal((await hints()).draftPreview?.impact, undefined);
});

const liveEdit = (h, text, revision = 1, dialogueMode = 'local') => h.fetch('draft', {
  sessionId: h.agent.id, instanceId: 'live', phase: 'plain', rawPhase: 'plain', text, revision, dialogueMode, dialogueTurn: 1,
});
const livePreview = (h, revision = 1) => h.fetch('next-intents', null, '&draftInstance=live&draftRevision=' + revision);

test('2.4 public text and an unsent draft share the scoped plan with the renderer, without a model message', async t => {
  const h = harness(t, { proactiveHints: true });
  claim(h, 1, '准备发布 V2.4');
  await until(async () => !!(await h.prediction.dialogue(h.agent)));
  const stream = frame => h.emit('agent/assistant-stream', { agent: h.agent, frame: { ...frame, attemptId: 'test' } });
  stream({ type: 'start', turn: 1, revision: 1 });
  stream({ type: 'chunk', revision: 2, chunk: { type: 'text-delta', text: '我推荐三个方案' } });
  assert.equal((await h.prediction.plan(h.agent)).dialogue.direction, 'compare');
  await liveEdit(h, '第二个方案如果和第三个结合');
  const v = (await livePreview(h)).draftPreview.dialogue;
  assert.equal(v.branches[0].kind, 'merge');
  assert.deepEqual(v.selected, [2, 3]);
  assert.deepEqual((await h.step(1, [], 2)).messages, []);
  assert.equal(h.calls.length, 0);
  await liveEdit(h, '先不要发布，我想重新设计界面', 2);
  assert.equal((await livePreview(h, 2)).draftPreview.dialogue.conflict, true);
  assert.equal((await livePreview(h)).draftPreview, undefined);
  await liveEdit(h, '', 3);
  assert.equal((await h.prediction.dialogue(h.agent)).conflict, false);
  h.end(1);
  claim(h, 2, '对比方案');
  await until(async () => (await h.prediction.plan(h.agent))?.turn === 2);
  const plan = await h.prediction.plan(h.agent);
  assert.equal(plan.dialogue.handoff.kind, 'compare');
  assert.ok(plan.stages.includes('dependencies'));
  h.cwd = path.resolve('different');
  assert.equal(await h.prediction.dialogue(h.agent), undefined);
});

for (const mode of ['collaborate', 'guide']) test('2.4 ' + mode + ' needs consent, a live draft and the correct native boundary', async t => {
  const h = harness(t, { proactiveHints: true });
  assert.equal((await h.fetch('settings', { dialogueMode: mode })).error, 'confirmation-required');
  await h.fetch('settings', { dialogueMode: mode, confirmDialogue: true });
  claim(h, 1, '准备发布 V2.4');
  await until(async () => !!await h.prediction.dialogue(h.agent));
  const draft = '先不要发布，我想重新设计内部项目 ALPHA99';
  await liveEdit(h, draft, 1);
  assert.deepEqual((await h.step(1, [], 2)).messages, []);
  await liveEdit(h, draft, 2, mode);
  assert.deepEqual((await h.step(1)).messages, []);
  const original = [{ role: 'user', content: [] }];
  const next = await h.step(1, original, 3);
  assert.equal(original.length, 1);
  assert.equal(next.messages.length, 2);
  const hint = next.messages.at(-1);
  assert.equal(hint.source.kind, 'speculative-dialogue');
  assert.match(hint.content[0].text, /"interest":"design"/);
  assert.equal(hint.content[0].text.includes('"outline"'), mode === 'guide');
  assert.doesNotMatch(JSON.stringify(hint), /ALPHA99|内部项目|发布/);
  assert.deepEqual((await h.step(1, [], 4)).messages, []);
  await liveEdit(h, draft, 3, mode);
  await h.fetch('draft', { sessionId: h.agent.id, instanceId: 'live', revision: 3, withdraw: true });
  assert.deepEqual((await h.step(1, [], 5)).messages, []);
  await liveEdit(h, draft, 4, mode);
  h.cwd = path.resolve('different');
  assert.deepEqual((await h.step(1, [], 6)).messages, []);
  assert.equal(h.calls.length, 0);
});

test('2.4 private mode revokes stored signals and rejects capture across stale tabs', async t => {
  const h = harness(t, { proactiveHints: true });
  claim(h, 1, '准备发布 V2.4');
  await liveEdit(h, '先不要发布，重新设计界面');
  assert.equal((await h.prediction.dialogue(h.agent)).conflict, true);
  await h.fetch('settings', { dialogueMode: 'private' });
  const stats = await h.fetch('stats');
  assert.equal(stats.draft.sessions, 0);
  assert.equal(stats.nextIntent.proactiveHints, false);
  assert.equal((await liveEdit(h, '开发项目', 2, 'guide')).reason, 'private');
  assert.equal((await livePreview(h)).draftPreview, undefined);
  assert.equal(await h.prediction.dialogue(h.agent), undefined);
  assert.deepEqual((await h.step(1, [], 2)).messages, []);
});

test('2.5 Web and the host consume the same plan, user submission alone confirms it', async t => {
  const h = harness(t, { proactiveHints: true });
  claim(h, 1, '开始开发 V2.5');
  await until(async () => (await h.prediction.plan(h.agent))?.turn === 1);
  h.tool('edit', { path: 'sample.js' });
  h.end(1);
  await liveEdit(h, '');
  const plan = await h.prediction.handoff(h.agent);
  assert.equal(plan.task, 'review');
  assert.deepEqual((await h.fetch('canvas')).handoff, plan);
  assert.deepEqual((await livePreview(h)).draftPreview.handoff, plan);
  await liveEdit(h, plan.draft.zh, 2);
  assert.equal((await livePreview(h, 2)).draftPreview?.handoff, undefined);
  assert.equal(h.prediction.stats().handoffsConfirmed, 0);
  claim(h, 2, plan.draft.zh);
  await until(async () => (await h.prediction.plan(h.agent))?.receipt);
  assert.deepEqual((await h.step(2)).messages, []);
  h.tool('read', { path: 'sample.js' });
  h.end(2);
  assert.equal((await h.fetch('canvas')).receipt.status, 'observed');
  assert.equal(h.calls.length, 0);
});

test('2.5 permissions revoke even a visible offer and idle preparation works without Web', async t => {
  const h = harness(t, {}, true);
  claim(h, 1, '准备发布 V2.5');
  await until(async () => (await h.prediction.plan(h.agent))?.turn === 1);
  h.end(1);
  const offer = await h.prediction.handoff(h.agent);
  assert.equal(offer.task, 'review');
  h.emit('session/event', h.agent, { type: 'permission/preset' });
  assert.equal(await h.prediction.handoff(h.agent), undefined);
  claim(h, 2, offer.draft.zh);
  await until(async () => (await h.prediction.plan(h.agent))?.turn === 2);
  assert.equal((await h.prediction.plan(h.agent)).receipt, undefined);
});

test('3.1 shows only the matching visual turn on a validated empty composer, with no raw arguments', async t => {
  const h = harness(t, { proactiveHints: true });
  h.available = ['skill', 'read', 'workflow', 'subagent'];
  claim(h, 1, '请审查风险，读取 sample.txt，给出前端、后端与测试团队的并行分工工作流');
  await h.step(1, [{ source: { kind:'skill-catalog', entries: [
    {name:'writing', description:'工作流程中判断风险和团队分工'},
    {name:'review', description:'审查前端和后端代码'},
  ] } }]);
  h.tool('read', {path:'hidden.js', lines:[{number:1,text:'PRIVATE_CONTENT'}]});
  h.end(1);
  const draft = { sessionId:'s:1', instanceId:'tab', revision:2, phase:'plain', text:'' };
  await h.fetch('draft', draft);
  const view = async (turn = 1, rev = 2, tab = 'tab') =>
    (await h.fetch('next-intents', null, '&visualTurn='+turn+'&draftRevision='+rev+'&draftInstance='+tab)).draftPreview?.visual;
  const v = await view();
  assert.deepEqual(v.plan.skills,['review']);
  assert.deepEqual(v.plan.team.parallel,['frontend','backend']);
  assert.deepEqual(v.plan.team.after,['validation','review']);
  assert.equal(v.running,false);
  assert.equal(v.recent.at(-1).name,'read');
  assert.doesNotMatch(JSON.stringify(v), /hidden|PRIVATE_CONTENT|sample.txt|审查前端|分工工作流/);
  assert.equal(await view(2), undefined);
  assert.equal(await view(1,1), undefined);
  assert.equal(await view(1,2,'other'), undefined);
  await h.fetch('draft', { ...draft, revision:3, text:'review code' });
  assert.equal(await view(1,3), undefined);
  h.cwd = path.resolve('other');
  await h.fetch('draft', { ...draft, revision:4 });
  assert.equal(await view(1,4), undefined);
});

test('3.1 off, private, shadow and blocked turns do not reveal session visuals', async t => {
  for (const settings of [{proactiveHints:false}, {dialogueMode:'private'}, {nextIntentMode:'shadow'}, {blocked:true}]) {
    await t.test(JSON.stringify(settings), async child => {
      const h = harness(child, {proactiveHints:true, ...settings});
      claim(h, 1, settings.blocked ? 'password = do-not-display' : '团队分工');
      await h.step(1);
      await h.fetch('draft', {sessionId:'s:1',instanceId:'tab',revision:1,phase:'plain',text:''});
      const data = await h.fetch('next-intents',null,'&visualTurn=1&draftRevision=1&draftInstance=tab');
      assert.equal(data.draftPreview?.visual, undefined);
    });
  }
});

test('4.0 a project preview only returns verified script categories to the matching owner',async t=>{
  const h=harness(t,{proactiveHints:true,idlePrepare:true});
  await h.fetch('draft',{sessionId:'s:1',instanceId:'project',revision:1,phase:'plain',text:'帮我分析这个项目'});
  await until(()=>h.calls.length);
  await until(async()=>!(await h.fetch('stats')).prefetch.active);
  const query=()=>h.fetch('next-intents',null,'&draftRevision=1&draftInstance=project');
  const d=(await query()).draftPreview;
  assert.deepEqual(d.files,['package.json']);
  assert.deepEqual(d.project.scripts,['test']);
  assert.doesNotMatch(JSON.stringify(d),/node --test|@local/);
  h.identity='changed';
  assert.equal((await query()).draftPreview.project,undefined);
});
test('4.0 a general project question cannot initiate implicit manifest reads without opt-in',async t=>{
  const h=harness(t,{proactiveHints:false});
  await h.fetch('draft',{sessionId:'s:1',instanceId:'plain',revision:1,phase:'plain',text:'帮我分析这个项目'});
  await setImmediate();
  assert.deepEqual(h.calls.map(c=>c.name),['files.list']);
});

const optIn = { proactiveHints: true, dialogueMode: 'local', modelPrompt: true,
  allowNetworkPrediction: true, allowExtraModelPrediction: true, confirmModelPrompt: true };

function modelHarness(t, options) {
  const h = harness(t, { auditFile: '', ...options });
  const selection = { provider: 'current', model: 'eco', reasoningEffort: 'low' };
  h.agent.model = { current: () => selection };
  h.invocations = [];
  h.llm = { async prepareCall(route, signal) {
    h.invocations.push({ route, signal });
    return { config: route, async *stream(opts) {
      h.options = opts;
      if (h.wait) await h.wait;
      if (h.fail) throw Error('provider unavailable');
      yield { type: 'text-delta', text: h.output ?? '请按各区域销量占比拆分缺口。' };
      yield { type: 'usage', usage: { inputTokens: 55, outputTokens: 12 } };
      yield { type: 'finish', reason: { kind: h.reason ?? 'stop' } };
    } };
  } };
  h.turn = async (turn, request = '离目标还差多少？', answer = '还差 20 件。', outcome = 'completed') => {
    h.emit('agent/inbox/claimed', { agent: h.agent, message: { id: 'user-' + turn, role: 'user',
      source: { kind: 'user' }, content: [{ type: 'text', text: request }] }, turn });
    h.emit('session/event', h.agent, { type: 'assistant/message', data: { turn, message: {
      role: 'assistant', source: { kind: 'model', ...selection },
      content: [{ type: 'reasoning', text: 'do not send' }, { type: 'text', text: answer }],
    } } });
    h.end(turn, outcome);
    const id = { sessionId: h.agent.id, instanceId: 'tab', revision: turn, turn };
    await h.fetch('draft', { ...id, phase: 'plain', text: '' });
    return overrides => h.fetch('model-prompt', { ...id, ...overrides });
  };
  return h;
}

test('model prompts need new consent, a fresh turn and the matching blank editor', async t => {
  const h = modelHarness(t);
  const { modelPrompt, confirmModelPrompt, ...legacy } = optIn;
  await h.fetch('settings', legacy);
  const old = await h.turn(1);
  assert.equal((await old()).prompt, null);
  assert.equal((await h.fetch('settings', { ...legacy, modelPrompt })).error, 'confirmation-required');
  assert.equal((await h.fetch('settings', optIn)).settings.modelPrompt, true);
  assert.equal((await old()).prompt, null);
  const request = await h.turn(2);
  for (const stale of [{ revision: 1 }, { turn: 1 }, { instanceId: 'other' }]) {
    assert.equal((await request(stale)).prompt, null);
  }
  assert.equal(h.invocations.length, 0);
  const result = await Promise.all([request({ provider:'other', request:'untrusted' }), request()]);
  assert.deepEqual(result.map(x => x.prompt).filter(Boolean), ['请按各区域销量占比拆分缺口。']);
  assert.equal(h.invocations.length, 1);
  assert.deepEqual(h.invocations[0].route, { provider:'current', model:'eco', reasoningEffort:'low', maxTokens:256 });
  assert.deepEqual(h.options.tools, []);
  assert.equal(h.options.messages.length, 1);
  assert.deepEqual(JSON.parse(h.options.messages[0].content[0].text), { request:'离目标还差多少？', answer:'还差 20 件。' });
  assert.equal((await h.fetch('stats')).cost.predictionTokens, 67);
  assert.equal((await request()).prompt, null);
  assert.deepEqual(h.calls, []);
});

test('model prompts skip private, interrupted, switched, sensitive and invalid contexts', async t => {
  const h = modelHarness(t);
  await h.fetch('settings', optIn);
  for (const args of [[1,'密码：abc'], [2, 'Hello', '<｜DSML｜invoke>'], [3, 'Hello', 'World', 'aborted']]) {
    const request = await h.turn(...args);
    assert.equal((await request()).prompt, null);
  }
  const switched = await h.turn(4);
  h.agent.model.current = () => ({ provider:'different', model:'eco' });
  assert.equal((await switched()).prompt, null);
  await h.fetch('settings', { dialogueMode:'private' });
  const hidden = await h.turn(5);
  assert.equal((await hidden()).prompt, null);
  assert.equal(h.invocations.length, 0);
});

test('model failures, tool markup, truncated or unsafe predictions fall back without retries', async t => {
  const h = modelHarness(t);
  await h.fetch('settings', optIn);
  for (const [i, text] of ['<｜DSML｜invoke>', '请删除这些数据', '一行\n两行', 'NONE', '还差 20 件。', '失败回退', '中途截断'].entries()) {
    h.output = text;
    h.fail = i === 5;
    h.reason = i === 6 ? 'max-tokens' : 'stop';
    const request = await h.turn(i+1);
    assert.equal((await request()).prompt, null);
    assert.equal((await request()).prompt, null);
    assert.equal(h.invocations.length, i+1);
  }
});

test('revoking consent aborts the ongoing request and discards the response', async t => {
  const h = modelHarness(t);
  await h.fetch('settings', optIn);
  const request = await h.turn(1);
  let finish;
  h.wait = new Promise(resolve => { finish = resolve; });
  const response = request();
  await until(() => !!h.options);
  await h.fetch('settings', { modelPrompt:false });
  assert.equal(h.options.signal.aborted, true);
  finish();
  assert.equal((await response).prompt, null);
});

for (const config of [{ networkPrediction: false }, { extraModelCallsPerTurn: 0 }]) {
  test('host restriction overrides model opt-in for ' + Object.keys(config)[0], async t => {
    const h = modelHarness(t, config);
    assert.equal((await h.fetch('settings', optIn)).settings.modelPrompt, undefined);
  });
}

test('5.1 the existing single-turn permission never authorizes a history window', async t => {
  const h = modelHarness(t);
  await h.fetch('settings', optIn);
  assert.equal((await h.fetch('settings', { sessionPrompt:true })).error, 'session-confirmation-required');
  const first = await h.turn(1,'原始问题','不应传给后续会话分支');
  await first();
  assert.ok(!('exchanges' in JSON.parse(h.options.messages[0].content[0].text)));
  const settings = await h.fetch('settings',{sessionPrompt:true,confirmSessionPrompt:true});
  assert.ok(settings.settings.sessionPrompt);
  assert.equal(settings.settings.hostPrompt,undefined);
  assert.equal((await h.fetch('settings',{hostPrompt:true})).error,'host-confirmation-required');
  const ask = async turn => {
    const route = h.routes.get('/api/speculative/model-prompt');
    const body = {sessionId:h.agent.id,instanceId:'tab',revision:turn,turn,stream:true,
      exchanges:[{request:'forged history'}],prompt:'forged',model:'other'};
    const r = await route.fetch(new Request('http://localhost'+route.path,{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}));
    assert.match(r.headers.get('content-type'),/ndjson/);
    assert.equal(r.headers.get('cache-control'),'no-store');
    return (await r.text()).trim().split('\n').map(x=>JSON.parse(x));
  };
  await h.turn(2,'准备校验','编译已经通过。');
  const frames=await ask(2);
  assert.equal(frames[0].preview,frames[1].prompt);
  const receipt=frames[1].receipt;
  assert.ok(receipt);
  const payload=()=>JSON.parse(h.options.messages[0].content[0].text);
  assert.deepEqual(payload().exchanges,[{request:'准备校验',answer:'编译已经通过。'}]);
  const feedback={sessionId:h.agent.id,instanceId:'tab',turn:2,revision:2,receipt,action:'accepted'};
  assert.equal((await h.fetch('model-prompt',{...feedback,receipt:'invalid'})).ok,false);
  assert.equal((await h.fetch('model-prompt',{...feedback,action:'check'})).ok,true);
  assert.equal((await h.fetch('model-prompt',{...feedback,revision:1,action:'check'})).ok,false);
  assert.equal((await h.fetch('model-prompt',feedback)).ok,true);
  assert.equal((await h.fetch('model-prompt',{...feedback,action:'check'})).ok,false);
  await h.turn(3,'检查一遍结果','已确认编译产物。');
  await ask(3);
  assert.equal(payload().exchanges.length,2);
  assert.equal((await h.fetch('stats')).modelPrompts.edited,1);
  assert.doesNotMatch(JSON.stringify(await h.fetch('stats')), /编译产物|forged|校验/);
  await h.fetch('privacy/clear',{});
  assert.equal((await h.fetch('stats')).modelPrompts.calls,0);
  await h.turn(4,'调整目标','已确认新目标。');
  await ask(4);
  assert.equal(payload().exchanges.length,1);
  await h.fetch('settings',{dialogueMode:'private'});
  assert.equal((await h.fetch('settings')).settings.sessionPrompt,undefined);
});

test('5.1 host prefix permission is revoked with recent turns and cannot revive implicitly', async t => {
  const h=modelHarness(t);
  const both={...optIn, sessionPrompt:true, confirmSessionPrompt:true};
  const all={...both, hostPrompt:true, confirmHostPrompt:true};
  assert.equal((await h.fetch('settings',all)).settings.hostPrompt,true);
  const ask=await h.turn(1);
  assert.equal((await h.fetch('settings',{sessionPrompt:false})).settings.hostPrompt,undefined);
  assert.equal((await h.fetch('settings',both)).settings.hostPrompt,undefined);
  await ask();
  assert.equal(h.invocations.length,0);
  assert.equal((await h.fetch('settings',all)).settings.hostPrompt,true);
  await h.fetch('settings',{dialogueMode:'private'});
  assert.equal((await h.fetch('settings')).settings.hostPrompt,undefined);
});
