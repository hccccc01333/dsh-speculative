import test from 'node:test';
import assert from 'node:assert/strict';
import { previewFromStreamedToolCall, streamPreviewKey } from '../src/execution/stream-tool-preview.js';
import { createToolPreviewCache } from '../src/execution/tool-preview-cache.js';

test('streamed tool-call preview parser accepts only complete safe patterns/no-arg tools', () => {
  assert.deepEqual(previewFromStreamedToolCall('grep', '{"pattern":"FIXME"}'), { toolName: 'grep', args: { pattern: 'FIXME' } });
  assert.deepEqual(previewFromStreamedToolCall('grep', '{"pattern":"FIXME"', false), { toolName: 'grep', args: { pattern: 'FIXME' } });
  assert.equal(previewFromStreamedToolCall('grep', '{"pattern":"FI', false), null);
  assert.equal(previewFromStreamedToolCall('grep', '{"pattern":"TODO","path":"src"}', true), null);
  assert.deepEqual(previewFromStreamedToolCall('glob', '{"pattern":"src/**/*.js"}'), { toolName: 'glob', args: { pattern: 'src/**/*.js' } });
  assert.deepEqual(previewFromStreamedToolCall('git.diff', '{}'), { toolName: 'git.diff', args: {} });
  assert.equal(previewFromStreamedToolCall('git.diff', '{', false), null);
  assert.deepEqual(previewFromStreamedToolCall('files.list', '', true), { toolName: 'files.list', args: {} });
  assert.equal(previewFromStreamedToolCall('pwsh', '{"command":"git log -20 --oneline"}', true), null);
  assert.equal(previewFromStreamedToolCall('write', '{}', true), null);
  assert.equal(streamPreviewKey('s1', 'grep', { a: 1, b: 2 }), streamPreviewKey('s1', 'grep', { b: 2, a: 1 }));
});

test('stream tool preview cache clones exact agent/tool/args entries, expires and drops by session', () => {
  let clock = 5000;
  const cache = createToolPreviewCache({ ttlMs: 2000, maxEntries: 4, now: () => clock });
  const result = { isError: false, value: { matches: ['x'] } };
  assert.equal(cache.remember('s1', 'grep', { pattern: 'FIXME' }, result), true);
  const hit = cache.lookup('s1', 'grep', { pattern: 'FIXME' });
  assert.deepEqual(hit, result);
  assert.notEqual(hit, result);
  hit.value.matches.push('mutated');
  assert.equal(cache.lookup('s1', 'grep', { pattern: 'FIXME' }).value.matches.length, 1);
  assert.equal(cache.lookup('s2', 'grep', { pattern: 'FIXME' }), null);
  assert.equal(cache.lookup('s1', 'glob', { pattern: 'FIXME' }), null);
  assert.equal(cache.lookup('s1', 'grep', { pattern: 'FIXME', path: 'x' }), null);
  clock += 2001;
  assert.equal(cache.lookup('s1', 'grep', { pattern: 'FIXME' }), null);
  assert.ok(cache.stats().expired >= 1);
  assert.equal(cache.remember('s1', 'git.diff', {}, result), true);
  assert.equal(cache.dropSession('s1'), 1);
  assert.equal(cache.lookup('s1', 'git.diff', {}), null);
});
