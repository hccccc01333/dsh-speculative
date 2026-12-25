import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PredictionHistoryStore } from '../src/prediction/history-store.ts';
import { RulePredictor } from '../src/prediction/rule-predictor.ts';
import { HistoryPredictor } from '../src/prediction/history-predictor.ts';
import { PredictionEngine } from '../src/prediction/engine.ts';
import { NGramPredictor } from '../src/prediction/ngram-predictor.ts';
import { createPredictionRuntime } from '../src/prediction/runtime.ts';
import { SemanticPredictor } from '../src/prediction/semantic-predictor.ts';
import { TrajectoryPredictor } from '../src/prediction/trajectory-predictor.ts';

test('prediction history hashes scope/context, persists SQLite rows and bounds retention', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-spec-history-'));
  const file = path.join(dir, 'history.sqlite');
  try {
    const store = new PredictionHistoryStore({ filePath: file, maxRowsPerScope: 10 });
    const row = store.record({
      sessionId: 'session-secret-alpha',
      contextText: 'private draft text',
      predictorId: 'rule',
      toolName: 'read',
      confidence: 0.7,
      accepted: true,
      latencySavedMs: 5,
      extraCost: 0,
      createdAt: 1,
    });
    assert.equal(row.sessionScope.length, 64);
    assert.equal(row.contextHash.length, 64);
    assert.equal(row.accepted, true);
    assert.equal(row.sessionScope.includes('session-secret-alpha'), false);
    store.record({
      sessionId: 'session-secret-alpha',
      contextText: 'private draft text',
      predictorId: 'rule',
      toolName: 'grep',
      confidence: 0.5,
      accepted: false,
      createdAt: 2,
    });
    const recent = store.recent('session-secret-alpha');
    assert.deepEqual(recent.map((item) => item.toolName), ['grep', 'read']);
    const accepted = store.acceptedForContext('session-secret-alpha', 'private draft text');
    assert.deepEqual(accepted.map((item) => item.toolName), ['read']);
    store.close();

    const raw = readFileSync(file).toString('latin1');
    assert.equal(raw.includes('session-secret-alpha'), false);
    assert.equal(raw.includes('private draft text'), false);

    const reopened = new PredictionHistoryStore({ filePath: file });
    assert.equal(reopened.recent('session-secret-alpha').length, 2);
    assert.deepEqual(reopened.acceptedForContext('session-secret-alpha', 'private draft text').map((item) => item.toolName), ['read']);
    reopened.close();

    const bounded = new PredictionHistoryStore({ maxRowsPerScope: 1 });
    bounded.record({ sessionId: 's', contextText: 'a', predictorId: 'rule', toolName: 'read', confidence: 0.5, createdAt: 1 });
    bounded.record({ sessionId: 's', contextText: 'b', predictorId: 'rule', toolName: 'grep', confidence: 0.5, createdAt: 2 });
    assert.deepEqual(bounded.recent('s').map((item) => item.toolName), ['grep']);
    bounded.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('rule predictor generates typed candidates and engine respects abort', async () => {
  const engine = new PredictionEngine({ maxCandidates: 5 });
  engine.register(new RulePredictor());
  const context = { sessionId: 's1', revision: 3, text: '帮我看看这个项目最近的提交，不用分析代码' };
  const results = await engine.predict(context, new AbortController().signal);
  assert.deepEqual(engine.predictorIds(), ['rule']);
  const names = results.map((item) => item.toolName);
  assert.ok(names.includes('workspace.resolve'));
  assert.ok(names.includes('files.list'));
  assert.ok(names.includes('git.log'));
  const git = results.find((item) => item.toolName === 'git.log');
  assert.equal(git.arguments.limit, 20);
  assert.equal(git.revision, 3);
  const rule = new RulePredictor();
  for (const [text, toolName] of [['git status', 'git.status'], ['git diff', 'git.diff'], ['git show', 'git.show'], ['搜索 **/*.ts', 'glob']]) {
    const typed = await rule.predict({ sessionId: 's1', revision: 3, text }, new AbortController().signal);
    assert.ok(typed.some((item) => item.toolName === toolName), `${text} should predict ${toolName}`);
  }
  assert.equal(git.source, 'rule');
  assert.equal(git.estimatedCost, 0);
  assert.ok(git.estimatedLatencyMs > 0);
  assert.ok(git.confidence > 0 && git.confidence <= 1);

  const aborted = new AbortController();
  aborted.abort();
  assert.deepEqual(await engine.predict(context, aborted.signal), []);
});

test('history predictor recalls accepted tool names and engine fuses by weighted max', async () => {
  const store = new PredictionHistoryStore();
  store.record({ sessionId: 's1', contextText: 'find recent commits', predictorId: 'rule', toolName: 'read', confidence: 0.7, accepted: true, createdAt: 1 });
  store.record({ sessionId: 's1', contextText: 'find recent commits', predictorId: 'rule', toolName: 'grep', confidence: 0.5, accepted: true, createdAt: 2 });
  store.record({ sessionId: 's1', contextText: 'find recent commits', predictorId: 'rule', toolName: 'delete', confidence: 0.9, accepted: false, createdAt: 3 });
  const engine = new PredictionEngine({ sourceWeights: { rule: 1, history: 0.8 } });
  engine.register(new RulePredictor());
  engine.register(new HistoryPredictor({ store }));
  const results = await engine.predict(
    { sessionId: 's1', revision: 2, text: 'find recent commits' },
    new AbortController().signal,
  );
  const history = results.filter((item) => item.source === 'history');
  assert.deepEqual(history.map((item) => item.toolName), ['read', 'grep']);
  assert.equal(history.some((item) => item.toolName === 'delete'), false);
  assert.ok(Math.abs(history[0].confidence - 0.56) < 1e-9);
  assert.deepEqual(history[0].arguments, {});
  store.close();

  const search = await engine.predict(
    { sessionId: 's1', revision: 3, text: '搜索 TODO 标记' },
    new AbortController().signal,
  );
  const grep = search.find((item) => item.toolName === 'grep');
  assert.ok(grep);
  assert.equal(grep.source, 'rule');
  assert.equal(grep.arguments.pattern, 'TODO');
  assert.deepEqual(grep.requiredSlots, ['pattern']);

  const fusedEngine = new PredictionEngine({ maxCandidates: 2, sourceWeights: { a: 1, b: 0.5 } });
  fusedEngine.register({
    id: 'a',
    async predict() {
      return [{ intentId: 'a', toolName: 'read', arguments: { file_path: 'x' }, confidence: 0.6, source: 'a', requiredSlots: ['file_path'], estimatedLatencyMs: 1, estimatedCost: 0, revision: 1 }];
    },
  });
  fusedEngine.register({
    id: 'b',
    async predict() {
      return [{ intentId: 'b', toolName: 'read', arguments: { file_path: 'x' }, confidence: 0.8, source: 'b', requiredSlots: ['file_path'], estimatedLatencyMs: 1, estimatedCost: 0, revision: 1 }];
    },
  });
  fusedEngine.register({
    id: 'broken',
    async predict() {
      throw new Error('predictor failure');
    },
  });
  const fused = await fusedEngine.predict({ sessionId: 's1', revision: 1, text: 'x' }, new AbortController().signal);
  assert.equal(fused.length, 1);
  assert.equal(fused[0].source, 'a');
  assert.equal(fused[0].confidence, 0.6);
});

test('ngram adapter maps token predictions and runtime wires rule/history/sequence', async () => {
  const model = {
    predict(sessionId) {
      if (sessionId === 's1') return { token: { kind: 'read', path: 'src/a.js' }, confidence: 0.75 };
      if (sessionId === 's2') return { token: { kind: 'tool', name: 'grep' }, confidence: 0.6 };
      return null;
    },
  };
  const predictor = new NGramPredictor({ model });
  const signal = new AbortController().signal;
  const read = await predictor.predict({ sessionId: 's1', revision: 4, text: '' }, signal);
  assert.equal(read.length, 1);
  assert.equal(read[0].toolName, 'read');
  assert.deepEqual(read[0].arguments, { file_path: 'src/a.js' });
  assert.deepEqual(read[0].requiredSlots, ['file_path']);
  assert.equal(read[0].source, 'sequence');
  assert.equal(read[0].confidence, 0.75);
  const grep = await predictor.predict({ sessionId: 's2', revision: 1, text: '' }, signal);
  assert.equal(grep[0].toolName, 'grep');
  assert.deepEqual(grep[0].arguments, {});
  assert.deepEqual(await predictor.predict({ sessionId: 'none', revision: 1, text: '' }, signal), []);

  const runtime = createPredictionRuntime({ filePath: ':memory:', ngramModel: model });
  assert.ok(runtime);
  assert.deepEqual(runtime.stats().predictors, ['rule', 'history', 'sequence']);
  const candidates = await runtime.predict({ sessionId: 's1', revision: 4, text: '帮我检查 src/a.js' });
  assert.ok(candidates.some((item) => item.toolName === 'read'));
  assert.equal(runtime.stats().predictions, 1);
  assert.equal(runtime.stats().candidates, candidates.length);
  assert.equal(runtime.stats().history, 'memory');
  assert.equal(runtime.recordOutcome('s1', 'read', true), 1);
  assert.equal(runtime.stats().outcomes.accepted, 1);
  assert.equal(runtime.recordOutcome('s1', 'read', true), 0);
  await runtime.predict({ sessionId: 's1', revision: 5, text: '帮我检查 src/a.js' });
  assert.equal(runtime.recordOutcome('s1', 'read', false), 1);
  assert.equal(runtime.stats().outcomes.rejected, 1);
  await runtime.predict({ sessionId: 's1', revision: 6, text: '帮我检查 src/a.js' });
  runtime.clearSession('s1');
  assert.equal(runtime.recordOutcome('s1', 'read', true), 0);
  runtime.close();
});

test('semantic predictor ranks recent paths by lexical overlap without a model call', async () => {
  const predictor = new SemanticPredictor({
    pathProvider: () => ['D:\\proj\\src\\app.js', 'D:\\proj\\docs\\guide.md', 'D:\\proj\\src\\auth\\permissions.ts'],
    minMatches: 1,
    limit: 2,
  });
  const results = await predictor.predict(
    { sessionId: 's1', revision: 3, text: '再检查一下 app 的报错' },
    new AbortController().signal,
  );
  assert.equal(results.length, 1);
  assert.equal(results[0].toolName, 'read');
  assert.equal(results[0].arguments.file_path, 'D:\\proj\\src\\app.js');
  assert.equal(results[0].source, 'semantic');
  assert.ok(results[0].confidence > 0.45);
  const conceptual = await predictor.predict(
    { sessionId: 's1', revision: 4, text: '排查登录权限问题' },
    new AbortController().signal,
  );
  assert.equal(conceptual.length, 1);
  assert.equal(conceptual[0].arguments.file_path, 'D:\\proj\\src\\auth\\permissions.ts');
  assert.ok(conceptual[0].confidence > 0.45);
  assert.deepEqual(await predictor.predict({ sessionId: 's1', revision: 3, text: '你好' }, new AbortController().signal), []);
  const aborted = new AbortController();
  aborted.abort();
  assert.deepEqual(await predictor.predict({ sessionId: 's1', revision: 3, text: 'app' }, aborted.signal), []);
});

test('prediction runtime registers semantic and trajectory predictors and recalls recent tools', async () => {
  const trajectory = new TrajectoryPredictor({ maxDepth: 2, minCount: 1, minConfidence: 0.1 });
  trajectory.observeSequence('s1', ['read', 'grep']);
  trajectory.observeSequence('s1', ['read', 'grep']);
  trajectory.observe('s1', 'read');
  const runtime = createPredictionRuntime({
    filePath: ':memory:',
    readPaths: () => ['D:\\proj\\src\\app.js', 'D:\\proj\\docs\\guide.md'],
    trajectoryModel: trajectory,
  });
  assert.ok(runtime);
  assert.deepEqual(runtime.stats().predictors, ['rule', 'history', 'semantic', 'trajectory']);
  const results = await runtime.predict({ sessionId: 's1', revision: 2, text: '检查 app 的报错' });
  assert.ok(results.some((item) => item.source === 'semantic' && item.arguments.file_path === 'D:\\proj\\src\\app.js'));
  assert.ok(results.some((item) => item.source === 'trajectory' && item.toolName === 'grep'));
  assert.equal(results.find((item) => item.source === 'trajectory').speculativeExecutable, true);
  assert.deepEqual(trajectory.recentTools('s1'), ['read', 'grep', 'read']);
  runtime.close();
});

test('prediction runtime notifies onPredictionWrong when a matched formal outcome is rejected', async () => {
  const wrong = [];
  const runtime = createPredictionRuntime({
    filePath: ':memory:',
    readPaths: () => ['D:\\proj\\src\\app.js'],
    onPredictionWrong: (sessionId) => wrong.push(sessionId),
  });
  assert.ok(runtime);
  const results = await runtime.predict({ sessionId: 's1', revision: 1, text: 'app 的报错' });
  assert.ok(results.some((item) => item.toolName === 'read'));
  assert.equal(runtime.recordOutcome('s1', 'read', false), 1);
  assert.deepEqual(wrong, ['s1']);
  assert.equal(runtime.stats().outcomes.rejected, 1);
  runtime.close();
});
