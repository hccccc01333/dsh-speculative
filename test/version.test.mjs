import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileDigest } from '../src/version.js';

test('fileDigest hashes regular files and enforces maxBytes without unbounded reads', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-digest-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'a.txt');
  await writeFile(file, 'hello');

  const digest = await fileDigest(file);
  assert.match(digest ?? '', /^[0-9a-f]{64}$/);
  assert.equal(await fileDigest(file, { maxBytes: 4 }), null);
  assert.equal(await fileDigest(file, { maxBytes: 5 }), digest);
  assert.equal(await fileDigest(path.join(dir, 'missing.txt')), null);
});
