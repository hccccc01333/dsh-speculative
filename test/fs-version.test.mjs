import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ReuseStore } from '../src/store.js';
import { createReuseService } from '../src/reuse.js';
import { fileDigest } from '../src/version.js';

const definition = {
  name: 'read',
  description: 'Read a UTF-8 text file',
  parameters: {},
  output: { schema: { type: 'object' } },
  host: 'bound',
};

test('a provider FsVersion verifies hits without re-hashing and falls back when unavailable', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-fs-version-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'a.txt');
  await writeFile(file, 'a');

  let providerVersion = 'v1';
  let digestCalls = 0;
  const store = new ReuseStore({ maxEntries: 8, ttlMs: 60000 });
  const audit = [];
  const service = createReuseService({
    store,
    audit: (event) => audit.push(event),
    fsVersion: async () => providerVersion,
    digestFile: async (filePath, options) => {
      digestCalls += 1;
      return fileDigest(filePath, options);
    },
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
  assert.equal(digestCalls, 1);

  const exec = {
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
    return { isError: false, value: { ...value, lines: [{ number: 1, text: 'a' }] } };
  };

  const firstHit = await service.handle(exec, next);
  assert.equal(firstHit.isError, false);
  assert.equal(nextCalls, 0);
  assert.equal(digestCalls, 1);
  assert.equal(audit.find((event) => event.event === 'hit' && event.kind === 'exact').verifiedBy, 'fs');

  providerVersion = 'v2';
  const refreshed = await service.handle(exec, next);
  assert.equal(refreshed.isError, false);
  assert.equal(nextCalls, 1);
  assert.equal(digestCalls, 2);
  assert.equal(audit.some((event) => event.event === 'stale'), true);

  const secondHit = await service.handle(exec, next);
  assert.equal(secondHit.isError, false);
  assert.equal(nextCalls, 1);
  assert.equal(digestCalls, 2);

  providerVersion = null;
  const fallbackStore = new ReuseStore({ maxEntries: 8, ttlMs: 60000 });
  const fallbackAudit = [];
  const fallback = createReuseService({
    store: fallbackStore,
    audit: (event) => fallbackAudit.push(event),
    digestFile: async (filePath, options) => {
      digestCalls += 1;
      return fileDigest(filePath, options);
    },
    fsVersion: async () => null,
  });
  await fallback.recordResult({
    agent: { id: 's1' },
    definition,
    args: { file_path: file },
    result: { isError: false, value },
    signal: new AbortController().signal,
  });
  const beforeHit = digestCalls;
  const fallbackHit = await fallback.handle(exec, next);
  assert.equal(fallbackHit.isError, false);
  assert.equal(digestCalls, beforeHit + 1);
  assert.equal(
    fallbackAudit.find((event) => event.event === 'hit' && event.kind === 'exact').verifiedBy,
    'sha256',
  );
});

test('a provider version change during the read prevents caching the stale value', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-fs-race-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'a.txt');
  await writeFile(file, 'a');

  let providerVersion = 'v1';
  const store = new ReuseStore({ maxEntries: 8, ttlMs: 60000 });
  const service = createReuseService({
    store,
    audit: () => {},
    fsVersion: async () => providerVersion,
  });
  const value = {
    path: file,
    offset: 1,
    lines: [{ number: 1, text: 'a' }],
    totalLines: 1,
  };
  const exec = {
    name: 'read',
    host: undefined,
    agent: { id: 's1' },
    signal: new AbortController().signal,
    definition,
    arguments: { file_path: file },
  };

  const duringRead = await service.handle(exec, async () => {
    providerVersion = 'v2';
    return { isError: false, value };
  });
  assert.equal(duringRead.isError, false);
  assert.equal(store.stats().entries, 0);

  const afterRead = await service.handle(exec, async () => ({ isError: false, value }));
  assert.equal(afterRead.isError, false);
  assert.equal(store.stats().entries, 1);
});

test('a file change during the read prevents caching when no provider version exists', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-stat-race-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'a.txt');
  await writeFile(file, 'a');

  const store = new ReuseStore({ maxEntries: 8, ttlMs: 60000 });
  const service = createReuseService({ store, audit: () => {} });
  const value = {
    path: file,
    offset: 1,
    lines: [{ number: 1, text: 'a' }],
    totalLines: 1,
  };
  const exec = {
    name: 'read',
    host: undefined,
    agent: { id: 's1' },
    signal: new AbortController().signal,
    definition,
    arguments: { file_path: file },
  };

  const result = await service.handle(exec, async () => {
    await writeFile(file, 'changed during read\n');
    return { isError: false, value };
  });
  assert.equal(result.isError, false);
  assert.equal(store.stats().entries, 0);
});
