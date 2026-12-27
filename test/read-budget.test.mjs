import test from 'node:test';
import assert from 'node:assert/strict';
import { createReadBudget } from '../src/prediction/read-budget.js';

const impact = 'change-impact', glob = 'harness-glob';
const config = { prefetchEnabled: true, idlePrepare: true, maxPrefetch: 2, inFlightWaitMs: 25 };
const make = () => createReadBudget(config, () => true);

test('2.2 risk, cost, pressure and confidence control admission before scheduling', () => {
  const b = make();
  for (const args of [['shell', 1], [impact, 1, 'normal', 'paid'], [glob, 1, 'normal', 'remote'],
    [impact, 0.4], [impact, NaN], [glob, 1, 'critical']]) assert.equal(b.reserve(...args), undefined);
  assert.equal(b.snapshot().active, 0);
  const job = b.reserve(impact, 0.9, 'prepare');
  assert.equal(job.decision.lines, 64);
  assert.equal(job.decision.waitMs, 0);
  assert.equal(b.reserve(glob, 0.85, 'prepare'), undefined);
  job.done();
  job.done();
  assert.equal(b.snapshot().active, 0);
  assert.equal(b.reserve(impact, 0.9).decision.lines, 128);
  assert.ok(b.reserve(glob, 0.85));
  assert.equal(b.reserve(impact, 0.9), undefined);
});

test('2.2 a hit can still be a loss and trigger a bounded cooldown followed by recovery', () => {
  const b = make();
  b.baseline(2);
  b.baseline(2);
  for (let i = 0; i < 2; i++) b.reserve(impact, 0.9).outcome(true, 15);
  const loss = b.assess(impact, 0.9);
  assert.equal(loss.reason, 'low-benefit');
  assert.ok(loss.expectedNetMs < 0);
  assert.equal(loss.hits, 2);
  assert.equal(b.reserve(impact, 0.9), undefined);
  assert.equal(b.reserve(impact, 0.9), undefined);
  assert.equal(b.last(impact), 'low-benefit');
  assert.equal(b.assess(impact, 0.9).reason, 'probe');
  assert.equal(b.assess(glob, 0.85).reason, 'cold-start');
  const probe = b.reserve(impact, 0.9);
  assert.equal(probe.decision.reason, 'probe');
  assert.equal(probe.decision.waitMs, 0);
  probe.outcome(true, 1);
  probe.outcome(false);
  for (let i = 0; i < 10; i++) b.baseline(100);
  const recovered = b.assess(impact, 0.9);
  assert.equal(recovered.action, 'prepare');
  assert.equal(recovered.lines, 128);
  assert.equal(recovered.samples, 3);
  assert.equal(recovered.nativeMs, 100);
});

test('2.2 three unused jobs dampen only that path, consumption and statistics are bounded', () => {
  const b = make();
  for (let i = 0; i < 3; i++) b.reserve(glob, 0.85).outcome(false);
  assert.equal(b.assess(glob, 0.85).reason, 'unused');
  for (let i = 0; i < 2; i++) {
    assert.equal(b.reserve(glob, 0.85), undefined);
    assert.equal(b.last(glob), 'unused');
  }
  assert.equal(b.assess(glob, 0.85).reason, 'probe');
  assert.equal(b.reserve(glob, 0.85, 'normal', 'local-read', { line: 90 }), undefined);
  assert.equal(b.last(glob), 'range');
  assert.equal(b.snapshot().active, 0);
  assert.equal(b.assess(impact, 0.9).action, 'prepare');
  for (let i = 0; i < 15; i++) b.reserve(impact, 0.9).outcome(true, 1);
  assert.equal(b.assess(impact, 0.9).samples, 8);
  const off = createReadBudget(config, () => false);
  off.baseline(1);
  for (let i = 0; i < 12; i++) off.reserve(glob, 0.85).outcome(false);
  assert.equal(off.assess(glob, 0.85).samples, 0);
  assert.equal(off.assess(glob, 0.85).nativeMs, null);
});
