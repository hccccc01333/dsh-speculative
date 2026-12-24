import test from 'node:test';
import assert from 'node:assert/strict';
import { BudgetManager, ContextualBandit, speculativeUtility } from '../src/learning/adaptive.ts';

test('speculative utility applies pV-(1-p)W-C-Q and clamps probability', () => {
  assert.equal(speculativeUtility({ probability: 0.8, valueMs: 100, wasteMs: 20, cost: 5, penalty: 2 }), 69);
  assert.equal(speculativeUtility({ probability: 1.5, valueMs: 50, wasteMs: 100, cost: 10, penalty: 5 }), 35);
  assert.equal(speculativeUtility({ probability: -1, valueMs: 50, wasteMs: 100, cost: -5, penalty: 5 }), -105);
  assert.equal(speculativeUtility({ probability: Number.NaN, valueMs: 50, wasteMs: 10, cost: 0, penalty: 0 }), -10);
});

test('budget manager enforces per-session limits atomically and supports release/reset', () => {
  const budget = new BudgetManager({ maxTokens: 100, maxCost: 3, maxCalls: 2, maxConcurrent: 1, maxDepth: 3, maxTimeMs: 50 });
  assert.equal(budget.tryConsume('s1', { tokens: 40, cost: 1, calls: 1, concurrent: 1, depth: 1, elapsedMs: 10 }), true);
  assert.deepEqual(budget.usage('s1'), { tokens: 40, cost: 1, calls: 1, concurrent: 1, depth: 1, elapsedMs: 10 });
  assert.equal(budget.tryConsume('s1', { cost: 2.5 }), false);
  assert.deepEqual(budget.usage('s1'), { tokens: 40, cost: 1, calls: 1, concurrent: 1, depth: 1, elapsedMs: 10 });
  assert.throws(() => budget.consume('s1', { calls: 2 }), (error) => error.code === 'BUDGET_EXCEEDED');
  assert.equal(budget.remaining('s1').tokens, 60);
  assert.equal(budget.remaining('s1').depth, 2);

  budget.release('s1', { concurrent: 1, tokens: 5 });
  assert.equal(budget.usage('s1').concurrent, 0);
  assert.equal(budget.usage('s1').tokens, 35);
  assert.equal(budget.tryConsume('s1', { concurrent: 1, calls: 1, tokens: 50 }), true);
  assert.equal(budget.tryConsume('s1', { elapsedMs: 41 }), false);
  assert.equal(budget.usage('s2').calls, 0);
  budget.reset('s1');
  assert.equal(budget.usage('s1').calls, 0);
});

test('contextual bandit explores each arm then exploits best mean per context', () => {
  const bandit = new ContextualBandit({ arms: ['A0', 'A1', 'A2'], exploration: 0.5, maxContexts: 3 });
  assert.equal(bandit.select('git'), 'A0');
  bandit.update('git', 'A0', 1);
  assert.equal(bandit.select('git'), 'A1');
  bandit.update('git', 'A1', 0);
  assert.equal(bandit.select('git'), 'A2');
  bandit.update('git', 'A2', 0.2);
  assert.equal(bandit.select('git'), 'A0');
  const stats = bandit.stats('git');
  assert.equal(stats.A0.pulls, 1);
  assert.equal(stats.A0.meanReward, 1);
  assert.equal(stats.A1.meanReward, 0);
  assert.equal(bandit.select('review', ['A1', 'A2']), 'A1');
  bandit.update('review', 'A1', 0.5);
  assert.equal(bandit.select('git'), 'A0');
  assert.deepEqual(Object.keys(bandit.stats('review')).sort(), ['A0', 'A1', 'A2']);
  bandit.update('other', 'A0', 0.9);
  assert.equal(bandit.stats('git').A0.pulls, 1);
  assert.equal(bandit.stats('other').A0.pulls, 1);
  assert.throws(() => bandit.update('git', 'unknown', 1), /unknown bandit arm/);
  assert.throws(() => bandit.select('git', []), /no allowed arm/);
});
