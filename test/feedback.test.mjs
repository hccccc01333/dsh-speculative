import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FeedbackStore } from '../src/feedback.js';
import { createPrefetcher, speculation } from '../src/prefetch.js';
import { ReuseStore } from '../src/store.js';
import { createReuseService } from '../src/reuse.js';

const definition = {
  name: 'read',
  description: 'Read a UTF-8 text file',
  parameters: {},
  output: { schema: { type: 'object' } },
  host: 'bound',
};

function waitFor(predicate, timeoutMs = 1000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (predicate()) return resolve();
      if (Date.now() - started > timeoutMs) return reject(new Error('timeout'));
      setTimeout(tick, 5);
    };
    tick();
  });
}

test('feedback weight is neutral without data and follows the smoothed hit rate', () => {
  const feedback = new FeedbackStore();
  assert.equal(feedback.score('rule'), 0.5);
  assert.equal(feedback.weight('rule'), 1);

  feedback.noteStore('rule');
  feedback.noteStore('rule');
  assert.equal(feedback.weight('rule'), 0.75);
  feedback.noteHit('rule');
  feedback.noteHit('rule');
  assert.equal(feedback.score('rule'), 0.75);
  assert.equal(feedback.weight('rule'), 1.25);

  const stats = feedback.stats();
  assert.deepEqual(stats.rule, { stored: 2, hits: 2, score: 0.75, weight: 1.25 });

  const capped = new FeedbackStore({ maxSources: 1 });
  capped.noteStore('a');
  capped.noteStore('b');
  assert.deepEqual(Object.keys(capped.stats()), ['a']);
});

test('feedback is isolated per session, aggregated in stats, and bounded by maxSessions', () => {
  const feedback = new FeedbackStore({ maxSessions: 2 });
  feedback.noteStore('rule', 's1');
  feedback.noteHit('rule', 's1');
  feedback.noteStore('rule', 's2');
  assert.equal(feedback.score('rule', 's1'), 2 / 3);
  assert.equal(feedback.score('rule', 's2'), 1 / 3);
  assert.equal(feedback.weight('rule', 's3'), 1);
  assert.deepEqual(feedback.stats().rule, { stored: 2, hits: 1, score: 0.5, weight: 1 });

  feedback.noteStore('rule', 's3');
  assert.equal(feedback.weight('rule', 's1'), 1);
  assert.deepEqual(feedback.stats().rule, { stored: 2, hits: 0, score: 0.25, weight: 0.75 });

  feedback.delete('s2');
  assert.equal(feedback.weight('rule', 's2'), 1);
  assert.equal(feedback.stats().rule.stored, 1);
});

test('a low-scoring source is filtered and the higher weighted candidate wins', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-feedback-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'a.txt'), 'a');
  await writeFile(path.join(dir, 'b.txt'), 'b');

  const feedback = new FeedbackStore();
  for (let index = 0; index < 10; index += 1) feedback.noteStore('history');

  const executed = [];
  const tools = {
    get: () => definition,
    async execute(input) {
      executed.push(input);
      return {
        results: input.calls.map((call) => {
          const args = JSON.parse(call.arguments);
          return {
            callId: call.id,
            result: {
              isError: false,
              value: {
                path: args.file_path,
                offset: 1,
                lines: [{ number: 1, text: 'a' }],
                totalLines: 1,
              },
            },
          };
        }),
        additionalContexts: [],
        concluded: false,
      };
    },
  };
  const prefetcher = createPrefetcher({
    tools,
    getAgent: () => ({ id: 's1' }),
    workingDirectory: { ensure: async () => dir },
    recordResult: async () => true,
    audit: () => {},
    maxPerDraft: 1,
    timeoutMs: 1000,
    candidateWeight: (candidate) => candidate.confidence * feedback.weight(candidate.source),
    minWeightedConfidence: 0.35,
  });

  prefetcher.schedule(
    { sessionId: 's1', revision: 1, instanceId: 'tab' },
    [
      { id: 'file.read', capability: 'file.read', arguments: { path: 'a.txt' }, confidence: 0.55, source: 'history' },
      { id: 'file.read', capability: 'file.read', arguments: { path: 'b.txt' }, confidence: 0.6, source: 'rule' },
    ],
  );
  await waitFor(() => executed.length === 1 && prefetcher.size() === 0);

  assert.equal(executed.length, 1);
  assert.equal(JSON.parse(executed[0].calls[0].arguments).file_path, path.join(dir, 'b.txt'));
  assert.equal(prefetcher.stats().stored, 1);
});

test('read reuse reports source feedback for stores and non-speculative hits only', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-feedback-read-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'a.txt');
  await writeFile(file, 'a');

  const reads = [];
  const stores = [];
  const service = createReuseService({
    store: new ReuseStore({ maxEntries: 8, ttlMs: 60000 }),
    audit: () => {},
    onHit: (source) => reads.push(source),
    onStore: (source) => stores.push(source),
  });
  const value = {
    path: file,
    offset: 1,
    lines: [{ number: 1, text: 'a' }],
    totalLines: 1,
  };
  const recorded = await service.recordResult({
    agent: { id: 's1' },
    definition,
    args: { file_path: file },
    result: { isError: false, value },
    signal: new AbortController().signal,
    source: 'rule',
  });
  assert.equal(recorded, true);
  assert.deepEqual(stores, ['rule']);

  const run = {
    name: 'read',
    host: undefined,
    agent: { id: 's1' },
    signal: new AbortController().signal,
    definition,
    arguments: { file_path: file },
  };
  let nextCalls = 0;
  const next = async () => {
    nextCalls += 1;
    return { isError: true, error: { message: 'should not execute' }, content: [] };
  };

  const hit = await service.handle(run, next);
  assert.equal(hit.isError, false);
  assert.equal(nextCalls, 0);
  assert.deepEqual(reads, ['rule']);

  await speculation.run({ agentId: 's1' }, () => service.handle(run, next));
  assert.equal(reads.length, 1);
});

test('learned threshold is neutral without data and tightens or loosens with outcomes', () => {
  const feedback = new FeedbackStore();
  assert.equal(feedback.threshold('s1'), 0.35);
  for (let index = 0; index < 4; index += 1) feedback.noteStore('rule', 's1');
  assert.equal(feedback.threshold('s1'), 0.45);
  assert.equal(feedback.threshold('s2'), 0.35);
  for (let index = 0; index < 4; index += 1) feedback.noteHit('rule', 's1');
  assert.equal(feedback.threshold('s1'), 0.25);
  feedback.noteHit('rule', 's1');
  assert.equal(feedback.threshold('s1'), 0.2);
});

test('prefetcher reads minWeightedConfidence from the snapshot when it is a function', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-threshold-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'a.txt'), 'a');

  const executed = [];
  const tools = {
    get: () => definition,
    async execute(input) {
      executed.push(input);
      return {
        results: input.calls.map((call) => {
          const args = JSON.parse(call.arguments);
          return {
            callId: call.id,
            result: {
              isError: false,
              value: {
                path: args.file_path,
                offset: 1,
                lines: [{ number: 1, text: 'a' }],
                totalLines: 1,
              },
            },
          };
        }),
        additionalContexts: [],
        concluded: false,
      };
    },
  };
  const prefetcher = createPrefetcher({
    tools,
    getAgent: () => ({ id: 's1' }),
    workingDirectory: { ensure: async () => dir },
    recordResult: async () => true,
    audit: () => {},
    maxPerDraft: 1,
    timeoutMs: 1000,
    candidateWeight: (candidate) => candidate.confidence,
    minWeightedConfidence: (snapshot) => (snapshot.sessionId === 'strict' ? 0.9 : 0.35),
  });
  const candidate = [
    { id: 'file.read', capability: 'file.read', arguments: { path: 'a.txt' }, confidence: 0.6, source: 'rule' },
  ];

  prefetcher.schedule({ sessionId: 'strict', revision: 1, instanceId: 'tab' }, candidate);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(executed.length, 0);
  assert.equal(prefetcher.stats().scheduled, 0);

  prefetcher.schedule({ sessionId: 'relaxed', revision: 1, instanceId: 'tab' }, candidate);
  await waitFor(() => executed.length === 1 && prefetcher.size() === 0);
  assert.equal(executed.length, 1);
  assert.equal(prefetcher.stats().scheduled, 1);
});
