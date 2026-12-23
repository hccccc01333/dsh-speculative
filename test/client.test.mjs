import test from 'node:test';
import assert from 'node:assert/strict';

let captured;
globalThis.window = {
  __ModuleLoader__: {
    load(spec) {
      captured = spec;
    }
  }
};
await import('../client.js');

test('client module registers draft probe and speculative status in the composer dock', () => {
  assert.equal(captured.id, '@local/dsh-speculative');
  const fakeReact = {
    createElement: () => null,
    useRef: (value) => ({ current: value }),
    useEffect: () => {}
  };
  const mod = captured.factory((name) => {
    assert.equal(name, 'react');
    return fakeReact;
  });
  assert.deepEqual(mod.inject, ['slots']);

  const injectedSlots = [];
  const registrations = [];
  const ctx = {
    slots: {
      inject(name, callback) {
        injectedSlots.push(name);
        return callback();
      },
      register(options, component) {
        registrations.push({ options, component });
        return () => {};
      }
    }
  };
  mod.apply(ctx);

  assert.deepEqual(injectedSlots, ['conversation.composer.dock', 'conversation.composer.dock']);
  assert.equal(registrations.length, 2);

  const draft = registrations.find(({ options }) => options.id === 'dsh-speculative-draft');
  assert.ok(draft);
  assert.equal(draft.options.name, 'conversation.composer.dock');
  assert.equal(draft.options.order, 100);
  assert.equal(typeof draft.component, 'function');

  const status = registrations.find(({ options }) => options.id === 'dsh-speculative-status');
  assert.ok(status);
  assert.equal(status.options.name, 'conversation.composer.dock');
  assert.equal(status.options.order, 101);
  assert.equal(typeof status.component, 'function');
});
