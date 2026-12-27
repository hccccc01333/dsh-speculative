import path from 'node:path';
import { createFutureRun } from './future-run.js';
import { TurnEvidence } from './turn-evidence.js';
import { randomUUID } from 'node:crypto';
import { sha256Text } from '../hash.js';
import { prepareResults, requestedResult } from '../planning/next-results.js';
import { prepareHandoff, requiredCapabilities, fileKey, checkHandoff } from './task-handoff.js';
import { orchestrate, correction, saveTransition, forecastCompletion } from './task-forecast.js';
import { beginDialogue, dialogueView, dialogueReminder, observeAnswer, observeDraft } from './dialogue.js';
import { createWorkspaceMemory, taskMetadata, withWorkspaceMemory } from './workspace-memory.js';
import { createReadBudget } from './read-budget.js';
import { changedPaths } from '../planning/test-references.js';
import { createChangeImpact } from '../planning/change-impact.js';
import { WorkspaceLibrary } from './workflow-library.js';
import { packageSignal, workspaceLinks } from './workspace-links.js';
import { contextBrief, forecastPressure, recallQuery, searchPrior } from './harness-context.js';
import { assemblePlan, catalogOf, localDay, projectSignal, taskFeatures, validName } from './harness-plan.js';

const keyOf = cwd => sha256Text(path.resolve(cwd));
const source = 'harness-glob';
function singleFile(value) {
  if (value?.root !== '.' || value.incomplete !== undefined || value.truncated ||
      !Array.isArray(value.paths) || value.paths.length !== 1) return;
  const file = value.paths[0];
  if (typeof file !== 'string' || file.length > 240 || !/^[\p{L}\p{N}_ ./\\-]+$/u.test(file) ||
      !/\.(?:[cm]?[jt]sx?|py|go|rs|java|md|txt)$/i.test(file) ||
      /secret|credential|password|token|private|node_modules/i.test(file) ||
      file.split(/[/\\]/).some(p => !p || p.startsWith('.') || p !== p.trim())) return;
  return file;
}

// The only effect allowed from a proposal is a bounded, guarded file read.
// All other consumers see detached data, never a dispatch or permission token.
export function createHarnessPrediction({ config, learning, getAgent, cwdOf, tools, schedule, drop, store, versionOf, validate, getDraft = () => undefined, getService = () => undefined, audit = () => {} }) {
  const sessions = new Map(), history = [], manifests = new Map();
  let closed = false;
  const validChoices = rows => Array.isArray(rows) && rows.length <= 64 && rows.every(row =>
    Array.isArray(row) && row.length === 3 && validName(row[0]) && validName(row[1]) &&
    ['prefer', 'avoid'].includes(row[2]));
  const library = new WorkspaceLibrary(() => getService('storageDomain'), 'speculative_preferences', validChoices);
  const choices = new Map();
  const groups = Array.isArray(config.workspaceGroups) ? config.workspaceGroups.slice(0, 32)
    .filter(Array.isArray).map(g => new Set(g.slice(0, 16).filter(p => typeof p === 'string' && path.isAbsolute(p)).map(keyOf))) : [];
  const stats = { handoffsPrepared: 0, handoffsConfirmed: 0, handoffsObserved: 0, handoffsFailed: 0,
    routePredictions: 0, routeMatches: 0, turns: 0, plans: 0, forecasts: 0, matches: 0, results: 0, prepared: 0, reused: 0, cancelled: 0, contexts: 0,
    searches: 0, references: 0, pressureSteps: 0, pruned: 0 };
  const enabled = () => !closed && config.idlePrepare && !['off', 'shadow'].includes(config.nextIntentMode);
  const dialogueMode = () => enabled() && config.draftEnabled !== false ? config.dialogueMode ?? 'local' : 'private';
  const canRemember = () => enabled() && learning();
  const memory = createWorkspaceMemory({ storage: () => getService('storageDomain'), enabled: canRemember, audit,
    related: (a,b) => config.sharedHistory && groups.some(group => group.has(a) && group.has(b)) });
  const impact = store && createChangeImpact({ config, enabled, learning, getAgent, cwdOf, tools, schedule,
    store, versionOf, validate, audit, observer,
    admission: (id, bounds) => {
      const state = sessions.get(id);
      if (!current(state)) return;
      const ticket = state.budget.reserve('change-impact', 0.9, state.pressure?.mode, 'local-read', bounds);
      if (!ticket) audit({ event: 'change-impact', outcome: 'skipped',
        reason: state.budget.last('change-impact') });
      return ticket;
    } });
  const current = state => enabled() && state && sessions.get(state.id) === state;
  function cancel(state) {
    if (!state?.read) return;
    if (!state.read.ready) {stats.cancelled++;state.book?.action('cancel');}
    state.read.ticket?.outcome(false);
    state.read.controller.abort();
    state.read = undefined;
    drop(state.id, source);
  }
  function clear(id, replacing = false) {
    if (!replacing) impact?.clear(id);
    cancelSkill(sessions.get(id));
    sessions.get(id)?.search?.abort();
    clearTimeout(sessions.get(id)?.recall?.expiry);
    cancel(sessions.get(id));
    sessions.delete(id);
  }

  // Derive a review suggestion only from complete foreground observations.
  // It can never assert that the current checkout still passes a release gate.
  const releases = new Map();
  function observeRelease(state, name, value, changed) {
    const scope=state.scope;
    if (!scope) return;
    if (changed || /^(bash|pwsh|terminal)$/.test(name)) { releases.delete(scope); return; }
    if (!config.proactiveHints || !config.sharedHistory || !canRemember() || dialogueMode()==='private' ||
        !state.visualAllowed || state.features.blocked || name!=='read' || typeof value?.path!=='string' ||
        !path.isAbsolute(value.path) || !state.boundCwd) return;
    const file=path.relative(state.boundCwd,value.path).split(path.sep).join('/');
    const key=({'package.json':'version','research/ci-evidence.json':'ci','research/release-evidence.json':'gate'})[file];
    if(typeof key!=='string') return;
    const cached = releases.get(scope);
    const row = cached && Date.now() - cached.since < 300000 ? cached : {};
    delete row[key];
    if(value.truncated || value.offset!==1 || !Array.isArray(value.lines) || value.totalLines!==value.lines.length ||
        value.totalLines>512 || !value.lines.every((line,i)=>line?.number===i+1 && typeof line.text==='string' && line.text.length<=1024)) return;
    let data;
    try { data=JSON.parse(value.lines.map(line=>line.text).join('\n')); } catch { return; }
    const version=v=>typeof v==='string' && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(v);
    if(key==='version' && version(data?.version)) row.version=data.version;
    if(key==='ci' && data?.conclusion==='success' && /^[a-f0-9]{40}$/.test(data.headSha) &&
        typeof data.branch==='string' && /^(?:acceptance|qa)\/v\d+\.\d+\.\d+(?:-[\w-]+)?$/.test(data.branch) &&
        Array.isArray(data.jobs) && data.jobs.length && data.jobs.length<=16 && data.jobs.every(j=>j?.conclusion==='success'))
      row.ci={branch:data.branch,sha:data.headSha,count:data.jobs.length};
    if(key==='gate' && version(data?.packageVersion) && data.ready===true && data.decision==='GO' &&
        Array.isArray(data.checks) && data.checks.length && data.checks.every(c=>c?.ok===true)) {
      const check=data.checks.find(c=>c.id==='tested-candidate');
      const sha=typeof check?.detail==='string' && /^ci=([a-f0-9]{40}) product=\1$/.exec(check.detail);
      if(sha) row.gate={version:data.packageVersion,sha:sha[1]};
    }
    if (!row[key]) return;
    row.since ||= Date.now();
    if (!releases.has(scope) && releases.size>=32) releases.delete(releases.keys().next().value);
    releases.set(scope,row);
  }
  function releaseReview(scope) {
    const row=releases.get(scope);
    if(!row || Date.now()-row.since>300000){releases.delete(scope);return;}
    if(row.version && row.ci && row.gate?.version===row.version && row.gate.sha===row.ci.sha &&
        row.ci.branch.split('/v')[1].split('-')[0]===row.version)
      return {version:row.version,branch:row.ci.branch,jobs:row.ci.count};
  }

  function clearAll() {
    releases.clear();
    if (!closed) memory.invalidate();
    impact?.clearAll();
    for (const id of sessions.keys()) clear(id);
    history.length = 0;
    manifests.clear();
    choices.clear();
  }
  function discardResults(id) {
    for (const state of sessions.values()) if (id === undefined || id === state.id) state.batch = undefined;
  }
  function loadChoices(state) {
    if (!config.persistentLearning || !learning() || !state.features.task) return;
    const previous = choices.get(state.scope);
    void library.read(state.scope).then(({ saved }) => {
      if (current(state) && learning() && choices.get(state.scope) === previous && validChoices(saved)) {
        choices.set(state.scope, saved);
      }
    }).catch(() => {});
  }
  async function setPreference(agent, command) {
    if (!config.persistentLearning || !learning()) return 'disabled';
    const { turn, tool, action, confirm } = command ?? {};
    if (confirm !== true || !Number.isInteger(turn) || !validName(tool) ||
        !['prefer', 'avoid', 'forget'].includes(action)) return 'invalid';
    const start = sessions.get(agent?.id);
    const task = start?.features.task;
    try {
      if (!task || start.turn !== turn || !current(start) || !start.scope || getAgent(start.id) !== agent) return 'stale';
      const { available, saved } = await library.read(start.scope);
      if (!available) return 'unavailable';
      const next = (saved ?? []).filter(([kind, name, choice]) => kind !== task ||
        (name !== tool && !(action === 'prefer' && choice === 'prefer')));
      if (action !== 'forget') next.push([task, tool, action]);
      if (next.length > 64) return 'limit';
      const valid = () => current(start) && learning() && getAgent(start.id) === agent &&
        (action === 'forget' || tools.getAll(agent).some(t => t.name === tool));
      if (!await scoped(agent, state => state === start && valid())) return 'stale';
      const status = await library.save(start.scope, next, valid, saved);
      if (status === 'ok' && current(start) && learning()) {
        choices.set(start.scope, next);
        for (const state of sessions.values()) if (state.scope === start.scope) state.offer = undefined;
      }
      return status;
    } catch { return 'unavailable'; }
  }
  function revokeHistory() {
    releases.clear();
    for (const state of sessions.values()) {
      state.search?.abort();
      clearTimeout(state.recall?.expiry);
      state.search = state.recall = undefined;
    }
  }
  function prepareHistory(state, cwd, text) {
    if (!config.historySearch || !learning() || state.features.blocked || state.outcome !== 'running') return;
    const query = recallQuery(text);
    if (!query) return;
    try {
      const agent = getAgent(state.id), header = agent?.session?.header;
      const service = getService('sessionQuery');
      if (!service?.searchSessions || service.config?.openAt === 'never' || header?.id !== state.id || header.cwd !== cwd || !path.isAbsolute(cwd)) return;
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(Math.min(3000, config.prefetchTimeoutMs))]);
      state.search = controller;
      stats.searches++;
      void searchPrior(service, header, query, signal).then(hits => {
        if (signal.aborted || !current(state) || state.outcome !== 'running' || getAgent(state.id) !== agent ||
            agent.session.header.cwd !== cwd || !learning() || !getService('sessionQuery')) return;
        const expiry = setTimeout(() => { state.recall = undefined; }, 300000);
        expiry.unref?.();
        state.recall = { hits, expiry, until: Date.now() + 300000 };
        audit({ event: 'history-search', outcome: 'completed', count: hits.length });
        stats.references += hits.length;
      }).catch(() => {
        if (!controller.signal.aborted) audit({ event: 'history-search', outcome: signal.aborted ? 'timeout' : 'unavailable' });
      }).finally(() => {
        if (state.search === controller) state.search = undefined;
      });
    } catch { /* Unsupported or inactive DSH services are a normal miss. */ }
  }
  function prior(state) {
    const recall = state.recall;
    if (!recall || !learning() || Date.now() >= recall.until || !getService('sessionQuery')) return [];
    return recall.hits;
  }
  function observePressure(state, agent, selection) {
    try {
      const session = agent.session;
      if (!session || !state.scope || state.features.blocked) return;
      const route = JSON.stringify([selection?.provider, selection?.model]);
      const header = session.requestHeader?.()?.config;
      const switched = header && selection && (selection.model !== header.model || selection.provider !== header.provider);
      state.pressure = switched ? undefined :
        forecastPressure(getService('tokenMeter')?.contextPressure(session), state.pressure, route);
      const pressure = state.pressure;
      if (!pressure || pressure.mode === 'normal') return;
      stats.pressureSteps++;
      // The DSH pruner creates recoverable replacement events. It does not
      // call a model. A paid summary remains solely under the host's policy.
      if (!config.predictivePruning || state.pruneAttempted || session.header?.id !== state.id ||
          !session.header.cwd || keyOf(session.header.cwd) !== state.scope) return;
      const pruner = getService('toolResultPruner');
      if (!pruner?.pruneSession) return;
      state.pruneAttempted = true;
      const result = pruner.pruneSession(session);
      if (Array.isArray(result?.pruned)) {
        state.pruned = result.pruned.length;
        stats.pruned += result.pruned.length;
        audit({ event: 'context-prune', outcome: pressure.mode, count: result.pruned.length });
      }
    } catch { /* Do not retry a partial host mutation in the same turn. */ }
  }
  function save(state) {
    if (!learning() || !state.scope || state.saved || state.outcome !== 'completed') return;
    state.saved = true;
    saveTransition(state);
    if (!state.features.task || !state.success.length) return;
    const row = { task: state.features.task, tools: state.success.slice(), projects: [...state.projects],
      ...localDay() };
    state.samples = [...state.samples, row].slice(-16);
    if (config.sharedHistory) {
      history.push({ scope: state.scope, owner: state.owner, row });
      if (history.length > 128) history.shift();
    }
  }
  // Bound to the originating agent and the next numbered claim. A rendered
  // preview or a client click alone never marks a prediction as confirmed.
  function invalidateHandoffs(id) {
    for (const state of sessions.values()) if (id == null || state.id === id) {
      cancelSkill(state);
      state.future = state.offer = state.pendingOffer = state.acceptedPlan = state.receipt = state.reviewFiles = undefined;
    }
  }
  function validOffer(offer, agent) {
    if (!offer || !agent || offer.owner.deref() !== agent || dialogueMode() === 'private' ||
        getAgent(agent.id) !== agent || Date.now() >= offer.packet.expiresAt ||
        ((offer.packet.reason === 'completed-sequence' || offer.packet.workflowSource === 'completed-pattern') && !learning())) return false;
    try {
      const names = new Set(tools.getAll(agent).map(d => d?.name));
      return requiredCapabilities(offer.packet).every(name => names.has(name));
    } catch { return false; }
  }
  function handoff(state, agent) {
    if (state.offer && !validOffer(state.offer, agent)) state.offer = undefined;
    if (state.offer) return structuredClone(state.offer.packet);
  }
  function stageHandoff(state) {
    if (state.outcome !== 'completed' || !state.scope || !state.eligible ||
        dialogueMode() === 'private' || state.features.blocked || state.offer || state.receipt) return;
    try {
      const owner = getAgent(state.id);
      if (!owner || owner !== state.agent?.deref()) return;
      const definitions = tools.getAll(owner);
      const p = plan(state, owner, definitions);
      if (!p) return;
      const source = orchestrate(p, state, learning(), definitions);
      const packet = prepareHandoff(source, state, definitions, learning() ? state.samples : [],
        learning() ? choices.get(state.scope) ?? [] : []);
      if (packet) {
        state.offer = { owner: state.agent, packet, files: state.changedFiles };
        stats.handoffsPrepared++;
      }
    } catch { /* Missing services must not affect the completed turn. */ }
  }
  function settleHandoff(state) {
    const receipt = state.receipt;
    if (!receipt) return;
    receipt.status = state.outcome !== 'completed' ? 'interrupted' : receipt.failed ? 'failed' : receipt.invalidated ? 'invalidated' :
      receipt.observed ? 'observed' : 'unverified';
    if (receipt.status === 'observed') stats.handoffsObserved++;
    if (receipt.status === 'failed') stats.handoffsFailed++;
  }
  function begin(id, turn, text, prepare = true) {
    const old = sessions.get(id);
    if (Number.isInteger(turn)) impact?.claim(id, text);
    clear(id, true);
    if (!enabled() || !id) return;
    const followUp = old?.batch && old.outcome === 'completed' && Date.now() < old.batch.expiresAt
      ? requestedResult(text) : undefined;
    const resume = learning() && /^(?:继续|恢复上次任务|继续上次任务|resume|continue)[。.!！]?$/i.test(text?.trim());
    const failed = old?.steps.at(-1)?.ok === false;
    const interrupted = resume && old?.scope && old.outcome !== 'completed' && (old.success.length || failed)
      ? { scope: old.scope, tools: old.success.slice(-4), failed } : undefined;
    const startedAt = Date.now();
    const dialogue = prepare && Number.isInteger(turn) && dialogueMode() !== 'private' ? beginDialogue(text, old) : undefined;
    const eligible = prepare && Number.isInteger(turn);
    const agent = getAgent(id);
    const pendingOffer = eligible && old?.offer && turn === old.turn + 1 &&
      Object.values(old.offer.packet.draft).includes(text) && validOffer(old.offer, agent) ? old.offer : undefined;
    const state = { id, turn, startedAt, dialogue, eligible, visualAllowed: eligible && dialogueMode() !== 'private', pendingOffer, changedFiles: new Set(),
      agent: agent && typeof agent === 'object' ? new WeakRef(agent) : undefined,
      metadata: taskMetadata(text, startedAt), correction: correction(text), budget: old?.budget ?? createReadBudget(config, learning), resume, interrupted, scope: undefined, previous: old?.scope ?? old?.previous, outcome: 'running',
      modified: !!(resume && old?.modified),
      previousTask: learning() && old?.outcome === 'completed' && old.scope ? old.features.task ?? (old.resume ? old.previousTask : undefined) : undefined,
      transitions: learning() ? old?.transitions ?? [] : [],
      avoid: learning() ? correction(text) ?? old?.avoid : undefined,
      manifest: old?.manifest, revision: randomUUID(), pressure: old?.pressure, features: taskFeatures(text), steps: [], events: 0, success: [], projects: new Set(old?.projects),
      owner: old?.owner ?? Symbol(), samples: old?.samples ?? [], catalog: [],
      preferences: old?.preferences ?? [], followUp: learning() ? followUp : undefined };
    if(config.proactiveHints) state.future=createFutureRun(text,state);
    const inherited=state.future && old?.agent?.deref()===agent && old?.future?.handover(text,turn);
    const preference = state.preferences.length === 2 && state.preferences[0] === state.preferences[1]
      ? state.preferences[0] : undefined;
    if (prepare && Number.isInteger(turn) && !state.features.blocked) {
      state.batch = prepareResults(text, config.maxPrefetch, preference);
      stats.results += state.batch?.results.size ?? 0;
    }
    sessions.set(id, state);
    if (sessions.size > config.maxDraftSessions) clear(sessions.keys().next().value);
    stats.turns++;
    return { bind(cwd) {
      if (!current(state)) return;
      const scope = keyOf(cwd);
      if ((state.previous && state.previous !== scope) || (state.scope && state.scope !== scope)) {
        clear(id);
        return false;
      }
      state.scope = scope;
      state.boundCwd = cwd;
      if(config.proactiveHints && state.visualAllowed && !state.features.blocked && dialogueMode()!=='private'){
        state.book??=new TurnEvidence();
        if (old?.scope===scope && inherited && !state.inherited && state.future) {
          state.future?.inherit(inherited);
          state.inherited=true;
          const label=inherited.candidate?.key;
          if(label)state.features.task??=({performance:'analyze',structure:'review',fix:'propose-fix',gate:'review'})[label]??label;
        }
        if(learning() && old?.scope===scope && old.visualAllowed && old.agent?.deref()===agent &&
          old.outcome==='completed' && old.book && old.turn<turn){
          const summary=old.book.snapshot().map(e=>e.kind);
          state.previousActivity=[...(old.previousActivity||[]),{turn:old.turn,events:summary}].slice(-4);
        }
      }
      if (state.pendingOffer) {
        const offer = state.pendingOffer;
        state.pendingOffer = undefined;
        if (state.outcome === 'running' && validOffer(offer, agent) && state.previous === scope) {
          const { task, turn: from, checks } = offer.packet;
          state.reviewFiles = offer.files;
          state.acceptedPlan = offer.packet;
          state.receipt = { task, from, checks, context: offer.packet.context, expected: offer.packet.tools,
            status: 'pending', observed: 0, failed: 0, matched: [] };
          state.features.task = task;
          stats.handoffsConfirmed++;
        }
      }
      memory.bind(state, cwd);
      if(state.future && canRemember()) {
        const live=()=>current(state) && state.scope===scope && state.agent?.deref()===agent && canRemember();
        void memory.inspect(scope,live).then(m=>{
          if(live() && m?.mode==='on') {
            state.habit=m.profile.directions?.[0];
            state.exclude=m.avoid;
            state.preferenceUntil=Date.now()+60000;
          }
        }).catch(()=>{});
      }
      memory.record(state);
      loadChoices(state);
      if (prepare && !state.search) prepareHistory(state, cwd, text);
      save(state);
      stageHandoff(state);
      return true;
    }, matched: !!old?.batch?.results.has(followUp), count: state.batch?.results.size };
  }
  function finish(id, turn, reason) {
    const state = sessions.get(id);
    if (!state || (state.turn != null && state.turn !== turn) || state.outcome !== 'running') return;
    impact?.finish(id, reason);
    state.outputs=undefined;
    if(state.future) {
      try {
        const agent=getAgent(id);
        if(agent && agent===state.agent?.deref() && state.scope) {
          const available=tools.getAll?.(agent)??[];
          prepareAlternatives(state,plan(state,agent,available,false),available);
        }
      } catch { /* A missing registry never changes the main turn. */ }
      state.future.finish(reason);
    }
    state.outcome = reason;
    if (state.dialogue) {
      state.dialogue.stream = null;
      if (reason !== 'completed') state.dialogue = undefined;
    }
    state.endedAt = Date.now();
    memory.record(state);
    // A new inbox claim can arrive in the same tick as turn/end. Carry only
    // the choice ID. Nothing is consumable until the workspace is rebound.
    if (reason === 'completed' && state.followUp && learning()) {
      state.preferences = [state.followUp, ...state.preferences].slice(0, 2);
    }
    cancel(state);
    cancelSkill(state);
    state.search?.abort();
    if (reason !== 'completed') {
      state.batch = undefined;
      clearTimeout(state.recall?.expiry);
      state.recall = undefined;
    }
    save(state);
    settleHandoff(state);
    stageHandoff(state);
  }
  function result(id, text, scope) {
    const state = sessions.get(id);
    if (!current(state) || !scope || state.scope !== scope || state.outcome !== 'completed') return;
    const batch = state.batch;
    if (!batch || Date.now() >= batch.expiresAt) { state.batch = undefined; return; }
    const key = text ? requestedResult(text) : batch.results.keys().next().value;
    if (batch.results.has(key)) return { key, automatic: !text, value: batch.results.get(key),
      turn: state.turn, readyAt: batch.readyAt, expiresAt: batch.expiresAt };
  }
  function plan(state, agent, available = tools.getAll?.(agent) ?? [], count = true) {
    if (!current(state) || !state.scope || state.features.blocked ||
        !['running', 'completed'].includes(state.outcome)) return;
    const related = scope => groups.some(g => g.has(scope) && g.has(state.scope));
    const shared = config.sharedHistory && learning();
    const links = shared ? workspaceLinks(manifests, state.scope, related) : new Map();
    const others = !shared ? [] : history.filter(h => h.owner !== state.owner &&
      (h.scope === state.scope || related(h.scope))).map(h => ({ ...h.row, link: links.get(h.scope) }));
    const preferences = learning() ? choices.get(state.scope) ?? [] : [];
    const value = assemblePlan(state, available, learning() ? [...state.samples, ...others] : [], Date.now(), preferences);
    if (learning() && state.resume && !state.events) {
      const interrupted = state.interrupted?.scope === state.scope ? state.interrupted : undefined;
      const previous = interrupted ?? state.samples.at(-1) ?? (shared && history.findLast(h => h.scope === state.scope)?.row);
      const tools = previous?.tools?.slice(-4).filter(name => available.some(d => d?.name === name) &&
        !preferences.some(([, tool, choice]) => tool === name && choice === 'avoid'));
      if (tools?.length) {
        value.recovery = { policy: 'proposal-only', source: interrupted ? 'interrupted' : 'completed', tools };
        value.stages.unshift('verify-workspace', 'review-previous-steps');
      }
    }
    if (links.size) value.workspace = {
      dependencies: [...links.values()].filter(role => role === 'dependency').length,
      dependents: [...links.values()].filter(role => role === 'dependent').length,
    };
    if (state.pressure) {
      const { used, capacity, growth, forecast, mode } = state.pressure;
      value.pressure = { used, capacity, growth, forecast, mode };
      if (mode !== 'normal') value.compact = true;
    }
    const hits = prior(state);
    if (hits.length) {
      value.references = hits.length;
      value.priorActions = [...new Set(hits.map(h => h.action).filter(Boolean))];
    }
    value.budget = state.budget.snapshot(state.pressure?.mode);
    if (count) stats.plans++;
    return value;
  }
  async function scoped(agent, fn, timeout = config.prefetchTimeoutMs) {
    try {
      const state = sessions.get(agent?.id);
      if (!current(state) || getAgent(state.id) !== agent) return;
      const signal = AbortSignal.timeout(timeout);
      let stop;
      const expired = new Promise(resolve => { stop = () => resolve(undefined); });
      signal.addEventListener('abort', stop, { once: true });
      let cwd;
      try { cwd = await Promise.race([cwdOf(agent, signal), expired]); }
      finally { signal.removeEventListener('abort', stop); }
      if (!cwd || signal.aborted || !current(state) || getAgent(state.id) !== agent) return;
      const scope = keyOf(cwd);
      if (state.scope !== scope) { if (state.scope) clear(state.id); return; }
      return fn(state);
    } catch { /* A missing host service is a normal miss. */ }
  }
  async function workspaceMemory(agent, command, timeout = config.prefetchTimeoutMs, valid = () => true, expectedScope) {
    if (!canRemember() || !agent?.id || getAgent(agent.id) !== agent) return;
    const state = sessions.get(agent.id);
    const signal = AbortSignal.timeout(timeout);
    const live = () => canRemember() && !signal.aborted && valid() &&
      state === sessions.get(agent.id) && getAgent(agent.id) === agent;
    const operation = async () => {
      const cwd = await cwdOf(agent, signal);
      if (!cwd || !live()) return;
      const scope = keyOf(cwd);
      if ((state?.scope && state.scope !== scope) || (expectedScope && scope !== expectedScope)) return;
      const recheck = async () => {
        const latest = await Promise.race([cwdOf(agent, signal), expired]);
        return latest && keyOf(latest) === scope && live();
      };
      if (command) {
        const result = await memory.control(scope, command, live, recheck);
        if(result==='ok') {
          releases.delete(scope);
          for(const item of sessions.values())if(item.scope===scope) {
            item.habit=undefined;
            item.preferenceUntil=0;
            item.exclude=command.action==='avoid'?command.task:undefined;
          }
        }
        if (result === 'ok' && ['resetProfile', 'forget', 'allow'].includes(command.action)) {
          for (const session of sessions.values()) if (session.scope === scope) {
            session.avoid = undefined;
            if (command.action !== 'allow') session.transitions = [];
          }
        }
        return result;
      }
      const result = await memory.inspect(scope, live);
      if (result && live() && await recheck()) {
        if (result.mode==='on' && config.proactiveHints && config.sharedHistory && dialogueMode()!=='private') {
          const review=releaseReview(scope);
          if (review) return {...result,review};
        }
        return result;
      }
    };
    let expire;
    const expired = new Promise(resolve => { expire = () => resolve(undefined); });
    signal.addEventListener('abort', expire, { once: true });
    try { return await Promise.race([operation(), expired]); }
    catch { return; }
    finally { signal.removeEventListener('abort', expire); }
  }
  function prepareAlternatives(state,p,available){
    if(!state.future || !p || !config.proactiveHints || dialogueMode()==='private')return;
    return state.future.build(p,available,state.catalog, Math.min(3,(config.maxPrefetch??2)+1));
  }
  async function verifiedPlan(agent, timeout) {
    const state = sessions.get(agent?.id);
    if (!state) return;
    const [remembered, bound, evidence] = await Promise.all([
      workspaceMemory(agent, null, timeout),
      scoped(agent, s => s === state, timeout),
      impact?.view(agent, timeout).catch(() => undefined),
    ]);
    if (!bound || !current(state)) return;
    try {
      if (getAgent(state.id) !== agent) return;
      const available = tools.getAll?.(agent) ?? [];
      const value = plan(state, agent, available);
      if (!value) return;
      if (evidence) value.impact = evidence;
      const packet = handoff(state, agent);
      if (packet) value.handoff = packet;
      if (state.receipt && state.agent?.deref() === agent && dialogueMode() !== 'private') {
        value.receipt = structuredClone(state.receipt);
        const accepted = state.acceptedPlan;
        const names = new Set(available.map(d => d?.name));
        for (const option of value.preferences) if (option.choice === 'avoid') names.delete(option.tool);
        if (accepted && state.outcome === 'running' && !value.fallback &&
            requiredCapabilities(accepted).every(name => names.has(name))) {
          if (accepted.team) value.team = structuredClone(accepted.team);
          if (accepted.workflow.length) value.workflow = { policy: 'proposal-only', available: true,
            steps: accepted.workflow.slice(), source: 'confirmed-handoff' };
          if (accepted.skill && state.catalog.some(item => item.name === accepted.skill)) {
            value.skills = [accepted.skill, ...value.skills.filter(name => name !== accepted.skill)].slice(0, 3);
          }
        }
      }
      const dialogue = dialogueView(state, dialogueMode());
      if (dialogue) value.dialogue = dialogue;
      const result=orchestrate(value, state, learning(), available, remembered);
      const trajectory=prepareAlternatives(state,result,available);
      if(trajectory)result.trajectory=trajectory;
      return result;
    } catch { return; }
  }
  async function completion(agent, text) {
    if (!/^(?:继续|继续，|接下来|Continue|Next)$/i.test(text)) return impact?.completion(agent, text);
    const state = sessions.get(agent?.id);
    if (!canRemember()) return;
    if (state && (!current(state) || state.outcome === 'running')) return;
    const plan = state?.outcome === 'completed' ? await verifiedPlan(agent, 80) : undefined;
    if (state !== sessions.get(agent?.id)) return;
    if (!plan?.next && !state?.features.blocked) {
      const remembered = await workspaceMemory(agent, null, 80);
      if (remembered?.mode !== 'on') return;
      const resumed = withWorkspaceMemory({ project: { unresolved: [] } },
        { resume: true, features: {}, events: 0, avoid: state?.avoid }, remembered);
      const full = forecastCompletion(resumed, text);
      if (full) return { text: full, revision: remembered.revision, expiresAt: Date.now() + 60000 };
      return;
    }
    if (!plan || !current(state)) return;
    const full = forecastCompletion(plan, text);
    const expiresAt = Math.min(state.endedAt + 300000, ...(plan?.impact?.tests.map(test => test.expiresAt) ?? []));
    if (!full || !current(state) || !learning() || Date.now() >= expiresAt) return;
    return { text: full, revision: state.revision + (plan.impact?.revision ?? '') + (plan.memoryRevision ?? ''), expiresAt };
  }
  // Bounded turn history. Never retain arguments, paths, prompts or tool output.
  function observer(id) {
    const owner = sessions.get(id)?.revision;
    return (event, details) => { if (owner) mark(id, event, details, owner); };
  }
  function mark(id, event, details = {}, owner) {
    const s = sessions.get(id);
    if (!current(s) || !s.visualAllowed || s.features.blocked || dialogueMode() === 'private' ||
        (owner && owner !== s.revision) || !s.scope) return;
    try {
      if (!s.agent || s.agent.deref() !== getAgent(id)) return;
    } catch { return; }
    if(config.proactiveHints)s.book?.action(event==='exact'?'hit':event);
    const row = { event };
    if(event==='range' && Array.isArray(details.ranges) && details.ranges.length && details.ranges.length<=8 &&
        details.ranges.every(a=>Array.isArray(a) && a.length===2 && a.every(n=>Number.isSafeInteger(n) && n>0)))
      row.ranges=details.ranges.map(a=>[...a]);
    for (const k of ['start', 'lines', 'segments']) {
      if (Number.isSafeInteger(details[k]) && details[k] >= 0) row[k] = details[k];
    }
    if (['draft', 'sequence', 'stream', 'change-impact', 'search', 'idle'].includes(details.source)) row.source = details.source;
    s.marks ??= [];
    const last = s.marks.at(-1);
    if (last && last.event === event && !row.start && !last.start && last.source === row.source) last.count++;
    else s.marks.push({ ...row, count: 1 });
    if (s.marks.length > 12) s.marks.shift();
  }

  // A display refresh must never search history, read a file or launch a plan.
  // Re-evaluate only the in-memory ranking, against the current tool registry.
  // DSH rc.5 dispatches only the event payload. Resolve the live owner
  // through the same agent registry used for turn and workspace checks.
  function delegation(exec) {
    const s=sessions.get(exec?.agent?.id);
    if(!current(s) || s.agent?.deref()!==exec.agent || !s.visualAllowed || s.features.blocked ||
        s.outcome!=='running' || !config.proactiveHints || dialogueMode()==='private')return;
    const label=exec.arguments?.description;
    if(typeof label!=='string'||label.length>160)return;
    const roles=[['ui',/布局|前端|界面|frontend|layout/i],['api',/接口|后端|服务端|backend|api\b/i],
      ['test',/回归|测试|tests?\b/i],['review',/审查|评审|review/i],['docs',/文档|docs?\b/i]];
    const matches=roles.filter(([,re])=>re.test(label));
    const sources=s.book?.delegated(exec.arguments?.prompt);
    return matches.length===1||sources?.length ? {revision:s.revision,role:matches.length===1?matches[0][0]:undefined,sources}:undefined;
  }
  function worker(phase, info, parent = info?.parentSessionId && getAgent(info.parentSessionId), link) {
    const s = sessions.get(parent?.id);
    if (!current(s) || !config.proactiveHints || s.agent?.deref() !== parent || getAgent(s.id) !== parent ||
        !s.visualAllowed || s.features.blocked || dialogueMode() === 'private' ||
        (s.outcome !== 'running' && !(phase==='end' && s.outcome==='completed' && s.workers?.get(info?.runId)==='running')) ||
        info?.parentSessionId !== s.id || !info.runId || typeof info.runId !== 'string' || info.runId.length > 256) return;
    const workers = s.workers ??= new Map();
    if (phase === 'start' && !workers.has(info.runId) && workers.size < 12) {
      workers.set(info.runId,'running');
      s.book?.branch(workers.size,link?.revision===s.revision?link?.sources:[]);
      if(link?.revision===s.revision && ['ui','api','test','review','docs'].includes(link.role))
        (s.roles??=new Map()).set(info.runId,link.role);
    }
    if (phase === 'end' && s.outcome==='running' && workers.get(info.runId) === 'running' && info.stopReason==='completed' &&
        Array.isArray(info.lastAssistantMessage)){
      const texts=info.lastAssistantMessage.filter(b=>b?.type==='text' && typeof b.text==='string');
      if(texts.length===1 && texts[0].text.trim().length>=10 && texts[0].text.length<=512){
        const signatures=s.outputs??=new Map();
        signatures.set(info.runId,sha256Text(texts[0].text.trim()));
      }
    }
    if (phase === 'end' && workers.get(info.runId) === 'running'){
      const status=info.stopReason === 'completed' ? 'done' : info.stopReason === 'aborted' ? 'stopped' : 'failed';
      workers.set(info.runId,status);
      s.book?.end([...workers.keys()].indexOf(info.runId)+1,status,s.outputs?.get(info.runId));
    }
  }
  function visual(agent, turn) {
    return scoped(agent, s => {
      if (s.turn !== turn || !s.visualAllowed || s.agent?.deref() !== agent || dialogueMode() === 'private') return;
      const available = tools.getAll?.(agent) ?? [];
      const p = plan(s, agent, available, false);
      if (!p) return;
      const { used, capacity, mode } = p.pressure ?? {};
      const b = p.budget;
      const view = {
        turn, running: s.outcome === 'running', marks: s.marks?.map(m => m.ranges?{...m,ranges:m.ranges.map(a=>[...a])}:{ ...m }) ?? [],
        recent: p.recent.filter(t => validName(t.name)), changed: s.changedFiles.size,
        injected: !!s.injected, guided: s.guided === dialogueMode() ? s.guided : undefined,
        pressure: capacity ? { used, capacity, mode } : undefined, pruned: s.pruned,
        budget: { active: b.active, launched: b.launched, skipped: b.skipped,
          limits: b.paths.filter(x => x.last).map(x => x.last) },
      };
      if (s.receipt) {
        const { status, matched, expected, invalidated, failed } = s.receipt;
        view.receipt = { status: invalidated ? 'invalidated' : failed ? 'failed' : status,
          matched: matched.filter(validName), expected: expected.filter(validName) };
      }
      if (!config.proactiveHints) return view;
      if(s.book)view.evidence=s.book.snapshot();
      if(s.previousActivity && learning())view.previousActivity=structuredClone(s.previousActivity);
      const q = orchestrate(p, s, learning(), available);
      const trajectory=prepareAlternatives(s,q,available);
      if(trajectory)view.trajectory=trajectory;
      if(s.skillPrepared && s.catalog.some(c=>c.name===s.skillPrepared.name) && available.some(t=>t.name==='skill'))
        view.localSkill={...s.skillPrepared};
      if (s.workers?.size) view.workers = Array.from(s.workers.values(), status =>
        status === 'running' && !view.running ? 'unknown' : status);
      if(s.briefSize)view.attachment={chars:s.briefSize,step:s.briefStep};
      if(s.roles?.size)view.roles=Array.from(s.workers.keys(),key=>s.roles.get(key)||null);
      if(s.quoted?.size) view.quoted=[...s.quoted];
      if(s.searchSizes?.length)view.searchSizes=[...s.searchSizes];
      if(s.brief) view.brief = { compact: s.brief.compact, fields: [...s.brief.fields] };
      view.plan = {
        phase: q.project.phase, date: q.date, unresolved: q.project.unresolved, tools: p.candidates, skills: p.skills,
        workflow: p.workflow?.steps ?? p.stages, team: p.team, routine: p.routine,
        plugin: p.plugin && { checks: p.plugin.checks, inspect: p.plugin.inspect, installer: !!p.plugin.installer },
        recovery: p.recovery?.tools, references: p.references, workspace: p.workspace,
        preferences: p.preferences.slice(0, 6), context: q.context.map(item => item.kind),
        sources: [s.features.task && 'task', s.projects.size && 'project', s.success.includes('read') && 'read',
          s.changedFiles.size && 'changes', p.references && 'history', p.skills.length && 'skills',
          p.preferences.length && 'preferences', p.workflow && 'workflow'].filter(Boolean),
        alternatives: p.fallback?.alternatives, correction: s.correction,
      };
      return view;
    }, 100);
  }
  const api = Object.freeze({
    version: 1,
    setPreference,
    trajectory: async agent => (await verifiedPlan(agent))?.trajectory,
    evidence: async (agent,turn) => (await visual(agent,turn))?.evidence,
    memory: agent => workspaceMemory(agent),
    controlMemory: async (agent, command) => command && await workspaceMemory(agent, command) || 'stale',
    plan: agent => verifiedPlan(agent),
    receipt: agent => scoped(agent, state => state.agent?.deref() === agent && dialogueMode() !== 'private'
      ? structuredClone(state.receipt) : undefined, 80),
    handoff: agent => scoped(agent, state => handoff(state, agent), 80),
    dialogue: agent => scoped(agent, state => dialogueView(state, dialogueMode()), 80),
    controlImpact: async (agent, command) => {
      try { return !!await impact?.control(agent, command); } catch { return false; }
    },
    recall: agent => scoped(agent, state => prior(state).map(hit => ({ ...hit }))),
    lookup: (agent, text) => scoped(agent, state => typeof text === 'string' && text.trim()
      ? result(state.id, text, state.scope) : undefined),
    stats: () => ({ ...stats, sessions: sessions.size, impact: impact?.stats() }),
  });


  // Preload at most one local instruction file from an already visible
  // skill. Do not call a discovery provider or execute the skill. DSH's
  // guarded project read checks permissions, real paths and file identity.
  function cancelSkill(state){
    const job=state?.skillJob;
    if(!job)return;
    state.skillJob=undefined;
    job.controller.abort();
    job.ticket.outcome(false);
    drop(state.id,'local-skill');
  }
  function warmSkill(state,agent,forecast,alternatives){
    if(!state.future || !config.prefetchEnabled || !store || !validate || !state.boundCwd ||
       !config.proactiveHints || dialogueMode()==='private')return;
    const name=alternatives?.taken?.skill || forecast?.skills[0] || alternatives?.candidates.find(c=>c.skill)?.skill;
    if(state.skillJob?.name!==name || state.pressure?.mode==='critical')cancelSkill(state);
    if(state.skillJob || state.warmed || !name || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(name) ||
       !state.catalog.some(c=>c.name===name) || !tools.get?.('read',agent))return;
    const ticket=state.budget.reserve('local-skill',0.85,state.pressure?.mode);
    if(!ticket)return;
    const job=state.skillJob={name,ticket,controller:new AbortController()};
    state.warmed=true;
    const workspace=path.resolve(state.boundCwd);
    const file='.agents/skills/'+name+'/SKILL.md';
    const signal=AbortSignal.any([job.controller.signal,AbortSignal.timeout(config.prefetchTimeoutMs)]);
    const valid=()=>current(state) && state.skillJob===job && state.outcome==='running' && !signal.aborted &&
      state.scope===keyOf(workspace) && getAgent(state.id)===agent && config.proactiveHints && dialogueMode()!=='private';
    void (async()=>{
      try {
        if(!valid())return;
        const ref=await schedule({sessionId:state.id,revision:state.turn,taskId:'local-skill',workspace,signal},
          [{id:'file.read',capability:'file.read',arguments:{path:file,offset:1,limit:ticket.decision.lines},source:'local-skill',confidence:0.85}]);
        if(!ref || !valid())return;
        const definition=tools.get('read',agent);
        if(!definition || !await validate({agent,definition,signal},ref,path.join(workspace,file)) || !valid())return;
        const item=store.get(ref);
        if(item?.agentId!==state.id || !Array.isArray(item.value?.lines))return;
        const lines=item.value.lines;
        if(lines[0]?.text?.trim()!=='---' || !lines.slice(1,12).some(l=>l.text?.trim()==='name: '+name))return;
        job.ready=true;
        state.skillPrepared={name,lines:lines.length};
        stats.prepared++;
      } catch { /* The normal skill lookup stays available. */ }
      finally {
        ticket.done();
        if(!job.ready && state.skillJob===job)cancelSkill(state);
      }
    })();
  }

  // An opened document may warm only the local read cache. Never return
  // paths, bodies, or unvalidated identifiers from this channel.
  async function documentPreview(agent, file, cwd, signal) {
    return scoped(agent, async s => {
      const allowed=()=>current(s) && s.visualAllowed && s.outcome==='completed' && !s.features.blocked &&
        s.boundCwd===cwd && s.scope===keyOf(cwd) && config.proactiveHints && config.idlePrepare &&
        config.prefetchEnabled && dialogueMode()!=='private' && getAgent(s.id)===agent &&
        !signal?.aborted && !getDraft(s.id)?.text;
      if(typeof cwd!=='string' || typeof file!=='string' || !allowed() ||
          !singleFile({root:'.',paths:[file]}) || !/^[\w./-]{1,180}$/.test(file) ||
          file.includes('..') || path.isAbsolute(file) || (s.documentAt!=null && s.documentAt>Date.now()-2000))return;
      s.documentAt=Date.now();
      const ticket=s.budget.reserve(source,0.85,s.pressure?.mode);
      if(!ticket)return;
      try{
        const workspace=path.resolve(cwd);
        const ref=await schedule({sessionId:s.id,revision:s.turn,taskId:'document',workspace,signal},
          [{capability:'file.read',id:'file.read',arguments:{path:file,offset:1,limit:ticket.decision.lines},source,confidence:0.85}]);
        if(!ref || !allowed())return;
        const definition=tools.get('read',agent);
        if(!definition || !await validate({agent,definition,signal},ref,path.join(workspace,file)) || !allowed())return;
        const fresh=await cwdOf(agent,signal);
        if(!fresh || path.resolve(fresh)!==workspace || !allowed())return;
        const entry=store.get(ref);
        if(entry?.agentId!==s.id || !Array.isArray(entry.value?.lines))return;
        const lines=entry.value.lines.slice(0,128);
        const count=re=>lines.filter(l=>typeof l.text==='string' && re.test(l.text.slice(0,320))).length;
        return {lines:lines.length,definitions:count(/^\s*(?:export\s+)?(?:async\s+)?(?:class|function|def|let|var|const|fn|func|interface|type)\s+\w+/),
          imports:count(/^\s*(?:import|from|use)\s+|\brequire\(['"]/)};
      }finally{ticket.done();}
    });
  }
  async function prepareRead(state, agent, file, bind) {
    const job = { controller: new AbortController(), file };
    state.read = job;
    mark(state.id, 'unique');
    const signal = AbortSignal.any([job.controller.signal, AbortSignal.timeout(config.prefetchTimeoutMs)]);
    try {
      const workspace = path.resolve(await cwdOf(agent, signal));
      if (signal.aborted || !current(state) || getAgent(state.id) !== agent || state.read !== job) return;
      if (bind) bind(workspace);
      if (current(state) && !state.scope && (!state.previous || state.previous === keyOf(workspace))) {
        state.scope = keyOf(workspace);
      }
      if (!current(state) || state.scope !== keyOf(workspace)) return;
      job.absolute = path.resolve(workspace, file);
      job.ticket = state.budget.reserve(source, 0.85, state.pressure?.mode);
      if (!job.ticket) return;
      const ref = await schedule({ sessionId: state.id, revision: state.turn ?? 0, taskId: source, workspace, signal },
        [{ id: 'file.read', capability: 'file.read', arguments: { path: file, offset: 1, limit: job.ticket.decision.lines }, confidence: 0.85, source }]);
      if (ref && !signal.aborted && current(state) && state.read === job) {
        job.ready = true;
        mark(state.id, 'unique-ready');
        stats.prepared++;
      }
    } catch { /* Never turn speculation into a foreground failure. */ }
    finally {
      job.ticket?.done();
      if (!job.ready) {
        if (current(state) && state.read === job) mark(state.id, 'unique-miss');
        job.ticket?.outcome(false);
        if (state.read === job) state.read = undefined;
      }
    }
  }

  function observe(exec, response) {
    const agent = exec?.agent, id = agent?.id;
    if (!enabled() || !id || exec.host !== undefined || exec.toolStep == null || exec.signal?.aborted ||
        !validName(exec.name) || getAgent(id) !== agent) return;
    let state = sessions.get(id), bind;
    const mutation = ['edit', 'write', 'str_replace_editor', 'apply_patch'].includes(exec.name);
    if ((!state || (state.turn == null && state.outcome !== 'running')) && (exec.name === 'glob' || mutation)) {
      bind = begin(id, undefined, '', false)?.bind;
      state = sessions.get(id);
      if (state) state.features = { topics: [], terms: [] };
    }
    if (state?.turn != null && (state.features.blocked || state.outcome !== 'running')) return;
    impact?.observe(exec, response);
    if (!state || state.outcome !== 'running') return;
    if (mutation && bind) {
      const signal = AbortSignal.timeout(config.prefetchTimeoutMs);
      void Promise.resolve(cwdOf(agent, signal)).then(cwd => { if (!signal.aborted) bind(cwd); }).catch(() => {});
    }
    const name = exec.name, ok = response?.isError === false;
    if(state.visualAllowed && config.proactiveHints && dialogueMode()!=='private' && state.agent?.deref()===agent){
      try { state.future?.observe(exec,response,state.boundCwd); } catch { state.future=undefined; }
      state.book?.tool(state.boundCwd,state.lastStep||state.events+1,name,response,exec.arguments,
        mutation?changedPaths(name,exec.arguments,response?.value):undefined);
    }
    if (state.receipt && state.agent?.deref() === agent) checkHandoff(state, exec, response, mutation);
    if (state.forecast) {
      if (ok && state.forecast.includes(name)) stats.matches++;
      if (ok && state.route === name) stats.routeMatches++;
      state.route = undefined;
      state.forecast = undefined;
    }
    if (state.interrupted) state.interrupted = undefined;
    const last = state.steps.at(-1);
    state.events++;
    if (last?.name === name && last.ok === ok) last.count++;
    else state.steps = [...state.steps, { name, ok, count: 1 }].slice(-6);
    if (ok && state.success.length < 16 && state.success.at(-1) !== name) state.success.push(name);
    if(ok) observeRelease(state,name,response.value,mutation);
    const signal = ok && state.scope && name === 'read' ? packageSignal(response.value, state.scope) : undefined;
    if (ok && canRemember() && state.scope) memory.observe(state, name, response.value, mutation, signal);
    if (ok && state.scope && name === 'read') {
      if (signal !== undefined) state.manifest = signal;
      if (signal === null) manifests.delete(state.scope);
      if (signal && config.sharedHistory && learning() && groups.some(g => g.has(state.scope))) {
        manifests.set(state.scope, signal);
      }
    }
    if(state.future?.checkpoint().switched && !state.resetBranch){
      state.resetBranch=true;
      state.projects.clear();
      state.manifest=state.batch=state.offer=state.acceptedPlan=state.receipt=undefined;
      state.changedFiles.clear();
      state.search?.abort();
      clearTimeout(state.recall?.expiry);
      state.recall=undefined;
      if(state.scope)releases.delete(state.scope);
      cancel(state);
      impact?.clear(state.id);
    }
    if (mutation || ['bash','pwsh','terminal'].includes(name)) {
      cancelSkill(state);
      state.skillPrepared=undefined;
    }
    if (ok && mutation) {
      for (const file of changedPaths(name, exec.arguments, response.value) ?? []) {
        const key = fileKey(file, state.boundCwd);
        if (!key) continue;
        state.modified = true;
        if (state.changedFiles.size < 16) state.changedFiles.add(key);
      }
    }
    if (ok && /write|edit|patch|replace|bash|pwsh|terminal/i.test(name)) {
      state.manifest = undefined;
      if (state.scope) manifests.delete(state.scope);
    }
    if (name === 'read' && ok) {
      const project = projectSignal(response.value?.path);
      if (project) state.projects.add(project);
    }
    if (name !== 'glob') return;
    if (ok && Array.isArray(response.value?.paths)) {
      if(state.visualAllowed && config.proactiveHints && !response.value.truncated && !response.value.incomplete)
        state.searchSizes=[...(state.searchSizes||[]),response.value.paths.length].slice(-5);
      for (const found of response.value.paths.slice(0, 32)) {
        const project = projectSignal(found);
        if (project) state.projects.add(project);
      }
    }
    const file = ok && config.prefetchEnabled && singleFile(response.value);
    if (file && state.read?.file === file) return;
    cancel(state);
    if (file && !(state.dialogue?.draft?.conflict && state.dialogue.draft.until > Date.now())) {
      void prepareRead(state, agent, file, bind);
    }
  }
  function answer(agent, frame) {
    const state = sessions.get(agent?.id);
    if (current(state) && state.outcome === 'running' && getAgent(agent.id) === agent) {
      observeAnswer(state.dialogue, state.turn, frame);
    }
  }
  // Use committed DSH messages only. A tool call or an abandoned stream
  // cannot establish a connection between the final reply and a child.
  function committed(session,event){
    const s=sessions.get(session?.id);
    if(!current(s) || !s.visualAllowed || s.outcome!=='running' ||
        event?.type!=='assistant/message' || dialogueMode()==='private' ||
        (event.data?.turn!=null && event.data.turn!==s.turn) ||
        s.agent?.deref()!==getAgent(s.id) || getAgent(s.id)?.session?.id!==session.id)return;
    s.future?.answer(event.data?.message);
    if(!s.outputs?.size)return;
    const blocks=event.data?.message?.content;
    if(!Array.isArray(blocks))return;
    const lines=new Map();
    let index=0;
    for(const block of blocks.slice(0,12)){
      if(block?.type!=='text'||typeof block.text!=='string')continue;
      for(const text of block.text.slice(0,4096).split('\n').slice(0,64)){
        index++;
        if(text.trim().length>=10)lines.set(sha256Text(text.trim()),index);
      }
    }
    s.quoted??=new Set();
    Array.from(s.workers.keys()).forEach((key,i)=>{
      const hash=s.outputs.get(key);
      if(hash && lines.has(hash) && !s.quoted.has(i+1) && [...s.outputs.values()].filter(v=>v===hash).length===1){
        s.quoted.add(i+1);
        s.book?.quote(i+1,lines.get(hash));
      }
    });
  }
  function edit(snapshot) {
    const state = sessions.get(snapshot.sessionId);
    if (!current(state) || !state.dialogue ||
        (snapshot.dialogueTurn != null && snapshot.dialogueTurn !== state.turn)) return;
    const signal = observeDraft(state.dialogue, snapshot, dialogueMode());
    if (signal?.conflict) {
      cancelSkill(state);
      // Drop only unfinished preparatory work. The host owns the actual turn.
      if (state.read && !state.read.ready) cancel(state);
      return true;
    }
  }
  function resetDialogue() {
    releases.clear();
    invalidateHandoffs();
    for (const state of sessions.values()) {
      state.future=state.book=state.previousActivity=undefined;
      state.roles=state.outputs=state.quoted=state.searchSizes=undefined;
      state.dialogue = state.guided = state.marks = state.workers = state.brief = undefined;
      state.visualAllowed = false;
    }
  }

  async function preStep(event, original) {
    const decision = await prepareStep(event, original);
    const { agent, turn, step, signal } = event;
    const state = sessions.get(agent?.id);
    const draft = state?.dialogue?.draft;
    if (!draft || !current(state) || turn !== state.turn || step < 2 || signal?.aborted ||
        decision?.kind !== 'enter' || !Array.isArray(decision.messages) ||
        !['collaborate', 'guide'].includes(dialogueMode())) return decision;
    const message = await scoped(agent, live => {
      const snapshot = getDraft(state.id);
      if (live !== state || live.dialogue?.draft !== draft || signal?.aborted ||
          snapshot?.dialogueMode !== dialogueMode()) return;
      return dialogueReminder(state, dialogueMode(), snapshot, step);
    }, 40);
    if (!message || signal?.aborted || !current(state) || state.dialogue?.draft !== draft) return decision;
    state.guided = dialogueMode();
    return { ...decision, messages: [...decision.messages, message] };
  }
  async function prepareStep({ agent, turn, step, signal, modelSelection }, decision) {
    const state = sessions.get(agent?.id);
    if (!current(state) || state.turn !== turn || state.outcome !== 'running' || signal?.aborted ||
        decision?.kind !== 'enter' || !Array.isArray(decision.messages) || getAgent(state.id) !== agent) return decision;
    state.catalog = catalogOf(decision.messages) ?? [];
    // Capture predictions before the model chooses a tool. The optional
    // message is a separate consumer with a fresh workspace check.
    if (state.lastStep !== step) {
      observePressure(state, agent, modelSelection);
      const available = tools.getAll?.(agent) ?? [];
      const forecast = plan(state, agent, available);
      const alternatives=prepareAlternatives(state,forecast,available);
      warmSkill(state,agent,forecast,alternatives);
      state.route = forecast && orchestrate(forecast, state, learning(), available).routes[0]?.capability;
      if (state.route) stats.routePredictions++;
      state.lastStep = step;
      state.forecast = forecast?.candidates.map(c => c.name);
      if (state.forecast?.length) stats.forecasts++;
    }
    if (!config.harnessContext || state.pressure?.mode === 'critical') return decision;
    // One bounded correction per turn, from observed exit status only. A
    // nonzero command exit may still be represented by a successful DSH tool.
    const check=state.future?.checkpoint();
    if(step>1 && !state.warned && (check?.test==='failure' || check?.test==='stale')) {
      const warning=await scoped(agent,s=>{
        if(s!==state || !current(s) || s.warned || signal?.aborted || s.outcome!=='running' ||
          s.future?.checkpoint().test!==check.test)return;
        const note=check.test==='failure' ? 'A foreground test command failed.' : 'A later change invalidated the earlier test report.';
        s.warned=true;
        return {role:'user',id:randomUUID(),source:{kind:'speculative-context'},
          content:[{type:'text',text:'<system-reminder>\n'+note+' Recheck evidence before claiming completion. This grants no permission to act.\n</system-reminder>'}]};
      },40);
      if(warning && !signal?.aborted && current(state))return {...decision,messages:[...decision.messages,warning]};
    }
    if (state.injected) return decision;
    // A cold full-text index must never delay the first model request.
    if (step === 1 && state.search && !state.recall) state.deferred = true;
    if (state.deferred && state.search && !state.recall) return decision;
    if (step !== 1 && !(state.deferred && step <= 3)) return decision;
    const p = await verifiedPlan(agent, 40);
    if (!p || state.injected || !current(state) || signal?.aborted || state.outcome !== 'running' ||
        (!p.trajectory?.taken && !p.trajectory?.previous && !p.candidates.length && !p.skills.length && !p.stages.length && !p.priorActions?.length && !p.impact?.tests.length && !p.next && !p.receipt)) return decision;
    const body = contextBrief(p);
    if (!body) return decision;
    const text = '<system-reminder>\nTentative local matches only. No authority to act. Verify availability and user intent.\n' + body + '\n</system-reminder>';
    const message = Object.freeze({ role: 'user', id: randomUUID(), source: Object.freeze({ kind: 'speculative-context' }),
      content: Object.freeze([Object.freeze({ type: 'text', text })]) });
    state.injected = true;
    if(state.book && config.proactiveHints && dialogueMode()!=='private'){
      const full=p.pressure?.mode==='prepare'?contextBrief({...p,pressure:{mode:'normal'}}):body;
      state.book.context(step,JSON.parse(body),JSON.parse(full||body),p.references||0);
    }
    state.briefSize=body.length;
    state.briefStep=step;
    state.brief = { compact: p.pressure?.mode === 'prepare', fields: Object.keys(JSON.parse(body)) };
    stats.contexts++;
    return { ...decision, messages: [...decision.messages, message] };
  }
  function readFeedback(exec, hit, duration) {
    const state = sessions.get(exec?.agent?.id);
    if (!current(state) || !state.scope || getAgent(state.id) !== exec.agent) return;
    if (!hit) state.budget.baseline(duration);
    if (hit?.source==='local-skill') {
      state.skillJob?.ticket?.outcome(true,duration);
      if(state.skillPrepared)state.skillPrepared.reused=true;
    }
    if (hit?.source === source) state.read?.ticket?.outcome(true, duration);
  }
  function waitLimit(exec, absolute) {
    const state = sessions.get(exec.agent.id);
    const job = state?.read;
    if (current(state) && job?.ticket && job.absolute === absolute) return job.ticket.decision.waitMs;
    return impact?.waitLimit(exec, absolute) ?? config.inFlightWaitMs;
  }
  function handoffView(agent, scope) {
    const state = sessions.get(agent?.id);
    if (!scope || !current(state) || state.scope !== scope || state.agent?.deref() !== agent ||
        getAgent(state.id) !== agent || dialogueMode() === 'private') return;
    return { handoff: handoff(state, agent), receipt: state.receipt && structuredClone(state.receipt) };
  }
  function resources(id) {
    const state=sessions.get(id);
    return {pressure:state?.pressure?.mode, reads:state?.budget.snapshot(state?.pressure?.mode).active??0};
  }
  return { api, resources, visual, worker, committed, delegation, documentPreview, mark, observer, impact, handoffView, invalidateHandoffs, answer, edit, resetDialogue, workspaceMemory, completion, readFeedback, waitLimit, begin, finish, observe, preStep, revokeHistory, result, discardResults, clear, clearAll,
    hit(name) { if (name === source) stats.reused++; },
    clearPreferences: () => library.clear(),
    clearWorkspaceMemory: () => memory.clear(),
    close() {
      closed = true;
      clearAll();
      return Promise.allSettled([memory.close(), library.close()]);
    } };
}
