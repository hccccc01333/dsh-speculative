import test from 'node:test';
import assert from 'node:assert/strict';
import { BudgetManager } from '../src/learning/adaptive.ts';
import { AdaptiveController } from '../src/learning/adaptive-controller.ts';
import { CostAccountant, usageFromFrame } from '../src/learning/cost-accounting.ts';
import { ModelPredictor } from '../src/prediction/model-predictor.ts';
import { createPredictionRuntime } from '../src/prediction/runtime.ts';

test('cost accountant records only provided model usage with configurable per-million prices', () => {
  assert.deepEqual(usageFromFrame({ type: 'end', usage: { inputTokens: 100, outputTokens: 20 } }), { inputTokens: 100, outputTokens: 20, totalTokens: 120 });
  assert.deepEqual(usageFromFrame({ type: 'end', outcome: { usage: { prompt_tokens: 10, completion_tokens: 5 } } }), { inputTokens: 10, outputTokens: 5, totalTokens: 15 });
  assert.equal(usageFromFrame({ type: 'end' }), null);
  assert.equal(usageFromFrame({ type: 'end', usage: { inputTokens: 'x' } }), null);

  const accountant = new CostAccountant({ inputPricePerMillion: 2, outputPricePerMillion: 8, maxSessions: 4 });
  const first = accountant.recordModelUsage('s1', { inputTokens: 1000, outputTokens: 500, totalTokens: 1500 });
  assert.deepEqual(first, { tokens: 1500, costUsd: 0.006 });
  accountant.recordSpeculation('s1', 12);
  const one = accountant.snapshot('s1');
  assert.equal(one.modelCalls, 1);
  assert.equal(one.totalTokens, 1500);
  assert.equal(one.costUsd, 0.006);
  assert.equal(one.speculationJobs, 1);
  assert.equal(one.speculationElapsedMs, 12);
  const aggregate = accountant.snapshot();
  assert.equal(aggregate.sessions, 1);
  assert.equal(aggregate.totalTokens, 1500);
  accountant.clearSession('s1');
  assert.equal(accountant.snapshot('s1').totalTokens, 0);
});

test('ModelPredictor A4 adapter accepts safe candidates, records real usage and enforces token budgets', async () => {
  const accountant = new CostAccountant({ inputPricePerMillion: 2, outputPricePerMillion: 8 });
  const controller = new AdaptiveController({
    budget: new BudgetManager({ maxCalls: 10, maxConcurrent: 2, maxDepth: 3, maxTokens: 50, maxCost: 1 }),
    availableArms: ['A4', 'A1'],
  });
  let providerCalls = 0;
  const provider = {
    async predict(context, options) {
      providerCalls += 1;
      assert.equal(options.maxTokens, 512);
      assert.equal(options.signal.aborted, false);
      return {
        candidates: [
          { toolName: 'read', arguments: { file_path: 'src/model.js' }, confidence: 0.8 },
          { toolName: 'write', arguments: { file_path: 'bad' }, confidence: 0.99 },
        ],
        usage: { inputTokens: 100, outputTokens: 20 },
      };
    },
  };
  const modelPredictor = new ModelPredictor({
    provider,
    onUsage: (sessionId, usage) => {
      const recorded = accountant.recordModelUsage(sessionId, usage);
      controller.noteUsage(sessionId, { tokens: recorded.tokens, cost: recorded.costUsd });
    },
  });
  const runtime = createPredictionRuntime({ filePath: ':memory:', adaptive: controller, modelPredictor });
  assert.ok(runtime);
  assert.ok(runtime.stats().predictors.includes('model'));
  const first = await runtime.predict({ sessionId: 's1', revision: 1, text: 'please inspect' });
  assert.equal(providerCalls, 1);
  const model = first.find((item) => item.source === 'model');
  assert.ok(model);
  assert.equal(model.toolName, 'read');
  assert.deepEqual(model.arguments, { file_path: 'src/model.js' });
  assert.equal(first.some((item) => item.toolName === 'write'), false);
  assert.equal(controller.stats().budgetRejected, 1, '120 tokens exceed maxTokens 50');
  assert.equal(accountant.snapshot('s1').totalTokens, 120);
  assert.equal(modelPredictor.stats().tokens, 120);
  const second = await runtime.predict({ sessionId: 's1', revision: 2, text: 'please inspect again' });
  assert.deepEqual(second, []);
  assert.equal(providerCalls, 1, 'budget-downgraded prediction-off should not call the model again');
  runtime.close();
});

test('extraModelCallsPerTurn=0 removes model predictor from A4 before any provider call', async () => {
  let providerCalls = 0;
  const provider = { async predict() { providerCalls += 1; return { candidates: [{ toolName: 'read', arguments: { file_path: 'x' }, confidence: 0.9 }], usage: { inputTokens: 1, outputTokens: 1 } }; } };
  const modelPredictor = new ModelPredictor({ provider });
  const controller = new AdaptiveController({ budget: new BudgetManager({ maxCalls: 10, maxConcurrent: 2, maxDepth: 3 }), availableArms: ['A4'] });
  const runtime = createPredictionRuntime({ filePath: ':memory:', adaptive: controller, modelPredictor, extraModelCallsPerTurn: 0 });
  const results = await runtime.predict({ sessionId: 'budget0', revision: 1, text: 'please inspect' });
  assert.equal(providerCalls, 0);
  assert.equal(results.some((item) => item.source === 'model'), false);
  assert.equal(runtime.stats().modelPredictor.tokens, 0);
  runtime.close();
});
