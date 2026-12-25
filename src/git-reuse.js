import { definitionFingerprint } from './reuse.js';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { gitHead as defaultGitHead, isInside, planPwshGitLog } from './git-log.js';
import { sha256Text } from './hash.js';
import { speculation } from './prefetch.js';
import { performance } from 'node:perf_hooks';

function pathKey(filePath) {
  const normalized = path.normalize(filePath);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

export function createGitReuseService({
  store,
  audit = () => {},
  workingDirectory,
  gitHead = defaultGitHead,
  maxValueChars = 524288,
  onHit = () => {},
  onStore = () => {},
  onStale = () => {},
}) {
  async function handle(exec, next) {
    if (!exec || exec.name !== 'pwsh' || exec.host !== undefined) return next();
    const agentId = exec.agent?.id;
    if (typeof agentId !== 'string' || agentId.length === 0) return next();
    const definition = exec.definition;
    if (!definition || definition.name !== 'pwsh') return next();
    if (!workingDirectory || typeof workingDirectory.ensure !== 'function') return next();

    let cwd;
    try {
      cwd = await workingDirectory.ensure(exec.agent, exec.signal);
    } catch {
      return next();
    }
    const planned = planPwshGitLog(exec.arguments, cwd);
    if (!planned) return next();
    try {
      const [realCwd, realWorkdir] = await Promise.all([
        realpath(cwd),
        realpath(planned.workdir),
      ]);
      // Allow Windows 8.3/symlink aliases of the same inside-cwd directory; only containment matters.
      if (!isInside(realCwd, realWorkdir)) {
        return next();
      }
    } catch {
      return next();
    }

    let head;
    try {
      head = await gitHead(planned.workdir, exec.signal);
    } catch {
      head = null;
    }
    if (!head) return next();

    const schemaId = definitionFingerprint(definition);
    const target = sha256Text(planned.workdir).slice(0, 12);

    try {
      const candidates = store.candidates('pwsh.gitlog', planned.key, schemaId, agentId);
      for (const entry of candidates) {
        if (entry.version === head && entry.argsCanonical === planned.key) {
          store.hit(entry.id, 'exact');
          audit({ event: 'command-hit', plan: planned.plan.key, target });
          if (!speculation.getStore()) {
            try {
        onHit('git', agentId, typeof entry.nativeDurationMs === 'number' ? entry.nativeDurationMs : 0, exec.callId ?? exec.id ?? exec.__specCallId ?? null, 'exact');
            } catch {
              // Feedback errors must never change a tool call's outcome.
            }
          }
          return { isError: false, value: entry.value };
        }
    store.drop(entry.id);
    audit({ event: 'command-stale', plan: planned.plan.key, target });
    try {
      onStale(agentId, planned.workdir);
    } catch {
      // Stale observers must never alter tool behavior.
    }
  }
    } catch {
      // Cache errors must never change a tool call's outcome.
    }

    const nativeStartedAt = performance.now();
    const result = await next();
    const nativeDurationMs = Math.max(0, performance.now() - nativeStartedAt);
    try {
      if (
        result &&
        result.isError === false &&
        result.concludesTurn !== true &&
        (result.additionalContexts?.length ?? 0) === 0
      ) {
        const value = result.value;
        let cacheable =
          value &&
          typeof value === 'object' &&
          value.kind === 'foreground' &&
          value.exitCode === 0 &&
          value.timedOut !== true &&
          value.aborted !== true;
        if (cacheable) {
          try {
            cacheable = Buffer.byteLength(JSON.stringify(value), 'utf8') <= maxValueChars;
          } catch {
            cacheable = false;
          }
        }
        if (cacheable) {
          const after = await gitHead(planned.workdir, exec.signal);
          if (after && after === head) {
            store.add({
              tool: 'pwsh.gitlog',
              agentId,
              source: speculation.getStore() ? 'git' : undefined,
              requestedPath: planned.key,
              schemaId,
              argsCanonical: planned.key,
              canonicalPath: planned.workdir,
              version: after,
              value,
              nativeDurationMs,
            });
            audit({ event: 'command-store', plan: planned.plan.key, target });
            try {
              onStore('git', agentId);
            } catch {
              // Feedback errors must never change a tool call's outcome.
            }
          }
        }
      }
    } catch {
      // Cache population errors are ignored.
    }
    return result;
  }

  return { handle, stats: () => store.stats() };
}
