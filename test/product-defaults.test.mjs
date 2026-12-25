import test from 'node:test';
import assert from 'node:assert/strict';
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
  assert.equal(c.extraModelCallsPerTurn, 0);
  assert.equal(c.networkPrediction, false);
  assert.equal(c.persistentLearning, false);
  assert.equal(c.searchReuseEnabled, false, 'unversioned TTL search reuse is not considered safe default');
});
