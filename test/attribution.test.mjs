import test from 'node:test';
import assert from 'node:assert/strict';
import { AttributionTracker, canonicalToolArguments, normalizeToolArguments } from '../src/learning/attribution.ts';

const candidate = (toolName, args, source = 'rule', confidence = 0.8, intentId = `${source}:${toolName}`) => ({ toolName, arguments: args, source, confidence, intentId });

test('tool argument normalization handles aliases, path separators, read range defaults and stable key order', () => {
  assert.deepEqual(normalizeToolArguments('read', { path: 'src\\a.js', offset: 1 }), { file_path: 'src/a.js', offset: 1, limit: null });
  assert.equal(canonicalToolArguments('read_file', { filePath: 'src\\a.js', offset: 1, limit: null }), canonicalToolArguments('read', { file_path: 'src/a.js', offset: 1 }));
  assert.notEqual(canonicalToolArguments('read', { file_path: 'src/a.js', offset: 2 }), canonicalToolArguments('read', { file_path: 'src/a.js', offset: 1 }));
  assert.equal(canonicalToolArguments('grep', { pattern: 'x', flags: ['b', 'a'] }), canonicalToolArguments('grep_search', { query: 'x', flags: ['b', 'a'] }));
  assert.notEqual(canonicalToolArguments('grep', { pattern: 'x', flags: ['b', 'a'] }), canonicalToolArguments('grep', { pattern: 'x', flags: ['a', 'b'] }));
});

test('attribution freezes candidates at call start, separates toolOK/service/verified, and awards only the actual supplier once', () => {
  let clock = 1000;
  const tracker = new AttributionTracker({ now: () => clock, expiryMs: 100 });
  tracker.observePrediction('s1', [candidate('read', { file_path: 'A' }, 'rule'), candidate('read', { path: 'A' }, 'history', 0.7)]);
  const id = tracker.beginCall({ sessionId: 's1', callId: 'c1', toolName: 'read', args: { file_path: 'A' } });
  assert.equal(id, 'c1');
  // Predictions arriving after the formal call starts cannot match it.
  tracker.observePrediction('s1', [candidate('read', { file_path: 'C' }, 'stream')]);
  tracker.noteService('s1', 'c1', 'exact');
  clock += 12;
  const outcome = tracker.finishCall({ sessionId: 's1', callId: 'c1', toolName: 'read', ok: true });
  assert.equal(outcome.toolOK, true);
  assert.equal(outcome.prediction, 'exact');
  assert.equal(outcome.service, 'exact');
  assert.equal(outcome.verified, true);
  assert.equal(outcome.reward, 1);
  assert.equal(outcome.savedMs, null);
  assert.equal(outcome.source, 'rule');
  assert.deepEqual(outcome.auxiliarySources, ['history']);
  assert.equal(outcome.waitMs, 12);
  assert.equal(tracker.stats().rewards, 1);
  assert.equal(tracker.stats().auxCoverage, 1);

  // Same candidate cannot be supplied twice.
  const second = tracker.beginCall({ sessionId: 's1', callId: 'c2', toolName: 'read', args: { file_path: 'A' } });
  assert.equal(second, 'c2');
  const wrong = tracker.finishCall({ sessionId: 's1', callId: 'c2', toolName: 'read', ok: true });
  assert.equal(wrong.prediction, 'wrong');
  assert.equal(wrong.reward, 0);
});

test('attribution distinguishes wrong prediction, native fallback, tool failure, covered range and expired candidates', () => {
  let clock = 2000;
  const tracker = new AttributionTracker({ now: () => clock, expiryMs: 50 });
  tracker.observePrediction('s1', [candidate('read', { file_path: 'A' })]);
  tracker.beginCall({ sessionId: 's1', callId: 'c1', toolName: 'read', args: { file_path: 'B' } });
  const wrong = tracker.finishCall({ sessionId: 's1', callId: 'c1', toolName: 'read', ok: true });
  assert.equal(wrong.prediction, 'wrong');
  assert.equal(wrong.service, 'native');
  assert.equal(wrong.reward, 0);
  assert.equal(wrong.verified, false);

  tracker.observePrediction('s1', [candidate('read', { file_path: 'A' })]);
  tracker.beginCall({ sessionId: 's1', callId: 'c2', toolName: 'read', args: { file_path: 'A' } });
  const native = tracker.finishCall({ sessionId: 's1', callId: 'c2', toolName: 'read', ok: true });
  assert.equal(native.prediction, 'exact');
  assert.equal(native.service, 'native');
  assert.equal(native.verified, false);
  assert.equal(native.reward, 0, 'native success must not be rewarded as a prediction hit');

  tracker.observePrediction('s1', [candidate('read', { file_path: 'A' })]);
  tracker.beginCall({ sessionId: 's1', callId: 'c3', toolName: 'read', args: { file_path: 'A' } });
  tracker.noteService('s1', 'c3', 'exact');
  const failed = tracker.finishCall({ sessionId: 's1', callId: 'c3', toolName: 'read', ok: false });
  assert.equal(failed.toolOK, false);
  assert.equal(failed.prediction, 'exact');
  assert.equal(failed.verified, false);
  assert.equal(failed.reward, 0, 'correct prediction with failed tool must not be rewarded');

  tracker.observePrediction('s1', [candidate('read', { file_path: 'src/a.js' })]);
  tracker.beginCall({ sessionId: 's1', callId: 'c4', toolName: 'read', args: { file_path: 'src\\a.js', offset: 10, limit: 20 } });
  tracker.noteService('s1', 'c4', 'derived');
  const covered = tracker.finishCall({ sessionId: 's1', callId: 'c4', toolName: 'read', ok: true });
  assert.equal(covered.prediction, 'covered');
  assert.equal(covered.service, 'derived');
  assert.equal(covered.verified, true);
  assert.equal(covered.reward, 1);

  tracker.observePrediction('s1', [candidate('grep', { pattern: 'TODO' })]);
  clock += 51;
  tracker.beginCall({ sessionId: 's1', callId: 'c5', toolName: 'grep', args: { pattern: 'TODO' } });
  const expired = tracker.finishCall({ sessionId: 's1', callId: 'c5', toolName: 'grep', ok: true });
  assert.equal(expired.prediction, 'expired');
  assert.equal(expired.reward, 0);

  tracker.observePrediction('s1', [candidate('grep', { pattern: 'TODO' })]);
  assert.equal(tracker.expireUnused('s1', clock + 100), 1);
  assert.ok(tracker.stats().waste >= 1);
});

test('out-of-order concurrent formal calls keep attribution by callId and background work earns nothing', () => {
  const tracker = new AttributionTracker({ now: () => 3000 });
  tracker.observePrediction('s1', [candidate('read', { file_path: 'A' })]);
  tracker.observePrediction('s1', [candidate('read', { file_path: 'B' })]);
  tracker.beginCall({ sessionId: 's1', callId: 'cA', toolName: 'read', args: { file_path: 'A' } });
  tracker.beginCall({ sessionId: 's1', callId: 'cB', toolName: 'read', args: { file_path: 'B' } });
  tracker.noteService('s1', 'cB', 'derived');
  const first = tracker.finishCall({ sessionId: 's1', callId: 'cB', toolName: 'read', ok: true });
  assert.equal(first.verified, true);
  assert.equal(first.reward, 1);
  const second = tracker.finishCall({ sessionId: 's1', callId: 'cA', toolName: 'read', ok: true });
  assert.equal(second.service, 'native');
  assert.equal(second.reward, 0);
  // A finish without a formal start is censored, never rewarded.
  const censored = tracker.finishCall({ sessionId: 's1', callId: 'background', toolName: 'read', ok: true });
  assert.equal(censored.prediction, 'unknown');
  assert.equal(censored.reward, null);
  assert.equal(tracker.stats().service.native, 1);
  assert.equal(censored.service, 'native');
});
