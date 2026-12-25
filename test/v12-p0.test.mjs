import test from 'node:test';
import assert from 'node:assert/strict';
import { SessionPredictionStore } from '../src/prediction/session-predictions.ts';
import { SuggestionFeedbackTracker } from '../src/interaction/suggestion-feedback.ts';
import { IntentMemoryStore } from '../src/prediction/intent-memory.ts';

test('session prediction store isolates sessions, rejects stale revisions and expires entries', () => {
  let now = 1000;
  const store = new SessionPredictionStore({ now: () => now, maxSessions: 2 });
  const entry = (sessionId, revision, expiresAt = now + 1000) => ({ sessionId, agentId: sessionId, workspaceId: 'w', instanceId: 'tab', turnId: 't1', revision, predictions: [{ id: `${sessionId}-${revision}`, description: sessionId === 'A' ? 'continue novel duel' : 'check cache tests', confidence: 0.8 }], createdAt: now, expiresAt });
  assert.equal(store.record(entry('A', 1)), true);
  assert.equal(store.record(entry('B', 1)), true);
  assert.equal(store.query('A').predictions[0].description, 'continue novel duel');
  assert.equal(store.query('B').predictions[0].description, 'check cache tests');
  assert.equal(store.query('C'), null);
  assert.equal(store.query('A', { revision: 2 }), null, 'client revision newer than prediction rejects stale entry');
  assert.equal(store.query('A', { instanceId: 'other-tab' }), null, 'instance context mismatch rejects');
  assert.equal(store.record(entry('C', 1)), true);
  assert.equal(store.stats().sessions, 2);
  assert.equal(store.stats().evicted, 1);
  now = 2001;
  assert.equal(store.query('C'), null);
  // Global stats expose counts only, never prediction text.
  const serialized = JSON.stringify(store.stats());
  assert.equal(serialized.includes('continue novel'), false);
  assert.equal(serialized.includes('check cache'), false);
});

test('draft intent stays temporary until confirmed and never pollutes stable memory or learning', () => {
  const memory = new IntentMemoryStore({ now: () => 1000 });
  assert.equal(memory.observeDraft('s1', '帮我重构整个项目'), true);
  assert.equal(memory.draftText('s1'), '帮我重构整个项目');
  assert.equal(memory.snapshot('s1'), null, 'draft must not create confirmed memory');
  assert.deepEqual(memory.predict('s1'), []);
  memory.observeDraft('s1', '帮我解释一下项目结构');
  assert.equal(memory.draftText('s1'), '帮我解释一下项目结构');
  assert.equal(memory.cancelDraft('s1'), true);
  assert.equal(memory.draftText('s1'), null);
  assert.equal(memory.snapshot('s1'), null);
  memory.observeDraft('s1', '解释一下项目结构');
  assert.equal(memory.confirmSubmission('s1'), true);
  const snapshot = memory.snapshot('s1');
  assert.equal(snapshot.currentTopic, 'coding');
  assert.ok(snapshot.currentGoal.includes('解释一下项目结构'));
  assert.equal(snapshot.currentGoal.includes('重构整个项目'), false);
  assert.equal(memory.stats().confirmedSubmissions, 1);
  assert.equal(memory.stats().draftUpdates, 3);
  assert.equal(memory.stats().cancelledDrafts, 1);
});

test('suggestion feedback settles once: clicks/inserts are telemetry, only actual submit earns full reward', () => {
  const tracker = new SuggestionFeedbackTracker({ now: () => 500 });
  const send = (sessionId, intentId, event) => tracker.record({ sessionId, intentId, event });
  assert.equal(send('s1', 'p1', 'clicked').weight, 0);
  assert.equal(send('s1', 'p1', 'inserted').weight, 0);
  assert.equal(tracker.stats().settled, 0);
  const submitted = send('s1', 'p1', 'submitted');
  assert.equal(submitted.weight, 1);
  assert.equal(submitted.settled, true);
  assert.equal(send('s1', 'p1', 'submitted').weight, 0, 'terminal outcome settles once');
  // Edited then submitted earns partial reward.
  send('s1', 'p2', 'clicked'); send('s1', 'p2', 'inserted'); send('s1', 'p2', 'edited');
  const partial = send('s1', 'p2', 'submitted');
  assert.equal(partial.weight, 0.5);
  // Failure and abandonment never become positive preference.
  send('s1', 'p3', 'clicked');
  const failed = send('s1', 'p3', 'failed');
  assert.equal(failed.weight, 0); assert.equal(failed.settled, false);
  send('s1', 'p4', 'inserted'); send('s1', 'p4', 'abandoned');
  assert.equal(tracker.stats().settled, 2);
  send('s1', 'p5', 'displayed'); const dismissed = send('s1', 'p5', 'dismissed');
  assert.equal(dismissed.weight, -0.8);
  const natural = tracker.naturalHit('s1', 'p6');
  assert.equal(natural.weight, 1);
  assert.equal(tracker.stats().naturalHits, 1);
  assert.equal(tracker.record({ sessionId: 's1', intentId: 'p7', event: 'bogus' }).recorded, false);
});
