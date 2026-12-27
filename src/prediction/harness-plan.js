import { expression } from './task-forecast.js';
import { classifyAction } from './future-memory.js';

// Only these coarse features may influence a different session. No message,
// tool arguments, file names, skill descriptions or model output cross over.
const topics = [
  ['release', /发布|发版|\brelease\b/i, ['glob', 'read']],
  ['review', /审查|评审|review/i, ['glob', 'read']],
  ['implementation', /开始开发|功能开发|实现功能|开发\s*v?\d|\b(?:implement|develop|development)\b/i, ['glob', 'read']],
  ['tests', /回归|测试|验收|\btests?\b/i, ['glob', 'read']],
  ['report', /周报|月报|weekly report|monthly report/i, ['read']],
  ['history', /其他会话|聊天记录|上次(?:对话|会话|讨论|聊天)|previous (?:chat|discussion|session)|session history/i, ['session_search', 'session_event_search']],
  ['workflow', /工作流|workflow/i, ['workflow']],
  ['team', /团队|多智能体|并行分工|agent team|subagents?\b/i, ['team_task_create', 'subagent']],
  ['plugins', /插件|plugins?\b/i, ['cordis_inspect', 'plugin_search', 'plugin_install']],
  ['schedule', /定时|提醒|日程|schedule/i, ['schedule_list', 'schedule_create']],
  ['context', /上下文|压缩对话|compact|context/i, []],
];
const term = /[a-z][a-z0-9]{2,}|[\p{Script=Han}]{2,}/giu;
const ignored = new Set(['and','the','this','for','with','please','use','session','chat','previous','other','帮我','一下','请帮','需要','检查','一个','使用','进行','项目']);
// Common description fragments should not outrank a task-specific skill name.
const generic = new Set(['风险', '团队', '工作', '流程', '并行', '分工', '读取', '给出', '工具', '内容',
  '任务', '用户', '分析', '处理', '结果', '文件', '方案', '三种', '两种', '比较', '对比', '技能', '核对', '可用', '上下', '下文', 'the', 'task', 'file', 'work', 'team']);
function terms(text) {
  const out = new Set();
  for (const word of text.toLowerCase().match(term) ?? []) {
    if (/^[a-z]/.test(word)) out.add(word);
    else for (let i = 1; i < word.length; i++) out.add(word.slice(i - 1, i + 1));
    if (out.size >= 64) break;
  }
  return [...out].filter(w => !ignored.has(w)).slice(0, 64);
}

export function taskFeatures(text) {
  const blocked = !text || /^[/!]/.test(text) || /(?:不要|无需|不用|禁止|取消|先别|别再|do not|don't|password|secret|token\s*[:=]|密码|密钥|https?:\/\/|\x60\x60\x60)/i.test(text);
  if (blocked) return { blocked: true, topics: [], terms: [] };
  const matches = topics.filter(([, pattern]) => pattern.test(text)).map(([id]) => id);
  const action = classifyAction(text);
  const roles = [];
  if (/前端|交互|frontend|\bui\b/i.test(text)) roles.push('frontend');
  if (/后端|服务端|backend|\bapi\b/i.test(text)) roles.push('backend');
  if (/文档|文案|docs?|documentation/i.test(text)) roles.push('documentation');
  if (matches.includes('tests') || matches.includes('release')) roles.push('validation');
  if (matches.includes('review')) roles.push('review');
  const packageName = matches.includes('plugins') && /安装|install/i.test(text)
    ? /(?:^|[\s「“"])(@[a-z0-9][a-z0-9._-]{0,48}\/[a-z0-9][a-z0-9._-]{0,63})(?=$|[\s」”"，。])/i.exec(text)?.[1]
    : undefined;
  return { topics: matches, style: expression(text), task: matches[0] ?? action, terms: terms(text.slice(0, 512)), roles, packageName };
}

export function projectSignal(file) {
  if (typeof file !== 'string') return;
  if (/(?:^|[/\\])(?:test[s]?|__tests__)[/\\]|\.(?:spec|test)\./i.test(file)) return 'tests';
  if (/\.(?:m?[jt]sx?|cjs)$|(?:^|[/\\])package\.json$/i.test(file)) return 'javascript';
  if (/\.py$|pyproject\.toml$/i.test(file)) return 'python';
  if (/\.(?:md|rst)$/i.test(file)) return 'docs';
}

export const validName = name => typeof name === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,95}$/.test(name);

export function catalogOf(messages) {
  const source = messages?.findLast(m => m?.source?.kind === 'skill-catalog')?.source;
  if (!Array.isArray(source?.entries)) return;
  return source.entries.slice(0, 512).filter(e => validName(e?.name)).map(e => ({
    name: e.name, words: terms(e.name + ' ' + (typeof e.description === 'string' ? e.description.slice(0, 220) : '')),
  }));
}

export function localDay(now = Date.now()) {
  const d = new Date(now);
  const pad = n => String(n).padStart(2, '0');
  return { date: [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join('-'), weekday: d.getDay() };
}

// Recompute against the *current* scoped registry. Ranking has no dispatch
// authority, including for tools provided by third-party plugins.
export function assemblePlan(state, definitions, samples, now = Date.now(), preferences = []) {
  const { date, weekday } = localDay(now);
  const { task, topics: intents, terms: words } = state.features;
  const projects = [...state.projects];
  const recent = state.steps.slice(-6).map(({ name, count, ok }) => ({ name, count, ok }));
  const scores = new Map();
  const add = (name, weight, reason) => {
    const row = scores.get(name) ?? { name, score: 0, reasons: [] };
    row.score += weight;
    if (!row.reasons.includes(reason)) row.reasons.push(reason);
    scores.set(name, row);
  };
  const registry = new Set(definitions.map(d => d?.name).filter(validName));
  const settings = preferences.filter(([kind]) => kind === task);
  for (const [, name, choice] of settings) {
    if (choice === 'avoid') registry.delete(name);
    else if (registry.has(name)) add(name, 50, 'preference');
  }
  for (const [topic,, tools] of topics) if (intents.includes(topic)) {
    for (const name of tools) add(name, 3, topic);
  }
  for (const name of registry) {
    if (name.length > 2 && words.includes(name.toLowerCase())) add(name, 5, 'named');
    else {
      const matching = terms(name).filter(word => words.includes(word));
      if (matching.length) add(name, Math.min(5, matching.length * 2), 'task');
    }
  }
  // Newly installed tools can match without a release-specific name rule.
  for (const definition of definitions) {
    if (!registry.has(definition?.name) || scores.has(definition.name) || words.length < 2) continue;
    const description = typeof definition.description === 'string' ? definition.description.slice(0, 256) : '';
    const matches = terms(description).filter(w => words.includes(w));
    if (matches.length >= 2) add(definition.name, Math.min(4, matches.length), 'description');
    else {
      // Only property names participate. Never include example data or schema defaults.
      const fields = [definition.parameters, definition.output?.schema ?? definition.outputSchema].flatMap(schema =>
        Object.keys(schema?.properties ?? {}).slice(0, 16).map(field => field.slice(0, 64)));
      if (terms(fields.join(' ')).filter(w => words.includes(w)).length >= 2) add(definition.name, 2, 'schema');
    }
  }
  if (state.read) add('read', 8, 'single-match');
  const previous = recent.at(-1)?.name;
  const failed = recent.at(-1)?.ok === false;
  const alternatives = failed ? ({
    read: ['glob'], glob: ['grep'], grep: ['glob'], edit: ['read'], write: ['read'], apply_patch: ['read'],
  })[previous] : undefined;
  const fallback = failed ? { policy: 'proposal-only', failed: previous,
    alternatives: Array.isArray(alternatives) ? alternatives.filter(name => registry.has(name)) : [] } : undefined;
  for (const name of fallback?.alternatives ?? []) add(name, 8, 'alternative');
  const votes = new Map();
  const patterns = new Map();
  for (const sample of samples) {
    if (!task || task !== sample.task) continue;
    const chain = sample.tools;
    if (chain.length > 1 && chain.length <= 6 && chain.every(name => registry.has(name))) {
      const key = chain.join(' ');
      patterns.set(key, (patterns.get(key) ?? 0) + 1);
    }
    const index = previous ? sample.tools.lastIndexOf(previous) + 1 : 0;
    if (previous && !index) continue;
    const next = sample.tools[index];
    if (!next) continue;
    const vote = votes.get(next) ?? { total: 0, recurring: new Set(), project: 0, linked: 0 };
    vote.total++;
    if (sample.link) vote.linked++;
    if (sample.weekday === weekday && sample.date !== date) vote.recurring.add(sample.date);
    if (sample.projects.some(p => projects.includes(p))) vote.project++;
    votes.set(next, vote);
  }
  for (const [name, vote] of votes) if (vote.total >= 2) {
    add(name, Math.min(6, vote.total + 1), 'history');
    if (vote.recurring.size >= 2) add(name, 1, 'weekday');
    if (vote.project >= 2) add(name, 1, 'project');
    if (vote.linked >= 2) add(name, 1, 'workspace-dependency');
  }
  const skills = registry.has('skill') ? state.catalog.map(e => {
    const named = terms(e.name).filter(w => words.includes(w)).length;
    const overlap = e.words.filter(w => words.includes(w) && !generic.has(w)).length;
    // A single generic word in an unrelated skill description is weak evidence.
    const exact = words.includes(e.name.toLowerCase());
    const score = (exact ? 10 : 0) + named * 3 + (overlap >= 2 ? overlap : 0);
    return { name: e.name, score };
  }).filter(e => e.score).sort((a,b) => b.score - a.score).slice(0, 3).map(e => e.name) : [];
  if (skills.length) add('skill', 4, 'catalog');
  const candidates = [...scores.values()].filter(row => registry.has(row.name) && row.name !== previous)
    .sort((a,b) => b.score - a.score).slice(0, 5).map(({ name, reasons }) => ({ name, reasons, policy: 'proposal-only' }));
  const stages = failed ? ['check-error-and-permissions'] : [];
  let team, plugin;
  const roles = state.features.roles ?? [];
  if (intents.includes('team') || (roles.length >= 3 && intents.includes('workflow'))) {
    const members = roles.length >= 2 ? roles.slice(0, 4) : ['investigation', 'review'];
    const capability = ['team_task_create', 'subagent'].find(name => registry.has(name));
    team = { size: members.length, roles: members, capability, policy: 'proposal-only',
      parallel: members.filter(role => !['review', 'validation'].includes(role)),
      after: members.filter(role => ['review', 'validation'].includes(role)) };
  }
  if (intents.includes('plugins')) {
    plugin = { package: state.features.packageName, policy: 'proposal-only',
      inspect: registry.has('cordis_inspect'), installer: registry.has('plugin_install') ? 'plugin_install' : undefined,
      checks: ['installed', 'publisher', 'permissions', 'compatibility', 'confirmation'] };
  }
  if (intents.includes('history')) stages.push('locate-session', 'verify-scope');
  if (intents.includes('plugins')) stages.push('inspect-installed', 'review-permissions');
  if (intents.includes('workflow') || intents.includes('team')) stages.push('partition', 'assign', 'review-outputs');
  if (intents.includes('release')) stages.push('check-changes', 'verify-tests', 'review-release');
  // A repeated, confirmed sequence is enough to prepare a workflow outline.
  // Never include arguments or replay the tools themselves.
  const best = [...patterns].filter(([, count]) => count >= 2).sort((a,b) => b[1] - a[1])[0];
  const routine = best && { tools: best[0].split(' '), observations: best[1] };
  const workflow = intents.includes('workflow') || routine ? {
    policy: 'proposal-only', available: registry.has('workflow'),
    steps: routine?.tools ?? stages.slice(), source: routine ? 'completed-pattern' : 'task',
  } : undefined;
  return { turn: state.turn, date, weekday, task, projects, recent, skills, candidates, stages, fallback, routine, team, plugin, workflow,
    preferences: settings.map(([, tool, choice]) => ({ tool, choice })),
    compact: !!routine || intents.includes('context') || state.events > recent.length };
}
