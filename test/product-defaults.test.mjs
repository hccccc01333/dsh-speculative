import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readConfig } from '../index.js';

test('verified low-risk product capabilities default on; paid/network/persistent/hint defaults stay conservative', () => {
  const c = readConfig({});
  assert.equal(c.enabled, true);
  assert.equal(c.draftEnabled, true);
  assert.equal(c.prefetchEnabled, true);
  assert.equal(c.streamPrefetchEnabled, true);
  assert.equal(c.sequenceEnabled, true);
  assert.equal(c.historyEnabled, true);
  assert.equal(c.gitPrefetchEnabled, true);
  assert.equal(c.retainCompatibleJobs, true);
  assert.equal(c.regionReuse, 'verified');
  assert.equal(c.nextIntentMode ?? c.nextIntentMode, 'local');
  assert.equal(c.idlePrepare, true);
  assert.equal(c.proactiveHints, false);
  assert.equal(c.harnessContext, false);
  assert.equal(c.sharedHistory, false);
  assert.equal(c.historySearch, false);
  assert.equal(c.predictivePruning, false);
  assert.deepEqual(c.workspaceGroups, []);
  assert.equal(c.extraModelCallsPerTurn, 0);
  assert.equal(c.networkPrediction, false);
  assert.equal(c.persistentLearning, false);
  assert.equal(c.searchReuseEnabled, false, 'unversioned TTL search reuse is not considered safe default');
});

test('maxFileBytes keeps its 4 MiB default and accepts only integers in range', () => {
  const fallback = 4 * 1024 * 1024;
  assert.equal(readConfig().maxFileBytes, fallback);
  for (const maxFileBytes of [null, -1, 0, 1.5, '1024', NaN, Infinity, 2147483648]) {
    assert.equal(readConfig({ maxFileBytes }).maxFileBytes, fallback);
  }
  for (const maxFileBytes of [1, 65536, 2147483647]) {
    assert.equal(readConfig({ maxFileBytes }).maxFileBytes, maxFileBytes);
  }
});

test('audit logging requires opt-in both in code and in the install patch', () => {
  assert.equal(readConfig({}).auditFile, '');
  const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8');
  assert.doesNotMatch(patch, /^\s*auditFile:/m);
  assert.equal(readConfig({ auditFile: 'local.jsonl' }).auditFile, 'local.jsonl');
});
