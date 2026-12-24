import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import { apply } from '../index.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const execFileAsync = promisify(execFile);

test('committed git-log result is consumed directly after submission with fresh HEAD validation', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-committed-git-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'a.txt'), 'x\n');
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Committed Fixture'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'committed@example.invalid'], { cwd: dir });
  execFileSync('git', ['config', 'core.autocrlf', 'false'], { cwd: dir });
  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['commit', '-q', '-m', 'committed fixture'], { cwd: dir });

  const pwshDefinition = { name: 'pwsh', description: 'Run PowerShell', parameters: {}, output: { schema: { type: 'object' } }, host: 'bound' };
  const wrappers = [];
  const routes = [];
  let nativeCalls = 0;
  const nativePwsh = async (args) => {
    nativeCalls += 1;
    const match = /^git log -(\d+) --oneline$/.exec(args.command ?? '');
    if (!match) return { isError: true, error: { message: 'unsupported command' }, content: [] };
    const { stdout } = await execFileAsync('git', ['-C', dir, 'log', `-${match[1]}`, '--oneline']);
    return {
      isError: false,
      value: {
        kind: 'foreground', cwd: dir, exitCode: 0, signal: null, timedOut: false, aborted: false, timeoutMs: 3000,
        stdout: { text: stdout, truncated: false }, stderr: { text: '', truncated: false },
      },
    };
  };
  const dispatch = async (index, exec) => {
    if (index >= wrappers.length) return nativePwsh(exec.arguments);
    return wrappers[index](exec, () => dispatch(index + 1, exec));
  };
  const tools = {
    get(name) { return name === 'pwsh' ? pwshDefinition : undefined; },
    getAll() { return [pwshDefinition]; },
    async execute(input) {
      const results = [];
      for (const call of input.calls) {
        const exec = {
          name: call.name, callId: call.id, id: call.id, definition: pwshDefinition,
          arguments: JSON.parse(call.arguments), host: undefined, agent: input.agent, signal: input.signal,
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
      if (name === 'connection') return { fetch: { register(route) { routes.push(route); return () => {}; } } };
      return undefined;
    },
    on(name, listener) { if (name === 'tools/execute') wrappers.push(listener); return () => {}; },
    effect(fn) { fn(); return () => {}; },
  };
  apply(ctx, { enabled: true, draftEnabled: true, prefetchEnabled: true, sequenceEnabled: false, streamPrefetchEnabled: false, gitPrefetchEnabled: true, auditFile: '' });
  const draftRoute = routes.find((route) => route.path === '/api/speculative/draft');
  const statsRoute = routes.find((route) => route.path === '/api/speculative/stats');
  const draft = async (body) => draftRoute.fetch(new Request('http://localhost/api/speculative/draft', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }));
  const text = '帮我看看这个项目最近的提交';
  assert.equal((await draft({ sessionId: 'g1', instanceId: 'tab', revision: 1, phase: 'plain', rawPhase: 'plain', text })).status, 200);
  const waitStart = Date.now();
  let stats;
  while (Date.now() - waitStart < 1500) {
    stats = await (await statsRoute.fetch(new Request('http://localhost/api/speculative/stats'))).json();
    if ((stats.gitPrefetch?.ok ?? 0) >= 1 && stats.scheduler.active === 0 && stats.scheduler.queued === 0) break;
    await sleep(10);
  }
  assert.ok((stats.gitPrefetch?.ok ?? 0) >= 1, 'git prefetch should store');
  assert.equal((await draft({ sessionId: 'g1', instanceId: 'tab', revision: 1, phase: 'plain', rawPhase: 'submitting', text })).status, 200);
  const commitStart = Date.now();
  let committed;
  while (Date.now() - commitStart < 1000) {
    committed = await (await statsRoute.fetch(new Request('http://localhost/api/speculative/stats'))).json();
    if (committed.transactions.committed >= 1) break;
    await sleep(5);
  }
  assert.ok(committed.transactions.committed >= 1, 'git.log final intent should commit');
  const nativeBeforeFormal = nativeCalls;
  const result = await tools.execute({
    calls: [{ type: 'tool-call', id: 'formal-git', name: 'pwsh', arguments: JSON.stringify({ description: 'Show recent git commits', command: 'git log -20 --oneline' }) }],
    signal: new AbortController().signal,
    agent: { id: 'g1' },
  });
  const value = result.results[0].result;
  assert.equal(value.isError, false);
  assert.match(value.value.stdout.text, /committed fixture/);
  assert.equal(nativeCalls, nativeBeforeFormal, 'formal git-log should consume committedResults with no extra native call');
  const after = await (await statsRoute.fetch(new Request('http://localhost/api/speculative/stats'))).json();
  assert.ok(after.committedResults.gitHits >= 1, 'committed git result should be directly consumed');
});
