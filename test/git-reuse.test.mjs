import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ReuseStore } from '../src/store.js';
import { createGitReuseService } from '../src/git-reuse.js';

const definition = {
  name: 'pwsh',
  description: 'Run PowerShell',
  parameters: {},
  output: { schema: { type: 'object' } },
  host: 'bound',
};

function exec(args, dir) {
  return {
    name: 'pwsh',
    host: undefined,
    agent: { id: 's1' },
    signal: new AbortController().signal,
    definition,
    arguments: { description: 'Show recent commits', ...args },
    dir,
  };
}

function resultFor(dir) {
  return {
    isError: false,
    value: {
      kind: 'foreground',
      cwd: dir,
      exitCode: 0,
      signal: null,
      timedOut: false,
      aborted: false,
      timeoutMs: 3000,
      stdout: { text: 'a1b2c3 commit one\n', truncated: false },
      stderr: { text: '', truncated: false },
    },
    content: [{ type: 'text', text: 'a1b2c3 commit one' }],
  };
}

test('git log results are cached by plan, session and HEAD', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-git-reuse-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const store = new ReuseStore({ maxEntries: 16, ttlMs: 60000 });
  const audit = [];
  let head = 'a'.repeat(40);
  const service = createGitReuseService({
    store,
    audit: (event) => audit.push(event),
    workingDirectory: { ensure: async () => dir },
    gitHead: async () => head,
  });

  let nextCalls = 0;
  const next = async () => {
    nextCalls += 1;
    return resultFor(dir);
  };

  const first = await service.handle(exec({ command: 'git log -20 --oneline' }, dir), next);
  assert.equal(nextCalls, 1);
  assert.equal(first.isError, false);
  assert.equal(store.stats().entries, 1);
  assert.equal(audit.some((event) => event.event === 'command-store'), true);

  const second = await service.handle(
    exec({ description: 'Different UI label', command: 'git log --oneline -20' }, dir),
    next,
  );
  assert.equal(nextCalls, 1);
  assert.equal(second.value.stdout.text, 'a1b2c3 commit one\n');
  assert.equal(store.stats().exactHits, 1);
  assert.equal(audit.some((event) => event.event === 'command-hit'), true);

  head = 'b'.repeat(40);
  const third = await service.handle(exec({ command: 'git log -20 --oneline' }, dir), next);
  assert.equal(nextCalls, 2);
  assert.equal(third.isError, false);
  assert.equal(store.stats().staleDrops, 1);
  assert.equal(store.stats().entries, 1);

  await service.handle(exec({ command: 'git status' }, dir), next);
  await service.handle(exec({ command: 'git log -20 --oneline', timeoutMs: 1000 }, dir), next);
  await service.handle(exec({ command: 'git log -20 --oneline', workdir: '..' }, dir), next);
  assert.equal(nextCalls, 5);
  assert.equal(store.stats().entries, 1);
});
