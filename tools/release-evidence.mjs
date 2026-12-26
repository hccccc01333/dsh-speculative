#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const readJson = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };
const REQUIRED_PRODUCT_CHECKS = [
  'install', 'enable', 'disable', 'uninstall', 'realDshCore', 'reuseCorrectness', 'intentChangeAdjust',
  'fileChangeInvalidation', 'autoFallback', 'noExtraFees', 'boundedMemory', 'uiVerified',
];
const MATRIX = [22, 24].flatMap(node => ['ubuntu-latest', 'windows-latest'].map(os => `Node ${node} on ${os}`));

// The report commit may follow the tested commit. Compare the actual code
// and workflow, allowing only the generated evidence records to differ.
function matchesCandidate(root, sha) {
  if (!/^[a-f0-9]{40}$/.test(sha ?? '')) return false;
  const scope = ['.', ':!research/ci-evidence.json', ':!research/product-release-evidence.json', ':!research/release-evidence.json'];
  const git = args => spawnSync('git', args, { cwd: root, encoding: 'utf8', timeout: 15000 });
  const extra = git(['ls-files', '--others', '--exclude-standard', '--', ...scope]);
  return extra.status === 0 && !extra.stdout.trim() && git(['diff', '--quiet', sha, '--', ...scope]).status === 0;
}

/**
 * Product-first V1.0 gate. 300-scenario paired experiments and statistical
 * significance are optional research, not release blockers. Required: installable
 * lifecycle, real DSH core behavior, correctness/invalidations/fallback, cost and
 * memory bounds, usable UI, green tests/CI and recorded operator approval.
 */
export async function evaluateReleaseEvidence({ root = process.cwd(), runTests = false } = {}) {
  const pkg = readJson(path.join(root, 'package.json')) ?? {};
  const checks = [], missing = [];
  const add = (id, ok, detail) => { checks.push({ id, ok: Boolean(ok), detail }); if (!ok) missing.push(id); };

  add('final-version-1.3.1', pkg.version === '1.3.1', `version=${pkg.version}`);
  if (runTests) {
    // Bound simultaneous test processes on workstations. The default CI suite
    // still exercises Node's normal parallelism and all files run in both.
    const r = spawnSync(process.execPath, ['--test', '--test-concurrency=4', '--test-reporter=spec', 'test/*.test.mjs'],
      { cwd: root, encoding: 'utf8', timeout: 180000, maxBuffer: 8 * 1024 * 1024, windowsHide: true });
    const out = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
    const pass = Number((out.match(/ℹ pass (\d+)/) ?? [])[1] ?? 0);
    const fail = Number((out.match(/ℹ fail (\d+)/) ?? [])[1] ?? 1);
    const tests = Number(out.match(/ℹ tests (\d+)/)?.[1] ?? 0);
    const green = r.status === 0 && tests === pass && pass > 0 && fail === 0;
    if (!green) {
      // Keep the full diagnostic output local. The published report only
      // contains test counts and relative source locations.
      console.error(r.error?.message ?? `Test runner exited with ${r.status ?? r.signal}`, out);
    }
    const failedAt = [...out.matchAll(/test at (test[\\/][\w.-]+\.test\.mjs:\d+:\d+)/g)].map(m => m[1]);
    add('local-test-suite', green, [`tests=${tests} pass=${pass} fail=${fail}`, ...failedAt].join(' '));
  } else add('local-test-suite', false, 'not run in library mode');

  const ci = readJson(path.join(root, 'research/ci-evidence.json'));
  add('hosted-ci-green', ci?.conclusion === 'success' && Array.isArray(ci.jobs) && MATRIX.every(name => ci.jobs.some(j => j.name === name && j.conclusion === 'success')) && ci.jobs.every(j => j.conclusion === 'success'),
    `conclusion=${ci?.conclusion ?? 'none'}`);

  const productF = path.join(root, 'research/product-release-evidence.json');
  const product = readJson(productF);
  add('tested-candidate', Boolean(ci?.headSha) && ci.headSha === product?.testedCommit && matchesCandidate(root, ci.headSha),
    `ci=${ci?.headSha ?? 'none'} product=${product?.testedCommit ?? 'none'}`);
  add('product-evidence-version', product?.releaseVersion === pkg.version,
    `evidence=${product?.releaseVersion ?? 'none'} package=${pkg.version}`);
  for (const key of REQUIRED_PRODUCT_CHECKS) {
    add(`product-${key}`, product?.checks?.[key] === true, `file=${existsSync(productF) ? 'present' : 'missing'} value=${String(product?.checks?.[key])}`);
  }
  add('product-evidence-fresh', Boolean(product?.verifiedAt), `verifiedAt=${product?.verifiedAt ?? 'none'}`);

  const approvalF = path.join(root, 'research/operator-approval.json');
  const approval = readJson(approvalF);
  add('operator-approval-public-release-and-readme-restyle', approval?.approved === true && approval.publicRelease === true && approval.readmeRestyle === true
    && typeof approval.approvedAt === 'string', `file=${existsSync(approvalF) ? 'present' : 'missing'}`);

  const notes = ['300-scenario live paired study and statistical significance are optional performance research and not release blockers.'];
  const study = readJson(path.join(root, 'benchmarks/reports/v1-live-paired.json'));
  if (study) notes.push('Found optional 300-scenario live paired study report.');
  const pilot = readJson(path.join(root, 'benchmarks/reports/v1-sdk-paired-pilot-b01.json'));
  if (pilot) notes.push('SDK/live pilots remain useful engineering evidence; no statistical significance requirement.');
  const ready = missing.length === 0;
  return { schemaVersion: 2, kind: 'v1-product-release-evidence-gate', generatedAt: new Date().toISOString(), packageVersion: pkg.version ?? null,
    ready, decision: ready ? 'GO' : 'NO-GO', missing, checks, notes };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report = await evaluateReleaseEvidence({ root: process.cwd(), runTests: true });
  const out = path.join(process.cwd(), 'research/release-evidence.json');
  writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({ decision: report.decision, version: report.packageVersion, missing: report.missing, report: 'research/release-evidence.json', checks: report.checks }, null, 2));
  process.exitCode = report.ready ? 0 : 1;
}
