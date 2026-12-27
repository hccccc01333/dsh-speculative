import path from 'node:path';
import { sha256Text } from '../hash.js';
import { taskFeatures, assemblePlan } from './harness-plan.js';

// Only fixed language enters a draft. Catalog text, tool arguments, file names
// and the source message never become instructions for the next turn.
const actions = {
  review: ['审查改动', 'Review changes', '核对改动范围，审查风险并列出验证缺口。', 'Review the changes, assess risks and list missing checks.'],
  tests: ['准备回归', 'Plan regression tests', '核对受影响的功能，整理回归测试计划和验收标准。', 'Identify affected behavior and outline regression tests and acceptance criteria.'],
  'propose-fix': ['排查失败', 'Investigate failure', '先核对上一步失败的原因和权限，再提出修复与验证方案。', 'Check the previous failure and permissions, then propose a fix and verification plan.'],
  release: ['检查发布条件', 'Check release readiness', '仅核对发布条件，列出缺少的验收证据。', 'Only review release prerequisites and list missing evidence.'],
  implementation: ['规划实现', 'Plan implementation', '梳理实现功能的步骤、影响范围和验证方式。', 'Plan the implementation, affected scope and verification.'],
  team: ['规划分工', 'Plan responsibilities', '仅拟定团队分工计划，标明可并行的工作和最后的验收顺序。', 'Only plan team responsibilities, parallel work and final validation order.'],
  workflow: ['梳理工作流', 'Plan workflow', '仅整理工作流计划，标明步骤依赖与验收条件。', 'Only plan the workflow, dependencies and acceptance checks.'],
  plugins: ['核对插件', 'Review plugin', '仅核对插件现状、兼容性和权限，列出需要确认的操作。', 'Only review plugin status, compatibility and permissions. List actions needing approval.'],
  report: ['准备报告', 'Prepare report', '核对本期进展，整理报告提纲并标记缺少的依据。', 'Review progress and outline the report with missing evidence marked.'],
  summarize: ['整理结论', 'Summarize findings', '整理已验证的结论和未完成事项。', 'Summarize verified findings and unresolved work.'],
};
const readOnly = new Set(['read', 'glob', 'grep', 'cordis_inspect']);

export function prepareHandoff(source, state, definitions, samples, preferences) {
  const explicit = source.team?.capability ? 'team' : source.workflow?.available &&
    source.workflow.source === 'task' ? 'workflow' : source.plugin?.inspect ? 'plugins' : null;
  const next = !source.fallback && explicit ? { task: explicit, reason: 'requested-plan' } : source.next;
  if (!next || !Object.hasOwn(actions, next.task) || state.avoid === next.task) return;
  const { task, reason } = next;
  const [zh, en, zhText, enText] = actions[task];
  // Rank for the projected task, not the one just completed. Never replay
  // past calls. The only retained workflow data is the ordered names.
  const features = taskFeatures(zh + ' ' + en + ' ' + task);
  const target = assemblePlan({ ...state, steps: [], events: 0, read: undefined,
    features: { ...features, task } }, definitions, samples, state.endedAt, preferences);
  const avoid = new Set([...source.preferences, ...target.preferences]
    .filter(p => p.choice === 'avoid').map(p => p.tool));
  const registry = new Set(definitions.map(t => t?.name).filter(name => !avoid.has(name)));
  const tools = (source.fallback?.alternatives ?? target.candidates.map(c => c.name))
    .filter(name => readOnly.has(name) && registry.has(name)).slice(0, 3);
  const skill = registry.has('skill') && task !== 'propose-fix'
    ? state.catalog.find(c => c.name.toLowerCase() === task)?.name ?? target.skills[0] ??
      source.skills.find(name => state.catalog.some(c => c.name === name && c.words.includes(task)))
    : undefined;
  const team = task === 'team' && registry.has(source.team?.capability) ? source.team : undefined;
  if ((task === 'team' && !team) || (task === 'plugins' && !tools.includes('cordis_inspect'))) return;
  const flow = explicit ? source.workflow : target.workflow;
  const workflow = flow?.available && registry.has('workflow') && task !== 'propose-fix' &&
    !flow.steps.some(s => avoid.has(s)) ? flow.steps.slice(0, 6) : [];
  if (task === 'workflow' && !workflow.length) return;
  const version = state.metadata.version;
  const draft = version ? { zh: '针对 ' + version + '，' + zhText, en: 'For ' + version + ', ' + enText[0].toLowerCase() + enText.slice(1) } :
    { zh: zhText, en: enText };
  if (team) {
    const roles = { frontend: '前端', backend: '后端', documentation: '文档', investigation: '排查',
      review: '审查', validation: '验证' };
    draft.zh += '分工范围包括' + team.roles.map(role => roles[role]).join('、') + '。';
    draft.en += ' Cover ' + team.roles.join(', ') + ' in the plan.';
  }
  const packet = {
    policy: 'proposal-only', turn: state.turn, preparedAt: state.endedAt, expiresAt: state.endedAt + 300000,
    task, reason, title: { zh, en }, draft,
    context: { phase: source.project.phase, changed: state.changedFiles.size, ...(version && { version }) },
    checks: source.project.unresolved.slice(0, 3), tools, ...(skill && { skill }), ...(team && { team }), workflow,
    ...(workflow.length && { workflowSource: flow.source }),
  };
  packet.revision = sha256Text(JSON.stringify([state.revision, packet]));
  return packet;
}

export function requiredCapabilities(packet) {
  return [...packet.tools, ...(packet.skill ? ['skill'] : []), ...(packet.team ? [packet.team.capability] : []),
    ...(packet.workflow.length ? ['workflow'] : []),
    ...(packet.workflowSource === 'completed-pattern' ? packet.workflow : [])];
}

// These ephemeral identities never leave the session. Do not infer test
// success from a read, an arbitrary shell command or the model's own prose.
export function fileKey(file, cwd) {
  if (typeof file !== 'string' || !file || file.length > 4096 || file.includes('\0')) return;
  // DSH can report an absolute edit result but only the original relative
  // argument for a failed read. Never resolve it against the plugin process.
  if (path.isAbsolute(file)) return sha256Text(path.normalize(file));
  if (cwd && path.isAbsolute(cwd) && !path.parse(file).root) return sha256Text(path.resolve(cwd, file));
}

export function checkHandoff(state, exec, response, mutation) {
  const receipt = state.receipt;
  if (mutation && response?.isError === false) {
    receipt.invalidated = true;
    return;
  }
  if (receipt.invalidated || !receipt.expected.includes(exec.name)) return;
  if (state.reviewFiles.size && receipt.task === 'review') {
    const file = response?.isError === true ? exec.arguments?.file_path : response?.value?.path;
    if (exec.name !== 'read' || !state.reviewFiles.has(fileKey(file, state.boundCwd))) return;
  }
  if (response?.isError === true) receipt.failed++;
  else if (response?.isError === false) {
    receipt.observed++;
    if (!receipt.matched.includes(exec.name)) receipt.matched.push(exec.name);
  }
}
