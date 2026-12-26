import test from 'node:test';
import assert from 'node:assert/strict';
import { AsyncScheduler } from '../src/execution/scheduler.ts';
import { createScheduledToolExecutor } from '../src/execution/tool-scheduler.ts';
import { speculation } from '../src/prefetch.js';

const tick = (ms = 15) => new Promise((resolve) => setTimeout(resolve, ms));

test('a foreground call queued behind cancellation runs outside the old prefetch scope', async () => {
  const scheduler = new AsyncScheduler({ maxConcurrent: 1 });
  const task = new AbortController();
  const background = speculation.run({ agentId: 's1', prefetch: true }, () =>
    scheduler.submit({ priority: 'background', signal: task.signal, run: async signal => {
      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    } }));
  await Promise.resolve();
  task.abort();
  const formal = createScheduledToolExecutor({ scheduler });
  const result = formal({ name: 'read', agent: { id: 's1' } }, async () => speculation.getStore());
  await assert.rejects(background, /cancelled/);
  assert.equal(await result, undefined);
});

test('formal tool calls are foreground-scheduled and preempt background speculation', async () => {
  const scheduler = new AsyncScheduler({ maxConcurrent: 1 });
  let backgroundStarted = false;
  const background = scheduler.submit({
    id: 'background-prefetch',
    priority: 'background',
    run: (signal) => {
      backgroundStarted = true;
      return new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    },
  });
  const rejected = assert.rejects(background, /preempted/);
  await tick();
  assert.equal(backgroundStarted, true);
  assert.equal(scheduler.stats().active, 1);

  const scheduledTool = createScheduledToolExecutor({ scheduler, priority: 'foreground' });
  let nextCalls = 0;
  const result = await scheduledTool({ name: 'read', agent: { id: 's1' } }, async () => {
    nextCalls += 1;
    return { isError: false, value: { path: 'x', offset: 1, lines: [], totalLines: 0 } };
  });
  assert.equal(result.isError, false);
  await rejected;
  assert.equal(nextCalls, 1);
  assert.equal(scheduler.stats().preempted, 1);
  assert.equal(scheduler.stats().completed, 1);
  assert.equal(scheduler.stats().active, 0);
});

test('scheduled formal wrapper does not double-queue calls inside speculation', async () => {
  const scheduler = new AsyncScheduler({ maxConcurrent: 1 });
  const scheduledTool = createScheduledToolExecutor({ scheduler });
  let innerCalls = 0;
  const result = await speculation.run({ agentId: 's1', allows: () => true }, () =>
    scheduledTool({ name: 'read', agent: { id: 's1' } }, async () => {
      innerCalls += 1;
      assert.equal(speculation.getStore()?.agentId, 's1');
      return 'speculative-inner';
    }),
  );
  assert.equal(result, 'speculative-inner');
  assert.equal(innerCalls, 1);
  assert.equal(scheduler.stats().submitted, 0);
});
