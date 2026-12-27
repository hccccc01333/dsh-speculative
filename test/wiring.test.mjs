import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { apply } from '../index.js';

test('plugin wires reuse, draft route and read-only prefetch together', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-spec-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'note.txt');
  await writeFile(filePath, 'a\nb');
  const streamPath = path.join(dir, 'stream.txt');
  await writeFile(streamPath, 'x\ny');

  const definition = {
    name: 'read',
    description: 'Read a UTF-8 text file',
    parameters: {},
    output: { schema: { type: 'object' } },
    host: 'bound',
  };
  const executed = [];
  const tools = {
    get: () => definition,
    async execute(input) {
      executed.push(input);
      return {
        results: input.calls.map((call) => {
          const args = JSON.parse(call.arguments);
          return {
            callId: call.id,
            result: {
              isError: false,
              value: {
                path: args.file_path,
                offset: 1,
                lines: [{ number: 1, text: 'a' }, { number: 2, text: 'b' }],
                totalLines: 2,
              },
            },
          };
        }),
        additionalContexts: [],
        concluded: false,
      };
    },
  };

  const listeners = new Map();
  const routes = [];
  const services = {
    connection: {
      fetch: {
        register(route) {
          routes.push(route);
          return () => {};
        },
      },
    },
    workingDirectory: { ensure: async () => dir },
    agents: { get: (id) => (id === 's1' ? { id: 's1' } : undefined) },
  };
  const ctx = {
    tools,
    get(name) {
      return services[name];
    },
    on(name, listener, options) {
      if (!listeners.has(name)) listeners.set(name, []);
      listeners.get(name).push({ listener, options });
      return () => {};
    },
    effect(fn) {
      return fn();
    },
  };

  apply(ctx, {
    enabled: true,
    draftEnabled: true,
  prefetchEnabled: true,
  mcpReadOnlyTools: ['mcp.docs.search', 42, 'pwsh', 'bad name'],
  auditFile: '',
  });

  assert.equal(listeners.has('tools/execute'), true);
  const pre = listeners.get('tools/pre-execute');
  const approval = listeners.get('approval/request');
  assert.equal(pre?.length, 1);
  assert.equal(pre[0].options?.prepend, true);
  assert.equal(approval?.length, 1);
  assert.equal(approval[0].options?.prepend, true);
  assert.equal(routes.length, 12);
  assert.deepEqual(routes.find(r => r.path === '/api/speculative/model-prompt')?.methods, ['POST']);
  const documentRoute=routes.find(route=>route.path==='/api/speculative/document');
  assert.deepEqual(documentRoute.methods,['POST']);
  assert.deepEqual(await (await documentRoute.fetch(new Request('http://localhost/api/speculative/document',{
    method:'POST',body:JSON.stringify({sessionId:'missing',cwd:'/',file:'router.js'})
  }))).json(),{});
  assert.deepEqual(routes.find(route => route.path === '/api/speculative/guidance')?.methods, ['POST']);
  assert.deepEqual(routes.find(route => route.path === '/api/speculative/canvas')?.methods, ['GET', 'POST']);
  const draftRoute = routes.find((route) => route.path === '/api/speculative/draft');
  const statsRoute = routes.find((route) => route.path === '/api/speculative/stats');
  const diagnosticsRoute = routes.find((route) => route.path === '/api/speculative/diagnostics');
  const settingsRoute = routes.find((route) => route.path === '/api/speculative/settings');
  const privacyClearRoute = routes.find((route) => route.path === '/api/speculative/privacy/clear');
  const feedbackRoute = routes.find((route) => route.path === '/api/speculative/intent-feedback');
  const nextIntentsRoute = routes.find((route) => route.path === '/api/speculative/next-intents');
  const cancelPrepareRoute = routes.find((route) => route.path === '/api/speculative/prepare/cancel');
  assert.ok(draftRoute);
  assert.ok(statsRoute);
  assert.ok(diagnosticsRoute);
  assert.ok(settingsRoute);
  assert.ok(privacyClearRoute);
  assert.ok(feedbackRoute);
  assert.ok(nextIntentsRoute);
  assert.ok(cancelPrepareRoute);
  assert.deepEqual(cancelPrepareRoute.methods, ['POST']);
  assert.deepEqual(nextIntentsRoute.methods, ['GET']);
  assert.deepEqual(privacyClearRoute.methods, ['POST']);
  assert.deepEqual(settingsRoute.methods, ['GET', 'POST']);
  assert.deepEqual(draftRoute.methods, ['POST']);
  assert.deepEqual(statsRoute.methods, ['GET']);
  assert.deepEqual(diagnosticsRoute.methods, ['GET']);

  const request = new Request('http://localhost/api/speculative/draft', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      sessionId: 's1',
      instanceId: 'tab',
      revision: 1,
      phase: 'plain',
      text: `帮我看看 ${filePath} 这个文件`,
    }),
  });
  const response = await draftRoute.fetch(request);
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.candidates[0].capability, 'file.read');

  // Native dispatch precedes async file verification and transaction staging.
  // Wait for the prefetch job to settle, not just the first tools.execute call.
  const deadline = Date.now() + 3000;
  let stats;
  do {
    const statsResponse = await statsRoute.fetch(new Request('http://localhost/api/speculative/stats'));
    assert.equal(statsResponse.status, 200);
    stats = await statsResponse.json();
    if (stats.prefetch.scheduled && !stats.prefetch.active) break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  } while (Date.now() < deadline);
  assert.equal(stats.prefetch.active, 0);
  assert.equal(executed.length, 1);
  assert.equal(JSON.parse(executed[0].calls[0].arguments).file_path, filePath);
  assert.equal(executed[0].log, undefined);

  const packageVersion = JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
  ).version;
  assert.equal(stats.version, packageVersion);
  assert.equal(stats.draft.sessions, 1);
  assert.equal(stats.interaction.sessions, 1);
  assert.ok(stats.interaction.events >= 1);
  assert.deepEqual(stats.prediction.predictors, ['rule', 'history', 'semantic', 'sequence', 'trajectory']);
  assert.equal(stats.prediction.history, 'memory');
  assert.equal(typeof stats.planning.sessions, 'number');
  assert.equal(typeof stats.planning.tasks, 'number');
  assert.equal(typeof stats.transactions.transactions, 'number');
  assert.equal(typeof stats.transactions.open, 'number');
  assert.equal(stats.transactions.open, 1);
  assert.equal(stats.transactions.staged, 1);
  assert.ok(stats.scheduler);
  assert.ok(stats.scheduler.submitted >= 1);
  assert.ok(stats.scheduler.completed >= 1);
  assert.equal(stats.prefetch.scheduled, 1);
  assert.equal(stats.prefetch.stored, 1);
  assert.equal(stats.reuse.entries, 1);
  assert.equal(stats.feedback.rule.stored, 1);
  assert.equal(stats.feedback.rule.hits, 0);
  assert.ok(stats.streamPrefetch);
  const diagnosticsResponse = await diagnosticsRoute.fetch(new Request('http://localhost/api/speculative/diagnostics'));
  const diagnostics = await diagnosticsResponse.json();
  assert.equal(diagnosticsResponse.status, 200);
  assert.equal(diagnostics.schemaVersion, 1);
  assert.equal(diagnostics.plugin.version, packageVersion);
  assert.equal(diagnostics.features.draftEnabled, true);
  assert.equal(JSON.stringify(diagnostics).includes(filePath), false);
  assert.equal(stats.settings.maxPrefetch, 2);
  assert.equal(stats.settings.adaptiveBudget.maxDepth, 3);
  assert.equal(typeof stats.settings.prefetchTimeoutMs, 'number');
  assert.deepEqual(stats.settings.mcpReadOnlyTools, ['mcp.docs.search']);
  assert.equal(stats.settings.maxSessionTokens, 500000);
  assert.equal(stats.settings.tokenInputPricePerMillion, 0);
  const initialSettings = await (await settingsRoute.fetch(new Request('http://localhost/api/speculative/settings'))).json();
  assert.equal(initialSettings.settings.mode, 'balanced');
  assert.equal(initialSettings.persisted, false);
  const savedSettings = await (await settingsRoute.fetch(new Request('http://localhost/api/speculative/settings', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mode: 'aggressive', backgroundConcurrency: 99, allowNetworkPrediction: true, localLearning: false, proactiveHints: true, ignored: 'x' }),
  }))).json();
  assert.equal(savedSettings.settings.mode, 'aggressive');
  assert.equal(savedSettings.settings.backgroundConcurrency, 8);
  assert.equal(savedSettings.settings.allowNetworkPrediction, true);
  assert.equal(savedSettings.settings.localLearning, false);
  assert.equal(savedSettings.settings.proactiveHints, true);
  assert.equal(Object.hasOwn(savedSettings.settings, 'ignored'), false);
  const afterModeStats = await (await statsRoute.fetch(new Request('http://localhost/api/speculative/stats'))).json();
  assert.equal(afterModeStats.settings.maxPrefetch, 4, 'aggressive preset raises runtime prefetch concurrency');
  assert.equal(afterModeStats.settings.idlePrepare, true);
  assert.equal(afterModeStats.nextIntent.proactiveHints, true, 'persisted proactiveHints applies to runtime stats');
  assert.equal(afterModeStats.idlePreparation.mode, 'local');
  const cleared = await (await privacyClearRoute.fetch(new Request('http://localhost/api/speculative/privacy/clear', { method: 'POST' }))).json();
  assert.equal(cleared.cleared, true);
  assert.equal(cleared.learning.learnedKeys, 0);
  const invalidFeedback = await feedbackRoute.fetch(new Request('http://localhost/api/speculative/intent-feedback', { method: 'POST', body: JSON.stringify({ sessionId: 's1', intentId: 'x', outcome: 'maybe' }) }));
  assert.equal(invalidFeedback.status, 400);
  const unknownFeedback = await (await feedbackRoute.fetch(new Request('http://localhost/api/speculative/intent-feedback', { method: 'POST', body: JSON.stringify({ sessionId: 's1', intentId: 'unknown', outcome: 'accepted' }) }))).json();
  assert.equal(unknownFeedback.recorded, false);
  const emptySessionIntents = await (await nextIntentsRoute.fetch(new Request('http://localhost/api/speculative/next-intents?sessionId=unknown'))).json();
  assert.deepEqual(emptySessionIntents.predictions, []);
  assert.deepEqual(emptySessionIntents.plans, []);
  const invalidCancel = await cancelPrepareRoute.fetch(new Request('http://localhost/api/speculative/prepare/cancel', { method: 'POST', body: JSON.stringify({ sessionId: 'unknown', taskId: 'prep:other:x' }) }));
  assert.equal(invalidCancel.status, 400);

  const streamListeners = listeners.get('agent/assistant-stream');
  assert.ok(streamListeners?.length >= 2);
  const emitStream = (payload) => {
    for (const entry of streamListeners) entry.listener(payload);
  };
  const agent = { id: 's1' };
  const attemptId = 'attempt-1';
  emitStream({ agent, frame: { type: 'start', attemptId, revision: 1, turn: 1, step: 1 } });

  const full = JSON.stringify({ file_path: streamPath, offset: 1, limit: 2 });
  const quoted = JSON.stringify(streamPath);
  const cut = full.indexOf(quoted) + quoted.length;
  const beforeStream = executed.length;
  emitStream({
    agent,
    frame: {
      type: 'chunk',
      attemptId,
      revision: 1,
      index: 0,
      time: 1,
      chunk: {
        type: 'tool-call-delta',
        index: 0,
        id: 'call-1',
        name: 'read',
        argumentsDelta: full.slice(0, cut),
      },
    },
  });

  const streamStarted = Date.now();
  while (executed.length === beforeStream && Date.now() - streamStarted < 1000) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(executed.length, beforeStream + 1);
  const streamCall = executed[executed.length - 1];
  assert.equal(JSON.parse(streamCall.calls[0].arguments).file_path, streamPath);
  assert.equal(streamCall.log, undefined);
  assert.equal(listeners.get('tools/pre-execute')?.length, 1);

  emitStream({
    agent,
    frame: {
      type: 'end',
      attemptId,
      revision: 1,
      index: 0,
      outcome: { kind: 'committed', eventType: 'assistant/message', seq: 1 },
    },
  });
});
