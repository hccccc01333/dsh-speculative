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

function harness(t, config = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  const routes = new Map(), handlers = new Map();
  const agent = { id: 's:1' };
  const h = { version: 'original', identity: 'file-a', calls: [], cwd: process.cwd(), native: 0 };
  const definition = name => name === h.disabled ? undefined : { name, description: 'Read only' };
  const tools = {
    get: definition,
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
    get(name) {
      if (name === 'storageDomain') return h.storage;
      if (name === 'workingDirectory') return h.mounted ? { ensure: async () => h.cwd } : undefined;
      if (name === 'agents') return h.mounted ? { get: () => agent } : undefined;
      if (name === 'fs') return {
        resolve: async () => ({ targetKey: h.identity }),
        stat: async () => ({ type: 'file', version: h.version }),
      };
      if (name === 'connection') return { fetch: { register(route) { routes.set(route.path, route); } } };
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
  h.end = (turn, kind = 'completed') => h.emit('session/event', agent, { type: 'turn/end', data: { turn, reason: { kind } } });
  h.fetch = async (name, payload, query = '') => {
    const route = routes.get('/api/speculative/' + name);
    const request = new Request('http://localhost' + route.path + '?sessionId=s%3A1' + query,
      payload ? { method: 'POST', body: JSON.stringify(payload) } : {});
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
  h.identity = 'file-b';
  assert.equal((await query()).draftPreview.state, 'idle');
  await h.fetch('draft', { ...draft, text: '另一个问题', revision: 8 });
  assert.equal((await query()).draftPreview, undefined);
  assert.equal((await query(8)).draftPreview.state, 'idle');
  assert.equal(JSON.stringify(await h.fetch('stats')).includes('另一个问题'), false);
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
  h.emit('agent/inbox/claimed', { agent: { id: 's:1' }, turn,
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
