import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createPrefetcher } from '../src/prefetch.js';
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

function readValue(filePath, text) {
  return {
    isError: false,
    value: {
      path: filePath,
      offset: 1,
      lines: [{ number: 1, text }],
      totalLines: 1,
    },
  };
}

test('a compatible draft takes ownership while a retained read is being recorded', async () => {
  const recording = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const staged = [];
  const file = path.resolve('test/fixtures/demo.txt');
  const retained = [];
  const prefetcher = createPrefetcher({
    onRetain: draft => retained.push(draft.revision),
    retainCompatibleJobs: true,
    maxRelated: 0,
    getAgent: id => ({ id }),
    workingDirectory: { ensure: async () => path.dirname(file) },
    tools: {
      get: () => definition,
      execute: async () => ({ results: [{ result: readValue(file, 'alpha') }] }),
    },
    recordResult: async ({ onRecorded }) => {
      recording.resolve();
      await resume.promise;
      onRecorded(42);
      return true;
    },
    onStored: ({ snapshot, resultRef }) => staged.push([snapshot.revision, resultRef]),
  });
  const draft = { sessionId: 's1', instanceId: 'tab', revision: 4 };
  const targets = [{ capability: 'file.read', arguments: { path: file }, confidence: 1 }];
  const pending = prefetcher.schedule(draft, targets);
  await Promise.race([recording.promise, pending.then(() => assert.fail('read never started'))]);
  prefetcher.schedule({ ...draft, revision: 9 }, targets);
  resume.resolve();
  await pending;
  assert.equal(prefetcher.stats().scheduled, 1);
  assert.deepEqual(staged, [[9, 42]]);
  assert.deepEqual(retained, [9]);
});

test('prefetch writes carry pre-read provider-version and stat guards', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-prefetch-race-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fileA = path.join(dir, 'a.txt');
  const fileB = path.join(dir, 'b.txt');
  await writeFile(fileA, 'a');
  await writeFile(fileB, 'b');

  let providerVersion = 'v1';
  const storeA = new ReuseStore({ maxEntries: 8, ttlMs: 60000 });
  const auditA = [];
  const serviceA = createReuseService({
    store: storeA,
    audit: (event) => auditA.push(event),
    fsVersion: async () => providerVersion,
  });
  const toolsA = {
    get: () => definition,
    async execute(input) {
      providerVersion = 'v2';
      return {
        results: input.calls.map((call) => {
          const args = JSON.parse(call.arguments);
          return { callId: call.id, result: readValue(args.file_path, 'a') };
        }),
        additionalContexts: [],
        concluded: false,
      };
    },
  };
  const prefetcherA = createPrefetcher({
    tools: toolsA,
    getAgent: () => ({ id: 's1' }),
    workingDirectory: { ensure: async () => dir },
    recordResult: (payload) => serviceA.recordResult(payload),
    audit: (event) => auditA.push(event),
    maxPerDraft: 1,
    timeoutMs: 1000,
    versionProbe: async () => providerVersion,
  });
  const candidateA = [
    { id: 'file.read', capability: 'file.read', arguments: { path: 'a.txt' }, confidence: 0.7, source: 'rule' },
  ];

  prefetcherA.schedule({ sessionId: 's1', revision: 1, instanceId: 'tab' }, candidateA);
  await waitFor(() => auditA.some((event) => event.outcome === 'skipped'));
  assert.equal(storeA.stats().entries, 0);

  prefetcherA.schedule({ sessionId: 's1', revision: 2, instanceId: 'tab' }, candidateA);
  await waitFor(() => auditA.some((event) => event.outcome === 'stored'));
  assert.equal(storeA.stats().entries, 1);

  const storeB = new ReuseStore({ maxEntries: 8, ttlMs: 60000 });
  const auditB = [];
  const serviceB = createReuseService({ store: storeB, audit: (event) => auditB.push(event) });
  const toolsB = {
    get: () => definition,
    async execute(input) {
      const args = JSON.parse(input.calls[0].arguments);
      await writeFile(args.file_path, 'changed during prefetch read\n');
      return {
        results: [{ callId: input.calls[0].id, result: readValue(args.file_path, 'b') }],
        additionalContexts: [],
        concluded: false,
      };
    },
  };
  const prefetcherB = createPrefetcher({
    tools: toolsB,
    getAgent: () => ({ id: 's2' }),
    workingDirectory: { ensure: async () => dir },
    recordResult: (payload) => serviceB.recordResult(payload),
    audit: (event) => auditB.push(event),
    maxPerDraft: 1,
    timeoutMs: 1000,
  });

  prefetcherB.schedule(
    { sessionId: 's2', revision: 1, instanceId: 'tab' },
    [{ id: 'file.read', capability: 'file.read', arguments: { path: 'b.txt' }, confidence: 0.7, source: 'rule' }],
  );
  await waitFor(() => auditB.some((event) => event.outcome === 'skipped'));
  assert.equal(storeB.stats().entries, 0);
});
