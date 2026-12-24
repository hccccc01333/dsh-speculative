import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveCandidates } from '../src/intent-rules.js';

test('short or empty drafts produce no candidates', () => {
  assert.deepEqual(deriveCandidates(''), []);
  assert.deepEqual(deriveCandidates('嗯'), []);
  assert.deepEqual(deriveCandidates(null), []);
});

test('project and git language produces ordered read-only candidates', () => {
  const candidates = deriveCandidates('帮我看看这个项目最近的提交有没有问题');
  assert.deepEqual(candidates.map((item) => item.id).sort(), ['files.list', 'git.log', 'workspace.resolve']);
  assert.equal(candidates[0].id, 'git.log');
  for (const candidate of candidates) {
    assert.equal(typeof candidate.capability, 'string');
    assert.equal(typeof candidate.confidence, 'number');
  }
});

test('an explicit file path wins and caps the candidate list', () => {
  const candidates = deriveCandidates('帮我看看项目里 D:\\repo\\src\\main.ts 的提交');
  assert.equal(candidates.length, 3);
  assert.equal(candidates[0].id, 'file.read');
  assert.deepEqual(candidates[0].arguments, { path: 'D:\\repo\\src\\main.ts' });
});

test('relative file paths and search requests are recognized', () => {
  const file = deriveCandidates('检查 src/app.js 的报错');
  assert.equal(file[0].id, 'file.read');
  assert.deepEqual(file[0].arguments, { path: 'src/app.js' });

  const pkg = deriveCandidates('检查 package.json 的配置项');
  assert.equal(pkg[0].id, 'file.read');
  assert.deepEqual(pkg[0].arguments, { path: 'package.json' });
  const config = deriveCandidates('读取 src/config.json 的内容');
  assert.deepEqual(config[0].arguments, { path: 'src/config.json' });

  const search = deriveCandidates('搜索 TODO 标记');
  assert.equal(search[0].id, 'files.search');
  assert.equal(search[0].arguments.query, 'TODO');
  assert.equal(deriveCandidates('搜索 `openApp` 相关代码')[0].arguments.query, 'openApp');
  assert.equal(deriveCandidates('grep error 相关代码')[0].arguments.query, 'error');
});

test('the same candidate is never emitted twice', () => {
  const candidates = deriveCandidates('项目 项目 项目 仓库 仓库');
  const keys = candidates.map((item) => `${item.id}:${JSON.stringify(item.arguments)}`);
  assert.equal(new Set(keys).size, keys.length);
});

test('git.log candidate limit follows an explicit bounded count', () => {
  const findGit = (text) => deriveCandidates(text).find((item) => item.id === 'git.log');
  assert.equal(findGit('最近 5 条提交有什么问题').arguments.limit, 5);
  assert.equal(findGit('last 10 commits').arguments.limit, 10);
  assert.equal(findGit('git log -n 7').arguments.limit, 7);
  assert.equal(findGit('最近的提交').arguments.limit, 20);
  assert.equal(findGit('最近 99 条提交').arguments.limit, 20);
  assert.equal(findGit('git log -0').arguments.limit, 20);
});
