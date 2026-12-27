import path from 'node:path';
import { projectReadValue } from '../derive.js';
import { TaskGraph } from './task-graph.ts';
import { EvidencePool } from '../execution/evidence-pool.ts';
import type { EvidenceItem } from '../execution/evidence-pool.ts';

export interface EvidenceRequirement {
  readonly id: string;
  readonly type: string;
  readonly target: string;
  readonly required: boolean;
  readonly freshnessMs: number;
  readonly possibleTools: readonly string[];
  existingEvidenceIds: string[];
  coverage: number;
}

export interface PreparationTask {
  readonly id: string;
  readonly capability: string;
  arguments: Readonly<Record<string, unknown>>;
  readonly dependsOn: readonly string[];
  relatedIntentIds: string[];
  readonly resourceKey?: string;
  pathHint?: string;
  evidenceId?: string;
  readonly expectedBytes: number;
  readonly estimatedDurationMs: number;
  readonly priority: number;
  readonly cancellable: boolean;
  started?: boolean;
  status: 'pending' | 'preparing' | 'ready' | 'failed' | 'cancelled' | 'expired' | 'cancelling' | 'discovered';
  utility?: number;
}

export interface PreparationPlan {
  readonly id: string;
  readonly intentId: string;
  readonly sessionId: string;
  readonly workspaceId: string;
  readonly revision: number;
  readonly goal: string;
  requirements: EvidenceRequirement[];
  tasks: PreparationTask[];
  readonly estimatedCost: number;
  readonly expectedBenefit: number;
  readonly expiresAt: number;
  status: 'pending' | 'preparing' | 'partial' | 'ready' | 'cancelled' | 'expired' | 'failed' | 'cancelling' | 'skipped';
}

const FILE_EXT = /\.(js|mjs|cjs|ts|tsx|jsx|json|md|markdown|txt|csv|tsv|yml|yaml|py|java|go|rs|toml|xml|html|css|pdf)$/i;
const norm = (value: string): string => value.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\.\//, '');

/** Extract bounded structural metadata only; never store raw file text in the evidence pool. */
export function extractEvidenceMetadata(pathHint: string, result: any): Record<string, unknown> | null {
  const lines = Array.isArray(result?.value?.lines) ? result.value.lines : [];
  if (lines.length === 0) return null;
  const textLines = lines.map((line: any) => ({ number: Number.isInteger(line?.number) ? line.number : 0, text: typeof line?.text === 'string' ? line.text : '' }));
  const lower = pathHint.toLowerCase();
  if (/\.(md|markdown|txt)$/.test(lower)) {
    const headings = [];
    for (const line of textLines) {
      const match = /^(#{1,6})\s+(.+)$/.exec(line.text.trim());
      if (match) headings.push({ level: match[1].length, text: match[2].trim().slice(0, 80), line: line.number });
      if (headings.length >= 32) break;
    }
    if (/\.pdf$/.test(lower) || /\b(abstract|introduction|related work|method|experiment|results?|limitations?|conclusion)\b/i.test(textLines.map((l) => l.text).slice(0, 80).join(' '))) {
      const sections = [];
      const names = ['abstract', 'introduction', 'related work', 'method', 'experiment', 'results', 'limitations', 'conclusion'];
      for (const line of textLines) {
        const found = names.find((name) => new RegExp(`^\\s*(?:\\d+\\.?\\s*)?${name}\\b`, 'i').test(line.text));
        if (found && !sections.some((s) => s.name === found)) sections.push({ name: found, line: line.number });
        if (sections.length >= 8) break;
      }
      if (sections.length > 0) return { kind: 'paper-sections', sections, bounded: true };
    }
    return { kind: 'document-index', headings, headingCount: headings.length, bounded: true };
  }
  if (/\.(js|mjs|cjs|ts|tsx|jsx|py|java|go|rs)$/.test(lower)) {
    const symbols = [];
    for (const line of textLines) {
      const match = /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function|class|def|func)\s+([A-Za-z_$][\w$]*)/.exec(line.text);
      if (match && !symbols.some((s) => s.name === match[1])) symbols.push({ name: match[1], line: line.number });
      if (symbols.length >= 40) break;
    }
    return { kind: 'symbol-index', symbols, symbolCount: symbols.length, bounded: true };
  }
  if (/\.(csv|tsv)$/.test(lower)) {
    const separator = lower.endsWith('.tsv') ? '\t' : ',';
    const fields = textLines[0].text.split(separator).map((value) => value.trim().slice(0, 60)).filter(Boolean).slice(0, 40);
    return { kind: 'table-schema', fields, fieldCount: fields.length, bounded: true };
  }
  return null;
}


interface Generation {
  sessionId: string;
  workspace: string;
  revision: number;
  plans: PreparationPlan[];
  tasks: Map<string, PreparationTask>;
  controllers: Map<string, AbortController>;
  timer?: ReturnType<typeof setTimeout>;
}

interface Observations {
  samples?: number; waitMs?: number; checks?: number; verificationMs?: number;
  hitRate?: number; active?: number; queued?: number;
}

function strategy(file: string, topic: string) {
  if (/\.(csv|tsv)$/i.test(file)) return { type: 'structured-metadata', limit: 1 };
  if (/\.(md|markdown|txt|pdf)$/i.test(file)) return topic === 'paper'
    ? { type: 'document-index-or-sections', limit: 192 }
    : { type: 'document-index', limit: 96 };
  return { type: 'file', limit: 128 };
}

// Only one direct child of test/, with a literal stem and a known extension.
function selectTest(result: any, workspace: string, pattern: string): string | undefined {
  const value = result?.value;
  if (result?.isError !== false || value?.incomplete || value?.truncated ||
      !Array.isArray(value?.paths) || value.paths.length > 64 ||
      typeof value.root !== 'string' || path.resolve(workspace, value.root) !== workspace) return;
  const prefix = pattern.slice(0, -1);
  const matches = [];
  for (const file of value.paths) {
    if (typeof file !== 'string' || file.length > 512 || file.split(/[\\/]/).includes('..')) continue;
    const relative = path.isAbsolute(file) ? path.relative(workspace, file) : file;
    const key = norm(relative);
    if (key.startsWith(prefix) && /^(mjs|cjs|js|ts|tsx|jsx)$/.test(key.slice(prefix.length))) matches.push(key);
  }
  return matches.sort()[0];
}

export class IntentPreparationEngine {
  #now: () => number;
  #lookup: (id: number) => any;
  #pool: EvidencePool;
  #sessions = new Map<string, Generation>();
  #sequence = 0;
  #maxSessions: number;
  #maxPlans: number;
  #counters = { plans: 0, tasks: 0, sharedTasks: 0, completed: 0, metadata: 0, expired: 0, cancelled: 0 };

  constructor({ now = Date.now, lookup = (_id: number): any => undefined, pool, maxPlansPerSession = 3, maxSessions = 128, maxEvidence = 512 }:
    { now?: () => number; lookup?: (id: number) => any; pool?: EvidencePool; maxPlansPerSession?: number; maxSessions?: number; maxEvidence?: number } = {}) {
    this.#now = now;
    this.#lookup = lookup;
    this.#pool = pool ?? new EvidencePool({ now, maxEntries: maxEvidence });
    this.#maxSessions = Math.min(128, Math.max(1, Math.trunc(maxSessions) || 128));
    this.#maxPlans = Math.min(3, Math.max(1, Math.trunc(maxPlansPerSession) || 3));
  }

  #live(e: EvidenceItem) {
    const record = this.#lookup(Number(e.resultRef));
    return e.complete && record && record.version === e.version && record.stamp === e.stamp &&
      record.workspace === e.workspaceId && record.agentId === e.sessionId &&
      record.taskId === e.sourceTaskIds[0] && record.canonicalPath === path.resolve(e.workspaceId, e.resourceKey);
  }

  #refresh(g: Generation) {
    for (const t of g.tasks.values()) {
      if (t.status !== 'ready') continue;
      const e = this.#pool.get(t.evidenceId!);
      if (!e || !this.#live(e)) {
        if (e) this.#pool.remove(e.id);
        t.status = 'expired';
      }
    }
    for (const p of g.plans) {
      if (p.status === 'cancelled' || p.status === 'skipped') continue;
      for (const req of p.requirements) {
        if (req.type === 'conversation-reference') continue;
        const task = p.tasks.find(t => t.resourceKey === req.target && t.status === 'ready');
        req.existingEvidenceIds = task?.evidenceId ? [task.evidenceId] : [];
        req.coverage = req.existingEvidenceIds.length;
      }
      const has = (s: PreparationTask['status']) => p.tasks.some(t => t.status === s);
      p.status = p.requirements.every(r => r.coverage === 1) ? 'ready'
        : has('cancelling') ? 'cancelling' : has('preparing') ? 'preparing'
        : has('cancelled') ? 'cancelled' : has('expired') ? 'expired'
        : has('ready') ? 'partial' : has('failed') ? 'failed' : 'pending';
    }
  }

  #sweep() {
    const now = this.#now();
    for (const [id, g] of this.#sessions) {
      const expired = g.plans.filter(p => p.expiresAt <= now);
      if (expired.length) {
        this.#counters.expired += expired.length;
        for (const p of expired) p.status = 'expired';
        g.plans = g.plans.filter(p => p.expiresAt > now);
        if (!g.plans.length) { this.clearSession(id); continue; }
        for (const [key, t] of g.tasks) {
          t.relatedIntentIds = t.relatedIntentIds.filter(i => g.plans.some(p => p.intentId === i));
          if (!t.relatedIntentIds.length) {
            g.tasks.delete(key);
            g.controllers.get(key)?.abort();
            if (t.evidenceId) this.#pool.remove(t.evidenceId);
            t.status = 'expired';
          }
        }
        this.#arm(g);
      }
      this.#refresh(g);
    }
  }

  #arm(g: Generation) {
    clearTimeout(g.timer);
    const delay = Math.min(...g.plans.map(p => p.expiresAt)) - this.#now();
    g.timer = setTimeout(() => this.#sweep(), Math.max(1, delay));
    g.timer.unref?.();
  }

  async revalidate(sessionId: string, validate: (id: number, file: string) => Promise<boolean>) {
    this.#sweep();
    const g = this.#sessions.get(sessionId);
    if (!g) return;
    for (const task of g.tasks.values()) {
      const e = task.evidenceId && this.#pool.get(task.evidenceId);
      if (!e) continue;
      let valid = false;
      try { valid = await validate(Number(e.resultRef), path.resolve(g.workspace, e.resourceKey)); } catch { /* unavailable */ }
      if (this.#sessions.get(sessionId) !== g) return;
      if (!valid) this.#pool.remove(e.id);
    }
    this.#refresh(g);
  }

  plan(input: { sessionId: string; workspaceId?: string; revision?: number; snapshot: any; predictions: readonly any[]; taskBudget?: number; observations?: Observations }) {
    this.#sweep();
    const { sessionId, snapshot, predictions, revision = 0, observations: obs = {} } = input;
    const workspace = input.workspaceId && path.isAbsolute(input.workspaceId) ? path.resolve(input.workspaceId) : '';
    const previous = this.#sessions.get(sessionId);
    const retained = new Map<string, EvidenceItem>();
    if (previous?.workspace === workspace) {
      for (const t of previous.tasks.values()) {
        const e = t.evidenceId && this.#pool.get(t.evidenceId);
        if (e && t.status === 'ready') retained.set(e.resourceKey, e);
      }
    }
    this.clearSession(sessionId);
    const now = this.#now();
    const intents = predictions.filter(i => i?.id && (i.expiresAt ?? Infinity) > now).slice(0, this.#maxPlans);
    if (!sessionId || !snapshot || !intents.length) return { plans: [], tasks: [], sharedCount: 0 };
    if (this.#sessions.size >= this.#maxSessions) this.clearSession(this.#sessions.keys().next().value!);
    const g: Generation = { sessionId, workspace, revision, plans: [], tasks: new Map(), controllers: new Map() };
    this.#sessions.set(sessionId, g);
    const warm = (obs.samples ?? 0) >= 3;
    const budget = Math.max(0, Math.min(warm ? 4 : 2, Math.floor(input.taskBudget ?? 2)));
    const wait = warm ? obs.waitMs ?? 40 : 40;
    const check = (obs.checks ?? 0) > 0 ? obs.verificationMs ?? 4 : 4;
    const contention = (obs.active ?? 0) * 2 + (obs.queued ?? 0) * Math.max(5, wait);
    const topic = snapshot.currentTopic;
    const files = new Set<string>();
    if (['coding', 'docs', 'paper', 'data'].includes(topic)) {
      for (const raw of snapshot.mentionedEntities ?? []) {
        if (typeof raw !== 'string' || raw.length > 240 || !FILE_EXT.test(raw) || /(^[\\/]|[:*?"<>|\0])/.test(raw)) continue;
        const key = norm(raw);
        if (!key.split('/').some(part => !part || part === '..' || part === '.')) files.add(key);
        if (files.size === 4) break;
      }
    }
    const first = [...files][0];
    const stem = first && /^([\w-]+)\.(?:[cm]?js|tsx?|jsx)$/.exec(path.posix.basename(first))?.[1];
    const chain = files.size === 1 && stem && /测试|\btests?\b/i.test(snapshot.currentGoal ?? '') &&
      intents.some(i => i.type === 'inspect-tests') && !/不要测试|不看测试/.test(snapshot.currentGoal);
    const selected: PreparationTask[] = [];
    const create = (capability: string, args: Record<string, unknown>, resourceKey: string, utility: number, deps: string[] = []) => {
      const t: PreparationTask = {
        id: 'prep:' + (++this.#sequence), capability, arguments: args, resourceKey, dependsOn: deps,
        pathHint: args.path as string | undefined, relatedIntentIds: [], priority: 4, cancellable: true,
        expectedBytes: Number(args.limit ?? 8) * 512, estimatedDurationMs: wait, status: 'pending', utility,
      };
      g.tasks.set(t.id, t);
      const e = retained.get(resourceKey);
      if (e && e.range?.limit === args.limit && this.#pool.add(e)) {
        t.status = 'ready';
        t.evidenceId = e.id;
      } else selected.push(t);
      return t;
    };
    const shared = new Map<string, PreparationTask>();
    for (const intent of intents) {
      const probability = Math.max(0, Math.min(1, (intent.confidence ?? 0.5) * Math.min(1.25, 0.5 + (obs.hitRate ?? 0.5))));
      const discover = chain && intent.type === 'inspect-tests';
      const cost = check + contention + (discover ? check + 2 : 0);
      const utility = probability * wait - cost;
      const tasks: PreparationTask[] = [];
      const requirements: EvidenceRequirement[] = [];
      const targets = discover ? ['test/' + stem + '.test.*'] : [...files];
      for (const target of targets) {
        const { type, limit } = strategy(target, topic);
        requirements.push({ id: intent.id + ':' + target, type: discover ? 'test-index' : type, target,
          required: true, freshnessMs: 600000, possibleTools: discover ? ['glob', 'read'] : ['read'], existingEvidenceIds: [], coverage: 0 });
        // Reserve the complete dependency pair or skip it. A direct source read
        // cannot substitute for discovering the requested tests.
        if (!workspace || !(utility > 0) || (chain && !discover)) continue;
        if (discover) {
          if (selected.length + 2 > budget) continue;
          const glob = create('file.glob', { pattern: target }, target, utility);
          tasks.push(glob, create('file.read', { offset: 1, limit }, target, utility, [glob.id]));
        } else {
          let t = shared.get(target);
          if (!t && (selected.length < budget || retained.get(target)?.range?.limit === limit)) {
            t = create('file.read', { path: target, offset: 1, limit }, target, utility);
            shared.set(target, t);
          }
          if (t) { t.utility = Math.max(utility, t.utility!); tasks.push(t); }
        }
      }
      for (const t of tasks) t.relatedIntentIds.push(intent.id);
      if (!requirements.length) requirements.push({ id: intent.id + ':context', type: 'conversation-reference',
        target: 'confirmed-session-context', required: true, freshnessMs: 900000, possibleTools: [],
        existingEvidenceIds: ['memory:' + sessionId + ':goal'], coverage: 1 });
      const count = tasks.filter(t => t.capability === 'file.read' && t.status === 'pending').length;
      g.plans.push({ id: 'plan-' + (++this.#sequence), sessionId, workspaceId: workspace, revision,
        intentId: intent.id, goal: intent.description ?? '', tasks, requirements, estimatedCost: cost * count,
        expectedBenefit: utility * count, expiresAt: Math.min(now + 900000, intent.expiresAt ?? Infinity),
        status: targets.length && !tasks.length ? 'skipped' : 'pending' });
    }
    this.#arm(g);
    this.#refresh(g);
    const sharedCount = [...g.tasks.values()].filter(t => t.relatedIntentIds.length > 1).length;
    this.#counters.sharedTasks += sharedCount;
    this.#counters.plans += g.plans.length;
    this.#counters.tasks += selected.length;
    return { plans: g.plans, tasks: selected, sharedCount };
  }

  onEvidenceStored(sessionId: string, taskId: string, resultRef: number): number {
    this.#sweep();
    const g = this.#sessions.get(sessionId);
    const t = g?.tasks.get(taskId);
    if (!g || !t?.pathHint || t.status !== 'preparing' || !Number.isSafeInteger(resultRef)) return 0;
    const entry = this.#lookup(resultRef);
    const absolute = path.resolve(g.workspace, t.pathHint);
    const limit = Number(t.arguments.limit);
    const now = this.#now();
    if (!entry || entry.tool !== 'read' || entry.agentId !== sessionId || entry.workspace !== g.workspace ||
        entry.taskId !== taskId || !entry.version || !entry.stamp || entry.canonicalPath !== absolute ||
        entry.value?.path !== absolute || !Number.isFinite(entry.expiresAt) || entry.expiresAt <= now) return 0;
    const value = projectReadValue(entry.value, { file_path: absolute, offset: 1, limit });
    if (!value?.lines.length) return 0;
    const metadata = extractEvidenceMetadata(t.pathHint, { value });
    const id = 'ev:' + taskId;
    if (!this.#pool.add({ id, sessionId, workspaceId: g.workspace, resourceKey: t.pathHint, kind: 'file',
      resultRef: String(resultRef), version: entry.version, stamp: entry.stamp, complete: true,
      sourceTaskIds: [taskId], relatedIntentIds: t.relatedIntentIds, createdAt: now,
      expiresAt: Math.min(entry.expiresAt, now + 600000), range: { offset: 1, limit, lines: value.lines.length },
      ...(metadata ? { metadata } : {}) })) return 0;
    t.evidenceId = id;
    t.status = 'ready';
    this.#counters.completed++;
    if (metadata) this.#counters.metadata++;
    this.#refresh(g);
    return 1;
  }

  async execute(sessionId: string, tasks: PreparationTask[], signal: AbortSignal,
    run: (task: PreparationTask, signal: AbortSignal) => Promise<any>) {
    const g = this.#sessions.get(sessionId);
    if (!g || !tasks.length || tasks.some(t => g.tasks.get(t.id) !== t || t.status !== 'pending')) return;
    const graph = new TaskGraph(g.revision);
    for (const t of tasks) graph.addTask({ id: t.id, toolName: t.capability === 'file.glob' ? 'glob' : 'read',
      args: t.arguments, dependencies: t.dependsOn, branchIds: t.relatedIntentIds, confidence: 1, estimatedCost: 1 });
    const cancel = () => {
      if (this.#sessions.get(sessionId) === g) for (const t of tasks) this.#stop(g, t);
      this.#refresh(g);
    };
    if (signal.aborted) return cancel();
    signal.addEventListener('abort', cancel, { once: true });
    try {
      let remaining = tasks.length;
      while (remaining && this.#sessions.get(sessionId) === g && !signal.aborted) {
        this.#sweep();
        const nodes = graph.markReady({ currentRevision: g.revision, budgetRemainingCost: remaining });
        if (!nodes.length) break;
        remaining -= nodes.length;
        await Promise.all(nodes.map(async node => {
          const t = g.tasks.get(node.id);
          if (!t || t.status !== 'pending' || !t.relatedIntentIds.length) return;
          const controller = new AbortController();
          g.controllers.set(t.id, controller);
          t.status = 'preparing';
          graph.transition(t.id, 'running');
          this.#refresh(g);
          let ok = false;
          try {
            const result = await run(t, controller.signal);
            this.#sweep();
            if (controller.signal.aborted || this.#sessions.get(sessionId) !== g) return;
            if (node.toolName === 'glob') {
              const file = selectTest(result, g.workspace, String(t.arguments.pattern));
              const child = tasks.find(r => r.dependsOn.includes(t.id));
              if (file && child?.status === 'pending') {
                child.arguments = { ...child.arguments, path: file };
                child.pathHint = file;
                t.status = 'discovered';
                ok = true;
              }
            } else ok = this.onEvidenceStored(sessionId, t.id, result) === 1;
          } catch { /* tool unavailable or rejected */ }
          finally {
            g.controllers.delete(t.id);
            graph.transition(t.id, ok ? 'done' : 'failed');
            if (!ok && g.tasks.has(t.id)) t.status = controller.signal.aborted ? 'cancelled' : 'failed';
            this.#refresh(g);
          }
        }));
      }
      for (const t of tasks) if (t.status === 'pending') t.status = 'failed';
      this.#refresh(g);
    } finally { signal.removeEventListener('abort', cancel); }
  }

  #stop(g: Generation, t: PreparationTask) {
    if (t.status !== 'pending' && t.status !== 'preparing') return;
    const controller = g.controllers.get(t.id);
    t.status = controller ? 'cancelling' : 'cancelled';
    controller?.abort();
    this.#counters.cancelled++;
  }

  // Rejoin only the original shared task in its live generation. Never
  // restart an aborted read or turn a path match into verified evidence.
  restoreShared(sessionId: string, intentId: string, taskId: string) {
    this.#sweep();
    const g = this.#sessions.get(sessionId);
    const plan = g?.plans.find(p => p.intentId === intentId);
    const task = g?.tasks.get(taskId);
    if (!g || !plan || !task || !task.relatedIntentIds.length || task.relatedIntentIds.includes(intentId)
        || !['pending', 'preparing', 'ready'].includes(task.status) || task.dependsOn.length
        || task.capability !== 'file.read' || !plan.requirements.some(r => r.target === task.resourceKey)) return false;
    task.relatedIntentIds.push(intentId);
    plan.tasks.push(task);
    plan.status = 'pending';
    this.#refresh(g);
    return true;
  }

  requestCancel(sessionId: string, taskId: string, intentId?: string) {
    this.#sweep();
    const g = this.#sessions.get(sessionId);
    const t = g?.tasks.get(taskId);
    if (!g || !t || (intentId !== undefined && !t.relatedIntentIds.includes(intentId))) return 'unknown';
    if (t.status === 'cancelling') return 'requested';
    if (t.status === 'cancelled') return 'stopped';
    if (t.status !== 'pending' && t.status !== 'preparing') return 'inactive';
    if (t.relatedIntentIds.length > 1) {
      if (intentId) {
        t.relatedIntentIds = t.relatedIntentIds.filter(i => i !== intentId);
        const p = g.plans.find(p => p.intentId === intentId)!;
        p.tasks = p.tasks.filter(r => r !== t);
        if (!p.tasks.length) p.status = 'cancelled';
      }
      return 'shared';
    }
    this.#stop(g, t);
    for (const other of g.tasks.values()) {
      if (other.dependsOn.includes(t.id) || t.dependsOn.includes(other.id)) this.#stop(g, other);
    }
    this.#refresh(g);
    return g.controllers.has(t.id) ? 'requested' : 'stopped';
  }

  markScheduled(ids: readonly string[]) {
    this.#sweep();
    for (const g of this.#sessions.values()) {
      for (const t of g.tasks.values()) if (ids.includes(t.id) && t.status === 'pending') t.status = 'preparing';
      this.#refresh(g);
    }
  }

  cancelTask(id: string) {
    for (const g of this.#sessions.values()) {
      const t = g.tasks.get(id);
      if (!t || !['pending', 'preparing'].includes(t.status)) continue;
      const status = this.requestCancel(g.sessionId, id);
      return status === 'requested' || status === 'stopped';
    }
    return false;
  }

  cancelSession(id: string) { this.clearSession(id); }
  clearSession(id: string) {
    const g = this.#sessions.get(id);
    if (g) {
      this.#sessions.delete(id);
      clearTimeout(g.timer);
      for (const t of g.tasks.values()) this.#stop(g, t);
      g.tasks.clear();
      g.controllers.clear();
      g.plans.length = 0;
    }
    this.#pool.clearSession(id);
  }
  clearAll() { for (const id of this.#sessions.keys()) this.clearSession(id); }

  // Count each still-live record once, including those shared by several plans.
  visualEvidence(id: string) {
    this.#sweep();
    const g = this.#sessions.get(id);
    const out = [];
    if (g) for (const t of g.tasks.values()) {
      const e = t.evidenceId && this.#pool.get(t.evidenceId);
      if (!e || t.status !== 'ready' || !this.#live(e) ||
          !g.plans.some(p => p.expiresAt > this.#now() && p.tasks.includes(t))) continue;
      const meta = e.metadata;
      const size = meta?.symbolCount ?? meta?.headingCount ?? meta?.fieldCount ??
        (Array.isArray(meta?.sections) ? meta.sections.length : undefined);
      out.push({ kind: meta?.kind, size, lines: e.range?.lines, owners: t.relatedIntentIds.length });
      if (out.length === 8) break;
    }
    return out;
  }

  readyReferences(id: string): number[] {
    const g = this.#sessions.get(id);
    if (!g) return [];
    const refs = [];
    for (const t of g.tasks.values()) {
      const e = t.status === 'ready' && t.evidenceId && this.#pool.get(t.evidenceId);
      if (e && this.#live(e) && g.plans.some(p => p.expiresAt > this.#now() && p.tasks.includes(t))) {
        refs.push(Number(e.resultRef));
      }
    }
    return refs;
  }

  plans(id: string) {
    this.#sweep();
    return structuredClone(this.#sessions.get(id)?.plans ?? []);
  }
  evidenceStats() { this.#sweep(); return this.#pool.stats(); }
  findEvidence(id: string, key: string, kind?: EvidenceItem['kind']) {
    this.#sweep();
    return this.#pool.find(id, norm(key), kind);
  }
  stats() {
    this.#sweep();
    const statusCounts: Record<string, number> = {};
    let activePlans = 0, activeTasks = 0;
    for (const g of this.#sessions.values()) {
      activePlans += g.plans.length;
      activeTasks += g.tasks.size;
      for (const p of g.plans) statusCounts[p.status] = (statusCounts[p.status] ?? 0) + 1;
    }
    return { ...this.#counters, activePlans, activeTasks, sessions: this.#sessions.size, statusCounts, evidence: this.#pool.stats() };
  }
}
