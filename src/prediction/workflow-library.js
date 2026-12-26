import { validSteps } from './future-memory.js';

// DSH owns the storage directory. Only explicitly saved, edited steps cross
// sessions. A workspace digest selects one workflow, never a filesystem path.
function parse(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > 32 ||
      Object.entries(value).some(([key, steps]) => !/^[a-f0-9]{64}$/.test(key) || !validSteps(steps))) {
    throw new Error('Invalid workflow library');
  }
  return value;
}
const spec = { name: 'speculative_workflows', version: 1, tables: {},
  global: { initial: {}, schema: { parse } } };

export class WorkflowLibrary {
  #get;
  #handle;
  #pending = Promise.resolve();
  #clearing = false;
  constructor(getStorage) { this.#get = getStorage; }
  async #open() {
    const host = this.#get();
    if (!host) return;
    this.#handle ??= host.open(spec).catch(error => { this.#handle = undefined; throw error; });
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
  save(scope, steps, current, expected) {
    return this.#queue(async () => {
      if (!validSteps(steps) || !/^[a-f0-9]{64}$/.test(scope)) return 'invalid';
      const db = await this.#open();
      if (!db) return 'unavailable';
      if (this.#clearing || !current()) return 'stale';
      const all = db.global.get();
      if (JSON.stringify(all[scope]) !== JSON.stringify(expected)) return 'stale';
      if (!all[scope] && Object.keys(all).length >= 32) return 'limit';
      await db.global.set({ ...all, [scope]: steps });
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
