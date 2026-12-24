import test from 'node:test';
import assert from 'node:assert/strict';
import { ReadOnlyToolRegistry } from '../src/execution/read-only-registry.ts';
import { DshToolAdapter } from '../src/execution/tool-adapter.ts';
import { AsyncScheduler } from '../src/execution/scheduler.ts';
import { speculation } from '../src/prefetch.js';

test('read-only registry allows explicit safe tools and denies unknown, shell and write tools', () => {
  const registry = new ReadOnlyToolRegistry();
  assert.equal(registry.authorize('read', { file_path: 'src/a.js' }).allowed, true);
  assert.equal(registry.authorize('read', { file_path: 'src/a.js', unexpected: true }).reason, 'argument-validation-failed');
  assert.equal(registry.authorize('read', {}).reason, 'missing-required-slot:file_path');
  assert.equal(registry.authorize('grep', { pattern: 'TODO' }).allowed, true);
  assert.equal(registry.authorize('pwsh', { command: 'git log' }).reason, 'shell-or-write-tool-denied');
  assert.equal(registry.authorize('write', { file_path: 'x' }).reason, 'shell-or-write-tool-denied');
  assert.equal(registry.authorize('some-unlisted-tool', {}).reason, 'tool-not-in-read-only-allowlist');
  assert.equal(registry.authorize('', {}).reason, 'missing-tool-name');

  registry.register({
    name: 'mcp__docs__search',
    category: 'mcp',
    riskLevel: 0.15,
    requiredSlots: ['query'],
    validate: (args) => typeof args.query === 'string' && args.query.length > 0,
  });
  const mcp = registry.authorize('mcp__docs__search', { query: 'install' });
  assert.equal(mcp.allowed, true);
  assert.equal(mcp.category, 'mcp');
  assert.equal(registry.get('mcp__docs__search').riskLevel, 0.15);
  assert.throws(() => registry.register({ name: 'bash', category: 'project', riskLevel: 0.1 }), /not read-only eligible/);
  assert.throws(() => registry.register({ name: 'mcp__docs__search', category: 'mcp', riskLevel: 0.1 }), /already registered/);
  assert.equal(registry.list().length >= 9, true);
  assert.equal(registry.unregister('mcp__docs__search'), true);
});

test('tool adapter lists descriptors, authorizes availability and executes a guarded batch', async () => {
  let captured;
  let executeCalls = 0;
  const tools = {
    async execute(batch) {
      captured = batch;
      executeCalls += 1;
      return { results: [{ callId: batch.calls[0].id, result: { isError: false, value: { path: 'src/a.js' } } }] };
    },
    get(name) {
      if (name === 'read') return { name: 'read', description: 'Read a file', parameters: { required: ['file_path'] } };
      if (name === 'grep') return { name: 'grep', description: 'Search text', parameters: { required: ['pattern'] } };
      if (name === 'pwsh') return { name: 'pwsh', description: 'Run shell', parameters: { required: ['command'] } };
      throw new Error('not found');
    },
    getAll() {
      return [
        { name: 'read', description: 'Read a file', parameters: { required: ['file_path'] } },
        { name: 'grep', description: 'Search text', parameters: { required: ['pattern'] } },
        { name: 'pwsh', description: 'Run shell', parameters: { required: ['command'] } },
      ];
    },
  };
  const registry = new ReadOnlyToolRegistry();
  const adapter = new DshToolAdapter({
    tools,
    registry,
    environmentVersion: async () => 'dsh-0.3.0-rc.5',
  });

  const descriptors = await adapter.listTools();
  assert.deepEqual(descriptors.map((item) => item.name), ['grep', 'pwsh', 'read']);
  assert.deepEqual(descriptors.find((item) => item.name === 'read').requiredSlots, ['file_path']);
  const decision = await adapter.authorize({ name: 'read', arguments: { file_path: 'src/a.js' } });
  assert.equal(decision.allowed, true);
  assert.equal(decision.reason, 'read-only-allowlist');
  assert.equal(decision.category, 'filesystem');
  assert.equal((await adapter.authorize({ name: 'pwsh', arguments: { command: 'git log' } })).reason, 'shell-or-write-tool-denied');
  const missing = await adapter.authorize({ name: 'glob', arguments: { pattern: '*.js' } });
  assert.equal(missing.allowed, false);
  assert.equal(missing.reason, 'tool-unavailable');

  const controller = new AbortController();
  const result = await adapter.execute(
    { name: 'read', arguments: { file_path: 'src/a.js' } },
    controller.signal,
    { agent: { id: 'agent-1' } },
  );
  assert.equal(executeCalls, 1);
  assert.equal(result.results[0].result.isError, false);
  assert.equal(captured.calls.length, 1);
  assert.equal(captured.calls[0].type, 'tool-call');
  assert.equal(captured.calls[0].name, 'read');
  assert.equal(captured.calls[0].arguments, '{"file_path":"src/a.js"}');
  assert.equal(captured.maxParallelToolCalls, 1);
  assert.equal(captured.agent.id, 'agent-1');
  assert.equal(captured.log, undefined);
  assert.equal(captured.signal, controller.signal);
  const grepResult = await adapter.execute({ name: 'grep', arguments: { pattern: 'TODO' } }, controller.signal);
  assert.equal(grepResult.results[0].result.isError, false);
  assert.equal(captured.calls[0].name, 'grep');
  assert.equal(captured.calls[0].arguments, '{"pattern":"TODO"}');
  assert.equal(executeCalls, 2);

  await assert.rejects(
    adapter.execute({ name: 'write', arguments: { file_path: 'x' } }, controller.signal),
    (error) => error.code === 'WRITE_SIDE_EFFECT_BLOCKED' && /tool not authorized: write: shell-or-write-tool-denied/.test(error.message),
  );
  assert.equal(executeCalls, 2);
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(adapter.execute({ name: 'read', arguments: { file_path: 'x' } }, aborted.signal), /aborted/);
  assert.equal(await adapter.getEnvironmentVersion(), 'dsh-0.3.0-rc.5');

  const minimal = new DshToolAdapter({ tools: { execute: async () => ({}) }, registry, environmentVersion: 'fixed' });
  assert.deepEqual(await minimal.listTools(), []);
  assert.equal(await minimal.getEnvironmentVersion(), 'fixed');
  const noVersion = new DshToolAdapter({ tools: { execute: async () => ({}) }, registry });
  assert.equal(await noVersion.getEnvironmentVersion(), 'unknown');
});

test('tool adapter can queue guarded execution on the async scheduler', async () => {
  const scheduler = new AsyncScheduler({ maxConcurrent: 1 });
  let releaseBlocker;
  const blocker = scheduler.submit({
    id: 'blocker',
    priority: 'foreground',
    run: () => new Promise((resolve) => { releaseBlocker = resolve; }),
  });
  const tools = {
    get(name) {
      return name === 'read' ? { name: 'read', parameters: { required: ['file_path'] } } : undefined;
    },
    async execute(batch) {
      assert.equal(batch.signal.aborted, false);
      assert.equal(speculation.getStore()?.agentId, 'a1');
      return { results: [{ callId: batch.calls[0].id, result: { isError: false, value: { ok: true } } }] };
    },
  };
  const registry = new ReadOnlyToolRegistry();
  const adapter = new DshToolAdapter({ tools, registry, scheduler, priority: 'background' });
  const pending = speculation.run({ agentId: 'a1', allows: () => true }, () =>
    adapter.execute({ name: 'read', arguments: { file_path: 'src/a.js' } }, new AbortController().signal),
  );
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(scheduler.stats().queued, 1);
  assert.equal(scheduler.stats().active, 1);
  releaseBlocker('done');
  assert.equal(await blocker, 'done');
  const result = await pending;
  assert.equal(result.results[0].result.value.ok, true);
  assert.equal(scheduler.stats().completed, 2);
  assert.equal(scheduler.stats().queued, 0);
  assert.equal(await adapter.getEnvironmentVersion(), 'unknown');
});
