import test from 'node:test';
import assert from 'node:assert/strict';
import { AsyncScheduler } from '../src/execution/scheduler.ts';

const tick = () => new Promise((resolve) => setTimeout(resolve, 15));

function deferredJob(id, started, releases) {
  return {
    id,
    run: (signal) =>
      new Promise((resolve, reject) => {
        started.push(id);
        releases.set(id, { resolve, reject });
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      }),
  };
}

test('scheduler enforces concurrency and cost caps with FIFO order', async () => {
  const scheduler = new AsyncScheduler({ maxConcurrent: 1, maxCost: 1, maxQueued: 8 });
  const started = [];
  const releases = new Map();
  const first = scheduler.submit(deferredJob('a', started, releases));
  const second = scheduler.submit(deferredJob('b', started, releases));
  const third = scheduler.submit(deferredJob('c', started, releases));
  await tick();
  assert.deepEqual(started, ['a']);
  assert.equal(scheduler.stats().queued, 2);
  assert.equal(scheduler.stats().active, 1);
  await assert.rejects(
    scheduler.submit({ id: 'too-expensive', cost: 2, run: async () => 1 }),
    /job cost exceeds scheduler capacity/,
  );

  releases.get('a').resolve('A');
  assert.equal(await first, 'A');
  await tick();
  assert.deepEqual(started, ['a', 'b']);
  releases.get('b').resolve('B');
  assert.equal(await second, 'B');
  await tick();
  assert.deepEqual(started, ['a', 'b', 'c']);
  releases.get('c').resolve('C');
  assert.equal(await third, 'C');
  await scheduler.drain();
  assert.equal(scheduler.stats().completed, 3);
  assert.equal(scheduler.stats().active, 0);
  assert.equal(scheduler.stats().queued, 0);
  const recent = scheduler.stats().recent;
  assert.equal(recent.length, 3);
  assert.equal(recent[0].outcome, 'completed');
  assert.equal(recent[0].priority, 'normal');
  assert.equal(typeof recent[0].durationMs, 'number');
  assert.equal(JSON.stringify(recent).includes('active'), false);
});

test('scheduler orders queued work by priority and preempts lower-priority active work', async () => {
  const scheduler = new AsyncScheduler({ maxConcurrent: 1 });
  const started = [];
  const releases = new Map();
  const blocker = scheduler.submit({
    id: 'blocker',
    priority: 'foreground',
    run: (signal) =>
      new Promise((resolve, reject) => {
        started.push('blocker');
        releases.set('blocker', { resolve, reject });
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      }),
  });
  await tick();
  const background = scheduler.submit({
    id: 'background',
    priority: 'background',
    run: async () => {
      started.push('background');
      return 'bg';
    },
  });
  const normal = scheduler.submit({
    id: 'normal',
    priority: 'normal',
    run: async () => {
      started.push('normal');
      return 'normal';
    },
  });
  const foreground = scheduler.submit({
    id: 'foreground',
    priority: 'foreground',
    run: async () => {
      started.push('foreground');
      return 'fg';
    },
  });
  await tick();
  assert.deepEqual(started, ['blocker']);
  releases.get('blocker').resolve('done');
  await blocker;
  assert.equal(await foreground, 'fg');
  assert.equal(await normal, 'normal');
  assert.equal(await background, 'bg');
  assert.deepEqual(started, ['blocker', 'foreground', 'normal', 'background']);

  const preempting = new AsyncScheduler({ maxConcurrent: 1 });
  const preemptStarted = [];
  const victim = preempting.submit({
    id: 'victim',
    priority: 'background',
    run: (signal) => {
      preemptStarted.push('victim');
      return new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    },
  });
  const victimRejected = assert.rejects(victim, /preempted/);
  await tick();
  const urgent = preempting.submit({
    id: 'urgent',
    priority: 'foreground',
    run: async () => {
      preemptStarted.push('urgent');
      return 'urgent-ok';
    },
  });
  await victimRejected;
  assert.equal(await urgent, 'urgent-ok');
  assert.deepEqual(preemptStarted, ['victim', 'urgent']);
  assert.equal(preempting.stats().preempted, 1);
  assert.equal(preempting.stats().completed, 1);
});

test('scheduler handles timeout, cancel, queue capacity and close', async () => {
  const scheduler = new AsyncScheduler({ maxConcurrent: 1, maxQueued: 1 });
  const timed = scheduler.submit({
    id: 'timed',
    timeoutMs: 25,
    run: (signal) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }),
  });
  await assert.rejects(timed, /timed out/);
  assert.equal(scheduler.stats().timedOut, 1);

  const cancelled = scheduler.submit({
    id: 'cancelled',
    run: (signal) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }),
  });
  await tick();
  assert.equal(scheduler.cancel('cancelled'), true);
  await assert.rejects(cancelled, /cancelled/);
  assert.equal(scheduler.cancel('missing'), false);
  assert.equal(scheduler.stats().cancelled, 1);

  const long = scheduler.submit({
    id: 'long',
    run: (signal) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }),
  });
  await tick();
  const queued = scheduler.submit({ id: 'queued', run: async () => 'queued' });
  await assert.rejects(scheduler.submit({ id: 'overflow', run: async () => 'x' }), /scheduler queue full/);
  const longRejected = assert.rejects(long, /cancelled/);
  const queuedRejected = assert.rejects(queued, /scheduler closed/);
  scheduler.close();
  await longRejected;
  await queuedRejected;
  await assert.rejects(scheduler.submit({ id: 'after-close', run: async () => 1 }), /scheduler closed/);
  await scheduler.drain();
  assert.equal(scheduler.stats().active, 0);
  assert.equal(scheduler.stats().queued, 0);
});

test('graceful close rejects queued work but lets an active job settle', async () => {
  const scheduler = new AsyncScheduler({ maxConcurrent: 1 });
  let release;
  const active = scheduler.submit({ id: 'active', run: () => new Promise((resolve) => { release = resolve; }) });
  await tick();
  const queued = scheduler.submit({ id: 'queued', run: async () => 'never' });
  const queuedRejected = assert.rejects(queued, /plugin disposed/);
  scheduler.close('plugin disposed', { abortActive: false });
  await queuedRejected;
  let activeSettled = false;
  active.then(() => { activeSettled = true; });
  await tick();
  assert.equal(activeSettled, false);
  assert.equal(scheduler.stats().active, 1);
  release('finished');
  assert.equal(await active, 'finished');
  await scheduler.drain();
  assert.equal(scheduler.stats().active, 0);
  assert.equal(scheduler.stats().queued, 0);
});
