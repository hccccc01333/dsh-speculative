import test from 'node:test';
import assert from 'node:assert/strict';
import { createSearchReuseCache } from '../src/execution/search-reuse.js';

test('search reuse cache matches exact simple grep pattern per agent, clones values, expires and drops', () => {
  let clock = 1000;
  const cache = createSearchReuseCache({ ttlMs: 3000, maxEntries: 8, now: () => clock });
  const result = { isError: false, value: { pattern: 'TODO', matches: [{ file: 'a.js', line: 2, text: 'TODO' }] } };
  assert.equal(cache.remember('s1', 'TODO', result, 'v1'), true);
  assert.equal(cache.remember('s1', 'TODO', result), false);
  assert.equal(cache.lookup('s1', { pattern: 'TODO' }), null);
  assert.equal(cache.lookup('s1', { pattern: 'TODO' }, 'v2'), null);
  const hit = cache.lookup('s1', { pattern: 'TODO' }, 'v1');
  assert.deepEqual(hit, result);
  assert.notEqual(hit, result);
  hit.value.matches.push({ file: 'mutated' });
  assert.equal(cache.lookup('s1', { pattern: 'TODO' }, 'v1').value.matches.length, 1);
  assert.equal(cache.lookup('s1', { pattern: 'TODO', path: 'src' }, 'v1'), null);
  assert.equal(cache.lookup('s1', { pattern: 'FIXME' }, 'v1'), null);
  assert.equal(cache.lookup('s2', { pattern: 'TODO' }, 'v1'), null);
  assert.equal(cache.stats().hits, 2);
  clock += 3001;
  assert.equal(cache.lookup('s1', { pattern: 'TODO' }, 'v1'), null);
  assert.equal(cache.stats().entries, 0);
  assert.ok(cache.stats().expired >= 1);
  assert.equal(cache.remember('s1', 'TODO', result, 'v1'), true);
  assert.equal(cache.dropSession('s1'), 1);
  assert.equal(cache.lookup('s1', { pattern: 'TODO' }, 'v1'), null);
});
