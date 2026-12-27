import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { sha256Text } from '../hash.js';
import { WorkspaceLibrary } from './workflow-library.js';
import { localCode, importedModule, testReferences } from '../planning/test-references.js';

const DAY = 86400000;
const tasks = new Set(['implementation', 'tests', 'review', 'release', 'report', 'workflow', 'team',
  'plugins', 'schedule', 'context', 'propose-fix', 'summarize', 'explain', 'table', 'analyze',
  'inspect-tests', 'inspect-related-files', 'key-points', 'compare', 'translate', 'visualize', 'examples', 'exercise', 'continue-writing', 'revise-draft', 'read']);
const routes = new Set(['tests','fix','performance','structure','review','gate','team','workflow']);
const statuses = new Set(['review-change','review-branch','retry','incomplete','retest']);
const styles = ['brief', 'detailed', 'auto'];
const stamp = n => Number.isSafeInteger(n) && n > 0;
const digest = x => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x);
const uuid = x => typeof x === 'string' && /^[0-9a-f-]{36}$/.test(x);
const list = (rows, max, valid) => Array.isArray(rows) && rows.length <= max && rows.every(valid);
const version = /^v\d{1,3}(?:\.\d{1,3}){0,2}$/i;
const scripts = ['test', 'build', 'lint', 'typecheck'];
const valid = m => m && uuid(m.id) && typeof m.enabled === 'boolean' && stamp(m.since) &&
  styles.includes(m.style) && (m.avoid == null || tasks.has(m.avoid)) &&
  (!m.pending || (statuses.has(m.pending.reason) && stamp(m.pending.at) && uuid(m.pending.id))) &&
  (!m.updatedCode || stamp(m.updatedCode)) && (!m.reviewedAt || stamp(m.reviewedAt)) &&
  list(m.events, 64, e => e && stamp(e.at) && tasks.has(e.task) && (e.route == null || routes.has(e.route)) &&
    (e.before == null || tasks.has(e.before)) && styles.includes(e.style)) &&
  list(m.open, 12, e => e && uuid(e.id) && tasks.has(e.task) && stamp(e.at) && typeof e.pinned === 'boolean' &&
    ['interrupted', 'failed', 'planned'].includes(e.reason) && (e.due === 0 || stamp(e.due)) &&
    (e.version === '' || (typeof e.version === 'string' && version.test(e.version)))) &&
  list(m.edges, 96, e => e && stamp(e.at) && digest(e.from) && digest(e.to) && ['import', 'test'].includes(e.kind)) &&
  (!m.manifest || (digest(m.manifest.name) && stamp(m.manifest.at) && list(m.manifest.deps, 64, digest) &&
    list(m.manifest.scripts, 4, s => scripts.includes(s))));
const token = (scope, m, epoch) => sha256Text(scope + ':' + (m?.id ?? epoch));
const dayKey = d => [d.getFullYear(), d.getMonth() + 1, d.getDate()].join('-');
const midnight = date => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

export function taskMetadata(text, now) {
  const version = /(?:^|[^a-z0-9])(v\d{1,3}(?:\.\d{1,3}){0,2})(?![a-z0-9]|\.\d)/i.exec(text)?.[1]?.toUpperCase() ?? '';
  const date = new Date(now);
  const match = /\b(20\d\d)-(\d\d)-(\d\d)\b/u.exec(text);
  let due = 0;
  if (match) {
    const [, y, m, d] = match.map(Number);
    const day = new Date(y, m - 1, d);
    if (dayKey(day) === [y,m,d].join('-')) due = day.getTime();
  } else if (/今天|明天|后天|\btomorrow\b|\btoday\b/i.test(text)) {
    date.setDate(date.getDate() + (/后天/.test(text) ? 2 : /明天|tomorrow/i.test(text) ? 1 : 0));
    due = midnight(date);
  }
  const planned = /待办|计划于|提醒我|稍后|明天|后天|\btodo\b|\btomorrow\b|remind me/i.test(text) ||
    (due > 0 && /截止|计划|安排|\bdue\b|\bscheduled?\b/i.test(text));
  return { version, due, planned };
}

function prune(m, now) {
  const recent = (at, days) => now - at <= days * DAY;
  const events = m.events.filter(e => recent(e.at, 90));
  const open = m.open.filter(e => recent(Math.max(e.at, e.due), 30));
  const edges = m.edges.filter(e => recent(e.at, 30));
  const pending = m.pending && recent(m.pending.at,7) ? m.pending : null;
  const updatedCode = m.updatedCode && recent(m.updatedCode,7) ? m.updatedCode : null;
  const manifest = m.manifest && recent(m.manifest.at, 7) ? m.manifest : null;
  if (events.length === m.events.length && open.length === m.open.length && edges.length === m.edges.length &&
      pending === (m.pending??null) && updatedCode === (m.updatedCode??null) && manifest === m.manifest) return m;
  return { ...m, events, open, edges, manifest, pending, updatedCode, id: randomUUID() };
}

function profile(events, now) {
  const date = new Date(now), weekly = new Map(), routines = new Map();
  const counts = new Map();
  for (const e of events) {
    if (e.at > now) continue;
    const weight = 2 ** ((e.at - now) / (14 * DAY));
    counts.set(e.task, (counts.get(e.task) ?? 0) + weight);
    if (e.before && e.before !== e.task) {
      const key = e.before + '/' + e.task;
      const row = routines.get(key) ?? { from: e.before, to: e.task, count: 0, score: 0 };
      row.count++;
      row.score += weight;
      routines.set(key, row);
    }
    const past = new Date(e.at);
    if (past.getDay() === date.getDay() && dayKey(past) !== dayKey(date) &&
        Math.abs(past.getHours() - date.getHours()) <= 2 && now - e.at <= 42 * DAY) {
      if (!weekly.has(e.task)) weekly.set(e.task, new Set());
      weekly.get(e.task).add(dayKey(past));
    }
  }
  const wins = [...routines.values()].filter(r => r.count >= 2 && r.score >= 1)
    .sort((a,b) => b.score - a.score).map(r => ({ ...r, score: Math.round(r.score * 100) / 100 }));
  const times = [...weekly].map(([task, days]) => ({ task, count: days.size, weekday: date.getDay() }))
    .filter(r => r.count >= 2).sort((a,b) => b.count - a.count);
  const styles = events.filter(e => e.style !== 'auto' && now - e.at <= 30 * DAY).slice(-2);
  const preferred = styles.length === 2 && styles[0].style === styles[1].style ? styles[0].style : 'auto';
  // Only count drafts taken over by a confirmed follow-up and completed.
  const selected=new Map();
  for(const event of events)if(event.route && event.at<=now && now-event.at<=30*DAY)
    selected.set(event.route,(selected.get(event.route)??0)+1);
  const directions=[...selected].filter(([,count])=>count>=2).sort((a,b)=>b[1]-a[1]).map(([route,count])=>({route,count}));
  return { preferred, ...(directions.length?{directions}:{}), frequent: [...counts].sort((a,b) => b[1] - a[1]).slice(0, 4).map(([task]) => task),
    routines: wins.slice(0, 8), weekly: times.slice(0, 3) };
}

// Scope-salted identifiers let a dependency become a node in several
// observations. No imported names, absolute paths or source lines survive.
function observeGraph(state, name, value, mutation, signal) {
  const graph = state.graph;
  if (!graph) return;
  if (mutation || /^(bash|pwsh|terminal)$/.test(name)) {
    graph.reset = true;
    graph.edges.clear();
    // A single confirmed source edit cannot rewrite package.json. Unknown
    // mutations and shell commands still discard the entire manifest.
    if(!mutation || !localCode(graph.root,value?.path)) graph.manifest = null;
    return;
  }
  if (name !== 'grep' && name !== 'read') return;
  if (signal !== undefined) graph.manifest = signal && { at: Date.now(), name: signal.name,
    scripts: signal.scripts, deps: [...signal.dependencies].slice(0,64) };
  if (value?.truncated) return;
  const node = file => sha256Text(state.scope + '/' + file);
  const add = (from, to, kind) => {
    if (graph.edges.size >= 96 || !from || !to || from === to || !localCode(graph.root, to)) return;
    const source = node(from), target = node(to);
    graph.edges.set(source + target, { from: source, to: target, kind, at: Date.now() });
  };
  const file = localCode(graph.root, value?.path);
  if (name === 'read' && file && Array.isArray(value?.lines)) {
    if (value.offset === 1 && value.totalLines === value.lines.length && value.totalLines <= 128 &&
        value.lines.every((line, i) => line?.number === i + 1 && typeof line.text === 'string')) {
      const source = node(file);
      if (graph.replaced.size < 96) graph.replaced.add(source);
      for (const [key, edge] of graph.edges) if (edge.from === source) graph.edges.delete(key);
    }
    for (const line of value.lines.slice(0,128)) add(file, importedModule(file, line?.text), 'import');
  }
  for (const row of testReferences(graph.root, name, value)) add(row.file, row.dependency, 'test');
}

function summarize(scope, m, all, related, now, epoch) {
  const revision = token(scope, m, epoch);
  if (!m?.enabled) return { mode: m ? 'paused' : 'off', revision };
  const today = midnight(new Date(now));
  const open = m.open.map(e => ({ id: e.id, task: e.task, at: e.at, reason: e.reason, version: e.version,
    pinned: e.pinned, due: e.due, priority: e.pinned ? 4 : e.due && e.due <= today ? 3 :
    e.due && e.due - today < 3 * DAY ? 2 : e.reason === 'failed' ? 1 : 0 }))
    .sort((a,b) => b.priority - a.priority || b.at - a.at);
  const nodes = new Map();
  function node(key) {
    if (!nodes.has(key)) nodes.set(key, nodes.size + 1);
    return nodes.get(key);
  }
  const edges = m.edges.map(e => ({ from: node(e.from), to: node(e.to), kind: e.kind }));
  const links = [], changedDependencies=[];
  if (m.manifest) for (const [key, peer] of Object.entries(all)) {
    if (scope === key || !related(scope, key) || !peer.enabled || !peer.manifest || now - peer.manifest.at > 7 * DAY) continue;
    const direction = m.manifest.deps.includes(peer.manifest.name) ? 'dependency' :
      peer.manifest.deps.includes(m.manifest.name) ? 'dependent' : null;
    if (direction) links.push({ direction, workspace: key.slice(0,8) });
    if (direction==='dependency' && peer.updatedCode && peer.updatedCode>m.since && peer.updatedCode<=now &&
        now-peer.updatedCode<=7*DAY && peer.updatedCode>(m.reviewedAt||0))changedDependencies.push(key.slice(0,8));
  }
  return { mode: 'on', revision, workspace: scope.slice(0,8), style: m.style, avoid: m.avoid,
    ...(m.pending ? {pending:{...m.pending}} : {}),
    ...(changedDependencies.length ? {changedDependencies} : {}),
    profile: profile(m.events, now), samples: m.events.length, open, graph: { edges, nodes: nodes.size,
      scripts: m.manifest?.scripts.slice() ?? [], links } };
}

// A completed turn can be persisted after agent disposal. It must still
// belong to the original workspace and precede no newer privacy decision.
export function createWorkspaceMemory({ storage, enabled, related, audit }) {
  const db = new WorkspaceLibrary(storage, 'speculative_workspace_memory', valid);
  let generation = randomUUID(), backlog = 0, draining = false;
  const epochs = new Map();
  const epochOf = scope => epochs.get(scope) ?? generation;
  function invalidate() { epochs.clear(); generation = randomUUID(); }
  const failed = new Set();
  const unavailable = () => ({ mode: 'unavailable' });
  function bind(state, root) {
    if (!enabled() || !Number.isInteger(state.turn) || !state.scope || state.graph) return;
    state.graph = { root: path.resolve(root), edges: new Map(), replaced: new Set(), generation: epochOf(state.scope) };
  }
  async function inspect(scope, current) {
    if (!enabled() || !scope) return;
    const epoch = epochOf(scope);
    try {
      const result = await db.transact(all => {
        if (!current() || !enabled() || epoch !== epochOf(scope)) return {};
        const now = Date.now(), raw = all[scope], row = raw && prune(raw, now);
        const view = summarize(scope, row, all, related, now, epoch);
        if (failed.has(scope)) view.writeFailed = true;
        return { result: view, next: raw !== row ? { ...all, [scope]: row } : undefined };
      });
      if (current() && enabled() && epoch === epochOf(scope)) return result ?? unavailable();
    } catch { return unavailable(); }
  }
  async function control(scope, command, current, recheck) {
    if (!enabled() || !scope || command?.confirm !== true || !digest(command.revision)) return 'invalid';
    try {
      return await db.transact(async all => {
        if (!current() || !await recheck()) return { result: 'stale' };
        const now = Date.now(), old = all[scope] && prune(all[scope], now);
        if (!current() || !enabled() || command.revision !== token(scope, old, epochOf(scope))) return { result: 'stale' };
        const action = command.action;
        const m = old ? { ...old, id: randomUUID() } : {
          id: randomUUID(), enabled: true, since: now, style: 'auto', events: [], open: [], manifest: null, edges: [],
        };
        const next = { ...all };
        if (action === 'enable' && !old) {
          if (Object.keys(all).length >= 32) return { result: 'limit' };
        } else if (!old) return { result: 'stale' };
        else if (action === 'forget') delete next[scope];
        else if (action === 'pause' && m.enabled) m.enabled = false;
        else if (action === 'resume' && !m.enabled) { m.enabled = true; m.since = now; }
        else if (!m.enabled) return { result: 'stale' };
        else if (action === 'style' && styles.includes(command.style)) m.style = command.style;
        else if (action === 'resetProfile') { m.events = []; m.style = 'auto'; m.avoid = null; }
        else if (action === 'resetGraph') { m.manifest = null; m.edges = []; m.updatedCode=null; m.pending=null; m.reviewedAt=now; }
        else if (action === 'resolveCheck' && m.pending && m.pending.id===command.id) m.pending=null;
        else if (action === 'allow') m.avoid = null;
        else if (action === 'avoid' && tasks.has(command.task)) m.avoid = command.task;
        else if (['pin','done'].includes(action) && m.open.some(t => t.id === command.id)) {
          m.open = action === 'done' ? m.open.filter(t => t.id !== command.id) :
            m.open.map(t => t.id === command.id ? { ...t, pinned: !t.pinned } : t);
        } else return { result: 'invalid' };
        if (action !== 'forget') next[scope] = m;
        return { next, result: 'ok' };
      }).then(status => {
        if (status === 'ok') {
          if (epochs.size >= 64) invalidate();
          epochs.set(scope, randomUUID());
          failed.delete(scope);
        }
        return status ?? 'unavailable';
      });
    } catch { return 'unavailable'; }
  }
  function record(state) {
    const graph = state.graph;
    if (!graph || graph.sent || state.outcome === 'running' || !enabled() || state.features.blocked && !state.correction) return;
    graph.sent = true;
    const scope = state.scope, at = state.endedAt;
    const task = state.features.task, before = state.previousTask;
    const { version, due, planned } = state.metadata;
    const checkpoint=state.future?.checkpoint();
    const reason = ['failed', 'error'].includes(state.outcome) ? 'failed' : state.outcome !== 'completed' ? 'interrupted' :
      state.steps.at(-1)?.ok === false || checkpoint?.test==='failure' ? 'failed' : planned ? 'planned' : null;
    if (!tasks.has(task) && !state.correction && !checkpoint?.switched && !graph.reset && graph.manifest === undefined && !graph.edges.size && !graph.replaced.size) return;
    if (backlog >= 64) return;
    backlog++;
    void db.transact(all => {
      const raw = all[scope];
      if (!raw?.enabled || (!draining && !enabled()) || graph.generation !== epochOf(scope) || state.startedAt < raw.since) return {};
      const m = { ...prune(raw, at), id: randomUUID() };
      if(checkpoint && (!m.pending || m.pending.at<=at)) {
        const {test,dirty,switched}=checkpoint;
        if(dirty)m.updatedCode=at;
        const issue = test==='failure'?'retry':test==='stale'?'retest':test==='incomplete'?'incomplete':
          switched?'review-branch':dirty?'review-change':null;
        if(test==='observed' && state.outcome==='completed') {
          if(!m.pending || m.pending.at<=state.startedAt) m.pending=null;
          m.reviewedAt=state.startedAt;
        } else if(issue) m.pending={id:randomUUID(),at,reason:issue};
      }
      if (state.correction && tasks.has(state.correction)) m.avoid = state.correction;
      if (tasks.has(task)) {
        const same = t => t.task === task && t.version === version;
        if (reason) {
          const previous = m.open.find(same);
          const row = { task, at, version, due: due || previous?.due || 0, reason,
            id: previous?.id ?? randomUUID(), pinned: previous?.pinned ?? false };
          m.open = [row, ...m.open.filter(t => !same(t)).sort((a,b) => Number(b.pinned) - Number(a.pinned))].slice(0,12);
        } else {
          if (version) m.open = m.open.filter(t => !same(t));
          if (m.avoid === task) m.avoid = null;
          m.events = [...m.events, { task, before: tasks.has(before) ? before : null,
            ...(routes.has(checkpoint?.choice)?{route:checkpoint.choice}:{}), style: state.features.style ?? 'auto', at }].slice(-64);
        }
      }
      if (graph.reset) m.edges = [];
      else if (graph.replaced.size) m.edges = m.edges.filter(e => !graph.replaced.has(e.from));
      if (graph.manifest !== undefined) m.manifest = graph.manifest;
      const edges = new Map(m.edges.map(e => [e.from + e.to, e]));
      for (const e of graph.edges.values()) { edges.delete(e.from + e.to); edges.set(e.from + e.to, e); }
      m.edges = [...edges.values()].slice(-96);
      return { next: { ...all, [scope]: m }, result: 'ok' };
    }).then(result => { if (result === 'ok') failed.delete(scope); }).catch(() => {
      if (failed.size < 32) failed.add(scope);
      audit({ event: 'workspace-memory', outcome: 'write-failed' });
    }).finally(() => { backlog--; });
  }
  return { bind, inspect, control, record, observe: observeGraph, invalidate,
    clear() { invalidate(); failed.clear(); return db.clear(); },
    close() { draining = true; return db.close(); } };
}

export function withWorkspaceMemory(plan, state, memory) {
  if (memory?.mode !== 'on') return plan;
  const { open, graph, profile, avoid } = memory;
  const task = state.resume ? state.previousTask : state.features.task;
  const routines = profile.routines.filter(r => r.from === task && r.to !== avoid);
  if(memory.changedDependencies?.length)plan.project.unresolved.push('check-upstream-changes');
  if(memory.pending && (state.resume || task==='release' || task==='tests'))plan.project.unresolved.push(memory.pending.reason);
  const top = open.find(t => t.task !== avoid && t.task !== state.avoid);
  const weekly = profile.weekly.find(r => r.task !== avoid);
  if (!state.graph?.reset && graph.links.some(link => link.direction === 'dependent') && (state.modified || task === 'release')) {
    plan.project.unresolved.push('check-dependents');
  }
  if(state.resume && !state.events && !top && !plan.fallback && (memory.pending || memory.changedDependencies?.length) && avoid!=='tests'){
    plan.next={task:'tests',reason:'pending-check',policy:'proposal-only'};
  } else if (state.resume && !state.events && top && !plan.fallback && !state.interrupted && !plan.impact?.tests.length) {
    plan.resumeTask = { ...top };
    plan.project.unresolved.unshift('resume-workspace-task');
    plan.next = { task: top.task, reason: 'unfinished', policy: 'proposal-only' };
  } else if (!plan.next && routines.length && routines[0].score > (routines[1]?.score ?? 0)) {
    plan.next = { task: routines[0].to, reason: 'workspace-routine', observations: routines[0].count, policy: 'proposal-only' };
  } else if (!plan.next && task === 'implementation' && !state.graph?.reset &&
      (graph.scripts.includes('test') || graph.edges.some(edge => edge.kind === 'test'))) {
    plan.next = { task: 'tests', reason: 'workspace-tests', policy: 'proposal-only' };
  } else if (!plan.next && state.resume && weekly) {
    plan.next = { task: weekly.task, reason: 'weekly', observations: weekly.count, policy: 'proposal-only' };
  }
  if (plan.next && (plan.next.task === avoid || plan.next.task === state.avoid)) plan.next = undefined;
  if (plan.next && memory.style !== 'auto') plan.next.style = memory.style;
  else if (plan.next && !plan.next.style && profile.preferred !== 'auto') plan.next.style = profile.preferred;
  plan.memoryRevision = memory.revision;
  plan.project.memory = { modules: graph.nodes, imports: graph.edges.length, workspaces: graph.links.length };
  return plan;
}
