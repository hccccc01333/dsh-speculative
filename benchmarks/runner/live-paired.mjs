import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { buildScenarioLibrary } from '../scenarios.mjs';

const DSH_BIN = process.env.DSH_CLI_BIN || 'D:/deepseekharness/resources/app/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js';
const ROOT = process.cwd();
const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 && args[i + 1] ? args[i + 1] : fallback; };
const flag = (name) => args.includes(`--${name}`);
const profile = opt('profile', 'speclive');
const treatment = path.resolve(opt('treatment', 'benchmarks/live/speclive.patch.yml'));
const baseline = path.resolve(opt('baseline', 'benchmarks/live/speclive-baseline.patch.yml'));
const limit = Math.max(1, Math.min(300, Number(opt('limit', '300')) || 300));
const timeoutMs = Math.max(10000, Number(opt('timeout-ms', '180000')) || 180000);
const maxTokens = Math.max(0, Number(opt('max-tokens', '400000')) || 400000);
const maxToolCalls = Math.max(1, Number(opt('max-tool-calls', '20')) || 20);
const inputPrice = Math.max(0, Number(opt('input-price', '0')) || 0);
const outputPrice = Math.max(0, Number(opt('output-price', '0')) || 0);
const reportPath = path.resolve(opt('report', 'benchmarks/reports/v1-live-paired.json'));
const suiteFilter = opt('suites', '').split(',').map((s) => s.trim()).filter(Boolean);
const idFilter = opt('ids', '').split(',').map((s) => s.trim()).filter(Boolean);
const promptSuffix = opt('prompt-suffix', '');
let scenarios = buildScenarioLibrary().filter((s) => (suiteFilter.length === 0 || suiteFilter.includes(s.suite)) && (idFilter.length === 0 || idFilter.includes(s.id))).slice(0, limit);

function median(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
}
function seedRng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function bootstrapMedianCI(values, seed = 20261225) {
  if (values.length === 0) return null;
  const rng = seedRng(seed), samples = [];
  for (let i = 0; i < 1000; i += 1) { const pick = []; for (let j = 0; j < values.length; j += 1) pick.push(values[Math.floor(rng() * values.length)]); samples.push(median(pick)); }
  samples.sort((a, b) => a - b);
  return [samples[Math.floor(samples.length * 0.025)], samples[Math.floor(samples.length * 0.975)]];
}

function runArm(patchPath, input) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, [DSH_BIN, '--profile', profile, '--patch', patchPath, '--approval-policy', 'never', '--json', input], { cwd: ROOT, windowsHide: true });
    let buffer = '', stderr = '', timedOut = false, budgetExceeded = false;
    const events = [];
    const usage = { inputTokens: 0, outputTokens: 0, totalTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
    let final = null, textParts = [], toolCalls = [], toolResults = 0, error = null;
    const consumeLine = (line) => {
      if (!line.trim()) return;
      let ev;
      try { ev = JSON.parse(line); } catch { return; }
      events.push(ev);
      if (ev.type === 'status' && ev.phase === 'step_end' && ev.usage) {
        for (const key of Object.keys(usage)) usage[key] += Number(ev.usage[key]) || 0;
        if (maxTokens > 0 && usage.totalTokens > maxTokens && !budgetExceeded) {
          budgetExceeded = true;
          error = { message: `token budget exceeded: ${usage.totalTokens} > ${maxTokens}` };
          try { child.kill(); } catch { /* already gone */ }
        }
      }
      if (ev.type === 'final') final = ev;
      if (ev.type === 'text' && typeof ev.text === 'string') textParts.push(ev.text);
      if (ev.type === 'tool_call') {
        toolCalls.push({ name: ev.tool ?? ev.name ?? ev.toolName ?? null });
        if (toolCalls.length > maxToolCalls && !budgetExceeded) {
          budgetExceeded = true;
          error = { message: `tool-call budget exceeded: ${toolCalls.length} > ${maxToolCalls}` };
          try { child.kill(); } catch { /* already gone */ }
        }
      }
      if (ev.type === 'tool_result') toolResults += 1;
      if (ev.type === 'error') error = { message: String(ev.message ?? ev.code ?? 'error').slice(0, 300) };
    };
    const timer = setTimeout(() => { timedOut = true; try { child.kill(); } catch {} }, timeoutMs);
    child.stdout.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        consumeLine(line);
      }
    });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.on('close', (code) => {
      clearTimeout(timer);
      const wallMs = Date.now() - started;
      if (buffer.trim()) consumeLine(buffer);
      const costUsd = (usage.inputTokens * inputPrice + usage.outputTokens * outputPrice) / 1_000_000;
      resolve({ wallMs, exitCode: code, timedOut, budgetExceeded, costUsd, completed: code === 0 && !budgetExceeded && final?.reason?.kind === 'completed', finalText: final?.text ?? textParts.join(''), usage, toolCalls, toolResults, error, eventCount: events.length, stderrTail: stderr.slice(-500) });
    });
    child.on('error', (err) => { clearTimeout(timer); resolve({ wallMs: Date.now() - started, exitCode: null, timedOut, budgetExceeded, costUsd: 0, completed: false, finalText: '', usage, toolCalls: [], toolResults: 0, error: { message: String(err.message ?? err).slice(0, 300) }, eventCount: events.length, stderrTail: '' }); });
  });
}

let existing = null;
try { existing = JSON.parse(readFileSync(reportPath, 'utf8')); } catch { existing = null; }
const done = new Map();
if (existing && existing.runConfig?.treatment === treatment && existing.runConfig?.baseline === baseline && existing.runConfig?.profile === profile && existing.runConfig?.suffix === promptSuffix) {
  for (const row of existing.scenarios ?? []) done.set(row.id, row);
}
const scenariosOut = [...done.values()];
for (const scenario of scenarios) {
  if (done.has(scenario.id)) continue;
  const prompt = `${scenario.input}${promptSuffix}`;
  // Alternate arm order by stable index to reduce order bias.
  const order = scenariosOut.length % 2 === 0 ? ['treatment', 'baseline'] : ['baseline', 'treatment'];
  const results = {};
  for (const arm of order) {
    const patch = arm === 'treatment' ? treatment : baseline;
    results[arm] = await runArm(patch, prompt);
    console.log(JSON.stringify({ event: 'live-run', id: scenario.id, arm, wallMs: results[arm].wallMs, completed: results[arm].completed, tokens: results[arm].usage.totalTokens, tools: results[arm].toolCalls.length }));
  }
  const row = { id: scenario.id, suite: scenario.suite, input: scenario.input, order, treatment: results.treatment, baseline: results.baseline,
    identicalFinal: results.treatment.completed && results.baseline.completed && results.treatment.finalText === results.baseline.finalText,
    speedupBaselineOverTreatment: results.baseline.wallMs / Math.max(1, results.treatment.wallMs) };
  scenariosOut.push(row); done.set(scenario.id, row);
  const interim = buildReport(scenariosOut);
  mkdirSync(path.dirname(reportPath), { recursive: true });
  writeFileSync(reportPath, `${JSON.stringify(interim, null, 2)}\n`, 'utf8');
}

function buildReport(rows) {
  const treatmentRows = rows.filter((r) => r.treatment.completed), baselineRows = rows.filter((r) => r.baseline.completed);
  const speedups = rows.map((r) => r.speedupBaselineOverTreatment).filter((v) => Number.isFinite(v));
  const tMs = rows.map((r) => r.treatment.wallMs), bMs = rows.map((r) => r.baseline.wallMs);
  const sumUsage = (arm) => rows.reduce((acc, r) => { for (const k of ['inputTokens', 'outputTokens', 'totalTokens', 'cacheReadTokens', 'cacheWriteTokens']) acc[k] += Number(r[arm].usage?.[k]) || 0; acc.costUsd += Number(r[arm].costUsd) || 0; return acc; }, { inputTokens: 0, outputTokens: 0, totalTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 });
  const suites = [...new Set(rows.map((r) => r.suite))].sort();
  const coveredSuites = suites;
  return {
    schemaVersion: 1, kind: 'v1-live-paired', transport: 'live-dsh-model', synthetic: false,
    generatedAt: new Date().toISOString(), generator: 'benchmarks/runner/live-paired.mjs',
    runConfig: { profile, treatment, baseline, timeoutMs, maxTokens, maxToolCalls, inputPricePerMillion: inputPrice, outputPricePerMillion: outputPrice, suffix: promptSuffix, dshCli: DSH_BIN },
    coverage: { scenariosRun: rows.length, distinctScenarios: new Set(rows.map((r) => r.id)).size, coveredSuites, totalTarget: 300 },
    success: {
      treatmentCompleted: treatmentRows.length, baselineCompleted: baselineRows.length, total: rows.length,
      allCompleted: rows.length > 0 && treatmentRows.length === rows.length && baselineRows.length === rows.length,
      allTasksIdentical: rows.length > 0 && rows.every((r) => r.treatment.completed && r.baseline.completed && r.identicalFinal),
      identicalCount: rows.filter((r) => r.identicalFinal).length,
    },
    latency: {
      treatmentMedianMs: median(tMs), baselineMedianMs: median(bMs), treatmentP95Ms: percentile(tMs, 95), baselineP95Ms: percentile(bMs, 95),
      pairedSpeedupMedian: median(speedups), pairedSpeedupCI95: bootstrapMedianCI(speedups),
    },
    primaryMedianSpeedup: median(speedups) ?? 0,
    confidenceIntervals: { pairedSpeedupMedian: bootstrapMedianCI(speedups) },
    tokenCost: { treatment: sumUsage('treatment'), baseline: sumUsage('baseline'), pricing: `provider prices optional CLI flags input-price=${inputPrice} output-price=${outputPrice} USD per million; token counts always actual reported usage, costUsd=0 when prices unset` },
    scenarios: rows,
    note: 'Live one-shot DSH headless runs with real configured model; wall time includes process startup. Baseline disables dsh-speculative. No synthetic timing.',
  };
}

const finalReport = buildReport(scenariosOut);
mkdirSync(path.dirname(reportPath), { recursive: true });
writeFileSync(reportPath, `${JSON.stringify(finalReport, null, 2)}\n`, 'utf8');
console.log(JSON.stringify({ report: reportPath, scenarios: scenariosOut.length, success: finalReport.success, latency: finalReport.latency, tokenCost: finalReport.tokenCost }, null, 2));
