import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { evaluateReleaseEvidence } from '../tools/release-evidence.mjs';

test('release gate is NO-GO for dev/synthetic and GO only with live artifacts + approval', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-release-gate-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, 'benchmarks', 'reports'), { recursive: true });
  await mkdir(path.join(dir, 'research'), { recursive: true });
  await writeFile(path.join(dir, 'package.json'), JSON.stringify({ version: '0.9.0-dev' }), 'utf8');
  await writeFile(path.join(dir, 'benchmarks/reports/paired-inprocess.json'), JSON.stringify({ scenarios: [1, 2, 3] }), 'utf8');
  const dev = await evaluateReleaseEvidence({ root: dir });
  assert.equal(dev.ready, false);
  assert.equal(dev.decision, 'NO-GO');
  for (const id of ['final-version-1.0.0', 'live-dsh-model-paired-300', 'live-browser-click-copy-download-diagnostics', 'hosted-ci-green-cross-platform', 'operator-approval-public-release-and-readme-restyle']) {
    assert.ok(dev.missing.includes(id), id);
  }
  await writeFile(path.join(dir, 'package.json'), JSON.stringify({ version: '1.0.0' }), 'utf8');
  const scenarios = Array.from({ length: 300 }, (_, index) => ({ id: `S${index + 1}` }));
  await writeFile(path.join(dir, 'benchmarks/reports/v1-live-paired.json'), JSON.stringify({
    kind: 'v1-live-paired', transport: 'live-dsh-model', synthetic: false, scenarios,
    coveredSuites: ['B01', 'B02', 'B03', 'B04', 'B05', 'B06', 'B07', 'B08', 'B09', 'B10'],
    confidenceIntervals: { primaryMedianSpeedup: [1.2, 1.6] }, success: { allTasksIdentical: true }, primaryMedianSpeedup: 1.4, tokenCost: { totalTokens: 1234 },
  }), 'utf8');
  await writeFile(path.join(dir, 'benchmarks/reports/v1-browser-verification.json'), JSON.stringify({
    kind: 'v1-browser-verification', verified: true, verifiedAt: '2026-12-25T00:00:00Z', checks: { click: true, copy: true, download: true, diagnosticsExport: true },
  }), 'utf8');
  await writeFile(path.join(dir, 'research/ci-evidence.json'), JSON.stringify({
    conclusion: 'success', jobs: [{ name: 'Node 24 on ubuntu-latest', conclusion: 'success' }, { name: 'Node 24 on windows-latest', conclusion: 'success' }],
  }), 'utf8');
  await writeFile(path.join(dir, 'research/operator-approval.json'), JSON.stringify({
    approved: true, publicRelease: true, readmeRestyle: true, approvedAt: '2026-12-25T00:00:00Z',
  }), 'utf8');
  const go = await evaluateReleaseEvidence({ root: dir });
  assert.deepEqual(go.missing.filter((id) => id !== 'local-test-suite'), []);
  assert.equal(go.checks.find((item) => item.id === 'live-dsh-model-paired-300').ok, true);
  await writeFile(path.join(dir, 'benchmarks/reports/v1-live-paired.json'), JSON.stringify({
    kind: 'v1-live-paired', transport: 'live-dsh-model', synthetic: false, scenarios: scenarios.slice(0, 299),
    coveredSuites: ['B01', 'B02', 'B03', 'B04', 'B05', 'B06', 'B07', 'B08', 'B09', 'B10'],
    confidenceIntervals: { primaryStandard: [1.2, 1.6] }, success: { allTasksIdentical: true }, primaryMedianSpeedup: 1.4, tokenCost: {},
  }), 'utf8');
  assert.ok((await evaluateReleaseEvidence({ root: dir })).missing.includes('live-dsh-model-paired-300'));
});
