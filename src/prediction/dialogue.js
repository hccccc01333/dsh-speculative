import { randomUUID } from 'node:crypto';

// Project both sides onto fixed labels. No free-form fragments, arguments or
// file names are accepted by the model-facing projection below.
const privateInput = /https?:\/\/|password|secret|token\s*[:=]|api[_-]?key|密码|密钥|口令|bearer\s+\S+|-----BEGIN |\x60{3}|~~~|[\u0000-\u0008]/i;
const correction = /先别|不要|不想|先不|不用|取消|别再|暂缓|换个方向|改成|改为|先停|\b(?:stop|cancel|instead|don't|do not|hold off|rather than)\b/i;
const topics = [
  ['release', /发布|上线|发版|\b(?:release|publish|deploy)\b/i],
  ['tests', /测试|验收|回归|\b(?:test[s]?|regression|verify)\b/i],
  ['design', /架构|设计(?!稿)|界面|交互|\b(?:design|architecture|ui)\b/i],
  ['implement', /开发|实现|代码|落地|\b(?:code|develop|implement|build)\b/i],
  ['explain', /解释|为什么|原理|举例|没懂|\b(?:why|example|explain)\b/i],
  ['risk', /风险|问题|局限|证据|成本|代价|难度|\b(?:risk[s]?|limitations?|cost|evidence)\b/i],
  ['compare', /对比|选择|比较|方案|权衡|\b(?:options?|compare|trade-?offs?)\b/i],
];
const topic = text => topics.find(([, pattern]) => pattern.test(text))?.[0];
const order = {
  release: ['tests', 'risk', 'design'], tests: ['risk', 'implement', 'explain'],
  design: ['compare', 'implement', 'risk'], implement: ['tests', 'explain', 'risk'],
  compare: ['compare', 'merge', 'risk'], risk: ['risk', 'explain', 'tests'],
  explain: ['explain', 'implement', 'compare'],
};
const steps = {
  tests: ['scope', 'regression', 'verify'], design: ['constraints', 'alternatives', 'prototype'],
  risk: ['assumptions', 'evidence', 'fallback'], implement: ['scope', 'changes', 'verify'],
  explain: ['concept', 'example', 'limits'], compare: ['cost', 'dependencies', 'risk'],
  merge: ['common', 'conflicts', 'verify'], release: ['scope', 'verify', 'approval'],
  redirect: ['retain', 'constraints', 'alternatives'],
};
const ids = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, first: 1, second: 2, third: 3, fourth: 4, fifth: 5 };
const ordinal = /第\s*([一二三四五六七八九十百零两\d]+)\s*(?:个|种|项|条|套|案)|方案\s*([一二三四五六七八九十百零两\d]+)|\b(?:option|plan)\s*(\d+)\b|\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\b/gi;

export function draftSignal(input) {
  const text = input?.trim();
  if (!text || text.length > 512 || privateInput.test(text) || /^[/!]/.test(text)) return;
  const conflict = correction.test(text);
  // A negated topic must never be promoted to the requested direction.
  const clause = conflict ? text.split(/[，,。;；]|但是|而是|我想|先做|\binstead\b/i)
    .map(s => s.trim()).filter(s => /[\p{L}\p{N}]/u.test(s)).at(-1) ?? '' : text;
  const positive = clause.replace(/^(?:改为|改成)/, '');
  const focus = correction.test(positive) ? undefined : topic(positive);
  const matches = [...text.matchAll(ordinal)];
  const references = matches.filter(match => !match[4] || matches.length > 1 ||
    /\b(?:option|plan|alternative|choice|one)s?\b/i.test(text));
  const selected = [...new Set(references.map(match => {
    const key = match.slice(1).find(Boolean).toLowerCase();
    return ids[key] ?? (/^[1-5]$/.test(key) ? Number(key) : undefined);
  }))];
  if (selected.length > 2 || selected.includes(undefined)) return;
  const kind = conflict ? focus ?? 'redirect' : selected.length === 2 && /合并|结合|融合|组合|一起|merge|combine|together/i.test(text)
    ? 'merge' : selected.length ? 'compare' : focus;
  if (kind) return { kind, conflict, selected: conflict ? [] : selected };
}

export function beginDialogue(text, previous) {
  if (privateInput.test(text) || /^[/!]/.test(text)) return;
  const intent = draftSignal(text);
  if (previous?.dialogue) prepare(previous.dialogue);
  const prior = previous?.outcome === 'completed' && previous.scope && Date.now() - previous.endedAt < 90000
    ? previous.dialogue?.prepared : undefined;
  const handoff = !intent?.conflict && prior?.find(b => b.kind === intent?.kind);
  const d = { base: topic(text), revision: 0, stream: null, lastSignal: null, handoff };
  prepare(d);
  return d;
}

function prepare(d) {
  const seed = d.answer ?? d.base;
  const draft = d.draft?.until > Date.now() ? d.draft : null;
  const key = [seed, d.answer, draft?.id].join('/');
  if (key === d.key) return;
  d.key = key;
  d.prepared = [...new Set([draft?.kind, ...(order[seed] ?? [])].filter(Boolean))]
    .filter(kind => !draft?.conflict || kind === draft.kind || kind !== seed).slice(0, 3)
    .map(kind => ({ kind, steps: steps[kind].slice(), source: draft?.kind === kind ? 'draft' : d.answer ? 'answer' : 'request',
      policy: 'proposal-only' }));
}

// Only the opening frame carries the turn. Later frames must match its
// attempt and increasing revision. Keep a short rolling window until end.
export function observeAnswer(d, turn, frame) {
  if (!d || !frame?.attemptId || !Number.isSafeInteger(frame.revision) || frame.revision <= d.revision) return;
  if (frame.type === 'start') {
    if (frame.turn !== turn) return;
    d.revision = frame.revision;
    d.stream = { id: frame.attemptId, tail: '' };
    d.answer = undefined;
    prepare(d);
    return;
  }
  if (!d.stream || frame.attemptId !== d.stream.id) return;
  d.revision = frame.revision;
  if (frame.type === 'end') {
    if (frame.outcome?.kind !== 'committed' || frame.outcome.eventType !== 'assistant/message') d.answer = undefined;
    d.stream = null;
    prepare(d);
    return;
  }
  const chunk = frame.chunk;
  if (frame.type !== 'chunk' || chunk?.type !== 'text-delta' || typeof chunk.text !== 'string' || d.stream.blocked) return;
  const tail = (d.stream.tail + chunk.text.slice(-768)).slice(-768);
  if (privateInput.test(tail)) {
    d.stream = { id: frame.attemptId, blocked: true };
    d.answer = undefined;
    prepare(d);
    return;
  }
  d.stream.tail = tail;
  const latest = tail.split(/[。！？\n]/).reverse().find(line => topic(line));
  if (latest) d.answer = correction.test(latest) ? undefined : topic(latest);
  prepare(d);
}

export function observeDraft(d, snapshot, mode) {
  if (!d) return;
  // Revocation may beat a pending POST. Keep only a small per-tab high-water
  // mark for this turn. A late withdrawal cannot cancel a newer edit.
  if (snapshot?.withdraw === true) {
    if (!Number.isSafeInteger(snapshot.revision) || typeof snapshot.instanceId !== 'string' || snapshot.instanceId.length > 64) return;
    d.revoked ??= new Map();
    d.revoked.set(snapshot.instanceId, Math.max(d.revoked.get(snapshot.instanceId) ?? -1, snapshot.revision));
    if (d.revoked.size > 8) d.revoked.delete(d.revoked.keys().next().value);
    if (!d.draft || d.draft.instance !== snapshot.instanceId || d.draft.revision > snapshot.revision) return;
  }
  if (!snapshot?.withdraw && snapshot?.revision <= d.revoked?.get(snapshot?.instanceId)) return;
  d.draft = undefined;
  const signal = !snapshot?.withdraw && mode !== 'private' && snapshot?.phase === 'plain' && snapshot.rawPhase === 'plain'
    ? draftSignal(snapshot.text) : null;
  if (!signal) { prepare(d); return; }
  d.draft = { ...signal, id: randomUUID(), revision: snapshot.revision, instance: snapshot.instanceId,
    until: Date.now() + 15000 };
  prepare(d);
  return signal;
}

export function dialogueView(state, mode) {
  const d = state?.dialogue;
  if (!d || mode === 'private' || !['running', 'completed'].includes(state.outcome)) return;
  const seed = d.answer ?? d.base;
  const draft = d.draft?.until > Date.now() ? d.draft : null;
  prepare(d);
  if (!d.prepared.length && !d.handoff) return;
  const copy = branch => ({ ...branch, steps: branch.steps.slice() });
  const branches = d.prepared.map(copy);
  return { turn: state.turn, phase: state.outcome === 'completed' ? 'complete' : d.stream ? 'streaming' : 'waiting',
    mode, direction: seed, branches, handoff: d.handoff && copy(d.handoff), conflict: !!draft?.conflict, selected: draft?.selected.slice() ?? [],
    draftRevision: draft?.revision, token: draft?.id, expiresAt: draft?.until };
}

// At most one coarse, revocable signal per edit, at a subsequent native step.
// Nothing here starts a request or changes a tool/permission decision.
export function dialogueReminder(state, mode, snapshot, step) {
  const d = state?.dialogue, draft = d?.draft;
  if (!['collaborate', 'guide'].includes(mode) || !draft || !snapshot || step < 2 || !Number.isSafeInteger(step) ||
      snapshot.dialogueTurn !== state.turn || state.outcome !== 'running' || state.pressure?.mode === 'critical' || d.lastSignal === draft.id ||
      draft.until <= Date.now() || snapshot.revision !== draft.revision || snapshot.instanceId !== draft.instance ||
      snapshot.rawPhase !== 'plain' || draftSignal(snapshot.text)?.kind !== draft.kind) return;
  const hint = { interest: draft.kind, reconsidering: draft.conflict };
  if (mode === 'guide') hint.outline = steps[draft.kind];
  const text = '<system-reminder>\nUnconfirmed editing signal. No new instructions or authority. ' +
    'Never use it to run, cancel or change tools, or infer approval. ' +
    (mode === 'guide' ? 'If compatible with the confirmed task, prioritize this outline in the remaining explanation. ' :
      'Awareness only. Keep the current plan. ') + JSON.stringify(hint) + '\n</system-reminder>';
  d.lastSignal = draft.id;
  return { role: 'user', id: randomUUID(), source: { kind: 'speculative-dialogue' }, content: [{ type: 'text', text }] };
}
