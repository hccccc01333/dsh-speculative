import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { evaluateReleaseEvidence } from '../tools/release-evidence.mjs';

const productChecks = Object.fromEntries(['install', 'enable', 'disable', 'uninstall', 'realDshCore', 'reuseCorrectness', 'intentChangeAdjust', 'fileChangeInvalidation', 'autoFallback', 'noExtraFees', 'boundedMemory', 'uiVerified'].map((k) => [k, true]));

test('product release gate needs lifecycle/core product evidence, not 300-scenario academic study', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-product-gate-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, 'benchmarks', 'reports'), { recursive: true });
  await mkdir(path.join(dir, 'research'), { recursive: true });
  await writeFile(path.join(dir, 'package.json'), JSON.stringify({ version: '0.9.0-dev' }), 'utf8');
  await writeFile(path.join(dir, 'benchmarks/reports/paired-inprocess.json'), JSON.stringify({ scenarios: [1, 2, 3] }), 'utf8');
  const dev = await evaluateReleaseEvidence({ root: dir });
  assert.equal(dev.ready, false);
  assert.ok(dev.missing.includes('final-version-1.2.1'));
  assert.ok(dev.missing.includes('product-install'));
  assert.ok(dev.missing.includes('product-uiVerified'));
  assert.ok(!dev.missing.includes('live-dsh-model-paired-300'), 'academic paired study must not block product release');

  await writeFile(path.join(dir, 'package.json'), JSON.stringify({ version: '1.2.1' }), 'utf8');
  await writeFile(path.join(dir, 'research/ci-evidence.json'), JSON.stringify({ conclusion: 'success', jobs: [{ name: 'Node 24 on ubuntu-latest', conclusion: 'success' }, { name: 'Node 24 on windows-latest', conclusion: 'success' }] }), 'utf8');
  await writeFile(path.join(dir, 'research/operator-approval.json'), JSON.stringify({ approved: true, publicRelease: true, readmeRestyle: true, approvedAt: '2026-12-25T00:00:00Z' }), 'utf8');
  await writeFile(path.join(dir, 'research/product-release-evidence.json'), JSON.stringify({ releaseVersion: '1.2.0', verifiedAt: '2026-12-25T00:00:00Z', checks: { ...productChecks, uninstall: false } }), 'utf8');
  const missingUninstall = await evaluateReleaseEvidence({ root: dir });
  assert.ok(missingUninstall.missing.includes('product-uninstall'));
  assert.ok(missingUninstall.missing.includes('product-evidence-version'));

  await writeFile(path.join(dir, 'research/product-release-evidence.json'), JSON.stringify({ releaseVersion: '1.2.1', verifiedAt: '2026-12-25T00:00:00Z', checks: productChecks }), 'utf8');
  const partial = await evaluateReleaseEvidence({ root: dir });
  assert.ok(partial.missing.includes('hosted-ci-green'));
  const jobs = [22, 24].flatMap(n => ['ubuntu-latest', 'windows-latest'].map(os => ({ name: `Node ${n} on ${os}`, conclusion: 'success' })));
  await writeFile(path.join(dir, 'research/ci-evidence.json'), JSON.stringify({ conclusion: 'success', jobs, headSha: 'a'.repeat(40) }), 'utf8');
  const current = await evaluateReleaseEvidence({ root: dir });
  assert.deepEqual(current.missing, ['local-test-suite', 'tested-candidate']);
  assert.equal(current.checks.find((c) => c.id === 'hosted-ci-green').ok, true);
  assert.ok(current.notes.some((n) => n.includes('optional performance research')));
});
