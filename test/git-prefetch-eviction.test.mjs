import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ReuseStore } from '../src/store.js';
import { createGitReuseService } from '../src/git-reuse.js';
import { speculation } from '../src/prefetch.js';

const definition = {
  name: 'pwsh',
  description: 'Run PowerShell',
  parameters: {},
  output: { schema: { type: 'object' } },
  host: 'bound',
};

function fakeValue(dir) {
  return {
    kind: 'foreground',
    cwd: dir,
    exitCode: 0,
    signal: null,
    timedOut: false,
    aborted: false,
    timeoutMs: 3000,
    stdout: { text: 'abc123 commit one\n', truncated: false },
    stderr: { text: '', truncated: false },
  };
}

test('git prefetch entries are marked as speculative and dropped; formal entries remain', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-git-evict-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new ReuseStore({ maxEntries: 8, ttlMs: 60000 });
  const service = createGitReuseService({
    store,
    workingDirectory: { ensure: async () => dir },
    gitHead: async () => 'a'.repeat(40),
    maxValueChars: 100000,
  });
  const makeExec = () => ({
    name: 'pwsh',
    host: undefined,
    agent: { id: 's1' },
    definition,
    arguments: { description: 'Show recent git commits', command: 'git log -20 --oneline' },
    signal: new AbortController().signal,
  });
  const next = async () => ({ isError: false, value: fakeValue(dir), additionalContexts: [], concluded: false });

  const speculativeResult = await speculation.run(
    { agentId: 's1', allows: () => true },
    () => service.handle(makeExec(), next),
  );
  assert.equal(speculativeResult.isError, false);
  assert.equal(store.stats().entries, 1);
  assert.equal(store.stats().stores, 1);
  assert.equal(store.dropPrefetched('s1'), 1);
  assert.equal(store.stats().entries, 0);
  assert.equal(store.stats().staleDrops, 1);

  const formalResult = await service.handle(makeExec(), next);
  assert.equal(formalResult.isError, false);
  assert.equal(store.stats().entries, 1);
  assert.equal(store.dropPrefetched('s1'), 0);
  assert.equal(store.stats().entries, 1);
});
