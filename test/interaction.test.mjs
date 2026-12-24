import test from 'node:test';
import assert from 'node:assert/strict';
import { InteractionEventBus } from '../src/interaction/events.ts';
import { InteractionRevisionManager } from '../src/interaction/revision-manager.ts';
import { parseIncrementalIntent } from '../src/interaction/intent-parser.ts';
import { createToolInteractionObserver } from '../src/interaction/tool-observer.ts';
import { createInteractionLifecycleObservers } from '../src/interaction/lifecycle-observer.ts';
import { createModelStreamObserver } from '../src/interaction/model-observer.ts';
import { speculation } from '../src/prefetch.js';

test('interaction event bus emits bounded envelopes and isolates listeners', () => {
  let clock = 100;
  const bus = new InteractionEventBus({ maxEvents: 4, maxPerSession: 2, now: () => ++clock });
  const seen = [];
  const unsubscribe = bus.subscribe((event) => seen.push(event));
  bus.subscribe(() => {
    throw new Error('listener failure must not escape');
  });

  const first = bus.emit({ sessionId: 's1', revision: 1, type: 'draft.changed', payload: { text: 'abc' } });
  assert.equal(first.eventId, 'evt-1');
  assert.equal(first.workspaceId, '');
  assert.equal(first.timestamp, 101);
  assert.equal(first.type, 'draft.changed');
  assert.equal(Object.isFrozen(first), true);
  bus.emit({ sessionId: 's1', revision: 2, type: 'draft.changed', payload: { text: 'abcd' } });
  bus.emit({ sessionId: 's1', revision: 3, type: 'draft.cancelled', payload: { reason: 'empty-draft' } });
  bus.emit({ sessionId: 's2', workspaceId: 'ws', revision: 1, type: 'session.changed', payload: {} });

  assert.equal(bus.count(), 3);
  assert.equal(bus.count('s1'), 2);
  assert.deepEqual(bus.events('s1').map((event) => event.revision), [2, 3]);
  assert.equal(bus.size(), 2);
  assert.equal(seen.length, 4);

  unsubscribe();
  bus.emit({ sessionId: 's2', revision: 2, type: 'tool.finished', payload: {} });
  assert.equal(seen.length, 4);
  assert.equal(bus.count(), 4);

  bus.clear('s1');
  assert.equal(bus.count('s1'), 0);
  assert.equal(bus.count('s2'), 2);
  assert.throws(() => bus.emit({ sessionId: '', revision: 1, type: 'draft.changed', payload: {} }), TypeError);
  assert.throws(() => bus.emit({ sessionId: 's1', revision: 1, type: 'not-an-event', payload: {} }), TypeError);
});

test('incremental intent parser extracts goal, tools, arguments, constraints and negations', () => {
  const git = parseIncrementalIntent('帮我看看这个项目最近的提交，不用分析代码');
  assert.equal(git.goal, 'git-history');
  assert.equal(git.object, 'git-history');
  assert.ok(git.candidateTools.includes('workspace.resolve'));
  assert.ok(git.candidateTools.includes('files.list'));
  assert.ok(git.candidateTools.includes('git.log'));
  assert.equal(git.arguments.limit, 20);
  assert.deepEqual(git.requiredSlots, []);
  assert.deepEqual(git.missingSlots, []);
  assert.deepEqual(git.negations, ['分析代码']);
  assert.equal(git.authorization, 'read-only');
  assert.equal(git.confidence, 0.65);
  assert.deepEqual(git.signals, ['project', 'git', 'recent', 'review']);

  const file = parseIncrementalIntent('只检查 src/app.js 的报错，不要修改文件');
  assert.equal(file.goal, 'file-read');
  assert.equal(file.object, 'src/app.js');
  assert.deepEqual(file.arguments.paths, ['src/app.js']);
  assert.deepEqual(file.requiredSlots, ['file_path']);
  assert.deepEqual(file.missingSlots, []);
  assert.ok(file.constraints.length > 0);
  assert.ok(file.negations.includes('修改文件'));
  assert.equal(file.authorization, 'unknown');

  const search = parseIncrementalIntent('搜索 TODO 标记');
  assert.equal(search.goal, 'code-search');
  assert.deepEqual(search.candidateTools, ['files.search']);
  assert.equal(typeof search.arguments.query, 'string');
  assert.deepEqual(search.requiredSlots, ['query']);
  assert.deepEqual(search.missingSlots, []);

  const schemaContext = parseIncrementalIntent('搜索 TODO', {
    slotHints: { 'files.search': ['query', 'scope'] },
  });
  assert.deepEqual(schemaContext.requiredSlots, ['query', 'scope']);
  assert.deepEqual(schemaContext.missingSlots, ['scope']);

  const bounded = parseIncrementalIntent('git log -n 7 最近的提交');
  assert.equal(bounded.goal, 'git-history');
  assert.equal(bounded.arguments.limit, 7);

  const ranged = parseIncrementalIntent('只看 src/app.js 的前 40 行，从第 10 行开始');
  assert.equal(ranged.arguments.limit, 40);
  assert.equal(ranged.arguments.offset, 10);

  const empty = parseIncrementalIntent('   ');
  assert.equal(empty.goal, 'unknown');
  assert.equal(empty.confidence, 0);
  assert.deepEqual(empty.candidateTools, []);
  assert.deepEqual(empty.requiredSlots, []);
  assert.deepEqual(empty.missingSlots, []);
});

test('revision manager emits versioned draft events and cancels on cleared input', () => {
  let clock = 0;
  const bus = new InteractionEventBus({ now: () => ++clock });
  const manager = new InteractionRevisionManager({ bus, maxSessions: 2 });

  const first = manager.observe({ sessionId: 's1', revision: 1, phase: 'plain', text: '帮我看看' });
  assert.equal(first.length, 1);
  assert.equal(first[0].type, 'draft.changed');
  assert.equal(first[0].revision, 1);
  assert.equal(first[0].payload.text, '帮我看看');
  assert.equal(first[0].payload.intent.goal, 'unknown');

  assert.equal(manager.observe({ sessionId: 's1', revision: 1, phase: 'plain', text: '帮我看看' }).length, 0);
  assert.equal(manager.observe({ sessionId: 's1', revision: 0, phase: 'plain', text: 'stale' }).length, 0);

  const second = manager.observe({ sessionId: 's1', revision: 2, phase: 'plain', text: '帮我看看这个项目' });
  assert.equal(second.length, 1);
  assert.equal(second[0].payload.intent.goal, 'project-review');
  assert.ok(second[0].payload.intent.candidateTools.includes('files.list'));

  const third = manager.observe({ sessionId: 's1', revision: 3, phase: 'plain', text: '' });
  assert.deepEqual(third.map((event) => event.type), ['draft.changed', 'draft.cancelled']);
  assert.equal(third[1].payload.reason, 'empty-draft');
  assert.equal(manager.get('s1').chars, 0);

  const finalDraft = manager.observe({
    sessionId: 's1',
    revision: 4,
    phase: 'plain',
    rawPhase: 'plain',
    text: '帮我看看这个项目最近的提交',
  });
  assert.equal(finalDraft.length, 1);
  assert.equal(finalDraft[0].payload.intent.goal, 'git-history');

  const submitted = manager.observe({
    sessionId: 's1',
    revision: 5,
    phase: 'busy',
    rawPhase: 'submitting',
    text: '',
  });
  assert.deepEqual(submitted.map((event) => event.type), ['draft.changed', 'draft.submitted']);
  assert.equal(submitted[1].payload.rawPhase, 'submitting');
  assert.equal(submitted[1].payload.chars, finalDraft[0].payload.chars);
  assert.equal(submitted[1].payload.intent.goal, 'git-history');

  manager.observe({ sessionId: 's2', revision: 1, phase: 'plain', text: '项目' });
  manager.observe({ sessionId: 's3', revision: 1, phase: 'plain', text: '项目' });
  assert.equal(manager.size(), 2);
  assert.equal(manager.get('s1'), null);
  assert.equal(bus.count('s1'), 0);

  manager.clear('s2');
  assert.equal(manager.get('s2'), null);
  assert.equal(bus.count('s2'), 0);
});

test('tool observer emits started/finished for formal calls only and preserves results', async () => {
  let clock = 0;
  const bus = new InteractionEventBus({ now: () => ++clock });
  const manager = new InteractionRevisionManager({ bus });
  manager.observe({ sessionId: 's1', revision: 3, phase: 'plain', text: '帮我看看这个项目最近的提交' });
  const outcomes = [];
  const startedTools = [];
  const observe = createToolInteractionObserver({
    bus,
    revisions: manager,
    onToolStarted: (sessionId, toolName) => startedTools.push({ sessionId, toolName }),
    onToolFinished: (sessionId, toolName, ok) => outcomes.push({ sessionId, toolName, ok }),
  });

  const start = bus.count('s1');
  const result = await observe(
    { name: 'read', id: 'call-1', agent: { id: 's1' } },
    async () => ({ isError: false, value: { ok: true } }),
  );
  assert.equal(result.value.ok, true);
  let events = bus.events('s1').slice(start);
  assert.deepEqual(events.map((event) => event.type), ['tool.started', 'tool.finished']);
  assert.equal(events[0].payload.tool, 'read');
  assert.equal(events[0].payload.callId, 'call-1');
  assert.equal(events[0].revision, 3);
  assert.equal(events[1].payload.ok, true);
  assert.deepEqual(outcomes, [{ sessionId: 's1', toolName: 'read', ok: true }]);
  assert.deepEqual(startedTools, [{ sessionId: 's1', toolName: 'read' }]);

  const beforeError = bus.count('s1');
  await assert.rejects(
    () =>
      observe({ name: 'pwsh', callId: 'call-2', agent: { id: 's1' } }, async () => {
        throw new TypeError('boom');
      }),
    /boom/,
  );
  events = bus.events('s1').slice(beforeError);
  assert.deepEqual(events.map((event) => event.type), ['tool.started', 'tool.finished']);
  assert.equal(events[1].payload.ok, false);
  assert.equal(events[1].payload.error, 'TypeError');
  assert.deepEqual(outcomes[1], { sessionId: 's1', toolName: 'pwsh', ok: false });

  const beforeSpeculation = bus.count('s1');
  let nextCalls = 0;
  await speculation.run({ agentId: 's1' }, () =>
    observe({ name: 'read', agent: { id: 's1' } }, async () => {
      nextCalls += 1;
      return { isError: false };
    }),
  );
  assert.equal(nextCalls, 1);
  assert.equal(bus.count('s1'), beforeSpeculation);
  assert.equal(outcomes.length, 2);
  assert.equal(startedTools.length, 2);
});

test('lifecycle observer maps session and agent status transitions', () => {
  const bus = new InteractionEventBus({ now: () => 1 });
  const manager = new InteractionRevisionManager({ bus });
  manager.observe({ sessionId: 's1', revision: 2, phase: 'plain', text: '检查项目最近提交' });
  const lifecycle = createInteractionLifecycleObservers({ bus, revisions: manager });
  const start = bus.count('s1');

  lifecycle.onSession({ id: 's1' }, 'created');
  let events = bus.events('s1').slice(start);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'session.changed');
  assert.equal(events[0].payload.change, 'created');
  assert.equal(events[0].revision, 2);

  lifecycle.onAgentStatus({ agent: { id: 's1' }, status: 'running' });
  lifecycle.onAgentStatus({ agent: { id: 's1' }, status: 'running' });
  lifecycle.onAgentStatus({ agent: { id: 's1' }, status: 'idle' });
  events = bus.events('s1').slice(start + 1);
  assert.deepEqual(events.map((event) => event.type), ['agent.started', 'agent.finished']);
  assert.equal(events[0].payload.status, 'running');
  assert.equal(events[1].payload.status, 'idle');

  lifecycle.onSession({ id: 's1' }, 'disposed');
  events = bus.events('s1').slice(-1);
  assert.equal(events[0].type, 'session.changed');
  assert.equal(events[0].payload.change, 'disposed');

  const afterDisposed = bus.count('s1');
  lifecycle.onAgentStatus({ agent: { id: 's1' }, status: 42 });
  lifecycle.onSession({}, 'created');
  assert.equal(bus.count('s1'), afterDisposed);
  lifecycle.onAgentDisposed({ id: 's1' });
  lifecycle.dispose();
});

test('model stream observer publishes start/end metadata without chunk content', () => {
  const bus = new InteractionEventBus({ now: () => 5 });
  const manager = new InteractionRevisionManager({ bus });
  manager.observe({ sessionId: 's1', revision: 4, phase: 'plain', text: '检查项目' });
  const observe = createModelStreamObserver({ bus, revisions: manager });
  const before = bus.count('s1');
  observe({ agent: { id: 's1' }, frame: { type: 'start', attemptId: 'a1', revision: 2, turn: 1, step: 1 } });
  observe({ agent: { id: 's1' }, frame: { type: 'chunk', attemptId: 'a1', revision: 2, index: 0, chunk: { type: 'text-delta', text: 'secret' } } });
  observe({ agent: { id: 's1' }, frame: { type: 'end', attemptId: 'a1', revision: 2, outcome: { kind: 'committed' } } });
  observe({ agent: { id: 's1' }, frame: { type: 'end', attemptId: 'a2', revision: 2, outcome: { kind: 'abandoned' } } });
  observe({ agent: { id: 's1' }, frame: null });
  const events = bus.events('s1').slice(before);
  assert.deepEqual(events.map((event) => event.type), ['model.stream.started', 'model.stream.ended', 'model.stream.ended']);
  assert.equal(events[0].revision, 4);
  assert.equal(events[0].payload.attemptId, 'a1');
  assert.equal(events[0].payload.turn, 1);
  assert.equal(events[1].payload.outcome, 'committed');
  assert.equal(events[2].payload.outcome, 'abandoned');
  assert.equal(JSON.stringify(events).includes('secret'), false);
});
