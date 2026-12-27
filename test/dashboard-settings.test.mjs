import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { apply } from '../index.js';

function harness(dir, routes) {
  const ctx = {
    tools: { get: () => undefined, getAll: () => [], execute: async () => ({ results: [] }) },
    get(name) {
      if (name === 'workingDirectory') return { ensure: async () => dir };
      if (name === 'agents') return { get: () => undefined };
      if (name === 'connection') return { fetch: { register(route) { routes.push(route); return () => {}; } } };
      return undefined;
    },
    on() { return () => {}; },
    effect(fn) { fn(); return () => {}; },
  };
  return ctx;
}

test('dashboard settings persist to plugin state beside the configured audit file and reload in a fresh plugin instance', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-settings-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const auditFile = path.join(dir, 'audit.jsonl');
  const routes1 = [];
  apply(harness(dir, routes1), { enabled: true, auditFile });
  const settings1 = routes1.find((route) => route.path === '/api/speculative/settings');
  assert.ok(settings1);
  const saved = await (await settings1.fetch(new Request('http://localhost/api/speculative/settings', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mode: 'conservative', backgroundConcurrency: 5, allowNetworkPrediction: true, allowExtraModelPrediction: true, localLearning: false, proactiveHints: true, ignored: true }),
  }))).json();
  assert.equal(saved.persisted, true);
  assert.deepEqual(saved.settings, { dialogueMode: 'local', mode: 'conservative', backgroundConcurrency: 5, allowNetworkPrediction: true, allowExtraModelPrediction: true, localLearning: false, proactiveHints: true });
  const onDisk = JSON.parse(await readFile(path.join(dir, 'dashboard-settings.json'), 'utf8'));
  assert.deepEqual(onDisk, saved.settings);

  const routes2 = [];
  apply(harness(dir, routes2), { enabled: true, auditFile });
  const settings2 = routes2.find((route) => route.path === '/api/speculative/settings');
  const loaded = await (await settings2.fetch(new Request('http://localhost/api/speculative/settings'))).json();
  assert.equal(loaded.persisted, true);
  assert.deepEqual(loaded.settings, saved.settings);

  await writeFile(path.join(dir, 'dashboard-settings.json'), '{bad json', 'utf8');
  const routes3 = [];
  apply(harness(dir, routes3), { enabled: true, auditFile });
  const settings3 = routes3.find((route) => route.path === '/api/speculative/settings');
  const fallback = await (await settings3.fetch(new Request('http://localhost/api/speculative/settings'))).json();
  assert.equal(fallback.persisted, false);
  assert.deepEqual(fallback.settings, { dialogueMode: 'local', mode: 'balanced', backgroundConcurrency: 2, allowNetworkPrediction: false, allowExtraModelPrediction: false, localLearning: true, proactiveHints: false });
});
