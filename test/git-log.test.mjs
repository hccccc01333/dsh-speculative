import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  gitHead,
  parseGitLogCommand,
  planPwshGitLog,
  resolveGitWorkdir,
} from '../src/git-log.js';

const execFileAsync = promisify(execFile);

test('git log command parser accepts only the whitelisted shape', () => {
  assert.deepEqual(parseGitLogCommand('git log -20 --oneline'), {
    kind: 'git.log',
    limit: 20,
    oneline: true,
    key: 'git-log:oneline:20',
  });
  assert.equal(parseGitLogCommand('git log --oneline -n 20').key, 'git-log:oneline:20');
  assert.equal(parseGitLogCommand('git log --oneline --max-count=5').key, 'git-log:oneline:5');
  assert.equal(parseGitLogCommand('git log --oneline -5 HEAD').limit, 5);

  assert.equal(parseGitLogCommand('git log --oneline'), null);
  assert.equal(parseGitLogCommand('git log -20'), null);
  assert.equal(parseGitLogCommand('git log --oneline -20; rm -rf .'), null);
  assert.equal(parseGitLogCommand('git log --oneline --graph -20'), null);
  assert.equal(parseGitLogCommand('git log --oneline -0'), null);
  assert.equal(parseGitLogCommand('git log --oneline -51'), null);
  assert.equal(parseGitLogCommand('git log --oneline -20 -n 10'), null);
  assert.equal(parseGitLogCommand('git -C repo log --oneline -20'), null);
  assert.equal(parseGitLogCommand('git status --oneline -20'), null);
});

test('workdir resolution stays inside the session cwd', () => {
  const cwd = path.join(os.tmpdir(), 'dsh-git-root');
  assert.equal(resolveGitWorkdir(undefined, cwd), path.normalize(cwd));
  assert.equal(resolveGitWorkdir('.', cwd), path.normalize(cwd));
  assert.equal(resolveGitWorkdir('sub', cwd), path.join(cwd, 'sub'));
  assert.equal(resolveGitWorkdir('..', cwd), null);
  assert.equal(resolveGitWorkdir(`..${path.sep}outside`, cwd), null);
  assert.equal(resolveGitWorkdir('/etc', cwd), null);
});

test('pwsh git-log plans reject semantic changes and keep a canonical key', () => {
  const cwd = path.join(os.tmpdir(), 'dsh-git-root');
  const base = { description: 'Show recent commits', command: 'git log -20 --oneline' };
  const planned = planPwshGitLog(base, cwd);
  assert.equal(planned.plan.key, 'git-log:oneline:20');
  assert.equal(planned.workdir, path.normalize(cwd));
  assert.equal(
    planPwshGitLog({ description: 'Another label', command: 'git log --oneline -20' }, cwd).key,
    planned.key,
  );

  assert.equal(planPwshGitLog({ ...base, timeoutMs: 1000 }, cwd), null);
  assert.equal(planPwshGitLog({ ...base, run_in_background: true }, cwd), null);
  assert.equal(planPwshGitLog({ ...base, sandbox_permissions: 'danger-full-access' }, cwd), null);
  assert.equal(planPwshGitLog({ ...base, workdir: '..' }, cwd), null);
  assert.equal(planPwshGitLog({ ...base, command: 'git status' }, cwd), null);
});

test('gitHead reads the HEAD of a temporary repository', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-git-head-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  try {
    await execFileAsync('git', ['-C', dir, 'init', '-q']);
    await writeFile(path.join(dir, 'a.txt'), 'x');
    await execFileAsync('git', ['-C', dir, 'add', 'a.txt']);
    await execFileAsync('git', [
      '-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.com',
      'commit', '-q', '-m', 'init',
    ]);
  } catch {
    t.skip('git executable unavailable');
    return;
  }
  const head = await gitHead(dir);
  assert.match(head ?? '', /^[0-9a-f]{40}$/);
  await mkdir(path.join(dir, 'nested', 'deeper'), { recursive: true });
  assert.equal(await gitHead(path.join(dir, 'nested', 'deeper')), head);
  assert.equal(await gitHead(path.join(dir, 'missing')), null);
});
