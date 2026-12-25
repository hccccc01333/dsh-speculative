import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const SUITES = ['B01', 'B02', 'B03', 'B04', 'B05', 'B06', 'B07', 'B08', 'B09', 'B10'];
const readJson = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };
export async function evaluateReleaseEvidence({ root = process.cwd(), runTests = false } = {}) {
  const pkg = readJson(path.join(root, 'package.json')) ?? {};
  const checks = [], missing = [];
  const add = (id, ok, detail) => { checks.push({ id, ok: Boolean(ok), detail }); if (!ok) missing.push(id); };
  add('final-version-1.0.0', pkg.version === '1.0.0', `version=${pkg.version}`);
  if (runTests) {
    const r = spawnSync(process.execPath, ['--test', 'test/*.test.mjs'], { cwd: root, encoding: 'utf8', timeout: 180000 });
    const out = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
    const pass = Number((out.match(/ℹ pass (\d+)/) ?? [])[1] ?? 0);
    const fail = Number((out.match(/ℹ fail (\d+)/) ?? [])[1] ?? 1);
    add('local-test-suite', r.status === 0 && pass > 0 && fail === 0, `pass=${pass} fail=${fail}`);
  } else add('local-test-suite', false, 'not run in library mode');
  const liveF = path.join(root, 'benchmarks/reports/v1-live-paired.json'), live = readJson(liveF);
  const ids = new Set(Array.isArray(live?.scenarios) ? live.scenarios.map((x) => x?.id ?? x?.scenarioId).filter(Boolean) : []);
  const suites = new Set(Array.isArray(live?.coveredSuites) ? live.coveredSuites : []);
  add('live-dsh-model-paired-300', Boolean(live) && live.kind === 'v1-live-paired' && live.transport === 'live-dsh-model' && live.synthetic !== true
    && ids.size >= 300 && SUITES.every((s) => suites.has(s)) && live.confidenceIntervals && Object.keys(live.confidenceIntervals).length > 0
    && live.success?.allTasksIdentical === true && typeof live.primaryMedianSpeedup === 'number' && live.tokenCost && typeof live.tokenCost === 'object',
    `file=${existsSync(liveF) ? 'present' : 'missing'} distinctScenarios=${ids.size} suites=${[...suites].join(',') || 'none'}`);
  const browserF = path.join(root, 'benchmarks/reports/v1-browser-verification.json'), browser = readJson(browserF);
  add('live-browser-click-copy-download-diagnostics', Boolean(browser) && browser.kind === 'v1-browser-verification' && browser.verified === true
    && browser.checks?.click === true && browser.checks?.copy === true && browser.checks?.download === true && browser.checks?.diagnosticsExport === true
    && typeof browser.verifiedAt === 'string', `file=${existsSync(browserF) ? 'present' : 'missing'}`);
  const ci = readJson(path.join(root, 'research/ci-evidence.json'));
  add('hosted-ci-green-cross-platform', ci?.conclusion === 'success' && Array.isArray(ci.jobs) && ci.jobs.length >= 2 && ci.jobs.every((j) => j.conclusion === 'success')
    && ci.jobs.some((j) => /ubuntu/i.test(j.name ?? '')) && ci.jobs.some((j) => /windows/i.test(j.name ?? '')), `conclusion=${ci?.conclusion ?? 'none'}`);
  const approvalF = path.join(root, 'research/operator-approval.json'), approval = readJson(approvalF);
  add('operator-approval-public-release-and-readme-restyle', approval?.approved === true && approval.publicRelease === true && approval.readmeRestyle === true
    && typeof approval.approvedAt === 'string', `file=${existsSync(approvalF) ? 'present' : 'missing'}`);
  const notes = ['Dev versions, in-process fixtures, synthetic rewards and self-attestation never pass the V1.0 gate.'];
  if (existsSync(path.join(root, 'benchmarks/reports/paired-inprocess.json'))) notes.push('paired-inprocess.json is fixture/in-process evidence only; not live evidence.');
  if (existsSync(path.join(root, 'benchmarks/reports/adaptive-longrun.json'))) notes.push('adaptive-longrun.json is synthetic reward evaluation; not live evidence.');
  const ready = missing.length === 0;
  return { schemaVersion: 1, kind: 'v1-release-evidence-gate', generatedAt: new Date().toISOString(), packageVersion: pkg.version ?? null,
    ready, decision: ready ? 'GO' : 'NO-GO', missing, checks, notes };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report = await evaluateReleaseEvidence({ root: process.cwd(), runTests: true });
  const out = path.join(process.cwd(), 'research/release-evidence.json');
  writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({ decision: report.decision, version: report.packageVersion, missing: report.missing, report: 'research/release-evidence.json', checks: report.checks }, null, 2));
  process.exitCode = report.ready ? 0 : 1;
}
