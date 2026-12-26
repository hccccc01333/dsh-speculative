import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { apply } from '../index.js';

function harness(t, config) {
  const handlers = new Map();
  const agent = { id: 's1' };
  const state = { value: 'old', prepared: 0, native: 0, schema: 'original' };
  const definition = name => ({ name, description: state.schema });
  apply({
    tools: {
      get: definition,
      async execute() {
        state.prepared++;
        const value = state.value;
        state.onPrepare?.();
        return { results: [{ result: { isError: false, value } }] };
      },
    },
    get(name) {
      if (name === 'workingDirectory') return { ensure: async () => process.cwd() };
      if (name === 'agents') return { get: () => agent };
      if (name === 'connection') return { fetch: { register(route) {
        if (route.path === '/api/speculative/stats') state.stats = async () => (await route.fetch()).json();
      } } };
    },
    on(name, listener) {
      if (!handlers.has(name)) handlers.set(name, []);
      handlers.get(name).push(listener);
    },
    effect(fn) {
      const cleanup = fn();
      if (typeof cleanup === 'function') t.after(cleanup);
    },
  }, config);
  let attempt = 0;
  const args = name => name === 'grep' || name === 'glob' ? { pattern: 'TODO' } : {};
  state.stream = async name => {
    const frame = {
      type: 'chunk', attemptId: String(++attempt),
      chunk: { type: 'tool-call-delta', index: 0, name, argumentsDelta: JSON.stringify(args(name)) },
    };
    for (const handler of handlers.get('agent/assistant-stream')) handler({ agent, frame });
    await setImmediate();
  };
  state.formal = async name => {
    const exec = { agent, name, definition: definition(name), arguments: args(name), signal: new AbortController().signal };
    const run = handlers.get('tools/execute').reduceRight((next, handler) => () => handler(exec, next), async () => {
      state.native++;
      return { isError: false, value: state.value };
    });
    return (await run()).value;
  };
  return state;
}

test('a streamed grep cannot bypass the disabled search switch even with a version', async t => {
  const h = harness(t, { getPreviewVersion: () => 'v1' });
  await h.stream('grep');
  h.value = 'current';
  assert.equal(await h.formal('grep'), 'current');
  assert.equal(h.native, 1);
  assert.equal(h.prepared, 0);
});

test('all unversioned preview families fall through to native execution inside the TTL', async t => {
  const h = harness(t, { searchReuseEnabled: true });
  for (const name of ['grep', 'glob', 'files.list', 'git.status', 'git.diff', 'git.show']) {
    h.value = 'old';
    await h.stream(name);
    h.value = 'current';
    assert.equal(await h.formal(name), 'current', name);
  }
  assert.equal(h.native, 6);
  assert.equal(h.prepared, 0);
});

test('version changes invalidate streamed results and prevent SpecBox from republishing them', async t => {
  let version = 'v1';
  const h = harness(t, { searchReuseEnabled: true, getPreviewVersion: () => version });
  await h.stream('grep');
  assert.equal(await h.formal('grep'), 'old');
  assert.equal(h.native, 0);
  version = 'v2';
  h.value = 'current';
  assert.equal(await h.formal('grep'), 'current');
  assert.equal(h.native, 1);
  await h.stream('grep');
  assert.equal(h.prepared, 2);
  assert.equal(await h.formal('grep'), 'current');
  assert.equal(h.native, 1);
  h.schema = 'changed';
  await h.formal('grep');
  assert.equal(h.native, 2);
});

test('changes during preparation and unavailable or failing version checks fail closed', async t => {
  let version = 'v1';
  const h = harness(t, { getPreviewVersion: () => {
    if (version === 'error') throw new Error('version unavailable');
    return version;
  } });
  h.onPrepare = () => { version = 'v2'; };
  await h.stream('git.diff');
  assert.equal(h.prepared, 1);
  const stats = await h.stats();
  assert.equal(stats.toolPreviews.stored, 0);
  assert.equal(stats.specbox.stored, 0);
  h.value = 'current';
  assert.equal(await h.formal('git.diff'), 'current');
  await h.stream('glob');
  for (version of [null, '', 'error', Promise.resolve('v2')]) await h.formal('glob');
  assert.equal(h.native, 5);
});
