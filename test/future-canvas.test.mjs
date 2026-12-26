import test from 'node:test';
import assert from 'node:assert/strict';
import { FutureCanvas } from '../src/planning/future-canvas.js';

function fixture(count = 2) {
  const store = new FutureCanvas(2);
  const predictions = ['分析产品价值', '比较服务器费用', '评估产品成本'].slice(0, count).map((description, i) =>
    ({ id: 'intent-' + i, type: String(i), description, confidence: .7 - .1 * i }));
  const confirm = (currentGoal, id = 's') => store.confirm(id, { currentGoal, unresolvedQuestions: ['需要登录吗？'] }, predictions, []);
  confirm('设计一个必须使用服务器的方案');
  store.bind('s', predictions, 'root');
  const view = () => store.view('s', []);
  const run = (text, ids = []) => store.control('s', { revision: view().revision, text, ids }, [], assert.fail);
  return { store, predictions, confirm, run, view, ids: view().branches.map(b => b.id) };
}

test('canvas requires unambiguous targets, keeps the same revision after invalid instructions', () => {
  const { store, run, view, ids } = fixture(3);
  const before = view();
  for (const command of ['这个方向先保留', '这个不用准备', '取消产品', '把这两个方向结合起来', '回到刚才那个方向']) {
    assert.equal(run(command), 'clarify');
  }
  assert.equal(run('合并', [ids[0], ids[0]]), 'clarify');
  assert.equal(run('取消', ['other-session']), 'clarify');
  assert.equal(run('取消', 'not-an-array'), 'clarify');
  assert.equal(run('取消'.repeat(100)), 'invalid');
  assert.equal(run('删除所有文件'), 'invalid');
  assert.deepEqual(view(), before);
  assert.equal(run('这个方向先保留', [ids[0]]), 'ok');
  assert.equal(view().branches[0].locked, true);
  assert.equal(store.control('s', { action: 'cancel', revision: before.revision, ids: [ids[0]] }, [], assert.fail), 'stale');
  assert.equal(view().branches[0].archived, false);
});

test('local instructions change planner order and survive regenerated intent ids without creating permissions', () => {
  const { store, run, view, predictions, ids } = fixture();
  const next = predictions.map(p => ({ ...p, id: 'next-' + p.id }));
  assert.equal(run('先研究服务器费用'), 'ok');
  assert.deepEqual(store.ordered('s', next), [...next].reverse());
  assert.equal(run('这个方向不用考虑', [ids[1]]), 'ok');
  assert.deepEqual(store.ordered('s', next), [next[0]]);
  assert.equal(run('回到刚才那个方向'), 'ok');
  assert.equal(view().priority, ids[1]);
  assert.equal(run('直接给我最终方案'), 'ok');
  assert.equal(view().folded, true);
  assert.deepEqual(view().questions, ['需要登录吗？']);
  assert.equal(run('展开'), 'ok');
  assert.equal(view().folded, false);
  assert.equal(run('先研究产品价值'), 'ok');
  assert.equal(view().priority, ids[0]);
  assert.equal(run('先研究用户留存'), 'ok');
  assert.equal(view().branches.at(-1).label, '研究用户留存');
  assert.equal(store.ordered('s', next).length, 2);
});

test('sandbox alternatives preserve assumptions, conflicts and provenance without planning speculative tools', () => {
  const { store, run, view, predictions } = fixture();
  const before = view();
  assert.equal(run('如果不使用服务器呢？'), 'ok');
  assert.equal(run('假如使用服务器呢？'), 'ok');
  const pair = view().branches.slice(-2);
  assert.deepEqual(pair.map(b => b.impact), ['local', 'server']);
  assert.deepEqual(pair[0].conflicts, ['server']);
  assert.ok(pair.every(b => b.status === 'simulation' && !b.tasks.length));
  const sources = pair.map(b => b.id);
  assert.equal(run('把这两个方案结合起来', sources), 'ok');
  const merged = view().branches.at(-1);
  assert.deepEqual(merged.sources, sources);
  assert.deepEqual(merged.conflicts, ['server']);
  assert.deepEqual(view().branches.slice(0, 2), before.branches);
  assert.equal(view().goal, before.goal);
  assert.deepEqual(store.ordered('s', predictions), predictions);
  assert.deepEqual(view().replay, []);
  for (let i = 0; i < 5; i++) assert.equal(run('如果预算减少' + i), 'ok');
  assert.equal(run('如果离线'), 'limit');
  assert.equal(view().branches.length, 10);
});

test('locked paths survive a turn as labels, replay distinguishes submitted hits, alternatives and redirects', () => {
  const { run, view, ids, confirm } = fixture();
  run('这个方向先保留', [ids[0]]);
  assert.deepEqual(view().replay, []);
  confirm('请分析产品价值');
  assert.deepEqual(view().replay[0].suggestions.map(s => s.outcome), ['hit', 'unused']);
  const past = view().branches.find(b => b.id === ids[0]);
  assert.ok(past.locked && past.archived);
  assert.equal(run('回到刚才那个方向'), 'ok');
  assert.equal(view().branches.at(-1).status, 'unverified');
  confirm('帮我写一个故事');
  assert.equal(view().replay[0].suggestions[0].outcome, 'changed');
  for (let i = 0; i < 12; i++) confirm('另一个目标' + i);
  assert.equal(view().replay.length, 8);
});

test('canvas state is bounded by session, expiry and workspace', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100 });
  const { store, confirm, view, predictions } = fixture();
  store.bind('s', predictions, 'different');
  assert.equal(view().goal, undefined);
  confirm('first'); confirm('second', 'two'); confirm('third', 'three');
  assert.equal(store.token('s'), undefined);
  assert.equal(store.view('two', []).goal, 'second');
  t.mock.timers.tick(30 * 60_000);
  assert.equal(store.view('two', []).goal, undefined);
});

test('only balanced mode learns from recent completed work and never increases the configured limit', () => {
  const { store, predictions } = fixture();
  const options = { learning: true, balanced: true, budget: 2 };
  for (let turn = 1; turn <= 5; turn++) {
    store.confirm('u', { currentGoal: 'task', unresolvedQuestions: [] }, predictions, [], undefined, 'task', turn);
    const row = store.activity('u');
    row.idleReads++;
    row.dismissed = true;
    if (turn === 2) row.failed++;
    store.finish('u', turn, turn === 3 ? 'aborted' : 'completed');
  }
  assert.equal(store.director('u', options).samples, 2);
  assert.equal(store.director('u', options).reduced, false);
  store.confirm('u', { currentGoal: 'task', unresolvedQuestions: [] }, predictions, [], undefined, 'task', 6);
  store.finish('u', 6, 'completed');
  assert.equal(store.director('u', options).budget, 1);
  assert.equal(store.director('u', options).quiet, true);
  for (const setting of [{ learning: false }, { balanced: false }]) {
    const policy = store.director('u', { ...options, ...setting });
    assert.equal(policy.budget, 2);
    assert.equal(policy.quiet, false);
  }
  assert.equal(store.director('u', { ...options, budget: 0 }).budget, 0);
  assert.equal(store.director('u', { ...options, budget: 1 }).budget, 1);
  store.resetPolicy();
  assert.equal(store.director('u', options).samples, 0);
  assert.equal(store.director('u', options).quiet, false);
});
