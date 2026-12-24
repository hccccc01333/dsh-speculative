import test from 'node:test';
import assert from 'node:assert/strict';
import { rollbackAction, rollbackTable, SideEffectBoundary } from '../src/verification/rollback.ts';

test('rollback table defines explicit native fallback and cleanup for every prediction failure', () => {
  const table = rollbackTable();
  assert.equal(table.length, 10);
  for (const entry of table) {
    assert.equal(entry.nativeFallback, true);
    assert.equal(typeof entry.action, 'string');
    assert.equal(typeof entry.clearStaged, 'boolean');
    assert.equal(typeof entry.dropPrefetchedCache, 'boolean');
  }
  assert.deepEqual(rollbackAction('user-changed-intent'), {
    failure: 'user-changed-intent',
    action: 'cancel-speculative-tasks',
    nativeFallback: true,
    clearStaged: true,
    dropPrefetchedCache: true,
  });
  assert.equal(rollbackAction('tool-timeout').action, 'fallback-native');
  assert.equal(rollbackAction('tool-timeout').dropPrefetchedCache, false);
  assert.equal(rollbackAction('file-modified').action, 'invalidate-cache');
  assert.equal(rollbackAction('permission-revoked').action, 'cancel-and-cleanup');
  assert.equal(rollbackAction('plugin-error').action, 'native-dsh');
  assert.equal(rollbackAction('session-switched').action, 'isolate-session');
  assert.equal(rollbackAction('final-intent-mismatch').dropPrefetchedCache, true);
  const unknown = rollbackAction('something-unknown');
  assert.equal(unknown.action, 'native-dsh');
  assert.equal(unknown.nativeFallback, true);
});

test('side-effect boundary hard-denies write/edit/delete/shell and allows read-only tools', () => {
  const boundary = new SideEffectBoundary();
  for (const name of ['read', 'grep', 'glob', 'git.log', 'files.list', 'workspace.resolve']) {
    assert.equal(boundary.isReadOnly(name), true);
    assert.equal(boundary.assertSpeculativeAllowed(name), true);
  }
  for (const name of ['write', 'edit', 'delete', 'pwsh', 'bash', 'shell', 'run_code', 'write_file', 'edit_file', 'delete_file']) {
    assert.equal(boundary.isReadOnly(name), false);
    assert.throws(() => boundary.assertSpeculativeAllowed(name), (error) => error.code === 'WRITE_SIDE_EFFECT_BLOCKED');
  }
  assert.equal(boundary.isReadOnly(''), false);
  assert.equal(boundary.isReadOnly(null), false);
});
