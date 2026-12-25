import path from 'node:path';
import { canonicalArgs, isReadArgs, isReadValue, projectReadValue } from './derive.js';
import { sha256Text } from './hash.js';
import { fileDigest as defaultFileDigest } from './version.js';
import { speculation } from './prefetch.js';
import { stat as fsStat } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';

export function definitionFingerprint(definition) {
  return sha256Text(
    canonicalArgs({
      name: definition.name,
      description: definition.description,
      parameters: definition.parameters ?? null,
      output: definition.output?.schema ?? null,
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

export function createReuseService({
  store,
  maxFileBytes = 4194304,
  maxValueChars = 524288,
  audit = () => {},
  digestFile = defaultFileDigest,
  fsVersion,
  fsIdentity,
  resolvePath,
  onRead = () => {},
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

  async function fileStatGuard(exec, filePath) {
    try {
      const info = await fsStat(filePath);
      if (!info.isFile()) return null;
      return { size: info.size, mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs };
    } catch (error) {
      if (exec.signal?.aborted) throw error;
      return null;
    }
  }

  function sameStat(a, b) {
    return Boolean(
      a &&
        b &&
        a.size === b.size &&
        a.mtimeMs === b.mtimeMs &&
        a.ctimeMs === b.ctimeMs,
    );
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
    const fileField = speculative
      ? { target: sha256Text(requested).slice(0, 12) }
      : { file: requested };
    store.noteLookup();
    const candidates = store.candidates('read', pathKey(requested), schemaId, agentId);
    if (candidates.length === 0) {
      store.noteMiss();
      return null;
    }

    const argKey = canonicalArgs(args);
    const digests = new Map();
    const providerVersions = new Map();
    const identities = new Map();
    for (const entry of candidates) {
      if (!sameCanonicalPath(requested, entry.canonicalPath)) {
        store.drop(entry.id);
        continue;
      }
      if (typeof entry.identity === 'string' && entry.identity.length > 0 && typeof fsIdentity === 'function') {
        if (!identities.has(requested)) {
          identities.set(requested, await providerIdentity(exec, requested));
        }
        const currentIdentity = identities.get(requested);
        if (currentIdentity !== null && currentIdentity !== entry.identity) {
          continue;
        }
      }

      let verified = false;
      let verifiedBy = null;
      let currentProvider = null;
      if (typeof entry.fsVersion === 'string' && entry.fsVersion.length > 0) {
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
      if (currentProvider === null) {
        if (!digests.has(entry.canonicalPath)) {
          digests.set(entry.canonicalPath, await digest(exec, entry.canonicalPath));
        }
        const current = digests.get(entry.canonicalPath);
        verified = current !== null && current === entry.version;
        if (verified) verifiedBy = 'sha256';
      }
      if (!verified) {
        store.drop(entry.id);
        audit({ event: 'stale', tool: 'read', ...fileField });
        try {
          onStale(agentId, entry.canonicalPath);
        } catch {
          // Stale observers must never alter tool behavior.
        }
        continue;
      }

      if (argKey === entry.argsCanonical) {
        store.hit(entry.id, 'exact');
        audit({ event: 'hit', kind: 'exact', tool: 'read', ...fileField, verifiedBy });
        if (!speculative && entry.source) {
          try {
          onHit(entry.source, agentId, typeof entry.nativeDurationMs === 'number' ? entry.nativeDurationMs : 0, exec.callId ?? exec.id ?? exec.__specCallId ?? null, 'exact');
          } catch {
            // Feedback errors must never change a tool call's outcome.
          }
        }
        return { isError: false, value: entry.value };
      }

      const projected = projectReadValue(entry.value, args);
      if (projected !== null) {
        if (regionReuse === 'off') continue;
        if (regionReuse === 'shadow') {
          audit({ event: 'region-shadow', tool: 'read', ...fileField, verifiedBy, offset: projected.offset, limit: args.limit });
          continue;
        }
        store.hit(entry.id, 'range');
        audit({
          event: 'hit',
          kind: 'range',
          tool: 'read',
          ...fileField,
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
        return { isError: false, value: projected };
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

    store.add({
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
    ...(typeof nativeDurationMs === 'number' && nativeDurationMs >= 0 ? { nativeDurationMs } : {}),
      source
    });
    if (auditStore) {
      audit({ event: 'store', tool: 'read', file: args.file_path, offset: value.offset, lines: value.lines.length });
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
      served = await tryServe(exec, normalizedArgs, schemaId, agentId);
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
  }) {
    const agentId = agent?.id;
    if (typeof agentId !== 'string' || agentId.length === 0) return false;
    if (!definition || definition.name !== 'read') return false;
    if (!isReadArgs(args) || !path.isAbsolute(args.file_path)) return false;
    const schemaId = definitionFingerprint(definition);
    try {
      return await remember({ agent, signal }, args, schemaId, agentId, result, false, source, {
        beforeVersion,
        beforeStat,
      });
    } catch {
      return false;
    }
  }

  return {
    handle,
    stats: () => store.stats(),
    recordResult,
    dropPrefetched: (agentId, source = null) => store.dropPrefetched(agentId, source),
  };
}
