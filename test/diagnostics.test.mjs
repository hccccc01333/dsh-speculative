import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDiagnostics } from '../src/diagnostics.ts';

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
