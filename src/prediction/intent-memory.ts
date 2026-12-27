export interface PredictedIntent {
  readonly id: string;
  readonly type: string;
  readonly description: string;
  readonly confidence: number;
  readonly source: string[];
  readonly requiredEvidence: string[];
  readonly possibleTools: string[];
  readonly estimatedCost: number;
  readonly estimatedBenefit: number;
  readonly expiresAt: number;
}

export interface IntentMemory {
  readonly sessionId: string;
  currentGoal: string;
  currentTopic: string;
  completedTasks: string[];
  pendingTasks: string[];
  unresolvedQuestions: string[];
  mentionedEntities: string[];
  userConstraints: string[];
  recentCorrections: string[];
  evidenceRefs: string[];
  predictedIntents: PredictedIntent[];
  updatedAt: number;
}

interface DomainRule {
  readonly topic: string;
  readonly pattern: RegExp;
  readonly next: readonly { type: string; description: string; requiredEvidence: readonly string[]; possibleTools: readonly string[]; confidence: number }[];
}

// A document can be a step in an ongoing task. Offer distinct outcomes
// without reading the document or guessing what the participants said.
function documentSteps(text: string): DomainRule['next'] | undefined {
  const zh = /[\u3400-\u9fff]/.test(text);
  const interview = /用户访谈|用户反馈|访谈记录|客户反馈|用户调研|(?:user|customer) (?:feedback|interviews?)/i.test(text);
  const meeting = /会议纪要|会议记录|会后跟进|meeting (?:minutes|notes)/i.test(text);
  if (!interview && !meeting) return;
  const steps = interview ? [
    ['prioritize-feedback', '按用户影响和改动成本排出优先级', 'Prioritize changes by user impact and effort'],
    ['trace-feedback', '找出支持每项改进的访谈原话', 'Find feedback quotes that support each change'],
    ['test-feedback', '为下一轮访谈拟三个验证问题', 'Draft three questions for the next interview'],
  ] : [
    ['follow-up', '列出待办、负责人和截止时间，缺失项标为待确认', 'List action items, owners and deadlines. Flag missing details'],
    ['open-questions', '区分已定事项和仍需讨论的问题', 'Separate decisions from open questions'],
    ['meeting-draft', '起草一封会后跟进邮件', 'Draft a follow-up email'],
  ];
  return steps.filter(([, cn, en]) => !text.includes(zh ? cn : en))
    .map(([type, cn, en], i) => ({ type, description: zh ? cn : en,
      confidence: [0.7, 0.64, 0.55][i], requiredEvidence: ['doc-evidence'], possibleTools: ['read'] }));
}

const DOMAIN_RULES: readonly DomainRule[] = [
  { topic: 'coding', pattern: /(代码|编程|函数|bug|报错|测试|重构|实现|接口|仓库|提交|git|文件|项目|src\/)/i, next: [
    { type: 'inspect-tests', description: '检查相关测试与验收方式', requiredEvidence: ['test-index'], possibleTools: ['glob', 'grep'], confidence: 0.72 },
    { type: 'propose-fix', description: '整理修改或修复方案', requiredEvidence: ['file-evidence'], possibleTools: ['read'], confidence: 0.68 },
    { type: 'inspect-related-files', description: '查看相关文件与调用关系', requiredEvidence: ['file-index'], possibleTools: ['read', 'grep'], confidence: 0.64 },
  ] },
  { topic: 'learning', pattern: /(学习|理解|原理|知识|概念|解释|为什么|怎么理解|教我)/, next: [
    { type: 'examples', description: '给出更具体的例子', requiredEvidence: [], possibleTools: [], confidence: 0.7 },
    { type: 'exercise', description: '提供练习题检验理解', requiredEvidence: [], possibleTools: [], confidence: 0.62 },
    { type: 'deeper-principle', description: '继续解释原理与常见误区', requiredEvidence: [], possibleTools: [], confidence: 0.6 },
  ] },
  { topic: 'docs', pattern: /(文档|说明|readme|总结|阅读|文章|资料|要点|报告)/i, next: [
    { type: 'summarize', description: '总结要点', requiredEvidence: ['doc-evidence'], possibleTools: ['read'], confidence: 0.7 },
    { type: 'key-points', description: '提取重点与关键结论', requiredEvidence: ['doc-evidence'], possibleTools: ['read'], confidence: 0.64 },
    { type: 'table', description: '整理成对比表格', requiredEvidence: ['doc-evidence'], possibleTools: ['read'], confidence: 0.55 },
  ] },
  { topic: 'paper', pattern: /(论文|研究|文献|实验|方法|局限|ablation|related work)/i, next: [
    { type: 'limitations', description: '梳理局限与适用边界', requiredEvidence: ['paper-evidence'], possibleTools: ['read'], confidence: 0.72 },
    { type: 'related-work', description: '整理相关研究脉络', requiredEvidence: ['paper-evidence'], possibleTools: ['read'], confidence: 0.64 },
    { type: 'application-plan', description: '推导到实际应用方案', requiredEvidence: ['paper-evidence'], possibleTools: ['read'], confidence: 0.6 },
  ] },
  { topic: 'fiction', pattern: /(小说|故事|人物|情节|续写|桥段|章节|角色|对话)/, next: [
    { type: 'continue-writing', description: '续写下一段', requiredEvidence: ['story-context'], possibleTools: [], confidence: 0.72 },
    { type: 'character-deep-dive', description: '分析人物动机与变化', requiredEvidence: ['story-context'], possibleTools: [], confidence: 0.63 },
    { type: 'revise-draft', description: '修改润色已有段落', requiredEvidence: ['story-context'], possibleTools: [], confidence: 0.58 },
  ] },
  { topic: 'data', pattern: /(数据|分析|图表|指标|转化|趋势|销售|异常|统计|报表)/, next: [
    { type: 'explain-anomaly', description: '分析异常或波动原因', requiredEvidence: ['data-evidence'], possibleTools: ['read'], confidence: 0.72 },
    { type: 'visualize', description: '生成图表或可视化建议', requiredEvidence: ['data-evidence'], possibleTools: [], confidence: 0.63 },
    { type: 'business-action', description: '给出业务建议与下一步动作', requiredEvidence: ['data-evidence'], possibleTools: [], confidence: 0.6 },
  ] },
  { topic: 'product', pattern: /(产品|功能|需求|用户|竞品|设计|体验|方案|规划|路线图)/, next: [
    { type: 'feature-gaps', description: '补全功能缺口与优先级', requiredEvidence: ['product-context'], possibleTools: [], confidence: 0.68 },
    { type: 'competitor', description: '对比竞品或替代方案', requiredEvidence: [], possibleTools: [], confidence: 0.6 },
    { type: 'implementation-plan', description: '拆成可执行的实施方案', requiredEvidence: ['product-context'], possibleTools: [], confidence: 0.63 },
  ] },
  { topic: 'daily', pattern: /(对比|推荐|选择|哪个好|怎么办|建议|日常|旅行|购买|性价比)/, next: [
    { type: 'compare', description: '做更直接的对比', requiredEvidence: [], possibleTools: [], confidence: 0.66 },
    { type: 'recommend', description: '给出针对性推荐', requiredEvidence: [], possibleTools: [], confidence: 0.62 },
    { type: 'followup', description: '继续解释注意事项', requiredEvidence: [], possibleTools: [], confidence: 0.55 },
  ] },
  { topic: 'general', pattern: /./, next: [
    { type: 'followup', description: '继续展开当前话题', requiredEvidence: [], possibleTools: [], confidence: 0.5 },
    { type: 'summarize', description: '总结当前结论', requiredEvidence: [], possibleTools: [], confidence: 0.45 },
  ] },
];

function uniquePush(list: string[], value: string, max: number): void {
  const text = value.trim();
  if (text.length === 0) return;
  const existing = list.indexOf(text);
  if (existing >= 0) list.splice(existing, 1);
  list.push(text.slice(0, 180));
  while (list.length > max) list.shift();
}

function shortGoal(text: string, max = 32): string {
  const cleaned = text.trim().replace(/^帮我|^请|^麻烦|^可以/g, '').replace(/[。.!！?？]+$/g, '').replace(/\s+/g, ' ');
  return cleaned.length > max ? `${cleaned.slice(0, max)}…` : cleaned;
}

/** Dynamic, entity-aware suggestion wording. Falls back to the cold-start template only when no useful context exists. */
function contextualDescription(template: { type: string; description: string }, memory: IntentMemory): string {
  const goal = shortGoal(memory.currentGoal);
  if (!goal) return template.description;
  const files = memory.mentionedEntities.filter((value) => /\.[A-Za-z0-9]{1,8}$/.test(value));
  const base = (value: string): string => value.replace(/\\/g, '/').split('/').pop() || value;
  switch (template.type) {
    case 'continue-writing':
      if (/续写|继续创作|接着写|下一[章段节]/.test(memory.currentGoal)) {
        let subject = memory.currentGoal.trim().replace(/^帮我|^请|^麻烦|^可以/g, '').replace(/^(续写|继续创作|接着写|写下一[章段节])/g, '').replace(/[。.!！]+$/g, '').trim();
        if (subject.length >= 2) return `继续创作${subject}`.slice(0, 80);
      }
      break;
    case 'examples':
      return `用具体例子说明：${goal}`.slice(0, 80);
    case 'exercise':
      return `围绕“${goal}”出一道练习题并检查理解`.slice(0, 80);
    case 'inspect-tests':
      if (files.length > 0) return `检查 ${base(files[0])} 的相关测试与边界行为`.slice(0, 80);
      return `检查“${goal}”对应的测试与验收方式`.slice(0, 80);
    case 'propose-fix':
      if (files.length > 0) return `整理 ${base(files[0])} 的修改或修复方案`.slice(0, 80);
      return `围绕“${goal}”整理修改或修复方案`.slice(0, 80);
    case 'inspect-related-files':
      if (files.length > 0) return `查看 ${base(files[0])} 的相关文件与调用关系`.slice(0, 80);
      break;
    case 'summarize':
      if (files.length > 0) return `总结 ${base(files[0])} 的要点与关键结论`.slice(0, 80);
      break;
    case 'key-points':
      return /[\u3400-\u9fff]/.test(memory.currentGoal) ? '逐条核对结论和原文依据' : 'Check each conclusion against the source';
    case 'limitations':
      return `${files.length > 0 ? `梳理 ${base(files[0])} 的` : '梳理当前论文的'}局限与适用边界`.slice(0, 80);
    case 'related-work':
      return `查找当前论文之后的相关预测执行研究`.slice(0, 80);
    case 'explain-anomaly':
      return `分析“${goal}”中的异常或波动原因`.slice(0, 80);
    case 'feature-gaps':
      return `围绕“${goal}”补全功能缺口与优先级`.slice(0, 80);
    case 'implementation-plan':
    case 'application-plan':
      return `把“${goal}”拆成可执行的实施方案`.slice(0, 80);
    default:
      break;
  }
  return template.description;
}

/**
 * Local, lightweight recursive intent memory. It only stores compact fields
 * extracted from explicit user text and tool names/outcome references; it
 * never stores model private reasoning, assistant hidden text, or file
 * contents. Default lifetime is session memory with a rolling expiry. When no
 * usable user text/context exists, predict returns [] (no invented intent).
 */
export class IntentMemoryStore {
  #now: () => number;
  #ttlMs: number;
  #maxSessions: number;
  #maxCandidates: number;
  #states = new Map<string, IntentMemory>();
  #drafts = new Map<string, { text: string; updatedAt: number }>();
  #preferences = new Map<string, Map<string, { accepted: number; rejected: number }>>();
  #sequence = 0;
  #counters = { updates: 0, predictions: 0, topicSwitches: 0, corrections: 0, accepted: 0, rejected: 0, expirations: 0, draftUpdates: 0, confirmedSubmissions: 0, cancelledDrafts: 0 };

  constructor({ now = () => Date.now(), ttlMs = 30 * 60 * 1000, maxSessions = 64, maxCandidates = 3 }: { now?: () => number; ttlMs?: number; maxSessions?: number; maxCandidates?: number } = {}) {
    this.#now = now;
    this.#ttlMs = Number.isFinite(ttlMs) && ttlMs! > 0 ? ttlMs! : 30 * 60 * 1000;
    this.#maxSessions = Number.isInteger(maxSessions) && maxSessions! > 0 ? maxSessions! : 64;
    this.#maxCandidates = Number.isInteger(maxCandidates) && maxCandidates! > 0 ? Math.min(3, maxCandidates!) : 3;
  }

  #domain(text: string): DomainRule {
    const fileTopic = /\.(csv|tsv)\b/i.test(text) ? 'data'
      : /\.(md|markdown|txt|pdf)\b/i.test(text) ? (/论文|文献|研究|paper|\.pdf\b/i.test(text) ? 'paper' : 'docs')
      : /\.(js|mjs|cjs|jsx|tsx?|py|go|rs|java|json|ya?ml|html|css|toml|xml)\b/i.test(text) ? 'coding' : null;
    if (fileTopic) return DOMAIN_RULES.find((rule) => rule.topic === fileTopic)!;
    if (documentSteps(text)) return DOMAIN_RULES.find(rule => rule.topic === 'docs')!;
    for (const rule of DOMAIN_RULES) if (rule.topic !== 'general' && rule.pattern.test(text)) return rule;
    return DOMAIN_RULES[DOMAIN_RULES.length - 1];
  }

  #create(sessionId: string): IntentMemory {
    return {
      sessionId, currentGoal: '', currentTopic: 'general', completedTasks: [], pendingTasks: [], unresolvedQuestions: [], mentionedEntities: [],
      userConstraints: [], recentCorrections: [], evidenceRefs: [], predictedIntents: [], updatedAt: this.#now(),
    };
  }

  #live(sessionId: string, create = true): IntentMemory | null {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return null;
    let memory = this.#states.get(sessionId) ?? null;
    if (memory && this.#now() - memory.updatedAt > this.#ttlMs) {
      this.clear(sessionId); this.#counters.expirations += 1; memory = null;
    }
    if (!memory && create) {
      memory = this.#create(sessionId);
      if (this.#states.size >= this.#maxSessions) { const oldest = this.#states.keys().next().value; if (typeof oldest === 'string') this.clear(oldest); }
      this.#states.set(sessionId, memory);
    }
    if (memory) { this.#states.delete(sessionId); this.#states.set(sessionId, memory); }
    return memory;
  }

  observeUserText(sessionId: string, text: string): boolean {
    if (typeof text !== 'string' || text.trim().length === 0) return false;
    const memory = this.#live(sessionId, true)!;
    const input = text.trim().slice(0, 2000);
    const domain = this.#domain(input);
    if (memory.currentTopic !== 'general' && domain.topic !== 'general' && domain.topic !== memory.currentTopic) {
      // Topic switch: freeze old predicted candidates and drop stale pending work.
      this.#counters.topicSwitches += 1;
      memory.predictedIntents = [];
      memory.pendingTasks = [];
      memory.unresolvedQuestions = [];
      memory.recentCorrections = [];
    }
    memory.currentTopic = domain.topic;
    memory.currentGoal = input.slice(0, 240);
    memory.updatedAt = this.#now();
    // Never reinterpret the suffix of an absolute path, traversal or URL as a local file.
    memory.mentionedEntities = [];
    for (const match of input.matchAll(/(?<![\w.:/\\~-])(?:\.\/)?(?:[\w.-]+[\\/])*[\w.-]+\.[a-z0-9]{1,8}(?![\w/\\-])/gi)) {
      if (!match[0].split(/[\\/]/).includes('..')) uniquePush(memory.mentionedEntities, match[0], 16);
    }
    const constraints = input.split(/[。.;；\n]/).map((s) => s.trim()).filter((s) => /(只看|只读|只输出|不要|别|必须|优先|简洁|简短|中文|英文|限制|禁止|最多|最少|只需|不需要)/.test(s));
    for (const constraint of constraints.slice(0, 3)) uniquePush(memory.userConstraints, constraint, 8);
    const isCorrection = /(不对|错了|不是这个|我是说|改成|应该是|纠正|重来|别那么|太复杂|简化|降低.*复杂)/.test(input);
    if (isCorrection) { this.#counters.corrections += 1; uniquePush(memory.recentCorrections, input.slice(0, 140), 5); memory.predictedIntents = []; }
    if (/(已完成|完成了|好了|解决了|搞定了)/.test(input)) {
      if (memory.pendingTasks.length > 0) memory.completedTasks.push(memory.pendingTasks.shift()!);
      if (memory.pendingTasks.length > 0) memory.completedTasks.push(memory.pendingTasks.shift()!);
      while (memory.completedTasks.length > 8) memory.completedTasks.shift();
    }
    if (/(帮我|请|想|需要|如何|怎么|为什么|分析|检查|写|生成|总结|解释|排查|修复|设计|对比|推荐)/.test(input) && !/(已完成|完成了|好了|解决了)/.test(input)) {
      uniquePush(memory.pendingTasks, input.slice(0, 100), 6);
    }
    if (/[?？]|(如何|怎么|为什么|是否|能不能|有没有)/.test(input)) uniquePush(memory.unresolvedQuestions, input.slice(0, 120), 5);
    while (memory.mentionedEntities.length > 16) memory.mentionedEntities.shift();
    this.#counters.updates += 1;
    return true;
  }

  /** Temporary draft state only. Never mutates confirmed goal, corrections or learned preferences. */
  observeDraft(sessionId: string, text: string): boolean {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return false;
    if (typeof text !== 'string' || text.trim().length === 0) { this.cancelDraft(sessionId); return false; }
    if (this.#drafts.size >= this.#maxSessions) { const oldest = this.#drafts.keys().next().value; if (typeof oldest === 'string') this.#drafts.delete(oldest); }
    this.#drafts.delete(sessionId);
    this.#drafts.set(sessionId, { text: text.trim().slice(0, 2000), updatedAt: this.#now() });
    this.#counters.draftUpdates += 1;
    return true;
  }

  cancelDraft(sessionId: string): boolean {
    const existed = this.#drafts.delete(sessionId);
    if (existed) this.#counters.cancelledDrafts += 1;
    return existed;
  }

  draftText(sessionId: string): string | null { return this.#drafts.get(sessionId)?.text ?? null; }

  /**
   * Confirms an actual user submission. Only this method (or explicit
   * observeUserText for tests/integrations with a real confirmed message)
   * updates stable intent memory.
   */
  confirmSubmission(sessionId: string, text?: string): boolean {
    const candidate = typeof text === 'string' && text.trim().length > 0 ? text : this.#drafts.get(sessionId)?.text ?? '';
    this.#drafts.delete(sessionId);
    if (candidate.trim().length === 0) return false;
    const accepted = this.observeUserText(sessionId, candidate);
    if (accepted) this.#counters.confirmedSubmissions += 1;
    return accepted;
  }

  observeTool(sessionId: string, toolName: string, ok: boolean, args?: Readonly<Record<string, unknown>>): boolean {
    if (typeof sessionId !== 'string' || sessionId.length === 0 || typeof toolName !== 'string' || toolName.length === 0) return false;
    const memory = this.#live(sessionId, true)!;
    const ref = `tool:${toolName}:${ok ? 'ok' : 'error'}:${++this.#sequence}`;
    uniquePush(memory.evidenceRefs, ref, 12);
    for (const key of ['file_path', 'path', 'pattern']) {
      const value = args?.[key];
      if (typeof value === 'string' && value.trim().length > 0 && value.length <= 160) uniquePush(memory.mentionedEntities, value.trim(), 16);
    }
    memory.updatedAt = this.#now();
    return true;
  }

  predict(sessionId: string): PredictedIntent[] {
    const memory = this.#live(sessionId, false);
    if (!memory || memory.currentGoal.trim().length === 0) return [];
    const domain = this.#domain(memory.currentGoal);
    const now = this.#now();
    const byType = new Map<string, PredictedIntent>();
    const recentTools = memory.evidenceRefs.slice(-6).map((ref) => ref.split(':')[1]);
    const tailored = domain.topic === 'docs' ? documentSteps(memory.currentGoal) : undefined;
    for (const template of tailored ?? domain.next) {
      const sources = tailored ? ['current-input', 'document-task'] : ['current-input'];
      let confidence = template.confidence;
      if (memory.pendingTasks.length > 0) { sources.push('unfinished-task'); confidence += 0.03; }
      if (memory.recentCorrections.length > 0) { sources.push('user-correction'); confidence += 0.07; if (/复杂|简化|简单/.test(memory.recentCorrections.join(' ')) && /fix|plan|implementation|propose/i.test(template.type)) confidence += 0.05; }
      if (template.type === 'inspect-tests' && recentTools.some((t) => ['read', 'grep', 'glob', 'pwsh'].includes(t))) { sources.push('recent-action'); confidence += 0.05; }
      if (recentTools.some((t) => t === 'read')) { sources.push('recent-action'); confidence += 0.02; }
      const pref = this.#preferences.get(sessionId)?.get(`${memory.currentTopic}:${template.type}`);
      if (pref) { if (pref.accepted > 0) confidence += Math.min(0.08, 0.03 * pref.accepted); if (pref.rejected > 0) confidence -= Math.min(0.25, 0.1 * pref.rejected); }
      confidence = Math.max(0.05, Math.min(0.95, confidence));
      const candidate: PredictedIntent = {
        id: `intent-${memory.sessionId}-${++this.#sequence}`, type: template.type, description: contextualDescription(template, memory), confidence: Number(confidence.toFixed(3)), source: [...new Set(sources)],
        requiredEvidence: [...template.requiredEvidence], possibleTools: [...template.possibleTools], estimatedCost: 0,
        estimatedBenefit: 0, expiresAt: now + this.#ttlMs,
      };
      const key = `${candidate.type}:${candidate.description}`;
      if (!byType.has(key) || byType.get(key)!.confidence < candidate.confidence) byType.set(key, candidate);
    }
    const result = [...byType.values()].sort((a, b) => b.confidence - a.confidence || a.type.localeCompare(b.type)).slice(0, this.#maxCandidates);
    memory.predictedIntents = result;
    memory.updatedAt = now;
    this.#counters.predictions += 1;
    return result;
  }

  feedback(sessionId: string, intentId: string, outcome: 'accepted' | 'rejected'): boolean {
    const memory = this.#live(sessionId, false);
    if (!memory) return false;
    const intent = memory.predictedIntents.find((item) => item.id === intentId);
    if (!intent) return false;
    return this.#record(sessionId, memory.currentTopic + ':' + intent.type, outcome);
  }

  // Capture the old prediction before the new submission changes the topic.
  pendingAcceptance(sessionId: string, intentId: string): (() => boolean) | undefined {
    const memory = this.#live(sessionId, false);
    const intent = memory?.predictedIntents.find(item => item.id === intentId);
    if (!memory || !intent) return;
    const key = memory.currentTopic + ':' + intent.type;
    return () => this.#live(sessionId, false) === memory && this.#record(sessionId, key, 'accepted');
  }

  #record(sessionId: string, key: string, outcome: 'accepted' | 'rejected'): boolean {
    const preferences = this.#preferences.get(sessionId) ?? new Map();
    this.#preferences.set(sessionId, preferences);
    const pref = preferences.get(key) ?? { accepted: 0, rejected: 0 };
    if (outcome === 'accepted') { pref.accepted += 1; this.#counters.accepted += 1; }
    else { pref.rejected += 1; this.#counters.rejected += 1; }
    preferences.set(key, pref);
    return true;
  }

  snapshot(sessionId: string): IntentMemory | null {
    const memory = this.#live(sessionId, false);
    if (!memory) return null;
    return { ...memory, completedTasks: [...memory.completedTasks], pendingTasks: [...memory.pendingTasks], unresolvedQuestions: [...memory.unresolvedQuestions], mentionedEntities: [...memory.mentionedEntities], userConstraints: [...memory.userConstraints], recentCorrections: [...memory.recentCorrections], evidenceRefs: [...memory.evidenceRefs], predictedIntents: memory.predictedIntents.map((x) => ({ ...x, source: [...x.source], requiredEvidence: [...x.requiredEvidence], possibleTools: [...x.possibleTools] })) };
  }

  clear(sessionId: string): void { this.#preferences.delete(sessionId); this.#states.delete(sessionId); this.#drafts.delete(sessionId); }
  clearAll(): void { this.#states.clear(); this.#drafts.clear(); this.#preferences.clear(); }
  clearLearning(): void { this.#preferences.clear(); }
  learnedPreferences(): Readonly<Record<string, { accepted: number; rejected: number }>> {
    const totals: Record<string, { accepted: number; rejected: number }> = {};
    for (const prefs of this.#preferences.values()) for (const [key, value] of prefs) {
      const t = totals[key] ??= { accepted: 0, rejected: 0 };
      t.accepted += value.accepted;
      t.rejected += value.rejected;
    }
    return totals;
  }
  stats() { return { ...this.#counters, sessions: this.#states.size, drafts: this.#drafts.size, learnedKeys: Object.keys(this.learnedPreferences()).length }; }
}
