import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { apply } from '../../index.js';
import { buildScenarioLibrary } from '../scenarios.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  const scenarios = buildScenarioLibrary().filter((scenario) => scenario.suite === 'B07');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-cancel-'));
  const routes = [];
  const listeners = new Map();
  let nativeReads = 0;
  try {
    await mkdir(path.join(dir, 'src'), { recursive: true });
    await writeFile(path.join(dir, 'src', 'app.js'), 'const app = 1;\nexport default app;\n', 'utf8');
    await writeFile(path.join(dir, 'README.md'), '# Fixture\n\n## Install\n\nrun it\n', 'utf8');
    const definition = {
      name: 'read', description: 'Read file', parameters: {},
      output: { schema: { type: 'object' } }, host: 'bound',
    };
    const nativeRead = async (filePath) => {
      nativeReads += 1;
      const text = await readFile(filePath, 'utf8');
      const lines = text.split(/\r?\n/).map((line, index) => ({ number: index + 1, text: line }));
      return { isError: false, value: { path: filePath, offset: 1, lines, totalLines: lines.length } };
    };
    const tools = {
      get(name) { return name === 'read' ? definition : undefined; },
      getAll() { return [definition]; },
      async execute(input) {
        const results = [];
        for (const call of input.calls) {
          results.push({ callId: call.id, result: await nativeRead(JSON.parse(call.arguments).file_path) });
        }
        return { results, additionalContexts: [], concluded: false };
      },
    };
    const ctx = {
      tools,
      get(name) {
        if (name === 'workingDirectory') return { ensure: async () => dir };
        if (name === 'agents') return { get: (id) => ({ id }) };
        if (name === 'connection') {
          return { fetch: { register(route) { routes.push(route); return () => {}; } } };
        }
        return undefined;
      },
      on(name, listener) {
        if (name !== 'tools/execute') {
          if (!listeners.has(name)) listeners.set(name, []);
          listeners.get(name).push(listener);
        }
        return () => {};
      },
      effect(fn) { fn(); return () => {}; },
    };
    apply(ctx, {
      enabled: true, draftEnabled: true, prefetchEnabled: true,
      sequenceEnabled: false, streamPrefetchEnabled: false, gitPrefetchEnabled: false, auditFile: '',
    });
    const draftRoute = routes.find((route) => route.path === '/api/speculative/draft');
    const statsRoute = routes.find((route) => route.path === '/api/speculative/stats');
    if (!draftRoute || !statsRoute) throw new Error('routes not registered');
    const getStats = async () => (await statsRoute.fetch(new Request('http://localhost/api/speculative/stats'))).json();
    const post = async (body) => draftRoute.fetch(new Request('http://localhost/api/speculative/draft', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    }));
    const rows = [];
    for (const scenario of scenarios) {
      const sessionId = `cancel-${scenario.id}`;
      const before = await getStats();
      const eligiblePrefetch = scenario.input.includes('src/app.js');
      let prefetchStoredBeforeCancel = false;
      for (const [stepIndex, step] of scenario.trace.entries()) {
        if (step.type === 'draft.changed') {
          await post({ sessionId, instanceId: 'cancel', revision: step.revision, phase: 'plain', rawPhase: 'plain', text: step.text });
        } else if (step.type === 'draft.cancelled') {
          await post({ sessionId, instanceId: 'cancel', revision: step.revision, phase: 'busy', rawPhase: null, text: '' });
        } else if (step.type === 'draft.submitted') {
          await post({ sessionId, instanceId: 'cancel', revision: step.revision, phase: 'plain', rawPhase: 'submitting', text: scenario.input });
        }
        if (stepIndex === 0 && step.type === 'draft.changed' && eligiblePrefetch) {
          const waitStart = Date.now();
          while (Date.now() - waitStart < 600) {
            const current = await getStats();
            if (
              current.prefetch.stored > before.prefetch.stored
              && current.scheduler.active === 0
              && current.scheduler.queued === 0
            ) {
              prefetchStoredBeforeCancel = true;
              break;
            }
            await sleep(4);
          }
        }
      }
      let after = await getStats();
      const started = Date.now();
      while (Date.now() - started < 500 && (after.scheduler.active > 0 || after.scheduler.queued > 0)) {
        await sleep(5);
        after = await getStats();
      }
      const aborted = after.transactions.aborted - before.transactions.aborted;
      const cacheDrops = after.reuse.staleDrops - before.reuse.staleDrops;
      rows.push({
        id: scenario.id,
        ok: aborted > 0,
        aborted,
        cacheDrops,
        eligiblePrefetch,
        prefetchStoredBeforeCancel,
        nativePrefetchReads: nativeReads,
      });
      for (const listener of listeners.get('agent/disposed') ?? []) {
        try { listener({ agent: { id: sessionId } }); } catch { /* cleanup best effort */ }
      }
    }
    const passed = rows.filter((row) => row.ok).length;
    const dropObserved = rows.filter((row) => row.cacheDrops > 0).length;
    const eligible = rows.filter((row) => row.eligiblePrefetch);
    const eligibleStored = eligible.filter((row) => row.prefetchStoredBeforeCancel).length;
    const eligibleDropped = eligible.filter((row) => row.cacheDrops > 0).length;
    const here = path.dirname(fileURLToPath(import.meta.url));
    const reportDir = path.resolve(here, '..', 'reports');
    await mkdir(reportDir, { recursive: true });
    const reportPath = path.join(reportDir, 'cancellation-inprocess.json');
    const report = {
      schemaVersion: 1,
      kind: 'cancellation-protocol-pilot',
      generatedAt: new Date().toISOString(),
      note: 'In-process trace simulation for B07 cancellation. draft.cancelled is represented as a busy draft snapshot (rawPhase null) through the public draft route. For src/app.js scenarios the runner waits for the first prefetch to be stored and scheduler-idle before sending the cancel step, so staleDrops proves eviction of an existing prefetched entry. It is not a latency pair and not live DSH evidence.',
      total: scenarios.length,
      passed,
      abortObserved: passed,
      cacheDropObserved: dropObserved,
      eligiblePrefetchScenarios: eligible.length,
      eligiblePrefetchStoredBeforeCancel: eligibleStored,
      eligibleCacheDropObserved: eligibleDropped,
      rows,
      reportPath,
    };
    await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    console.log(JSON.stringify({
      ok: true, total: report.total, passed: report.passed,
      cacheDropObserved: report.cacheDropObserved,
      eligiblePrefetchScenarios: report.eligiblePrefetchScenarios,
      eligiblePrefetchStoredBeforeCancel: report.eligiblePrefetchStoredBeforeCancel,
      eligibleCacheDropObserved: report.eligibleCacheDropObserved,
      reportPath,
    }, null, 2));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

await main();
