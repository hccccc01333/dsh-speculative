import test from 'node:test';
import assert from 'node:assert/strict';
import { FutureMemory, validSteps } from '../src/prediction/future-memory.js';
import { WorkflowLibrary } from '../src/prediction/workflow-library.js';
import { IntentMemoryStore } from '../src/prediction/intent-memory.runtime.js';

const scope = 'a'.repeat(64);
const other = 'b'.repeat(64);
const pair = ['讲解一个概念', '来一道练习题'];
function session(limit) {
  const memory = new FutureMemory(limit);
  let turn = 0, rewards = 0;
  const submit = async (text, reason = 'completed', id = 's', ws = scope, tool) => {
    memory.begin(id, ++turn, ws, text, () => rewards++);
    if (tool) memory.tool(id, ...tool);
    memory.finish(id, turn, reason);
    await Promise.resolve();
    memory.finish(id, turn, reason);
  };
  const view = () => memory.view('s', scope);
  return { memory, submit, view, rewards: () => rewards };
}

test('successful transitions personalize one session and preserve evidence and base predictions', async () => {
  const { memory, submit, view, rewards } = session();
  for (const text of [...pair, ...pair]) await submit(text);
  assert.equal(rewards(), 4);
  assert.equal(view().pattern.count, 2);
  assert.equal(view().next, undefined);
  await submit(pair[0]);
  assert.deepEqual(view().next, { id: 'exercise', count: 2, total: 2, text: '出一道自测题，等我回答' });
  const base = ['examples','exercise'].map(type => ({ type, confidence: 0.6, source: [], requiredEvidence: ['context'] }));
  const ranked = memory.rank('s', scope, base);
  assert.equal(ranked[0].type, 'exercise');
  assert.deepEqual(ranked[0].requiredEvidence, ['context']);
  assert.deepEqual(ranked[0].source, ['session-transition']);
  assert.equal(base[0].type, 'examples');
  assert.equal(memory.rank('s', other, base), base);
  assert.equal(memory.rank('another', scope, base), base);
  assert.equal(memory.view('s', other), undefined);
});

test('repeated workflows require independent runs and ambiguous next steps stay quiet', async () => {
  const { submit, view } = session();
  for (const step of [pair[0],pair[1],pair[0]]) await submit(step);
  assert.equal(view().pattern, undefined);
  for (const step of ['举例说明', ...pair, pair[0], '举例说明', pair[0]]) await submit(step);
  assert.equal(view().next, undefined);
  const { submit: again, view: read } = session();
  for (const step of [...pair,'总结报告',...pair,'总结报告']) await again(step);
  assert.equal(read().pattern.steps.length, 3);
  assert.equal(read().pattern.count, 2);
});

test('failed tools, failed replies, truncation and cancellation break chains and support bounded recovery', async () => {
  const { submit, view, rewards } = session();
  for (const kind of ['aborted', 'error', 'max-tokens', 'blocked']) {
    await submit(pair[0]);
    await submit(pair[1] + kind, kind, 's', scope, ['read', true]);
  }
  await submit('请解释这个现象', 'completed', 's', scope, ['grep', false]);
  assert.equal(view().pattern, undefined);
  assert.equal(view().next, undefined);
  assert.equal(rewards(), 4);
  assert.deepEqual(view().inbox[1].tools, ['read']);
  for (let n = 0; n < 10; n++) await submit('分析材料' + n, 'aborted');
  assert.equal(view().inbox.length, 8);
  await submit('继续任务\n分析材料9');
  assert.equal(view().inbox.length, 7);
  await submit('总结 password=private', 'aborted');
  assert.ok(!JSON.stringify(view()).includes('private'));
});

test('stale actions, delayed workspace lookups, disposal and expiry cannot restore memory', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 10 });
  const { submit, view, memory } = session(2);
  await submit('阅读文章', 'aborted');
  const { token, inbox } = view();
  const dismiss = { token, action: 'dismiss', id: inbox[0].id };
  assert.equal(memory.control('s', scope, dismiss), 'ok');
  assert.equal(memory.control('s', scope, dismiss), 'stale');
  await submit('分析材料', 'completed', 'second');
  await submit('分析材料', 'completed', 'third');
  assert.equal(view(), undefined);
  await submit('翻译文章');
  t.mock.timers.tick(1800001);
  assert.equal(view(), undefined);
  const pending = Promise.withResolvers();
  memory.begin('s', 22, pending.promise, '阅读文章', assert.fail);
  memory.finish('s', 22, 'completed');
  memory.clearAll();
  pending.resolve(scope);
  await Promise.resolve();
  assert.equal(view(), undefined);
});

test('inbox only accepts real live branches and never stores an arbitrary client prompt', async () => {
  const { submit, view, memory } = session();
  await submit(pair[0]);
  const canvas = { goal: 'explain', branches: [{ id: 'a', label: 'one' }, { id: 'b', archived: true }] };
  const keep = id => memory.control('s', scope, { token: view().token, action: 'keep', id, text: 'bogus' }, canvas);
  assert.equal(keep('b'), 'invalid');
  assert.equal(keep('a'), 'ok');
  assert.equal(keep('a'), 'ok');
  assert.deepEqual(view().inbox.map(r => r.text), ['explain\none']);
  await submit('分析材料', 'completed', 's', other);
  assert.equal(view(), undefined);
  assert.deepEqual(memory.view('s', other).inbox, []);
});

test('workflow validation rejects malformed steps and secret-like inputs', () => {
  for (const input of [null, [], ['one'], ['one', ' '], ['a', 'b\nc'], ['one', 'secret=abc'], ['one','x'.repeat(101)], Array(7).fill('step')]) {
    assert.equal(validSteps(input), false);
  }
  assert.equal(validSteps(pair), true);
});

test('workspace library persists only approved steps, revalidates queued work and serializes clearing', async () => {
  let value = {}, writes = 0;
  const host = { open: async spec => {
    assert.throws(() => spec.global.schema.parse({ user: ['bad'] }));
    value = spec.global.schema.parse(value);
    return { global: { get: () => value, set: async next => { writes++; value = next; } }, close() {} };
  } };
  const lib = new WorkflowLibrary(() => host);
  assert.equal((await lib.read(scope)).saved, undefined);
  assert.equal(await lib.save(scope, pair, () => false), 'stale');
  assert.equal(writes, 0);
  assert.equal(await lib.save(scope, pair, () => true), 'ok');
  await lib.close();
  const reopened = new WorkflowLibrary(() => host);
  assert.deepEqual((await reopened.read(scope)).saved, pair);
  assert.equal((await reopened.read(other)).saved, undefined);
  const save = reopened.save(other, pair, () => true);
  await reopened.clear();
  assert.equal(await save, 'stale');
  assert.deepEqual(value, {});
  const unavailable = new WorkflowLibrary(() => null);
  assert.equal((await unavailable.read(scope)).available, false);
});

test('positive preferences are scoped and disappear on eviction and clear', () => {
  const store = new IntentMemoryStore({ maxSessions: 2 });
  for (const id of ['a','b']) store.observeUserText(id, '请解释递归原理');
  const first = store.predict('a')[0];
  const reward = store.pendingAcceptance('a', first.id);
  assert.ok(reward());
  assert.ok(store.predict('a')[0].confidence > first.confidence);
  assert.equal(store.predict('b')[0].confidence, first.confidence);
  store.observeUserText('c', '请解释递归原理');
  assert.equal(reward(), false);
  assert.equal(store.stats().learnedKeys, 0);
  store.clearAll();
  assert.deepEqual(store.learnedPreferences(), {});
});

test('concurrent sessions cannot overwrite a newer workspace save or restore it during a clear', async () => {
  let state = {};
  const host = { open: async () => ({ global: { get: () => state, set: async next => { state = next; } } }) };
  const lib = new WorkflowLibrary(() => host);
  const first = lib.save(scope, pair, () => true);
  const second = lib.save(scope, ['stale','edit'], () => true);
  assert.deepEqual(await Promise.all([first, second]), ['ok', 'stale']);
  assert.deepEqual((await lib.read(scope)).saved, pair);
  assert.equal(await lib.save(scope, ['updated','steps'], () => true, pair), 'ok');
  assert.equal(await lib.save(scope, pair, () => true, pair), 'stale');
  await lib.clear();
  assert.deepEqual(state, {});
});

test('unresolved, interrupted and sensitive history cannot fabricate a successful repeated pair', async () => {
  const { submit, view, memory } = session();
  await submit(pair[0]); await submit(pair[1]); await submit(pair[0]);
  memory.begin('s', 4, scope, '未完成', assert.fail);
  await Promise.resolve();
  memory.begin('s', 5, scope, pair[1]);
  memory.finish('s', 4, 'completed');
  memory.finish('s', 5, 'completed');
  await Promise.resolve();
  assert.equal(view().pattern, undefined);
  await submit('请解释密码 abcdef');
  assert.equal(view().recent, undefined);
  assert.ok(!JSON.stringify(view()).includes('abcdef'));
});

test('a coincidental suffix of an unrelated successful request does not close an interruption', async () => {
  const { submit, view } = session();
  await submit('总结第一章', 'aborted');
  await submit('帮我翻译下面这句中文\n总结第一章');
  assert.equal(view().inbox.length, 1);
  await submit('总结第一章');
  assert.equal(view().inbox.length, 0);
});

test('a temporary storage outage cannot report a successful clear then resurface a workflow', async () => {
  let stored = { [scope]: pair };
  const host = { open: async () => ({ global: { get: () => stored, set: async value => { stored = value; } } }) };
  let live = host;
  const lib = new WorkflowLibrary(() => live);
  assert.deepEqual((await lib.read(scope)).saved, pair);
  live = undefined;
  await assert.rejects(lib.clear());
  live = host;
  assert.equal((await lib.read(scope)).saved, undefined);
  await lib.clear();
  assert.deepEqual(stored, {});
});

test('workflow detection favors coverage over fragments of a shorter repeating cycle', async () => {
  const { submit, view } = session();
  for (let count = 1; count <= 13; count++) {
    for (const step of pair) await submit(step);
    if (count >= 2) {
      assert.equal(view().pattern.steps.length, 2);
      assert.equal(view().pattern.count, Math.min(12, count));
    }
  }
  const three = session();
  for (const step of [...pair, pair[0], ...pair, pair[0]]) await three.submit(step);
  assert.equal(three.view().pattern.steps.length, 3);
  assert.equal(three.view().pattern.count, 2);
});
