import { actionLabel } from './future-memory.js';
import { withWorkspaceMemory } from './workspace-memory.js';

// Only fixed action and expression labels are learned. The editable completion
// is derived afresh from the current task; previous messages are never replayed.
const phrases = {
  report: ['核对本期进展并准备报告', 'review progress for the report'],
  workflow: ['核对工作流的下一步', 'check the next workflow step'],
  team: ['核对团队分工', 'review team responsibilities'],
  schedule: ['核对日程安排', 'review the schedule'],
  plugins: ['检查插件状态', 'check plugin status'],
  context: ['梳理上下文', 'review the context'],
  tests: ['检查相关测试并整理回归验收计划', 'review the relevant tests and prepare a regression plan'],
  review: ['审查改动范围和潜在风险', 'review the changes and risks'],
  release: ['核对发布条件和未完成的验收项', 'check release prerequisites and outstanding verification'],
  implementation: ['梳理待修改的代码和对应测试', 'identify code changes and related tests'],
  'propose-fix': ['分析失败原因并提出修复方案', 'diagnose the failure and propose a fix'],
  summarize: ['整理结论和待办事项', 'summarize findings and open tasks'],
  table: ['整理成对比表格', 'organize the results in a comparison table'],
  explain: ['解释关键步骤和依据', 'explain the key steps and evidence'],
};

export function expression(text) {
  if (/简短|简洁|简要|精简|briefly|concise/i.test(text)) return 'brief';
  if (/详细|逐步|分步骤|step.by.step|in detail/i.test(text)) return 'detailed';
}

// Only explicit, narrowly scoped corrections affect the next recommendation.
// The original blocked request remains blocked for preparation and dispatch.
export function correction(text) {
  if (typeof text !== 'string' || text.length > 512) return;
  const match = /^(?:先)?(?:不要|不用|取消|先别)(?:做|执行|进行)?(发布|测试|回归|审查|开发)(?:了)?[，,。！!\s]|^(?:do not|don't|cancel) (release|test|review|develop)\b/i.exec(text.trim() + ' ');
  const key = (match?.[1] ?? match?.[2])?.toLowerCase();
  if (!key) return;
  return ({ 发布: 'release', 测试: 'tests', 回归: 'tests', 审查: 'review', 开发: 'implementation',
    release: 'release', test: 'tests', review: 'review', develop: 'implementation' })[key];
}

export function saveTransition(state) {
  const { task, style } = state.features;
  if (!task || state.features.blocked || state.steps.at(-1)?.ok === false) return;
  const before = state.previousTask;
  state.transitions = [...state.transitions, { before, task, style }].slice(-16);
  if (state.avoid === task) state.avoid = undefined;
}

function nextTask(state, plan, learning) {
  const task = state.resume ? state.previousTask : state.features.task;
  const votes = new Map();
  const samples = learning ? state.transitions : [];
  for (const row of samples) {
    if (!task || row.before !== task || row.task === task || !Object.hasOwn(phrases, row.task)) continue;
    votes.set(row.task, (votes.get(row.task) ?? 0) + 1);
  }
  const [first, second] = [...votes].sort((a,b) => b[1] - a[1]);
  const repeated = first?.[1] >= 2 && first[1] > (second?.[1] ?? 0);
  let next, reason;
  if (plan.fallback || state.interrupted?.failed) { next = 'propose-fix'; reason = 'failure'; }
  else if (plan.impact?.tests.length && plan.impact.tests.some(t => !t.requestedAt)) {
    next = plan.impact.branches.some(b => b.key === 'regression') ? 'tests' : 'review';
    reason = 'direct-import';
  } else if (repeated) { next = first[0]; reason = 'completed-sequence'; }
  else if (state.modified && task !== 'tests') { next = 'review'; reason = 'local-change'; }
  else if (task === 'implementation' && (state.projects.has('tests') || plan.project.scripts.includes('test'))) {
    next = 'tests'; reason = 'project-tests';
  } else if (task === 'release') { next = 'review'; reason = 'release-checks'; }
  if (!next || (learning && state.avoid === next)) return;
  const styles = samples.filter(row => row.task === next).slice(-2);
  const style = styles.length === 2 && styles[0].style === styles[1].style ? styles[0].style : undefined;
  return { task: next, reason, observations: votes.get(next) ?? 0, style, policy: 'proposal-only' };
}

export function orchestrate(plan, state, learning, definitions, memory) {
  const unresolved = plan.fallback ? ['inspect-failure'] : [];
  if (state.interrupted && !state.events) unresolved.push('review-interruption');
  if (state.modified || plan.impact?.tests.length) unresolved.push('verify-change');
  if (plan.task === 'release') unresolved.push('confirm-release-readiness');
  const manifest = state.manifest?.expires > Date.now() ? state.manifest : undefined;
  plan.project = {
    phase: plan.fallback || state.interrupted?.failed ? 'blocked' : state.modified ? 'implementation' :
      plan.task === 'tests' ? 'verification' : plan.task === 'release' ? 'release-review' : plan.task ?? 'exploration',
    signals: plan.projects.slice(), scripts: manifest?.scripts.slice() ?? [],
    dependencies: manifest?.dependencies.size ?? 0,
    relatedTests: plan.impact?.tests.length ?? 0, unresolved,
  };
  plan.next = nextTask(state, plan, learning);
  if (learning) withWorkspaceMemory(plan, state, memory);
  const registry = new Set(definitions.map(d => d?.name));
  for (const setting of plan.preferences) if (setting.choice === 'avoid') registry.delete(setting.tool);
  const routes = [];
  function propose(kind, capability, reason, subject) {
    if (!registry.has(capability) || !capability || routes.some(route => route.capability === capability)) return;
    routes.push({ kind, capability, subject, reason, policy: 'proposal-only' });
  }
  if (plan.fallback) {
    for (const tool of plan.fallback.alternatives) propose('tool', tool, 'alternative');
  } else {
    if (plan.next && !plan.skills.length && registry.has('skill')) {
      const tags = { tests: ['test', 'tests', 'regression', '回归', '测试'], review: ['review', '审查'],
        release: ['release', '发布'], summarize: ['summary', '总结'] }[plan.next.task];
      const match = tags && state.catalog.find(skill => tags.some(tag => skill.words.includes(tag)));
      if (match) plan.skills.push(match.name);
    }
    if (plan.plugin?.inspect) propose('plugin', 'cordis_inspect', 'check-installed');
    if (plan.team?.capability) propose('team', plan.team.capability, 'partition');
    if (plan.workflow?.available && plan.workflow.steps.length) propose('workflow', 'workflow', plan.workflow.source);
    if (plan.skills.length) propose('skill', 'skill', 'catalog', plan.skills[0]);
    for (const tool of plan.candidates) {
      if (['team_task_create', 'subagent', 'workflow', 'skill', 'plugin_install'].includes(tool.name)) continue;
      propose('tool', tool.name, tool.reasons[0]);
    }
    if (plan.next && ['review', 'tests', 'release'].includes(plan.next.task)) {
      propose('tool', 'read', 'verify-evidence');
    }
    if (plan.plugin?.installer) propose('plugin', plan.plugin.installer, 'requires-confirmation');
  }
  const preferred = plan.preferences.find(p => p.choice === 'prefer')?.tool;
  if (preferred && !plan.plugin && !plan.fallback) {
    routes.sort((a, b) => Number(b.capability === preferred) - Number(a.capability === preferred));
  }
  plan.routes = routes.slice(0, 8);
  // A compact, ordered inventory for host consumers. No excerpts, paths,
  // arguments, credentials or snippets can enter the optional model brief.
  const context = [];
  if (plan.receipt) context.push({ kind: 'confirmed-handoff', task: plan.receipt.task });
  if (plan.dialogue?.handoff) {
    const accepted = plan.dialogue.handoff;
    context.push({ kind: 'confirmed-direction', task: accepted.kind });
    plan.stages.push(...accepted.steps.filter(step => !plan.stages.includes(step)));
  }
  if (plan.resumeTask) context.push({ kind: 'unfinished', task: plan.resumeTask.task });
  if (plan.fallback) context.push({ kind: 'failure', tool: plan.fallback.failed });
  if (plan.impact?.tests.length) context.push({ kind: 'tests', count: plan.impact.tests.length });
  if (plan.recovery) context.push({ kind: 'recovery', tools: plan.recovery.tools.slice() });
  if (plan.references) context.push({ kind: 'history', count: plan.references });
  if (plan.skills.length) context.push({ kind: 'skill', name: plan.skills[0] });
  if (plan.next) context.push({ kind: 'next', task: plan.next.task });
  if (routes.length) context.push({ kind: 'route', capability: routes[0].capability });
  plan.context = context.slice(0, plan.pressure?.mode === 'critical' ? 0 : plan.pressure?.mode === 'prepare' ? 2 : 7);
  return plan;
}

export function forecastCompletion(plan, text) {
  if (!plan?.next || !/^(?:继续|继续，|接下来|Continue|Next)$/i.test(text)) return;
  const english = /^[a-z]/i.test(text);
  const suffix = plan.resumeTask?.version ? ' ' + plan.resumeTask.version : '';
  const phrase = phrases[plan.next.task]?.[english ? 1 : 0] ?? actionLabel(plan.next.task, !english) ??
    (plan.resumeTask ? (english ? 'review the unfinished task' : '核对上次未完成的任务') : undefined);
  if (!phrase) return;
  const style = plan.next.style;
  const ending = english ? style === 'brief' ? ' briefly.' : style === 'detailed' ? ' in detail.' : '.'
    : style === 'brief' ? '，简要说明。' : style === 'detailed' ? '，逐步说明。' : '。';
  const prefix = english ? (/^continue/i.test(text) ? ' to ' : ', ') : text === '接下来' ? '，' : '';
  const scope = !suffix ? '' : english ? ' for' + suffix : '（' + suffix.trim() + '）';
  return text + prefix + phrase + scope + ending;
}
