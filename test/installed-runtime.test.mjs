import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { runtimeFiles } from '../tools/build-runtime.mjs';

test('installed JavaScript matches the TypeScript sources', async () => {
  for (const { output, content } of runtimeFiles()) {
    assert.equal(await readFile(output, 'utf8'), content, 'Run node tools/build-runtime.mjs to refresh ' + output);
  }
});

test('DSH can load the installed package from a real node_modules directory', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'dsh-install-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url)));
  const dir = path.join(root, 'node_modules', manifest.name);
  await mkdir(dir, { recursive: true });
  // A link back to the checkout would bypass Node's installed-package rules.
  for (const entry of ['package.json', 'index.js', 'client.js', 'src', 'cordis.patch.yml']) {
    if (entry !== 'package.json') assert.ok(manifest.files.includes(entry), entry);
    await cp(new URL('../' + entry, import.meta.url), path.join(dir, entry), { recursive: true });
  }
  const patch = await readFile(path.join(dir, manifest.dsh.bundle.patch), 'utf8');
  assert.ok(patch.includes(manifest.name));
  const plugin = await import(pathToFileURL(path.join(dir, manifest.exports['.'])).href);
  assert.equal(plugin.name, 'dsh-speculative');
  assert.equal(typeof plugin.apply, 'function');
});
