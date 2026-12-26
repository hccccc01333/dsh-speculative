import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { sha256Text } from '../src/hash.js';
import { speculation } from '../src/prefetch.js';
import { createReuseService } from '../src/reuse.js';
import { ReuseStore } from '../src/store.js';

test('formal and speculative read audit events expose only the same hashed target', async () => {
  const file = path.resolve('private-workspace', 'private-name.txt');
  const events = [];
  let version = 'v1';
  const store = new ReuseStore();
  const options = { store, digestFile: async () => version, audit: event => events.push(event) };
  const service = createReuseService(options);
  const read = (args, handler = service) => handler.handle({
    agent: { id: 's1' }, name: 'read', definition: { name: 'read' },
    arguments: { file_path: file, ...args },
  }, async () => ({
    isError: false,
    value: { path: file, offset: 1, totalLines: 2, lines: [{ number: 1, text: 'private content' }, { number: 2, text: version }] },
  }));
  await read({});
  await read({});
  await read({ limit: 1 });
  await read({ limit: 1 }, createReuseService({ ...options, regionReuse: 'shadow' }));
  await speculation.run({ agentId: 's1' }, () => read({}));
  version = 'v2';
  await read({});
  for (const kind of ['store', 'hit', 'stale', 'region-shadow']) {
    assert.ok(events.some(event => event.event === kind), kind);
  }
  assert.ok(events.some(event => event.kind === 'range'));
  assert.ok(events.filter(event => event.kind === 'exact').length >= 2);
  for (const event of events) {
    assert.equal(event.target, sha256Text(file).slice(0, 12));
    assert.ok(!Object.hasOwn(event, 'file'));
    assert.doesNotMatch(JSON.stringify(event), /private-workspace|private-name|private content/);
  }
});
