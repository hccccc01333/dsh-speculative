import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { IntentPreparationEngine } from '../src/planning/intent-preparer.ts';
import { IntentMemoryStore } from '../src/prediction/intent-memory.ts';
import { AsyncScheduler } from '../src/execution/scheduler.ts';
import { ReuseStore } from '../src/store.js';

const workspaceId = process.cwd();
function fixture(options = {}) {
  let now = 1000;
  const store = new ReuseStore({ now: () => now, maxEntries: 4, ttlMs: 100 });
  const engine = new IntentPreparationEngine({ now: () => now, lookup: id => store.get(id), ...options });
  const plan = (file = 'a/foo.js', overrides = {}) => engine.plan({
    sessionId: 's', workspaceId, snapshot: { currentTopic: 'coding', mentionedEntities: [file] },
    predictions: [{ id: 'a', confidence: 0.8 }, { id: 'b', confidence: 0.7 }], ...overrides,
  });
  function record(t, overrides = {}) {
    const file = path.resolve(workspaceId, t.pathHint);
    return store.add({ agentId: 's', workspace: workspaceId, taskId: t.id, tool: 'read', requestedPath: file,
      canonicalPath: file, version: 'digest', stamp: 'file-id', value: {
        path: file, offset: 1, totalLines: 1, lines: [{ number: 1, text: 'function main() {}' }],
      }, ...overrides });
  }
  return { store, engine, plan, record, advance: ms => { now += ms; } };
}

test('only the exact session, workspace, generation, path, stamp and full range may claim evidence', () => {
  const { engine, plan, record } = fixture();
  const old = plan().tasks[0];
  const t = plan().tasks[0];
  engine.markScheduled([t.id]);
  const file = path.resolve(workspaceId, t.pathHint);
  for (const mismatch of [
    ...['b/foo.js', 'myfoo.js', 'a/FOO.js'].map(f => ({ canonicalPath: path.resolve(f) })),
    { workspace: path.dirname(workspaceId) }, { taskId: old.id }, { agentId: 's:foreign' },
    { stamp: null }, { version: null }, { value: { path: file, offset: 1, totalLines: 2, lines: [{ number: 1, text: 'partial' }] } },
  ]) assert.equal(engine.onEvidenceStored('s', t.id, record(t, mismatch)), 0);
  const id = record(t);
  assert.equal(engine.onEvidenceStored('s', old.id, id), 0);
  assert.equal(engine.onEvidenceStored('s', t.id, id), 1);
  const [e] = engine.findEvidence('s', 'a/foo.js');
  assert.equal(e.resultRef, String(id));
  assert.equal(e.version, 'digest');
  assert.deepEqual(e.range, { offset: 1, limit: 128, lines: 1 });
  assert.equal(e.expiresAt, 1100);
  assert.equal(plan('a/foo.js', { workspaceId: path.dirname(workspaceId) }).tasks.length, 1);
});

test('eviction, expiry, replacement and failed validation revoke ready and coverage together', async () => {
  for (const reason of ['eviction', 'expiry', 'replacement', 'permission', 'version']) {
    const { store, engine, plan, record, advance } = fixture();
    const t = plan().tasks[0];
    engine.markScheduled([t.id]);
    const id = record(t);
    assert.equal(engine.onEvidenceStored('s', t.id, id), 1);
    if (reason === 'eviction') for (let i = 0; i < 4; i++) store.add({ requestedPath: String(i) });
    if (reason === 'expiry') advance(100);
    if (reason === 'replacement') record(t, { stamp: 'new-file' });
    if (reason === 'permission' || reason === 'version') await engine.revalidate('s', async ref => {
      assert.equal(ref, id);
      if (reason === 'permission') throw Error('denied');
      return false;
    });
    const [p] = engine.plans('s');
    assert.equal(p.status, 'expired', reason);
    assert.equal(p.requirements[0].coverage, 0);
    assert.deepEqual(p.requirements[0].existingEvidenceIds, []);
    assert.equal(engine.evidenceStats().entries, 0);
    assert.equal(plan().tasks.length, 1);
  }
});

test('plan expiry releases ready evidence, bounded sessions abort their oldest work, disposal rejects late results', async () => {
  const { engine, plan, record, advance } = fixture({ maxSessions: 2 });
  const t = plan('a.js', { predictions: [{ id: 'a', expiresAt: 1005 }] }).tasks[0];
  engine.markScheduled([t.id]);
  assert.equal(engine.onEvidenceStored('s', t.id, record(t)), 1);
  advance(5);
  assert.equal(engine.stats().activeTasks, 0);
  assert.equal(engine.evidenceStats().entries, 0);
  for (let i = 0; i < 300; i++) plan('src/' + i + '.js', { sessionId: 's' + (i % 4) });
  assert.equal(engine.stats().activeTasks, 2);
  assert.equal(engine.stats().activePlans, 4);
  const pending = Promise.withResolvers();
  let signal;
  const { tasks } = plan();
  const executing = engine.execute('s', tasks, new AbortController().signal, async (task, s) => {
    signal = s;
    await pending.promise;
    return record(task);
  });
  engine.clearSession('s');
  assert.equal(signal.aborted, true);
  pending.resolve();
  await executing;
  assert.deepEqual(engine.plans('s'), []);
  assert.equal(engine.evidenceStats().entries, 0);
  engine.clearAll();
  assert.equal(engine.stats().activeTasks, 0);
});

test('shared cancellation detaches consumers and waits for in-flight work to stop', async () => {
  const { engine, plan, record } = fixture();
  const { tasks } = plan();
  const { id } = tasks[0];
  const pending = Promise.withResolvers();
  let signal;
  const running = engine.execute('s', tasks, new AbortController().signal, async (task, s) => {
    signal = s;
    await pending.promise;
    return record(task);
  });
  assert.equal(engine.requestCancel('other', id), 'unknown');
  assert.equal(engine.requestCancel('s', id), 'shared');
  assert.equal(engine.requestCancel('s', id, 'a'), 'shared');
  assert.equal(signal.aborted, false);
  assert.equal(engine.requestCancel('s', id, 'b'), 'requested');
  assert.equal(signal.aborted, true);
  assert.equal(engine.plans('s')[1].status, 'cancelling');
  pending.resolve();
  await running;
  assert.equal(engine.requestCancel('s', id, 'b'), 'stopped');
  assert.equal(engine.evidenceStats().entries, 0);
});

test('a queued cancellation never starts the tool or aborts the foreground', async () => {
  const scheduler = new AsyncScheduler({ maxConcurrent: 1 });
  const pending = Promise.withResolvers();
  const foreground = scheduler.submit({ priority: 'foreground', run: async signal => {
    await pending.promise;
    assert.equal(signal.aborted, false);
  } });
  const controller = new AbortController();
  let starts = 0;
  const queued = scheduler.submit({ priority: 'background', signal: controller.signal, run: async () => { starts++; } });
  controller.abort();
  await assert.rejects(queued, /cancelled/);
  assert.equal(scheduler.stats().queued, 0);
  pending.resolve();
  await foreground;
  await scheduler.drain();
  assert.equal(starts, 0);
});

test('content-specific limits, no stale file hints, measured utility, load and cold budget', () => {
  const { engine, plan } = fixture();
  const memory = new IntentMemoryStore();
  for (const [goal, limit] of [['检查代码 parser.ts', 128], ['总结文档 guide.md', 96],
    ['总结论文 paper.md', 192], ['分析数据文件 table.csv', 1], ['帮我理解物理原理', 0],
    ['检查代码 ../escape.js', 0], ['检查 /tmp/unsafe.js', 0], ['检查 D:\\src\\unsafe.js', 0]]) {
    memory.observeUserText('s', goal);
    const { tasks } = plan('', { snapshot: memory.snapshot('s') });
    assert.equal(tasks[0]?.arguments.limit ?? 0, limit, goal);
    assert.ok(tasks.length <= 1);
  }
  const observations = { samples: 4, waitMs: 100, checks: 4, verificationMs: 5, active: 1 };
  assert.equal(plan('x.js', { observations }).tasks[0].utility, 73);
  assert.equal(plan('x.js', { observations: { ...observations, queued: 2 } }).tasks.length, 0);
  assert.equal(plan('x.js', { observations: { ...observations, waitMs: 1 } }).tasks.length, 0);
  assert.equal(plan('x.js', { taskBudget: 0 }).tasks.length, 0);
  assert.equal(plan('x.js', { workspaceId: '' }).tasks.length, 0);
  const snapshot = { currentTopic: 'coding', mentionedEntities: ['a.js', 'b.js', 'c.js', 'd.js'] };
  assert.equal(plan('', { snapshot, taskBudget: 4 }).tasks.length, 2);
  assert.equal(plan('', { snapshot, taskBudget: 4, observations }).tasks.length, 4);
  engine.clearAll();
});

test('expired consumer releases its share while a later consumer still receives the read', async () => {
  const { engine, plan, advance, record } = fixture();
  const { tasks } = plan('a.js', { predictions: [{ id: 'a', expiresAt: 1010 }, { id: 'b', expiresAt: 1020 }] });
  await engine.execute('s', tasks, new AbortController().signal, async (task, signal) => {
    advance(10);
    assert.equal(engine.stats().activePlans, 1);
    assert.equal(signal.aborted, false);
    return record(task);
  });
  assert.equal(engine.plans('s')[0].status, 'ready');
  assert.deepEqual(engine.findEvidence('s', 'a.js')[0].relatedIntentIds, ['b']);
  advance(10);
  assert.equal(engine.stats().sessions, 0);
});

test('restricted glob gates one bounded read and never promotes discovery to evidence', async () => {
  const { engine, plan, record } = fixture();
  const snapshot = { currentTopic: 'coding', currentGoal: '检查 foo.js 的测试', mentionedEntities: ['foo.js'] };
  const compile = taskBudget => plan('', { taskBudget, snapshot, predictions: [{ id: 'a', type: 'inspect-tests' }] });
  assert.equal(compile(1).tasks.length, 0);
  const good = { root: '.', paths: ['test/foo.test.ts', 'test/foo.test.js'] };
  for (const value of [null, { ...good, paths: [] }, { ...good, root: '..' }, { ...good, incomplete: true },
    { ...good, paths: ['../test/foo.test.js', 'test/other.test.ts', 'test/foo.test.js/evil'] }, good]) {
    const calls = [];
    const { tasks } = compile(4);
    assert.equal(tasks.length, 2);
    await engine.execute('s', tasks, new AbortController().signal, async t => {
      calls.push(t.arguments);
      if (t.capability === 'file.glob') {
        if (!value) throw Error('tool-unavailable');
        return { isError: false, value };
      }
      return record(t);
    });
    assert.deepEqual(calls[0], { pattern: 'test/foo.test.*' });
    assert.equal(calls.length, value === good ? 2 : 1);
    assert.equal(engine.evidenceStats().entries, value === good ? 1 : 0);
    if (value === good) {
      assert.deepEqual(calls[1], { offset: 1, limit: 128, path: 'test/foo.test.js' });
      assert.equal(engine.plans('s')[0].status, 'ready');
    } else assert.equal(engine.plans('s')[0].status, 'failed');
  }
});
