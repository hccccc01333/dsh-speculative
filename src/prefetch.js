import { AsyncLocalStorage } from 'node:async_hooks';
import path from 'node:path';
import { realpath } from 'node:fs/promises';
import { readStamp } from './version.js';
import { sha256Text } from './hash.js';
import { choosePrefetchRange, suggestRelatedReadPaths } from './execution/range-policy.runtime.js';

export const speculation = new AsyncLocalStorage();

export function createSpeculationGuard() {
  return {
    async preExecute(exec, next) {
      const active = speculation.getStore();
      if (!active || active.agentId !== exec.agent?.id) return next();
      const allowed = typeof active.allows === 'function' ? active.allows(exec) : exec.name === 'read';
      if (!allowed) {
        return {
          kind: 'deny',
          reason: 'speculative execution permits only allow-listed read-only calls',
          info: { name: 'SpeculativePrefetch', code: 'SPEC_NOT_ALLOWED' },
        };
      }
      const decision = await next();
      if (decision && decision.kind === 'ask') {
        return {
          kind: 'deny',
          reason: 'speculative execution does not request approval',
          info: { name: 'SpeculativePrefetch', code: 'SPEC_APPROVAL_REQUIRED' },
        };
      }
      return decision;
    },

    async approval(request, next) {
      const active = speculation.getStore();
      if (active && active.agentId === request.agent?.id) return 'rejected';
      return next();
    },
  };
}

function isInside(root, target) {
  const relative = path.relative(root, target);
  return (
    relative === '' ||
    (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
}

export function createPrefetcher({
  tools,
  adapter = null,
  getAgent,
  workingDirectory,
  recordResult,
  isPrepared = null,
  onStored = null,
  onFailure = null,
  retainCompatibleJobs = false,
  onRetain = null,
  smallFileBytes = 96 * 1024,
  maxFileBytes = 4 * 1024 * 1024,
  maxRelated = 1,
  audit = () => {},
  maxPerDraft = 2,
  timeoutMs = 3000,
  now = () => Date.now(),
  allows = (exec) => exec.name === 'read',
  realpathFn = realpath,
  versionProbe,
  identityProbe,
  candidateWeight = (candidate) =>
    typeof candidate.confidence === 'number' ? candidate.confidence : 0,
  minWeightedConfidence = 0,
}) {
  const active = new Map();
  let sequence = 0;
  const counters = {
    scheduled: 0,
    stored: 0,
    skipped: 0,
    filtered: 0,
    stale: 0,
    failed: 0,
    cancelled: 0,
    error: 0,
  };

  function report(event) {
    if (event && typeof event.outcome === 'string' && Object.hasOwn(counters, event.outcome)) {
      counters[event.outcome] += 1;
    }
    audit(event);
  }

  function finish(jobKey, controller) {
    const current = active.get(jobKey);
    if (current && current.controller === controller) {
      current.completed = true;
      current.resolveDone?.();
      active.delete(jobKey);
    }
  }

  function cancel(jobKey) {
    const current = active.get(jobKey);
    if (!current) return;
    current.resolveDone?.();
    active.delete(jobKey);
    current.controller.abort();
  }

  function cancelDraft(sessionId) {
    for (const [key, job] of active) {
      if (job.sessionId === sessionId && !job.snapshot.taskId && !job.snapshot.jobKey) cancel(key);
    }
  }

  function schedule(snapshot, candidates) {
    const sessionId = snapshot?.sessionId;
    if (typeof sessionId !== 'string' || sessionId.length === 0 || snapshot.signal?.aborted) return;
    const requestedJobKey = typeof snapshot.jobKey === 'string' && snapshot.jobKey.length > 0 ? snapshot.jobKey : sessionId;

    const configuredThreshold =
      typeof minWeightedConfidence === 'function'
        ? minWeightedConfidence(snapshot)
        : minWeightedConfidence;
    const threshold =
      typeof configuredThreshold === 'number' && Number.isFinite(configuredThreshold)
        ? configuredThreshold
        : 0;
    const targets = (candidates ?? [])
      .filter(
        (candidate) =>
          candidate.capability === 'file.read' &&
          typeof candidate.arguments?.path === 'string' &&
          candidate.arguments.path.length > 0,
      )
      .map((candidate) => ({ candidate, weight: candidateWeight(candidate, snapshot) }))
      .filter((item) => snapshot.taskId || item.weight >= threshold)
      .sort((a, b) => b.weight - a.weight)
      .slice(0, typeof maxPerDraft === 'function' ? maxPerDraft() : maxPerDraft)
      .map((item) => item.candidate);
    if (targets.length === 0) {
      if (!snapshot.taskId && !snapshot.jobKey) cancelDraft(sessionId);
      return;
    }
    if (!snapshot.taskId && maxRelated > 0) {
      const seenPaths = new Set(targets.map((candidate) => path.normalize(candidate.arguments.path)));
      const related = [];
      for (const target of targets) {
        for (const suggestion of suggestRelatedReadPaths(target.arguments.path)) {
          const key = path.normalize(suggestion);
          if (seenPaths.has(key)) continue;
          seenPaths.add(key);
          related.push({ id: `file.read.related:${key}`, capability: 'file.read', arguments: { path: suggestion }, confidence: 0.35, source: target.source ?? 'related', related: true });
          if (related.length >= maxRelated) break;
        }
        if (related.length >= maxRelated) break;
      }
      targets.push(...related);
    }
    let jobKey = snapshot.taskId ? Symbol(snapshot.taskId) : requestedJobKey;
    if (!snapshot.taskId && retainCompatibleJobs && requestedJobKey === sessionId) {
      const resourceKey = targets.map((candidate) => path.normalize(candidate.arguments.path)).sort().join('\u001f');
      jobKey = `${sessionId}:retain:${resourceKey}`;
      // The read can outlive the transaction that requested it. Stage its
      // result for the latest compatible draft, even during recordResult().
      const retained = active.get(jobKey);
      if (retained) {
        retained.snapshot = snapshot;
        try { onRetain?.(snapshot); } catch { /* optional view */ }
        return;
      }
      for (const activeKey of [...active.keys()]) {
        if (typeof activeKey === 'string' && active.get(activeKey)?.sessionId === sessionId && activeKey.startsWith(`${sessionId}:retain:`)) cancel(activeKey);
      }
    } else {
      cancel(jobKey);
    }
    if (!tools || !workingDirectory || typeof workingDirectory.ensure !== 'function') return;

    const agent = getAgent?.(sessionId);
    if (!agent || snapshot.signal?.aborted) return;

    const controller = new AbortController();
    let resolveDone;
    const done = new Promise((resolve) => { resolveDone = resolve; });
    active.set(jobKey, { controller, snapshot, sessionId, targets: [], requestedPaths: targets.map((candidate) => path.normalize(candidate.arguments.path)), completed: false, done, resolveDone });
    counters.scheduled += 1;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs), ...(snapshot.signal ? [snapshot.signal] : [])]);
    const abort = () => {
      const current = active.get(jobKey);
      if (current?.controller !== controller) return;
      current.resolveDone();
      active.delete(jobKey);
    };
    signal.addEventListener('abort', abort, { once: true });
    return run(snapshot, agent, targets, signal, controller, jobKey)
      .catch(() => undefined)
      .finally(() => {
        signal.removeEventListener('abort', abort);
        finish(jobKey, controller);
      });
  }

  async function run(snapshot, agent, targets, signal, controller, jobKey) {
    const sessionId = snapshot.sessionId;
    const startedAt = now();
    let cwd;
    try {
      cwd = await workingDirectory.ensure(agent, signal);
    } catch {
      cwd = null;
    }
    if (signal.aborted || typeof cwd !== 'string' || cwd.length === 0) {
      report({
        event: 'prefetch',
        outcome: signal.aborted ? 'cancelled' : 'skipped',
        reason: signal.aborted ? 'aborted' : 'no-cwd',
      });
      finish(jobKey, controller);
      return;
    }

    let readable = [];
    for (const target of targets) {
      const raw = target.arguments.path;
      const absolute = path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(cwd, raw);
      if (!isInside(cwd, absolute)) continue;
      readable.push({ absolute, target });
    }
    if (readable.length === 0) {
      report({ event: 'prefetch', outcome: 'filtered', reason: 'outside-workspace' });
      finish(jobKey, controller);
      return;
    }

    let realRoot;
    try {
      realRoot = await realpathFn(cwd);
    } catch {
      realRoot = null;
    }
    if (signal.aborted) {
      report({ event: 'prefetch', outcome: 'cancelled', reason: 'aborted' });
      finish(jobKey, controller);
      return;
    }
    if (typeof realRoot !== 'string' || realRoot.length === 0) {
      report({ event: 'prefetch', outcome: 'filtered', reason: 'realpath-failed' });
      finish(jobKey, controller);
      return;
    }
    if (snapshot.taskId && (snapshot.workspace !== path.resolve(cwd) || snapshot.workspace !== realRoot)) return;
    const verified = [];
    for (const item of readable) {
      try {
        const realTarget = await realpathFn(item.absolute);
        if (isInside(realRoot, realTarget) && (!snapshot.taskId || realTarget === item.absolute)) verified.push(item);
      } catch {
        // Nonexistent or unreadable targets are not prefetched.
      }
    }
    readable = verified;
    const activeState = active.get(jobKey);
    if (activeState && activeState.controller === controller) activeState.targets = readable.map((item) => item.absolute);
    if (readable.length === 0) {
      report({ event: 'prefetch', outcome: 'filtered', reason: 'outside-workspace' });
      finish(jobKey, controller);
      return;
    }

    const definition = tools.get?.('read', agent);
    if (!definition || definition.name !== 'read') {
      report({ event: 'prefetch', outcome: 'skipped', reason: 'no-read-definition' });
      finish(jobKey, controller);
      return;
    }

    const guards = [];
    const pending = [];
    for (const item of readable) {
      const { absolute, target } = item;
      let beforeVersion = null;
      const beforeStat = await readStamp(absolute);
      if (snapshot.taskId && (!beforeStat || beforeStat.size > maxFileBytes)) return;
      const decision = choosePrefetchRange({ fileSize: beforeStat?.size ?? 0, hint: target.arguments, smallFileBytes, maxFileBytes });
      item.readArgs = decision?.args ?? {};
      item.rangeLevel = decision?.level ?? 'L3';
      if (beforeStat && isPrepared?.(sessionId, { file_path: absolute, ...item.readArgs }, beforeStat.key)) {
        report({ event: 'prefetch', outcome: 'skipped', reason: 'already-prepared' });
        continue;
      }
      pending.push(item);
      if (typeof versionProbe === 'function') {
        try {
          const probed = await versionProbe(agent, absolute, signal);
          if (typeof probed === 'string' && probed.length > 0) beforeVersion = probed;
        } catch {
          beforeVersion = null;
        }
      }
      const beforeIdentity = snapshot.taskId && identityProbe ? await identityProbe(agent, absolute, signal) : null;
      guards.push({ beforeVersion, beforeIdentity, beforeStat });
    }
    readable = pending;
    if (!readable.length) return;
    if (controller.signal.aborted || signal.aborted) {
      report({ event: 'prefetch', outcome: 'stale', ms: now() - startedAt });
      finish(jobKey, controller);
      return;
    }

    const calls = readable.map((item) => {
      const { absolute } = item;
      return {
        type: 'tool-call',
        id: `spec_read_${++sequence}_${Date.now()}`,
        name: 'read',
        arguments: JSON.stringify({ file_path: absolute, ...item.readArgs }),
      };
    });

    let batch;
    try {
      batch = await speculation.run({ agentId: agent.id, allows, prefetch: true }, () => {
        if (adapter) {
          return (async () => {
            const batches = await Promise.all(
              calls.map((call) =>
                adapter.execute(
                  { name: call.name, arguments: JSON.parse(call.arguments) },
                  signal,
                  { agent, onStart: () => { activeState.started = true; snapshot.onStart?.(); } },
                ),
              ),
            );
            const results = [];
            for (const one of batches) {
              if (Array.isArray(one?.results)) results.push(...one.results);
            }
            return { results };
          })();
        }
        activeState.started = true;
        return tools.execute({ calls, signal, maxParallelToolCalls: 1, agent });
      });
    } catch (error) {
      const timedOut = error?.name === 'TimeoutError' || /timed out|timeout/i.test(String(error?.message ?? ''));
      if (timedOut && typeof onFailure === 'function') {
        try { onFailure({ failure: 'tool-timeout', sessionId: agent.id }); } catch { /* best-effort */ }
      }
      const interrupted = signal.aborted
        || (typeof error?.message === 'string' && /preempted|cancelled|aborted/i.test(error.message));
      report({
        event: 'prefetch',
        outcome: interrupted ? 'cancelled' : 'error',
        reason: error?.name ?? 'error',
        ms: now() - startedAt,
      });
      finish(jobKey, controller);
      return;
    }

    if (controller.signal.aborted || signal.aborted) {
      report({ event: 'prefetch', outcome: 'stale', ms: now() - startedAt });
      finish(jobKey, controller);
      return;
    }

    let resultRef;
    for (let index = 0; index < readable.length; index += 1) {
      const absolute = readable[index].absolute;
      const item = batch?.results?.[index];
      if (!item || item.result?.isError !== false) {
        report({
          event: 'prefetch',
          outcome: 'failed',
          target: sha256Text(absolute).slice(0, 12),
          ms: now() - startedAt,
        });
        continue;
      }
      let stored = false;
      try {
        stored = await recordResult({
          agent,
          definition,
          args: { file_path: absolute, ...readable[index].readArgs },
          result: item.result,
          taskId: snapshot.taskId,
          workspace: snapshot.workspace,
          onRecorded: (id) => { resultRef = id; },
          signal,
          source: readable[index].target.source ?? null,
          related: readable[index].target.related === true,
          beforeVersion: guards[index]?.beforeVersion ?? null,
          beforeIdentity: guards[index]?.beforeIdentity ?? null,
          beforeStat: guards[index]?.beforeStat ?? null,
        });
      } catch {
        stored = false;
      }
      if (stored && !snapshot.taskId && typeof onStored === 'function' &&
          activeState?.controller === controller && !signal.aborted && !activeState.snapshot.signal?.aborted) {
        try {
          await onStored({
            agent,
            snapshot: activeState.snapshot,
            cwd,
            resultRef,
            absolute,
            args: { file_path: absolute, ...readable[index].readArgs },
            related: readable[index].target.related === true,
            result: item.result,
            source: readable[index].target.source ?? null,
          });
        } catch {
          // Optional staging observers must never change prefetch accounting.
        }
      }
      report({
        event: 'prefetch',
        outcome: stored ? 'stored' : 'skipped',
        target: sha256Text(absolute).slice(0, 12),
        rangeLevel: readable[index].rangeLevel,
        ...(readable[index].target.related === true ? { related: true } : {}),
        ms: now() - startedAt,
      });
    }
    finish(jobKey, controller);
    return resultRef;
  }

  async function waitFor(sessionId, absolutePath, rawPath = null, waitMs = 25, observe) {
    if (!Number.isFinite(waitMs) || waitMs <= 0) return false;
    const norm = (value) => {
      if (typeof value !== 'string' || value.length === 0) return null;
      const n = path.normalize(value);
      return process.platform === 'win32' ? n.toLowerCase() : n;
    };
    const absKey = norm(absolutePath);
    const rawKey = norm(rawPath);
    const matches = [...active.values()].filter((state) => state.sessionId === sessionId && (
      (Array.isArray(state.targets) && state.targets.some((value) => norm(value) === absKey)) ||
      (rawKey !== null && Array.isArray(state.requestedPaths) && state.requestedPaths.some((value) => norm(value) === rawKey)) ||
      (absKey !== null && Array.isArray(state.requestedPaths) && state.requestedPaths.some((value) => norm(value) === absKey))
    ));
    if (matches.length === 0) return false;
    const waiter = Promise.all(matches.map((state) => state.done.then(() => state.completed === true)));
    let timer;
    const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve([false]), waitMs); });
    try {
      const results = await Promise.race([waiter, timeout]);
      const shared = Array.isArray(results) && results.some(Boolean);
      try { observe?.(shared); } catch { /* the foreground read always proceeds */ }
      return shared;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    schedule,
    cancel,
    cancelDraft,
    cancelSession(sessionId) {
      for (const [key, job] of active) if (job.sessionId === sessionId) cancel(key);
    },
    cancelAll() { for (const key of active.keys()) cancel(key); },
    waitFor,
    pendingFor: snapshot => [...active.values()].some(job => job.snapshot === snapshot),
    runningFor: snapshot => [...active.values()].some(job => job.snapshot === snapshot && job.started && !job.controller.signal.aborted),
    size: () => active.size,
    stats: () => ({ ...counters, active: active.size }),
  };
}
