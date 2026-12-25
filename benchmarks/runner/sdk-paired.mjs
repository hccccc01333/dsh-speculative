import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { buildScenarioLibrary } from '../scenarios.mjs';

const DSH_BIN = process.env.DSH_CLI_BIN || 'D:/deepseekharness/resources/app/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js';
const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 && args[i + 1] ? args[i + 1] : fallback; };
const profile = opt('profile', 'specsdk');
const treatmentPatch = path.resolve(opt('treatment', 'benchmarks/live/specsdk.patch.yml'));
const baselinePatch = path.resolve(opt('baseline', 'benchmarks/live/specsdk-baseline.patch.yml'));
const reportPath = path.resolve(opt('report', 'benchmarks/reports/v1-sdk-paired.json'));
const limit = Math.max(1, Math.min(300, Number(opt('limit', '300')) || 300));
const suiteFilter = opt('suites', '').split(',').map((s) => s.trim()).filter(Boolean);
const idFilter = opt('ids', '').split(',').map((s) => s.trim()).filter(Boolean);
const timeoutMs = Math.max(10000, Number(opt('timeout-ms', '120000')) || 120000);
const maxTotalTokens = Math.max(10000, Number(opt('max-total-tokens', '400000')) || 400000);
const maxOutputTokens = Math.max(64, Number(opt('max-output-tokens', '4096')) || 4096);
const suffix = opt('prompt-suffix', '');
const provider = 'opendesign-go';
const model = 'deepseek-v4.1-flash-eco-1214';
const scenarios = buildScenarioLibrary().filter((s) => (suiteFilter.length === 0 || suiteFilter.includes(s.suite)) && (idFilter.length === 0 || idFilter.includes(s.id))).slice(0, limit);
const usageKeys = ['inputTokens', 'outputTokens', 'totalTokens', 'cacheReadTokens', 'cacheWriteTokens'];
const emptyUsage = () => ({ inputTokens: 0, outputTokens: 0, totalTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 });
function median(values) { if (!values.length) return null; const s = [...values].sort((a, b) => a - b), m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }
function quantile(values, p) { if (!values.length) return null; const s = [...values].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]; }
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function bootstrapCI(values, seed = 20261225) { if (!values.length) return null; const r = rng(seed), out = []; for (let i = 0; i < 1000; i += 1) { const pick = []; for (let j = 0; j < values.length; j += 1) pick.push(values[Math.floor(r() * values.length)]); out.push(median(pick)); } out.sort((a, b) => a - b); return [out[Math.floor(out.length * 0.025)], out[Math.floor(out.length * 0.975)]]; }

class SdkRuntime {
  constructor(label, patch) { this.label = label; this.patch = patch; this.child = null; this.buffer = ''; this.nextId = 1; this.pending = new Map(); this.current = null; this.initMs = null; this.stderr = ''; }
  async start() {
    const started = Date.now();
    this.child = spawn(process.execPath, [DSH_BIN, '--profile', profile, '--patch', this.patch], { cwd: process.cwd(), windowsHide: true });
    this.child.stderr.on('data', (d) => { this.stderr = (this.stderr + d.toString()).slice(-2000); });
    this.child.stdout.on('data', (d) => this.#onData(d));
    this.child.on('close', (code) => { const e = new Error(`sdk runtime closed code=${code}`); for (const p of this.pending.values()) p.reject(e); this.pending.clear(); if (this.current) { this.current.reject(e); this.current = null; } });
    this.child.on('error', (e) => { if (this.current) { this.current.reject(e); this.current = null; } });
    const init = await this.request('initialize', { cwd: process.cwd(), provider, model, reasoningEffort: 'low', maxTokens: maxOutputTokens });
    this.initMs = Date.now() - started;
    return init;
  }
  #onData(chunk) {
    this.buffer += chunk.toString('utf8');
    let i;
    while ((i = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, i); this.buffer = this.buffer.slice(i + 1);
      if (!line.trim()) continue;
      let msg; try { msg = JSON.parse(line); } catch { continue; }
      if (msg.id && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id); this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(JSON.stringify(msg.error))); else p.resolve(msg.result);
      } else if (msg.method) this.#notification(msg);
    }
  }
  request(method, params) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try { this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); } catch (e) { this.pending.delete(id); reject(e); }
    });
  }
  #notification(msg) {
    const cur = this.current;
    if (!cur || !msg.params || msg.params.sessionId !== cur.sessionId) return;
    if (msg.method === 'session.event') {
      const ev = msg.params.event;
      if (ev?.type === 'assistant/message') {
        const data = ev.data ?? {};
        for (const block of data.message?.content ?? []) if (block?.type === 'text' && typeof block.text === 'string') cur.textParts.push(block.text);
        const u = data.usage;
        if (u) {
          for (const k of usageKeys) cur.usage[k] += Number(u[k]) || 0;
          if (cur.usage.totalTokens > maxTotalTokens) { cur.usageExceeded = true; cur.fail(`token budget exceeded: ${cur.usage.totalTokens} > ${maxTotalTokens}`, { usageExceeded: true }); this.child?.kill(); }
        }
      }
      if (ev?.type === 'tool/call') cur.toolNames.push(ev.data?.name ?? null);
      if (ev?.type === 'tool/result') cur.toolResults += 1;
      if (ev?.type === 'turn/end') cur.turnReason = ev.data?.reason ?? null;
    } else if (msg.method === 'session.status') {
      if (msg.params.status === 'running') cur.sawRunning = true;
      if (cur.sawRunning && msg.params.status === 'idle') cur.finish?.(null);
    }
  }
  async query(text) {
    const sessionId = `sdk-live-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const started = Date.now();
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { cur.fail('query timeout', { timedOut: true }); this.child?.kill(); }, timeoutMs);
      const cur = {
        sessionId, started, textParts: [], usage: emptyUsage(), toolNames: [], toolResults: 0, sawRunning: false, turnReason: null, usageExceeded: false, timedOut: false,
        reject: (e) => { clearTimeout(timer); if (this.current === cur) this.current = null; reject(e); },
        fail: (message, extra = {}) => { const e = new Error(message); e.row = { wallMs: Date.now() - started, completed: false, turnReason: cur.turnReason, finalText: cur.textParts.join(''), usage: { ...cur.usage }, toolNames: [...cur.toolNames], toolResults: cur.toolResults, timedOut: false, usageExceeded: false, ...extra, error: { message } }; cur.reject(e); },
        finish: null,
      };
      cur.finish = (err) => {
        clearTimeout(timer);
        if (this.current === cur) this.current = null;
        const wallMs = Date.now() - started;
        if (err) { cur.timedOut = /timeout/i.test(String(err.message)); reject(err); return; }
        resolve({ wallMs, completed: cur.turnReason?.kind === 'completed' || cur.turnReason == null,
          turnReason: cur.turnReason, finalText: cur.textParts.join(''), usage: cur.usage, toolNames: cur.toolNames, toolResults: cur.toolResults,
          usageExceeded: cur.usageExceeded, timedOut: cur.timedOut });
      };
      this.current = cur;
      this.request('session/query', { sessionId, contentBlocks: [{ type: 'text', text }] }).catch((e) => cur.reject(e));
    });
  }
  async stop() {
    try { await Promise.race([this.request('shutdown', {}), new Promise((r) => setTimeout(r, 2000))]); } catch { /* ignore */ }
    try { this.child?.stdin.end(); this.child?.kill(); } catch { /* ignore */ }
  }
}

function failedRow(error) { return { wallMs: 0, completed: false, turnReason: null, finalText: '', usage: emptyUsage(), toolNames: [], toolResults: 0, usageExceeded: /token budget/.test(String(error.message)), timedOut: /timeout/.test(String(error.message)), error: { message: String(error.message).slice(0, 300) } }; }
const runtimes = { treatment: null, baseline: null };
async function ensureRuntime(arm) {
  if (runtimes[arm]) return runtimes[arm];
  const rt = new SdkRuntime(arm, arm === 'treatment' ? treatmentPatch : baselinePatch);
  await rt.start();
  runtimes[arm] = rt;
  return rt;
}
async function runArm(arm, text) {
  let rt;
  try { rt = await ensureRuntime(arm); } catch (e) { runtimes[arm] = null; return failedRow(e); }
  try {
    const row = await rt.query(text);
    row.initMs = rt.initMs;
    return row;
  } catch (e) {
    runtimes[arm] = null;
    try { rt.child?.kill(); } catch { /* ignore */ }
    if (e.row) { e.row.initMs = rt.initMs; return e.row; }
    const row = failedRow(e); row.initMs = rt.initMs;
    return row;
  }
}

let existing = null;
try { existing = JSON.parse(readFileSync(reportPath, 'utf8')); } catch { /* none */ }
const done = new Map();
if (existing?.runConfig?.treatment === treatmentPatch && existing?.runConfig?.baseline === baselinePatch && existing?.runConfig?.profile === profile && existing?.runConfig?.suffix === suffix && existing?.runConfig?.maxTotalTokens === maxTotalTokens) {
  for (const row of existing.scenarios ?? []) done.set(row.id, row);
}
const rows = [...done.values()];
function buildReport(list) {
  const tMs = list.filter((r) => r.treatment.completed).map((r) => r.treatment.wallMs);
  const bMs = list.filter((r) => r.baseline.completed).map((r) => r.baseline.wallMs);
  const speedups = list.filter((r) => r.treatment.completed && r.baseline.completed).map((r) => r.baseline.wallMs / Math.max(1, r.treatment.wallMs));
  const sumUsage = (arm) => list.reduce((acc, r) => { for (const k of usageKeys) acc[k] += Number(r[arm].usage?.[k]) || 0; return acc; }, emptyUsage());
  const suites = [...new Set(list.map((r) => r.suite))].sort();
  return {
    schemaVersion: 1, kind: 'v1-live-paired', transport: 'live-dsh-model', harness: 'sdk-stdio-persistent', synthetic: false,
    generatedAt: new Date().toISOString(), generator: 'benchmarks/runner/sdk-paired.mjs',
    runConfig: { profile, treatment: treatmentPatch, baseline: baselinePatch, timeoutMs, maxTotalTokens, maxOutputTokens, suffix, provider, model },
    coverage: { scenariosRun: list.length, distinctScenarios: new Set(list.map((r) => r.id)).size, coveredSuites: suites, totalTarget: 300 },
    success: {
      treatmentCompleted: list.filter((r) => r.treatment.completed).length, baselineCompleted: list.filter((r) => r.baseline.completed).length, total: list.length,
      allCompleted: list.length > 0 && list.every((r) => r.treatment.completed && r.baseline.completed),
      allTasksIdentical: list.length > 0 && list.every((r) => r.treatment.completed && r.baseline.completed && r.treatment.finalText === r.baseline.finalText),
      identicalCount: list.filter((r) => r.treatment.completed && r.baseline.completed && r.treatment.finalText === r.baseline.finalText).length,
    },
    latency: { treatmentMedianMs: median(tMs), baselineMedianMs: median(bMs), treatmentP95Ms: quantile(tMs, 95), baselineP95Ms: quantile(bMs, 95), pairedSpeedupMedian: median(speedups), pairedSpeedupCI95: bootstrapCI(speedups) },
    primaryMedianSpeedup: median(speedups) ?? 0,
    confidenceIntervals: { pairedSpeedupMedian: bootstrapCI(speedups) },
    tokenCost: { treatment: sumUsage('treatment'), baseline: sumUsage('baseline'), pricing: 'actual reported usage tokens; USD prices not configured in SDK events' },
    scenarios: list,
    note: 'Real persistent DSH SDK stdio runtimes with real configured model; query elapsed excludes one-time initialize. Baseline disables dsh-speculative. Assistant outputs are nondeterministic prose.',
  };
}

for (const scenario of scenarios) {
  if (done.has(scenario.id)) continue;
  const prompt = `${scenario.input}${suffix}`;
  const order = rows.length % 2 === 0 ? ['treatment', 'baseline'] : ['baseline', 'treatment'];
  const result = {};
  for (const arm of order) result[arm] = await runArm(arm, prompt);
  const row = { id: scenario.id, suite: scenario.suite, input: scenario.input, order, treatment: result.treatment, baseline: result.baseline };
  rows.push(row); done.set(scenario.id, row);
  const report = buildReport(rows); mkdirSync(path.dirname(reportPath), { recursive: true }); writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({ event: 'sdk-live-run', id: scenario.id, treatment: { ms: result.treatment.wallMs, ok: result.treatment.completed, tools: result.treatment.toolNames.length, tokens: result.treatment.usage.totalTokens }, baseline: { ms: result.baseline.wallMs, ok: result.baseline.completed, tools: result.baseline.toolNames.length, tokens: result.baseline.usage.totalTokens } }));
}
for (const arm of ['treatment', 'baseline']) await runtimes[arm]?.stop();
const finalReport = buildReport(rows);
mkdirSync(path.dirname(reportPath), { recursive: true }); writeFileSync(reportPath, `${JSON.stringify(finalReport, null, 2)}\n`, 'utf8');
console.log(JSON.stringify({ report: reportPath, scenarios: rows.length, success: finalReport.success, latency: finalReport.latency, tokenCost: finalReport.tokenCost }, null, 2));
