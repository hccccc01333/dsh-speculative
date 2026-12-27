import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ReuseStore } from '../src/store.js';
import { createReuseService } from '../src/reuse.js';

function definition(description = 'Read a UTF-8 text file') {
  return {
    name: 'read',
    description,
    parameters: {
      file_path: { type: 'string', required: true },
      offset: { type: 'number' },
      limit: { type: 'number' }
    },
    output: { schema: { type: 'object' } },
    host: 'bound'
  };
}

function exec(filePath, args, def = definition(), host = undefined, agentId = 'test-session') {
  return {
    name: 'read',
    arguments: { file_path: filePath, ...args },
    definition: def,
    host,
    agent: { id: agentId },
    signal: new AbortController().signal
  };
}

function reader(filePath, text) {
  let calls = 0;
  let activeArgs = {};
  const next = async () => {
    calls += 1;
    const all = text === '' ? [] : text.split('\n');
    const start = activeArgs.offset ?? 1;
    const limit = activeArgs.limit ?? all.length;
    const lines = all.slice(start - 1, start - 1 + limit).map((line, index) => ({
      number: start + index,
      text: line
    }));
    return {
      isError: false,
      value: { path: filePath, offset: start, lines, totalLines: all.length },
      content: [{ type: 'text', text: lines.map((line) => `${line.number}: ${line.text}`).join('\n') }],
      meta: { path: filePath, offset: start, lines, totalLines: all.length }
    };
  };
  next.withArgs = (args) => {
    activeArgs = args;
    return next;
  };
  next.calls = () => calls;
  return next;
}

function service(regionReuse = 'verified', onServe) {
  const store = new ReuseStore({ maxEntries: 32, ttlMs: 60000 });
  const audit = [];
  const instance = createReuseService({
    store,
    maxFileBytes: 1024 * 1024,
    maxValueChars: 1024 * 1024,
    audit: (event) => audit.push(event),
    regionReuse, onServe
  });
  return { instance, store, audit };
}

test('reuses an exact read and a covered line interval', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-spec-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'sample.txt');
  const text = 'a\nb\nc\nd\ne';
  await writeFile(filePath, text);
  const { instance, audit } = service();
  const next = reader(filePath, text);

  const first = await instance.handle(exec(filePath, { offset: 1, limit: 3 }), next.withArgs({ offset: 1, limit: 3 }));
  assert.equal(next.calls(), 1);
  assert.equal(first.value.lines.length, 3);

  const second = await instance.handle(exec(filePath, { offset: 1, limit: 3 }), next.withArgs({ offset: 1, limit: 3 }));
  assert.equal(next.calls(), 1);
  assert.deepEqual(second.value, first.value);

  const narrowed = await instance.handle(exec(filePath, { offset: 2, limit: 2 }), next.withArgs({ offset: 2, limit: 2 }));
  assert.equal(next.calls(), 1);
  assert.equal(narrowed.value.offset, 2);
  assert.deepEqual(narrowed.value.lines.map((line) => line.number), [2, 3]);

  const beyond = await instance.handle(exec(filePath, { offset: 2, limit: 5 }), next.withArgs({ offset: 2, limit: 5 }));
  assert.equal(next.calls(), 2);
  assert.equal(beyond.value.lines.length, 4);
  assert.deepEqual(audit.filter((item) => item.event === 'hit').map((item) => item.kind), ['exact', 'range']);
});

test('drops stale results after the file changes', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-spec-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'changing.txt');
  await writeFile(filePath, 'a\nb\nc');
  const { instance, store } = service();

  let text = 'a\nb\nc';
  let next = reader(filePath, text);
  await instance.handle(exec(filePath, { offset: 1, limit: 3 }), next.withArgs({ offset: 1, limit: 3 }));
  assert.equal(next.calls(), 1);

  text = 'A\nB\nC';
  next = reader(filePath, text);
  await writeFile(filePath, text);
  const fresh = await instance.handle(exec(filePath, { offset: 1, limit: 3 }), next.withArgs({ offset: 1, limit: 3 }));
  assert.equal(next.calls(), 1);
  assert.equal(fresh.value.lines[0].text, 'A');
  assert.equal(store.stats().staleDrops, 1);
});

test('invalidates on a tool definition change and skips relative paths', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-spec-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'def.txt');
  await writeFile(filePath, 'a\nb');
  const { instance, store } = service();
  const next = reader(filePath, 'a\nb');

  await instance.handle(exec(filePath, { offset: 1, limit: 2 }), next.withArgs({ offset: 1, limit: 2 }));
  await instance.handle(exec(filePath, { offset: 1, limit: 2 }), next.withArgs({ offset: 1, limit: 2 }));
  assert.equal(next.calls(), 1);

  const changed = definition('Read a UTF-8 text file, second revision');
  await instance.handle(exec(filePath, { offset: 1, limit: 2 }, changed), next.withArgs({ offset: 1, limit: 2 }));
  assert.equal(next.calls(), 2);

  const relative = { ...exec(filePath, { limit: 1 }), arguments: { file_path: 'def.txt', limit: 1 } };
  await instance.handle(relative, next.withArgs({ limit: 1 }));
  assert.equal(next.calls(), 3);
  assert.equal(store.stats().stores, 2);
});

test('does not cache results that conclude a turn or carry extra context', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-spec-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'flags.txt');
  await writeFile(filePath, 'a\nb');
  const { instance, store } = service();

  const value = {
    path: filePath,
    offset: 1,
    lines: [{ number: 1, text: 'a' }, { number: 2, text: 'b' }],
    totalLines: 2
  };
  const before = store.stats().stores;
  await instance.handle(exec(filePath, { offset: 1, limit: 2 }), async () => ({
    isError: false,
    concludesTurn: true,
    value
  }));
  await instance.handle(exec(filePath, { offset: 2, limit: 1 }), async () => ({
    isError: false,
    additionalContexts: [{ role: 'user', content: 'extra' }],
    value
  }));
  assert.equal(store.stats().stores, before);
});

test('skips non-local execution hosts', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-spec-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'host.txt');
  await writeFile(filePath, 'a\nb');
  const { instance, store } = service();
  const next = reader(filePath, 'a\nb');
  await instance.handle(exec(filePath, { offset: 1, limit: 1 }, definition(), { id: 'remote-1' }), next.withArgs({ offset: 1, limit: 1 }));
  await instance.handle(exec(filePath, { offset: 2, limit: 1 }, definition(), { id: 'remote-1' }), next.withArgs({ offset: 2, limit: 1 }));
  assert.equal(next.calls(), 2);
  assert.equal(store.stats().stores, 0);
});

test('does not share cached values across sessions', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-spec-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'shared.txt');
  await writeFile(filePath, 'a\nb\nc');
  const { instance, store } = service();
  const next = reader(filePath, 'a\nb\nc');

  await instance.handle(exec(filePath, { offset: 1, limit: 2 }, definition(), undefined, 'session-a'), next.withArgs({ offset: 1, limit: 2 }));
  await instance.handle(exec(filePath, { offset: 1, limit: 2 }, definition(), undefined, 'session-b'), next.withArgs({ offset: 1, limit: 2 }));
  assert.equal(next.calls(), 2);
  assert.equal(store.stats().exactHits, 0);
});

test('handles an empty file and misses after a truncated cached window', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-spec-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const emptyPath = path.join(dir, 'empty.txt');
  await writeFile(emptyPath, '');
  const { instance } = service();
  const emptyNext = reader(emptyPath, '');

  const first = await instance.handle(exec(emptyPath, { offset: 1, limit: 5 }), emptyNext.withArgs({ offset: 1, limit: 5 }));
  assert.equal(first.value.totalLines, 0);
  const second = await instance.handle(exec(emptyPath, { offset: 1, limit: 2 }), emptyNext.withArgs({ offset: 1, limit: 2 }));
  assert.equal(emptyNext.calls(), 1);
  assert.equal(second.value.lines.length, 0);

  const bigPath = path.join(dir, 'big.txt');
  const bigText = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join('\n');
  await writeFile(bigPath, bigText);
  const bigNext = reader(bigPath, bigText);
  await instance.handle(exec(bigPath, { offset: 1, limit: 3 }), bigNext.withArgs({ offset: 1, limit: 3 }));
  const overflow = await instance.handle(exec(bigPath, { offset: 2, limit: 8 }), bigNext.withArgs({ offset: 2, limit: 8 }));
  assert.equal(bigNext.calls(), 2);
  assert.equal(overflow.value.lines.length, 8);
});

test('resolves relative reads through the session working directory', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-spec-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'relative.txt');
  await writeFile(filePath, 'a\nb\nc');

  const store = new ReuseStore({ maxEntries: 16, ttlMs: 60000 });
  const instance = createReuseService({
    store,
    maxFileBytes: 1024 * 1024,
    maxValueChars: 1024 * 1024,
    resolvePath: async (_agent, _signal, filePath) => path.resolve(dir, filePath)
  });
  const next = reader(filePath, 'a\nb\nc');

  await instance.handle(exec('relative.txt', { offset: 1, limit: 3 }), next.withArgs({ offset: 1, limit: 3 }));
  assert.equal(next.calls(), 1);

  const relativeHit = await instance.handle(
    exec('relative.txt', { offset: 2, limit: 2 }),
    next.withArgs({ offset: 2, limit: 2 }),
  );
  assert.equal(next.calls(), 1);
  assert.deepEqual(relativeHit.value.lines.map((line) => line.number), [2, 3]);

  const absoluteHit = await instance.handle(exec(filePath, { offset: 1, limit: 2 }), next.withArgs({ offset: 1, limit: 2 }));
  assert.equal(next.calls(), 1);
  assert.deepEqual(absoluteHit.value.lines.map((line) => line.number), [1, 2]);
});

test('dropPrefetched invalidates only prefetched entries for the target agent', () => {
  const store = new ReuseStore();
  const base = {
    tool: 'read',
    requestedPath: 'p',
    schemaId: 'schema',
    canonicalPath: 'p',
    version: 'v',
    fsVersion: null,
    identity: null,
    value: { path: 'p', offset: 1, lines: [], totalLines: 0 },
  };
  store.add({ ...base, agentId: 's1', argsCanonical: '{"file_path":"p"}', source: 'rule' });
  store.add({ ...base, agentId: 's1', argsCanonical: '{"file_path":"p","offset":1}', source: null });
  store.add({ ...base, agentId: 's2', argsCanonical: '{"file_path":"p"}', source: 'sequence' });
  assert.equal(store.stats().entries, 3);
  assert.equal(store.dropPrefetched('s1'), 1);
  assert.equal(store.stats().entries, 2);
  const remaining = store.candidates('read', 'p', 'schema', 's1');
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].source, null);
  assert.equal(store.candidates('read', 'p', 'schema', 's2').length, 1);
  assert.equal(store.dropPrefetched('s2', 'rule'), 0);
  assert.equal(store.dropPrefetched('s2', 'sequence'), 1);
  assert.equal(store.stats().entries, 1);
});

test('regionReuse off/shadow/verified have distinct runtime behavior', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-region-mode-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'sample.txt');
  const text = 'a\nb\nc\nd\ne';
  await writeFile(filePath, text);
  for (const mode of ['off', 'shadow', 'verified']) {
    const { instance, audit } = service(mode);
    const next = reader(filePath, text);
    await instance.handle(exec(filePath, { offset: 1, limit: 5 }), next.withArgs({ offset: 1, limit: 5 }));
    const second = await instance.handle(exec(filePath, { offset: 2, limit: 2 }), next.withArgs({ offset: 2, limit: 2 }));
    assert.equal(second.isError, false);
    if (mode === 'verified') {
      assert.equal(next.calls(), 1, 'verified mode serves projected range');
      assert.equal(second.value.lines.map((l) => l.text).join(','), 'b,c');
      assert.ok(audit.some((e) => e.event === 'hit' && e.kind === 'range'));
    } else {
      assert.equal(next.calls(), 2, `${mode} must fall back to native for range request`);
      assert.equal(second.value.lines.map((l) => l.text).join(','), 'b,c');
    }
    if (mode === 'shadow') assert.ok(audit.some((e) => e.event === 'region-shadow'));
    if (mode === 'off') assert.equal(audit.some((e) => e.event === 'region-shadow' || (e.event === 'hit' && e.kind === 'range')), false);
  }
});

test('verified multi-segment reuse joins cached ranges, fills gaps only after native read', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-region-join-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'join.txt');
  const text = 'one\ntwo\nthree\nfour\nfive\nsix';
  await writeFile(filePath, text);
  const served = [];
  const { instance, audit } = service('verified', (_, kind, source, segments) => served.push({ kind, segments }));
  const next = reader(filePath, text);
  await instance.handle(exec(filePath, { offset: 1, limit: 2 }), next.withArgs({ offset: 1, limit: 2 }));
  await instance.handle(exec(filePath, { offset: 4, limit: 2 }), next.withArgs({ offset: 4, limit: 2 }));
  assert.equal(next.calls(), 2);
  // Gap at line 3: must fall back to native, which stores the missing segment.
  const gap = await instance.handle(exec(filePath, { offset: 2, limit: 4 }), next.withArgs({ offset: 2, limit: 4 }));
  assert.equal(next.calls(), 3);
  assert.equal(gap.value.lines.map((l) => l.number).join(','), '2,3,4,5');
  // Now the cached 1..2 and 4..5 pieces plus the new 3 fill 2..5 without native.
  const joined = await instance.handle(exec(filePath, { offset: 1, limit: 5 }), next.withArgs({ offset: 1, limit: 5 }));
  assert.equal(next.calls(), 3, 'complete multi-segment coverage must not call native again');
  assert.equal(joined.value.lines.map((l) => l.text).join(','), 'one,two,three,four,five');
  assert.equal(joined.value.totalLines, 6);
  const event = audit.find(e => e.event === 'hit' && e.verifiedBy === 'multi-segment');
  assert.ok(event.segments >= 2);
  assert.deepEqual(served, [{ kind: 'range', segments: event.segments }]);
});
