import test from 'node:test';
import assert from 'node:assert/strict';
import { AdaptiveController } from '../src/learning/adaptive-controller.ts';
import { BudgetManager } from '../src/learning/adaptive.ts';
import { createPredictionRuntime } from '../src/prediction/runtime.ts';

test('adaptive controller explores predictor subsets and updates rewards per context', () => {
  const controller = new AdaptiveController({
    budget: new BudgetManager({ maxCalls: 20, maxConcurrent: 4, maxDepth: 3 }),
  });
  const seen = [];
  for (let i = 0; i < 4; i += 1) {
    const selection = controller.begin('s1', 'medium|path:0|git:0|history:1');
    assert.equal(selection.allowed, true);
    seen.push(selection.arm);
    controller.finish('s1', 2);
    controller.recordOutcome('s1', 1);
  }
  assert.deepEqual(seen, ['A1', 'A3', 'A2', 'A5']);
  const next = controller.begin('s1', 'medium|path:0|git:0|history:1');
  assert.equal(next.allowed, true);
  assert.ok(['A1', 'A3', 'A2', 'A5'].includes(next.arm));
  controller.finish('s1', 1);
  assert.equal(controller.stats().selections, 5);
  assert.equal(controller.stats().rewards, 4);
  assert.equal(controller.armStats('medium|path:0|git:0|history:1').A1.pulls, 1);
});

test('adaptive controller downgrades after consecutive low rewards and budget refusal', () => {
  const controller = new AdaptiveController({
    budget: new BudgetManager({ maxCalls: 100, maxConcurrent: 4, maxDepth: 3 }),
    failureWindow: 3,
    cooldownUses: 2,
  });
  for (let i = 0; i < 3; i += 1) {
    const selection = controller.begin('s2', 'ctx');
    assert.equal(selection.allowed, true);
    controller.finish('s2', 1);
    controller.recordOutcome('s2', 0);
  }
  assert.equal(controller.stats().downgrades, 1);
  let selection = controller.begin('s2', 'ctx');
  assert.equal(selection.reason, 'downgraded-conservative');
  assert.deepEqual(selection.predictors, ['rule']);
  controller.finish('s2', 1);
  selection = controller.begin('s2', 'ctx');
  assert.equal(selection.reason, 'downgraded-conservative');
  controller.finish('s2', 1);
  selection = controller.begin('s2', 'ctx');
  assert.equal(selection.allowed, true);
  assert.notEqual(selection.reason, 'downgraded-conservative');
  controller.finish('s2', 1);

  const tight = new AdaptiveController({
    budget: new BudgetManager({ maxCalls: 1, maxConcurrent: 1, maxDepth: 3 }),
    cooldownUses: 2,
  });
  const first = tight.begin('s3', 'ctx');
  assert.equal(first.allowed, true);
  tight.finish('s3', 1);
  const rejected = tight.begin('s3', 'ctx');
  assert.equal(rejected.allowed, false);
  assert.equal(rejected.reason, 'budget-exceeded');
  assert.equal(tight.stats().budgetRejected, 1);
  const off1 = tight.begin('s3', 'ctx');
  const off2 = tight.begin('s3', 'ctx');
  assert.equal(off1.reason, 'downgraded-off');
  assert.equal(off2.reason, 'downgraded-off');
});

test('prediction runtime uses bandit selection, budgets and zero-result feedback', async () => {
  const controller = new AdaptiveController({
    budget: new BudgetManager({ maxCalls: 20, maxConcurrent: 2, maxDepth: 3 }),
  });
  const runtime = createPredictionRuntime({
    filePath: ':memory:',
    readPaths: () => ['D:\\proj\\src\\app.js'],
    adaptive: controller,
  });
  assert.ok(runtime);
  const first = await runtime.predict({ sessionId: 's1', revision: 1, text: 'app 的报错' });
  assert.equal(first.length, 0);
  const second = await runtime.predict({ sessionId: 's1', revision: 2, text: 'app 的报错' });
  assert.ok(second.some((item) => item.source === 'semantic' && item.arguments.file_path === 'D:\\proj\\src\\app.js'));
  assert.equal(runtime.recordOutcome('s1', 'read', true), 1);
  const stats = runtime.stats();
  assert.ok(stats.adaptive);
  assert.equal(stats.adaptive.selections, 2);
  assert.equal(stats.adaptive.rewards, 2);
  assert.equal(stats.outcomes.accepted, 1);
  runtime.close();
});
