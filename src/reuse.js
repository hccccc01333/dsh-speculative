import path from 'node:path';
import { canonicalArgs, isReadArgs, isReadValue, projectReadValue } from './derive.js';
import { sha256Text } from './hash.js';
import { fileDigest as defaultFileDigest, readStamp } from './version.js';
import { speculation } from './prefetch.js';
import { realpath } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';

export function definitionFingerprint(definition) {
  return sha256Text(
    canonicalArgs({
      name: definition.name,
      description: definition.description,
      parameters: definition.parameters ?? null,
      output: definition.output?.schema ?? definition.outputSchema ?? null,
      host: definition.host ?? null
    })
  );
}

function sameCanonicalPath(requested, canonical) {
  if (typeof requested !== 'string' || typeof canonical !== 'string') return false;
  if (!path.isAbsolute(requested) || !path.isAbsolute(canonical)) return false;
  const a = path.normalize(requested);
  const b = path.normalize(canonical);
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function pathKey(filePath) {
  const normalized = path.normalize(filePath);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

/**
 * SWAN-style multi-segment reconstruction. Every input entry has already been
 * version-verified by the caller. Overlapping lines must agree; all requested
 * line numbers must be present with no gap. Returns null on gap/conflict.
 */
function combineVerifiedSegments(entries, incoming) {
  if (!Array.isArray(entries) || entries.length < 2 || !isReadArgs(incoming) || !Number.isInteger(incoming.limit)) return null;
  let totalLines = null;
  let pathValue = null;
  const linesByNumber = new Map();
  let conflict = false;
  for (const entry of entries) {
    const value = entry.value;
    if (!isReadValue(value)) return null;
    if (totalLines === null) { totalLines = value.totalLines; pathValue = value.path; }
    else if (value.totalLines !== totalLines) return null;
    for (const line of value.lines) {
      const existing = linesByNumber.get(line.number);
      if (existing && existing.text !== line.text) { conflict = true; return { conflict: true }; }
      linesByNumber.set(line.number, line);
    }
  }
  if (conflict || totalLines === null) return null;
  const start = incoming.offset === undefined ? 1 : incoming.offset;
  if (totalLines === 0) return null;
  if (start > totalLines) return null;
  const end = Math.min(totalLines, start + incoming.limit - 1);
  const lines = [];
  for (let number = start; number <= end; number += 1) {
    const line = linesByNumber.get(number);
    if (!line) return null;
    lines.push(line);
  }
  return { value: { path: pathValue, offset: start, lines, totalLines }, used: entries };
}

export function createReuseService({
  store,
  maxFileBytes = 4194304,
  maxValueChars = 524288,
  audit = () => {},
  digestFile = defaultFileDigest,
  fsVersion,
  fsIdentity,
  resolvePath,
  validateTask,
  onRead = () => {},
  onNative = () => {},
  onServe = () => {},
  onHit = () => {},
  onStore = () => {},
  onStale = () => {},
  regionReuse = 'verified'
}) {
  async function digest(exec, filePath) {
    try {
      return await digestFile(filePath, { maxBytes: maxFileBytes, signal: exec.signal });
    } catch (error) {
      if (exec.signal?.aborted) throw error;
      return null;
    }
  }

  async function providerVersion(exec, filePath) {
    if (typeof fsVersion !== 'function') return null;
    try {
      const version = await fsVersion(exec.agent, filePath, exec.signal);
      return typeof version === 'string' && version.length > 0 ? version : null;
    } catch (error) {
      if (exec.signal?.aborted) throw error;
      return null;
    }
  }

  async function providerIdentity(exec, filePath) {
    if (typeof fsIdentity !== 'function') return null;
    try {
      const identity = await fsIdentity(exec.agent, filePath, exec.signal);
      return typeof identity === 'string' && identity.length > 0 ? identity : null;
    } catch (error) {
      if (exec.signal?.aborted) throw error;
      return null;
    }
  }

  const fileStatGuard = (_exec, filePath) => readStamp(filePath);
  const sameStat = (a, b) => Boolean(a?.key && a.key === b?.key);

  async function validateReference(exec, id, requested) {
    const entry = store.get(id);
    try {
      if (!entry || !entry.stamp || entry.agentId !== exec.agent?.id ||
          entry.canonicalPath !== requested || !exec.definition ||
          entry.schemaId !== definitionFingerprint(exec.definition)) return false;
      if (entry.workspace) {
        if (!resolvePath || await resolvePath(exec.agent, exec.signal, '.') !== entry.workspace) return false;
        const [root, file] = await Promise.all([realpath(entry.workspace), realpath(requested)]);
        if (root !== entry.workspace || file !== requested) return false;
      }
      // These metadata probes are independent. Keep the digest bracketed
      // by matching stamps and recheck task ownership before serving.
      const [identity, version, before] = await Promise.all([
        entry.identity && providerIdentity(exec, requested),
        entry.fsVersion && providerVersion(exec, requested),
        readStamp(requested),
      ]);
      if (identity !== entry.identity || version !== entry.fsVersion || before?.key !== entry.stamp ||
          exec.signal?.aborted || await digest(exec, requested) !== entry.version) return false;
      if (entry.source === 'change-impact' && (!validateTask || !await validateTask(entry, exec))) return false;
      return !exec.signal?.aborted && (await readStamp(requested))?.key === entry.stamp && store.get(id) === entry;
    } catch {
      return false;
    }
  }

  const timings = { samples: 0, waitMs: 0, checks: 0, verificationMs: 0 };
  function observe(field, count, duration) {
    const n = Math.min(16, ++timings[count]);
    timings[field] += (Math.min(3000, duration) - timings[field]) / n;
  }

  async function absolutePathFor(exec, filePath) {
    if (path.isAbsolute(filePath)) return path.normalize(filePath);
    if (typeof resolvePath !== 'function') return null;
    try {
      const resolved = await resolvePath(exec.agent, exec.signal, filePath);
      if (typeof resolved !== 'string' || !path.isAbsolute(resolved)) return null;
      return path.normalize(resolved);
    } catch {
      return null;
    }
  }

  async function tryServe(exec, args, schemaId, agentId) {
    const requested = args.file_path;
    const speculative = speculation.getStore();
    const serve = (value, kind, source, segments = 1, pieces = []) => {
      try { if (!speculative) onServe(exec, kind, source, segments, pieces.slice(0,8).map(e=>[e.value.offset, e.value.lines.length])); } catch { /* observation only */ }
      return { isError: false, value };
    };
    store.noteLookup();
    const candidates = store.candidates('read', pathKey(requested), schemaId, agentId);
    if (candidates.length === 0) {
      store.noteMiss();
      return null;
    }

    const target = sha256Text(requested).slice(0, 12);
    const argKey = canonicalArgs(args);
    const digests = new Map();
    const providerVersions = new Map();
    const identities = new Map();
    const verifiedSegments = [];
    for (const entry of candidates) {
      if (!sameCanonicalPath(requested, entry.canonicalPath)) {
        store.drop(entry.id);
        continue;
      }
      if (entry.stamp && !await validateReference(exec, entry.id, requested)) {
        store.drop(entry.id);
        try { onStale(agentId, entry.canonicalPath); } catch { /* optional */ }
        continue;
      }
      if (!entry.stamp && typeof entry.identity === 'string' && entry.identity.length > 0 && typeof fsIdentity === 'function') {
        if (!identities.has(requested)) {
          identities.set(requested, await providerIdentity(exec, requested));
        }
        const currentIdentity = identities.get(requested);
        if (currentIdentity !== null && currentIdentity !== entry.identity) {
          continue;
        }
      }

      let verified = Boolean(entry.stamp);
      let verifiedBy = verified ? 'sha256' : null;
      let currentProvider = null;
      if (!entry.stamp && typeof entry.fsVersion === 'string' && entry.fsVersion.length > 0) {
        if (!providerVersions.has(entry.canonicalPath)) {
          providerVersions.set(
            entry.canonicalPath,
            await providerVersion(exec, entry.canonicalPath),
          );
        }
        currentProvider = providerVersions.get(entry.canonicalPath);
        if (currentProvider !== null) {
          verified = currentProvider === entry.fsVersion;
          if (verified) verifiedBy = 'fs';
        }
      }
      if (!entry.stamp && currentProvider === null) {
        if (!digests.has(entry.canonicalPath)) {
          digests.set(entry.canonicalPath, await digest(exec, entry.canonicalPath));
        }
        const current = digests.get(entry.canonicalPath);
        verified = current !== null && current === entry.version;
        if (verified) verifiedBy = 'sha256';
      }
      if (!verified) {
        store.drop(entry.id);
        audit({ event: 'stale', tool: 'read', target });
        try {
          onStale(agentId, entry.canonicalPath);
        } catch {
          // Stale observers must never alter tool behavior.
        }
        continue;
      }

      if (argKey === entry.argsCanonical) {
        store.hit(entry.id, 'exact');
        audit({ event: 'hit', kind: 'exact', tool: 'read', target, verifiedBy });
        if (!speculative && entry.source) {
          try {
          onHit(entry.source, agentId, typeof entry.nativeDurationMs === 'number' ? entry.nativeDurationMs : 0, exec.callId ?? exec.id ?? exec.__specCallId ?? null, 'exact');
          } catch {
            // Feedback errors must never change a tool call's outcome.
          }
        }
        return serve(entry.value, 'exact', entry.source);
      }

      const projected = projectReadValue(entry.value, args);
      if (projected !== null) {
        if (isReadValue(entry.value)) verifiedSegments.push(entry);
        if (regionReuse === 'off') continue;
        if (regionReuse === 'shadow') {
          audit({ event: 'region-shadow', tool: 'read', target, verifiedBy, offset: projected.offset, limit: args.limit });
          continue;
        }
        store.hit(entry.id, 'range');
        audit({
          event: 'hit',
          kind: 'range',
          tool: 'read',
          target,
          verifiedBy,
          offset: projected.offset,
          limit: args.limit
        });
        if (!speculative && entry.source) {
          try {
          onHit(entry.source, agentId, typeof entry.nativeDurationMs === 'number' ? entry.nativeDurationMs : 0, exec.callId ?? exec.id ?? exec.__specCallId ?? null, 'derived');
          } catch {
            // Feedback errors must never change a tool call's outcome.
          }
        }
        return serve(projected, 'range', entry.source, 1, [entry]);
      }
      if (verified && isReadValue(entry.value)) verifiedSegments.push(entry);
    }

    if (verifiedSegments.length >= 2 && regionReuse !== 'off') {
      const combined = combineVerifiedSegments(verifiedSegments.filter(entry => store.get(entry.id) === entry), args);
      if (combined?.conflict) {
        for (const entry of verifiedSegments) store.drop(entry.id);
        audit({ event: 'region-conflict', tool: 'read', target, segments: verifiedSegments.length });
        store.noteMiss();
        return null;
      }
      if (combined) {
        if (regionReuse === 'shadow') {
          audit({ event: 'region-shadow', tool: 'read', target, joined: true, segments: combined.used.length });
        } else {
          store.hit(combined.used[0].id, 'range');
          audit({ event: 'hit', kind: 'range', tool: 'read', target, verifiedBy: 'multi-segment', offset: combined.value.offset, limit: args.limit, segments: combined.used.length });
          if (!speculative && combined.used[0].source) {
            try {
              onHit(combined.used[0].source, agentId, typeof combined.used[0].nativeDurationMs === 'number' ? combined.used[0].nativeDurationMs : 0, exec.callId ?? exec.id ?? exec.__specCallId ?? null, 'derived');
            } catch {
              // Feedback errors must never change a tool call's outcome.
            }
          }
          return serve(combined.value, 'range', combined.used.find(e => e.source)?.source, combined.used.length, combined.used);
        }
      }
    }

    store.noteMiss();
    return null;
  }

  async function remember(
    exec,
    args,
    schemaId,
    agentId,
    result,
    auditStore = true,
    source = null,
    guard = null,
    nativeDurationMs = null,
  ) {
    if (!result || result.isError !== false) return false;
    if (result.concludesTurn === true) return false;
    if ((result.additionalContexts?.length ?? 0) > 0) return false;

    const value = result.value;
    if (!isReadValue(value)) return false;
    if (!sameCanonicalPath(args.file_path, value.path)) return false;

    let bytes;
    try {
      bytes = Buffer.byteLength(JSON.stringify(value), 'utf8');
    } catch {
      return false;
    }
    if (bytes > maxValueChars) return false;

    const beforeProvider = await providerVersion(exec, value.path);
    const identity = await providerIdentity(exec, value.path);
    let version = null;
    let storedFsVersion = null;
    if (beforeProvider !== null) {
      if (guard?.beforeVersion !== null && guard?.beforeVersion !== undefined) {
        if (beforeProvider !== guard.beforeVersion) return false;
      } else if (guard?.beforeStat) {
        const nowStat = await fileStatGuard(exec, value.path);
        if (!sameStat(guard.beforeStat, nowStat)) return false;
      }
      version = await digest(exec, value.path);
      if (version === null) return false;
      const afterProvider = await providerVersion(exec, value.path);
      if (afterProvider !== beforeProvider) return false;
      storedFsVersion = beforeProvider;
    } else {
      const baseline = guard?.beforeStat ?? (await fileStatGuard(exec, value.path));
      if (guard?.beforeStat && !sameStat(guard.beforeStat, baseline)) return false;
      version = await digest(exec, value.path);
      if (version === null) return false;
      if (baseline !== null) {
        const afterStat = await fileStatGuard(exec, value.path);
        if (!sameStat(baseline, afterStat)) return false;
      }
    }

    if (guard?.taskId) {
      if (!guard.workspace || !guard.beforeStat || !projectReadValue(value, args) ||
          guard.beforeIdentity !== identity ||
          value.path !== args.file_path || await realpath(value.path) !== value.path ||
          !value.lines.length || value.lines.length > args.limit || value.offset !== args.offset ||
          (guard.beforeVersion != null && !storedFsVersion)) return false;
    }
    if (guard?.beforeStat && !sameStat(guard.beforeStat, await readStamp(value.path))) return false;
    if (exec.signal?.aborted) return false;
    const id = store.add({
      tool: 'read',
      agentId,
      requestedPath: pathKey(args.file_path),
      schemaId,
      argsCanonical: canonicalArgs(args),
      canonicalPath: value.path,
      version,
      fsVersion: storedFsVersion,
      identity,
      value,
      ...(guard?.onRecorded && guard.beforeStat ? { stamp: guard.beforeStat.key } : {}),
      ...(guard?.taskId ? { taskId: guard.taskId, workspace: guard.workspace } : {}),
      ...(typeof nativeDurationMs === 'number' && nativeDurationMs >= 0 ? { nativeDurationMs } : {}),
      source
    });
    guard?.onRecorded?.(id);
    if (auditStore) {
      audit({ event: 'store', tool: 'read', target: sha256Text(args.file_path).slice(0, 12), offset: value.offset, lines: value.lines.length });
    }
    if (source) {
      try {
        onStore(source, agentId);
      } catch {
        // Feedback errors must never change a tool call's outcome.
      }
    }
    return true;
  }

  async function handle(exec, next) {
    if (speculation.getStore()?.prefetch) return next();
    if (!exec || exec.name !== 'read' || exec.host !== undefined) return next();
    const agentId = exec.agent?.id;
    if (typeof agentId !== 'string' || agentId.length === 0) return next();
    const definition = exec.definition;
    if (!definition || definition.name !== 'read') return next();

    const args = exec.arguments;
    if (!isReadArgs(args)) return next();
    const resolved = await absolutePathFor(exec, args.file_path);
    if (resolved === null) return next();
    const normalizedArgs =
      args.file_path === resolved ? args : { ...args, file_path: resolved };

    const speculative = speculation.getStore();
    if (!speculative) {
      try {
        onRead(agentId, normalizedArgs.file_path);
      } catch {
        // History recording must never change a tool call's outcome.
      }
    }

    const schemaId = definitionFingerprint(definition);

    let served = null;
    try {
      const started = performance.now();
      served = await tryServe(exec, normalizedArgs, schemaId, agentId);
      if (served && !speculative) observe('verificationMs', 'checks', performance.now() - started);
    } catch (error) {
      if (exec.signal?.aborted) return next();
      served = null;
    }
    if (served !== null) return served;

    let beforeVersion = null;
    let beforeStat = null;
    try {
      beforeVersion = await providerVersion(exec, normalizedArgs.file_path);
      if (beforeVersion === null) {
        beforeStat = await fileStatGuard(exec, normalizedArgs.file_path);
      }
    } catch (error) {
      if (exec.signal?.aborted) return next();
    }

    const nativeStartedAt = performance.now();
    const result = await next();
    const nativeDurationMs = Math.max(0, performance.now() - nativeStartedAt);
    if (!speculative && result?.isError === false) {
      observe('waitMs', 'samples', nativeDurationMs);
      try { onNative(exec, nativeDurationMs); } catch { /* timing only */ }
    }
    try {
      await remember(exec, normalizedArgs, schemaId, agentId, result, !speculative, null, {
        beforeVersion,
        beforeStat,
      }, nativeDurationMs);
    } catch {
      // Cache population must never change a tool call's outcome.
    }
    return result;
  }

  async function recordResult({
    agent,
    definition,
    args,
    result,
    signal,
    source = null,
    beforeVersion = null,
    beforeStat = null,
    beforeIdentity = null,
    onRecorded, taskId, workspace,
  }) {
    const agentId = agent?.id;
    if (typeof agentId !== 'string' || agentId.length === 0) return false;
    if (!definition || definition.name !== 'read') return false;
    if (!isReadArgs(args) || !path.isAbsolute(args.file_path)) return false;
    const schemaId = definitionFingerprint(definition);
    try {
      return await remember({ agent, signal }, args, schemaId, agentId, result, false, source, {
        beforeVersion,
        beforeStat, beforeIdentity, onRecorded, taskId, workspace,
      });
    } catch {
      return false;
    }
  }

  return {
    handle,
    stats: () => store.stats(),
    recordResult,
    validateReference,
    timings: () => ({ ...timings }),
    dropPrefetched: (agentId, source = null) => store.dropPrefetched(agentId, source),
  };
}
