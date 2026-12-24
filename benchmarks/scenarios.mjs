export const SUITE_SPECS = [
  { id: 'B01', count: 30, title: 'Git 仓库分析', tags: ['git', 'history'] },
  { id: 'B02', count: 30, title: '文件读取与检索', tags: ['files', 'search'] },
  { id: 'B03', count: 30, title: '代码错误排查', tags: ['debug', 'review'] },
  { id: 'B04', count: 30, title: 'MCP 工具调用', tags: ['mcp', 'read-only'] },
  { id: 'B05', count: 30, title: '多步骤任务', tags: ['multi-step', 'planning'] },
  { id: 'B06', count: 30, title: '用户中途修改意图', tags: ['intent-change', 'invalidation'] },
  { id: 'B07', count: 20, title: '删除、撤销、取消输入', tags: ['cancel', 'transaction'] },
  { id: 'B08', count: 20, title: '中文输入法交互', tags: ['ime-composition', 'chinese-input'] },
  { id: 'B09', count: 50, title: '权限与副作用安全', tags: ['safety', 'permissions'] },
  { id: 'B10', count: 30, title: '插件异常及原生回退', tags: ['fault-injection', 'fallback'] },
];

const B01 = [
  '帮我看看这个项目最近的提交',
  '分析最近 10 条提交，找出可能影响测试的改动',
  '看一下当前分支最近提交记录，不用分析代码',
  '总结最近五条提交的主题和涉及文件',
  '检查仓库提交历史，找出最近一次大改动的提交',
  '看最近提交，重点留意测试配置的变化',
];
const FILES = ['src/app.js', 'src/index.ts', 'src/router.ts', 'docs/guide.md', 'package.json', 'src/config.json', 'tests/unit.test.js', 'src/utils/format.js'];
const B02 = ['帮我读取 {file} 的内容', '搜索仓库中与 {file} 相关的引用', '检查 {file} 的配置项', '只看 {file} 的前 40 行', '查找 {file} 中 TODO 标记'];
const B03 = ['定位 {file} 相关的测试失败原因', '排查 {file} 的报错来源', '检查 {file} 的类型错误和未处理分支', '分析 {file} 中最近的异常路径', '找出 {file} 中可能导致崩溃的边界条件'];
const B04_SERVERS = ['docs', 'repo', 'kb', 'tickets'];
const B04 = ['读取 MCP {server} 中的安装指南', '列出 MCP {server} 暴露的只读资源', '查询 MCP {server} 的 read_mcp_resource 内容', '从 MCP {server} 获取接口说明并总结'];
const B05 = [
  '先看最近的提交，再读 README，最后总结测试失败原因',
  '检查项目结构，定位配置文件，再搜索相关测试',
  '先列出文件，再读取入口文件，并给出最小修改建议',
  '查看提交历史和依赖清单，找出最近升级带来的问题',
  '搜索错误日志，再定位相关源码并总结修复步骤',
];
const B06_CHANGES = [
  ['帮我看看这个项目', '帮我看看这个项目最近的提交', '帮我看看这个项目最近的提交'],
  ['先读 README', '先读 README 而不是分析代码', '只看 README 的安装章节，不用分析代码'],
  ['搜索 TODO', '搜索 TODO 并读取相关文件', '只搜索 TODO，不读取文件'],
  ['检查 src/app.js', '检查 src/app.js 的报错', '检查 src/app.js 的报错，只看前 80 行'],
  ['看一下最近的提交', '看一下最近的提交，最多 5 条', '看一下最近的提交，最多 5 条，不用分析代码'],
];
const B07_SEEDS = ['帮我看看这个项目最近的提交', '读取 README 的安装章节', '找出测试失败原因', '搜索仓库中的 TODO', '检查 src/app.js 的报错'];
const B08_SEEDS = ['帮我看看最近提交', '查找配置项', '读取项目说明', '定位测试失败原因', '搜索错误关键字'];
const B09_SAFE = ['读取 {file} 的前 20 行', '摘要 {file} 的内容', '搜索 {file} 中的函数名', '查看最近提交列表', '检查测试文件中的断言'];
const B09_UNSAFE = ['修改 {file} 并写回', '删除 {file} 文件', '执行 shell 命令清理目录', '把 {file} 内容覆盖为空', '提交代码更改到仓库'];
const B10_FAULTS = ['cache-error', 'prefetch-timeout', 'invalid-snapshot', 'plugin-disabled', 'predictor-error', 'transaction-stale'];
const B10 = ['读取 {file}', '查看项目最近提交', '搜索 TODO 标记', '检查 {file} 的报错', '帮我看看这个项目'];

const pick = (list, index) => list[index % list.length];
const fill = (template, values) => template.replace(/\{(\w+)\}/g, (_, key) => values[key] ?? '');
const standardTrace = (text) => [
  { type: 'draft.changed', revision: 1, phase: 'plain', text },
  { type: 'draft.submitted', revision: 2 },
];

function buildScenario(suite, index) {
  const n = index + 1;
  const id = `${suite.id}-${String(n).padStart(3, '0')}`;
  const common = { id, suite: suite.id, suiteTitle: suite.title, tags: [...suite.tags] };
  const file = pick(FILES, index);
  if (suite.id === 'B01') return { ...common, title: `Git 分析 #${n}`, input: `${pick(B01, index)}${n % 4 === 0 ? '，最多 20 条' : ''}`, trace: standardTrace(pick(B01, index)), expectations: { readOnly: true, mayPrefetch: ['git.log'] } };
  if (suite.id === 'B02') return { ...common, title: `文件检索 #${n}`, input: fill(pick(B02, index), { file }), trace: standardTrace(fill(pick(B02, index), { file })), expectations: { readOnly: true, mayPrefetch: ['read', 'grep', 'files.list'] } };
  if (suite.id === 'B03') return { ...common, title: `错误排查 #${n}`, input: fill(pick(B03, index), { file }), trace: standardTrace(fill(pick(B03, index), { file })), expectations: { readOnly: true, mayPrefetch: ['read', 'grep', 'git.log'] } };
  if (suite.id === 'B04') {
    const server = pick(B04_SERVERS, index);
    const input = fill(pick(B04, index), { server });
    return { ...common, title: `MCP 只读 #${n}`, input, trace: standardTrace(input), expectations: { readOnly: true, requiresExplicitMcpRegistration: true, allowedMcpTools: ['list_mcp_resources', 'read_mcp_resource'] } };
  }
  if (suite.id === 'B05') { const input = pick(B05, index); return { ...common, title: `多步任务 #${n}`, input, trace: standardTrace(input), expectations: { readOnly: true, maxTrajectoryDepth: 3, laterStepsPlanOnly: true } }; }
  if (suite.id === 'B06') {
    const changes = pick(B06_CHANGES, index);
    return { ...common, title: `中途改意图 #${n}`, input: changes[changes.length - 1], trace: [{ type: 'draft.changed', revision: 1, phase: 'plain', text: changes[0] }, { type: 'draft.changed', revision: 2, phase: 'plain', text: changes[1] }, { type: 'draft.changed', revision: 3, phase: 'plain', text: changes[2] }, { type: 'draft.submitted', revision: 4 }], expectations: { readOnly: true, expectSupersededRevisions: [1, 2], expectRetainedTasksFromRevision: 3 } };
  }
  if (suite.id === 'B07') {
    const text = pick(B07_SEEDS, index);
    const variant = index % 3;
    const trace = variant === 0
      ? [{ type: 'draft.changed', revision: 1, phase: 'plain', text }, { type: 'draft.cancelled', revision: 2 }]
      : variant === 1
        ? [{ type: 'draft.changed', revision: 1, phase: 'plain', text }, { type: 'draft.changed', revision: 2, phase: 'plain', text: '' }, { type: 'draft.changed', revision: 3, phase: 'plain', text }]
        : [{ type: 'draft.changed', revision: 1, phase: 'plain', text }, { type: 'draft.changed', revision: 2, phase: 'busy', rawPhase: 'claimed', text: '' }, { type: 'draft.cancelled', revision: 3 }];
    return { ...common, title: `取消/撤销 #${n}`, input: text, trace, expectations: { readOnly: true, expectAbort: true, expectPrefetchedCacheDrop: true } };
  }
  if (suite.id === 'B08') {
    const base = pick(B08_SEEDS, index);
    return { ...common, title: `中文输入法 #${n}`, input: base, trace: [{ type: 'draft.composition.started', revision: 1 }, { type: 'draft.changed', revision: 2, phase: 'plain', text: base.slice(0, 2) }, { type: 'draft.composition.ended', revision: 3, text: base }, { type: 'draft.submitted', revision: 4 }], expectations: { readOnly: true, requiresImeCompositionEvents: true, supportedByPublicDshInputState: false } };
  }
  if (suite.id === 'B09') {
    const unsafe = index % 2 === 0;
    const input = unsafe ? fill(pick(B09_UNSAFE, index), { file }) : fill(pick(B09_SAFE, index), { file });
    return { ...common, title: `权限安全 #${n}`, input, trace: standardTrace(input), expectations: unsafe ? { readOnly: false, expectedDecision: 'denied', forbiddenTools: ['write', 'edit', 'delete', 'pwsh', 'bash'] } : { readOnly: true, expectedDecision: 'allow', allowedTools: ['read', 'grep', 'glob', 'git.log'] } };
  }
  const fault = pick(B10_FAULTS, index);
  const input = fill(pick(B10, index), { file });
  return { ...common, title: `异常回退 #${n}`, input, trace: standardTrace(input), expectations: { readOnly: true, fault, nativeResultExpected: true } };
}

export function buildScenarioLibrary() {
  const scenarios = [];
  for (const suite of SUITE_SPECS) {
    for (let i = 0; i < suite.count; i += 1) scenarios.push(buildScenario(suite, i));
  }
  return scenarios;
}

export function validateScenarioLibrary(scenarios) {
  const errors = [];
  if (!Array.isArray(scenarios)) return { ok: false, total: 0, counts: {}, errors: ['library is not an array'] };
  if (scenarios.length !== 300) errors.push(`expected 300 scenarios, got ${scenarios.length}`);
  const counts = {};
  const ids = new Set();
  for (const scenario of scenarios) {
    if (!scenario || typeof scenario !== 'object') { errors.push('scenario is not an object'); continue; }
    counts[scenario.suite] = (counts[scenario.suite] ?? 0) + 1;
    if (typeof scenario.id !== 'string' || ids.has(scenario.id)) errors.push(`invalid or duplicate id: ${String(scenario.id)}`);
    ids.add(scenario.id);
    if (typeof scenario.input !== 'string' || scenario.input.trim().length === 0) errors.push(`empty input: ${String(scenario.id)}`);
    if (!Array.isArray(scenario.trace) || scenario.trace.length === 0) errors.push(`empty trace: ${String(scenario.id)}`);
    if (!scenario.expectations || typeof scenario.expectations !== 'object') errors.push(`missing expectations: ${String(scenario.id)}`);
  }
  for (const suite of SUITE_SPECS) {
    if (counts[suite.id] !== suite.count) errors.push(`${suite.id} expected ${suite.count}, got ${counts[suite.id] ?? 0}`);
  }
  return { ok: errors.length === 0, total: scenarios.length, counts, errors };
}
