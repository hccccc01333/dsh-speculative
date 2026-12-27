import { validSteps } from './future-memory.js';

// DSH owns storage. Each library uses a separate domain keyed by workspace digest.
function schema(name, valid) {
  function parse(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > 32 ||
        Object.entries(value).some(([key, steps]) => !/^[a-f0-9]{64}$/.test(key) || !valid(steps))) {
      throw new Error('Invalid ' + name);
    }
    return value;
  }
  return { name, version: 1, tables: {}, global: { initial: {}, schema: { parse } } };
}

export class WorkspaceLibrary {
  #spec;
  #valid;
  #get;
  #handle;
  #pending = Promise.resolve();
  #clearing = false;
  constructor(getStorage, name, valid) {
    this.#get = getStorage;
    this.#spec = schema(name, valid);
    this.#valid = valid;
  }
  async #open() {
    const host = this.#get();
    if (!host) return;
    this.#handle ??= host.open(this.#spec).catch(error => { this.#handle = undefined; throw error; });
    return this.#handle;
  }
  async read(scope) {
    try {
      await this.#pending;
      const db = await this.#open();
      if (db && !this.#clearing) return { available: true, saved: db.global.get()[scope] };
    } catch { /* Optional service. Session workflows still work. */ }
    return { available: false };
  }
  #queue(operation) {
    const action = this.#pending.then(operation);
    this.#pending = action.catch(() => {});
    return action;
  }
  // Run scoped projections and updates in the same queue as
  // clears. Concurrent sessions may finish in either order.
  transact(operation) {
    return this.#queue(async () => {
      const db = await this.#open();
      if (!db || this.#clearing) return;
      const all = this.#spec.global.schema.parse(db.global.get());
      const { next, result } = await operation(all);
      if (this.#clearing) return;
      if (next) await db.global.set(this.#spec.global.schema.parse(next));
      return result;
    });
  }
  save(scope, steps, current, expected) {
    return this.#queue(async () => {
      if (!this.#valid(steps) || !/^[a-f0-9]{64}$/.test(scope)) return 'invalid';
      const db = await this.#open();
      if (!db) return 'unavailable';
      if (this.#clearing || !current()) return 'stale';
      const all = db.global.get();
      if (JSON.stringify(all[scope]) !== JSON.stringify(expected)) return 'stale';
      if (!all[scope] && Object.keys(all).length >= 32) return 'limit';
      const next = { ...all, [scope]: steps };
      if (steps.length === 0) delete next[scope];
      await db.global.set(next);
      return 'ok';
    });
  }
  clear() {
    this.#clearing = true;
    return this.#queue(async () => {
      const db = await this.#open();
      // Keep reads and saves suspended until a previously opened store
      // acknowledges the clear. A session-only host has nothing to erase.
      if (!db && this.#handle) throw new Error('Workflow storage unavailable');
      if (db && Object.keys(db.global.get()).length) await db.global.set({});
      this.#clearing = false;
    });
  }
  async close() {
    await this.#pending;
    const db = await this.#handle;
    if (db) await db.close();
  }
}

export class WorkflowLibrary extends WorkspaceLibrary {
  constructor(getStorage) { super(getStorage, 'speculative_workflows', validSteps); }
}
