import path from 'node:path';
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
  readonly arguments: Readonly<Record<string, unknown>>;
  readonly dependsOn: readonly string[];
  readonly relatedIntentIds: readonly string[];
  readonly resourceKey?: string;
  readonly pathHint?: string;
  readonly expectedBytes: number;
  readonly estimatedDurationMs: number;
  readonly priority: number;
  readonly cancellable: boolean;
  status: 'pending' | 'preparing' | 'ready' | 'failed' | 'cancelled' | 'expired';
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
  status: 'pending' | 'preparing' | 'partial' | 'ready' | 'cancelled' | 'expired' | 'failed';
}

const FILE_EXT = /\.(js|mjs|cjs|ts|tsx|jsx|json|md|markdown|txt|csv|tsv|yml|yaml|py|java|go|rs|toml|xml|html|css|pdf)$/i;
const norm = (value: string): string => value.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\.\//, '').toLowerCase();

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

/**
 * Converts predicted user needs into concrete read-only evidence requirements
 * and preparation tasks. Shared resources compile to one task used by several
 * intents. Prepared evidence is tracked as references only; it is never
 * injected into model context and never bypasses the formal reuse validation.
 */
export class IntentPreparationEngine {
  #now: () => number;
  #pool: EvidencePool;
  #plans = new Map<string, PreparationPlan>();
  #tasks = new Map<string, PreparationTask>();
  #maxPlansPerSession: number;
  #counters = { plans: 0, tasks: 0, sharedTasks: 0, completed: 0, evidence: 0, metadata: 0, expired: 0, cancelled: 0 };

  constructor({ now = () => Date.now(), pool, maxPlansPerSession = 3, maxEvidence = 512 }: { now?: () => number; pool?: EvidencePool; maxPlansPerSession?: number; maxEvidence?: number } = {}) {
    this.#now = now;
    this.#pool = pool ?? new EvidencePool({ now, maxEntries: maxEvidence });
    this.#maxPlansPerSession = Number.isInteger(maxPlansPerSession) && maxPlansPerSession > 0 ? maxPlansPerSession : 3;
  }

  #expire(): void {
    const now = this.#now();
    for (const plan of this.#plans.values()) {
      if (plan.expiresAt <= now && !['ready', 'expired', 'cancelled'].includes(plan.status)) {
        plan.status = 'expired'; this.#counters.expired += 1;
        for (const task of plan.tasks) if (task.status === 'pending' || task.status === 'preparing') task.status = 'expired';
      }
    }
    for (const task of this.#tasks.values()) if (task.status === 'pending' && task.estimatedDurationMs > 0 && planExpired(this.#tasks, task)) task.status = 'expired';
  }

  #refresh(plan: PreparationPlan): void {
    const now = this.#now();
    if (plan.expiresAt <= now && !['ready', 'cancelled'].includes(plan.status)) { plan.status = 'expired'; return; }
    let allReady = true;
    let anyPreparing = false;
    let anyFailed = false;
    let anyReady = false;
    for (const requirement of plan.requirements) {
      let ready = 0;
      if (requirement.type === 'conversation-reference') { ready = requirement.existingEvidenceIds.length > 0 ? 1 : 0; }
      else {
        const evidence = this.#pool.find(plan.sessionId, requirement.target);
        requirement.existingEvidenceIds = [...new Set([...requirement.existingEvidenceIds.filter((id) => id.startsWith('memory:')), ...evidence.map((item) => item.id)])];
        const related = plan.tasks.filter((task) => task.resourceKey === requirement.target);
        if (related.length === 0) ready = requirement.existingEvidenceIds.length > 0 ? 1 : 0;
        else {
          const readyCount = related.filter((task) => task.status === 'ready').length;
          ready = Math.min(1, (readyCount + (requirement.existingEvidenceIds.length > 0 ? 1 : 0)) / related.length);
        }
      }
      requirement.coverage = ready;
      if (ready < 1) allReady = false;
      if (ready > 0) anyReady = true;
    }
    for (const task of plan.tasks) { if (task.status === 'preparing') anyPreparing = true; if (task.status === 'failed' || task.status === 'expired') anyFailed = true; if (task.status === 'ready') anyReady = true; }
    if (plan.tasks.length > 0 && plan.tasks.every((task) => task.status === 'cancelled')) plan.status = 'cancelled';
    else plan.status = allReady ? 'ready' : anyPreparing ? 'preparing' : anyFailed && !anyReady ? 'failed' : anyReady ? 'partial' : 'pending';
  }

  plan(input: { sessionId: string; workspaceId?: string; revision?: number; snapshot: any; predictions: readonly any[]; taskBudget?: number }): { plans: PreparationPlan[]; tasks: PreparationTask[]; sharedCount: number } {
    this.#expire();
    const { sessionId, snapshot, predictions } = input;
    if (typeof sessionId !== 'string' || !sessionId || !snapshot || !Array.isArray(predictions) || predictions.length === 0) return { plans: [], tasks: [], sharedCount: 0 };
    for (const old of this.#plans.values()) if (old.sessionId === sessionId && ['pending', 'preparing', 'partial'].includes(old.status)) { old.status = 'cancelled'; this.#counters.cancelled += 1; for (const task of old.tasks) if (task.status === 'pending' || task.status === 'preparing') task.status = 'cancelled'; }
    const now = this.#now();
    const budget = Number.isInteger(input.taskBudget) && input.taskBudget! > 0 ? Math.min(8, input.taskBudget!) : 2;
    const plans: PreparationPlan[] = [];
    const selected: PreparationTask[] = [];
    const entities = Array.isArray(snapshot.mentionedEntities) ? snapshot.mentionedEntities.filter((value: unknown): value is string => typeof value === 'string' && value.length > 0 && FILE_EXT.test(value)) : [];
    const topic = typeof snapshot.currentTopic === 'string' ? snapshot.currentTopic : 'general';
    const contextId = `memory:${sessionId}:goal`;
    for (const rawIntent of predictions.slice(0, this.#maxPlansPerSession)) {
      if (!rawIntent || typeof rawIntent.id !== 'string') continue;
      const intent = rawIntent as Record<string, any>;
      const intentId = intent.id as string;
      const type = typeof intent.type === 'string' ? intent.type : 'followup';
      const expiresAt = Math.min(typeof intent.expiresAt === 'number' ? intent.expiresAt : now + 30 * 60 * 1000, now + 30 * 60 * 1000);
      const requirements: EvidenceRequirement[] = [];
      const planTasks: PreparationTask[] = [];
      const fileTargets: string[] = [];
      if (['coding', 'docs', 'paper', 'data'].includes(topic) && entities.length > 0) {
        // Primary files named by the confirmed task are the only automatically scheduled resources.
        const unique = [...new Map(entities.map((value) => [norm(value), value])).values()].slice(0, Math.min(2, budget));
        for (const target of unique) fileTargets.push(target);
      } else if (topic === 'coding') {
        // Project structure/config is a small stable entry when no specific file was named.
        if (/structure|结构|configuration|配置|dependencies|依赖|project|项目/i.test(`${type} ${intent.description ?? ''}`)) fileTargets.push('package.json');
      }
      const createdTasks: PreparationTask[] = [];
      for (const rawTarget of fileTargets) {
        const resourceKey = norm(rawTarget);
        const existing = this.#tasks.get(this.#taskId(sessionId, resourceKey));
        const task: PreparationTask = existing && (existing.status === 'ready' || existing.status === 'pending') ? existing : {
          id: this.#taskId(sessionId, resourceKey), capability: 'file.read', arguments: { path: rawTarget }, dependsOn: [], relatedIntentIds: [], resourceKey, pathHint: resourceKey,
          expectedBytes: resourceKey === 'package.json' ? 8192 : 65536, estimatedDurationMs: 25, priority: 4, cancellable: true, status: 'pending',
        };
        const list = task.relatedIntentIds as string[];
        if (!list.includes(intentId)) list.push(intentId);
        this.#tasks.set(task.id, task);
        if (!createdTasks.includes(task)) createdTasks.push(task);
        const reqId = `${intentId}:file:${resourceKey}`;
        const requirementType = topic === 'paper' && /\.(md|txt|pdf)$/.test(resourceKey) ? 'document-index-or-sections' : topic === 'data' && /\.(csv|tsv)$/.test(resourceKey) ? 'structured-metadata' : topic === 'docs' ? 'document-index' : 'file';
        requirements.push({ id: reqId, type: requirementType, target: resourceKey, required: true, freshnessMs: 10 * 60 * 1000, possibleTools: ['read'], existingEvidenceIds: this.#pool.find(sessionId, resourceKey, 'file').map((item) => item.id), coverage: 0 });
      }
      if (requirements.length === 0) {
        requirements.push({ id: `${intentId}:context`, type: 'conversation-reference', target: 'confirmed-session-context', required: true, freshnessMs: 30 * 60 * 1000, possibleTools: [], existingEvidenceIds: [contextId], coverage: 1 });
      }
      // Utility: U = P * expected saved latency - verification cost - contention estimate (all ms).
      const probability = Math.max(0.05, Math.min(0.95, Number(intent.confidence) || 0.5));
      for (const task of createdTasks) {
        const share = task.relatedIntentIds.length;
        const net = probability * 40 - 4 - Math.min(12, 3 * share);
        task.utility = Number((net * (1 + 0.15 * (share - 1))).toFixed(2));
        if (share > 1) this.#counters.sharedTasks += 0;
      }
      const plan: PreparationPlan = { id: `plan-${sessionId}-${now}-${plans.length}`, intentId, sessionId, workspaceId: typeof input.workspaceId === 'string' ? input.workspaceId : '', revision: Number.isInteger(input.revision) ? Number(input.revision!) : 0, goal: String(intent.description ?? ''), requirements, tasks: createdTasks, estimatedCost: createdTasks.length * 5, expectedBenefit: Math.round(probability * 40 * Math.max(1, createdTasks.length)), expiresAt, status: 'pending' };
      plans.push(plan);
    }
    // Rank tasks once across plans: shared tasks get a utility bonus and are scheduled only once.
    const uniqueTasks = [...new Map(plans.flatMap((plan) => plan.tasks).map((task) => [task.id, task])).values()];
    const shared = uniqueTasks.filter((task) => task.relatedIntentIds.length > 1).length;
    this.#counters.sharedTasks = Math.max(this.#counters.sharedTasks, shared);
    uniqueTasks.sort((a, b) => (b.utility ?? 0) - (a.utility ?? 0) || a.id.localeCompare(b.id));
    for (const task of uniqueTasks.slice(0, budget)) { if (task.status === 'pending') selected.push(task); }
    for (const plan of plans) { this.#refresh(plan); this.#plans.set(plan.id, plan); this.#counters.plans += 1; }
    this.#counters.tasks += selected.length;
    // Bound stored plan history per session.
    const own = [...this.#plans.values()].filter((plan) => plan.sessionId === sessionId);
    while (own.length > 32) { const oldest = own.shift(); if (oldest) this.#plans.delete(oldest.id); }
    return { plans, tasks: selected, sharedCount: shared };
  }

  #taskId(sessionId: string, resourceKey: string): string { return `prep:${sessionId}:${resourceKey}`; }

  markScheduled(taskIds: readonly string[]): void {
    for (const task of this.#tasks.values()) if (taskIds.includes(task.id) && task.status === 'pending') task.status = 'preparing';
    for (const plan of this.#plans.values()) if (plan.tasks.some((task) => taskIds.includes(task.id))) this.#refresh(plan);
  }

  cancelTask(taskId: string): boolean {
    const task = this.#tasks.get(taskId);
    if (!task || !['pending', 'preparing'].includes(task.status)) return false;
    task.status = 'cancelled';
    this.#counters.cancelled += 1;
    for (const plan of this.#plans.values()) if (plan.tasks.some((item) => item.id === taskId)) this.#refresh(plan);
    return true;
  }

  /** Called when a bounded prefetch actually stored evidence. Matches resource hint against the returned absolute path. */
  onEvidenceStored(sessionId: string, absolutePath: string, resultRef = 'stored', now = this.#now(), result: any = null): number {
    const normalized = norm(absolutePath);
    let changed = 0;
    for (const task of this.#tasks.values()) {
      if (task.status !== 'preparing' || !task.pathHint || !task.id.startsWith(`prep:${sessionId}:`)) continue;
      if (normalized.endsWith(task.pathHint) || normalized === task.pathHint) {
        task.status = 'ready';
        changed += 1;
        const metadata = result ? extractEvidenceMetadata(task.pathHint!, result) : null;
        if (metadata) this.#counters.metadata += 1;
        const evidence: EvidenceItem = { id: `ev:${sessionId}:${task.pathHint}:${now}`, kind: 'file', sessionId, workspaceId: this.#plans.get([...this.#plans.values()].find((p) => p.sessionId === sessionId)?.id ?? '')?.workspaceId ?? '', resourceKey: task.pathHint!, version: resultRef, sourceTaskIds: [task.id], relatedIntentIds: [...task.relatedIntentIds], createdAt: now, expiresAt: now + 10 * 60 * 1000, resultRef, complete: true, ...(metadata ? { metadata } : {}) };
        this.#pool.add(evidence);
        this.#counters.completed += 1; this.#counters.evidence += 1;
      }
    }
    for (const plan of this.#plans.values()) if (plan.sessionId === sessionId) this.#refresh(plan);
    return changed;
  }

  cancelSession(sessionId: string): void {
    for (const plan of this.#plans.values()) if (plan.sessionId === sessionId && !['ready', 'cancelled'].includes(plan.status)) { plan.status = 'cancelled'; for (const task of plan.tasks) if (task.status === 'pending' || task.status === 'preparing') task.status = 'cancelled'; this.#counters.cancelled += 1; }
    for (const [id, task] of this.#tasks) if (task.id.startsWith(`prep:${sessionId}:`) && (task.status === 'pending' || task.status === 'preparing')) this.#tasks.set(id, { ...task, status: 'cancelled' });
    this.#pool.clearSession(sessionId);
  }

  clearSession(sessionId: string): void {
    for (const [id, plan] of this.#plans) if (plan.sessionId === sessionId) this.#plans.delete(id);
    for (const [id, task] of this.#tasks) if (task.id.startsWith(`prep:${sessionId}:`)) this.#tasks.delete(id);
    this.#pool.clearSession(sessionId);
  }

  plans(sessionId: string, now = this.#now()): PreparationPlan[] {
    this.#expire();
    return [...this.#plans.values()].filter((plan) => plan.sessionId === sessionId && plan.expiresAt > now).map((plan) => ({ ...plan, requirements: plan.requirements.map((req) => ({ ...req, existingEvidenceIds: [...req.existingEvidenceIds], possibleTools: [...req.possibleTools] })), tasks: plan.tasks.map((task) => ({ ...task, relatedIntentIds: [...task.relatedIntentIds], dependsOn: [...task.dependsOn] })) }));
  }

  evidenceStats() { return this.#pool.stats(); }
  findEvidence(sessionId: string, resourceKey: string, kind?: EvidenceItem['kind']): EvidenceItem[] { return this.#pool.find(sessionId, norm(resourceKey), kind); }
  stats(now = this.#now()) {
    this.#expire();
    const statusCounts: Record<string, number> = {};
    let activePlans = 0;
    for (const plan of this.#plans.values()) {
      if (plan.expiresAt <= now) continue;
      activePlans += 1;
      statusCounts[plan.status] = (statusCounts[plan.status] ?? 0) + 1;
    }
    return { ...this.#counters, activePlans, statusCounts, evidence: this.#pool.stats() };
  }
}

function planExpired(_tasks: Map<string, PreparationTask>, _task: PreparationTask): boolean { return false; }
