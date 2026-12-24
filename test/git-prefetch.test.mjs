import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createGitPrefetcher } from '../src/git-prefetch.js';
import { speculation } from '../src/prefetch.js';
import { AsyncScheduler } from '../src/execution/scheduler.ts';

const definition = {
  name: 'pwsh',
  description: 'Run PowerShell',
  parameters: {},
  output: { schema: { type: 'object' } },
  host: 'bound',
};

function waitFor(predicate, timeoutMs = 1000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (predicate()) return resolve();
      if (Date.now() - started > timeoutMs) return reject(new Error('timeout'));
      setTimeout(tick, 5);
    };
    tick();
  });
}

test('git.log candidates prefetch through pwsh without log or toolStep', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-git-prefetch-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const executed = [];
  const captured = [];
  const tools = {
    get(name) {
      return name === 'pwsh' ? definition : undefined;
    },
    async execute(input) {
      executed.push(input);
      captured.push(speculation.getStore());
      return {
        results: input.calls.map((call) => ({
          callId: call.id,
          result: {
            isError: false,
            value: {
              kind: 'foreground',
              cwd: dir,
              exitCode: 0,
              signal: null,
              timedOut: false,
              aborted: false,
              timeoutMs: 3000,
              stdout: { text: 'abc\n', truncated: false },
              stderr: { text: '', truncated: false },
            },
          },
        })),
        additionalContexts: [],
        concluded: false,
      };
    },
  };
  const audit = [];
  const staged = [];
  const prefetcher = createGitPrefetcher({
    tools,
    getAgent: () => ({ id: 's1' }),
    workingDirectory: { ensure: async () => dir },
    audit: (event) => audit.push(event),
    onStored: (detail) => staged.push(detail),
    timeoutMs: 1000,
    gitHeadFn: async () => 'a'.repeat(40),
  });

  prefetcher.schedule(
    { sessionId: 's1', revision: 1, instanceId: 'tab' },
    [{ id: 'git.log', capability: 'git.log', arguments: { limit: 20 }, confidence: 0.65 }],
  );
  await waitFor(() => audit.some((event) => event.outcome === 'ok'));

  assert.equal(executed.length, 1);
  assert.equal(executed[0].calls[0].name, 'pwsh');
  assert.equal(executed[0].log, undefined);
  assert.equal(executed[0].toolStep, undefined);
  const args = JSON.parse(executed[0].calls[0].arguments);
  assert.equal(args.command, 'git log -20 --oneline');
  assert.equal(args.description, 'Show recent git commits');

  const active = captured[0];
  assert.equal(active.agentId, 's1');
  assert.equal(active.allows({ name: 'pwsh', arguments: { command: 'git log --oneline -20' } }), true);
  assert.equal(active.allows({ name: 'pwsh', arguments: { command: 'git log --oneline -5' } }), false);
  assert.equal(active.allows({ name: 'pwsh', arguments: { command: 'git status' } }), false);
  assert.equal(active.allows({ name: 'read', arguments: {} }), false);
  assert.equal(prefetcher.stats().ok, 1);

  prefetcher.schedule(
    { sessionId: 's1', revision: 2, instanceId: 'tab' },
    [{ id: 'git.log', capability: 'git.log', arguments: { limit: 5 }, confidence: 0.65 }],
  );
  await waitFor(() => audit.filter((event) => event.outcome === 'ok').length === 2);
  assert.equal(executed.length, 2);
  assert.equal(JSON.parse(executed[1].calls[0].arguments).command, 'git log -5 --oneline');
  const activeFive = captured[1];
  assert.equal(activeFive.allows({ name: 'pwsh', arguments: { command: 'git log --oneline -5' } }), true);
  assert.equal(activeFive.allows({ name: 'pwsh', arguments: { command: 'git log --oneline -20' } }), false);
  assert.equal(prefetcher.stats().ok, 2);
});

test('git prefetch can run on the shared background scheduler with speculation preserved', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-git-sched-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const scheduler = new AsyncScheduler({ maxConcurrent: 2 });
  let storeSeen = null;
  const tools = {
    get(name) {
      return name === 'pwsh' ? definition : undefined;
    },
    async execute(input) {
      storeSeen = speculation.getStore();
      return {
        results: input.calls.map((call) => ({
          callId: call.id,
          result: {
            isError: false,
            value: {
              kind: 'foreground',
              cwd: dir,
              exitCode: 0,
              signal: null,
              timedOut: false,
              aborted: false,
              timeoutMs: 3000,
              stdout: { text: 'abc\n', truncated: false },
              stderr: { text: '', truncated: false },
            },
          },
        })),
        additionalContexts: [],
        concluded: false,
      };
    },
  };
  const audit = [];
  const staged = [];
  const prefetcher = createGitPrefetcher({
    tools,
    scheduler,
    getAgent: () => ({ id: 's1' }),
    workingDirectory: { ensure: async () => dir },
    audit: (event) => audit.push(event),
    onStored: (detail) => staged.push(detail),
    timeoutMs: 1000,
    gitHeadFn: async () => 'a'.repeat(40),
  });
  prefetcher.schedule(
    { sessionId: 's1', revision: 1, instanceId: 'tab' },
    [{ id: 'git.log', capability: 'git.log', arguments: { limit: 20 }, confidence: 0.65 }],
  );
  await waitFor(() => audit.some((event) => event.outcome === 'ok'));
  assert.equal(audit.find((event) => event.outcome === 'ok').outcome, 'ok');
  assert.equal(storeSeen?.agentId, 's1');
  assert.equal(storeSeen?.allows({ name: 'pwsh', arguments: { command: 'git log -20 --oneline' } }), true);
  assert.equal(scheduler.stats().submitted, 1);
  assert.equal(scheduler.stats().completed, 1);
  assert.equal(staged.length, 1);
  assert.equal(staged[0].limit, 20);
  assert.equal(staged[0].snapshot.revision, 1);
  assert.equal(staged[0].result.isError, false);
});
