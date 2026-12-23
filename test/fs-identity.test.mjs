import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ReuseStore } from '../src/store.js';
import { createReuseService } from '../src/reuse.js';

const definition = {
  name: 'read',
  description: 'Read a UTF-8 text file',
  parameters: {},
  output: { schema: { type: 'object' } },
  host: 'bound',
};

test('a provider target identity mismatch skips a candidate without dropping it', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-fs-identity-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'a.txt');
  await writeFile(file, 'a');

  let identity = 'fs-id-1';
  const store = new ReuseStore({ maxEntries: 8, ttlMs: 60000 });
  const audit = [];
  const service = createReuseService({
    store,
    audit: (event) => audit.push(event),
    fsIdentity: async () => identity,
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
  });
  assert.equal(recorded, true);
  assert.equal(store.stats().entries, 1);

  const exec = {
    name: 'read',
    host: undefined,
    agent: { id: 's1' },
    signal: new AbortController().signal,
    definition,
    arguments: { file_path: file },
  };
  let nextCalls = 0;
  const failingNext = async () => {
    nextCalls += 1;
    return { isError: true, error: { message: 'different file identity' }, content: [] };
  };

  identity = 'fs-id-2';
  const skipped = await service.handle(exec, failingNext);
  assert.equal(skipped.isError, true);
  assert.equal(nextCalls, 1);
  assert.equal(store.stats().entries, 1);
  assert.equal(store.stats().staleDrops, 0);

  identity = 'fs-id-1';
  const hit = await service.handle(exec, async () => {
    throw new Error('the matching identity should have hit the cache');
  });
  assert.equal(hit.isError, false);
  assert.equal(nextCalls, 1);
  assert.equal(audit.some((event) => event.event === 'hit'), true);
});
