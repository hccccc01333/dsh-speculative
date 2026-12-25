import test from 'node:test';
import assert from 'node:assert/strict';
import { IntentMemoryStore } from '../src/prediction/intent-memory.ts';
import { IntentPreparationEngine } from '../src/planning/intent-preparer.ts';

test('dynamic suggestions include concrete task entities and goals instead of repeating fixed templates', () => {
  const memory = new IntentMemoryStore({ now: () => 1000 });
  memory.observeUserText('n', '帮我续写德莱尔与奥古斯特决裂后的战斗');
  assert.equal(memory.predict('n')[0].description, '继续创作德莱尔与奥古斯特决裂后的战斗');
  memory.clear('n');
  memory.observeUserText('l', '为什么类别不平衡时准确率可能具有误导性？');
  assert.equal(memory.predict('l')[0].description, '用具体例子说明：为什么类别不平衡时准确率可能具有误导性');
  memory.clear('c');
  memory.observeUserText('c', '帮我检查 src/execution/reuse.js 的测试覆盖');
  assert.equal(memory.predict('c')[0].description, '检查 reuse.js 的相关测试与边界行为');
});

test('intent planner compiles file needs, merges shared tasks, tracks real evidence and cancels stale plans', () => {
  let now = 5000;
  const memory = new IntentMemoryStore({ now: () => now });
  memory.observeUserText('s1', '帮我分析 src/execution/reuse.js 和 src/prefetch.js 的测试与修改方案');
  const predictions = memory.predict('s1');
  const engine = new IntentPreparationEngine({ now: () => now });
  const result = engine.plan({ sessionId: 's1', revision: 2, snapshot: memory.snapshot('s1'), predictions, taskBudget: 2 });
  assert.ok(result.plans.length >= 1 && result.plans.length <= 3);
  assert.equal(result.tasks.length, 2);
  assert.deepEqual(result.tasks.map((task) => task.arguments.path).sort(), ['src/execution/reuse.js', 'src/prefetch.js']);
  assert.ok(result.sharedCount >= 1, 'same file resources are shared across predicted intents');
  assert.ok(result.tasks.every((task) => task.relatedIntentIds.length >= 2));
  assert.ok(result.tasks.every((task) => typeof task.utility === 'number'));
  engine.markScheduled(result.tasks.map((task) => task.id));
  assert.equal(engine.plans('s1')[0].status, 'preparing');
  assert.equal(engine.onEvidenceStored('s1', 'D:/project/src/execution/reuse.js', 'sha:one'), 1);
  assert.equal(engine.plans('s1')[0].status, 'preparing');
  assert.equal(engine.onEvidenceStored('s1', 'D:/project/src/prefetch.js', 'sha:two'), 1);
  assert.ok(engine.plans('s1').every((plan) => plan.status === 'ready'));
  assert.equal(engine.evidenceStats().entries, 2);
  // Already prepared evidence is not scheduled again.
  const again = engine.plan({ sessionId: 's1', revision: 3, snapshot: memory.snapshot('s1'), predictions, taskBudget: 2 });
  assert.equal(again.tasks.length, 0);
  assert.ok(again.plans.every((plan) => plan.status === 'ready'));
  assert.equal(engine.stats().sharedTasks >= 1, true);
  engine.cancelSession('s1');
  assert.equal(engine.evidenceStats().entries, 0);
});

test('non-code intent still produces a ready context plan without speculative file reads', () => {
  const memory = new IntentMemoryStore({ now: () => 1000 });
  memory.observeUserText('s2', '解释一下类别不平衡时为什么准确率会误导');
  const engine = new IntentPreparationEngine({ now: () => 1000 });
  const result = engine.plan({ sessionId: 's2', snapshot: memory.snapshot('s2'), predictions: memory.predict('s2') });
  assert.ok(result.plans.length >= 1);
  assert.equal(result.tasks.length, 0);
  for (const plan of result.plans) {
    assert.equal(plan.status, 'ready');
    assert.ok(plan.requirements.every((req) => req.type === 'conversation-reference' && req.coverage === 1));
  }
});
