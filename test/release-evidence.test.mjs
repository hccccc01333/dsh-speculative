import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { evaluateReleaseEvidence, verifiedWalkthroughs } from '../tools/release-evidence.mjs';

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
  assert.ok(dev.missing.includes('final-version-6.0.0'));
  assert.ok(dev.missing.includes('product-install'));
  assert.ok(dev.missing.includes('product-uiVerified'));
  assert.ok(!dev.missing.includes('live-dsh-model-paired-300'), 'academic paired study must not block product release');

  await writeFile(path.join(dir, 'package.json'), JSON.stringify({ version: '6.0.0' }), 'utf8');
  await writeFile(path.join(dir, 'research/ci-evidence.json'), JSON.stringify({ conclusion: 'success', jobs: [{ name: 'Node 24 on ubuntu-latest', conclusion: 'success' }, { name: 'Node 24 on windows-latest', conclusion: 'success' }] }), 'utf8');
  await writeFile(path.join(dir, 'research/operator-approval.json'), JSON.stringify({ approved: true, publicRelease: true, readmeRestyle: true, approvedAt: '2026-12-25T00:00:00Z' }), 'utf8');
  await writeFile(path.join(dir, 'research/product-release-evidence.json'), JSON.stringify({ releaseVersion: '1.2.0', verifiedAt: '2026-12-25T00:00:00Z', checks: { ...productChecks, uninstall: false } }), 'utf8');
  const missingUninstall = await evaluateReleaseEvidence({ root: dir });
  assert.ok(missingUninstall.missing.includes('product-uninstall'));
  assert.ok(missingUninstall.missing.includes('product-evidence-version'));

  await writeFile(path.join(dir, 'research/product-release-evidence.json'), JSON.stringify({ releaseVersion: '6.0.0', verifiedAt: '2026-12-25T00:00:00Z', checks: productChecks }), 'utf8');
  const partial = await evaluateReleaseEvidence({ root: dir });
  assert.ok(partial.missing.includes('hosted-ci-green'));
  const jobs = [22, 24].flatMap(n => ['ubuntu-latest', 'windows-latest'].map(os => ({ name: `Node ${n} on ${os}`, conclusion: 'success' })));
  await writeFile(path.join(dir, 'research/ci-evidence.json'), JSON.stringify({ conclusion: 'success', jobs, headSha: 'a'.repeat(40) }), 'utf8');
  const current = await evaluateReleaseEvidence({ root: dir });
  assert.deepEqual(current.missing, ['local-test-suite', 'tested-candidate', 'recorded-walkthroughs']);
  assert.equal(current.checks.find((c) => c.id === 'hosted-ci-green').ok, true);
  assert.ok(current.notes.some((n) => n.includes('optional performance research')));
});

test('5.0 release requires unique clips for every mandatory scenario on the same archive',()=>{
  const ids=["01-input","02-answer","03-tools","04-context","05-table","06-team","07-resume","08-motion","09-plot","10-compare","11-edit","12-flow","13-trip","14-tasks","15-impact","16-debug","17-release","18-file","19-capability","20-relay","21-edit","22-intent","23-desk","24-arrange","25-plan","26-curve","27-revise","28-scope","29-series","30-outline","31-automation","32-plugins","33-skills","34-learn","35-evidence","36-renew","37-context","38-history","39-transfer","40-futures","41-shadow","42-audit","43-skill","44-resume","45-eco"];
  const packageSha256='a'.repeat(64);
  const chapters=ids.map((id,i)=>({id,sha256:String(i).padStart(64,'b'),passed:true,frames:97}));
  const check=items=>verifiedWalkthroughs({packageSha256,walkthroughs:{packageSha256,videoSha256:'d'.repeat(64),chapters:items}});
  assert.ok(check(chapters));
  assert.ok(!check(chapters.slice(1)));
  assert.ok(!check([...chapters.slice(1),{...chapters[0],sha256:chapters[1].sha256}]));
  assert.ok(!check([...chapters.slice(1),{...chapters[0],passed:false}]));
  assert.ok(!verifiedWalkthroughs({packageSha256:'e'.repeat(64),walkthroughs:{packageSha256,videoSha256:'d'.repeat(64),chapters}}));
});
