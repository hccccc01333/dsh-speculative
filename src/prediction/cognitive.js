import { randomUUID } from 'node:crypto';

// Only controlled labels and a bounded character limit. A draft can ask a question about an earlier constraint,
// but it never replaces that constraint. Only a claimed user turn can do that.
const topics = [
  ['minutes', /会议纪要|会议记录|meeting (?:notes|minutes)/i],
  ['report', /周报|月报|汇报|工作报告|weekly report|monthly report/i],
  ['story', /小说|故事|续写|章节|人称|叙述视角|story|chapter|narrat(?:or|ive)/i],
  ['lesson', /解释|原理|学习|复习|讲解|概念|没听懂|听不懂|explain|study|lesson/i],
  ['design', /改版|重做|界面|重新设计|redesign|interface/i],
  ['code', /修复|重构|回归测试|bug fix|refactor/i],
];
const facts = [
  // group, key, evidence, Chinese and English controlled wording
  ['voice', 'first', /第一人称|first.person/i, '用第一人称叙述', 'use first-person narration'],
  ['voice', 'third', /第三人称|third.person/i, '用第三人称叙述', 'use third-person narration'],
  ['audience', 'client', /(?:面向|给|发给|写给|供)(?:外部)?客户|for (?:the )?client/i, '面向客户', 'write for the client'],
  ['audience', 'team', /(?:面向|给|供)(?:内部)?团队|for (?:the )?team/i, '面向团队', 'write for the team'],
  ['audience', 'manager', /(?:面向|给|供)(?:领导|经理|管理层)|for management/i, '面向管理层', 'write for management'],
  ['audience', 'beginner', /(?:我是|面向|给)(?:零基础|初学者|新手)|for beginners/i, '面向初学者', 'explain for beginners'],
  ['flow', 'preserve', /(?:不(?:要)?改(?:变)?|保持|保留).{0,8}(?:流程|交互)|keep (?:the )?.*flow/i, '保留原有交互流程', 'preserve the existing flow'],
  ['flow', 'replace', /(?:重构|替换|重做|改变|修改)(?:现有|原有)?(?:交互)?流程|replace the flow/i, '更改交互流程', 'change the flow'],
  ['unit', 'ten-thousand', /(?:单位|金额|统一|按|以|改用|用)(?:为|是|用|按|：)?万元/, '金额以万元为单位', 'express amounts in units of CNY 10,000'],
  ['unit', 'yuan', /(?:单位|金额|统一|按|以|改用|用)(?:为|是|用|按|：)?元/, '金额以元为单位', 'express amounts in CNY'],
  ['format', 'steps', /分步|一步一步|分步骤|step.by.step/i, '分步骤说明', 'explain step by step'],
  ['format', 'table', /用表格|列成表|整理成表|as a table/i, '用表格呈现', 'use a table'],
  ['format', 'brief', /简短|简明|简洁|精简|只列要点|太长了|keep it short/i, '简明回答', 'keep it brief'],
];
const change = /这次改|改为|改成|改用|换成|取消.{0,6}要求|不再|取代|instead|this time/i;
const reset = /新话题|另一个|换个话题|换个项目|新故事|另一篇|new (?:topic|project|story)/i;
const unsafe = /(?:https?:\/\/|password\s*[:=]|api[_-]?key\s*[:=]|密钥|密码|[\x60]{3})/i;
const quiet = /不用建议|无需建议|不要建议|不需要建议|别提醒|不要提醒|无需提醒|不用提醒|无需补充|不要补充|仅翻译|只翻译|只输出|no suggestions|only translate/i;

function topic(text, prior) {
  const explicit = topics.find(([, pattern]) => pattern.test(text));
  if (explicit) return explicit[0];
  return !reset.test(text) && /继续|接着|下一|再写|刚才|上面|改用|纠正|更正|太长了|分步|continue|as before/i.test(text) ? prior : undefined;
}

function extract(text) {
  const found = new Map();
  // A submitted scope check still leaves the choice unresolved. In particular,
  // its opening clause can contain the exact change the user is questioning.
  if (/请先和我确认是否|check with me first whether/i.test(text)) return found;
  for (const clause of text.split(/[，。！；,;\n]/)) {
    if (/[?？]|是否|要不要|可以吗|能否|如果|假设|比如|例如|或者|还是|建议|考虑|据说|也许|可能|可以|[“”「」"]|what if|maybe|could|should/i.test(clause)) continue;
    const limit = clause.match(/(?:不超过|最多|限于?|控制在)\s*([1-9]\d{0,4})\s*字/)
      ?? clause.match(/(?<![\d.])([1-9]\d{0,4})\s*字以内/);
    if (limit || /\d+\s*字|字数|不限字|长度|篇幅/.test(clause)) {
      const explicit = limit && !/不要|取消|放弃|不再|不限/.test(clause);
      found.set('length', explicit && (!found.has('length') || change.test(clause)) ? Number(limit[1]) : null);
    }
    for (const [group, key, pattern] of facts) {
      const at = clause.search(pattern);
      if (at < 0) continue;
      const negative = /(?:不要|不用|不必|不|别|取消|放弃|而非|不是|不再|不需要|not|avoid|without)\s*(?:再|使用|采用|用|写成|改用)?$/i.test(clause.slice(0, at));
      if (negative && key === 'replace' && found.get(group) === 'preserve') continue;
      const value = negative ? null : key;
      found.set(group, found.has(group) && found.get(group) !== value && !change.test(clause) ? null : value);
    }
  }
  return found;
}

function recommend(text, previous, learning) {
  const cn = /[\u3400-\u9fff]/.test(text);
  const say = (zh, en) => cn ? zh : en;
  const domain = topic(text, previous?.domain);
  const prior = !reset.test(text) && domain && previous?.domain === domain ? previous : null;
  const make = (kind, rule, label, reason, content, evidence = 'possible') => ({
    kind, key: (domain || 'general') + '/' + rule, label, reason, evidence,
    insert: (/[。！？.!?]$/.test(text) ? (cn ? '' : ' ') : (cn ? '，' : ', ')) + content,
  });
  if (/还能(?:帮我)?做什么|能帮我做什么|有什么功能|可以怎么用|what (?:else )?can you do/i.test(text)) {
    const option = {
      minutes: ['把会议内容整理成行动清单', 'turn meeting notes into an action list'],
      report: ['把周报整理成成果、风险和下一步', 'organize the report by outcomes, risks and next steps'],
      story: ['对比两种结局对人物动机的影响', 'compare how two endings affect character motivation'],
      lesson: ['出一道自测题，等我回答再讲解', 'give me a self-test and wait for my answer'],
    }[domain] ?? ['列出三个可行方向和各自的取舍', 'outline three possible approaches and their trade-offs'];
    return make('capability', 'capabilities', say('试试一种具体做法', 'Try a concrete next step'),
      say('你在询问可用的帮助。可以先让助手给出一个可检查的结果。', 'You asked what is possible. Try requesting a result you can review.'), say(...option));
  }
  if (!domain || text.length < 5) return;
  const current = extract(text);
  // Prioritize disagreement over a missing step. Never silently enforce a
  // previous choice or contradict an explicit change of mind.
  if (prior && !change.test(text)) {
    for (const [group, key, , zh, en] of facts) {
      if (prior.values[group] !== key || group === 'format' || !current.get(group) || current.get(group) === key) continue;
      const corrected = learning && prior.corrected[group] === key;
      return make(corrected ? 'correction' : 'divergence', 'check-' + group,
        say('这次要更改之前的要求吗？', 'Change the earlier requirement?'),
        say('你之前' + (corrected ? '纠正为' : '明确提过') + '「' + zh + '」，当前写法不同。', 'Earlier you asked to ' + en + '. This draft differs.'),
        say('请先和我确认是否仍要' + zh, 'check with me first whether to still ' + en), 'confirmed');
    }
    const limit = prior.values.length;
    if (limit && !current.has('length') && /^(story|report|minutes)$/.test(domain) && !/长文|篇幅|详细|扩写/.test(text)) {
      const constraint = say('不超过' + limit + '字', 'use at most ' + limit + ' characters');
      return make('recall', 'recall-length', say('保留之前的字数上限？', 'Keep the length limit?'),
        say('上次你要求' + constraint + '。', 'You previously asked to ' + constraint + '.'), constraint, 'confirmed');
    }
    for (const [group, key, , zh, en] of facts) {
      if (prior.values[group] !== key || current.has(group) || group === 'format' || key === 'replace') continue;
      if (group === 'voice' && /视角|人称/.test(text) || group === 'audience' && /汇报对象|读者|受众|给|面向|客户|团队|经理/.test(text)
        || group === 'unit' && !/预算|金额|费用|收入|销售额/.test(text) || group === 'flow' && /流程|交互/.test(text)) continue;
      return make('recall', 'recall-' + group, say('沿用之前的要求吗？', 'Keep the earlier requirement?'),
        say('你之前明确提过「' + zh + '」，这次没有写明。', 'You previously asked to ' + en + '. It is absent here.'),
        say(zh, en), 'confirmed');
    }
  }
  if (domain === 'design' && /改版|重新设计|redesign/i.test(text) && !/保留|兼容|流程|交互|功能|只改|仅改|keep|preserve/i.test(text)) {
    return make('divergence', 'design-scope', say('先确认改版范围？', 'Clarify the scope?'),
      say('改版可能只涉及外观，也可能改变原有流程。', 'A redesign could change appearance or behavior.'),
      say('改动功能或流程前请先向我确认', 'ask before changing features or workflows'));
  }
  if (domain === 'minutes' && /整理|总结|起草|写|summarize|prepare/i.test(text) && !/负责人|责任人|截止|期限|日期|行动项|只要|不要|deadline|owner/i.test(text)) {
    return make('task', 'owners', say('补充谁来做、何时完成？', 'Include owners and deadlines?'),
      say('纪要中有待办时，负责人和期限有助于跟进。', 'Action items are easier to track with owners and deadlines.'),
      say('列出待办、负责人和期限，未明确的标为待确认', 'list actions, owners and deadlines, marking unknowns as open'));
  }
  if (domain === 'code' && /修复|重构|refactor|bug fix/i.test(text) && !/测试|验证|用例|只看|只要|分析|test|review/i.test(text)) {
    return make('task', 'tests', say('补充回归验证？', 'Include regression checks?'),
      say('修改后可以检查原问题和相邻功能。', 'A check can cover the original issue and adjacent behavior.'),
      say('补充对应的回归测试并说明结果', 'add regression checks and report the results'));
  }
  if (domain === 'report' && /写|起草|整理|准备|draft|write/i.test(text) && !/面向|发给|写给|客户|团队|经理|领导|汇报对象|读者|受众|只要|audience|who will read|for /i.test(text)) {
    return make('need', 'audience', say('需要区分汇报对象吗？', 'Specify the audience?'),
      say('给管理层和给同事的汇报，细节深度可能不同。', 'Readers may need different levels of detail.'),
      say('先问我汇报对象，再决定详略', 'ask who will read it before choosing the level of detail'));
  }
  if (domain === 'story' && /续写|写.{0,6}故事|continue/i.test(text) && !/人称|视角|只要|不要|叙述|point of view/i.test(text)) {
    return make('need', 'voice', say('需要保持叙述视角吗？', 'Keep the point of view?'),
      say('续写时切换视角可能破坏连贯性。', 'A change of narrator can disrupt continuity.'),
      say('沿用原有叙述视角', 'keep the existing point of view'));
  }
  if (domain === 'lesson' && /没听懂|听不懂|没看懂|太抽象|不理解|too abstract|don't understand/i.test(text) && !/例子|类比|举例|比喻|example|analogy/i.test(text)) {
    return make('adapt', 'analogy', say('换一种解释方式？', 'Try a different explanation?'),
      say('你提到不易理解，可以先用类比再回到原理。', 'You mentioned difficulty following the explanation.'),
      say('先用生活中的类比解释，再分步说明原理', 'start with an everyday analogy, then explain step by step'));
  }
  if (prior && learning && !current.has('format') && !change.test(text) && !/格式|详细|长文|不要|不用|只要|不需要|instead|detailed/i.test(text)) {
    const format = facts.find(([group, key]) => group === 'format' && prior.values.format === key);
    if (format) return make('adapt', 'format', say('沿用上次的回答形式？', 'Use the previous format?'),
      say('上次你要求「' + format[3] + '」。', 'You previously asked to ' + format[4] + '.'), say(format[3], format[4]), 'confirmed');
  }
}

export class CognitiveGuide {
  #states = new Map();
  #limit;
  constructor(limit = 64) { this.#limit = limit; }
  clear(id) { this.#states.delete(id); }
  clearAll() { this.#states.clear(); }
  #state(id, workspace) {
    let state = this.#states.get(id);
    if (!state || state.expires <= Date.now() || state.workspace !== workspace) {
      state = { workspace, dismissed: new Set(), nonce: randomUUID(), expires: Date.now() + 1800000 };
      this.clear(id);
      this.#states.set(id, state);
      if (this.#states.size > this.#limit) this.clear(this.#states.keys().next().value);
    }
    return state;
  }

  confirm(id, workspace, text, learning = true) {
    const state = this.#state(id, workspace);
    const previous = state.context;
    state.nonce = randomUUID();
    state.expires = Date.now() + 1800000;
    state.context = null;
    if (!text || /^[/!]/.test(text) || unsafe.test(text) || text.length > 2000) return;
    const domain = topic(text, previous?.domain);
    if (!domain) return;
    const retain = !reset.test(text) && domain === previous?.domain;
    const values = retain ? { ...previous.values } : {};
    const corrected = retain && learning ? { ...previous.corrected } : {};
    for (const [group, value] of extract(text)) {
      if (group === 'format' && !learning) continue;
      if (value && learning && /纠正|更正|上次错|应该是|改用|改成|改为|correction|instead/i.test(text)) corrected[group] = value;
      else if (values[group] !== value) delete corrected[group];
      values[group] = value;
    }
    state.context = { domain, values, corrected };
  }

  preview(id, workspace, text, learning = true) {
    const clean = text.trim();
    if (!clean || clean.length > 2000 || unsafe.test(clean) || /^[/!]/.test(clean)) return;
    if (quiet.test(clean)) return { muted: true };
    const state = this.#state(id, workspace);
    const hint = recommend(clean, state.context, learning);
    if (!hint) return;
    if (clean.endsWith(hint.insert.trim().replace(/^[，,] */, '')) || state.dismissed.has(hint.key)) return { muted: true };
    return { ...hint, token: state.nonce + '/' + hint.key };
  }

  respond(id, workspace, text, learning, token, action) {
    if (!['verify', 'dismiss', 'correct'].includes(action)) return false;
    const hint = this.preview(id, workspace, text, learning);
    if (!hint?.token || hint.token !== token) return false;
    if (action !== 'verify') this.#states.get(id).dismissed.add(hint.key);
    return true;
  }
}
