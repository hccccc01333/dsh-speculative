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
  h.emit = (name, payload) => handlers.get(name)?.forEach(fn => fn(payload));
  h.fetch = async (name, payload) => {
    const route = routes.get('/api/speculative/' + name);
    const request = new Request('http://localhost' + route.path + '?sessionId=s%3A1',
      payload ? { method: 'POST', body: JSON.stringify(payload) } : {});
    return (await route.fetch(request)).json();
  };
  h.idle = async (text = '总结 test/fixtures/demo.txt 的内容') => {
    const submit = { sessionId: agent.id, instanceId: 'tab', phase: 'plain', revision: 1 };
    await h.fetch('draft', { ...submit, text, rawPhase: 'submitting' });
    await h.fetch('draft', { ...submit, text: '', revision: 2 });
    h.emit('agent/status', { agent, status: 'running' });
    h.emit('agent/status', { agent, status: 'idle' });
    t.mock.timers.tick(1501);
    await until(async () => (await h.fetch('next-intents')).predictions.length);
  };
  h.done = () => until(async () => !(await h.fetch('stats')).idlePreparation.busy);
  h.formal = async (name = 'read', args = { file_path: path.resolve('test/fixtures/demo.txt'), offset: 1, limit: 2 }) => {
    const exec = { agent, name, arguments: args, definition: definition(name), signal: new AbortController().signal };
    return handlers.get('tools/execute').reduceRight((next, fn) => () => fn(exec, next),
      async () => { h.native++; return { isError: false, value: 'native' }; })();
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
