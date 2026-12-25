import test from 'node:test';
import assert from 'node:assert/strict';
import { choosePrefetchRange, suggestRelatedReadPaths } from '../src/execution/range-policy.ts';

test('SWAN prefetch range policy chooses exact/adjacent/small-full/bounded-block by size and hint', () => {
  assert.deepEqual(choosePrefetchRange({ fileSize: 500, hint: { offset: 10, limit: 20 } }), { level: 'L0', args: { offset: 10, limit: 20 } });
  const adjacent = choosePrefetchRange({ fileSize: 500000, hint: { offset: 200, limit: 400 } });
  assert.equal(adjacent.level, 'L1');
  assert.equal(adjacent.args.offset, 168);
  assert.ok(adjacent.args.limit <= 512);
  assert.deepEqual(choosePrefetchRange({ fileSize: 1000, hint: null }), { level: 'L3', args: {} });
  assert.deepEqual(choosePrefetchRange({ fileSize: 1024 * 1024, hint: null }), { level: 'L2', args: { offset: 1, limit: 128 } });
  // Oversized files still never trigger an unbounded full-file prefetch.
  assert.deepEqual(choosePrefetchRange({ fileSize: 100 * 1024 * 1024, hint: null, maxFileBytes: 4 * 1024 * 1024 }), { level: 'L2', args: { offset: 1, limit: 128 } });
  assert.equal(choosePrefetchRange({ fileSize: -1 }), null);
  assert.deepEqual(suggestRelatedReadPaths('src/app.js'), ['src/app.test.js', 'src/app.spec.js', 'src/../test/app.test.js', 'src/../tests/app.test.js']);
  assert.deepEqual(suggestRelatedReadPaths('src/app.test.ts'), []);
  assert.deepEqual(suggestRelatedReadPaths('docs/guide.md'), []);
});
