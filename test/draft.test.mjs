import test from 'node:test';
import assert from 'node:assert/strict';
import { DraftStore } from '../src/draft-store.js';
import { createDraftIngress } from '../src/draft-ingress.js';

const SESSION = 'session-1';

test('draft store accepts a snapshot and rejects a stale revision from the same instance', () => {
  const store = new DraftStore({ maxChars: 100, now: () => 1 });
  const first = store.update({ sessionId: SESSION, instanceId: 'tab-a', revision: 5, phase: 'plain', text: 'hello' });
  assert.equal(first.accepted, true);
  assert.equal(first.snapshot.text, 'hello');

  const stale = store.update({ sessionId: SESSION, instanceId: 'tab-a', revision: 4, phase: 'plain', text: 'old' });
  assert.equal(stale.accepted, false);
  assert.equal(stale.reason, 'stale-revision');
  assert.equal(store.get(SESSION).text, 'hello');

  const otherTab = store.update({ sessionId: SESSION, instanceId: 'tab-b', revision: 1, phase: 'plain', text: 'fresh tab' });
  assert.equal(otherTab.accepted, true);
  assert.equal(store.get(SESSION).instanceId, 'tab-b');
  assert.equal(store.get(SESSION).text, 'fresh tab');
});

test('draft store clears text and candidates when the input phase leaves plain', () => {
  const store = new DraftStore({ now: () => 1 });
  store.update({ sessionId: SESSION, instanceId: 'tab-a', revision: 1, phase: 'plain', text: 'check the project' });
  store.setCandidates(SESSION, 1, [{ id: 'files.list' }]);
  assert.equal(store.get(SESSION).candidates.length, 1);

  const busy = store.update({ sessionId: SESSION, instanceId: 'tab-a', revision: 2, phase: 'busy', text: 'check the project' });
  assert.equal(busy.accepted, true);
  assert.equal(busy.snapshot.phase, 'busy');
  assert.equal(busy.snapshot.text, '');
  assert.deepEqual(busy.snapshot.candidates, []);
});

test('draft store bounds text and session count and is idempotent for repeats', () => {
  const store = new DraftStore({ maxChars: 5, maxSessions: 2, now: () => 1 });
  const long = store.update({ sessionId: 'a', instanceId: 'x', revision: 1, phase: 'plain', text: '123456789' });
  assert.equal(long.snapshot.text, '12345');
  assert.equal(long.snapshot.charCount, 9);

  const repeat = store.update({ sessionId: 'a', instanceId: 'x', revision: 1, phase: 'plain', text: '123456789' });
  assert.equal(repeat.unchanged, true);

  store.update({ sessionId: 'b', instanceId: 'x', revision: 1, phase: 'plain', text: 'b' });
  store.update({ sessionId: 'c', instanceId: 'x', revision: 1, phase: 'plain', text: 'c' });
  assert.equal(store.size(), 2);
  assert.equal(store.get('a'), undefined);
});

test('draft ingress derives candidates and audits no draft text', () => {
  const store = new DraftStore({ now: () => 1 });
  const audit = [];
  const ingest = createDraftIngress({ store, audit: (event) => audit.push(event), maxCandidates: 2 });

  const response = ingest({
    sessionId: SESSION,
    instanceId: 'tab-a',
    revision: 7,
    phase: 'plain',
    text: '帮我看看这个项目最近的提交'
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.ok, true);
  assert.equal(response.body.candidates.length, 2);
  assert.equal(response.body.candidates[0].id, 'git.log');
  assert.equal(store.get(SESSION).candidates.length, 2);
  assert.equal(audit.length, 1);
  assert.equal(JSON.stringify(audit[0]).includes('帮我看看'), false);

  const repeat = ingest({ sessionId: SESSION, instanceId: 'tab-a', revision: 7, phase: 'plain', text: '帮我看看这个项目最近的提交' });
  assert.equal(repeat.body.unchanged, true);
  assert.equal(audit.length, 1);
});

test('draft ingress validates requests and clears candidates outside plain phase', () => {
  const store = new DraftStore({ now: () => 1 });
  const ingest = createDraftIngress({ store });

  assert.equal(ingest(null).status, 400);
  assert.equal(ingest([]).status, 400);

  const short = ingest({ sessionId: SESSION, instanceId: 'tab-a', revision: 1, phase: 'plain', text: '嗯' });
  assert.equal(short.body.candidates.length, 0);

  const busy = ingest({ sessionId: SESSION, instanceId: 'tab-a', revision: 2, phase: 'busy', text: '帮我看看这个项目的提交' });
  assert.equal(busy.body.phase, 'busy');
  assert.deepEqual(busy.body.candidates, []);
  assert.equal(store.get(SESSION).text, '');
});

test('draft response graph never exposes draft text or raw file paths', () => {
  const store = new DraftStore({ now: () => 1 });
  const ingest = createDraftIngress({ store });

  const search = ingest({
    sessionId: 's1',
    instanceId: 'tab',
    revision: 1,
    phase: 'plain',
    text: '搜索 TOKEN_SUPER_SECRET_12345',
  });
  assert.equal(search.body.ok, true);
  assert.equal(JSON.stringify(search.body).includes('TOKEN_SUPER_SECRET_12345'), false);

  const file = ingest({
    sessionId: 's1',
    instanceId: 'tab',
    revision: 2,
    phase: 'plain',
    text: '检查 D:\\private\\salary-2026.xlsx notes',
  });
  assert.equal(JSON.stringify(file.body).includes('salary-2026'), false);
  assert.ok(file.body.graph);
  assert.ok(file.body.graph.tasks.every((task) => /^t\d+$/.test(task.id)));
  for (const branch of file.body.graph.branches) {
    assert.ok(branch.tasks.every((id) => /^t\d+$/.test(id)));
  }
});

test('an older page instance cannot overwrite a newer page draft', () => {
  const store = new DraftStore({ now: () => 100 });
  const oldPage = store.update({
    sessionId: 's1',
    instanceId: 'old',
    instanceStartedAt: 1000,
    revision: 4,
    phase: 'plain',
    text: 'old page text',
  });
  assert.equal(oldPage.accepted, true);

  const newPage = store.update({
    sessionId: 's1',
    instanceId: 'new',
    instanceStartedAt: 2000,
    revision: 0,
    phase: 'plain',
    text: 'new page text',
  });
  assert.equal(newPage.accepted, true);
  assert.equal(store.get('s1').instanceId, 'new');

  const lateOldPage = store.update({
    sessionId: 's1',
    instanceId: 'old',
    instanceStartedAt: 1000,
    revision: 5,
    phase: 'plain',
    text: 'late old page text',
  });
  assert.equal(lateOldPage.accepted, false);
  assert.equal(lateOldPage.reason, 'stale-instance');
  assert.equal(store.get('s1').text, 'new page text');

  const newPageNext = store.update({
    sessionId: 's1',
    instanceId: 'new',
    instanceStartedAt: 2000,
    revision: 1,
    phase: 'plain',
    text: 'newer new page text',
  });
  assert.equal(newPageNext.accepted, true);
  assert.equal(store.get('s1').text, 'newer new page text');
});

test('draft store records rawPhase for submission transitions', () => {
  const store = new DraftStore({ now: () => 1 });
  const plain = store.update({
    sessionId: 's1',
    instanceId: 'tab',
    revision: 1,
    phase: 'plain',
    rawPhase: 'plain',
    text: '帮我看看这个项目',
  });
  assert.equal(plain.accepted, true);
  assert.equal(store.get('s1').rawPhase, 'plain');

  const submitting = store.update({
    sessionId: 's1',
    instanceId: 'tab',
    revision: 2,
    phase: 'busy',
    rawPhase: 'submitting',
    text: '帮我看看这个项目',
  });
  assert.equal(submitting.accepted, true);
  assert.equal(store.get('s1').rawPhase, 'submitting');
  assert.equal(store.get('s1').text, '');

  const legacyBusy = store.update({
    sessionId: 's1',
    instanceId: 'tab',
    revision: 3,
    phase: 'busy',
    text: '',
  });
  assert.equal(legacyBusy.accepted, true);
  assert.equal(store.get('s1').rawPhase, null);
});
