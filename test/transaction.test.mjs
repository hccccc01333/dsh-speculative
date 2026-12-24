import test from 'node:test';
import assert from 'node:assert/strict';
import { TransactionManager } from '../src/execution/transaction.ts';

test('transaction stages results and exposes them only after validation commit', () => {
  let clock = 10;
  const manager = new TransactionManager({ now: () => ++clock });
  const tx = manager.begin({ sessionId: 's1', revision: 3, taskIds: ['t1', 't2', 't1'] });
  assert.equal(tx.status, 'open');
  assert.deepEqual(tx.taskIds, ['t1', 't2']);
  assert.equal(manager.openForSession('s1').id, tx.id);
  const registered = manager.registerTasks(tx.id, ['t3', 't1']);
  assert.deepEqual(registered.taskIds, ['t1', 't2', 't3']);
  assert.deepEqual(manager.stagedResults(tx.id), []);
  assert.deepEqual(manager.committedResults(tx.id), []);

  const staged = manager.stageResult(tx.id, 't1', { value: { ok: true } });
  assert.equal(staged.taskId, 't1');
  assert.equal(staged.storedAt, 12);
  assert.equal(manager.stagedResults(tx.id).length, 1);
  assert.deepEqual(manager.committedResults(tx.id), []);
  assert.throws(() => manager.stageResult(tx.id, 'unknown-task', 1), /not part of transaction/);

  const validating = manager.beginValidation(tx.id);
  assert.equal(validating.status, 'validating');
  assert.throws(() => manager.stageResult(tx.id, 't2', 2), /not open/);
  const validated = manager.validate(tx.id, { currentRevision: 3 });
  assert.equal(validated.committed, true);
  assert.equal(validated.transaction.status, 'committed');
  assert.equal(manager.committedResults(tx.id).length, 1);
  assert.equal(manager.openForSession('s1'), null);
  assert.deepEqual(manager.committedResults(tx.id)[0].value, { value: { ok: true } });
  assert.throws(() => manager.stageResult(tx.id, 't2', 2), /not open/);
  assert.throws(() => manager.beginValidation(tx.id), /cannot enter validation/);
  assert.throws(() => manager.abort(tx.id, 'late'), /cannot abort a committed/);
  assert.equal(manager.stats().committed, 1);
});

test('new revisions supersede old transactions and failed validation aborts results', () => {
  const manager = new TransactionManager();
  const first = manager.begin({ sessionId: 's1', revision: 1, taskIds: ['t1'] });
  manager.stageResult(first.id, 't1', 'old');
  const second = manager.begin({ sessionId: 's1', revision: 2, taskIds: ['t1', 't2'] });
  const superseded = manager.get(first.id);
  assert.equal(superseded.status, 'aborted');
  assert.equal(superseded.abortReason, 'superseded-by-revision');
  assert.deepEqual(manager.committedResults(first.id), []);
  assert.equal(manager.stagedResults(first.id).length, 1);

  manager.stageResult(second.id, 't1', 'new');
  const stale = manager.validate(second.id, { currentRevision: 1 });
  assert.equal(stale.committed, false);
  assert.equal(stale.reason, 'revision-changed');
  assert.equal(stale.transaction.status, 'aborted');
  assert.deepEqual(manager.committedResults(second.id), []);

  const third = manager.begin({ sessionId: 's1', revision: 3, taskIds: ['t1'] });
  manager.stageResult(third.id, 't1', 'candidate');
  const rejected = manager.validate(third.id, { currentRevision: 3, allowed: false, reason: 'intent-changed' });
  assert.equal(rejected.committed, false);
  assert.equal(rejected.reason, 'intent-changed');
  assert.equal(rejected.transaction.status, 'aborted');
  assert.equal(manager.committedResults(third.id).length, 0);

  const fourth = manager.begin({ sessionId: 's1', revision: 3, taskIds: ['t1'] });
  manager.beginValidation(fourth.id);
  const committed = manager.commit(fourth.id);
  assert.equal(committed.status, 'committed');
  const explicitAbort = manager.begin({ sessionId: 's2', revision: 1, taskIds: ['t1'] });
  manager.stageResult(explicitAbort.id, 't1', 1);
  assert.equal(manager.abort(explicitAbort.id, 'manual').status, 'aborted');
  assert.throws(() => manager.beginValidation(explicitAbort.id), /cannot enter validation/);
});
