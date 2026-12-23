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

test('client module registers one draft probe in the composer dock', () => {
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

  let injectedSlot;
  let registration;
  const ctx = {
    slots: {
      inject(name, callback) {
        injectedSlot = name;
        return callback();
      },
      register(options, component) {
        registration = { options, component };
        return () => {};
      }
    }
  };
  mod.apply(ctx);

  assert.equal(injectedSlot, 'conversation.composer.dock');
  assert.equal(registration.options.name, 'conversation.composer.dock');
  assert.equal(registration.options.id, 'dsh-speculative-draft');
  assert.equal(typeof registration.component, 'function');
});
