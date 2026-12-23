import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const MAX_LIMIT = 50;

function pathKey(filePath) {
  const normalized = path.normalize(filePath);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

export function isInside(root, target) {
  const relative = path.relative(root, target);
  return (
    relative === '' ||
    (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
}

/**
 * Parse only the fixed shape of a read-only Git history query:
 *   git log --oneline -<n> | -n <n> | --max-count=<n> [HEAD]
 * Flags may appear in any order; every token must be one of the allowed forms.
 */
export function parseGitLogCommand(command) {
  if (typeof command !== 'string' || command.length === 0) return null;
  const parts = command.trim().split(/\s+/);
  if (parts.length < 4 || parts[0] !== 'git' || parts[1] !== 'log') return null;

  let oneline = false;
  let limit = null;
  let head = false;
  for (let index = 2; index < parts.length; index += 1) {
    const part = parts[index];
    if (part === '--oneline') {
      if (oneline) return null;
      oneline = true;
      continue;
    }
    if (part === 'HEAD') {
      if (head) return null;
      head = true;
      continue;
    }
    if (part === '-n') {
      if (limit !== null) return null;
      const value = Number(parts[index + 1]);
      if (!Number.isInteger(value) || value < 1 || value > MAX_LIMIT) return null;
      limit = value;
      index += 1;
      continue;
    }
    if (/^-\d+$/.test(part)) {
      if (limit !== null) return null;
      const value = Number(part.slice(1));
      if (!Number.isInteger(value) || value < 1 || value > MAX_LIMIT) return null;
      limit = value;
      continue;
    }
    if (part.startsWith('--max-count=')) {
      if (limit !== null) return null;
      const value = Number(part.slice('--max-count='.length));
      if (!Number.isInteger(value) || value < 1 || value > MAX_LIMIT) return null;
      limit = value;
      continue;
    }
    return null;
  }

  if (!oneline || limit === null) return null;
  return { kind: 'git.log', limit, oneline: true, key: `git-log:oneline:${limit}` };
}

export function resolveGitWorkdir(workdir, cwd) {
  if (typeof cwd !== 'string' || cwd.length === 0) return null;
  if (workdir === undefined) return path.normalize(cwd);
  if (typeof workdir !== 'string') return null;
  const resolved = path.isAbsolute(workdir)
    ? path.normalize(workdir)
    : path.resolve(cwd, workdir);
  return isInside(cwd, resolved) ? resolved : null;
}

/**
 * Validate one `pwsh` argument object as a cacheable git-log call and return
 * the canonical plan, resolved workdir and cache key. Anything that changes
 * execution semantics (background, escalation, explicit timeout) is rejected.
 */
export function planPwshGitLog(args, cwd) {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return null;
  if (args.run_in_background === true) return null;
  if (args.sandbox_permissions !== undefined || args.justification !== undefined) return null;
  if (args.timeoutMs !== undefined) return null;
  const plan = parseGitLogCommand(args.command);
  if (!plan) return null;
  const workdir = resolveGitWorkdir(args.workdir, cwd);
  if (workdir === null) return null;
  return { plan, workdir, key: `${plan.key}|${pathKey(workdir)}` };
}

export async function gitHead(cwd, signal) {
  if (typeof cwd !== 'string' || cwd.length === 0) return null;
  try {
    const { stdout } = await execFileAsync('git', ['-C', cwd, 'rev-parse', '--verify', 'HEAD'], {
      timeout: 2500,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
      ...(signal ? { signal } : {}),
    });
    const head = stdout.trim();
    return /^[0-9a-f]{40,64}$/i.test(head) ? head.toLowerCase() : null;
  } catch {
    return null;
  }
}
