import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createHarnessPrediction } from '../src/prediction/harness-runtime.js';

const a = path.resolve('project-a'), b = path.resolve('project-b'), c = path.resolve('unrelated');
function setup(options = {}) {
  const env = { agents: new Map(), learning: true };
  const config = { maxDraftSessions: 4, idlePrepare: true, nextIntentMode: 'local', maxPrefetch: 2,
    prefetchTimeoutMs: 1000, prefetchEnabled: false, ...options };
  const names = ['glob', 'read', 'check_package', 'workflow'];
  const runtime = createHarnessPrediction({
    config, getAgent: id => env.agents.get(id), learning: () => env.learning,
    tools: { getAll: () => names.map(name => ({ name })) },
    cwdOf: async agent => agent.cwd, drop() {}, schedule() { assert.fail('no speculative execution'); },
  });
  function start(id, turn = 1, cwd = a) {
    const agent = { id, cwd };
    env.agents.set(id, agent);
    runtime.begin(id, turn, '审查不可外传的文件').bind(cwd);
    return agent;
  }
  function train(id, turn, reason = 'completed') {
    const agent = start(id, turn);
    for (const name of ['check_package', 'read']) {
      runtime.observe({ name, agent, toolStep: {} }, { isError: false, value: { path: 'unshared.py' } });
    }
    runtime.finish(id, turn, reason);
    runtime.finish(id, turn, reason);
  }
  return { ...env, names, start, train, runtime, plan: runtime.api.plan, disable: () => { env.learning = false; } };
}

test('learned tool chains use repeated completed tasks, project signals and the current local weekday', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 17, 12) });
  const h = setup();
  h.train('one', 1);
  h.train('one', 2, 'aborted');
  assert.equal((await h.plan(h.start('one', 3))).routine, undefined);
  t.mock.timers.tick(7 * 86400000);
  h.train('one', 4);
  t.mock.timers.tick(7 * 86400000);
  const agent = h.start('one', 5);
  const p = await h.plan(agent);
  assert.equal(p.date, '2026-12-31');
  assert.deepEqual(p.routine, { tools: ['check_package', 'read'], observations: 2 });
  assert.deepEqual(p.candidates[0].reasons, ['history', 'weekday', 'project']);
  assert.equal(p.candidates[0].policy, 'proposal-only');
  p.routine.tools.length = 0;
  t.mock.timers.tick(86400000);
  const next = await h.plan(agent);
  assert.equal(next.date, '2027-01-01');
  assert.deepEqual(next.candidates[0].reasons, ['history', 'project']);
  assert.equal(next.routine.tools.length, 2);
  assert.equal((await h.plan(h.start('two'))).routine, undefined);
  h.disable();
  assert.equal((await h.plan(agent)).routine, undefined);
});

for (const [title, config, same, related] of [
  ['off', { workspaceGroups: [[a, b]] }, false, false],
  ['same workspace', { sharedHistory: true }, true, false],
  ['linked workspaces', { sharedHistory: true, workspaceGroups: [[a, b]] }, true, true],
]) {
  test('cross-session history scope ' + title, async () => {
    const h = setup(config);
    h.train('one', 1);
    h.train('one', 2);
    h.runtime.clear('one');
    const local = await h.plan(h.start('local'));
    assert.equal(!!local.routine, same);
    const plan = await h.plan(h.start('linked', 1, b));
    assert.equal(!!plan.routine, related);
    assert.doesNotMatch(JSON.stringify(plan), /不可外传|unshared|project-a|one"|python/);
    assert.equal((await h.plan(h.start('outside', 1, c))).routine, undefined);
    h.runtime.clearAll();
    assert.equal((await h.plan(h.start('fresh'))).routine, undefined);
  });
}

test('pending scope checks cannot publish into replaced, evicted, or closed sessions', async () => {
  const h = setup({ maxDraftSessions: 1 });
  const agent = h.start('one');
  const pending = h.plan(agent);
  h.start('one', 2);
  assert.equal(await pending, undefined);
  const stale = h.runtime.begin('one', 3, '审查文件');
  const fresh = h.start('two');
  assert.equal(stale.bind(a), undefined);
  assert.equal(h.runtime.api.stats().sessions, 1);
  h.runtime.close();
  assert.equal(await h.plan(fresh), undefined);
  assert.equal(h.runtime.begin('new', 4, '审查文件'), undefined);
});

test('a pre-step prediction scores the next real successful call only once without sending extra context', async () => {
  const h = setup();
  const agent = h.start('one');
  const decision = { kind: 'enter', messages: [] };
  for (let i = 0; i < 2; i++) {
    assert.equal(await h.runtime.preStep({ agent, turn: 1, step: 1 }, decision), decision);
    h.runtime.observe({ agent, name: 'read', toolStep: {} }, { isError: false });
  }
  const { forecasts, matches, contexts } = h.runtime.api.stats();
  assert.deepEqual({ forecasts, matches, contexts }, { forecasts: 1, matches: 1, contexts: 0 });
});

test('a burst on one date is not weekly recurrence and a missing capability invalidates the whole routine', async () => {
  const h = setup();
  for (let turn = 1; turn <= 2; turn++) {
    const agent = h.start('one', turn);
    for (const name of ['glob', 'check_package', 'read']) {
      h.runtime.observe({ agent, name, toolStep: {} }, { isError: false });
    }
    h.runtime.finish('one', turn, 'completed');
  }
  const agent = h.start('one', 3);
  const p = await h.plan(agent);
  assert.deepEqual(p.routine.tools, ['glob', 'check_package', 'read']);
  assert.ok(!p.candidates[0].reasons.includes('weekday'));
  h.names.splice(h.names.indexOf('check_package'), 1);
  assert.equal((await h.plan(agent)).routine, undefined);
});

function contextEnv(config = {}, services = {}) {
  const agent = { id: 'active', cwd: a, session: { header: { id: 'active', cwd: a } } };
  const runtime = createHarnessPrediction({
    config: { maxDraftSessions: 4, idlePrepare: true, nextIntentMode: 'local', maxPrefetch: 2,
      prefetchTimeoutMs: 1000, prefetchEnabled: false, ...config },
    learning: () => true, getAgent: id => agent.id === id ? agent : undefined,
    getService: key => services[key], cwdOf: async who => who.cwd, drop() {},
    tools: { getAll: () => ['read', 'glob', 'session_search', 'subagent', 'workflow', 'team_task_create',
      'cordis_inspect', 'plugin_install'].map(name => ({ name })) },
  });
  const start = (turn = 1, text = '审查上次对话「导出格式」') => runtime.begin(agent.id, turn, text).bind(agent.cwd);
  const step = (step, turn = 1, model = 'demo') => runtime.preStep({ agent, turn, step,
    modelSelection: { provider: 'test', model } }, { kind: 'enter', messages: [] });
  return { agent, start, step, runtime, plan: () => runtime.api.plan(agent), recall: () => runtime.api.recall(agent) };
}

function priorHit(id, patch, cwd = a) {
  return { header: { id, cwd }, bestMatch: { sessionId: id, type: 'user/message', seq: 8,
    surface: 'current', snippet: '上次决定导出格式使用表格', ...patch } };
}

test('opt-in retrieval checks the workspace and visible event, returns provenance and keeps excerpts local', async () => {
  let request;
  const services = { sessionQuery: { async searchSessions(q) {
    request = q;
    return { items: [priorHit('active'), priorHit('wrong', {}, b), priorHit('hidden', { surface: 'shadowed' }),
      priorHit('sensitive', { snippet: '导出格式 密码123' }), priorHit('forged', { sessionId: 'different' }), priorHit('prior')] };
  } } };
  const h = contextEnv({ historySearch: true, workspaceGroups: [[a, b]], harnessContext: true }, services);
  h.start();
  const refs = await h.recall();
  assert.deepEqual(request.sessionFilters, [{ kind: 'cwd', values: [a] }]);
  assert.equal(request.query, '导出格式');
  assert.equal(refs.length, 1);
  assert.equal(refs[0].sessionId, 'prior');
  assert.equal(refs[0].seq, 8);
  assert.match(refs[0].excerpt, /导出格式/);
  refs[0].excerpt = 'corrupt';
  assert.doesNotMatch((await h.recall())[0].excerpt, /corrupt/);
  const p = await h.plan();
  assert.deepEqual(p.priorActions, ['table']);
  const ctx = await h.step(1);
  assert.match(ctx.messages[0].content[0].text, /priorActions/);
  assert.doesNotMatch(JSON.stringify([ctx, p, h.runtime.api.stats()]), /导出格式|上次决定|"prior"/);
  services.sessionQuery = undefined;
  assert.deepEqual(await h.recall(), []);
});

test('history search requires explicit scope and topic, cancels a replaced turn and ignores late results', async () => {
  let calls = 0, release, signal;
  const services = { sessionQuery: { searchSessions(q, exec) {
    calls++; signal = exec.signal;
    return new Promise(resolve => { release = resolve; });
  } } };
  contextEnv({ sharedHistory: true }, services).start();
  const h = contextEnv({ historySearch: true }, services);
  h.start(1, '不要检索上次对话「导出格式」');
  h.start(2, '查看历史记录');
  h.start(3, '上次对话「密码」');
  h.agent.session.header.cwd = b;
  h.start(4);
  assert.equal(calls, 0);
  h.agent.session.header.cwd = a;
  h.start(5);
  assert.equal(calls, 1);
  h.start(6, '换个任务');
  assert.equal(signal.aborted, true);
  release({ items: [priorHit('prior')] });
  assert.deepEqual(await h.recall(), []);
});

test('pressure prediction shortens then suppresses optional context, never pruning by default', async () => {
  let used = 5800, prunes = 0;
  const h = contextEnv({ harnessContext: true }, {
    tokenMeter: { contextPressure: () => ({ pressureTokens: used, contextWindow: 10000 }) },
    toolResultPruner: { pruneSession() { prunes++; } },
  });
  h.start();
  await h.step(1);
  h.runtime.finish('active', 1, 'completed');
  h.start(2);
  used = 7400;
  const decision = await h.step(1, 2);
  const p = await h.plan();
  assert.deepEqual(p.pressure, { used: 7400, capacity: 10000, forecast: 9000, growth: 1600, mode: 'prepare' });
  assert.ok(p.compact);
  assert.doesNotMatch(decision.messages[0].content[0].text, /stages/);
  h.runtime.finish('active', 2, 'completed');
  h.start(3);
  used = 9500;
  assert.deepEqual((await h.step(1, 3)).messages, []);
  assert.equal(prunes, 0);
  used = 1000;
  await h.step(2, 3);
  assert.equal((await h.plan()).pressure.growth, 0);
  used = 7200;
  await h.step(3, 3, 'other');
  assert.equal((await h.plan()).pressure.mode, 'normal');
});

test('host pruning is explicit, at most once per turn, and a partial failure never rejects a model step', async () => {
  let prunes = 0;
  const h = contextEnv({ predictivePruning: true }, {
    tokenMeter: { contextPressure: () => ({ pressureTokens: 9100, contextWindow: 10000 }) },
    toolResultPruner: { pruneSession(session) {
      prunes++;
      if (prunes === 1) throw new Error('partial host failure');
      return { pruned: [2, 3] };
    } },
  });
  h.start();
  assert.equal((await h.step(1)).kind, 'enter');
  await h.step(2);
  assert.equal(prunes, 1);
  h.start(2);
  await h.step(1, 2);
  assert.equal(h.runtime.api.stats().pruned, 2);
});

test('a late index can feed step two, with fresh Cordis proxies and explicit service revocation', async () => {
  let complete;
  const original = { searchSessions: () => new Promise(resolve => { complete = resolve; }) };
  const h = contextEnv({ historySearch: true, harnessContext: true }, {
    get sessionQuery() { return new Proxy(original, {}); },
  });
  h.start();
  assert.deepEqual((await h.step(1)).messages, []);
  complete({ items: [priorHit('previous')] });
  await new Promise(resolve => setImmediate(resolve));
  assert.match((await h.step(2)).messages[0].content[0].text, /priorActions/);
  assert.deepEqual((await h.step(3)).messages, []);
  h.runtime.revokeHistory();
  assert.deepEqual(await h.recall(), []);
});

test('host disabled index and host failures never trigger alternate file scans', async () => {
  let calls = 0;
  const h = contextEnv({ historySearch: true }, {
    sessionQuery: { config: { openAt: 'never' }, searchSessions() { calls++; } },
  });
  h.start();
  assert.equal(calls, 0);
  assert.deepEqual(await h.recall(), []);
  const failing = contextEnv({ historySearch: true }, {
    sessionQuery: { async searchSessions() { throw new Error('offline'); } },
  });
  failing.start();
  assert.deepEqual(await failing.recall(), []);
});

test('team and plugin planning separates independent tasks from validation without starting anything', async () => {
  const h = contextEnv();
  h.start(1, '团队工作流，前端和后端并行，最后回归测试和评审。安装插件 @example/reports');
  const p = await h.plan();
  assert.deepEqual(p.team.parallel, ['frontend', 'backend']);
  assert.deepEqual(p.team.after, ['validation', 'review']);
  assert.equal(p.team.size, 4);
  assert.equal(p.team.capability, 'team_task_create');
  assert.equal(p.plugin.package, '@example/reports');
  assert.equal(p.plugin.checks.at(-1), 'confirmation');
  assert.equal(p.workflow.available, true);
  assert.ok([p.workflow, p.team, p.plugin].every(x => x.policy === 'proposal-only'));
  h.start(2, '不要开启团队');
  assert.equal(await h.plan(), undefined);
});

test('only observed complete workspace manifests inside an explicit group influence ranking', async () => {
  const h = setup({ sharedHistory: true, workspaceGroups: [[a, b]] });
  const send = (agent, text, totalLines = 1) => h.runtime.observe({ name: 'read', agent, toolStep: {} },
    { isError: false, value: { path: path.join(agent.cwd, 'package.json'), offset: 1,
      lines: [{ number: 1, text }], totalLines } });
  const server = h.start('server');
  send(server, '{"name":"@local/server"}');
  h.runtime.finish('server', 1, 'completed');
  h.train('history', 1);
  h.train('history', 2);
  const app = h.start('app', 1, b);
  const manifest = '{"name":"desktop","dependencies":{"@local/server":"workspace:*"}}';
  send(app, manifest, 2);
  assert.equal((await h.plan(app)).workspace, undefined);
  send(app, manifest);
  const plan = await h.plan(app);
  assert.deepEqual(plan.workspace, { dependencies: 1, dependents: 0 });
  assert.deepEqual((await h.plan(server)).workspace, { dependencies: 0, dependents: 1 });
  assert.doesNotMatch(JSON.stringify(plan), /@local|desktop|project-a/);
  const other = h.start('other', 1, c);
  send(other, manifest);
  assert.equal((await h.plan(other)).workspace, undefined);
  h.runtime.observe({ name: 'edit', agent: app, toolStep: {} }, { isError: false });
  assert.equal((await h.plan(app)).workspace, undefined);
});

test('confirmed per-task preferences persist, stay scoped, can be corrected, forgotten and cleared', async () => {
  let persisted = {};
  const services = { storageDomain: { async open(spec) {
    assert.equal(spec.name, 'speculative_preferences');
    return { global: { get: () => spec.global.schema.parse(persisted),
      set: async data => { persisted = spec.global.schema.parse(data); } }, close() {} };
  } } };
  const change = (h, action, fields = {}) => h.runtime.api.setPreference(h.agent,
    { tool: 'subagent', action, turn: 1, confirm: true, ...fields });
  const off = contextEnv({}, services);
  off.start();
  assert.equal(await change(off, 'prefer'), 'disabled');
  const h = contextEnv({ persistentLearning: true }, services);
  h.start();
  assert.equal(await change(h, 'prefer', { confirm: false }), 'invalid');
  assert.equal(await change(h, 'prefer', { turn: 0 }), 'stale');
  assert.equal(await change(h, 'prefer', { tool: 'uninstalled' }), 'stale');
  assert.equal(await change(h, 'prefer'), 'ok');
  assert.equal((await h.plan()).candidates[0].name, 'subagent');
  assert.doesNotMatch(JSON.stringify(persisted), /导出格式|project-a/);
  h.runtime.close();
  const resumed = contextEnv({ persistentLearning: true }, services);
  resumed.start();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await resumed.plan()).candidates[0].name, 'subagent');
  assert.equal(await change(resumed, 'avoid'), 'ok');
  assert.ok(!(await resumed.plan()).candidates.some(x => x.name === 'subagent'));
  assert.equal(await change(resumed, 'forget'), 'ok');
  assert.deepEqual(persisted, {});
  assert.equal(await change(resumed, 'prefer'), 'ok');
  const separate = contextEnv({ persistentLearning: true }, services);
  separate.agent.cwd = b;
  separate.start();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual((await separate.plan()).preferences, []);
  resumed.runtime.clearAll();
  await resumed.runtime.clearPreferences();
  assert.deepEqual(persisted, {});
});

test('a generic word in a summary cannot outrank a task-specific skill name', async () => {
  const h = contextEnv();
  const original = { kind: 'enter', messages: [{ source: { kind: 'skill-catalog', entries: [
    { name: 'timer', description: 'Run in a previous session for review' },
    { name: 'review', description: 'Review the code' },
  ] } }] };
  const tools = { getAll: () => [{ name: 'skill' }] };
  const runtime = createHarnessPrediction({ config: { maxDraftSessions: 2, idlePrepare: true, nextIntentMode: 'local',
    prefetchTimeoutMs: 1000 }, getAgent: () => h.agent, cwdOf: async () => a, learning: () => false, tools });
  runtime.begin(h.agent.id, 1, 'Review the previous session').bind(a);
  await runtime.preStep({ agent: h.agent, turn: 1, step: 1 }, original);
  assert.deepEqual((await runtime.api.plan(h.agent)).skills, ['review']);
});

test('an unstable DSH persistence snapshot gets one bounded retry, and permission failures get none', async () => {
  const unstable = Object.assign(new Error('session-search persistence observation did not stabilize after one retry'),
    { code: 'SESSION_QUERY_PERSISTENCE_FAILED' });
  let calls = 0, firstSignal;
  const h = contextEnv({ historySearch: true }, { sessionQuery: {
    async searchSessions(q, { signal }) {
      calls++;
      if (calls === 1) { firstSignal = signal; throw unstable; }
      assert.equal(firstSignal, signal);
      return { items: [priorHit('old')] };
    },
  } });
  h.start();
  await new Promise(resolve => setTimeout(resolve, 380));
  assert.equal(calls, 2);
  assert.equal((await h.recall()).length, 1);
  let denied = 0, failed = 0;
  contextEnv({ historySearch: true }, { sessionQuery: {
    async searchSessions() { denied++; throw Object.assign(new Error('permission denied'), { code: 'SESSION_QUERY_UNAUTHORIZED' }); },
  } }).start();
  contextEnv({ historySearch: true }, { sessionQuery: {
    async searchSessions() { failed++; throw unstable; },
  } }).start();
  await new Promise(resolve => setTimeout(resolve, 650));
  assert.equal(denied, 1);
  assert.equal(failed, 2);
});

test('deferred context can use an already scheduled third step under pressure without leaking excerpts', async () => {
  let complete;
  const h = contextEnv({ historySearch: true, harnessContext: true }, {
    sessionQuery: { searchSessions: () => new Promise(resolve => { complete = resolve; }) },
    tokenMeter: { contextPressure: () => ({ pressureTokens: 8100, contextWindow: 10000 }) },
  });
  h.start();
  assert.deepEqual((await h.step(1)).messages, []);
  assert.deepEqual((await h.step(2)).messages, []);
  complete({ items: [priorHit('old')] });
  await new Promise(resolve => setImmediate(resolve));
  const message = (await h.step(3)).messages[0];
  assert.match(message.content[0].text, /priorActions/);
  assert.doesNotMatch(message.content[0].text, /导出格式|stages/);
  assert.deepEqual((await h.step(4)).messages, []);
});

test('2.1 recovery requires a resume request, visible tools and matching workspace', async () => {
  const h = setup({ sharedHistory: true, workspaceGroups: [[a, b]] });
  const agent = h.start('one');
  h.runtime.observe({ agent, name: 'read', toolStep: {} }, { isError: false });
  h.runtime.finish('one', 1, 'aborted');
  h.runtime.begin('one', 2, '继续').bind(a);
  assert.deepEqual((await h.plan(agent)).recovery, { policy: 'proposal-only', source: 'interrupted', tools: ['read'] });
  h.train('two', 1);
  const other = h.start('three');
  assert.equal((await h.plan(other)).recovery, undefined);
  h.runtime.begin('three', 2, 'resume').bind(a);
  assert.deepEqual((await h.plan(other)).recovery.tools, ['check_package', 'read']);
  const different = h.start('four', 1, b);
  h.runtime.begin('four', 2, '继续').bind(b);
  assert.equal((await h.plan(different)).recovery, undefined);
  h.disable();
  assert.equal((await h.plan(other)).recovery, undefined);
});

test('2.1 errors offer available alternatives and never retry a failed tool', async () => {
  const h = setup();
  const agent = h.start('one');
  h.runtime.observe({ agent, name: 'read', toolStep: {} }, { isError: true, value: 'private' });
  const p = await h.plan(agent);
  assert.deepEqual(p.fallback, { policy: 'proposal-only', failed: 'read', alternatives: ['glob'] });
  assert.equal(p.candidates[0].name, 'glob');
  assert.ok(p.candidates[0].reasons.includes('alternative'));
  assert.doesNotMatch(JSON.stringify(p), /private/);
  h.names.shift();
  assert.deepEqual((await h.plan(agent)).fallback.alternatives, []);
  h.runtime.observe({ agent, name: 'read', toolStep: {} }, { isError: false });
  assert.equal((await h.plan(agent)).fallback, undefined);
});

test('2.1 observed imports must connect a local test and a concrete module within the read budget', async () => {
  const { testReferences, localCode, changedPaths } = await import('../src/planning/test-references.js');
  const ref = (file, text, number = 1) => testReferences(a, 'read', { path: file, lines: [{ number, text }] });
  assert.equal(ref('tests/test_orders.py', 'from app.orders import total')[0].dependency, 'app/orders.py');
  assert.equal(ref('src/view.spec.tsx', "import View from './view.tsx'")[0].dependency, 'src/view.tsx');
  assert.equal(ref('test/code.cjs', "const f = require('../lib/code.js')")[0].dependency, 'lib/code.js');
  for (const raw of ['../tests/test.py', 'node_modules/test/source.js', '.env/test.js', 'test/private.js',
    path.join(b, 'test/other.ts'), 'test/secret.py', 'test/fixture.json']) assert.equal(localCode(a, raw), undefined);
  for (const rows of [
    ref('src/index.js', "import './feature.js'"),
    ref('test/index.js', "import '../../outside.js'"),
    ref('test/index.js', "import '../feature.js'", 129),
    ref('test/index.js', "import '../feature'"),
    ref('test/index.js', "// import '../feature.js'"),
  ]) assert.deepEqual(rows, []);
  assert.deepEqual(changedPaths('str_replace_editor', { command: 'insert', path: 'x.py' }), ['x.py']);
  assert.equal(changedPaths('str_replace_editor', { command: 'view', path: 'x.py' }), undefined);
  assert.deepEqual(changedPaths('apply_patch', {}, { phase: 'commit', operations: [
    { status: 'completed', kind: 'move', path: 'old.js', destination: 'new.js' },
    { status: 'failed', kind: 'add', path: 'lost.js' },
  ] }), ['new.js']);
});

test('2.2 a manifest predicts verification and a matching skill, withholding raw scripts and package names', async () => {
  const h = setup();
  h.names.push('skill');
  const agent = h.start('one');
  h.runtime.begin('one', 2, '开始开发 V2.2').bind(a);
  const send = (totalLines = 1) => h.runtime.observe({ name: 'read', agent, toolStep: {} }, { isError: false,
    value: { path: path.join(a, 'package.json'), offset: 1, totalLines, lines: [{ number: 1, text: JSON.stringify({
      name: '@internal/payments', dependencies: { '@internal/other': 'workspace:*' },
      scripts: { test: 'private command', lint: 'private tool', deploy: 'publish' },
    }) }] } });
  send();
  await h.runtime.preStep({ agent, turn: 2, step: 1 }, { kind: 'enter', messages: [
    { source: { kind: 'skill-catalog', entries: [{ name: 'regression-checks', description: 'test coverage' }] } },
  ] });
  const plan = await h.plan(agent);
  assert.equal(plan.project.phase, 'implementation');
  assert.deepEqual(plan.project.scripts, ['test', 'lint']);
  assert.equal(plan.project.dependencies, 1);
  assert.equal(plan.next.reason, 'project-tests');
  assert.equal(plan.routes[0].kind, 'skill');
  assert.equal(plan.routes[0].subject, 'regression-checks');
  assert.ok(plan.context.some(row => row.kind === 'skill'));
  assert.doesNotMatch(JSON.stringify(plan), /private|payments|@internal|publish/);
  h.names.pop();
  assert.ok(!(await h.plan(agent)).routes.some(r => r.kind === 'skill'));
  send(2);
  assert.equal((await h.plan(agent)).next, undefined);
  send();
  h.runtime.observe({ name: 'apply_patch', agent, toolStep: {} }, { isError: false,
    value: { phase: 'commit', cancelled: true, operations: [] } });
  assert.deepEqual((await h.plan(agent)).project.unresolved, []);
});

test('2.2 orchestration prioritizes inspection, keeps side effects tentative and narrows to safe alternatives on error', async () => {
  const h = contextEnv();
  h.start(1, '团队工作流，前端后端并行测试，安装插件 @example/reports');
  const p = await h.plan();
  assert.deepEqual(p.routes.slice(0, 3).map(r => r.kind), ['plugin', 'team', 'workflow']);
  assert.equal(p.routes[0].capability, 'cordis_inspect');
  assert.equal(p.routes.at(-1).capability, 'plugin_install');
  assert.ok(p.routes.every(r => r.policy === 'proposal-only'));
  h.runtime.observe({ agent: h.agent, name: 'read', toolStep: {} }, { isError: true });
  const failed = await h.plan();
  assert.equal(failed.project.phase, 'blocked');
  assert.equal(failed.next.task, 'propose-fix');
  assert.deepEqual(failed.routes.map(r => r.capability), ['glob']);
  assert.equal(failed.context[0].kind, 'failure');
  assert.deepEqual(failed.project.unresolved, ['inspect-failure']);
});

test('2.2 compact context and read decisions track real pressure, and a different directory loses session state', async () => {
  let used = 8200;
  const h = contextEnv({ harnessContext: true, prefetchEnabled: true }, {
    tokenMeter: { contextPressure: () => ({ pressureTokens: used, contextWindow: 10000 }) },
  });
  h.start(1, '审查发布条件并制定团队工作流');
  const d = await h.step(1);
  assert.ok(d.messages[0].content[0].text.split('\n')[2].length <= 160);
  const plan = await h.plan();
  assert.equal(plan.budget.paths[0].concurrency, 1);
  assert.ok(plan.context.length <= 2);
  used = 9500;
  await h.step(2);
  const p = await h.plan();
  assert.deepEqual(p.context, []);
  assert.equal(p.budget.paths[0].reason, 'context-pressure');
  h.agent.cwd = c;
  assert.equal(await h.plan(), undefined);
});

test('2.2 acknowledged continuation after interruption keeps open work and clears it on fresh evidence', async () => {
  const h = contextEnv({ harnessContext: true });
  h.start(1, '开始开发 V2.2');
  h.runtime.observe({ agent: h.agent, name: 'read', toolStep: {} }, { isError: true });
  h.runtime.finish('active', 1, 'aborted');
  h.start(2, '继续');
  const p = await h.plan();
  assert.equal(p.next.task, 'propose-fix');
  assert.ok(p.project.unresolved.includes('review-interruption'));
  assert.equal(p.project.phase, 'blocked');
  assert.match((await h.step(1, 2)).messages[0].content[0].text, /propose-fix/);
  h.runtime.observe({ agent: h.agent, name: 'glob', toolStep: {} }, { isError: false });
  assert.deepEqual((await h.plan()).project.unresolved, []);
});

test('2.2 route ranking runs with context off, credits the first successful choice at most once', async () => {
  const h = contextEnv();
  h.start(1, '团队工作流，前端和后端并行测试');
  assert.deepEqual((await h.step(1)).messages, []);
  assert.equal((await h.plan()).routes[0].capability, 'team_task_create');
  for (const name of ['team_task_create', 'team_task_create']) {
    h.runtime.observe({ agent: h.agent, name, toolStep: {} }, { isError: false });
  }
  assert.equal(h.runtime.api.stats().routeMatches, 1);
  assert.equal(h.runtime.api.stats().routePredictions, 1);
  assert.equal(h.runtime.api.stats().contexts, 0);
});

test('2.2 interrupted or unrelated projects do not train the handoff even with shared history', async () => {
  const h = setup({ sharedHistory: true, workspaceGroups: [[a, b]] });
  const agent = h.start('one');
  let turn = 1;
  for (const [text, reason] of [['开始开发 V1', 'completed'], ['回归测试', 'aborted'], ['开始开发 V2', 'completed'],
    ['回归测试', 'completed'], ['开始开发 V3', 'completed']]) {
    h.runtime.begin(agent.id, ++turn, text).bind(a);
    h.runtime.finish(agent.id, turn, reason);
  }
  assert.equal((await h.plan(agent)).next, undefined);
  h.runtime.begin(agent.id, ++turn, '回归测试').bind(a);
  h.runtime.finish(agent.id, turn, 'completed');
  h.runtime.begin(agent.id, ++turn, '开始开发 V4').bind(a);
  assert.equal((await h.plan(agent)).next.task, 'tests');
  const other = h.start('another', 1, b);
  h.runtime.begin(other.id, 2, '开始开发 V5').bind(b);
  assert.equal((await h.plan(other)).next, undefined);
  h.disable();
  assert.equal((await h.plan(agent)).next, undefined);
});

test('2.4 a conflicting edit pauses a speculative read without interrupting the turn, erasure allows fresh work', async () => {
  const agent = { id: 'live', cwd: a };
  const jobs = [];
  const runtime = createHarnessPrediction({
    config: { maxDraftSessions: 4, idlePrepare: true, nextIntentMode: 'local', maxPrefetch: 2,
      prefetchTimeoutMs: 1000, prefetchEnabled: true },
    getAgent: () => agent, learning: () => true, tools: { getAll: () => [{ name: 'read' }] },
    cwdOf: async () => agent.cwd, drop() {},
    schedule(snapshot) {
      jobs.push(snapshot);
      return new Promise(resolve => snapshot.signal.addEventListener('abort', () => resolve(undefined)));
    },
  });
  runtime.begin('live', 1, '准备发布').bind(a);
  async function glob(file) {
    runtime.observe({ agent, name: 'glob', toolStep: {} }, { isError: false, value: { root: '.', paths: [file] } });
    await new Promise(resolve => setImmediate(resolve));
  }
  await glob('app.js');
  assert.equal(jobs.length, 1);
  const draft = { sessionId: 'live', phase: 'plain', rawPhase: 'plain', text: '先不要发布' };
  assert.equal(runtime.edit(draft), true);
  assert.equal(jobs[0].signal.aborted, true);
  await glob('next.js');
  assert.equal(jobs.length, 1);
  assert.equal((await runtime.api.plan(agent)).turn, 1);
  runtime.edit({ ...draft, text: '' });
  await glob('next.js');
  assert.equal(jobs.length, 2);
  await runtime.close();
});
