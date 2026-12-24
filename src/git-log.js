import { execFile } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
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

const HEAD_HASH = /^[0-9a-f]{40,64}$/i;

function headHash(value) {
  const text = String(value ?? '').trim();
  return HEAD_HASH.test(text) ? text.toLowerCase() : null;
}

async function readLooseOrPackedRef(gitDir, ref, depth = 0) {
  const refPath = path.resolve(gitDir, ref.split('\\').join('/'));
  const relative = path.relative(gitDir, refPath);
  if (relative.startsWith('..') || path.isAbsolute(relative)) return null;
  try {
    const text = (await readFile(refPath, 'utf8')).trim();
    const direct = headHash(text);
    if (direct) return direct;
    if (depth < 4 && text.startsWith('ref: ')) {
      return readLooseOrPackedRef(gitDir, text.slice(5).trim(), depth + 1);
    }
  } catch {
    // Ref may be packed or missing; try packed-refs below.
  }
  try {
    const packed = await readFile(path.join(gitDir, 'packed-refs'), 'utf8');
    for (const line of packed.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('^')) continue;
      const [hash, name] = trimmed.split(/\s+/);
      if (name === ref) {
        const parsed = headHash(hash);
        if (parsed) return parsed;
      }
    }
  } catch {
    // No packed-refs file.
  }
  return null;
}

async function readGitHeadFast(cwd) {
  let current = path.resolve(cwd);
  try {
    const origin = await stat(current);
    if (!origin.isDirectory()) return null;
  } catch {
    return null;
  }
  let gitDir = null;
  for (let depth = 0; depth < 32; depth += 1) {
    const dotGit = path.join(current, '.git');
    let info = null;
    try {
      info = await stat(dotGit);
    } catch {
      info = null;
    }
    if (info?.isDirectory()) {
      gitDir = dotGit;
      break;
    }
    if (info?.isFile()) {
      try {
        const pointer = await readFile(dotGit, 'utf8');
        const match = /^gitdir:\s*(.+)$/m.exec(pointer);
        if (match) {
          const candidate = path.resolve(current, match[1].trim());
          const target = await stat(candidate);
          if (target.isDirectory()) {
            gitDir = candidate;
            break;
          }
        }
      } catch {
        // Malformed worktree pointer; use git fallback.
      }
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  if (!gitDir) return null;
  try {
    const headText = (await readFile(path.join(gitDir, 'HEAD'), 'utf8')).trim();
    const direct = headHash(headText);
    if (direct) return direct;
    const symbolic = /^ref:\s*(.+)$/.exec(headText);
    if (symbolic) return readLooseOrPackedRef(gitDir, symbolic[1].trim());
  } catch {
    return null;
  }
  return null;
}

export async function gitHead(cwd, signal) {
  if (typeof cwd !== 'string' || cwd.length === 0 || signal?.aborted) return null;
  // Fast path avoids a git process spawn on every reuse hit/prefetch validation.
  const fast = await readGitHeadFast(cwd);
  if (fast) return fast;
  try {
    const { stdout } = await execFileAsync('git', ['-C', cwd, 'rev-parse', '--verify', 'HEAD'], {
      timeout: 2500,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
      ...(signal ? { signal } : {}),
    });
    const head = stdout.trim();
  return headHash(head);
  } catch {
    return null;
  }
}
