import test from 'node:test';
import assert from 'node:assert/strict';
import { createIdlePreparer } from '../src/interaction/idle-preparer.ts';

function fakeClock() {
  let time = 0, id = 0;
  const timers = new Map();
  return {
    now: () => time,
    setTimer: (fn, ms) => { const key = ++id; timers.set(key, { fn, at: time + ms }); return key; },
    clearTimer: (key) => { timers.delete(key); },
    advance(ms) {
      time += ms;
      let ran = true;
      while (ran) {
        ran = false;
        for (const [key, timer] of [...timers]) {
          if (timer.at <= time) { timers.delete(key); timer.fn(); ran = true; }
        }
      }
    },
  };
}
const flush = async () => { await Promise.resolve(); await Promise.resolve(); };

test('idle preparation fires once after stable idle and cancels on new typing or activity', async () => {
  const clock = fakeClock();
  const fired = [];
  const preparer = createIdlePreparer({ delayMs: 1500, cooldownMs: 5000, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, onIdle: (id) => { fired.push(id); } });
  preparer.notify({ type: 'agent.finished', sessionId: 's1' });
  clock.advance(1000);
  preparer.notify({ type: 'draft.changed', sessionId: 's1', payload: { phase: 'plain', text: '新问题', chars: 3 } });
  clock.advance(1000);
  await flush();
  assert.deepEqual(fired, []);
  assert.ok(preparer.stats().cancelled >= 1);

  preparer.notify({ type: 'agent.finished', sessionId: 's1' });
  clock.advance(1499);
  await flush();
  assert.deepEqual(fired, []);
  clock.advance(1);
  await flush();
  assert.deepEqual(fired, ['s1']);
  // Repeated idle does not fire again for the same idle period or inside cooldown.
  preparer.notify({ type: 'agent.finished', sessionId: 's1' });
  clock.advance(1500);
  await flush();
  assert.deepEqual(fired, ['s1']);
  assert.equal(preparer.stats().fired, 1);
  assert.equal(preparer.stats().busy, 0);

  // Empty plain draft notifications from busy transitions do not cancel the timer.
  preparer.notify({ type: 'agent.finished', sessionId: 's2' });
  preparer.notify({ type: 'draft.changed', sessionId: 's2', payload: { phase: 'busy', text: '', chars: 0 } });
  clock.advance(1500);
  await flush();
  assert.deepEqual(fired, ['s1', 's2']);
  preparer.dispose();
});

test('idle preparation cancels on model/tool activity and swallows callback failure', async () => {
  const clock = fakeClock();
  const fired = [];
  const preparer = createIdlePreparer({ delayMs: 1500, cooldownMs: 0, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, onIdle: () => { fired.push('x'); throw new Error('optional preparation failed'); } });
  preparer.notify({ type: 'agent.finished', sessionId: 's1' });
  preparer.notify({ type: 'tool.started', sessionId: 's1', payload: { tool: 'read' } });
  clock.advance(1500);
  await flush();
  assert.deepEqual(fired, []);
  preparer.notify({ type: 'agent.finished', sessionId: 's1' });
  clock.advance(1500);
  await flush();
  assert.deepEqual(fired, ['x']);
  assert.equal(preparer.stats().errors, 1);
  assert.equal(preparer.stats().busy, 0);
  preparer.dispose();
  preparer.notify({ type: 'agent.finished', sessionId: 's1' });
  clock.advance(2000);
  await flush();
  assert.deepEqual(fired, ['x']);
});
