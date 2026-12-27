import { setTimeout as delay } from 'node:timers/promises';
import { classifyAction } from './future-memory.js';

// Pressure is the host's last observed prompt size. Never add it up across
// requests. A decrease, model change or a smaller window starts a new trend.
export function forecastPressure(reading, previous, route) {
  const used = reading?.pressureTokens, capacity = reading?.contextWindow;
  if (!Number.isSafeInteger(used) || used < 0 || !Number.isSafeInteger(capacity) || capacity < 1) return;
  const growth = previous?.capacity === capacity && previous.route === route
    ? Math.max(0, used - previous.used) : 0;
  const forecast = used + growth;
  const mode = used >= capacity * 0.9 ? 'critical'
    : used >= capacity * 0.7 && forecast >= capacity * 0.85 ? 'prepare'
    : used >= capacity * 0.8 ? 'prepare' : 'normal';
  return { used, capacity, growth, forecast, mode, route };
}

const sensitive = /(?:password|passwd|secret|bearer|token|api[-_ ]?key|密钥|密码|口令|私钥|验证码|-----BEGIN|https?:|@|[<>]|\x60|\d{10}|[a-z0-9_=-]{32,})/i;
const queryPattern = /(?:上次(?:的)?(?:对话|会话|讨论|聊天)?|之前的(?:讨论|会话|对话)|其他会话|聊天记录|previous (?:chat|discussion|session)|session history)[^「“"\n]{0,24}[「“"]([\p{L}\p{N}][\p{L}\p{N} ._-]{1,47})[」”"]/iu;

export function recallQuery(text) {
  if (typeof text !== 'string' || text.length > 512 || sensitive.test(text)) return;
  const query = queryPattern.exec(text)?.[1]?.trim();
  if (query && query.length >= 2 && !/^\d+$/.test(query)) return query;
}

// Filter before ranking and verify every returned record again. Only the
// current surface of an explicitly requested topic is eligible, even when
// coarse cross-workspace learning is enabled.
export async function searchPrior(service, header, query, signal) {
  const { id, cwd } = header;
  const request = {
    query, limit: 6, sessionFilters: [{ kind: 'cwd', values: [cwd] }],
    eventFilters: [{ kind: 'surface', values: ['current'] },
      { kind: 'type', values: ['user/message', 'assistant/message'] }],
  };
  let page;
  try {
    page = await service.searchSessions(request, { signal });
  } catch (error) {
    // The first request can overlap DSH persisting the newly claimed turn.
    // Keep the original deadline and scope. Never retry denial or index errors.
    if (signal.aborted || error?.code !== 'SESSION_QUERY_PERSISTENCE_FAILED' ||
        !/did not stabilize/i.test(error.message)) throw error;
    await delay(300, undefined, { signal });
    page = await service.searchSessions(request, { signal });
  }
  const results = [];
  if (signal.aborted || !Array.isArray(page?.items)) return results;
  for (const item of page.items.slice(0, 6)) {
    const sessionId = item?.header?.id, hit = item?.bestMatch;
    if (item?.header?.cwd !== cwd || sessionId === id || typeof sessionId !== 'string' ||
        !/^[a-zA-Z0-9_.:-]{1,128}$/.test(sessionId) || results.some(r => r.sessionId === sessionId) ||
        hit?.sessionId !== sessionId || hit.surface !== 'current' ||
        !['user/message', 'assistant/message'].includes(hit.type) ||
        !Number.isSafeInteger(hit.seq) || hit.seq < 0 || typeof hit.snippet !== 'string' ||
        hit.snippet.length > 2048 || sensitive.test(hit.snippet)) continue;
    const snippet = hit.snippet.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
    const index = snippet.toLowerCase().indexOf(query.toLowerCase());
    if (index < 0) continue;
    const start = Math.max(0, index - 60);
    const excerpt = snippet.slice(start, start + 180);
    results.push({ sessionId, seq: hit.seq, type: hit.type, excerpt, action: classifyAction(excerpt) });
    if (results.length >= 3) break;
  }
  return results;
}

// Serialize only locally generated fields and previously validated names.
// Prior conversation text stays out of model requests and diagnostics.
export function contextBrief(plan) {
  if (plan.pressure?.mode === 'critical') return;
  const compact = plan.pressure?.mode === 'prepare';
  const active = plan.trajectory?.taken;
  const data = {
    ...(active ? { continuation:active.key, checklist:active.checks.slice(0,compact?2:5),
      ...(active.skill?{matchedSkill:active.skill}:{}), ...(!compact && {available:active.tools,cases:active.cases,waves:active.waves,pattern:active.steps}) } : {}),
    ...(plan.trajectory?.previous?.interrupted ? {resumeInterrupted:true} : {}),
    ...(plan.receipt ? { handoff: plan.receipt.task, verify: plan.receipt.checks,
      ...(!compact && { prior: plan.receipt.context }) } : {}),
    task: plan.task ?? 'other', day: plan.date,
    skills: plan.skills.slice(0, compact ? 1 : 2),
    possibleTools: (plan.fallback?.alternatives ?? plan.candidates.map(c => c.name)).slice(0, compact ? 1 : 3) };
  if (plan.next) data.nextTask = plan.next.task;
  if (!compact) {
    if (plan.resumeTask) data.resume = { task: plan.resumeTask.task, version: plan.resumeTask.version, reason: plan.resumeTask.reason };
    if (plan.routes?.length) data.recommended = plan.routes[0].capability;
    if (plan.project?.unresolved.length) data.checks = plan.project.unresolved;
    data.project = plan.projects;
    if (plan.recovery) data.previousSteps = plan.recovery.tools;
    if (plan.impact?.tests.length) data.coverageToReview = plan.impact.tests.length;
    data.pastPattern = plan.routine?.tools;
    data.stages = plan.stages.slice(0, 4);
    if (plan.team) data.proposedRoles = plan.team.roles;
    if (plan.receipt && plan.workflow?.source === 'confirmed-handoff') data.workflow = plan.workflow.steps;
  }
  if (plan.priorActions?.length) data.priorActions = plan.priorActions.slice(0, compact ? 1 : 3);
  const budget = compact ? 160 : 480;
  const fitted = {};
  for (const [key, value] of Object.entries(data)) {
    if (value == null || (Array.isArray(value) && !value.length)) continue;
    fitted[key] = value;
    if (JSON.stringify(fitted).length > budget) delete fitted[key];
  }
  return JSON.stringify(fitted);
}
