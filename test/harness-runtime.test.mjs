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

// A proposal is built from confirmed task signals, before the next input exists.
test('a prepared handoff survives only an exact next claim and records formal outcomes separately', async () => {
  const h = setup({ harnessContext: true });
  const r = h.runtime, a1 = h.start('one');
  h.names.push('edit', 'skill');
  r.begin('one', 2, '实现功能 PRIVATE_SOURCE').bind(a);
  const messages = [{ source: { kind: 'skill-catalog', entries: [{ name: 'code-review', description: 'review PRIVATE_DESC' }] } }];
  await r.preStep({ agent: a1, turn: 2, step: 1 }, { kind: 'enter', messages });
  r.observe({ name: 'edit', agent: a1, toolStep: {}, arguments: { file_path: 'private.js' } }, { isError: false, value: { path: 'private.js' } });
  assert.equal((await h.plan(a1)).handoff, undefined);
  r.finish('one', 2, 'completed');
  assert.equal(r.api.stats().handoffsPrepared, 1);
  const packet = await r.api.handoff(a1);
  assert.equal(packet.task, 'review');
  assert.equal(packet.skill, 'code-review');
  assert.equal(packet.reason, 'local-change');
  assert.ok(packet.tools.includes('read'));
  assert.match(packet.draft.zh, /审查/);
  assert.doesNotMatch(JSON.stringify(packet), /private/i);
  packet.tools.length = 0;
  assert.ok((await h.plan(a1)).handoff.tools.includes('read'));
  assert.equal(r.api.stats().handoffsConfirmed, 0);
  const run = r.begin('one', 3, packet.draft.zh);
  assert.equal(r.api.stats().handoffsConfirmed, 0);
  run.bind(a);
  assert.equal(r.api.stats().handoffsConfirmed, 1);
  const decision = await r.preStep({ agent: a1, turn: 3, step: 1 }, { kind: 'enter', messages: [] });
  assert.match(JSON.stringify(decision), /handoff/);
  assert.equal((await h.plan(a1)).receipt.status, 'pending');
  r.observe({ name: 'read', agent: a1, toolStep: {} }, { isError: false, value: { path: 'other.js' } });
  assert.equal((await h.plan(a1)).receipt.observed, 0);
  r.observe({ name: 'read', agent: a1, toolStep: {} }, { isError: false, value: { path: 'private.js' } });
  r.finish('one', 3, 'completed');
  assert.equal((await h.plan(a1)).receipt.status, 'observed');
  assert.equal(r.api.stats().handoffsObserved, 1);
  assert.equal((await h.plan(a1)).handoff, undefined);
});

test('handoff expires, rejects changed tools, workspace, owner, edits and cancelled turns', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 12345678 });
  for (const which of ['expiry', 'workspace', 'owner', 'edit', 'tools', 'cancel', 'private', 'skipped', 'permission']) {
    const h = setup({ dialogueMode: which === 'private' ? 'private' : 'local' });
    const r = h.runtime, agent = h.start('one');
    r.begin('one', 2, 'release').bind(a);
    r.finish('one', 2, which === 'cancel' ? 'aborted' : 'completed');
    const p = await r.api.handoff(agent);
    if (which === 'cancel' || which === 'private') { assert.equal(p, undefined); continue; }
    assert.ok(p);
    if (which === 'expiry') t.mock.timers.tick(300001);
    if (which === 'tools') h.names.splice(h.names.indexOf('read'), 1);
    if (which === 'owner') h.agents.set('one', { ...agent });
    if (which === 'permission') r.invalidateHandoffs('one');
    if (!['workspace', 'edit', 'skipped'].includes(which)) assert.equal(await r.api.handoff(agent), undefined, which);
    r.begin('one', which === 'skipped' ? 4 : 3, p.draft.en + (which === 'edit' ? ' instead' : '')).bind(which === 'workspace' ? b : a);
    assert.equal(r.api.stats().handoffsConfirmed, 0, which);
  }
});

test('handoff outlines available workflow and team but never invokes them', async () => {
  const h = setup();
  h.names.push('subagent');
  const r = h.runtime, agent = h.start('one');
  r.begin('one', 2, '团队工作流，前端和后端并行，最后审查').bind(a);
  r.finish('one', 2, 'completed');
  const view = await r.api.handoff(agent);
  assert.deepEqual(view.team.parallel, ['frontend', 'backend']);
  assert.ok(view.team.after.includes('review'));
  assert.ok(view.workflow.includes('review-outputs'));
  assert.equal(view.policy, 'proposal-only');
  assert.match(view.draft.en, /plan/i);
  assert.equal(r.api.stats().handoffsConfirmed, 0);
  r.begin('one', 3, view.draft.en).bind(a);
  const active = await h.plan(agent);
  assert.deepEqual(active.team, view.team);
  assert.deepEqual(active.workflow.steps, view.workflow);
  assert.equal(active.workflow.source, 'confirmed-handoff');
  assert.deepEqual(active.context[0], { kind: 'confirmed-handoff', task: 'team' });
  assert.ok(active.routes.every(item => item.policy === 'proposal-only'));
  h.names.splice(h.names.indexOf('subagent'), 1);
  assert.equal((await h.plan(agent)).team?.capability, undefined);
});

test('2.5 tools must report matching results, never credit failures, stale reads or interrupted work', async () => {
  for (const status of ['failed', 'interrupted', 'unverified', 'invalidated', 'observed']) {
    const h = setup(), r = h.runtime, agent = h.start('verify');
    const tool = (name, file, isError = false) => r.observe({ name, agent, toolStep: {}, arguments: { file_path: file } },
      { value: isError ? {} : { path: file }, isError });
    r.begin(agent.id, 2, '开始开发 V2.5').bind(a);
    tool('edit', 'secret-name.js');
    r.finish(agent.id, 2, 'completed');
    const p = await r.api.handoff(agent);
    assert.match(p.draft.zh, /V2\.5/);
    assert.doesNotMatch(JSON.stringify(p), /secret-name/);
    r.begin(agent.id, 3, p.draft.en).bind(a);
    tool('read', status === 'unverified' ? 'unrelated.js' : 'secret-name.js', status === 'failed');
    if (status === 'invalidated') tool('edit', 'secret-name.js');
    r.finish(agent.id, 3, status === 'interrupted' ? 'aborted' : 'completed');
    const receipt = await r.api.receipt(agent);
    assert.equal(receipt.status, status);
    assert.equal(r.api.stats().handoffsObserved, Number(status === 'observed'));
    assert.doesNotMatch(JSON.stringify(receipt), /secret-name/);
  }
});

test('2.5 a failed tool prepares diagnosis, revoked skill and unsafe messages cannot enter a handoff', async () => {
  const h = setup({ harnessContext: true }), r = h.runtime, agent = h.start('recover');
  h.names.push('skill');
  r.observe({ name: 'read', agent, toolStep: {} }, { isError: true, value: 'SECRET CONTENT' });
  r.finish(agent.id, 1, 'completed');
  const p = await r.api.handoff(agent);
  assert.equal(p.task, 'propose-fix');
  assert.deepEqual(p.tools, ['glob']);
  assert.equal(JSON.stringify(p).includes('SECRET'), false);
  r.begin(agent.id, 2, '不要发布 V2.5').bind(a);
  r.finish(agent.id, 2, 'completed');
  assert.equal(await r.api.handoff(agent), undefined);
  r.begin(agent.id, 3, 'release V2.5').bind(a);
  await r.preStep({ agent, turn: 3, step: 1 }, { kind: 'enter', messages: [
    { source: { kind: 'skill-catalog', entries: [{ name: 'code-review' }] } },
  ] });
  r.finish(agent.id, 3, 'completed');
  const release = await r.api.handoff(agent);
  assert.equal(release.skill, 'code-review');
  r.begin(agent.id, 4, release.draft.en).bind(a);
  const step = await r.preStep({ agent, turn: 4, step: 1 }, { kind: 'enter', messages: [
    { source: { kind: 'skill-catalog', entries: [] } },
  ] });
  assert.doesNotMatch(JSON.stringify(step), /code-review|SECRET/);
  assert.match(JSON.stringify(step), /V2\.5/);
});

test('2.5 project test signals and repeated successful transitions project a workflow for the next task', async () => {
  const h = setup(), r = h.runtime, agent = h.start('series');
  for (let turn = 2; turn <= 6; turn++) {
    r.begin(agent.id, turn, turn % 2 ? 'Run tests' : 'Implement feature').bind(a);
    for (const name of ['glob', 'read']) r.observe({ name, agent, toolStep: {} },
      { isError: false, value: { path: 'test/example.test.js', paths: ['test/example.test.js'] } });
    r.finish(agent.id, turn, 'completed');
    if (turn === 2) assert.equal((await r.api.handoff(agent))?.reason, 'project-tests');
  }
  const p = await r.api.handoff(agent);
  assert.equal(p.task, 'tests');
  assert.equal(p.reason, 'completed-sequence');
  assert.deepEqual(p.workflow, ['glob', 'read']);
  h.disable();
  assert.equal(await r.api.handoff(agent), undefined);
});

test('2.5 confirmed context shares only projected labels within pressure limits', async () => {
  for (const used of [2500, 8100, 9500]) {
    const h = contextEnv({ harnessContext: true }, {
      tokenMeter: { contextPressure: () => ({ pressureTokens: used, contextWindow: 10000 }) },
    });
    h.start(1, '团队工作流 V2.5，前端和后端并行，审查 PRIVATE_PROJECT');
    h.runtime.finish('active', 1, 'completed');
    const packet = await h.runtime.api.handoff(h.agent);
    h.start(2, packet.draft.zh);
    const { messages } = await h.step(1, 2);
    if (used === 9500) { assert.deepEqual(messages, []); continue; }
    const body = messages[0].content[0].text.split('\n').find(line => line.startsWith('{'));
    assert.ok(body.length <= (used === 8100 ? 160 : 480));
    const context = JSON.parse(body);
    assert.equal(context.handoff, 'team');
    assert.doesNotMatch(body, /PRIVATE_PROJECT|前端/);
    if (used === 2500) {
      assert.deepEqual(context.proposedRoles, packet.team.roles);
      assert.deepEqual(context.workflow, packet.workflow);
    } else assert.equal(context.proposedRoles, undefined);
    assert.deepEqual((await h.step(2, 2)).messages, []);
  }
});

test('2.5 the exact skill beats a specialized variant and a disabled service invalidates the draft', async () => {
  const h = setup(), agent = h.start('match'), r = h.runtime;
  h.names.push('skill');
  r.begin('match', 2, 'release V2.5').bind(a);
  await r.preStep({ agent, turn: 2, step: 1 }, { kind: 'enter', messages: [
    { source: { kind: 'skill-catalog', entries: [
      { name: 'code-review-specialized', description: 'Review changes' }, { name: 'review' },
    ] } },
  ] });
  r.finish('match', 2, 'completed');
  const packet = await r.api.handoff(agent);
  assert.equal(packet.skill, 'review');
  h.names.pop();
  assert.equal(await r.api.handoff(agent), undefined);
  h.names.push('skill');
  assert.equal(await r.api.handoff(agent), undefined);
  r.begin('match', 3, packet.draft.zh).bind(a);
  assert.equal(await r.api.receipt(agent), undefined);
});

test('2.5 correlates relative and absolute tool paths under the bound workspace, including failed reads', async () => {
  for (const failed of [false, true]) {
    const h = setup(), agent = h.start('paths'), r = h.runtime;
    r.begin(agent.id, 2, 'Implement feature').bind(a);
    const relative = 'src/module.js', absolute = path.join(a, relative);
    r.observe({ name: 'edit', agent, toolStep: {} }, { isError: false, value: { path: failed ? absolute : relative } });
    r.finish(agent.id, 2, 'completed');
    const packet = await r.api.handoff(agent);
    r.begin(agent.id, 3, packet.draft.en).bind(a);
    const read = (file, error) => r.observe({ name: 'read', agent, toolStep: {}, arguments: { file_path: file } },
      { isError: error, value: error ? {} : { path: file } });
    read(path.join(b, relative), false);
    read('lib/module.js', true);
    read(failed ? relative : absolute, failed);
    r.finish(agent.id, 3, 'completed');
    const receipt = await r.api.receipt(agent);
    assert.equal(receipt.status, failed ? 'failed' : 'observed');
    assert.equal(receipt.observed, failed ? 0 : 1);
    assert.equal(receipt.failed, failed ? 1 : 0);
    assert.doesNotMatch(JSON.stringify(receipt), /module\.js|project-a/);
  }
});

test('3.1 bounded visuals discard late completions, sensitive inputs and old workspaces', async () => {
  const h = setup({proactiveHints:true});
  const {runtime} = h;
  const agent = h.start('me');
  const late = runtime.observer('me');
  for (let n=1;n<=30;n++) late('range',{start:n,lines:2,segments:2,path:'PRIVATE_PATH',source:'PRIVATE_NAME'});
  const before = runtime.api.stats();
  const view = await runtime.visual(agent,1);
  assert.equal(view.marks.length,12);
  assert.equal(view.marks[0].start,19);
  assert.deepEqual(runtime.api.stats(),before);
  assert.doesNotMatch(JSON.stringify(view),/PRIVATE|不可外传/);
  runtime.begin('me',2,'审查').bind(a);
  late('exact');
  assert.deepEqual((await runtime.visual(agent,2)).marks,[]);
  assert.equal(await runtime.visual(agent,1),undefined);
  runtime.mark('me','stream');
  runtime.mark('me','stream');
  assert.deepEqual((await runtime.visual(agent,2)).marks,[{event:'stream',count:2}]);
  agent.cwd = b;
  assert.equal(await runtime.visual(agent,2),undefined);
  agent.cwd = a;
  assert.equal(await runtime.visual(agent,2),undefined);
  await runtime.close();
});

test('3.2 child lifecycle is turn-bound, bounded, content-free and private-mode aware',async t=>{
  const {runtime:r,start}=setup({proactiveHints:true});
  t.after(()=>r.close());
  const agent=start('parent');
  const info={parentSessionId:'parent',runId:'secret-run',lastAssistantMessage:['do not expose'],id:'child-secret'};
  r.worker('start',info,{...agent});
  r.worker('start',{...info,parentSessionId:'other'},agent);
  assert.equal((await r.visual(agent,1)).workers,undefined);
  r.worker('start',info,agent);
  r.worker('start',info,agent);
  assert.deepEqual((await r.visual(agent,1)).workers,['running']);
  r.worker('end',{...info,stopReason:'error'},agent);
  r.worker('end',{...info,stopReason:'completed'},agent);
  const v=await r.visual(agent,1);
  assert.deepEqual(v.workers,['failed']);
  assert.doesNotMatch(JSON.stringify(v),/secret|do not expose/);
  for(let i=0;i<20;i++)r.worker('start',{...info,runId:'j'+i},agent);
  assert.equal((await r.visual(agent,1)).workers.length,12);
  r.begin('parent',2,'review').bind(a);
  r.worker('end',{...info,stopReason:'completed'},agent);
  assert.equal((await r.visual(agent,2)).workers,undefined);
  r.resetDialogue();
  assert.equal(await r.visual(agent,2),undefined);
});

test('4.0 a one-argument DSH lifecycle event resolves the live parent and never reveals child content',async t=>{
  const {runtime:r,start}=setup({proactiveHints:true});
  t.after(()=>r.close());
  const agent=start('current');
  const info={parentSessionId:'current',runId:'anonymous',lastAssistantMessage:['confidential']};
  r.worker('start',info);
  r.worker('start',{...info,runId:'second'});
  assert.deepEqual((await r.visual(agent,1)).workers,['running','running']);
  r.worker('end',{...info,stopReason:'completed'});
  r.worker('end',{...info,runId:'second',stopReason:'aborted'});
  const v=await r.visual(agent,1);
  assert.deepEqual(v.workers,['done','stopped']);
  assert.doesNotMatch(JSON.stringify(v),/anonymous|confidential/);
});

test('4.1 marks carry detached numeric ranges and ignore malformed geometry',async t=>{
  const {runtime:r,start}=setup({proactiveHints:true});
  t.after(()=>r.close());
  const a=start('range');
  const ranges=[[12,15],[27,3]];
  r.mark(a.id,'range',{start:20,lines:8,ranges});
  ranges[0][0]=4;
  const visual=await r.visual(a,1);
  assert.equal(visual.marks[0].ranges[0][0],12);
  visual.marks[0].ranges[0][0]=0;
  r.mark(a.id,'range',{start:3,ranges:[['private',2]]});
  const {marks}=await r.visual(a,1);
  assert.equal(marks[0].ranges[0][0],12);
  assert.equal(marks[1].ranges,undefined);
});
test('4.1 parent echoes are scoped to committed output, never child text or ids',async t=>{
  const {runtime:r,start}=setup({proactiveHints:true});
  t.after(()=>r.close());
  const a=start('summary');
  const text='An exact sentence from a worker.';
  const info={runId:'unique-private-id',parentSessionId:a.id};
  r.worker('start',info);
  r.worker('end',{...info,stopReason:'completed',lastAssistantMessage:[{type:'text',text}]});
  for(const kind of ['failed','committed']){
    const frame={turn:1,attemptId:kind};
    r.answer(a,{...frame,type:'start'});
    r.answer(a,{...frame,type:'chunk',chunk:{type:'text-delta',text}});
    assert.equal((await r.visual(a,1)).quoted,undefined);
    r.answer(a,{...frame,type:'end',outcome:{kind,eventType:'assistant/message'}});
  }
  a.session={id:a.id};
  const data={turn:1,message:{content:[{type:'text',text}]}};
  r.committed(a.session,{type:'assistant/attempt',data});
  r.committed(a.session,{type:'assistant/message',data:{...data,turn:2}});
  assert.equal((await r.visual(a,1)).quoted,undefined);
  r.committed(a.session,{type:'assistant/message',data});
  const v=await r.visual(a,1);
  assert.deepEqual(v.quoted,[1]);
  assert.doesNotMatch(JSON.stringify(v),/exact sentence|unique-private-id/);
  r.resetDialogue();
  assert.equal(await r.visual(a,1),undefined);
});
test('4.1 document preparation requires a live local completed owner and validated read',async t=>{
  let calls=0,permit=true;
  const agent={id:'doc'};
  const r=createHarnessPrediction({config:{proactiveHints:true,idlePrepare:true,prefetchEnabled:true,maxDraftSessions:4,maxPrefetch:2,prefetchTimeoutMs:1000,nextIntentMode:'local'},
    getAgent:()=>agent,cwdOf:async()=>a,tools:{get:()=>({}),getAll:()=>[]},learning:()=>true,
    store:{get:()=>({agentId:'doc',value:{lines:[{text:'const api=123;'},{text:'import "x";'}]}})},
    schedule:async()=>{calls++;return 'ref';},validate:async()=>permit,drop(){}});
  t.after(()=>r.close());
  r.begin('doc',1,'review').bind(a);
  const read=(name,dir=a)=>r.documentPreview(agent,name,dir,AbortSignal.timeout(1000));
  assert.equal(await read('a.js'),undefined);
  r.finish('doc',1,'completed');
  for(const name of ['../bad.js','.secret.js','x/private.js','/root.js','a.txt.exe'])assert.equal(await read(name),undefined);
  assert.equal(await read('a.js',b),undefined);
  assert.equal(calls,0);
  assert.deepEqual(await read('a.js'),{lines:2,definitions:1,imports:1});
  assert.equal(await read('a.js'),undefined);
  assert.equal(calls,1);
  permit=false;r.begin('doc',2,'review').bind(a);r.finish('doc',2,'completed');
  assert.equal(await read('b.js'),undefined);
});

test('4.1 roles follow the exact delegation, including reordered starts and expired links',async t=>{
  const {runtime:r,start}=setup({proactiveHints:true});
  t.after(()=>r.close());
  const agent=start('roles');
  const role=description=>r.delegation({agent,arguments:{description}});
  const ui=role('检查界面布局'),api=role('核对接口返回');
  const run=(runId,link)=>r.worker('start',{parentSessionId:'roles',runId},agent,link);
  run('2',api);run('1',ui);run('3',role('前端与后端'));
  const v=await r.visual(agent,1);
  assert.deepEqual(v.roles,['api','ui',null]);
  assert.doesNotMatch(JSON.stringify(v),/检查界面布局|核对接口返回/);
  r.begin('roles',2,'review').bind(a);
  run('1',ui);
  assert.equal((await r.visual(agent,2)).roles,undefined);
});

test('5.0 scoped evidence keeps reads and writes local, detaches snapshots and honors privacy',async t=>{
  const {runtime:r,start}=setup({proactiveHints:true});
  t.after(()=>r.close());
  const agent=start('scope-book');
  const tool=name=>r.observe({agent,name,toolStep:{}},{isError:false,value:{path:'feature.js'}});
  tool('read');tool('edit');tool('read');
  const events=await r.api.evidence(agent,1);
  assert.deepEqual(events.map(e=>e.kind),['read','invalidate','refresh']);
  events[0].file=33;
  assert.equal((await r.visual(agent,1)).evidence[0].file,1);
  assert.equal(await r.api.evidence({...agent},1),undefined);
  assert.equal(await r.api.evidence(agent,2),undefined);
  r.finish(agent.id,1,'completed');
  r.begin(agent.id,2,'检查测试').bind(agent.cwd);
  assert.deepEqual((await r.visual(agent,2)).previousActivity,[{turn:1,events:['read','invalidate','refresh']}]);
  r.resetDialogue();
  assert.equal(await r.api.evidence(agent,2),undefined);
});
test('5.0 explicit transfer links earlier output to its consumer and records quotation line',async t=>{
  const {runtime:r,start}=setup({proactiveHints:true});
  t.after(()=>r.close());
  const agent=start('sequence');agent.session={id:agent.id};
  const text='The module exposes exactly one endpoint.';
  const info={parentSessionId:agent.id,runId:'hidden-1'};
  r.worker('start',info);
  r.worker('end',{...info,stopReason:'completed',lastAssistantMessage:[{type:'text',text}]});
  const link=r.delegation({agent,arguments:{description:'后端',prompt:'Check these observations\n'+text}});
  r.worker('start',{...info,runId:'hidden-2'},agent,link);
  r.committed(agent.session,{type:'assistant/message',data:{turn:1,message:{content:[{type:'text',text:'Result:\n'+text}]}}});
  const events=await r.api.evidence(agent,1);
  assert.deepEqual(events[2].refs,[1]);
  assert.equal(events.at(-1).line,2);
  assert.doesNotMatch(JSON.stringify(events),/hidden|endpoint/);
});
test('5.0 evidence is unavailable without context suggestions',async t=>{
  const {runtime:r,start}=setup({});
  t.after(()=>r.close());
  const agent=start('off');
  r.observe({agent,name:'read',toolStep:{}},{isError:false,value:{path:'feature.js'}});
  assert.equal(await r.api.evidence(agent,1),undefined);
});
test('5.0 late child termination updates only its original completed parent',async t=>{
  const {runtime:r,start}=setup({proactiveHints:true});
  t.after(()=>r.close());
  const agent=start('worker-root');
  const info={parentSessionId:agent.id,runId:'only-current'};
  r.worker('start',info);
  r.finish(agent.id,1,'completed');
  assert.deepEqual((await r.visual(agent,1)).workers,['unknown']);
  r.worker('start',{...info,runId:'after'});
  r.worker('end',{...info,stopReason:'completed'});
  assert.deepEqual((await r.visual(agent,1)).workers,['done']);
  r.begin(agent.id,2,'continue').bind(agent.cwd);
  r.worker('end',{...info,stopReason:'error'});
  assert.equal((await r.visual(agent,2)).workers,undefined);
});
