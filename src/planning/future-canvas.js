import { randomUUID } from 'node:crypto';

// The canvas owns user choices, never file contents, permissions or evidence.
// Every live status is projected from the current generation of the planner.
const unique = items => [...new Set(items)];
const active = branch => !branch.archived;
const MAX_BRANCHES = 10;
const TTL = 30 * 60_000;

// A rejected suggestion is not an adoption, even when quoted verbatim.
export function matchesDirection(text, label) {
  if (!label) return false;
  const at = text.indexOf(label);
  return at >= 0 && !/(?:不(?:要|用|必|想)|别|取消|跳过|不要再|do not|don't|skip)\s*[「“"]?$/i.test(text.slice(0, at));
}

function scenario(text, goal) {
  const noServer = /(?:不用|不使用|不依赖|没有|去掉|无|without |no )\s*(?:服务器|server)/i;
  const server = /(?:使用|需要|必须|依赖|保留|部署|use |require )\s*(?:服务器|server)/i;
  const local = noServer.test(text);
  const remote = !local && server.test(text);
  const conflict = local && !noServer.test(goal) && server.test(goal) || remote && noServer.test(goal);
  const impact = local ? 'local' : remote ? 'server'
    : /离线|断网|offline|无网络/i.test(text) ? 'offline'
    : /预算|成本|费用|budget|cost/i.test(text) ? 'budget' : 'review';
  return { impact, conflicts: conflict ? ['server'] : [] };
}

// Free text is a local control language. Fail closed for compound or ambiguous
// instructions. Selection is supplied by the issuing tab, never another tab.
function parse(text, selected, branches) {
  const input = text.trim().replace(/[。！!]+$/, '');
  const live = branches.filter(active);
  if (/^(?:如果|假如|假设|要是|what if )\s*\S+/i.test(input)) return { action: 'simulate', label: input };
  if (/^(直接给我最终方案|折叠|final plan)$/i.test(input)) return { action: 'fold' };
  if (/^(展开|expand)$/i.test(input)) return { action: 'expand' };
  if (/^(把这两个(?:方案|方向)结合起来|合并|merge)$/i.test(input)) return { action: 'merge', ids: selected.length ? selected : live.map(b => b.id) };
  if (/^(回到刚才那个方向|恢复|restore)$/i.test(input)) {
    const past = branches.filter(b => b.archived);
    return { action: 'restore', ids: selected.length ? selected : past.map(b => b.id) };
  }
  const action = /^(这个方向先保留|保留|锁定|keep|lock)$/i.test(input) ? 'lock'
    : /^(这个不用准备|这个方向不用考虑|取消|取消准备|cancel)$/i.test(input) ? 'cancel'
    : /^(优先|先做这个|prioritize)$/i.test(input) ? 'prioritize' : null;
  if (action) return { action, ids: selected.length ? selected : live.map(b => b.id) };
  const named = /^(保留|锁定|取消|优先|先研究|先做|keep |cancel |prioritize )(.+)$/i.exec(input);
  if (!named) return {};
  const topic = named[2].trim();
  const matches = live.filter(b => b.label.includes(topic));
  const verb = /取消|cancel/i.test(named[1]) ? 'cancel' : /锁定|保留|keep/i.test(named[1]) ? 'lock' : 'prioritize';
  if (!matches.length && /^先研究/.test(input) && topic.length >= 2 && !/[，。、或和]/.test(topic)) {
    return { action: 'focus', label: '研究' + topic };
  }
  return { action: verb, ids: matches.map(b => b.id) };
}

function materialize(state, plans) {
  const resources = new Map();
  const branches = state.branches.map(branch => {
    const { types, score, ...node } = branch;
    const related = plans.filter(p => types.some(type => state.intents.get(type) === p.intentId));
    const tasks = unique(related.flatMap(p => p.tasks.map(t => t.id)));
    for (const plan of related) for (const task of plan.tasks) {
      if (!resources.has(task.id)) resources.set(task.id, {
        id: task.id, target: task.resourceKey, capability: task.capability,
        dependsOn: task.dependsOn, status: task.status, owners: [],
      });
      const resource = resources.get(task.id);
      if (active(branch) && !resource.owners.includes(node.id)) resource.owners.push(node.id);
    }
    const statuses = related.map(p => p.status);
    const status = node.archived ? 'archived' : node.impact || node.hypothetical ? 'simulation'
      : !types.length || related.length !== types.length ? 'unverified'
      : !tasks.length && related.every(p => p.requirements.every(r => r.type === 'conversation-reference')) ? 'context'
      : statuses.every(s => s === 'ready') ? 'ready'
      : statuses.find(s => s !== 'ready') || 'unverified';
    const benefit = Math.max(0, ...related.map(p => p.expectedBenefit || 0));
    return { ...node, tasks, status, relevance: score >= .65 ? 'near' : score >= .55 ? 'mid' : 'far',
      value: benefit > 0 ? 'positive' : 'unknown' };
  });
  const materials = [...resources.values()].filter(r => r.owners.length);
  for (const node of branches) {
    node.shared = materials.some(r => r.owners.length > 1 && r.owners.includes(node.id));
    const branch = state.branches.find(b => b.id === node.id);
    node.pull = node.id === state.priority ? 'priority' : node.locked ? 'locked'
      : node.shared ? 'shared' : branch.score >= 0.65 ? 'likely' : 'alternative';
  }
  return { branches, materials };
}

// Only host claims advance the timeline. Keep counters with the owning canvas
// generation so late tool completions cannot be attributed to the next goal.
export function turnPolicy(current, replay, { learning, balanced, budget }) {
  const rows = replay.map(row => row.activity).filter(Boolean);
  const samples = [current, ...rows].filter(a =>
    a?.outcome === 'completed' && a.afterPreparation && !a.failed).slice(0, 3);
  const reduced = learning && balanced && budget > 1 && samples.length === 3 &&
    samples.every(a => !a.preparedHits);
  const quiet = learning && balanced &&
    rows.slice(0, 3).filter(a => a.dismissed || a.resultDismissed).length >= 2;
  return { quiet, reduced, budget: reduced ? 1 : budget, samples: samples.length };
}

function activity(previous) {
  return {
    outcome: 'running', afterPreparation: !!previous?.idleReads,
    idleReads: 0, adjustments: 0, exact: 0, range: 0, native: 0, failed: 0,
    preparedHits: 0, elapsedMs: null, displayed: false, dismissed: false, inserted: false,
  };
}

export class FutureCanvas {
  #sessions = new Map();
  #limit;
  #sequence = 0;
  constructor(limit = 32) { this.#limit = limit; }
  clear(id) { this.#sessions.delete(id); }
  clearAll() { this.#sessions.clear(); }
  resetPolicy() {
    for (const state of this.#sessions.values()) {
      for (const row of [state, ...state.replay]) {
        if (!row.activity) continue;
        row.activity.dismissed = row.activity.displayed = row.activity.inserted = false;
        row.activity.afterPreparation = false;
        delete row.activity.followUp;
        delete row.activity.resultDismissed;
      }
    }
  }
  #get(id) {
    const state = this.#sessions.get(id);
    if (state && Date.now() >= state.expires) { this.clear(id); return; }
    return state;
  }
  generation(id) { return this.#get(id)?.turn; }
  token(id) { return this.#get(id)?.revision; }
  workspace(id) { return this.#get(id)?.workspace; }

  // "Use in draft" prefixes the selected direction with the original goal.
  // Keep that context in the transcript, but never learn from it a second time.
  choiceText(id, text) {
    const state = this.#get(id);
    if (!state) return text;
    const goals = [state.goal, ...state.branches.map(b => b.origin).filter(Boolean)];
    const prefix = goals.filter(g => text.startsWith(g + '\n')).sort((a, b) => b.length - a.length)[0];
    return prefix ? text.slice(prefix.length + 1) : text;
  }

  confirm(id, snapshot, predictions, plans, learnedId, actual = snapshot.currentGoal, hostTurn) {
    const old = this.#get(id);
    const goal = snapshot.currentGoal;
    const replay = old?.replay ?? [];
    if (old) {
      const previous = materialize(old, plans).branches;
      const choice = this.choiceText(id, actual);
      const hit = previous.filter(b => matchesDirection(choice, b.label)).sort((a, b) => b.label.length - a.label.length)[0];
      replay.unshift({ goal: old.goal, activity: old.activity && { ...old.activity,
          outcome: old.activity.outcome === 'running' ? 'unknown' : old.activity.outcome }, actual: actual.slice(0, 240),
        suggestions: previous.map((b, i) => ({ label: b.label, status: b.status,
          learned: hit === b && !!learnedId && old.branches[i].types.some(type => old.intents.get(type) === learnedId),
          outcome: hit === b ? 'hit' : hit || b.archived || b.impact ? 'unused' : 'changed' })) });
      replay.length = Math.min(8, replay.length);
    }
    const branches = predictions.map(p => ({
      id: 'b' + ++this.#sequence, label: p.description, types: [p.type], score: p.confidence,
      locked: false, archived: false, sources: [], conflicts: [],
    }));
    // Preserve directions across turns, never carry their old evidence into a new goal.
    const past = old ? old.branches.filter(b => b.locked) : [];
    const prior = old?.branches.find(b => b.id === old.priority) ?? old?.branches.find(active);
    if (prior && !past.includes(prior)) past.push(prior);
    for (const b of past.slice(0, 4)) branches.push({ ...b, types: [], sources: [], archived: true, origin: b.origin ?? old.goal });
    this.clear(id);
    this.#sessions.set(id, { goal, questions: snapshot.unresolvedQuestions.slice(-3), branches, replay,
      hostTurn, activity: Number.isInteger(hostTurn) ? activity(old?.activity) : undefined,
      intents: new Map(), detached: new Map(), turn: ++this.#sequence, workspace: old?.workspace, revision: randomUUID(), expires: Date.now() + TTL, folded: false });
    if (this.#sessions.size > this.#limit) this.clear(this.#sessions.keys().next().value);
  }

  // A server lookup is not a display or a copy. Acknowledge the actual
  // editor event against the same result and draft, once per path.
  resultFeedback(id, ready, key, event) {
    if (!ready || ready.key !== key) return false;
    const s = this.#get(id);
    if (s?.activity?.outcome !== 'completed' || s.hostTurn !== ready.turn) return false;
    if (event === 'result-dismissed') {
      s.activity.resultDismissed = true;
      return true;
    }
    if (event === 'result-shown') {
      if (ready.automatic) {
        s.activity.resultOffered = true;
        return true;
      }
      s.activity.resultLeadMs ??= Math.max(0, Date.now() - ready.readyAt);
      s.shown ??= new Set();
      s.shown.add(key);
      s.activity.resultViews = s.shown.size;
      return true;
    }
    if (event !== 'result-copied') return false;
    s.activity.resultCopied = true;
    return true;
  }

  activity(id) { return this.#get(id)?.activity; }

  bindWorkspace(id, generation, workspace) {
    const s = this.#get(id);
    if (!s || generation !== s.turn) return;
    if (s.workspace && s.workspace !== workspace) return false;
    s.workspace = workspace;
    return true;
  }

  // Only aggregate counters leave the session panel. No goal, draft, path or ID.
  stats() {
    const totals = { turns: 0, exact: 0, range: 0, native: 0, failed: 0, preparedHits: 0,
      elapsedMs: null, displayed: 0, inserted: 0, dismissed: 0 };
    for (const id of this.#sessions.keys()) {
      const s = this.#get(id);
      if (!s) continue;
      for (const { activity: a } of [s, ...s.replay]) {
        if (!a) continue;
        totals.turns++;
        for (const field of ['anticipated', 'resultOffered', 'resultViews', 'resultCopied', 'resultMatched', 'resultDismissed']) {
          if (a[field]) totals[field] = (totals[field] ?? 0) + Number(a[field]);
        }
        for (const field of ['exact', 'range', 'native', 'failed', 'preparedHits', 'displayed', 'inserted', 'dismissed']) {
          totals[field] += Number(a[field]);
        }
        if (a.elapsedMs !== null) totals.elapsedMs = (totals.elapsedMs ?? 0) + a.elapsedMs;
      }
    }
    return totals;
  }

  finish(id, turn, reason) {
    const state = this.#get(id);
    if (state?.hostTurn !== turn || state?.activity?.outcome !== 'running') return;
    state.activity.outcome = reason === 'completed' ? 'completed' : reason === 'aborted' ? 'aborted' : 'failed';
  }

  director(id, options, learnedType) {
    const s = this.#get(id);
    if (!s?.activity) return;
    const policy = turnPolicy(s.activity, s.replay, options);
    const chosen = s.branches.find(b => b.id === s.priority && active(b));
    const preferred = chosen && !chosen.sources.length ? s.intents.get(chosen.types[0]) : undefined;
    const learnedBranch = options.learning && learnedType
      ? s.branches.find(b => active(b) && !b.sources.length && b.types.includes(learnedType))?.id : undefined;
    return { ...policy, revision: s.revision, preferred, learnedBranch, canvasOnly: s.folded || (!!chosen && !preferred),
      manual: !!chosen || s.folded || s.branches.some(b => b.archived && !b.origin) };
  }

  markLearned(id, turn) {
    const state = this.#get(id);
    const hit = state?.replay[0]?.suggestions.find(item => item.outcome === 'hit');
    if (hit && state.turn === turn) hit.learned = true;
  }

  // Resolve by semantic type on each idle replan. Intent and task ids are
  // generation-specific. A merged branch counts as a consumer of both plans.
  ordered(id, predictions, forHints = false) {
    const state = this.#get(id);
    if (!state) return predictions;
    const live = state.branches.filter(b => active(b) && (!forHints || !b.sources.length));
    if (forHints && state.folded) return [];
    const first = live.find(b => b.id === state.priority);
    return predictions.filter(p => live.some(b => b.types.includes(p.type)))
      .sort((a, b) => Number(!!first?.types.includes(b.type)) - Number(!!first?.types.includes(a.type)));
  }

  bind(id, predictions, workspace) {
    const state = this.#get(id);
    if (!state) return;
    if (workspace && state.workspace && state.workspace !== workspace) { this.clear(id); return; }
    if (workspace) state.workspace = workspace;
    state.detached.clear();
    state.intents = new Map(predictions.map(p => [p.type, p.id]));
  }

  view(id, plans) {
    const state = this.#get(id);
    if (!state) return { sessionId: id, branches: [], materials: [], replay: [] };
    const { goal, revision, turn, questions, folded, replay, priority } = state;
    return { sessionId: id, goal, revision, turn, questions, folded, replay, priority, activity: state.activity, ...materialize(state, plans) };
  }

  control(id, payload, plans, cancel, restore) {
    const state = this.#get(id);
    if (!state || payload.revision !== state.revision) return 'stale';
    const { branches } = state;
    const selection = payload.ids ?? [];
    if (!Array.isArray(selection) || selection.length > 2 || unique(selection).length !== selection.length ||
        selection.some(key => !branches.some(b => b.id === key))) return 'clarify';
    if (payload.text !== undefined && (typeof payload.text !== 'string' || payload.text.length > 180)) return 'invalid';
    const command = payload.text !== undefined ? parse(payload.text, selection, branches)
      : { action: payload.action, ids: selection };
    const { action, ids = [], label } = command;
    const chosen = branches.filter(b => ids.includes(b.id));
    const [one, two] = chosen;
    if (action === 'fold' || action === 'expand') {
      state.folded = action === 'fold';
    } else if (action === 'merge' || action === 'simulate' || action === 'focus') {
      if (branches.length >= MAX_BRANCHES) return 'limit';
      if (action === 'merge' && (chosen.length !== 2 || !chosen.every(active))) return 'clarify';
      if (action !== 'merge' && !label) return 'invalid';
      const sources = action === 'merge' ? chosen : [];
      const conflicts = unique(sources.flatMap(b => b.conflicts));
      if (sources.some(b => b.impact === 'local') && sources.some(b => b.impact === 'server')) conflicts.push('server');
      const created = { id: 'b' + ++this.#sequence, label: label ?? (one.label + ' + ' + two.label).slice(0, 180),
        hypothetical: sources.some(b => b.impact || b.hypothetical),
        sources: sources.map(b => b.id), types: unique(sources.flatMap(b => b.types)),
        conflicts: unique(conflicts), archived: false, locked: false };
      if (action === 'simulate') Object.assign(created, scenario(label, state.goal));
      else state.priority = created.id;
      state.folded = false;
      branches.push(created);
    } else {
      if (!['lock', 'unlock', 'prioritize', 'cancel', 'restore'].includes(action)) return 'invalid';
      if (chosen.length !== 1 || one.archived !== (action === 'restore')) return 'clarify';
      if (action === 'lock' || action === 'unlock') {
        if (action === 'lock' && branches.filter(b => b.locked).length >= 4) return 'limit';
        one.locked = action === 'lock';
      }
      if (action === 'prioritize' || action === 'restore') {
        if (action === 'restore') {
          for (const type of one.types) {
            const intentId = state.intents.get(type);
            for (const taskId of state.detached.get(intentId) ?? []) restore(taskId, intentId);
            state.detached.delete(intentId);
          }
        }
        one.archived = false;
        state.priority = one.id;
      }
      if (action === 'cancel') {
        one.archived = true;
        state.folded = false;
        one.locked = false;
        if (state.priority === one.id) state.priority = undefined;
        for (const type of one.types) {
          if (branches.some(b => active(b) && b.types.includes(type))) continue;
          const plan = plans.find(p => p.intentId === state.intents.get(type));
          for (const task of plan?.tasks ?? []) {
            if (cancel(task.id, plan.intentId) !== 'shared') continue;
            const detached = state.detached.get(plan.intentId) ?? new Set();
            detached.add(task.id);
            state.detached.set(plan.intentId, detached);
          }
        }
      }
    }
    if (state.activity) state.activity.adjustments++;
    state.revision = randomUUID();
    return 'ok';
  }
}
