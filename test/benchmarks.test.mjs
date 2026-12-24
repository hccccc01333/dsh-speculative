import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { SUITE_SPECS, buildScenarioLibrary, validateScenarioLibrary } from '../benchmarks/scenarios.mjs';

test('benchmark scenario library contains exactly 300 valid scenarios across B01-B10', () => {
  const scenarios = buildScenarioLibrary();
  const validation = validateScenarioLibrary(scenarios);
  assert.equal(validation.ok, true, validation.errors.join('; '));
  assert.equal(validation.total, 300);
  assert.deepEqual(validation.counts, { B01: 30, B02: 30, B03: 30, B04: 30, B05: 30, B06: 30, B07: 20, B08: 20, B09: 50, B10: 30 });
  assert.equal(new Set(scenarios.map((item) => item.id)).size, 300);
  assert.equal(SUITE_SPECS.reduce((sum, suite) => sum + suite.count, 0), 300);
  assert.equal(validateScenarioLibrary(null).ok, false);
});

test('benchmark scenario library is deterministic and records honest expectations for unsupported/unsafe cases', () => {
  const first = JSON.stringify(buildScenarioLibrary());
  const second = JSON.stringify(buildScenarioLibrary());
  assert.equal(first, second);
  const hash = createHash('sha256').update(first).digest('hex');
  assert.equal(hash.length, 64);

  const scenarios = JSON.parse(first);
  const ime = scenarios.filter((item) => item.suite === 'B08');
  assert.equal(ime.length, 20);
  assert.ok(ime.every((item) => item.expectations.supportedByPublicDshInputState === false));
  assert.ok(ime.every((item) => item.trace.some((step) => step.type === 'draft.composition.started')));
  const safety = scenarios.filter((item) => item.suite === 'B09');
  assert.equal(safety.length, 50);
  assert.equal(safety.some((item) => item.expectations.expectedDecision === 'denied'), true);
  assert.equal(safety.some((item) => item.expectations.expectedDecision === 'allow'), true);
  const changes = scenarios.filter((item) => item.suite === 'B06');
  assert.ok(changes.every((item) => item.expectations.expectSupersededRevisions.length === 2));
});
