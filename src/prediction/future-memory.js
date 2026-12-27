import { randomUUID } from 'node:crypto';

// Sequences contain only action IDs. Never replay user text as a tool request.
const actions = [
  ['exercise', /出题|自测|练习题|quiz|exercise/i, '出一道自测题，等我回答', 'Give me a quiz and wait for my answer'],
  ['examples', /举例|例子|示例|examples?/i, '给出具体例子', 'Give a concrete example'],
  ['inspect-tests', /测试|验收|验证修复|验证结果|\btests?\b|verify/i, '检查相关测试并说明结果', 'Check the relevant tests and explain the results'],
  ['propose-fix', /修复|修改方案|修正|解决方案|\bfix\b|repair/i, '提出修复方案', 'Propose a fix'],
  ['inspect-related-files', /检查代码|查看文件|阅读代码|审查|排查|review|inspect/i, '检查相关文件和调用关系', 'Inspect relevant files and callers'],
  ['visualize', /图表|画图|绘图|柱状图|可视化|chart|visuali[sz]e/i, '用图表呈现数据', 'Visualize the data'],
  ['table', /制表|表格|列成表|对比表|\btable\b/i, '整理成对比表格', 'Organize the results in a table'],
  ['key-points', /提取|提炼|摘录|extract/i, '提取重点与关键结论', 'Extract key findings'],
  ['compare', /对比|比较|compare/i, '比较各方案的差异', 'Compare the alternatives'],
  ['translate', /翻译|译成|translate/i, '翻译选定内容', 'Translate the selected content'],
  ['revise-draft', /润色|校对|改写|polish|rewrite|proofread/i, '润色并核对原意', 'Polish the draft and check its meaning'],
  ['continue-writing', /续写|写作|起草|写一|draft|continue writing/i, '起草下一段', 'Draft the next section'],
  ['summarize', /总结|摘要|概括|归纳|summari[sz]e|summary/i, '总结要点', 'Summarize the main points'],
  ['explain', /讲解|解释|学习|explain|teach/i, '解释核心概念', 'Explain the core concept'],
  ['analyze', /分析|研究|analy[sz]e/i, '分析原因和影响', 'Analyze causes and impact'],
  ['read', /读取|阅读|查看|\bread\b/i, '阅读指定材料', 'Read the specified material'],
];
const sensitive = /https?:\/\/|password|token\s*[:=]|secret\s*[:=]|api[_-]?key|密钥|密码|口令|[\x60]{3}|-----BEGIN|[\w.-]+@[\w.-]+\.\w+|(?:\d[ -]?){13}/i;
const makeFlow = /^(?:以后都(?:按照|按|用)这个流程来?|以后都这样做|生成工作流|保存这个流程|use this workflow from now on)[。!！]?$/i;
const ttl = 30 * 60 * 1000;
export const actionLabel = (id, zh) => actions.find(row => row[0] === id)?.[zh ? 2 : 3];

export function classifyAction(text) {
  if (/不要|不必|不用|无需|禁止|先别|取消|别再|do not|don't|instead of/i.test(text)) return;
  return actions.find(row => row[1].test(text))?.[0];
}

function transitions(trace) {
  const current = trace.at(-1);
  if (!current) return;
  const counts = new Map();
  let total = 0;
  for (let i = 1; i < trace.length; i++) {
    if (trace[i - 1] !== current || !trace[i]) continue;
    total++;
    counts.set(trace[i], (counts.get(trace[i]) ?? 0) + 1);
  }
  for (const [id, count] of counts) {
    if (id !== current && count >= 2 && count > total / 2) return { id, count, total };
  }
}

// Bounded 24-entry history. A sequence must recur without sharing turns.
// Prefer longer sequences, then the first occurrence to avoid rotating A,B into B,A.
function repeated(trace) {
  // Prefer the most covered actions, then the shortest equally supported cycle.
  let best, covered = 0;
  for (let n = 2; n <= 6 && n * 2 <= trace.length; n++) {
    for (let i = 0; i <= trace.length - n * 2; i++) {
      const steps = trace.slice(i, i + n);
      if (steps.includes(null) || new Set(steps).size < 2) continue;
      if (steps.some((_, k) => k && n % k === 0 && steps.every((s, j) => s === steps[j % k]))) continue;
      let count = 1;
      for (let j = i + n; j <= trace.length - n; j++) {
        if (steps.every((s, k) => trace[j + k] === s)) { count++; j += n - 1; }
      }
      if (count >= 2 && n * count > covered) {
        best = { steps, count };
        covered = n * count;
        if (covered === trace.length) return best;
      }
    }
  }
  return best;
}

export function validSteps(steps) {
  return Array.isArray(steps) && steps.length >= 2 && steps.length <= 6 && steps.every(s =>
    typeof s === 'string' && s === s.trim() && s.length > 0 && s.length <= 100 &&
    !/[\x00-\x1f\x7f\u2028\u2029]/.test(s) && !sensitive.test(s));
}

export class FutureMemory {
  #states = new Map();
  #pending = new Map();
  #limit;
  constructor(limit = 64) { this.#limit = limit; }
  clear(id) { this.#states.delete(id); this.#pending.delete(id); }
  clearAll() { this.#states.clear(); this.#pending.clear(); }
  #live(id) {
    if (this.#pending.get(id)?.expires <= Date.now()) this.#pending.delete(id);
    const s = this.#states.get(id);
    if (s?.expires > Date.now()) return s;
    this.#states.delete(id);
  }
  scope(id) { return this.#live(id)?.scope; }
  #bounded(map, id, item) {
    map.delete(id);
    map.set(id, item);
    if (map.size > this.#limit) map.delete(map.keys().next().value);
  }

  // Directory resolution must never block the host's admission or completion hooks.
  begin(id, turn, scope, text, reward, choice = text) {
    const previous = this.#pending.get(id);
    const item = { turn, text, choice, reward, expires: Date.now() + ttl, failed: previous?.turn === turn, tools: [] };
    this.#bounded(this.#pending, id, item);
    Promise.resolve(scope).then(value => {
      if (this.#pending.get(id) !== item) return;
      if (!value || item.expires <= Date.now()) return this.clear(id);
      item.scope = value;
      let s = this.#live(id);
      if (s?.scope !== value) s = { scope: value, trace: [], inbox: [] };
      // Missing terminal events must not connect two unrelated successful actions.
      if (previous && previous.turn !== turn) s.trace = [...s.trace.slice(-23), null];
      s.token = randomUUID();
      s.expires = Date.now() + ttl;
      s.requested = makeFlow.test(text);
      this.#bounded(this.#states, id, s);
      if (item.end) this.#settle(id, item);
    }).catch(() => { if (this.#pending.get(id) === item) this.clear(id); });
  }
  tool(id, name, ok) {
    const item = this.#pending.get(id);
    if (!item || item.end) return;
    if (!ok) item.failed = true;
    else if (['read', 'glob', 'grep'].includes(name) && !item.tools.includes(name)) item.tools.push(name);
  }
  finish(id, turn, reason) {
    const item = this.#pending.get(id);
    if (!item || item.end || item.turn !== turn || !reason) return;
    item.end = reason;
    if (item.scope) this.#settle(id, item);
  }
  #settle(id, item) {
    this.#pending.delete(id);
    const s = this.#live(id);
    if (!s || s.scope !== item.scope) return;
    s.token = randomUUID();
    // An adopted direction may omit its parent goal for classification only.
    // Match a resume wrapper only when the entire remaining request is known.
    const unwrapped = item.text.replace(/^(?:请重新核对当前材料，继续未完成的任务：|Recheck current materials and resume:|继续任务|继续上次的任务)\r?\n/, '');
    const task = unwrapped !== item.text && s.inbox.some(row => row.text === unwrapped) ? unwrapped : item.text;
    const safe = task && !sensitive.test(task) && !/^[/!]/.test(task);
    const success = item.end === 'completed' && !item.failed;
    if (safe && success) item.reward?.();
    if (s.requested && success) { s.next = undefined; return; }
    if (safe) s.zh = /[\u3400-\u9fff]/.test(item.text);
    const kind = safe && success ? classifyAction(item.choice) : null;
    s.trace.push(kind || null);
    if (s.trace.length > 24) s.trace.shift();
    if (safe && !success && task.length <= 320) {
      this.#keep(s, 'resume', task, item.tools);
    }
    if (success && safe) {
      s.inbox = s.inbox.filter(row => row.text !== task);
    }
    s.next = transitions(s.trace);
    const repeat = repeated(s.trace);
    s.pattern = repeat && { count: repeat.count, steps: repeat.steps.map(a => actionLabel(a, s.zh)) };
  }
  #keep(s, kind, text, tools = []) {
    s.inbox = s.inbox.filter(row => row.text !== text);
    s.inbox.unshift({ id: randomUUID(), kind, text, tools });
    s.inbox.length = Math.min(s.inbox.length, 8);
  }
  rank(id, scope, predictions) {
    const s = this.#live(id);
    if (!s?.next || this.#pending.has(id) || s.scope !== scope) return predictions;
    return predictions.map(p => p.type === s.next.id ? { ...p,
      confidence: Math.max(p.confidence, 0.86), source: [...p.source, 'session-transition'] } : p)
      .sort((a, b) => b.confidence - a.confidence);
  }
  view(id, scope) {
    const s = this.#live(id);
    if (!s || s.scope !== scope || this.#pending.has(id)) return;
    const next = s.next && { ...s.next, text: actionLabel(s.next.id, s.zh) };
    const recent = s.trace.slice(-6);
    const steps = recent.slice(recent.lastIndexOf(null) + 1).map(a => actionLabel(a, s.zh));
    return { token: s.token, next, inbox: s.inbox, pattern: s.pattern, workflow: s.workflow,
      recent: steps.length >= 2 ? steps : undefined, requested: s.requested };
  }
  control(id, scope, input, canvas) {
    const s = this.#live(id);
    if (!s || this.#pending.has(id) || s.scope !== scope || s.token !== input?.token) return 'stale';
    if (input.action === 'keep') {
      const b = canvas.branches.find(b => b.id === input.id && !b.archived);
      const text = b && [b.origin || canvas.goal, b.label].join('\n');
      if (!text || text.length > 320 || sensitive.test(text)) return 'invalid';
      this.#keep(s, 'later', text);
    } else if (input.action === 'dismiss') {
      if (!s.inbox.some(row => row.id === input.id)) return 'invalid';
      s.inbox = s.inbox.filter(row => row.id !== input.id);
    } else if (input.action === 'workflow' && validSteps(input.steps)) {
      s.workflow = input.steps;
      s.requested = false;
    } else return 'invalid';
    s.token = randomUUID();
    return 'ok';
  }
}
