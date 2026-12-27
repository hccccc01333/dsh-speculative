import path from 'node:path';
import { realpath } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { readStamp } from '../version.js';
import { definitionFingerprint } from '../reuse.js';
import { changedPaths, referenceSample, importedModule, localCode, testReferences } from './test-references.js';

const SOURCE = 'change-impact';
const TTL = 300000;
const options = {
  edit: ['continue-editing', 'recheck-dependencies'],
  review: ['inspect-imports', 'review-coverage'],
  regression: ['inspect-imports', 'choose-tests', 'request-test-run'],
};
const testGoal = /测试|回归|验收|验证|\b(?:tests?|verify|regression)\b/i;
const reviewGoal = /影响|审查|检查(?:这次|改动|代码|变更|一下$|$)|覆盖|impact|review|coverage/i;
const decline = /不要|不用|取消|停止|换个|先别|无需|禁止|do not|don't|cancel|stop/i;

// One physical read may have multiple branch owners. Temporary state is
// keyed by the actual agent and workspace, never by a client-supplied path.
export function createChangeImpact({ config, enabled, learning, getAgent, cwdOf, tools, schedule,
  versionOf, validate, store, audit, admission, observer }) {
  const sessions = new Map(), requests = new WeakMap();
  const counts = { changes: 0, predictions: 0, scheduled: 0, started: 0, shared: 0, ready: 0,
    cancelled: 0, invalidated: 0, failed: 0, unused: 0, requested: 0, late: 0, reused: 0,
    native: 0, corrections: 0, selections: 0, completed: 0, aborted: 0, exceptional: 0, elapsedMs: 0, preparationMs: 0 };
  const active = s => enabled() && config.prefetchEnabled && sessions.get(s.id) === s && getAgent(s.id) === s.agent;
  const current = (s, job) => active(s) && s.jobs.get(job.file) === job && job.expiresAt > Date.now();
  function release(s, job, reason) {
    if (s.jobs.get(job.file) !== job) return;
    s.jobs.delete(job.file);
    if (reason === 'invalidated' || reason === 'expired') job.mark?.('impact-lost');
    if (!job.readyAt) counts[reason === 'failed' ? 'failed' : 'cancelled']++;
    else if (!job.requestedAt) counts.unused++;
    if (reason === 'invalidated') counts.invalidated++;
    audit({ event: SOURCE, outcome: reason, ready: !!job.readyAt, requested: !!job.requestedAt });
    job.ticket.outcome(false);
    job.controller.abort();
    clearTimeout(job.timer);
    if (job.ref) store.drop(job.ref);
    s.revision = randomUUID();
  }
  function reset(s, reason = 'cancelled') {
    s.epoch++;
    for (const job of s.jobs.values()) release(s, job, reason);
  }
  function clear(id) {
    const s = sessions.get(id);
    if (!s) return;
    reset(s, 'invalidated');
    sessions.delete(id);
  }
  function clearAll() {
    for (const id of sessions.keys()) clear(id);
  }
  function session(agent) {
    const id = agent.id;
    let s = sessions.get(id);
    if (s?.agent !== agent) {
      clear(id);
      s = { agent, id, refs: new Map(), jobs: new Map(), history: new Map(), epoch: 0, queued: 0,
        pending: Promise.resolve(), revision: randomUUID() };
      sessions.set(id, s);
      if (sessions.size > config.maxDraftSessions) clear(sessions.keys().next().value);
    }
    return s;
  }
  function choose(s, action, branch) {
    const all = Object.keys(options);
    if (!all.includes(branch) || !['withdraw', 'select'].includes(action)) return false;
    let changed = false;
    for (const job of s.jobs.values()) {
      if (!job.branches.has(branch)) continue;
      changed = true;
      if (action === 'select') job.branches = new Set([branch]);
      else job.branches.delete(branch);
      if (!job.branches.has('review') && !job.branches.has('regression')) release(s, job, 'cancelled');
    }
    if (changed) {
      s.revision = randomUUID();
      audit({ event: SOURCE, outcome: action, branch });
      if (action === 'withdraw' || branch === 'edit') counts.corrections++;
      else counts.selections++;
    }
    return changed;
  }
  function claim(id, text) {
    const s = sessions.get(id);
    if (!s) return;
    text = typeof text === 'string' ? text.trim() : '';
    const branch = testGoal.test(text) ? 'regression' : reviewGoal.test(text) ? 'review' : null;
    if (decline.test(text) || (!branch && !/^(继续|continue)[。.!！]?$/i.test(text))) {
      if (s.jobs.size) counts.corrections++;
      reset(s);
    } else if (branch && !choose(s, 'select', branch) && s.jobs.size) {
      counts.corrections++;
      reset(s);
    }
  }
  async function checkSource(s, job, signal) {
    if (!current(s, job) || signal?.aborted) return false;
    const source = tools.get?.(job.origin, s.agent);
    if (!source || definitionFingerprint(source) !== job.originSchema) return false;
    const read = tools.get?.('read', s.agent);
    if (!read || definitionFingerprint(read) !== job.schema) return false;
    const absolute = path.join(s.root, job.dependency);
    if (await realpath(absolute) !== absolute) return false;
    const [stamp, version] = await Promise.all([readStamp(absolute),
      job.version != null ? versionOf(s.agent, absolute, signal) : job.version]);
    if (stamp?.key !== job.stamp || version !== job.version) return false;
    return !signal?.aborted && current(s, job);
  }
  // This is part of the formal serving guard, including range reuse.
  async function validateTask(entry, exec) {
    const s = sessions.get(entry.agentId);
    if (!s || s.agent !== exec.agent || s.root !== entry.workspace) return false;
    const job = s.jobs.get(localCode(s.root, entry.canonicalPath));
    if (!job || job.taskId !== entry.taskId || !job.readyAt || job.ref !== entry.id) return false;
    const valid = await checkSource(s, job, exec.signal);
    if (!valid && !exec.signal?.aborted) release(s, job, 'invalidated');
    return valid;
  }
  async function prepare(s, job) {
    const signal = AbortSignal.any([job.controller.signal, AbortSignal.timeout(config.prefetchTimeoutMs)]);
    try {
      const ref = await schedule({ sessionId: s.id, revision: job.epoch, taskId: job.taskId, workspace: s.root, signal,
        onStart: () => { counts.started++; },
      }, [{ id: 'file.read', capability: 'file.read', arguments: { path: job.file, offset: 1, limit: job.ticket.decision.lines },
        confidence: 0.9, source: SOURCE }]);
      if (!ref) return;
      job.ref = ref;
      const entry = store.get(ref);
      if (!entry || entry.taskId !== job.taskId || signal.aborted || !await checkSource(s, job, signal)) return;
      // A grep or a past read is a lead. Confirm the actual import in the
      // newly authorized read before offering any evidence to a consumer.
      const line = entry.value.lines.find(item => importedModule(job.file, item.text) === job.dependency);
      if (!line || !current(s, job) || signal.aborted || store.get(ref) !== entry) return;
      job.line = line.number;
      job.readyAt = Date.now();
      job.mark?.('impact-ready');
      counts.ready++;
      counts.preparationMs += Math.max(0, job.readyAt - job.predictedAt);
      audit({ event: SOURCE, outcome: 'ready', ms: job.readyAt - job.predictedAt, branches: job.branches.size });
    } catch { /* A foreground tool must never depend on speculative success. */ }
    finally {
      job.ticket.done();
      if (!job.readyAt) {
        if (job.ref) store.drop(job.ref);
        release(s, job, 'failed');
      }
    }
  }
  async function changed(s, origin, inputs, epoch, signal) {
    const root = s.root;
    const files = new Set(inputs.map(file => localCode(root, file)).filter(Boolean));
    if (!files.size || !s.refs.size) return;
    const definition = tools.get?.('read', s.agent);
    const source = tools.get?.(origin, s.agent);
    if (!definition || !source || await realpath(root) !== root) return;
    const originSchema = definitionFingerprint(source);
    const schema = definitionFingerprint(definition);
    if (!active(s) || signal.aborted || epoch !== s.epoch) return;
    const candidates = [...s.refs.values()].filter(r => files.has(r.dependency) && !files.has(r.file) && r.expiresAt > Date.now());
    candidates.sort((a,b) => (s.history.get(b.file) ?? 0) - (s.history.get(a.file) ?? 0));
    const wanted = new Set();
    for (const item of candidates) {
      if (wanted.size >= config.maxPrefetch || signal.aborted || !active(s) || epoch !== s.epoch) break;
      const file = item.file;
      if (wanted.has(file)) continue;
      const absolute = path.join(root, item.dependency);
      if (await realpath(absolute).catch(() => null) !== absolute) continue;
      const before = await readStamp(absolute);
      if (!before || before.size > config.maxFileBytes) continue;
      const version = await versionOf?.(s.agent, absolute, signal);
      if (signal.aborted || !active(s) || epoch !== s.epoch) return;
      const previous = s.jobs.get(file);
      if (previous && previous.dependency === item.dependency && previous.stamp === before.key &&
          previous.version === version && previous.schema === schema && previous.originSchema === originSchema &&
          current(s, previous) && (!previous.readyAt || store.get(previous.ref))) {
        wanted.add(file);
        continue;
      }
      if (previous) release(s, previous, 'invalidated');
      const ticket = admission(s.id, { selected: wanted.size, line: item.number });
      if (!ticket) break;
      if (s.jobs.size >= config.maxPrefetch) release(s, s.jobs.values().next().value, 'cancelled');
      const predictedAt = Date.now();
      const job = { ...item, mark: observer?.(s.id), ticket, origin, version, epoch, stamp: before.key, schema, originSchema,
        predictedAt, expiresAt: predictedAt + TTL, branches: new Set(Object.keys(options)),
        controller: new AbortController(), taskId: 'impact:' + randomUUID() };
      s.jobs.set(file, job);
      s.revision = randomUUID();
      wanted.add(file);
      s.hadPrediction = true;
      counts.predictions++;
      counts.scheduled++;
      counts.shared++;
      job.mark?.('impact-plan', { start: item.number });
      job.timer = setTimeout(() => release(s, job, 'expired'), TTL);
      job.timer.unref?.();
      audit({ event: SOURCE, outcome: 'predicted', via: item.via, owners: 2, reason: ticket.decision.reason, lines: ticket.decision.lines });
      void prepare(s, job);
    }
  }
  function observe(exec, response) {
    if (!enabled() || !config.prefetchEnabled || response?.isError !== false || exec?.host !== undefined ||
        exec?.toolStep == null || !exec.agent?.id || exec.signal?.aborted || getAgent(exec.agent.id) !== exec.agent) return;
    const { name, agent } = exec;
    const paths = changedPaths(name, exec.arguments, response.value);
    const value = !paths && referenceSample(name, response.value);
    if (!paths && !value) return;
    const s = session(agent);
    if (s.queued >= 32) { clear(s.id); return; }
    if (paths?.length) counts.changes++;
    // Preserve event order while the workspace service mounts. Keep no raw
    // tool output after processing, and never await this queue on the host.
    const epoch = s.epoch;
    s.queued++;
    s.pending = s.pending.then(async () => {
      if (!active(s)) return;
      const signal = AbortSignal.timeout(config.prefetchTimeoutMs);
      const root = path.resolve(await cwdOf(agent, signal));
      if (!active(s) || signal.aborted) return;
      if (s.root && s.root !== root) { clear(s.id); return; }
      s.root = root;
      if (paths) {
        if (epoch !== s.epoch) return;
        for (const raw of paths) {
          const file = localCode(root, raw);
          if (!file) continue;
          const old = s.jobs.get(file);
          if (old) release(s, old, 'invalidated');
          for (const [key, item] of s.refs) if (item.file === file) s.refs.delete(key);
        }
        await changed(s, name, paths, epoch, signal);
      } else {
        for (const ref of testReferences(root, name, value)) {
          const key = ref.dependency + '\0' + ref.file;
          s.refs.delete(key);
          s.refs.set(key, { ...ref, expiresAt: Date.now() + TTL });
          if (s.refs.size > 128) s.refs.delete(s.refs.keys().next().value);
        }
      }
    }).catch(() => { counts.exceptional++; }).finally(() => { s.queued--; });
  }

  async function view(agent, timeout = 500) {
    if (!sessions.get(agent?.id)?.jobs.size) return;
    const signal = AbortSignal.timeout(Math.min(timeout, config.prefetchTimeoutMs));
    let stop;
    const expired = new Promise(resolve => { stop = () => resolve(undefined); });
    signal.addEventListener('abort', stop, { once: true });
    try { return await Promise.race([snapshot(agent, signal), expired]); }
    catch { return; }
    finally { signal.removeEventListener('abort', stop); }
  }
  async function snapshot(agent, signal) {
    const s = sessions.get(agent?.id);
    if (!s || !s.jobs.size || agent !== s.agent || !active(s)) return;
    const revision = s.revision;
    const pending = [...s.jobs.values()].filter(job => current(s, job) && !job.readyAt);
    if (pending.length && path.resolve(await cwdOf(agent, signal)) !== s.root) return;
    const tests = [];
    for (const job of [...s.jobs.values()]) {
      if (pending.includes(job) || !job.readyAt || signal.aborted) continue;
      const definition = tools.get?.('read', agent);
      if (!definition || !await validate({ agent, signal, definition }, job.ref, path.join(s.root, job.file))) {
        if (!signal.aborted) release(s, job, 'invalidated');
        continue;
      }
      if (current(s, job)) tests.push({
        file: job.file, changed: job.dependency, line: job.line, via: job.via, origin: job.origin,
        predictedAt: job.predictedAt, readyAt: job.readyAt, requestedAt: job.requestedAt,
        expiresAt: job.expiresAt, reused: !!job.reused,
        branches: [...job.branches],
      });
    }
    if ((!tests.length && !pending.length) || !active(s) || signal.aborted || revision !== s.revision) return;
    const branches = Object.entries(options).filter(([key]) => tests.some(t => t.branches.includes(key)) || pending.some(job => job.branches.has(key)))
      .map(([key, steps]) => ({ key, steps: [...steps], policy: 'proposal-only' }));
    return { revision, tests, branches, pending: pending.length };
  }
  async function completion(agent, text) {
    if (!/^(?:检查|审查|验证|回归|Review|Check|Verify)(?:这次|这次改动| the)?$/.test(text)) return;
    const plan = await view(agent, 80);
    const branch = /^(?:验证|回归|Verify)/.test(text) ? 'regression' : 'review';
    const matches = plan?.tests.filter(t => !t.requestedAt && t.branches.includes(branch));
    if (!matches?.length) return;
    const count = matches.length;
    const verb = text.match(/^[A-Za-z]+|^../u)[0];
    const full = /^[A-Z]/.test(verb)
      ? verb + ' the impact of this change on ' + count + ' related test file' + (count > 1 ? 's.' : '.')
      : verb === '回归' ? '回归测试前，先检查这次改动涉及的 ' + count + ' 个测试文件。'
      : verb + '这次改动对 ' + count + ' 个相关测试文件的影响。';
    if (full.startsWith(text)) return { text: full, revision: plan.revision,
      expiresAt: Math.min(...matches.map(t => t.expiresAt)) };
  }
  async function control(agent, command) {
    const s = sessions.get(agent?.id);
    if (!s || agent !== s.agent || !active(s) || command?.revision !== s.revision) return false;
    const cwd = await cwdOf(agent, AbortSignal.timeout(config.prefetchTimeoutMs));
    return active(s) && s.root === path.resolve(cwd) && command.revision === s.revision &&
      choose(s, command.action, command.branch);
  }
  function formal(exec) {
    const s = sessions.get(exec?.agent?.id);
    if (!s?.root || !active(s) || s.agent !== exec.agent) return;
    const args = typeof exec.arguments === 'string' ? JSON.parse(exec.arguments) : exec.arguments;
    const job = s.jobs.get(localCode(s.root, args?.file_path));
    if (!job || !current(s, job)) return;
    const at = Date.now();
    job.requestedAt ??= at;
    counts.requested++;
    if (!job.readyAt) counts.late++;
    requests.set(exec, { s, job, at, started: performance.now() });
  }
  function settle(exec, hit, ok) {
    const request = requests.get(exec);
    if (!request) return;
    requests.delete(exec);
    const { s, job, at, started } = request;
    const reused = ok && hit?.source === SOURCE;
    const ms = Math.round(performance.now() - started);
    counts.elapsedMs += ms;
    job.ticket.outcome(reused, ms);
    if (reused) {
      job.reused = true;
      counts.reused++;
      if (learning() && current(s, job)) job.learn = true;
    } else if (ok && !hit) counts.native++;
    audit({ event: SOURCE, outcome: reused ? 'reused' : ok ? 'fallback' : 'failed',
      predictedAt: job.predictedAt, readyAt: job.readyAt, requestedAt: at, ms });
  }
  function finish(id, reason) {
    const s = sessions.get(id);
    if (!s) return;
    if (!s.jobs.size && !s.hadPrediction) {
      if (reason !== 'completed') reset(s);
      return;
    }
    s.hadPrediction = false;
    const completed = reason === 'completed';
    counts[completed ? 'completed' : 'aborted']++;
    audit({ event: SOURCE, outcome: completed ? 'completed' : 'aborted' });
    if (!completed) return reset(s);
    for (const job of s.jobs.values()) {
      if (job.learn && learning() && current(s, job)) {
        s.history.set(job.file, Math.min(8, (s.history.get(job.file) ?? 0) + 1));
        if (s.history.size > 32) s.history.delete(s.history.keys().next().value);
      }
      job.learn = false;
    }
  }
  function waitLimit(exec, absolute) {
    const s = sessions.get(exec.agent.id);
    if (!s?.root || !active(s)) return;
    return s.jobs.get(localCode(s.root, absolute))?.ticket.decision.waitMs;
  }
  return { waitLimit, observe, claim, view, completion, control, formal, settle, clear, clearAll, finish, validateTask,
    references: id => [...(sessions.get(id)?.jobs.values() ?? [])].map(job => job.ref).filter(Boolean),
    stats: () => ({ ...counts, active: [...sessions.values()].reduce((n,s) => n + s.jobs.size, 0) }) };
}
