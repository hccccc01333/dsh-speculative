import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createPrefetcher } from '../src/prefetch.js';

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

test('prefetch rejects a path that escapes cwd through a junction or symlink', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-contained-'));
  const outside = await mkdtemp(path.join(os.tmpdir(), 'dsh-outside-'));
  const linkPath = path.join(dir, 'link');
  await writeFile(path.join(outside, 'secret.txt'), 'secret');
  await symlink(outside, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
  t.after(async () => {
    await unlink(linkPath).catch(() => {});
    await rm(dir, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });

  let executed = 0;
  const audit = [];
  const tools = {
    get: () => definition,
    async execute() {
      executed += 1;
      return { results: [], additionalContexts: [], concluded: false };
    },
  };
  const prefetcher = createPrefetcher({
    tools,
    getAgent: () => ({ id: 's1' }),
    workingDirectory: { ensure: async () => dir },
    recordResult: async () => true,
    audit: (event) => audit.push(event),
    maxPerDraft: 1,
    timeoutMs: 1000,
  });

  prefetcher.schedule(
    { sessionId: 's1', revision: 1, instanceId: 'tab' },
    [{ id: 'file.read', capability: 'file.read', arguments: { path: 'link/secret.txt' } }],
  );
  await waitFor(() => audit.some((event) => event.outcome === 'filtered'));
  assert.equal(executed, 0);
  assert.equal(audit.some((event) => event.outcome === 'stored'), false);
});
