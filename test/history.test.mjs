import test from 'node:test';
import assert from 'node:assert/strict';
import { ReadHistory } from '../src/read-history.js';
import { deriveHistoryCandidates } from '../src/intent-rules.js';
import { DraftStore } from '../src/draft-store.js';
import { createDraftIngress } from '../src/draft-ingress.js';
import { ReuseStore } from '../src/store.js';
import { createReuseService } from '../src/reuse.js';
import { speculation } from '../src/prefetch.js';

test('read history keeps recency order and bounded sessions', () => {
  const history = new ReadHistory({ maxSessions: 2, maxPerSession: 3 });
  history.record('s1', 'a.txt');
  history.record('s1', 'b.txt');
  history.record('s1', 'c.txt');
  history.record('s1', 'a.txt');
  assert.deepEqual(history.recent('s1', 2), ['a.txt', 'c.txt']);
  assert.deepEqual(history.recent('s1', 10), ['a.txt', 'c.txt', 'b.txt']);

  history.record('s2', 'x.txt');
  history.record('s3', 'y.txt');
  assert.equal(history.size(), 2);
  assert.deepEqual(history.recent('s1'), []);
});

test('history candidates require a follow-up or project-review cue', () => {
  const paths = ['D:\\repo\\a.ts', 'D:\\repo\\b.ts'];
  assert.equal(deriveHistoryCandidates('继续看看', paths).length, 2);
  assert.equal(deriveHistoryCandidates('帮我看看这个项目', paths)[0].source, 'history');
  assert.equal(deriveHistoryCandidates('继续看看 D:\\repo\\c.ts', paths).length, 0);
  assert.equal(deriveHistoryCandidates('今天天气不错', paths).length, 0);
  assert.equal(deriveHistoryCandidates('继续', paths).length, 0);

  const candidate = deriveHistoryCandidates('继续看看', paths)[0];
  assert.equal(candidate.capability, 'file.read');
  assert.deepEqual(candidate.arguments, { path: 'D:\\repo\\a.ts' });
});

test('draft ingress merges history files ahead of generic project candidates', () => {
  const store = new DraftStore({ now: () => 1 });
  const ingest = createDraftIngress({
    store,
    maxCandidates: 3,
    historicalCandidates: (_sessionId, text) =>
      deriveHistoryCandidates(text, ['D:\\repo\\a.ts', 'D:\\repo\\b.ts']),
  });

  const response = ingest({
    sessionId: 's1',
    instanceId: 'tab',
    revision: 4,
    phase: 'plain',
    text: '继续看看这个项目',
  });
  assert.equal(response.body.candidates[0].capability, 'file.read');
  assert.equal(response.body.candidates.length, 3);
  assert.equal(store.get('s1').candidates[0].id, 'file.read');
  assert.equal(store.get('s1').candidates[0].source, 'history');
});

test('reuse records real reads and skips speculative prefetch reads', async () => {
  const recorded = [];
  const repoFile = process.platform === 'win32' ? 'D:\\repo\\a.txt' : '/repo/a.txt';
  const store = new ReuseStore();
  const service = createReuseService({
    store,
    audit: () => {},
    onRead: (agentId, filePath) => recorded.push({ agentId, filePath }),
  });
  const exec = {
    name: 'read',
    host: undefined,
    agent: { id: 's1' },
    signal: new AbortController().signal,
    definition: {
      name: 'read',
      description: 'Read a UTF-8 text file',
      parameters: {},
      output: { schema: { type: 'object' } },
      host: 'bound',
    },
    arguments: { file_path: repoFile },
  };
  const next = async () => ({
    isError: true,
    error: { message: 'not found' },
    content: [],
  });

  await service.handle(exec, next);
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].agentId, 's1');
  assert.equal(recorded[0].filePath, repoFile);

  await speculation.run({ agentId: 's1' }, () => service.handle(exec, next));
  assert.equal(recorded.length, 1);
});
