import { mkdtemp, mkdir, readFile, rm, stat as fsStat, writeFile } from 'node:fs/promises';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { apply } from '../../index.js';
import { buildScenarioLibrary } from '../scenarios.mjs';

const SUPPORTED_SUITES = new Set(['B01', 'B02', 'B03']);
const FIXTURE_LINES = Number.isInteger(Number(process.env.PAIRED_FIXTURE_LINES)) && Number(process.env.PAIRED_FIXTURE_LINES) > 0
  ? Number(process.env.PAIRED_FIXTURE_LINES)
  : 3000;
const FILES = ['src/app.js', 'src/index.ts', 'src/router.ts', 'docs/guide.md', 'package.json', 'src/config.json', 'tests/unit.test.js', 'src/utils/format.js'];
const SKIP_REASONS = {
  B04: 'MCP execution not implemented',
  B05: 'multi-step task execution not implemented',
  B06: 'mid-intent change paired execution not implemented',
  B07: 'delete/undo/cancel paired execution not implemented',
  B08: 'IME composition events unavailable in public DSH InputState',
  B09: 'write/shell permission scenarios are not executable speculative paths',
  B10: 'fault-injection harness not implemented',
};

function quantile(sorted, q) {
  if (sorted.length === 0) return NaN;
  const pos = (sorted.length - 1) * q;
  const lower = Math.floor(pos);
  const upper = Math.ceil(pos);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (pos - lower);
}

function summarize(values) {
  const sorted = [...values].filter(Number.isFinite).sort((a, b) => a - b);
  if (sorted.length === 0) return { count: 0 };
  return {
    count: sorted.length,
    meanMs: Number((sorted.reduce((sum, value) => sum + value, 0) / sorted.length).toFixed(4)),
    medianMs: Number(quantile(sorted, 0.5).toFixed(4)),
    p95Ms: Number(quantile(sorted, 0.95).toFixed(4)),
    minMs: Number(sorted[0].toFixed(4)),
    maxMs: Number(sorted[sorted.length - 1].toFixed(4)),
  };
}

async function nativeRead(absPath, args) {
  const text = await readFile(absPath, 'utf8');
  const all = text.split(/\r?\n/);
  const offset = Number.isInteger(args.offset) && args.offset >= 1 ? args.offset : 1;
  const limit = Number.isInteger(args.limit) && args.limit >= 1 ? args.limit : all.length;
  const lines = all.slice(offset - 1, offset - 1 + limit).map((line, index) => ({ number: offset + index, text: line }));
  return {
    isError: false,
    value: { path: absPath, offset, lines, totalLines: all.length },
    content: [{ type: 'text', text: lines.map((line) => `${line.number}: ${line.text}`).join('\n') }],
    meta: { path: absPath, offset, lines, totalLines: all.length },
  };
}

function readArgsFromText(input) {
  const offsetMatch = input.match(/从第\s*(\d+)\s*行/);
  const limitMatch = input.match(/前\s*(\d+)\s*行|最多\s*(\d+)\s*行/);
  const args = {};
  if (offsetMatch) args.offset = Number(offsetMatch[1]);
  if (limitMatch) args.limit = Number(limitMatch[1] ?? limitMatch[2]);
  return args;
}

function gitLimitFromText(input) {
  const recent = input.match(/(?:最近|近期|recent|latest|last)\s*(\d{1,2})\s*(?:条|次|个)?\s*(?:提交|commits?|revisions?)/i);
  const explicit = input.match(/(?:最多|first|top|last)\s*(\d{1,2})\s*(?:条|次|个)?\s*(?:提交|commits?)/i);
  const value = Number(recent?.[1] ?? explicit?.[1] ?? 20);
  return Number.isInteger(value) && value > 0 ? Math.min(value, 200) : 20;
}

async function main() {
  const scenarios = buildScenarioLibrary();
  const selected = scenarios.filter((scenario) => SUPPORTED_SUITES.has(scenario.suite));
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-paired-'));
  const wrappers = [];
  const routes = [];
  const listeners = new Map();
  const execFileAsync = promisify(execFile);
  let nativeReads = 0;
  let nativeCalls = 0;

  try {
    for (const relative of FILES) {
      const abs = path.join(dir, relative);
      await mkdir(path.dirname(abs), { recursive: true });
      const lines = Array.from({ length: FIXTURE_LINES }, (_, index) => `line ${index + 1} of ${relative} benchmark fixture`);
      await writeFile(abs, `${lines.join('\n')}\n`, 'utf8');
    }
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['config', 'user.name', 'Benchmark Fixture'], { cwd: dir });
    execFileSync('git', ['config', 'user.email', 'benchmark@example.invalid'], { cwd: dir });
    execFileSync('git', ['config', 'core.autocrlf', 'false'], { cwd: dir });
    execFileSync('git', ['add', '-A'], { cwd: dir });
    execFileSync('git', ['commit', '-q', '-m', 'benchmark fixture'], { cwd: dir });
    const definition = {
      name: 'read',
      description: 'Read a UTF-8 text file',
      parameters: {},
      output: { schema: { type: 'object' } },
      host: 'bound',
    };
    const pwshDefinition = {
      name: 'pwsh',
      description: 'Run PowerShell',
      parameters: {},
      output: { schema: { type: 'object' } },
      host: 'bound',
    };
    const nativePwsh = async (exec) => {
      const command = exec.arguments?.command ?? '';
      const match = /^git log -(\d+) --oneline$/.exec(command);
      if (!match) {
        return { isError: true, error: { message: 'unsupported fixture pwsh command' }, content: [] };
      }
      try {
        const { stdout } = await execFileAsync('git', ['-C', dir, 'log', `-${match[1]}`, '--oneline']);
        return {
          isError: false,
          value: {
            kind: 'foreground',
            cwd: dir,
            exitCode: 0,
            signal: null,
            timedOut: false,
            aborted: false,
            timeoutMs: 3000,
            stdout: { text: stdout, truncated: false },
            stderr: { text: '', truncated: false },
          },
        };
      } catch (error) {
        return { isError: true, error: { message: error.message }, content: [] };
      }
    };
    const dispatch = async (index, exec) => {
      if (index >= wrappers.length) {
        nativeCalls += 1;
        if (exec.name === 'pwsh') return nativePwsh(exec);
        nativeReads += 1;
        return nativeRead(exec.arguments.file_path, exec.arguments);
      }
      return wrappers[index](exec, () => dispatch(index + 1, exec));
    };
    const tools = {
      get(name) {
        if (name === 'read') return definition;
        if (name === 'pwsh') return pwshDefinition;
        return undefined;
      },
      getAll() {
        return [definition, pwshDefinition];
      },
      async execute(input) {
        const results = [];
        for (const call of input.calls) {
          const exec = {
            name: call.name,
            callId: call.id,
            id: call.id,
            arguments: JSON.parse(call.arguments),
            definition: call.name === 'read' ? definition : call.name === 'pwsh' ? pwshDefinition : undefined,
            host: undefined,
            agent: input.agent,
            signal: input.signal,
          };
          results.push({ callId: call.id, result: await dispatch(0, exec) });
        }
        return { results, additionalContexts: [], concluded: false };
      },
    };
    const ctx = {
      tools,
      get(name) {
        if (name === 'workingDirectory') return { ensure: async () => dir };
        if (name === 'agents') return { get: (id) => ({ id }) };
        if (name === 'fs') {
          return {
            async resolve(filePath) {
              const absolute = path.resolve(dir, filePath);
              return { targetKey: `fixture:${absolute}` };
            },
            async stat(target, signal) {
              const absolute = target.targetKey.replace(/^fixture:/, '');
              const info = await fsStat(absolute);
              return { type: info.isFile() ? 'file' : 'other', version: `${info.size}:${info.mtimeMs}` };
            },
          };
        }
        if (name === 'connection') {
          return {
            fetch: {
              register(route) {
                routes.push(route);
                return () => {};
              },
            },
          };
        }
        return undefined;
      },
      on(name, listener) {
        if (name === 'tools/execute') {
          wrappers.push(listener);
        } else {
          if (!listeners.has(name)) listeners.set(name, []);
          listeners.get(name).push(listener);
        }
        return () => {};
      },
      effect(fn) {
        fn();
        return () => {};
      },
    };
    apply(ctx, {
      enabled: true,
      draftEnabled: true,
      prefetchEnabled: true,
      sequenceEnabled: false,
      streamPrefetchEnabled: false,
      gitPrefetchEnabled: true,
      auditFile: '',
    });
    const draftRoute = routes.find((route) => route.path === '/api/speculative/draft');
    const statsRoute = routes.find((route) => route.path === '/api/speculative/stats');
    if (!draftRoute || !statsRoute) throw new Error('routes not registered');

    const rows = [];
    for (const scenario of selected) {
      const isGit = scenario.suite === 'B01';
      const relativeMatch = isGit ? null : scenario.input.match(/[\w./-]+\.(?:json|js|ts|md|txt)/);
      const relative = relativeMatch ? relativeMatch[0] : null;
      const abs = relative ? path.join(dir, relative) : null;
      const args = isGit
        ? { description: 'Show recent git commits', command: `git log -${gitLimitFromText(scenario.input)} --oneline` }
        : { file_path: abs, ...readArgsFromText(scenario.input) };
      if (!isGit && (!relative || !FILES.includes(relative))) {
        rows.push({ id: scenario.id, suite: scenario.suite, ok: false, skipped: 'path-not-in-fixture' });
        continue;
      }
      const baselineStart = performance.now();
      const baseline = isGit
        ? await nativePwsh({ name: 'pwsh', arguments: args })
        : await nativeRead(abs, args);
      const baselineMs = performance.now() - baselineStart;

      const sessionId = `bench-${scenario.id}`;
      const beforeStats = await (await statsRoute.fetch(new Request('http://localhost/api/speculative/stats'))).json();
      const storedBefore = beforeStats.prefetch.stored;
      const gitOkBefore = beforeStats.gitPrefetch?.ok ?? 0;
      const nativeBeforePrefetch = nativeCalls;
      const prefetchStart = performance.now();
      const draftResponse = await draftRoute.fetch(new Request('http://localhost/api/speculative/draft', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          sessionId,
          instanceId: 'bench',
          revision: 1,
          phase: 'plain',
          rawPhase: 'plain',
          text: scenario.input,
        }),
      }));
      let stored = false;
      let waitedStats = null;
      const waitStart = Date.now();
      while (Date.now() - waitStart < 2000) {
        waitedStats = await (await statsRoute.fetch(new Request('http://localhost/api/speculative/stats'))).json();
        const prefetchReady = isGit
          ? (waitedStats.gitPrefetch?.ok ?? 0) > gitOkBefore
          : waitedStats.prefetch.stored > storedBefore;
        if (
          prefetchReady
          && waitedStats.scheduler
          && waitedStats.scheduler.active === 0
          && waitedStats.scheduler.queued === 0
        ) {
          stored = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 3));
      }
      const prefetchMs = performance.now() - prefetchStart;
      if (!stored) {
        rows.push({ id: scenario.id, suite: scenario.suite, ok: false, skipped: 'prefetch-not-stored', status: draftResponse.status });
        continue;
      }
      const nativeBeforeFormal = nativeCalls;
      const formalStart = performance.now();
      const formal = await tools.execute({
        calls: [{ type: 'tool-call', id: `formal-${scenario.id}`, name: isGit ? 'pwsh' : 'read', arguments: JSON.stringify(args) }],
        signal: new AbortController().signal,
        agent: { id: sessionId },
      });
      const speculativeMs = performance.now() - formalStart;
      const result = formal.results[0].result;
      const ok = isGit
        ? result.isError === false && nativeCalls === nativeBeforeFormal
          && result.value?.stdout?.text === baseline.value?.stdout?.text
        : result.isError === false && nativeCalls === nativeBeforeFormal
          && JSON.stringify(result.value.lines) === JSON.stringify(baseline.value.lines);
      rows.push({
        id: scenario.id,
        suite: scenario.suite,
        ok,
        baselineMs,
        speculativeMs,
        prefetchMs,
        coldSpeculativeMs: prefetchMs + speculativeMs,
        prefetchNativeCalls: nativeBeforeFormal - nativeBeforePrefetch,
        extraNativeFormalCalls: nativeCalls - nativeBeforeFormal,
        extraNativeFormalReads: isGit ? 0 : nativeCalls - nativeBeforeFormal,
      });
      for (const listener of listeners.get('agent/disposed') ?? []) {
        try {
          listener({ agent: { id: sessionId } });
        } catch {
          // Cleanup observers must not stop the benchmark.
        }
      }
    }

    const executed = rows.filter((row) => typeof row.baselineMs === 'number');
    const successful = executed.filter((row) => row.ok);
    const deltas = successful.map((row) => row.baselineMs - row.speculativeMs);
    const speedups = successful.map((row) => row.baselineMs / row.speculativeMs);
    const coldDeltas = successful.map((row) => row.baselineMs - row.coldSpeculativeMs);
    const coldSpeedups = successful.map((row) => row.baselineMs / row.coldSpeculativeMs);
    const skipped = scenarios.filter((scenario) => !SUPPORTED_SUITES.has(scenario.suite));
    const bySuite = {};
    for (const suite of [...new Set(rows.map((row) => row.suite))]) {
      const suiteRows = rows.filter((row) => row.suite === suite && typeof row.baselineMs === 'number');
      const suiteOk = suiteRows.filter((row) => row.ok);
      bySuite[suite] = {
        executed: suiteRows.length,
        successful: suiteOk.length,
        baselineFormalMs: summarize(suiteOk.map((row) => row.baselineMs)),
        speculativeFormalMs: summarize(suiteOk.map((row) => row.speculativeMs)),
        prefetchToStoredMs: summarize(suiteOk.map((row) => row.prefetchMs)),
        speedupMedian: Number((quantile([...suiteOk].map((row) => row.baselineMs).sort((a, b) => a - b), 0.5) / quantile([...suiteOk].map((row) => row.speculativeMs).sort((a, b) => a - b), 0.5)).toFixed(4)),
      };
    }
    const report = {
      schemaVersion: 1,
      kind: 'paired-inprocess-pilot',
      generatedAt: new Date().toISOString(),
      note: 'In-process paired pilot over a real temp file/tool harness. It is not a live DSH+model experiment and does not satisfy the plan §14 release gates. Formal-call latency excludes the prefetch wait and includes only the measured formal read invocation.',
      fixtureLines: FIXTURE_LINES,
      catalogTotal: scenarios.length,
      selectedScenarios: selected.length,
      executedScenarios: executed.length,
      successfulScenarios: successful.length,
      skippedScenarios: scenarios.length - executed.length,
      skippedBySuite: Object.fromEntries(Object.entries(SKIP_REASONS)),
      metrics: {
        baselineFormalMs: summarize(successful.map((row) => row.baselineMs)),
        speculativeFormalMs: summarize(successful.map((row) => row.speculativeMs)),
        prefetchToStoredMs: summarize(successful.map((row) => row.prefetchMs)),
        deltaFormalMs: summarize(deltas),
        speedup: summarize(speedups),
        coldSpeculativeMs: summarize(successful.map((row) => row.coldSpeculativeMs)),
        coldDeltaMs: summarize(coldDeltas),
        coldSpeedup: summarize(coldSpeedups),
        coldNoOverlapSuccess: successful.filter((row) => row.baselineMs >= row.coldSpeculativeMs).length / Math.max(1, successful.length),
        taskSuccess: successful.length / Math.max(1, executed.length),
        extraNativeFormalReads: successful.reduce((sum, row) => sum + row.extraNativeFormalReads, 0),
        extraNativeFormalCalls: successful.reduce((sum, row) => sum + row.extraNativeFormalCalls, 0),
      },
      bySuite,
      rows,
    };
    const here = path.dirname(fileURLToPath(import.meta.url));
    await mkdir(path.resolve(here, '..', 'reports'), { recursive: true });
    const reportPath = path.resolve(here, '..', 'reports', 'paired-inprocess.json');
    await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    console.log(JSON.stringify({
      ok: true,
      catalogTotal: report.catalogTotal,
      executedScenarios: report.executedScenarios,
      successfulScenarios: report.successfulScenarios,
      metrics: report.metrics,
      bySuite: Object.fromEntries(Object.entries(report.bySuite).map(([suite, value]) => [suite, {
        executed: value.executed,
        successful: value.successful,
        baselineMedianMs: value.baselineFormalMs.medianMs,
        speculativeMedianMs: value.speculativeFormalMs.medianMs,
        prefetchMedianMs: value.prefetchToStoredMs.medianMs,
        speedupMedian: value.speedupMedian,
      }])),
      reportPath,
    }, null, 2));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

await main();
