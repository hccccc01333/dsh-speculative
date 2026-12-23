import test from 'node:test';
import assert from 'node:assert/strict';
import { ToolNgramPredictor, tokenFromToolResult } from '../src/sequence-predictor.js';

function token(name) {
  return { key: name, kind: 'tool', name };
}

test('n-gram predictor backs off from order 2 to order 1', () => {
  const predictor = new ToolNgramPredictor({ maxOrder: 2, minCount: 2, minConfidence: 0.5 });
  const A = token('A');
  const B = token('B');

  assert.equal(predictor.observe('s1', A), null);
  assert.equal(predictor.observe('s1', B), null);
  assert.equal(predictor.observe('s1', A), null);
  assert.equal(predictor.observe('s1', B), null);

  const backoff = predictor.observe('s1', A);
  assert.equal(backoff.token.key, 'B');
  assert.equal(backoff.order, 1);
  assert.equal(backoff.confidence, 1);

  const trigram = predictor.observe('s1', B);
  assert.equal(trigram.token.key, 'A');
  assert.equal(trigram.order, 2);
});

test('n-gram predictor honors support and confidence thresholds', () => {
  const strictCount = new ToolNgramPredictor({ maxOrder: 1, minCount: 5, minConfidence: 0.5 });
  for (const name of ['A', 'B', 'A', 'B', 'A']) strictCount.observe('s1', token(name));
  assert.equal(strictCount.predict('s1'), null);

  const strictConfidence = new ToolNgramPredictor({ maxOrder: 1, minCount: 2, minConfidence: 0.8 });
  for (const name of ['A', 'B', 'A', 'B', 'A', 'C', 'A']) strictConfidence.observe('s1', token(name));
  // A->B twice, A->C once; the next observation from context A should be below 0.8
  assert.equal(strictConfidence.predict('s1'), null);
});

test('n-gram predictor isolates sessions', () => {
  const predictor = new ToolNgramPredictor({ maxSessions: 2, maxOrder: 1, minCount: 1, minConfidence: 0 });
  predictor.observe('s1', token('A'));
  predictor.observe('s1', token('B'));
  predictor.observe('s1', token('A'));
  assert.equal(predictor.predict('s1')?.token.key, 'B');

  predictor.observe('s2', token('X'));
  predictor.observe('s2', token('Y'));
  assert.equal(predictor.predict('s1')?.token.key, 'B');

  predictor.observe('s3', token('Q'));
  predictor.observe('s3', token('R'));
  assert.equal(predictor.size(), 2);
  assert.equal(predictor.predict('s1'), null);
});

test('tool results become read tokens only for successful reads', () => {
  const read = tokenFromToolResult(
    { name: 'read' },
    { isError: false, value: { path: 'D:\\repo\\a.txt', offset: 1, lines: [], totalLines: 0 } },
  );
  assert.equal(read.kind, 'read');
  assert.equal(read.path, 'D:\\repo\\a.txt');
  assert.equal(typeof read.key, 'string');

  const failedRead = tokenFromToolResult({ name: 'read' }, { isError: true });
  assert.equal(failedRead.kind, 'tool');
  assert.equal(failedRead.name, 'read');
  assert.equal(failedRead.path, undefined);

  const shell = tokenFromToolResult({ name: 'pwsh' }, { isError: false, value: {} });
  assert.equal(shell.kind, 'tool');
  assert.equal(shell.name, 'pwsh');
});

test('pruning an edge also removes its count from the context total', () => {
  const predictor = new ToolNgramPredictor({
    maxOrder: 1,
    maxEdgesPerSession: 3,
    minCount: 1,
    minConfidence: 0.75,
  });
  for (const name of ['A', 'B', 'A', 'C', 'A']) predictor.observe('s1', token(name));
  const prediction = predictor.predict('s1');
  assert.equal(prediction?.token.key, 'C');
  assert.equal(prediction?.confidence, 1);
});
