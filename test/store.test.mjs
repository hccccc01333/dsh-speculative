import test from 'node:test';
import assert from 'node:assert/strict';
import { ReuseStore } from '../src/store.js';

function entry(args) {
  return {
    tool: 'read',
    agentId: 'session-1',
    requestedPath: 'D:\\repo\\a.txt',
    schemaId: 'schema-1',
    argsCanonical: args,
    canonicalPath: 'D:\\repo\\a.txt',
    version: 'v1',
    value: { path: 'D:\\repo\\a.txt', offset: 1, lines: [], totalLines: 0 }
  };
}

test('store dedupes the same call and stays under maxEntries', () => {
  let clock = 0;
  const store = new ReuseStore({ maxEntries: 2, ttlMs: 1000, now: () => clock++ });
  store.add(entry('a'));
  store.add(entry('a'));
  assert.equal(store.stats().entries, 1);
  assert.equal(store.stats().stores, 2);
  store.add(entry('b'));
  store.add(entry('c'));
  assert.equal(store.stats().entries, 2);
  const candidates = store.candidates('read', 'D:\\repo\\a.txt', 'schema-1', 'session-1');
  assert.deepEqual(candidates.map((record) => record.argsCanonical).sort(), ['b', 'c']);
});

test('store expires records after ttlMs', () => {
  let clock = 0;
  const store = new ReuseStore({ maxEntries: 8, ttlMs: 1000, now: () => clock });
  store.add(entry('a'));
  clock = 1000;
  assert.equal(store.candidates('read', 'D:\\repo\\a.txt', 'schema-1', 'session-1').length, 1);
  clock = 1001;
  assert.equal(store.candidates('read', 'D:\\repo\\a.txt', 'schema-1', 'session-1').length, 0);
  assert.equal(store.stats().entries, 0);
});

test('store counts exact and range hits and drops', () => {
  const store = new ReuseStore({ maxEntries: 8, ttlMs: 1000, now: () => 0 });
  const id = store.add(entry('a'));
  store.hit(id, 'exact');
  store.hit(id, 'range');
  store.drop(id);
  const stats = store.stats();
  assert.equal(stats.exactHits, 1);
  assert.equal(stats.rangeHits, 1);
  assert.equal(stats.staleDrops, 1);
  assert.equal(stats.entries, 0);
});

test('stored values are deep-frozen clones', () => {
  const store = new ReuseStore({ maxEntries: 8, ttlMs: 1000, now: () => 0 });
  const original = {
    path: 'D:\\repo\\a.txt',
    offset: 1,
    lines: [{ number: 1, text: 'a' }],
    totalLines: 1,
    nested: { value: 1 },
  };
  store.add({ ...entry('a'), value: original });
  const record = store.candidates('read', 'D:\\repo\\a.txt', 'schema-1', 'session-1')[0];
  assert.notEqual(record.value, original);
  assert.throws(() => {
    record.value.lines[0].text = 'mutated';
  }, TypeError);
  assert.equal(original.lines[0].text, 'a');
});
