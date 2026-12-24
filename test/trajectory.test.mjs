import test from 'node:test';
import assert from 'node:assert/strict';
import { TrajectoryPredictor } from '../src/prediction/trajectory-predictor.ts';

test('trajectory predictor learns tool sequences and predicts plan chain with only first step executable', async () => {
  const predictor = new TrajectoryPredictor({ maxDepth: 3, minCount: 2, minConfidence: 0.5 });
  for (let i = 0; i < 3; i += 1) {
    assert.equal(predictor.observeSequence('s1', ['read', 'grep', 'pwsh']), 3);
  }
  const candidates = await predictor.predict(
    { sessionId: 's1', revision: 7, text: 'check TODO', recentTools: ['read'] },
    new AbortController().signal,
  );
  assert.deepEqual(candidates.map((item) => item.toolName), ['grep', 'pwsh']);
  assert.deepEqual(candidates[0].trajectory, ['grep']);
  assert.deepEqual(candidates[1].trajectory, ['grep', 'pwsh']);
  assert.equal(candidates[0].speculativeExecutable, true);
  assert.equal(candidates[1].speculativeExecutable, false);
  assert.equal(candidates[0].source, 'trajectory');
  assert.equal(candidates[0].revision, 7);
  assert.equal(candidates[0].confidence, 1);
  assert.equal(candidates[1].confidence, 1);
});

test('trajectory predictor enforces max depth, min support and abort', async () => {
  const bounded = new TrajectoryPredictor({ maxDepth: 2, minCount: 2 });
  for (let i = 0; i < 2; i += 1) bounded.observeSequence('s1', ['a', 'b', 'c', 'd']);
  const two = await bounded.predict({ sessionId: 's1', revision: 1, text: '', recentTools: ['a'] }, new AbortController().signal);
  assert.deepEqual(two.map((item) => item.toolName), ['b', 'c']);

  const deep = new TrajectoryPredictor({ maxDepth: 3, minCount: 2 });
  for (let i = 0; i < 2; i += 1) deep.observeSequence('s1', ['a', 'b', 'c', 'd']);
  const three = await deep.predict({ sessionId: 's1', revision: 1, text: '', recentTools: ['a'] }, new AbortController().signal);
  assert.deepEqual(three.map((item) => item.toolName), ['b', 'c', 'd']);
  assert.deepEqual(three[2].trajectory, ['b', 'c', 'd']);

  const rare = new TrajectoryPredictor({ minCount: 2 });
  rare.observeSequence('s2', ['a', 'b']);
  assert.deepEqual(await rare.predict({ sessionId: 's2', revision: 1, text: '', recentTools: ['a'] }, new AbortController().signal), []);
  assert.deepEqual(await rare.predict({ sessionId: 'missing', revision: 1, text: '' }, new AbortController().signal), []);
  const aborted = new AbortController();
  aborted.abort();
  assert.deepEqual(await deep.predict({ sessionId: 's1', revision: 1, text: '', recentTools: ['a'] }, aborted.signal), []);
  deep.delete('s1');
  assert.deepEqual(await deep.predict({ sessionId: 's1', revision: 1, text: '', recentTools: ['a'] }, new AbortController().signal), []);
});

test('trajectory predictor isolates sessions and engine carries trajectory metadata', async () => {
  const predictor = new TrajectoryPredictor({ maxDepth: 2, minCount: 2 });
  for (let i = 0; i < 2; i += 1) predictor.observeSequence('s1', ['read', 'grep']);
  assert.deepEqual(
    (await predictor.predict({ sessionId: 's1', revision: 1, text: '', recentTools: ['read'] }, new AbortController().signal)).map((item) => item.toolName),
    ['grep'],
  );
  assert.deepEqual(await predictor.predict({ sessionId: 's2', revision: 1, text: '', recentTools: ['read'] }, new AbortController().signal), []);
  assert.equal(predictor.observe('s1', 'pwsh'), true);
  assert.equal(predictor.observe('', 'read'), false);
  assert.equal(predictor.observeSequence('s1', null), 0);
});
