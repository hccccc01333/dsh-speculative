import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { apply } from '../index.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('V0.4 demo: unsent draft prefetches a read through the scheduler; formal read reuses it without a native call', async () => {
  const file = fileURLToPath(new URL('./fixtures/demo.txt', import.meta.url));
  const dir = path.dirname(file);
  let workspaceVersion = 'demo-v1';

  const definition = {
    name: 'read',
    description: 'Read a UTF-8 text file',
    parameters: {
      file_path: { type: 'string', required: true },
      offset: { type: 'number' },
      limit: { type: 'number' },
    },
    output: { schema: { type: 'object' } },
    host: 'bound',
  };
  const grepDefinition = {
    name: 'grep',
    description: 'Search file contents',
    parameters: { pattern: { type: 'string', required: true } },
    output: { schema: { type: 'object' } },
    host: 'bound',
  };
  const auxiliaryDefinitions = {
    'files.list': { name: 'files.list', description: 'List files', parameters: {}, output: { schema: { type: 'object' } }, host: 'bound' },
    glob: { name: 'glob', description: 'Glob files', parameters: { pattern: { type: 'string', required: true } }, output: { schema: { type: 'object' } }, host: 'bound' },
    'git.status': { name: 'git.status', description: 'Git status', parameters: {}, output: { schema: { type: 'object' } }, host: 'bound' },
    'git.diff': { name: 'git.diff', description: 'Git diff', parameters: {}, output: { schema: { type: 'object' } }, host: 'bound' },
    'git.show': { name: 'git.show', description: 'Git show', parameters: {}, output: { schema: { type: 'object' } }, host: 'bound' },
  };

  const wrappers = [];
  const streamHandlers = [];
  const routes = [];
  let nativeReads = 0;
  let nativeGreps = 0;
  const auxiliaryCalls = {};
  let batches = 0;
  const ctx = {
    tools: null,
    get(name) {
      if (name === 'workingDirectory') return { ensure: async () => dir };
      if (name === 'agents') return { get: (id) => (id === 's1' ? { id: 's1' } : undefined) };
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
      if (name === 'tools/execute') wrappers.push(listener);
      else if (name === 'agent/assistant-stream') streamHandlers.push(listener);
      return () => {};
    },
    effect(fn) {
      fn();
      return () => {};
    },
  };

  const nativeRead = async (exec) => {
    nativeReads += 1;
    const text = 'alpha\nbeta\ngamma';
    const all = text.split('\n');
    const start = exec.arguments.offset ?? 1;
    const limit = exec.arguments.limit ?? all.length;
    const lines = all.slice(start - 1, start - 1 + limit).map((line, index) => ({ number: start + index, text: line }));
    return {
      isError: false,
      value: { path: file, offset: start, lines, totalLines: all.length },
      content: [{ type: 'text', text: lines.map((line) => `${line.number}: ${line.text}`).join('\n') }],
      meta: { path: file, offset: start, lines, totalLines: all.length },
    };
  };
  const nativeGrep = async (exec) => {
    nativeGreps += 1;
    const value = { pattern: exec.arguments.pattern, matches: [{ file: file, line: 2, text: 'beta' }] };
    return {
      isError: false,
      value,
      content: [{ type: 'text', text: `${file}:2: beta` }],
      meta: value,
    };
  };
  const nativeAuxiliary = async (exec) => {
    auxiliaryCalls[exec.name] = (auxiliaryCalls[exec.name] ?? 0) + 1;
    const value = { tool: exec.name, args: exec.arguments, ok: true };
    return { isError: false, value, content: [{ type: 'text', text: `${exec.name} ok` }], meta: value };
  };

  const dispatch = async (index, exec) => {
    if (index >= wrappers.length) {
      if (exec.name === 'grep') return nativeGrep(exec);
      if (exec.name === 'read') return nativeRead(exec);
      if (auxiliaryDefinitions[exec.name]) return nativeAuxiliary(exec);
      return { isError: true, error: { message: `unknown tool ${exec.name}` }, content: [] };
    }
    return wrappers[index](exec, () => dispatch(index + 1, exec));
  };

  const tools = {
    get(name) {
      if (name === 'read') return definition;
      if (name === 'grep') return grepDefinition;
      if (auxiliaryDefinitions[name]) return auxiliaryDefinitions[name];
      return undefined;
    },
    getAll() {
      return [definition, grepDefinition, ...Object.values(auxiliaryDefinitions)];
    },
    async execute(input) {
      batches += 1;
      const results = [];
      for (const call of input.calls) {
        const exec = {
          name: call.name,
          callId: call.id,
          id: call.id,
          arguments: JSON.parse(call.arguments),
          definition: call.name === 'read' ? definition : call.name === 'grep' ? grepDefinition : auxiliaryDefinitions[call.name],
          host: undefined,
          agent: input.agent,
          signal: input.signal,
        };
        results.push({ callId: call.id, result: await dispatch(0, exec) });
      }
      return { results, additionalContexts: [], concluded: false };
    },
  };
  ctx.tools = tools;

  apply(ctx, {
    enabled: true,
    draftEnabled: true,
    prefetchEnabled: true,
    sequenceEnabled: false,
    streamPrefetchEnabled: true,
    gitPrefetchEnabled: false,
    searchReuseEnabled: true,
    getPreviewVersion: () => workspaceVersion,
    auditFile: '',
  });
  const draftRoute = routes.find((route) => route.path === '/api/speculative/draft');
  const statsRoute = routes.find((route) => route.path === '/api/speculative/stats');
  assert.ok(draftRoute);
  assert.ok(statsRoute);

  const response = await draftRoute.fetch(new Request('http://localhost/api/speculative/draft', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      sessionId: 's1',
      instanceId: 'tab',
      revision: 1,
      phase: 'plain',
      rawPhase: 'plain',
      text: `帮我看看 ${file} 这个文件`,
    }),
  }));
  assert.equal(response.status, 200);

  const started = Date.now();
  let stats;
  while (Date.now() - started < 2000) {
    stats = await (await statsRoute.fetch(new Request('http://localhost/api/speculative/stats'))).json();
    if (stats.prefetch.stored >= 1 && stats.scheduler.completed >= 1) break;
    await sleep(10);
  }
  assert.ok(stats.prefetch.stored >= 1, 'prefetch did not store a result');
  assert.ok(nativeReads >= 1);
  const nativeBeforeFormal = nativeReads;

  const formal = await tools.execute({
    calls: [{ type: 'tool-call', id: 'formal-1', name: 'read', arguments: JSON.stringify({ file_path: file }) }],
    signal: new AbortController().signal,
    agent: { id: 's1' },
  });
  assert.equal(formal.results[0].result.isError, false);
  assert.deepEqual(formal.results[0].result.value.lines.map((line) => line.text), ['alpha', 'beta', 'gamma']);
  assert.equal(nativeReads, nativeBeforeFormal, 'formal read should be served from the prefetched cache');
  assert.equal(batches >= 2, true);
  const finalStats = await (await statsRoute.fetch(new Request('http://localhost/api/speculative/stats'))).json();
  assert.ok(finalStats.reuse.exactHits + finalStats.reuse.rangeHits >= 1);
  assert.ok(finalStats.scheduler.submitted >= 2);
  assert.ok(finalStats.scheduler.completed >= 2);
  assert.ok(finalStats.transactions.staged >= 1);

  // Second draft has no explicit path: SemanticPredictor recalls the recently read file from history,
  // and the prediction engine candidate drives an additional scheduled prefetch.
  const secondResponse = await draftRoute.fetch(new Request('http://localhost/api/speculative/draft', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      sessionId: 's1',
      instanceId: 'tab',
      revision: 2,
      phase: 'plain',
      rawPhase: 'plain',
      text: '再检查 demo 的报错',
    }),
  }));
  assert.equal(secondResponse.status, 200);
  const secondStarted = Date.now();
  let secondStats;
  while (Date.now() - secondStarted < 2000) {
    secondStats = await (await statsRoute.fetch(new Request('http://localhost/api/speculative/stats'))).json();
    if (secondStats.prefetch.scheduled >= 2 && secondStats.prefetch.stored >= 2) break;
    await sleep(10);
  }
  assert.ok(secondStats.prediction.predictors.includes('semantic'));
  assert.ok(secondStats.prefetch.scheduled >= 2, 'semantic prediction should schedule an extra prefetch');
  assert.ok(secondStats.prefetch.stored >= 2, 'semantic prediction prefetch should store a result');

  // Third draft asks for a search: the focused pattern drives an automatic guarded grep through the adapter/scheduler,
  // whose result is staged with files.search metadata for final-intent pattern equivalent validation.
  const thirdResponse = await draftRoute.fetch(new Request('http://localhost/api/speculative/draft', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      sessionId: 's1',
      instanceId: 'tab',
      revision: 3,
      phase: 'plain',
      rawPhase: 'plain',
      text: '搜索 TODO 标记',
    }),
  }));
  assert.equal(thirdResponse.status, 200);
  const thirdStarted = Date.now();
  let thirdStats;
  while (Date.now() - thirdStarted < 2000) {
    thirdStats = await (await statsRoute.fetch(new Request('http://localhost/api/speculative/stats'))).json();
    if (nativeGreps >= 1 && thirdStats.transactions.staged >= 3 && thirdStats.scheduler.active === 0 && thirdStats.scheduler.queued === 0) break;
    await sleep(10);
  }
  assert.equal(nativeGreps, 1, 'grep candidate should execute exactly once under speculation');
  assert.ok(thirdStats.transactions.staged >= 3, 'grep result should be staged in the open transaction');

  // Submitting the same plain revision commits the transaction; only then does the staged grep result
  // populate the short-lived exact-match cache. A formal simple grep({pattern}) is served without a native call.
  const submitted = await draftRoute.fetch(new Request('http://localhost/api/speculative/draft', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      sessionId: 's1',
      instanceId: 'tab',
      revision: 3,
      phase: 'plain',
      rawPhase: 'submitting',
      text: '搜索 TODO 标记',
    }),
  }));
  assert.equal(submitted.status, 200);
  let committedStats;
  const commitStarted = Date.now();
  while (Date.now() - commitStarted < 1000) {
    committedStats = await (await statsRoute.fetch(new Request('http://localhost/api/speculative/stats'))).json();
    if (committedStats.transactions.committed >= 1) break;
    await sleep(5);
  }
  assert.ok(committedStats.transactions.committed >= 1, 'final intent submission should commit the transaction');
  const nativeBeforeGrepFormal = nativeGreps;
  const formalGrep = await tools.execute({
    calls: [{ type: 'tool-call', id: 'formal-grep-1', name: 'grep', arguments: JSON.stringify({ pattern: 'TODO' }) }],
    signal: new AbortController().signal,
    agent: { id: 's1' },
  });
  const grepResult = formalGrep.results[0].result;
  assert.equal(grepResult.isError, false);
  assert.equal(grepResult.value.pattern, 'TODO');
  assert.deepEqual(grepResult.value.matches, [{ file, line: 2, text: 'beta' }]);
  assert.equal(nativeGreps, nativeBeforeGrepFormal, 'formal exact grep should reuse committed search result');
  const afterGrepStats = await (await statsRoute.fetch(new Request('http://localhost/api/speculative/stats'))).json();
  assert.ok(afterGrepStats.searchReuse.hits >= 1);
  workspaceVersion = 'demo-v2';
  await tools.execute({
    calls: [{ type: 'tool-call', id: 'formal-grep-2', name: 'grep', arguments: JSON.stringify({ pattern: 'TODO' }) }],
    signal: new AbortController().signal,
    agent: { id: 's1' },
  });
  assert.equal(nativeGreps, nativeBeforeGrepFormal + 1, 'a committed grep must also pass the current workspace version check');

  // Remaining V0.4 read-only families auto-execute under their own narrow allows predicates and stage previews.
  const auxiliaryCases = [
    [4, '帮我看看这个项目', 'files.list'],
    [5, '搜索 **/*.ts', 'glob'],
    [6, 'git status', 'git.status'],
    [7, 'git diff', 'git.diff'],
    [8, 'git show', 'git.show'],
  ];
  for (const [revision, text, toolName] of auxiliaryCases) {
    const before = auxiliaryCalls[toolName] ?? 0;
    const response = await draftRoute.fetch(new Request('http://localhost/api/speculative/draft', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 's1', instanceId: 'tab', revision, phase: 'plain', rawPhase: 'plain', text }),
    }));
    assert.equal(response.status, 200);
    const started = Date.now();
    let currentStats;
    while (Date.now() - started < 1500) {
      currentStats = await (await statsRoute.fetch(new Request('http://localhost/api/speculative/stats'))).json();
      if ((auxiliaryCalls[toolName] ?? 0) > before && currentStats.scheduler.active === 0 && currentStats.scheduler.queued === 0) break;
      await sleep(10);
    }
    assert.equal(auxiliaryCalls[toolName], before + 1, `${toolName} should auto-execute once for ${text}`);
  }
  const submitAux = await draftRoute.fetch(new Request('http://localhost/api/speculative/draft', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 's1', instanceId: 'tab', revision: 8, phase: 'plain', rawPhase: 'submitting', text: 'git show' }),
  }));
  assert.equal(submitAux.status, 200);
  let auxCommitted;
  const auxCommitStarted = Date.now();
  while (Date.now() - auxCommitStarted < 1000) {
    auxCommitted = await (await statsRoute.fetch(new Request('http://localhost/api/speculative/stats'))).json();
    if (auxCommitted.transactions.committed >= 2) break;
    await sleep(5);
  }
  assert.ok(auxCommitted.transactions.committed >= 2, 'staged git.show preview should be covered by final intent and commit');

  // A new revision re-prefetches the read, then submits and is served from direct committedResults
  // (freshness revalidated by digest because this harness has no provider fsVersion service).
  const storedBeforeCommittedRead = auxCommitted.prefetch.stored;
  const rev9Response = await draftRoute.fetch(new Request('http://localhost/api/speculative/draft', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 's1', instanceId: 'tab', revision: 9, phase: 'plain', rawPhase: 'plain', text: `帮我看看 ${file} 这个文件` }),
  }));
  assert.equal(rev9Response.status, 200);
  const rev9Started = Date.now();
  let rev9Stats;
  while (Date.now() - rev9Started < 1500) {
    rev9Stats = await (await statsRoute.fetch(new Request('http://localhost/api/speculative/stats'))).json();
    if (rev9Stats.prefetch.stored > storedBeforeCommittedRead && rev9Stats.scheduler.active === 0 && rev9Stats.scheduler.queued === 0) break;
    await sleep(10);
  }
  assert.ok(rev9Stats.prefetch.stored > storedBeforeCommittedRead, 'rev9 read prefetch should store');
  const rev9Submit = await draftRoute.fetch(new Request('http://localhost/api/speculative/draft', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 's1', instanceId: 'tab', revision: 9, phase: 'plain', rawPhase: 'submitting', text: `帮我看看 ${file} 这个文件` }),
  }));
  assert.equal(rev9Submit.status, 200);
  let rev9Committed;
  const rev9CommitStart = Date.now();
  while (Date.now() - rev9CommitStart < 1000) {
    rev9Committed = await (await statsRoute.fetch(new Request('http://localhost/api/speculative/stats'))).json();
    if (rev9Committed.transactions.committed >= 3) break;
    await sleep(5);
  }
  assert.ok(rev9Committed.transactions.committed >= 3);
  const nativeBeforeCommittedRead = nativeReads;
  // DSH streams the same call before executing it. The preview must not
  // replace the reference that was just committed by the composer.
  const emitStream = (frame) => { for (const handler of streamHandlers) handler({ agent: { id: 's1' }, frame }); };
  emitStream({ type: 'chunk', attemptId: 'read-9', chunk: { type: 'block-end', index: 0,
    block: { type: 'tool-call', name: 'read', arguments: JSON.stringify({ file_path: 'demo.txt' }) } } });
  const deadline = Date.now() + 2000;
  let preview;
  do {
    preview = (await (await statsRoute.fetch(new Request('http://localhost/api/speculative/stats'))).json()).streamPrefetch;
    if (!preview.active) break;
    await sleep(5);
  } while (Date.now() < deadline);
  assert.equal(preview.active, 0);
  assert.equal(preview.scheduled, 1);
  assert.equal(nativeReads, nativeBeforeCommittedRead, 'stream must not reread the committed file');
  assert.equal(preview.skipped, 1);
  const committedRead = await tools.execute({
    calls: [{ type: 'tool-call', id: 'formal-read-committed', name: 'read', arguments: JSON.stringify({ file_path: file }) }],
    signal: new AbortController().signal,
    agent: { id: 's1' },
  });
  assert.equal(committedRead.results[0].result.isError, false);
  assert.deepEqual(committedRead.results[0].result.value.lines.map((line) => line.text), ['alpha', 'beta', 'gamma']);
  assert.equal(nativeReads, nativeBeforeCommittedRead, 'formal read should be served from committedResults with fresh digest');
  const committedReadStats = await (await statsRoute.fetch(new Request('http://localhost/api/speculative/stats'))).json();
  assert.ok(committedReadStats.committedResults.readHits >= 1, 'committed read result must be consumed directly');

  // V0.6 generic streamed tool-call previews: grep, glob and git.diff auto-execute during the stream
  // and exact formal calls consume the fresh preview without another native invocation.
  assert.ok(streamHandlers.length >= 1, 'stream handler should be registered when streamPrefetchEnabled');
  const beforeStreamGreps = nativeGreps;
  const beforeStreamGlob = auxiliaryCalls.glob ?? 0;
  const beforeStreamDiff = auxiliaryCalls['git.diff'] ?? 0;
  emitStream({ type: 'chunk', attemptId: 'stream-attempt-1', chunk: { type: 'tool-call-delta', index: 0, name: 'grep', argumentsDelta: '{"pattern":"FIXME"}' } });
  emitStream({ type: 'chunk', attemptId: 'stream-attempt-1', chunk: { type: 'block-end', index: 1, block: { type: 'tool-call', name: 'glob', arguments: '{"pattern":"src/**/*.js"}' } } });
  emitStream({ type: 'chunk', attemptId: 'stream-attempt-1', chunk: { type: 'tool-call-delta', index: 2, name: 'git.diff', argumentsDelta: '{}' } });
  const streamStarted = Date.now();
  let streamStats;
  while (Date.now() - streamStarted < 1500) {
    streamStats = await (await statsRoute.fetch(new Request('http://localhost/api/speculative/stats'))).json();
    if (nativeGreps > beforeStreamGreps
      && (auxiliaryCalls.glob ?? 0) > beforeStreamGlob
      && (auxiliaryCalls['git.diff'] ?? 0) > beforeStreamDiff
      && streamStats.scheduler.active === 0 && streamStats.scheduler.queued === 0) break;
    await sleep(10);
  }
  assert.equal(nativeGreps, beforeStreamGreps + 1, 'streamed grep should execute once');
  assert.equal(auxiliaryCalls.glob, beforeStreamGlob + 1, 'streamed glob should execute once');
  assert.equal(auxiliaryCalls['git.diff'], beforeStreamDiff + 1, 'streamed git.diff should execute once');
  assert.ok(streamStats.toolPreviews.stored >= 3);
  assert.ok(streamStats.specbox.stored >= 3);
  const nativeBeforePreviewHits = { grep: nativeGreps, glob: auxiliaryCalls.glob, diff: auxiliaryCalls['git.diff'] };
  for (const [name, args] of [['grep', { pattern: 'FIXME' }], ['glob', { pattern: 'src/**/*.js' }], ['git.diff', {}]]) {
    const hit = await tools.execute({
      calls: [{ type: 'tool-call', id: `formal-${name}`, name, arguments: JSON.stringify(args) }],
      signal: new AbortController().signal,
      agent: { id: 's1' },
    });
    assert.equal(hit.results[0].result.isError, false);
  }
  assert.equal(nativeGreps, nativeBeforePreviewHits.grep);
  assert.equal(auxiliaryCalls.glob, nativeBeforePreviewHits.glob);
  assert.equal(auxiliaryCalls['git.diff'], nativeBeforePreviewHits.diff);
  const afterPreviewHits = await (await statsRoute.fetch(new Request('http://localhost/api/speculative/stats'))).json();
  assert.ok(afterPreviewHits.toolPreviews.hits >= 3, 'exact formal calls should hit streamed tool previews');
});
