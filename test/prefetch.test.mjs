import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import {
  createPrefetcher,
  createSpeculationGuard,
  speculation,
} from '../src/prefetch.js';
import { ReuseStore } from '../src/store.js';
import { createReuseService } from '../src/reuse.js';
import { mkdtemp as makeTemp, readFile, writeFile } from 'node:fs/promises';

const definition = {
  name: 'read',
  description: 'Read a UTF-8 text file',
  parameters: {},
  output: { schema: { type: 'object' } },
  host: 'bound',
};

function readValue(absPath) {
  return {
    path: absPath,
    offset: 1,
    lines: [
      { number: 1, text: 'a' },
      { number: 2, text: 'b' },
    ],
    totalLines: 2,
  };
}

function waitFor(predicate, timeoutMs = 500) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (predicate()) return resolve();
      if (Date.now() - started > timeoutMs) return reject(new Error('waitFor timeout'));
      setTimeout(tick, 5);
    };
    tick();
  });
}

test('speculation guard denies non-read calls and never requests approval', async () => {
  const guard = createSpeculationGuard();

  const denied = await speculation.run({ agentId: 's1' }, () =>
    guard.preExecute({ name: 'write', agent: { id: 's1' } }, async () => ({ kind: 'allow' })),
  );
  assert.equal(denied.kind, 'deny');

  const asked = await speculation.run({ agentId: 's1' }, () =>
    guard.preExecute({ name: 'read', agent: { id: 's1' } }, async () => ({ kind: 'ask' })),
  );
  assert.equal(asked.kind, 'deny');

  const allowed = await speculation.run({ agentId: 's1' }, () =>
    guard.preExecute({ name: 'read', agent: { id: 's1' } }, async () => ({ kind: 'allow' })),
  );
  assert.equal(allowed.kind, 'allow');

  const outside = await guard.preExecute({ name: 'read', agent: { id: 's1' } }, async () => ({ kind: 'ask' }));
  assert.equal(outside.kind, 'ask');

  const approval = await speculation.run({ agentId: 's1' }, () =>
    guard.approval({ agent: { id: 's1' } }, async () => 'allowed-once'),
  );
  assert.equal(approval, 'rejected');
  const normalApproval = await guard.approval({ agent: { id: 's1' } }, async () => 'allowed-once');
  assert.equal(normalApproval, 'allowed-once');
});

test('a speculative read never emits a store audit event', async (t) => {
  const dir = await makeTemp(path.join(os.tmpdir(), 'dsh-spec-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'quiet.txt');
  await writeFile(filePath, 'a\nb');

  const audit = [];
  const store = new ReuseStore({ maxEntries: 8, ttlMs: 60000 });
  const service = createReuseService({
    store,
    maxFileBytes: 1024 * 1024,
    maxValueChars: 1024 * 1024,
    audit: (event) => audit.push(event),
  });
  const run = {
    name: 'read',
    host: undefined,
    agent: { id: 's1' },
    signal: new AbortController().signal,
    definition,
    arguments: { file_path: filePath },
  };
  const next = async () => ({
    isError: false,
    value: {
      path: filePath,
      offset: 1,
      lines: [{ number: 1, text: 'a' }, { number: 2, text: 'b' }],
      totalLines: 2,
    },
  });

  await speculation.run({ agentId: 's1' }, () => service.handle(run, next));
  assert.equal(store.stats().entries, 1);
  assert.equal(audit.some((event) => event.event === 'store'), false);

  audit.length = 0;
  await speculation.run({ agentId: 's1' }, () => service.handle(run, next));
  assert.equal(audit.some((event) => event.event === 'hit'), true);
  assert.equal(JSON.stringify(audit).includes('quiet.txt'), false);
});

test('prefetch resolves relative paths, stays inside cwd and records through the callback', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-spec-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, 'src'), { recursive: true });
  await writeFile(path.join(dir, 'src', 'app.js'), 'x');

  const calls = [];
  const stored = [];
  const audit = [];
  let scopedAgent;
  const tools = {
    get(name, agent) {
      assert.equal(name, 'read');
      assert.equal(agent.id, 's1');
      return definition;
    },
    async execute(input) {
      calls.push(input);
      scopedAgent = speculation.getStore();
      return {
        results: input.calls.map((call) => {
          const args = JSON.parse(call.arguments);
          return { callId: call.id, result: { isError: false, value: readValue(args.file_path) } };
        }),
        additionalContexts: [],
        concluded: false,
      };
    },
  };
  const prefetcher = createPrefetcher({
    tools,
    getAgent: (id) => (id === 's1' ? { id: 's1' } : undefined),
    workingDirectory: { ensure: async () => dir },
    recordResult: async (record) => {
      stored.push(record);
      return true;
    },
    audit: (event) => audit.push(event),
    maxPerDraft: 2,
    timeoutMs: 1000,
  });

  prefetcher.schedule(
    { sessionId: 's1', revision: 3, instanceId: 'tab' },
    [
      { id: 'file.read', capability: 'file.read', arguments: { path: 'src/app.js' } },
      { id: 'files.list', capability: 'files.list', arguments: { path: '.' } },
      { id: 'file.read', capability: 'file.read', arguments: { path: path.join(path.dirname(dir), 'outside.txt') } },
    ],
  );

  await waitFor(() => audit.some((event) => event.outcome === 'stored'));
  assert.equal(prefetcher.stats().scheduled, 1);
  assert.equal(prefetcher.stats().stored, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0].calls[0].arguments), { file_path: path.join(dir, 'src', 'app.js') });
  assert.equal(calls[0].agent.id, 's1');
  assert.equal(calls[0].log, undefined);
  assert.equal(calls[0].toolStep, undefined);
  assert.equal(scopedAgent.agentId, 's1');
  assert.equal(typeof scopedAgent.allows, 'function');
  assert.equal(scopedAgent.allows({ name: 'read', arguments: {} }), true);
  assert.equal(scopedAgent.allows({ name: 'write', arguments: {} }), false);
  assert.equal(stored.length, 1);
  assert.equal(stored[0].args.file_path, path.join(dir, 'src', 'app.js'));
  assert.equal(stored[0].definition, definition);
  assert.equal(stored[0].result.isError, false);
  const storedAudit = audit.find((event) => event.outcome === 'stored');
  assert.equal(typeof storedAudit.target, 'string');
  assert.equal(JSON.stringify(storedAudit).includes('app.js'), false);
});

test('a new draft cancels the previous prefetch before its result is recorded', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-spec-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'first.txt'), 'x');
  await writeFile(path.join(dir, 'second.txt'), 'x');

  const dispatched = Promise.withResolvers();
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const stored = [];
  const audit = [];
  const tools = {
    get: () => definition,
    async execute(input) {
      dispatched.resolve();
      await gate;
      return {
        results: input.calls.map((call) => {
          const args = JSON.parse(call.arguments);
          return { callId: call.id, result: { isError: false, value: readValue(args.file_path) } };
        }),
        additionalContexts: [],
        concluded: false,
      };
    },
  };
  const prefetcher = createPrefetcher({
    tools,
    getAgent: () => ({ id: 's1' }),
    workingDirectory: { ensure: async () => dir },
    recordResult: async (record) => {
      stored.push(record);
      return true;
    },
    audit: (event) => audit.push(event),
    maxPerDraft: 1,
    timeoutMs: 2000,
  });

  const first = prefetcher.schedule(
    { sessionId: 's1', revision: 1, instanceId: 'tab' },
    [{ id: 'file.read', capability: 'file.read', arguments: { path: 'first.txt' } }],
  );
  await Promise.race([dispatched.promise, first.then(() => assert.fail('first read never dispatched'))]);

  const second = prefetcher.schedule(
    { sessionId: 's1', revision: 2, instanceId: 'tab' },
    [{ id: 'file.read', capability: 'file.read', arguments: { path: 'second.txt' } }],
  );
  release();

  await Promise.all([first, second]);
  assert.equal(stored.length, 1);
  assert.equal(stored[0].args.file_path, path.join(dir, 'second.txt'));
  assert.equal(audit.some((event) => event.outcome === 'stale'), true);
  assert.equal(prefetcher.stats().scheduled, 2);
  assert.equal(prefetcher.stats().stale, 1);
  assert.equal(prefetcher.stats().stored, 1);
  assert.equal(prefetcher.size(), 0);
});

test('a prefetched read is served to a later narrower model read', async (t) => {
  const dir = await makeTemp(path.join(os.tmpdir(), 'dsh-spec-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'doc.txt');
  await writeFile(filePath, 'a\nb\nc\nd\ne');

  const store = new ReuseStore({ maxEntries: 16, ttlMs: 60000 });
  const audit = [];
  const service = createReuseService({
    store,
    maxFileBytes: 1024 * 1024,
    maxValueChars: 1024 * 1024,
    audit: (event) => audit.push(event),
    resolvePath: async (_agent, _signal, filePath) => path.resolve(dir, filePath),
  });
  const executeCalls = [];
  const tools = {
    get: () => definition,
    async execute(input) {
      executeCalls.push(input);
      const results = [];
      for (const call of input.calls) {
        const args = JSON.parse(call.arguments);
        const text = await readFile(args.file_path, 'utf8');
        const all = text.split('\n');
        results.push({
          callId: call.id,
          result: {
            isError: false,
            value: {
              path: args.file_path,
              offset: 1,
              lines: all.map((line, index) => ({ number: index + 1, text: line })),
              totalLines: all.length,
            },
          },
        });
      }
      return { results, additionalContexts: [], concluded: false };
    },
  };
  const prefetcher = createPrefetcher({
    tools,
    getAgent: () => ({ id: 's1' }),
    workingDirectory: { ensure: async () => dir },
    recordResult: service.recordResult,
    audit: (event) => audit.push(event),
    maxPerDraft: 1,
    timeoutMs: 2000,
  });

  prefetcher.schedule(
    { sessionId: 's1', revision: 1, instanceId: 'tab' },
    [{ id: 'file.read', capability: 'file.read', arguments: { path: 'doc.txt' } }],
  );
  await waitFor(() => store.stats().entries === 1 && audit.some((event) => event.outcome === 'stored'));
  assert.equal(executeCalls.length, 1);
  assert.equal(audit.some((event) => event.event === 'store'), false);

  let nextCalled = 0;
  const result = await service.handle(
    {
      name: 'read',
      arguments: { file_path: 'doc.txt', offset: 2, limit: 2 },
      definition,
      host: undefined,
      agent: { id: 's1' },
      signal: new AbortController().signal,
    },
    async () => {
      nextCalled += 1;
      return { isError: true, error: { message: 'should not execute' }, content: [] };
    },
  );
  assert.equal(nextCalled, 0);
  assert.equal(result.isError, false);
  assert.equal(result.value.offset, 2);
  assert.deepEqual(result.value.lines.map((line) => line.number), [2, 3]);
  assert.equal(store.stats().rangeHits, 1);
});

test('adapter-backed read prefetch executes independent targets in parallel', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-parallel-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, 'src'), { recursive: true });
  const first = path.join(dir, 'src', 'a.js');
  const second = path.join(dir, 'src', 'b.js');
  await writeFile(first, 'a\nb');
  await writeFile(second, 'a\nb');
  let active = 0;
  let maxActive = 0;
  const stored = [];
  const adapter = {
    async execute(request) {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 30));
      active -= 1;
      return { results: [{ callId: 'x', result: { isError: false, value: readValue(request.arguments.file_path) } }] };
    },
  };
  const prefetcher = createPrefetcher({
    tools: { get: () => definition },
    adapter,
    getAgent: () => ({ id: 's1' }),
    workingDirectory: { ensure: async () => dir },
    recordResult: async (record) => { stored.push(record); return true; },
    audit: () => {},
    maxPerDraft: 2,
    timeoutMs: 1000,
  });
  prefetcher.schedule(
    { sessionId: 's1', revision: 1, instanceId: 'tab' },
    [
      { id: 'file.read', capability: 'file.read', arguments: { path: 'src/a.js' }, confidence: 0.7 },
      { id: 'file.read', capability: 'file.read', arguments: { path: 'src/b.js' }, confidence: 0.6 },
    ],
  );
  await waitFor(() => stored.length === 2);
  assert.equal(maxActive, 2);
  assert.equal(prefetcher.stats().stored, 2);
  assert.deepEqual(stored.map((item) => item.args.file_path).sort(), [first, second].sort());
});

test('formal read can wait for an in-flight matching prefetch and cancels cleanly on mismatch/timeout', async (t) => {
  const dir = await makeTemp(path.join(os.tmpdir(), 'dsh-inflight-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'inflight.txt');
  await writeFile(filePath, 'a\nb');
  let release;
  let calls = 0;
  const tools = {
    get: () => definition,
    getAll: () => [definition],
    async execute({ calls: batch }) {
      calls += batch.length;
      await new Promise((resolve) => { release = resolve; });
      return { results: batch.map((call) => ({ callId: call.id, result: { isError: false, value: readValue(filePath) } })), additionalContexts: [], concluded: false };
    },
  };
  const prefetcher = createPrefetcher({
    tools,
    getAgent: () => ({ id: 's1' }),
    workingDirectory: { ensure: async () => dir },
    recordResult: async () => true,
    maxPerDraft: 1,
    timeoutMs: 1000,
  });
  prefetcher.schedule({ sessionId: 's1', revision: 1, instanceId: 'tab' }, [{ id: 'file.read', capability: 'file.read', arguments: { path: 'inflight.txt' } }]);
  await waitFor(() => calls === 1);
  assert.equal(await prefetcher.waitFor('s1', path.join(dir, 'other.txt'), 'other.txt', 10), false, 'different resource must not wait/share');
  const joins = [];
  const note = ok => joins.push(ok);
  assert.equal(await prefetcher.waitFor('s1', path.join(dir, 'other.txt'), 'other.txt', 1, note), false);
  assert.deepEqual(joins, []);
  assert.equal(await prefetcher.waitFor('s1', filePath, 'inflight.txt', 2, note), false);
  const waiting = prefetcher.waitFor('s1', filePath, 'inflight.txt', 500, note);
  setTimeout(() => release?.(), 20);
  assert.equal(await waiting, true, 'matching in-flight task resolves completed');
  assert.deepEqual(joins,[false,true]);
  assert.equal(await prefetcher.waitFor('s1', filePath, 'inflight.txt', 20), false, 'finished task is no longer in flight');
});

test('L4 related test file is prefetched when it exists beside a predicted source file', async (t) => {
  const dir = await makeTemp(path.join(os.tmpdir(), 'dsh-related-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, 'src'));
  await writeFile(path.join(dir, 'src', 'app.js'), 'a\nb');
  await writeFile(path.join(dir, 'src', 'app.test.js'), 'a\nb');
  const stored = [];
  const tools = {
    get: () => definition,
    getAll: () => [definition],
    async execute({ calls }) {
      return { results: calls.map((call) => ({ callId: call.id, result: { isError: false, value: readValue(JSON.parse(call.arguments).file_path) } })), additionalContexts: [], concluded: false };
    },
  };
  const prefetcher = createPrefetcher({
    tools, getAgent: () => ({ id: 's1' }), workingDirectory: { ensure: async () => dir },
    recordResult: async (record) => { stored.push(record); return true; }, maxPerDraft: 1, maxRelated: 1, timeoutMs: 1000,
  });
  prefetcher.schedule({ sessionId: 's1', revision: 1, instanceId: 'tab' }, [{ id: 'file.read', capability: 'file.read', arguments: { path: 'src/app.js' } }]);
  await waitFor(() => stored.length === 2);
  const names = stored.map((item) => path.basename(item.args.file_path)).sort();
  assert.deepEqual(names, ['app.js', 'app.test.js']);
  assert.ok(stored.some((item) => item.related === true && path.basename(item.args.file_path) === 'app.test.js'));
});
