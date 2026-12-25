import test from 'node:test';
import assert from 'node:assert/strict';
import { SpecBox } from '../src/prediction/specbox.ts';

test('SpecBox deduplicates in-flight prewarm and serves cached hits within TTL', async () => {
  let clock = 1000;
  const box = new SpecBox({ maxEntries: 4, maxCost: 4, defaultTtlMs: 1000, now: () => clock });
  let calls = 0;
  let release;
  const loader = async () => {
    calls += 1;
    await new Promise((resolve) => { release = resolve; });
    return { value: 42 };
  };
  const first = box.prewarm('k1', loader, { cost: 1 });
  const second = box.prewarm('k1', loader, { cost: 1 });
  release();
  const [a, b] = await Promise.all([first, second]);
  assert.deepEqual(a, { value: 42 });
  assert.deepEqual(b, { value: 42 });
  assert.equal(calls, 1);
  assert.equal(box.stats().shared, 1);
  assert.equal(box.stats().stored, 1);
  const hit = await box.prewarm('k1', loader, { cost: 1 });
  assert.deepEqual(hit, { value: 42 });
  assert.equal(calls, 1);
  assert.equal(box.stats().hits, 1);
  clock += 1001;
  assert.equal(box.get('k1'), null);
  assert.ok(box.stats().expired >= 1);
});

test('SpecBox evicts LRU under entry/cost budgets, rejects oversized work and drops sessions', async () => {
  let clock = 100;
  const box = new SpecBox({ maxEntries: 2, maxCost: 3, defaultTtlMs: 5000, now: () => clock });
  await box.prewarm('s1\u0000a', async () => 'A', { cost: 1 });
  clock += 1;
  await box.prewarm('s1\u0000b', async () => 'B', { cost: 2 });
  clock += 1;
  assert.equal(box.get('s1\u0000a'), 'A'); // touch A, B becomes LRU
  clock += 1;
  await box.prewarm('s2\u0000c', async () => 'C', { cost: 1 });
  assert.equal(box.get('s1\u0000b'), null);
  assert.equal(box.get('s1\u0000a'), 'A');
  assert.equal(box.get('s2\u0000c'), 'C');
  assert.equal(box.stats().cost, 2);
  assert.ok(box.stats().evicted >= 1);
  assert.equal(await box.prewarm('big', async () => 'X', { cost: 9 }), null);
  assert.equal(box.stats().rejected, 1);
  assert.equal(box.dropSession('s1'), 1);
  assert.equal(box.get('s1\u0000a'), null);
  assert.equal(box.get('s2\u0000c'), 'C');
});
