import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDiagnostics, DiagnosticsRecorder } from '../src/diagnostics.ts';

test('diagnostics snapshot strips raw paths/drafts/session ids and keeps aggregate stats', () => {
  const input = {
    pluginVersion: '0.1.0-dev',
    generatedAt: Date.UTC(2026, 11, 24, 7, 0, 0),
    nodeVersion: 'v24.19.0',
    platform: 'win32',
    arch: 'x64',
    stats: {
      version: '0.1.0-dev',
      features: { draftEnabled: true, prefetchEnabled: true },
      reuse: { entries: 1, hits: 2 },
      nested: { file: 'C:\\secret\\a.txt', text: 'private draft text', sessionId: 'secret-session', safe: 7 },
      items: [{ path: '/secret/path', value: { secret: true }, count: 1 }],
    },
  };
  const diagnostics = buildDiagnostics(input);
  assert.equal(diagnostics.schemaVersion, 1);
  assert.equal(diagnostics.generatedAt, '2026-12-24T07:00:00.000Z');
  assert.deepEqual(diagnostics.plugin, { name: '@local/dsh-speculative', version: '0.1.0-dev' });
  assert.deepEqual(diagnostics.runtime, { nodeVersion: 'v24.19.0', platform: 'win32', arch: 'x64', dshVersion: 'not-collected' });
  assert.deepEqual(diagnostics.features, { draftEnabled: true, prefetchEnabled: true });
  assert.deepEqual(diagnostics.stats.reuse, { entries: 1, hits: 2 });
  assert.deepEqual(diagnostics.stats.nested, { safe: 7 });
  assert.deepEqual(diagnostics.stats.items, [{ count: 1 }]);
  assert.equal(diagnostics.privacy.rawDraftsIncluded, false);
  const serialized = JSON.stringify(diagnostics);
  for (const forbidden of ['secret', 'private draft text', 'secret-session', 'C:\\\\secret']) {
    assert.equal(serialized.includes(forbidden), false, `diagnostics leaked ${forbidden}`);
  }
});

test('diagnostics defaults are stable for missing stats and generatedAt', () => {
  const diagnostics = buildDiagnostics({ stats: null, pluginVersion: 'x' });
  assert.deepEqual(diagnostics.plugin, { name: '@local/dsh-speculative', version: 'x' });
  assert.deepEqual(diagnostics.stats, {});
  assert.deepEqual(diagnostics.features, {});
  assert.equal(typeof diagnostics.generatedAt, 'string');
  assert.equal(Number.isNaN(Date.parse(diagnostics.generatedAt)), false);
});

test('diagnostics recorder keeps a bounded redacted event/error trace', () => {
  const recorder = new DiagnosticsRecorder({ maxEvents: 2, maxErrors: 1 });
  recorder.recordEvent('draft.changed', {
    text: 'private draft secret',
    sessionId: 'secret-session',
    filePath: 'C:\\secret\\draft.txt',
    revision: 4,
  });
  recorder.recordError('prefetch', { name: 'Error', code: 'E_TIMEOUT', message: 'C:\\secret\\path.txt' });
  recorder.recordAudit({ event: 'prefetch', outcome: 'error', reason: 'Error', target: 'C:\\secret\\target' });
  recorder.recordAudit({ event: 'hit', kind: 'range', tool: 'read', verifiedBy: 'fs', file: 'C:\\secret\\source.js' });
  recorder.recordEvent('second', { safe: 1 });
  recorder.recordEvent('third', { safe: 2 });
  const snapshot = recorder.snapshot();
  assert.deepEqual(snapshot.events.map((event) => event.type), ['second', 'third']);
  assert.equal(snapshot.errors.length, 1);
  assert.equal(snapshot.errors[0].type, 'audit:prefetch');
  assert.equal(snapshot.totalEvents, 4);
  assert.equal(snapshot.totalErrors, 2);
  const diagnostics = buildDiagnostics({
    stats: {},
    pluginVersion: '0.1.0-dev',
    events: snapshot.events,
    errors: snapshot.errors,
  });
  assert.equal(diagnostics.events.length, 2);
  assert.equal(diagnostics.errors.length, 1);
  const serialized = JSON.stringify(diagnostics);
  for (const forbidden of ['private draft secret', 'secret-session', 'C:\\\\secret', 'source.js']) {
    assert.equal(serialized.includes(forbidden), false, `diagnostics trace leaked ${forbidden}`);
  }
});
