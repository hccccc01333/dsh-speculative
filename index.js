import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { fileURLToPath } from 'node:url';
import { ReuseStore } from './src/store.js';
import { createReuseService, definitionFingerprint } from './src/reuse.js';
import { ReadHistory } from './src/read-history.js';
import { ToolNgramPredictor, tokenFromToolResult } from './src/sequence-predictor.js';
import { DraftStore } from './src/draft-store.js';
import { createDraftIngress } from './src/draft-ingress.js';
import { createPrefetcher, createSpeculationGuard, speculation } from './src/prefetch.js';
import { createSearchReuseCache } from './src/execution/search-reuse.js';
import { createToolPreviewCache } from './src/execution/tool-preview-cache.js';
import { previewFromStreamedToolCall, streamPreviewKey } from './src/execution/stream-tool-preview.js';
import { SpecBox } from './src/prediction/specbox.runtime.js';
import { canonicalArgs, isReadArgs, projectReadValue } from './src/derive.js';
import { realpath } from 'node:fs/promises';
import { gitHead, planPwshGitLog } from './src/git-log.js';
import { packageSignal } from './src/prediction/workspace-links.js';
import { deriveHistoryCandidates, projectMaterial } from './src/intent-rules.js';
import { sha256Text } from './src/hash.js';
import { filePathFromArguments } from './src/stream-args.js';
import { createGitReuseService } from './src/git-reuse.js';
import { createGitPrefetcher } from './src/git-prefetch.js';
import { FeedbackStore } from './src/feedback.js';
import { readPackageVersion } from './src/package-version.runtime.js';
import { InteractionEventBus } from './src/interaction/events.runtime.js';
import { InteractionRevisionManager } from './src/interaction/revision-manager.runtime.js';
import { createToolInteractionObserver } from './src/interaction/tool-observer.runtime.js';
import { createInteractionLifecycleObservers } from './src/interaction/lifecycle-observer.runtime.js';
import { createIdlePreparer } from './src/interaction/idle-preparer.runtime.js';
import { IntentMemoryStore } from './src/prediction/intent-memory.runtime.js';
import { SessionPredictionStore } from './src/prediction/session-predictions.runtime.js';
import { SuggestionFeedbackTracker } from './src/interaction/suggestion-feedback.runtime.js';
import { createHarnessPrediction } from './src/prediction/harness-runtime.js';
import { FutureMemory, classifyAction } from './src/prediction/future-memory.js';
import { WorkflowLibrary } from './src/prediction/workflow-library.js';
import { CognitiveGuide } from './src/prediction/cognitive.js';
import { FutureCanvas, matchesDirection } from './src/planning/future-canvas.js';
import { IntentPreparationEngine } from './src/planning/intent-preparer.runtime.js';
import { createModelStreamObserver } from './src/interaction/model-observer.runtime.js';
import { createPredictionRuntime } from './src/prediction/runtime.runtime.js';
import { TrajectoryPredictor, SharedTrajectoryGraph } from './src/prediction/trajectory-predictor.runtime.js';
import { AdaptiveController } from './src/learning/adaptive-controller.runtime.js';
import { BudgetManager } from './src/learning/adaptive.runtime.js';
import { modelPrompts } from './src/prediction/model-prompt.js';
import { CostAccountant, usageFromFrame } from './src/learning/cost-accounting.runtime.js';
import { createPlanningRuntime } from './src/planning/runtime.runtime.js';
import { ReadOnlyToolRegistry } from './src/execution/read-only-registry.runtime.js';
import { DshToolAdapter } from './src/execution/tool-adapter.runtime.js';
import { TransactionManager } from './src/execution/transaction.runtime.js';
import { taskIdFor } from './src/planning/planner.runtime.js';
import { buildDiagnostics, DiagnosticsRecorder } from './src/diagnostics.runtime.js';
import { validateFinalIntent } from './src/verification/final-intent.runtime.js';
import { rollbackAction } from './src/verification/rollback.runtime.js';
import { AsyncScheduler } from './src/execution/scheduler.runtime.js';
import { createScheduledToolExecutor } from './src/execution/tool-scheduler.runtime.js';

export const name = 'dsh-speculative';
export const inject = ['tools'];

const pluginDir = path.dirname(fileURLToPath(import.meta.url));
const VERSION = readPackageVersion(new URL('./package.json', import.meta.url));
const MAX_STREAM_ARGS = 32768;
const MAX_STREAM_CALLS = 64;
const MAX_STREAM_ATTEMPTS = 128;
const FINAL_INTENT_CAPABILITIES = Object.freeze([
  'workspace.resolve', 'files.list', 'git.log', 'git.status', 'git.diff', 'git.show', 'file.read', 'files.search',
]);

function integer(value, fallback, min, max) {
  return Number.isInteger(value) && value >= min && value <= max ? value : fallback;
}

function buildIntentSlotHints(tools) {
  const hints = {};
  let readSlots;
  try {
    readSlots = tools?.get?.('read')?.parameters?.required;
  } catch {
    readSlots = undefined;
  }
  if (Array.isArray(readSlots)) {
    const slots = readSlots.filter((slot) => typeof slot === 'string' && slot.length > 0);
    if (slots.length > 0) hints['file.read'] = slots;
  }
  let grepSlots;
  try {
    grepSlots = tools?.get?.('grep')?.parameters?.required;
  } catch {
    grepSlots = undefined;
  }
  if (Array.isArray(grepSlots)) {
    const slots = grepSlots
      .filter((slot) => typeof slot === 'string' && slot.length > 0)
      .map((slot) => (slot === 'pattern' ? 'query' : slot));
    if (slots.length > 0) hints['files.search'] = slots;
  }
  return hints;
}

function numberInRange(value, fallback, min, max) {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
    ? value
    : fallback;
}

export function readConfig(raw) {
  const config = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: config.enabled !== false,
    maxEntries: integer(config.maxEntries, 512, 1, 100000),
    ttlMs: integer(config.ttlMs, 600000, 1000, 86400000),
    maxFileBytes: integer(config.maxFileBytes, 4194304, 1, 2147483647),
    maxValueChars: integer(config.maxValueChars, 524288, 1, 2147483647),
    draftEnabled: config.draftEnabled !== false,
    maxCandidates: integer(config.maxCandidates, 3, 1, 20),
    maxDraftChars: integer(config.maxDraftChars, 8192, 1, 65536),
    maxDraftSessions: integer(config.maxDraftSessions, 64, 1, 1024),
    prefetchEnabled: config.prefetchEnabled !== false,
    maxPrefetch: integer(config.maxPrefetch, 2, 1, 8),
    prefetchTimeoutMs: integer(config.prefetchTimeoutMs, 3000, 200, 60000),
    inFlightWaitMs: integer(config.inFlightWaitMs, 25, 0, 200),
    historyEnabled: config.historyEnabled !== false,
    historyLimit: integer(config.historyLimit, 2, 1, 8),
    historyPerSession: integer(config.historyPerSession, 16, 1, 256),
    sequenceEnabled: config.sequenceEnabled !== false,
    sequenceMinCount: integer(config.sequenceMinCount, 2, 1, 100),
    sequenceMinConfidence: numberInRange(config.sequenceMinConfidence, 0.5, 0, 1),
    ngramOrder: integer(config.ngramOrder, 2, 1, 3),
    streamPrefetchEnabled: config.streamPrefetchEnabled !== false,
    gitPrefetchEnabled: config.gitPrefetchEnabled !== false,
    retainCompatibleJobs: config.retainCompatibleJobs !== false,
    smallFileBytes: 96 * 1024,
    regionReuse: ['off', 'shadow', 'verified'].includes(config.regionReuse) ? config.regionReuse : 'verified',
    nextIntentMode: ['off', 'shadow', 'local', 'model'].includes(config.nextIntentMode) ? config.nextIntentMode : 'local',
    idlePrepare: config.idlePrepare !== false,
    proactiveHints: config.proactiveHints === true,
    dialogueMode: ['private', 'collaborate', 'guide'].includes(config.dialogueMode) ? config.dialogueMode : 'local',
    harnessContext: config.harnessContext === true,
    sharedHistory: config.sharedHistory === true,
    historySearch: config.historySearch === true,
    predictivePruning: config.predictivePruning === true,
    workspaceGroups: Array.isArray(config.workspaceGroups) ? config.workspaceGroups : [],
    attributionMode: config.attributionMode === 'shadow' ? 'shadow' : 'active',
    extraModelCallsPerTurn: integer(config.extraModelCallsPerTurn, 0, 0, 100),
    networkPrediction: config.networkPrediction === true,
    persistentLearning: config.persistentLearning === true,
    maxCommandEntries: integer(config.maxCommandEntries, 256, 1, 100000),
    commandTtlMs: integer(config.commandTtlMs, 300000, 1000, 86400000),
    graphEnabled: config.graphEnabled !== false,
    searchReuseEnabled: config.searchReuseEnabled === true,
    getPreviewVersion: typeof config.getPreviewVersion === 'function' ? config.getPreviewVersion : null,
    tokenInputPricePerMillion: numberInRange(config.tokenInputPricePerMillion, 0, 0, 1000000),
    tokenOutputPricePerMillion: numberInRange(config.tokenOutputPricePerMillion, 0, 0, 1000000),
    maxSessionTokens: integer(config.maxSessionTokens, 500000, 1, 1000000000),
    maxSessionCostUsd: numberInRange(config.maxSessionCostUsd, 5, 0, 1000000),
    mcpReadOnlyTools: Array.isArray(config.mcpReadOnlyTools)
      ? config.mcpReadOnlyTools
          .filter((name) => typeof name === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(name))
          .filter((name) => !['pwsh', 'bash', 'shell', 'terminal', 'exec', 'run_code', 'write', 'edit', 'delete', 'remove', 'create', 'move', 'rename'].includes(name))
          .slice(0, 32)
      : [],
    auditFile: typeof config.auditFile === 'string' ? config.auditFile : ''
  };
}

export function apply(ctx, rawConfig) {
  const config = readConfig(rawConfig);
  if (!config.enabled) return;

  const interactionBus = new InteractionEventBus();
  const intentSlotHints = buildIntentSlotHints(ctx.tools);
  const interactionRevisions = new InteractionRevisionManager({
    bus: interactionBus,
    maxSessions: config.maxDraftSessions,
    slotHints: intentSlotHints
  });
  const interactionLifecycle = createInteractionLifecycleObservers({
    bus: interactionBus,
    revisions: interactionRevisions,
  });
  const planningRuntime = createPlanningRuntime({ maxSessions: config.maxDraftSessions });
  const intentMemory = new IntentMemoryStore({ maxSessions: config.maxDraftSessions });
  const draftPreviewMemory = new IntentMemoryStore({ maxSessions: 16 });
  const sessionPredictions = new SessionPredictionStore({ maxSessions: config.maxDraftSessions });
  const suggestionFeedback = new SuggestionFeedbackTracker();
  const future = new FutureMemory(config.maxDraftSessions);
  const workflows = new WorkflowLibrary(() => getService('storageDomain'));
  const memoryEnabled = () => dashboardSettings.localLearning && !['off', 'shadow'].includes(config.nextIntentMode);
  const guidance = new CognitiveGuide(config.maxDraftSessions);
  const canvas = new FutureCanvas(config.maxDraftSessions);
  const intentEngine = new IntentPreparationEngine({ maxSessions: config.maxDraftSessions, lookup: id => store.get(id) });
  const activeSessionIds = new Set();
  function markActive(id) {
    if (typeof id !== 'string' || !id) return;
    activeSessionIds.delete(id);
    activeSessionIds.add(id);
    while (activeSessionIds.size > config.maxDraftSessions) activeSessionIds.delete(activeSessionIds.values().next().value);
  }
  const lastConfirmedDraft = new Map();
  // Weak ownership keeps draft progress bounded by the draft store.
  const preparedReads = new WeakMap();
  const retainedDrafts = new WeakSet();
  ctx.effect(() => () => planningRuntime.close());
  const transactions = new TransactionManager({ maxTransactions: config.maxDraftSessions * 2 });
  const searchReuse = createSearchReuseCache({ ttlMs: 3000, maxEntries: 64 });
  const toolPreviews = createToolPreviewCache({ ttlMs: 3000, maxEntries: 64 });
  const specbox = new SpecBox({ maxEntries: 64, maxCost: 64, defaultTtlMs: 5000 });
  // A file stat, directory mtime or Git HEAD cannot cover the inputs of a
  // workspace query. Only a trusted embedder can supply a complete scope
  // version (including workspace identity, permissions and tool inputs).
  const previewVersion = (agent, toolName, args, definition) => {
    if (!config.getPreviewVersion || !agent?.id || (toolName === 'grep' && !config.searchReuseEnabled)) return null;
    try {
      const tool = definition ?? ctx.tools.get?.(toolName, agent);
      if (tool?.name !== toolName) return null;
      const version = config.getPreviewVersion({ agent, toolName, args });
      if (typeof version !== 'string' || !version.trim()) {
        // The formal path never waits for a provider.
        if (version instanceof Promise) void version.catch(() => {});
        return null;
      }
      return sha256Text(JSON.stringify([definitionFingerprint(tool), version]));
    } catch {
      return null;
    }
  };
  const committedHits = { read: 0, git: 0 };
  const noteFormalService = (exec, service) => {
    const agentId = exec?.agent?.id;
    const callId = typeof exec?.callId === 'string' ? exec.callId : typeof exec?.id === 'string' ? exec.id : exec?.__specCallId;
    if (typeof agentId === 'string' && typeof callId === 'string') predictionRuntime?.noteService?.(agentId, callId, service);
  };
  let dropPrefetchedCache = null;
  const lastPlainRevision = new Map();
  const rollbackStats = {};
  const applyRollback = (failure, sessionId) => {
    const action = rollbackAction(failure);
    rollbackStats[failure] = (rollbackStats[failure] ?? 0) + 1;
    if (action.dropPrefetchedCache) dropPrefetchedCache?.(sessionId, failure);
    return action;
  };
  const handleFailure = (failure, sessionId) => {
    const action = applyRollback(failure, sessionId);
    if (action.clearStaged && typeof sessionId === 'string' && sessionId.length > 0) {
      try {
        transactions.abortBySession(sessionId, failure);
      } catch {
        // Rollback cleanup must never throw into the failing path.
      }
    }
    return action;
  };
  const unsubscribeTransactions = interactionBus.subscribe((event) => {
    try {
      const payload = event.payload ?? {};
      if (event.type === 'draft.changed') {
        if (payload.phase === 'plain') {
          if (typeof payload.text === 'string' && payload.text.trim().length > 0) {
            const existing = transactions.openForSession(event.sessionId);
            const submittingSameRevision = (payload.rawPhase === 'submitting' || payload.rawPhase === 'sending')
              && existing && existing.revision === event.revision;
            if (submittingSameRevision) {
              // A rawPhase transition on the same final revision must not supersede the staged results it is about to submit.
              lastPlainRevision.set(event.sessionId, event.revision);
            } else {
              applyRollback('user-changed-intent', event.sessionId);
              lastPlainRevision.set(event.sessionId, event.revision);
              transactions.begin({ sessionId: event.sessionId, revision: event.revision, taskIds: [] });
            }
          } else {
            applyRollback('draft-cancelled', event.sessionId);
            lastPlainRevision.delete(event.sessionId);
            transactions.abortBySession(event.sessionId, 'empty-draft');
          }
        } else if (payload.rawPhase !== 'submitting' && payload.rawPhase !== 'sending') {
          applyRollback('user-changed-intent', event.sessionId);
          lastPlainRevision.delete(event.sessionId);
          transactions.abortBySession(event.sessionId, 'phase-busy');
        }
      } else if (event.type === 'draft.cancelled') {
        applyRollback('draft-cancelled', event.sessionId);
        lastPlainRevision.delete(event.sessionId);
        transactions.abortBySession(event.sessionId, 'draft-cancelled');
      } else if (event.type === 'draft.submitted') {
        const tx = transactions.openForSession(event.sessionId);
        if (tx) {
          const staged = transactions.stagedResults(tx.id);
          const stagedReads = staged
            .map((item) => {
              const value = item.value && typeof item.value === 'object' ? item.value : null;
              if (!value || typeof value.path !== 'string' || !Array.isArray(value.lines)) return null;
              return {
                path: value.path,
                offset: Number.isInteger(value.offset) && value.offset >= 1 ? value.offset : 1,
                lines: value.lines.length,
              };
            })
            .filter(Boolean);
          const stagedGitLogs = staged
            .map((item) => {
              const value = item.value && typeof item.value === 'object' ? item.value : null;
              const meta = item.meta && typeof item.meta === 'object' ? item.meta : null;
              if (!value || !value.stdout || typeof value.stdout.text !== 'string') return null;
              if (!meta || meta.kind !== 'git.log' || !Number.isInteger(meta.limit)) return null;
              return { limit: meta.limit };
            })
            .filter(Boolean);
          const stagedSearches = staged
            .map((item) => {
              const meta = item.meta && typeof item.meta === 'object' ? item.meta : null;
              if (!meta || meta.kind !== 'files.search' || typeof meta.pattern !== 'string' || meta.pattern.length === 0) return null;
              return { pattern: meta.pattern };
            })
            .filter(Boolean);
          const stagedPreviews = staged
            .map((item) => {
              const meta = item.meta && typeof item.meta === 'object' ? item.meta : null;
              if (!meta || meta.kind !== 'tool.preview' || typeof meta.tool !== 'string' || !meta.args || typeof meta.args !== 'object' || Array.isArray(meta.args)) return null;
              return { tool: meta.tool, args: meta.args };
            })
            .filter(Boolean);
          const verdict = validateFinalIntent({
            transaction: tx,
            expectedRevision: lastPlainRevision.get(event.sessionId) ?? tx.revision,
            submittedRevision: event.revision,
            intent: event.payload?.intent ?? null,
            stagedCount: staged.length,
            allowedCapabilities: FINAL_INTENT_CAPABILITIES,
            stagedReads,
            stagedGitLogs,
            stagedSearches,
            stagedPreviews,
          });
          if (verdict.allowed) {
            transactions.validate(tx.id, { currentRevision: tx.revision, allowed: true });
            for (const committed of transactions.committedResults(tx.id)) {
              const meta = committed.meta && typeof committed.meta === 'object' ? committed.meta : null;
              if (meta?.kind === 'files.search' && typeof meta.pattern === 'string' && committed.value?.isError === false) {
                if (config.searchReuseEnabled) searchReuse.remember(event.sessionId, meta.pattern, committed.value, meta.version);
              }
            }
          } else {
            const failure = verdict.reason === 'stale-submission' || verdict.reason === 'transaction-revision-mismatch'
              ? 'stale-revision'
              : 'final-intent-mismatch';
            applyRollback(failure, event.sessionId);
            transactions.abort(tx.id, verdict.reason);
          }
        }
      }
    } catch {
      // Transaction bookkeeping must never alter draft, prefetch or tool behavior.
      try {
        if (typeof event?.sessionId === 'string') handleFailure('plugin-error', event.sessionId);
      } catch {
        // Never rethrow from diagnostic rollback.
      }
    }
  });
  ctx.effect(() => () => unsubscribeTransactions());
  ctx.on('session/created', (session) => interactionLifecycle.onSession(session, 'created'));
  ctx.on('session/disposed', (session) => {
    interactionLifecycle.onSession(session, 'disposed');
    if (session?.id) {
      prompts.clear(session.id);
      clearPreparation(session.id);
      intentMemory.clear(session.id);
      draftPreviewMemory.clear(session.id);
      lastConfirmedDraft.delete(session.id);
      drafts?.clear(session.id);
      suggestionFeedback.clearSession(session.id);
      activeSessionIds.delete(session.id);
    }
  });
  // Sending locks the editor but can still fail. Only a user message that
  // actually leaves DSH's inbox can teach preferences or start a new turn.
  ctx.on('agent/inbox/claimed', ({ agent, message, turn }) => {
    const id = agent?.id;
    if (!id || message?.role !== 'user' || message.source?.kind !== 'user' || !Array.isArray(message.content)) return;
    const text = message.content.filter(b => b?.type === 'text' && typeof b.text === 'string')
      .map(b => b.text).join('\n').trim().slice(0, config.maxDraftChars);
    const key = message.id ?? turn;
    if (key != null && lastConfirmedDraft.get(id) === key) return;
    markActive(id);
    prompts.begin(agent, message, turn);
    lastConfirmedDraft.set(id, key);
    if (lastConfirmedDraft.size > config.maxDraftSessions) lastConfirmedDraft.delete(lastConfirmedDraft.keys().next().value);
    const previous = sessionPredictions.query(id);
    sessionPredictions.clear(id);
    const choice = canvas.choiceText(id, text);
    let accept;
    for (const item of canvas.ordered(id, previous?.predictions ?? [], true)) {
      if (!matchesDirection(choice, item.description)) continue;
      const hit = suggestionFeedback.naturalHit(id, item.id);
      if (memoryEnabled() && hit.weight > 0) accept = intentMemory.pendingAcceptance(id, item.id);
      break;
    }
    const run = harnessPrediction.begin(id, turn, text,
      text.length < config.maxDraftChars && message.content.every(b => b?.type === 'text' && typeof b.text === 'string'));
    if (run?.matched && guidanceEnabled() && canvas.activity(id)) canvas.activity(id).resultMatched = true;
    if (text && !/^[/!]/.test(text)) {
      if (guidanceEnabled()) confirmGuidance(id, agent, text);
      // A short acknowledgement can resolve a prediction without replacing
      // the confirmed goal or teaching a new preference.
      const concrete = text.length >= 4 || !!classifyAction(text);
      if (concrete) intentMemory.confirmSubmission(id, text);
      if (config.nextIntentMode !== 'off' && (concrete || canvas.token(id))) {
        const snapshot = intentMemory.snapshot(id);
        if (snapshot) {
          canvas.confirm(id, snapshot, intentMemory.predict(id), intentEngine.plans(id), undefined, text, turn);
          if (run?.count && guidanceEnabled() && !director(id)?.quiet && canvas.activity(id)) {
            canvas.activity(id).anticipated = run.count;
          }
        }
      }
    }
    if ((run || memoryEnabled() || canvas.activity(id)) && Number.isInteger(turn)) {
      const generation = canvas.generation(id);
      const scope = workingDirectory.ensure(agent, AbortSignal.timeout(config.prefetchTimeoutMs))
        .then(cwd => {
          const workspace = sha256Text(path.resolve(cwd));
          if (run?.bind(cwd) === false || canvas.bindWorkspace(id, generation, workspace) === false) {
            clearPreparation(id);
            intentMemory.clear(id);
            suggestionFeedback.clearSession(id);
            return;
          }
          return workspace;
        }).catch(() => undefined);
      if (memoryEnabled()) future.begin(id, turn, scope, text, () => {
        if (accept?.()) canvas.markLearned(id, generation);
      }, choice || text);
    }
    if (drafts?.get(id)?.text.trim() === text) {
      draftPreviewMemory.clear(id);
    }
  });
  ctx.on('session/event', (session, event) => {
    if (session?.id && event) prompts.observe(session.id, event);
    if (['permission/preset', 'approval/policy', 'sandbox/mode'].includes(event?.type)) {
      harnessPrediction.impact?.clear(session?.id);
      harnessPrediction.invalidateHandoffs(session?.id);
    }
    if(event?.type==='assistant/message'){
      try{harnessPrediction.committed(session,event);}catch{/* Evidence only. */}
    }
    if (event?.type === 'turn/end') {
      harnessPrediction.finish(session?.id, event.data?.turn, event.data?.reason?.kind);
      canvas.finish(session?.id, event.data?.turn, event.data?.reason?.kind);
      future.finish(session?.id, event.data?.turn, event.data?.reason?.kind);
    }
  });
  // Observe the host's lifecycle, including failures that never produced
  // a tool result. No child content or provider identifiers leave the runtime.
  // A call-local link avoids assigning simultaneous activations by arrival order.
  const delegation = new AsyncLocalStorage();
  for (const phase of ['start', 'end']) {
    ctx.on('subagent/' + phase, (info, parent) => {
      try { harnessPrediction.worker(phase, info, parent, delegation.getStore()); } catch { /* Optional observer. */ }
    });
  }
  ctx.on('agent/status', (payload) => interactionLifecycle.onAgentStatus(payload));
  let predictionRuntime = null;
  let trajectoryPredictor = null;
  // Capture the actual serving path by execution identity, including cache
  // hits without a prediction source. Never infer reuse from a ready plan.
  const serving = new WeakMap();
  ctx.on('tools/execute', async (exec, next) => {
    if (exec?.name==='subagent' && exec.host===undefined && !speculation.getStore() && config.proactiveHints) {
      const link=harnessPrediction.delegation(exec);
      if(link)return delegation.run(link,()=>next());
    }
    if (exec?.name !== 'read' || exec.host !== undefined || speculation.getStore()) return next();
    const id = exec.agent?.id;
    const activity = canvas.activity(id);
    const mark = harnessPrediction.observer(id);
    let range;
    try { harnessPrediction.impact?.formal(exec); } catch { /* optional timing */ }
    const started = performance.now();
    let ok = false;
    try {
      const result = await next();
      ok = result?.isError === false;
      if (ok && Array.isArray(result.value?.lines)) range = { start: result.value.offset, lines: result.value.lines.length };
      return result;
    } finally {
      const hit = serving.get(exec);
      serving.delete(exec);
      try {
        mark(ok ? hit?.kind ?? 'native' : 'failed', { ...range, ranges: hit?.ranges, segments: hit?.segments, source: hit?.source });
        if (ok && hit) harnessPrediction.readFeedback(exec, hit, performance.now() - started);
        harnessPrediction.impact?.settle(exec, hit, ok);
      } catch { /* telemetry only */ }
      if (canvas.activity(id) === activity && activity?.outcome === 'running') {
        const kind = ok ? hit?.kind ?? 'native' : 'failed';
        activity[kind]++;
        if (ok && hit?.source) activity.preparedHits++;
        activity.elapsedMs = (activity.elapsedMs ?? 0) + Math.round(performance.now() - started);
      }
    }
  });
  ctx.on(
    'tools/execute',
    createToolInteractionObserver({
      bus: interactionBus,
      revisions: interactionRevisions,
      onToolStarted: (sessionId, toolName, args, callId) => {
        markActive(sessionId);
        planningRuntime?.toolStarted?.(sessionId, toolName);
        predictionRuntime?.beginFormalCall?.(sessionId, callId, toolName, args);
        if (args && trajectoryPredictor && typeof trajectoryPredictor.observeTool === 'function') {
          trajectoryPredictor.observeTool(sessionId, toolName, args);
        } else {
          trajectoryPredictor?.observe(sessionId, toolName);
        }
      },
      onToolFinished: (sessionId, toolName, ok, callId) => {
        future.tool(sessionId, toolName, ok);
        planningRuntime?.toolFinished?.(sessionId, toolName, ok);
        predictionRuntime?.finishFormalCall?.(sessionId, callId, toolName, ok);
        try { intentMemory.observeTool(sessionId, toolName, ok); } catch { /* local memory best-effort */ }
      }
    })
  );

  const store = new ReuseStore({
    maxEntries: config.maxEntries,
    ttlMs: config.ttlMs
  });

  let audit = () => {};
  if (config.auditFile.length > 0) {
    let auditPath = null;
    if (path.isAbsolute(config.auditFile)) {
      auditPath = config.auditFile;
    } else {
      const stateDir = path.resolve(pluginDir, '.state');
      const candidate = path.resolve(stateDir, config.auditFile);
      const relative = path.relative(stateDir, candidate);
      if (relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))) {
        auditPath = candidate;
      }
    }
    if (auditPath) {
      let chain = mkdir(path.dirname(auditPath), { recursive: true }).catch(() => {});
      audit = (event) => {
        const line = `${JSON.stringify({ ts: new Date().toISOString(), ...event })}\n`;
        chain = chain.then(() => appendFile(auditPath, line, 'utf8')).catch(() => {});
      };
    }
  }
  const diagnosticsRecorder = new DiagnosticsRecorder({ maxEvents: 96, maxErrors: 32 });
  const writeAudit = audit;
  audit = (event) => {
    try {
      diagnosticsRecorder.recordAudit(event);
    } catch {
      // Diagnostic capture must never affect tool/prefetch behavior.
    }
    writeAudit(event);
  };
  ctx.effect(() => interactionBus.subscribe((event) => {
    try {
      const payload = event.payload ?? {};
      diagnosticsRecorder.recordEvent(event.type, {
        revision: typeof event.revision === 'number' ? event.revision : undefined,
        tool: typeof payload.tool === 'string' ? payload.tool : undefined,
        ok: typeof payload.ok === 'boolean' ? payload.ok : undefined,
        ready: event.type === 'task.graph.updated' ? payload.ready : undefined,
      });
    } catch {
      // Diagnostic capture is observational only.
    }
  }));

  const getService = (name) => (typeof ctx.get === 'function' ? ctx.get(name) : undefined);
  // DSH can mount these services after the tools plugin. Do not keep a
  // startup miss (or a disposed provider) for the lifetime of the session.
  const workingDirectory = {
    async ensure(agent, signal) {
      const cwd = await getService('workingDirectory')?.ensure?.(agent, signal);
      if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) throw new Error('workspace unavailable');
      return cwd;
    },
  };
  const agents = { get: id => getService('agents')?.get?.(id) };
  const connection = getService('connection');
  const fsService = getService('fs');
  const history = new ReadHistory({
    maxSessions: config.maxDraftSessions,
    maxPerSession: config.historyPerSession
  });
  const sequence = new ToolNgramPredictor({
    maxSessions: config.maxDraftSessions,
    maxOrder: config.ngramOrder,
    minCount: config.sequenceMinCount,
    minConfidence: config.sequenceMinConfidence
  });
  const sharedTrajectoryGraph = new SharedTrajectoryGraph({ maxEdges: 2048, maxOrder: 3 });
  trajectoryPredictor = new TrajectoryPredictor({
    maxSessions: config.maxDraftSessions,
    maxDepth: 3,
    maxOrder: 3,
    minCount: config.sequenceMinCount,
    minConfidence: config.sequenceMinConfidence,
    shared: sharedTrajectoryGraph
  });
  const adaptiveController = new AdaptiveController({
    budget: new BudgetManager({
      maxCalls: 2000,
      maxConcurrent: 4,
      maxDepth: 3,
      maxTimeMs: 600000,
      maxTokens: config.maxSessionTokens,
      maxCost: config.maxSessionCostUsd,
    })
  });
  const costAccountant = new CostAccountant({
    inputPricePerMillion: config.tokenInputPricePerMillion,
    outputPricePerMillion: config.tokenOutputPricePerMillion,
    maxSessions: config.maxDraftSessions,
  });
  const dashboardSettingsPath = config.auditFile.length > 0
    ? path.join(path.dirname(path.resolve(pluginDir, config.auditFile)), 'dashboard-settings.json')
    : null;
  let dashboardSettings = { mode: 'balanced', backgroundConcurrency: 2, allowNetworkPrediction: false, allowExtraModelPrediction: false, localLearning: true, proactiveHints: config.proactiveHints === true, dialogueMode: config.dialogueMode };
  const modelAllowed = rawConfig?.networkPrediction !== false &&
    (rawConfig?.extraModelCallsPerTurn == null || config.extraModelCallsPerTurn > 0);
  const sanitizeDashboardSettings = (value) => {
    const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    const mode = ['conservative', 'balanced', 'aggressive'].includes(source.mode) ? source.mode : 'balanced';
    const conc = Number.isInteger(source.backgroundConcurrency) ? Math.max(1, Math.min(8, source.backgroundConcurrency)) : 2;
    const modelPrompt = modelAllowed && source.modelPrompt === true && source.allowNetworkPrediction === true &&
      source.allowExtraModelPrediction === true && source.proactiveHints === true &&
      ['local', 'collaborate', 'guide'].includes(source.dialogueMode);
    const sessionPrompt = modelPrompt && source.sessionPrompt === true;
    return {
      mode,
      backgroundConcurrency: conc,
      ...(modelPrompt ? { modelPrompt:true } : {}),
      ...(sessionPrompt ? { sessionPrompt:true } : {}),
      ...(sessionPrompt && source.hostPrompt === true ? { hostPrompt:true } : {}),
      allowNetworkPrediction: source.allowNetworkPrediction === true,
      allowExtraModelPrediction: source.allowExtraModelPrediction === true,
      localLearning: source.localLearning !== false,
      proactiveHints: source.proactiveHints === true,
      dialogueMode: ['local', 'private', 'collaborate', 'guide'].includes(source.dialogueMode) ? source.dialogueMode : 'private',
    };
  };
  // Resolve scope outside the inbox hook's critical path. A newer claim,
  // privacy clear or session disposal invalidates an unfinished lookup.
  const guidanceEnabled = () => config.dialogueMode !== 'private' && config.proactiveHints && !['off', 'shadow'].includes(config.nextIntentMode);
  const prompts = modelPrompts({
    enabled: () => dashboardSettings.modelPrompt === true && guidanceEnabled(),
    sessionMode: () => dashboardSettings.sessionPrompt === true,
    hostMode: () => dashboardSettings.hostPrompt === true,
    resources(id) {
      const {pressure,reads}=harnessPrediction.resources(id);
      return {pressure,slots:Math.max(1,Math.min(dashboardSettings.backgroundConcurrency,config.maxPrefetch)-reads),
        paused:dashboardSettings.mode==='conservative',
        remainingTokens:config.maxSessionTokens-costAccountant.snapshot(id).totalTokens};
    },
    learning: () => dashboardSettings.localLearning,
    workspace: async agent => sha256Text(path.resolve(await workingDirectory.ensure(agent, AbortSignal.timeout(config.prefetchTimeoutMs)))),
    limit: config.maxDraftSessions, getAgent: agents.get, getLLM: () => getService('llm'),
    record(id, usage) {
      if (!activeSessionIds.has(id)) return;
      const recorded = costAccountant.recordModelUsage(id, usageFromFrame({ usage }));
      adaptiveController.noteUsage(id, { tokens: recorded.tokens, cost: recorded.costUsd });
    },
  });
  ctx.effect(() => () => prompts.clear());
  ctx.on('llm/stream', (options, next) => {
    try { prompts.capture(options); } catch { /* Unrecognized host headers use compact sampling. */ }
    return next();
  });
  const director = (id, learnedType) => canvas.director(id, {
    learning: memoryEnabled(), balanced: dashboardSettings.mode === 'balanced',
    budget: config.idlePrepare ? config.maxPrefetch : 0,
  }, learnedType);
  const pendingGuidance = new Map();
  function clearGuidance(id) {
    if (id === undefined) { pendingGuidance.clear(); guidance.clearAll(); }
    else { pendingGuidance.delete(id); guidance.clear(id); }
  }
  function confirmGuidance(id, agent, text) {
    const task = workingDirectory.ensure(agent, AbortSignal.timeout(config.prefetchTimeoutMs))
      .then(cwd => {
        if (pendingGuidance.get(id) === task && guidanceEnabled()) {
          guidance.confirm(id, sha256Text(cwd), text, dashboardSettings.localLearning);
        }
      }).catch(() => {
        if (pendingGuidance.get(id) === task) guidance.clear(id);
      }).finally(() => {
        if (pendingGuidance.get(id) === task) pendingGuidance.delete(id);
      });
    pendingGuidance.set(id, task);
    if (pendingGuidance.size > config.maxDraftSessions) clearGuidance(pendingGuidance.keys().next().value);
  }

  const idleAllowed = config.idlePrepare;
  const applyRuntimeMode = (mode) => {
    const cap = mode === 'conservative' ? 1 : mode === 'aggressive' ? 4 : 2;
    config.maxPrefetch = Math.min(cap, dashboardSettings.backgroundConcurrency);
    config.idlePrepare = idleAllowed && mode !== 'conservative';
    if (!config.idlePrepare) harnessPrediction.clearAll();
    if (!config.idlePrepare) {
      idlePreparer?.clearAll();
      intentEngine.clearAll();
      sessionPredictions.clearAll();
    }
    if (!dashboardSettings.localLearning) intentMemory.clearLearning();
    prefetchScheduler?.setMaxConcurrent(config.maxPrefetch);
  };
  let dashboardSettingsLoaded = Promise.resolve();
  let dashboardSettingsPersisted = false;
  if (dashboardSettingsPath) {
    dashboardSettingsLoaded = readFile(dashboardSettingsPath, 'utf8')
      .then((text) => {
        dashboardSettings = sanitizeDashboardSettings({ dialogueMode: config.dialogueMode, ...JSON.parse(text) });
        config.dialogueMode = dashboardSettings.dialogueMode;
        dashboardSettingsPersisted = true;
        config.proactiveHints = dashboardSettings.proactiveHints;
        applyRuntimeMode(dashboardSettings.mode);
      })
      .catch(() => {});
  }
  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    try { prompts.stream(agent, frame); } catch { /* Prediction is optional. */ }
    try { harnessPrediction.answer(agent, frame); } catch { /* Optional, never disrupt streaming. */ }
    if (!agent?.id || frame?.type !== 'end') return;
    const usage = usageFromFrame(frame);
    if (!usage) return;
    const recorded = costAccountant.recordModelUsage(agent.id, usage);
    try {
      adaptiveController.noteUsage(agent.id, { tokens: recorded.tokens, cost: recorded.costUsd });
    } catch {
      // Accounting must never break the model stream observer.
    }
  });
  try {
    predictionRuntime = createPredictionRuntime({
      filePath: config.persistentLearning && config.auditFile.length > 0
        ? path.resolve(pluginDir, '.state', 'prediction-history.sqlite')
        : ':memory:',
      slotHints: intentSlotHints,
      ngramModel: sequence,
      trajectoryModel: trajectoryPredictor,
      readPaths: (sessionId) => history.recent(sessionId, Math.max(config.historyLimit, 8)),
      adaptive: adaptiveController,
      extraModelCallsPerTurn: config.extraModelCallsPerTurn,
      onPredictionWrong: (sessionId) => handleFailure('prediction-wrong', sessionId)
    });
    if (predictionRuntime) ctx.effect(() => () => predictionRuntime.close());
  } catch {
    predictionRuntime = null;
  }
  const feedback = new FeedbackStore();
  const performanceStats = { trackedSavedMs: 0, trackedSavedHits: 0 };
  const trackHit = (source, sessionId, savedMs = 0, callId = null, service = 'exact') => {
    harnessPrediction.hit(source);
    feedback.noteHit(source, sessionId);
    if (typeof callId === 'string') predictionRuntime?.noteService?.(sessionId, callId, service);
    if (typeof savedMs === 'number' && savedMs > 0) {
      performanceStats.trackedSavedMs += savedMs;
      performanceStats.trackedSavedHits += 1;
    }
  };
  let sequencePrefetcher = null;
  let streamPrefetcher = null;
  let idlePreparer = null;
  const idlePreparation = { mode: 'off', candidates: 0, queued: 0, shadowed: 0, errors: 0 };
  let gitPrefetcher = null;
  let prefetchScheduler = null;
  let sequenceRevision = 0;
  let streamRevision = 0;
  const searchInFlight = new Set();
  const streamStates = new Map();
  const streamJobsBySession = new Map();
  const resolvePath = async (agent, signal, filePath) =>
    path.resolve(await workingDirectory.ensure(agent, signal), filePath);
  const fsVersion = fsService
    ? async (agent, filePath, signal) => {
        try {
          const target = await fsService.resolve(filePath, signal ? { signal } : undefined);
          const info = await fsService.stat(target, signal);
          if (!info || info.type !== 'file' || typeof info.version !== 'string' || info.version.length === 0) {
            return null;
          }
          return String(info.version);
        } catch (error) {
          if (signal?.aborted) throw error;
          return null;
        }
      }
    : undefined;
  const fsIdentity = fsService
    ? async (agent, filePath, signal) => {
        try {
          const target = await fsService.resolve(filePath, signal ? { signal } : undefined);
          return typeof target?.targetKey === 'string' && target.targetKey.length > 0
            ? target.targetKey
            : null;
        } catch (error) {
          if (signal?.aborted) throw error;
          return null;
        }
      }
    : undefined;

  const service = createReuseService({
    store,
    maxFileBytes: config.maxFileBytes,
    maxValueChars: config.maxValueChars,
    regionReuse: config.regionReuse,
    audit,
    resolvePath,
    fsVersion,
    fsIdentity,
    validateTask: (entry, exec) => harnessPrediction.impact?.validateTask(entry, exec),
    onNative: (exec, ms) => harnessPrediction.readFeedback(exec, null, ms),
    onServe: (exec, kind, source, segments, ranges) => serving.set(exec, { kind, source, segments, ranges }),
    onRead: (agentId, filePath) => {
      history.record(agentId, filePath);
    },
    onHit: (source, sessionId, savedMs, callId, service) => trackHit(source, sessionId, savedMs, callId, service ?? 'exact'),
    onStore: (source, sessionId) => feedback.noteStore(source, sessionId),
    onStale: (sessionId) => handleFailure('file-modified', sessionId)
  });
  const revalidatePlans = (sessionId, signal) => intentEngine.revalidate(sessionId, async (id, file) => {
    const agent = agents?.get?.(sessionId);
    const definition = agent && ctx.tools.get?.('read', agent);
    const valid = definition && await service.validateReference({ agent, definition, signal }, id, file);
    if (!valid && !signal?.aborted) store.drop(id);
    return valid;
  });

  const harnessPrediction = createHarnessPrediction({
    config, learning: memoryEnabled, tools: ctx.tools, getService, audit,
    getDraft: id => drafts?.get(id),
    store, versionOf: fsVersion, validate: service.validateReference,
    getAgent: id => {
      const agent = agents.get(id);
      if (agent?.session && getService('workingDirectory')?.host?.(agent.session) !== undefined) return;
      return agent;
    },
    cwdOf: workingDirectory.ensure, drop: (id, source) => store.dropPrefetched(id, source),
    schedule: (snapshot, candidates) => prefetcher?.schedule(snapshot, candidates),
  });
  ctx.provide?.('speculativePrediction', harnessPrediction.api);
  // Cordis may return a new proxy on every get(). Track actual service changes.
  ctx.on('internal/service', name => {
    if (name === 'sessionQuery') harnessPrediction.revokeHistory();
    if (['tools', 'workingDirectory', 'agents', 'fs', 'permission'].includes(name)) {
      harnessPrediction.impact?.clearAll();
      harnessPrediction.invalidateHandoffs();
    }
  });
  ctx.on('tools/change', () => {
    harnessPrediction.impact?.clearAll();
    harnessPrediction.invalidateHandoffs();
  });
  ctx.on('agent/pre-step', async (event, next) => {
    const decision = await next();
    try { return await harnessPrediction.preStep(event, decision); } catch { return decision; }
  }, { prepend: true });
  ctx.on('tools/result', (exec, result) => {
    if (speculation.getStore()) return;
    prompts.tool(exec, result);
    try { harnessPrediction.observe(exec, result); } catch { /* host evidence is optional */ }
  });
  function clearPreparation(sessionId) {
    harnessPrediction.clear(sessionId);
    future.clear(sessionId);
    clearGuidance(sessionId);
    canvas.clear(sessionId);
    idlePreparer?.clear(sessionId);
    intentEngine.clearSession(sessionId);
    sessionPredictions.clear(sessionId);
    prefetcher?.cancelSession(sessionId);
    sequencePrefetcher?.cancelSession(sessionId);
    streamPrefetcher?.cancelSession(sessionId);
    store.dropAgent(sessionId);
  }
  ctx.effect(() => () => {
    const closing = Promise.allSettled([harnessPrediction.close(), workflows.close()]);
    future.clearAll();
    clearGuidance();
    canvas.clearAll();
    intentEngine.clearAll();
    prefetcher?.cancelAll();
    sequencePrefetcher?.cancelAll();
    streamPrefetcher?.cancelAll();
    return closing;
  });
  dropPrefetchedCache = (sessionId, failure) => {
    // The composer resets after submission. Only discard speculative draft
    // work here, not live idle evidence or the just-committed read it needs.
    const keep = new Set();
    if (['draft-cancelled', 'user-changed-intent', 'final-intent-mismatch', 'stale-revision'].includes(failure)) {
      for (const ref of intentEngine.readyReferences(sessionId)) keep.add(ref);
      for (const ref of harnessPrediction.impact?.references(sessionId) ?? []) keep.add(ref);
      const tx = transactions.latestCommittedForSession(sessionId);
      if (tx && failure === 'draft-cancelled') {
        for (const { meta } of transactions.committedResults(tx.id)) {
          if (meta?.kind === 'read') keep.add(meta.resultRef);
        }
      }
    }
    let dropped = store.dropPrefetched(sessionId, null, keep);
    try {
      if (commandStore && typeof commandStore.dropPrefetched === 'function') {
        dropped += commandStore.dropPrefetched(sessionId);
      }
    } catch {
      // Cache invalidation must never affect draft lifecycle handling.
    }
    try {
      searchReuse.dropSession(sessionId);
    } catch {
      // Search cache invalidation is best-effort.
    }
    try {
      toolPreviews.dropSession(sessionId);
    } catch {
      // Stream preview invalidation is best-effort.
    }
    try {
      specbox.dropSession(sessionId);
    } catch {
      // SpecBox invalidation is best-effort.
    }
    return dropped;
  };

  prefetchScheduler = new AsyncScheduler({ maxConcurrent: Math.max(2, config.maxPrefetch), maxQueued: 64 });
  ctx.effect(() => () => prefetchScheduler?.close('plugin disposed', { abortActive: false }));
  ctx.on('tools/execute', async (exec, next) => {
    try {
      return await next();
    } catch (error) {
      const agentId = exec?.agent?.id;
      if (typeof agentId === 'string' && agentId.length > 0) {
        const message = String(error?.message ?? '');
        if (error?.code === 'WRITE_SIDE_EFFECT_BLOCKED' || /not authorized|shell-or-write-tool-denied/i.test(message)) {
          handleFailure('permission-revoked', agentId);
        } else if (/timed out|timeout/i.test(message)) {
          handleFailure('tool-timeout', agentId);
        }
      }
      throw error;
    }
  });
  ctx.on('tools/execute', (exec, next) => {
    if (!exec || speculation.getStore() || exec.host !== undefined) return next();
    const toolName = exec.definition?.name;
    if (exec.name !== toolName || !['grep', 'glob', 'files.list', 'git.status', 'git.diff', 'git.show'].includes(toolName)) return next();
    let args = exec.arguments;
    if (typeof args === 'string') {
      try { args = JSON.parse(args); } catch { return next(); }
    }
    if (!args || typeof args !== 'object' || Array.isArray(args) || exec.signal?.aborted) return next();
    const version = previewVersion(exec.agent, toolName, args, exec.definition);
    if (!version) return next();
    const preview = toolPreviews.lookup(exec.agent.id, toolName, args, version);
    const hit = preview ?? (toolName === 'grep' ? searchReuse.lookup(exec.agent.id, args, version) : null);
    if (!hit) return next();
    noteFormalService(exec, 'exact');
    harnessPrediction.mark(exec.agent.id, toolName.startsWith('git.') ? 'git-hit' : 'search-hit');
    audit({ event: preview ? 'stream-preview-hit' : 'search-hit', tool: toolName, target: sha256Text(preview ? JSON.stringify(args) : args.pattern).slice(0, 12) });
    return hit;
  });
  ctx.on('tools/execute', async (exec, next) => {
    if (!exec || speculation.getStore() || exec.host !== undefined) return next();
    const agentId = exec.agent?.id;
    if (typeof agentId !== 'string' || agentId.length === 0) return next();
    let args = exec.arguments;
    if (typeof args === 'string') {
      try { args = JSON.parse(args); } catch { return next(); }
    }
    const latest = transactions.latestCommittedForSession(agentId);
    if (!latest) return next();
    const committed = transactions.committedResults(latest.id);
    if (exec.name === 'read' && exec.definition?.name === 'read') {
      if (!isReadArgs(args)) return next();
      let requested;
      try {
        requested = typeof resolvePath === 'function'
          ? await resolvePath(exec.agent, exec.signal, args.file_path)
          : args.file_path;
      } catch {
        return next();
      }
      for (const item of committed) {
        const meta = item.meta;
        if (meta?.kind !== 'read' || !Number.isSafeInteger(meta.resultRef)) continue;
        if (!await service.validateReference(exec, meta.resultRef, requested)) continue;
        const value = store.get(meta.resultRef)?.value;
        if (!value) continue;
        const start = Number.isInteger(args.offset) && args.offset >= 1 ? args.offset : 1;
        const totalLines = Number.isInteger(value.totalLines) ? value.totalLines : (Array.isArray(value.lines) ? value.lines.length : 0);
        const fullLimit = Math.max(1, totalLines - start + 1);
        const incoming = {
          ...args,
          offset: start,
          limit: Number.isInteger(args.limit) && args.limit >= 1 ? args.limit : fullLimit,
        };
        const projected = projectReadValue(value, incoming);
        if (projected === null) continue;
        const exactCommitted = incoming.offset === value.offset && Array.isArray(value.lines) && projected.lines.length === value.lines.length;
        if (!exactCommitted && config.regionReuse === 'off') continue;
        if (!exactCommitted && config.regionReuse === 'shadow') {
          audit({ event: 'region-shadow', tool: 'read', source: 'committed', target: sha256Text(requested).slice(0, 12) });
          continue;
        }
        committedHits.read += 1;
        serving.set(exec, { kind: exactCommitted ? 'exact' : 'range', source: 'draft' });
        noteFormalService(exec, exactCommitted ? 'exact' : 'derived');
        audit({ event: 'committed-read-hit', target: sha256Text(requested).slice(0, 12), kind: exactCommitted ? 'exact' : 'range' });
        return { isError: false, value: projected };
      }
      return next();
    }
    if (exec.name === 'pwsh' && exec.definition?.name === 'pwsh') {
      let cwd;
      try { cwd = await workingDirectory.ensure(exec.agent, exec.signal); } catch { return next(); }
      const planned = planPwshGitLog(args, cwd);
      if (!planned) return next();
      const normalize = (value) => process.platform === 'win32' ? path.normalize(value).toLowerCase() : path.normalize(value);
      for (const item of committed) {
        const meta = item.meta && typeof item.meta === 'object' ? item.meta : null;
        if (!meta || meta.kind !== 'git.log' || typeof meta.head !== 'string' || typeof meta.cwd !== 'string') continue;
        if (meta.limit !== planned.plan.limit) continue;
        if (normalize(meta.cwd) !== normalize(planned.workdir)) continue;
        if (typeof meta.planKey === 'string' && meta.planKey !== planned.plan.key) continue;
        let fresh = false;
        try { fresh = (await gitHead(planned.workdir, exec.signal)) === meta.head; } catch { fresh = false; }
        if (!fresh || !item.value || typeof item.value !== 'object') continue;
        committedHits.git += 1;
        harnessPrediction.mark(exec.agent.id, 'git-hit');
        noteFormalService(exec, 'exact');
        audit({ event: 'committed-git-hit', target: sha256Text(planned.workdir).slice(0, 12) });
        return { isError: false, value: item.value };
      }
      return next();
    }
    return next();
  });
  ctx.on('tools/execute', createScheduledToolExecutor({ scheduler: prefetchScheduler, priority: 'foreground' }));
  ctx.on('tools/execute', async (exec, next) => {
    if (!exec || speculation.getStore() || exec.host !== undefined) return next();
    if (exec.name !== 'read' || exec.definition?.name !== 'read' || config.inFlightWaitMs <= 0) return next();
    let args = exec.arguments;
    if (typeof args === 'string') {
      try { args = JSON.parse(args); } catch { return next(); }
    }
    if (!isReadArgs(args) || typeof args.file_path !== 'string' || typeof exec.agent?.id !== 'string') return next();
    if (!prefetcher || typeof resolvePath !== 'function') return next();
    try {
      const absolute = await resolvePath(exec.agent, exec.signal, args.file_path);
      const waitMs = harnessPrediction.waitLimit(exec, absolute);
      if (waitMs > 0) {
        const mark = harnessPrediction.observer(exec.agent.id);
        await prefetcher.waitFor(exec.agent.id, absolute, args.file_path, waitMs,
          shared => mark(shared ? 'shared' : 'foreground'));
      }
    } catch {
      // Waiting for in-flight work is opportunistic; native path remains available.
    }
    return next();
  });
  ctx.on('tools/execute', (exec, next) => service.handle(exec, next));

  let gitService = null;
  let commandStore = null;
  if (config.prefetchEnabled && config.gitPrefetchEnabled) {
    commandStore = new ReuseStore({
      maxEntries: config.maxCommandEntries,
      ttlMs: config.commandTtlMs
    });
    gitService = createGitReuseService({
      store: commandStore,
      audit,
      workingDirectory,
      maxValueChars: config.maxValueChars,
      onHit: (source, sessionId, savedMs, callId, service) => {
        harnessPrediction.mark(sessionId, 'git-hit');
        trackHit(source, sessionId, savedMs, callId, service ?? 'exact');
      },
      onStore: (source, sessionId) => feedback.noteStore(source, sessionId),
      onStale: (sessionId) => handleFailure('file-modified', sessionId)
    });
    ctx.on('tools/execute', (exec, next) => gitService.handle(exec, next));
  }

  let prefetcher = null;
  let drafts = null;
  let readToolAdapter = null;
  if (config.prefetchEnabled) {
  const readOnlyRegistry = new ReadOnlyToolRegistry();
  for (const mcpToolName of config.mcpReadOnlyTools) {
    try {
      readOnlyRegistry.register({
        name: mcpToolName,
        category: 'mcp',
        riskLevel: 0.15,
        requiredSlots: [],
        validate: (args) => args !== null && typeof args === 'object' && !Array.isArray(args)
      });
    } catch {
      // Invalid/duplicate MCP names never abort plugin initialization.
    }
  }
    readToolAdapter = new DshToolAdapter({
      tools: ctx.tools,
      registry: readOnlyRegistry,
      environmentVersion: VERSION,
      scheduler: prefetchScheduler,
      priority: 'background',
    });
    const stagePrefetchedResult = ({ agent, snapshot, absolute, resultRef, related, cwd }) => {
      const tx = transactions.openForSession(agent.id);
      const entry = store.get(resultRef);
      if (!tx || tx.revision !== snapshot.revision || !entry?.stamp || entry.agentId !== agent.id) return;
      if (!related && drafts?.get(agent.id) === snapshot) {
        const refs = preparedReads.get(snapshot) ?? new Map();
        refs.set(absolute, { resultRef, cwd });
        preparedReads.set(snapshot, refs);
      }
      const taskId = taskIdFor('read', { file_path: absolute });
      transactions.registerTasks(tx.id, [taskId]);
      transactions.stageResult(tx.id, taskId, entry.value, { kind: 'read', resultRef });
    };
    prefetcher = createPrefetcher({
      tools: ctx.tools,
      adapter: readToolAdapter,
      onStored: stagePrefetchedResult,
      onRetain: snapshot => retainedDrafts.add(snapshot),
      retainCompatibleJobs: config.retainCompatibleJobs !== false,
      smallFileBytes: 96 * 1024,
      maxFileBytes: config.maxFileBytes,
      onFailure: ({ failure, sessionId }) => handleFailure(failure, sessionId),
      getAgent: (sessionId) => agents?.get?.(sessionId),
      workingDirectory,
      recordResult: service.recordResult,
      audit,
      maxPerDraft: () => config.maxPrefetch,
      timeoutMs: config.prefetchTimeoutMs,
      versionProbe: fsVersion,
      identityProbe: fsIdentity,
      candidateWeight: (candidate, snapshot) =>
        (typeof candidate.confidence === 'number' ? candidate.confidence : 0) *
        feedback.weight(candidate.source ?? 'rule', snapshot?.sessionId),
      minWeightedConfidence: (snapshot) => feedback.threshold(snapshot?.sessionId)
    });
    if (config.sequenceEnabled) {
      sequencePrefetcher = createPrefetcher({
        tools: ctx.tools,
        adapter: readToolAdapter,
        onStored: stagePrefetchedResult,
      retainCompatibleJobs: config.retainCompatibleJobs !== false,
      smallFileBytes: 96 * 1024,
      maxFileBytes: config.maxFileBytes,
        onFailure: ({ failure, sessionId }) => handleFailure(failure, sessionId),
        getAgent: (sessionId) => agents?.get?.(sessionId),
        workingDirectory,
        recordResult: service.recordResult,
        audit: (event) => audit({ ...event, source: 'sequence' }),
        maxPerDraft: 1,
        timeoutMs: config.prefetchTimeoutMs,
        versionProbe: fsVersion,
        candidateWeight: (candidate, snapshot) =>
          (typeof candidate.confidence === 'number' ? candidate.confidence : 0) *
          feedback.weight(candidate.source ?? 'sequence', snapshot?.sessionId),
        minWeightedConfidence: (snapshot) => feedback.threshold(snapshot?.sessionId)
      });
    }
    if (config.streamPrefetchEnabled) {
      streamPrefetcher = createPrefetcher({
        tools: ctx.tools,
        adapter: readToolAdapter,
        onStored: stagePrefetchedResult,
        // Suppress redundant speculative I/O only. Formal calls still validate
        // the live reference, file identity, schema, digest and requested range.
        isPrepared(sessionId, args, stamp) {
          const tx = transactions.latestCommittedForSession(sessionId);
          if (!tx) return false;
          const key = canonicalArgs(args);
          return transactions.committedResults(tx.id).some(({ meta }) => {
            if (meta?.kind !== 'read') return false;
            const entry = store.get(meta.resultRef);
            return entry?.agentId === sessionId && entry.stamp === stamp && entry.argsCanonical === key;
          });
        },
      retainCompatibleJobs: config.retainCompatibleJobs !== false,
      smallFileBytes: 96 * 1024,
      maxFileBytes: config.maxFileBytes,
        onFailure: ({ failure, sessionId }) => handleFailure(failure, sessionId),
        getAgent: (sessionId) => agents?.get?.(sessionId),
        workingDirectory,
        recordResult: service.recordResult,
        audit: (event) => audit({ ...event, source: 'stream' }),
        maxPerDraft: 1,
        timeoutMs: config.prefetchTimeoutMs,
        versionProbe: fsVersion,
        candidateWeight: (candidate, snapshot) =>
          (typeof candidate.confidence === 'number' ? candidate.confidence : 0) *
          feedback.weight(candidate.source ?? 'stream', snapshot?.sessionId),
        minWeightedConfidence: (snapshot) => feedback.threshold(snapshot?.sessionId)
      });
    }
    if (config.gitPrefetchEnabled) {
      gitPrefetcher = createGitPrefetcher({
        tools: ctx.tools,
        scheduler: prefetchScheduler,
        getAgent: (sessionId) => agents?.get?.(sessionId),
        workingDirectory,
        audit: (event) => audit({ ...event, source: 'git' }),
        onStored: async ({ agent, snapshot, limit, result, cwd, head, planKey }) => {
          const sessionId = agent?.id;
          if (typeof sessionId !== 'string' || !snapshot) return;
          const tx = transactions.openForSession(sessionId);
          if (!tx || tx.revision !== snapshot.revision) return;
          const taskId = taskIdFor('git.log', { limit });
          transactions.registerTasks(tx.id, [taskId]);
          transactions.stageResult(tx.id, taskId, result?.value, { kind: 'git.log', limit, cwd, head, planKey });
        },
        onFailure: ({ failure, sessionId }) => handleFailure(failure, sessionId),
        timeoutMs: config.prefetchTimeoutMs
      });
    }
    idlePreparation.mode = config.idlePrepare ? config.nextIntentMode : 'off';
    idlePreparer = config.idlePrepare && config.nextIntentMode !== 'off'
      ? createIdlePreparer({
          delayMs: 1500,
          cooldownMs: 5000,
          onIdle: async (sessionId, signal) => {
            try {
              if (!config.idlePrepare || config.nextIntentMode === 'off') return;
              if (!prefetcher) return;
              // Never prepare over active typing or a running answer.
              const currentDraft = drafts?.get?.(sessionId);
              if (currentDraft && (currentDraft.phase !== 'plain' || (currentDraft.text ?? '').trim().length > 0)) return;
              const revision = interactionRevisions.get(sessionId)?.revision ?? 0;
              let candidates = intentMemory.predict(sessionId);
              const snapshot = intentMemory.snapshot(sessionId);
              if (!snapshot || !candidates.length) return;
              const agent = agents?.get?.(sessionId);
              let workspace = '';
              if (agent && (snapshot.mentionedEntities.length || future.scope(sessionId))) {
                try {
                  const cwd = await workingDirectory.ensure(agent, signal);
                  if (memoryEnabled()) candidates = future.rank(sessionId, sha256Text(path.resolve(cwd)), candidates);
                  if (snapshot.mentionedEntities.length && path.isAbsolute(cwd) && path.resolve(cwd) === await realpath(cwd)) workspace = path.resolve(cwd);
                } catch { /* no trustworthy local workspace */ }
              }
              if (signal.aborted) return;
              if (workspace) await revalidatePlans(sessionId, signal);
              if (signal.aborted || !config.idlePrepare || revision !== (interactionRevisions.get(sessionId)?.revision ?? 0)) return;
              const predictedIntents = canvas.ordered(sessionId, candidates);
              if (!predictedIntents.length) return;
              canvas.bind(sessionId, predictedIntents, workspace ? sha256Text(workspace) : '');
              const { active, queued } = prefetchScheduler.stats();
              const activity = canvas.activity(sessionId);
              const compiled = intentEngine.plan({
                sessionId, workspaceId: workspace, revision, snapshot, predictions: predictedIntents,
                taskBudget: director(sessionId)?.budget ?? config.maxPrefetch,
                observations: { ...service.timings(), active, queued, hitRate: feedback.score('intent-plan', sessionId) },
              });
              markActive(sessionId);
              const created = Date.now();
              sessionPredictions.record({
                sessionId, agentId: sessionId, workspaceId: workspace ? sha256Text(workspace) : '',
                instanceId: 'idle-prepare', turnId: String(revision), revision,
                predictions: predictedIntents.map((intent, i) => ({
                  ...intent, estimatedBenefit: compiled.plans[i]?.expectedBenefit ?? 0,
                  estimatedCost: compiled.plans[i]?.estimatedCost ?? 0,
                })),
                createdAt: created, expiresAt: Math.min(...predictedIntents.map(i => i.expiresAt), created + 900000),
              });
              idlePreparation.candidates += compiled.tasks.length;
              if (config.nextIntentMode === 'shadow') {
                idlePreparation.shadowed += compiled.tasks.length;
                intentEngine.clearSession(sessionId);
                return;
              }
              await intentEngine.execute(sessionId, compiled.tasks, signal, async (task, taskSignal) => {
                if (taskSignal.aborted || agents.get(sessionId)?.id !== sessionId || !ctx.tools.get?.('read', agent)) return;
                if (task.capability === 'file.glob') {
                  const bounded = AbortSignal.any([taskSignal, AbortSignal.timeout(config.prefetchTimeoutMs)]);
                  const cwd = await workingDirectory.ensure(agent, bounded);
                  if (path.resolve(cwd) !== workspace || await realpath(cwd) !== workspace) return;
                  const testDir = path.join(workspace, 'test');
                  if (await realpath(testDir) !== testDir || bounded.aborted) return;
                  idlePreparation.queued++;
                  const batch = await speculation.run({ agentId: sessionId, allows: exec => exec.name === 'glob' },
                    () => readToolAdapter.execute({ name: 'glob', arguments: task.arguments }, bounded, { agent, onStart: () => { task.started = true; } }));
                  return batch?.results?.[0]?.result;
                }
                idlePreparation.queued++;
                return prefetcher.schedule({ sessionId, revision, taskId: task.id, workspace, signal: taskSignal, onStart: () => {
                  if (!task.started && activity && canvas.activity(sessionId) === activity) activity.idleReads++;
                  task.started = true;
                } },
                  [{ capability: 'file.read', arguments: task.arguments, source: 'intent-plan' }]);
              });
            } catch {
              idlePreparation.errors += 1;
            }
          },
        })
      : null;
    let unsubscribeIdlePreparer = null;
    if (idlePreparer) {
      unsubscribeIdlePreparer = interactionBus.subscribe((event) => idlePreparer.notify(event));
      ctx.effect(() => () => { unsubscribeIdlePreparer?.(); idlePreparer.dispose(); });
    }
    const guard = createSpeculationGuard();
    ctx.on('tools/pre-execute', (exec, next) => guard.preExecute(exec, next), { prepend: true });
    ctx.on('approval/request', (request, next) => guard.approval(request, next), { prepend: true });
    ctx.on('agent/disposed', ({ agent }) => {
      gitPrefetcher?.cancel(agent.id);
      const streamJobs = streamJobsBySession.get(agent.id);
      if (streamJobs) {
        for (const jobKey of streamJobs) streamPrefetcher?.cancel(jobKey);
        streamJobsBySession.delete(agent.id);
      }
      for (const [attemptKey, state] of streamStates) {
        if (state.sessionId === agent.id) streamStates.delete(attemptKey);
      }
    });
    if (config.sequenceEnabled && sequencePrefetcher) {
      ctx.on('tools/result', (exec, result) => {
        if (speculation.getStore()) return;
        if (!exec || exec.toolStep === undefined || exec.toolStep === null) return;
        const sessionId = exec.agent?.id;
        if (typeof sessionId !== 'string' || sessionId.length === 0) return;

        const token = tokenFromToolResult(exec, result);
        const prediction = sequence.observe(sessionId, token);
        if (!prediction) return;
        if (prediction.token.kind !== 'read' || typeof prediction.token.path !== 'string') return;
        if (prediction.token.path === token.path) return;

        harnessPrediction.mark(sessionId, 'sequence');
        sequenceRevision += 1;
        sequencePrefetcher.schedule(
          { sessionId, revision: sequenceRevision, instanceId: 'sequence' },
          [
            {
              id: 'file.read',
              capability: 'file.read',
                arguments: { path: prediction.token.path },
                confidence: prediction.confidence,
                source: 'sequence'
            }
          ]
        );
        audit({
          event: 'ngram',
          order: prediction.order,
          count: prediction.count,
          confidence: prediction.confidence,
          to: sha256Text(prediction.token.path).slice(0, 12)
        });
      });
    }
    if (streamPrefetcher) {
      ctx.on('agent/assistant-stream', ({ agent, frame }) => {
        if (!agent || !frame) return;
        const attemptKey = `${agent.id}\u0000${frame.attemptId ?? ''}`;
        let state = streamStates.get(attemptKey);
        if (!state) {
          if (streamStates.size >= MAX_STREAM_ATTEMPTS) {
            const oldest = streamStates.keys().next().value;
            streamStates.delete(oldest);
          }
          state = { sessionId: agent.id, calls: new Map(), jobs: new Set() };
          streamStates.set(attemptKey, state);
        }

        const scheduleRead = (index, path) => {
          if (typeof path !== 'string' || path.length === 0) return;
          const call = state.calls.get(index) ?? { name: '', args: '', scheduledPath: null, overflow: false };
          if (call.scheduledPath === path) return;
          call.scheduledPath = path;
          state.calls.set(index, call);

          const jobKey = `stream:${agent.id}:${frame.attemptId}:${index}`;
          state.jobs.add(jobKey);
          let sessionJobs = streamJobsBySession.get(agent.id);
          if (!sessionJobs) {
            sessionJobs = new Set();
            streamJobsBySession.set(agent.id, sessionJobs);
          }
          sessionJobs.add(jobKey);

          streamRevision += 1;
          streamPrefetcher.schedule(
            { sessionId: agent.id, jobKey, revision: streamRevision, instanceId: 'stream' },
            [
              {
                id: 'file.read',
                capability: 'file.read',
                arguments: { path },
                confidence: 0.75,
                source: 'stream'
              }
            ]
          );
          harnessPrediction.mark(agent.id, 'stream');
          audit({ event: 'stream', tool: 'read', to: sha256Text(path).slice(0, 12) });
        };
        const scheduleToolPreview = (index, toolName, args) => {
          const version = previewVersion(agent, toolName, args);
          if (!version) return;
          const previewKey = streamPreviewKey(agent.id, toolName, args) + '\u0000' + version;
          const call = state.calls.get(index) ?? { name: '', args: '', scheduledPath: null, scheduledPreviewKey: null, overflow: false };
          if (call.scheduledPreviewKey === previewKey) return;
          call.scheduledPreviewKey = previewKey;
          state.calls.set(index, call);
          const jobKey = `stream-tool:${agent.id}:${frame.attemptId}:${index}`;
          state.jobs.add(jobKey);
          let sessionJobs = streamJobsBySession.get(agent.id);
          if (!sessionJobs) {
            sessionJobs = new Set();
            streamJobsBySession.set(agent.id, sessionJobs);
          }
          sessionJobs.add(jobKey);
          void (async () => {
            try {
              const boxKey = `stream-preview\u0000${previewKey}`;
              const result = await specbox.prewarm(boxKey, async () => {
                const batch = await speculation.run(
                  {
                    agentId: agent.id,
                    allows: (exec) => exec.name === toolName && JSON.stringify(exec.arguments) === JSON.stringify(args)
                  },
                  () => readToolAdapter.execute(
                    { name: toolName, arguments: args },
                    AbortSignal.timeout(config.prefetchTimeoutMs),
                    { agent }
                  )
                );
                if (previewVersion(agent, toolName, args) !== version) return null;
                return batch?.results?.[0]?.result ?? null;
              }, { cost: 1 });
              // Stream work belongs to the assistant attempt, never to an
              // unrelated draft transaction that opened while it ran.
              if (!toolPreviews.remember(agent.id, toolName, args, result, version)) return;
              audit({ event: 'stream', tool: toolName, to: sha256Text(streamPreviewKey(agent.id, toolName, args)).slice(0, 12) });
            } catch {
              // Streamed tool preview execution is best-effort.
            } finally {
              state.jobs.delete(jobKey);
              const jobs = streamJobsBySession.get(agent.id);
              if (jobs) {
                jobs.delete(jobKey);
                if (jobs.size === 0) streamJobsBySession.delete(agent.id);
              }
            }
          })();
        };

        if (frame.type === 'chunk') {
          const chunk = frame.chunk;
          if (!chunk) return;
          if (chunk.type === 'tool-call-delta') {
            if (!state.calls.has(chunk.index) && state.calls.size >= MAX_STREAM_CALLS) return;
            const call = state.calls.get(chunk.index) ?? { name: '', args: '', scheduledPath: null, scheduledPreviewKey: null, overflow: false };
            if (typeof chunk.name === 'string' && chunk.name.length > 0) call.name = chunk.name;
            if (typeof chunk.argumentsDelta === 'string' && !call.overflow) {
              if (call.args.length + chunk.argumentsDelta.length > MAX_STREAM_ARGS) call.overflow = true;
              else call.args += chunk.argumentsDelta;
            }
            state.calls.set(chunk.index, call);
            if (call.name === 'read' && !call.overflow) {
              const path = filePathFromArguments(call.args);
              if (path) scheduleRead(chunk.index, path);
            } else if (call.name && call.name !== 'read' && !call.overflow) {
              const preview = previewFromStreamedToolCall(call.name, call.args, false);
              if (preview) scheduleToolPreview(chunk.index, preview.toolName, preview.args);
            }
          } else if (chunk.type === 'block-end') {
            const block = chunk.block;
            if (block && block.type === 'tool-call' && typeof block.name === 'string' && typeof block.arguments === 'string') {
              if (!state.calls.has(chunk.index) && state.calls.size >= MAX_STREAM_CALLS) return;
              const call = state.calls.get(chunk.index) ?? { name: '', args: '', scheduledPath: null, scheduledPreviewKey: null, overflow: false };
              call.name = block.name;
              if (block.arguments.length > MAX_STREAM_ARGS) {
                call.overflow = true;
              } else {
                call.overflow = false;
                call.args = block.arguments;
              }
              state.calls.set(chunk.index, call);
              if (!call.overflow) {
                if (call.name === 'read') {
                  const path = filePathFromArguments(block.arguments);
                  if (path) scheduleRead(chunk.index, path);
                } else {
                  const preview = previewFromStreamedToolCall(call.name, block.arguments, true);
                  if (preview) scheduleToolPreview(chunk.index, preview.toolName, preview.args);
                }
              }
            }
          }
        } else if (frame.type === 'end') {
          if (frame.outcome?.kind === 'abandoned') {
            for (const jobKey of state.jobs) streamPrefetcher.cancel(jobKey);
          }
          const sessionJobs = streamJobsBySession.get(agent.id);
          if (sessionJobs) {
            for (const jobKey of state.jobs) sessionJobs.delete(jobKey);
            if (sessionJobs.size === 0) streamJobsBySession.delete(agent.id);
          }
          streamStates.delete(attemptKey);
        }
      });
    }
  }

  if (config.draftEnabled) {
    drafts = new DraftStore({
      maxSessions: config.maxDraftSessions,
      maxChars: config.maxDraftChars
    });
    const ingress = createDraftIngress({
      store: drafts,
      audit,
      maxCandidates: config.maxCandidates,
      graphEnabled: config.graphEnabled,
      historicalCandidates: (sessionId, text) => [
        ...(guidanceEnabled() && config.idlePrepare ? projectMaterial(text) : []),
        ...(config.historyEnabled ? deriveHistoryCandidates(text, history.recent(sessionId, config.historyLimit)) : []),
      ],
      onSnapshot: (snapshot, candidates) => {
        prompts.edited(snapshot.sessionId);
        const conflict = harnessPrediction.edit(snapshot);
        try {
          interactionRevisions.observe({
            sessionId: snapshot.sessionId,
            workspaceId: '',
            revision: snapshot.revision,
            phase: snapshot.phase,
            rawPhase: snapshot.rawPhase ?? null,
            text: snapshot.text
          });
        } catch {
          // Interaction observation must never alter draft or prefetch behavior.
        }
        try {
          markActive(snapshot.sessionId);
          const rawPhase = snapshot.rawPhase ?? '';
          if (snapshot.phase === 'plain' && !['submitting', 'sending'].includes(rawPhase) && typeof snapshot.text === 'string') {
            if (snapshot.text.trim().length > 0) {
              draftPreviewMemory.clear(snapshot.sessionId);
              intentMemory.observeDraft(snapshot.sessionId, snapshot.text);
              if (snapshot.text.trim().length >= 4) draftPreviewMemory.observeUserText(snapshot.sessionId, snapshot.text);
            } else {
              intentMemory.cancelDraft(snapshot.sessionId);
              draftPreviewMemory.clear(snapshot.sessionId);
            }
          } else {
            draftPreviewMemory.clear(snapshot.sessionId);
          }
        } catch {
          // Draft and confirmed intent observation must never alter draft behavior.
        }
        // A submission commits the prior revision. Do not replace its cache record with a second prefetch.
        if (['submitting', 'sending'].includes(snapshot.rawPhase)) return;
        if (conflict) {
          prefetcher?.cancelSession(snapshot.sessionId);
          gitPrefetcher?.cancel(snapshot.sessionId);
          idlePreparer?.clear(snapshot.sessionId);
          return;
        }
        if (predictionRuntime && snapshot.phase === 'plain' && snapshot.text.trim().length > 0) {
          predictionRuntime.predict({
            sessionId: snapshot.sessionId,
            revision: snapshot.revision,
            text: snapshot.text
          }).then((results) => {
            if (drafts?.get(snapshot.sessionId) !== snapshot) return;
            if (results.length > 0) {
              const prepared = planningRuntime.prepare(snapshot.sessionId, snapshot.revision, results);
              if (prepared) {
                try {
                  interactionBus.emit({
                    sessionId: snapshot.sessionId,
                    workspaceId: '',
                    revision: snapshot.revision,
                    type: 'task.graph.updated',
                    payload: {
                      counts: prepared.counts,
                      added: prepared.diff.addedNodes.length,
                      removed: prepared.diff.removedNodes.length,
                      changed: prepared.diff.changedNodes.length,
                      retained: prepared.diff.retainedNodes.length,
                      invalidated: prepared.diff.invalidatedDescendants.length,
                      ready: prepared.ready.length,
                    },
                  });
                } catch {
                  // Planning events are observational only.
                }
                const tx = transactions.openForSession(snapshot.sessionId);
                if (tx && tx.revision === snapshot.revision) {
                  const ids = [
                    ...prepared.diff.addedNodes,
                    ...prepared.diff.retainedNodes,
                    ...prepared.diff.changedNodes,
                    ...prepared.ready,
                  ].map((node) => node.id);
                  transactions.registerTasks(tx.id, ids);
                }
              }
              if (prefetcher && drafts && typeof drafts.get === 'function') {
                const current = drafts.get(snapshot.sessionId);
                if (current && current.revision === snapshot.revision && current.phase === 'plain'
                  && snapshot.rawPhase !== 'submitting' && snapshot.rawPhase !== 'sending') {
                  const seen = new Set(
                    (candidates ?? [])
                      .map((candidate) => candidate?.arguments?.path)
                      .filter((value) => typeof value === 'string')
                  );
                  const extra = [];
                  for (const predicted of results) {
                    if (predicted.toolName !== 'read') continue;
                    const filePath = predicted.arguments?.file_path;
                    if (typeof filePath !== 'string' || filePath.length === 0 || seen.has(filePath)) continue;
                    seen.add(filePath);
                    extra.push({
                      id: 'file.read',
                      capability: 'file.read',
                      title: '预测读取',
                      arguments: { path: filePath },
                      confidence: predicted.confidence,
                      source: predicted.source
                    });
                  }
                  if (extra.length > 0) prefetcher.schedule(snapshot, [...(candidates ?? []), ...extra]);
                }
              }
              if (readToolAdapter && drafts && typeof drafts.get === 'function') {
                const current = drafts.get(snapshot.sessionId);
                if (current && current.revision === snapshot.revision && current.phase === 'plain'
                  && snapshot.rawPhase !== 'submitting' && snapshot.rawPhase !== 'sending') {
                  for (const predicted of results) {
                    if (predicted.toolName !== 'grep') continue;
                    const pattern = typeof predicted.arguments?.pattern === 'string' ? predicted.arguments.pattern.trim() : '';
                    if (pattern.length === 0) continue;
                    const key = `${snapshot.sessionId}:${snapshot.revision}:${pattern}`;
                    if (searchInFlight.has(key)) continue;
                    const agent = agents?.get?.(snapshot.sessionId);
                    if (!agent) continue;
                    searchInFlight.add(key);
                    const revision = snapshot.revision;
                    void (async () => {
                      try {
                        const args = { pattern };
                        const before = previewVersion(agent, 'grep', args);
                        const batch = await speculation.run(
                          {
                            agentId: snapshot.sessionId,
                            allows: (exec) => exec.name === 'grep' && exec.arguments?.pattern === pattern
                          },
                          () => readToolAdapter.execute(
                            { name: 'grep', arguments: args },
                            AbortSignal.timeout(config.prefetchTimeoutMs),
                            { agent }
                          )
                        );
                        const result = batch?.results?.[0]?.result;
                        if (!result || result.isError !== false) return;
                        const tx = transactions.openForSession(snapshot.sessionId);
                        if (!tx || tx.revision !== revision) return;
                        const taskId = taskIdFor('grep', { pattern });
                        transactions.registerTasks(tx.id, [taskId]);
                        const version = before && previewVersion(agent, 'grep', args) === before ? before : null;
                        transactions.stageResult(tx.id, taskId, result, { kind: 'files.search', pattern, version });
                      } catch {
                        // Search speculation is best-effort and never affects the draft or formal calls.
                      } finally {
                        searchInFlight.delete(key);
                      }
                    })();
                  }
                }
              }
              if (readToolAdapter && drafts && typeof drafts.get === 'function') {
                const current = drafts.get(snapshot.sessionId);
                if (current && current.revision === snapshot.revision && current.phase === 'plain'
                  && snapshot.rawPhase !== 'submitting' && snapshot.rawPhase !== 'sending') {
                  const auxiliary = new Set(['files.list', 'glob', 'git.status', 'git.diff', 'git.show']);
                  for (const predicted of results) {
                    const toolName = predicted.toolName;
                    if (!auxiliary.has(toolName)) continue;
                    const args = toolName === 'glob'
                      ? (typeof predicted.arguments?.pattern === 'string' && predicted.arguments.pattern.trim().length > 0 ? { pattern: predicted.arguments.pattern.trim() } : null)
                      : {};
                    if (args === null) continue;
                    const key = `aux:${snapshot.sessionId}:${snapshot.revision}:${toolName}:${JSON.stringify(args)}`;
                    if (searchInFlight.has(key)) continue;
                    const agent = agents?.get?.(snapshot.sessionId);
                    if (!agent) continue;
                    searchInFlight.add(key);
                    const revision = snapshot.revision;
                    void (async () => {
                      try {
                        const batch = await speculation.run(
                          {
                            agentId: snapshot.sessionId,
                            allows: (exec) => exec.name === toolName && JSON.stringify(exec.arguments) === JSON.stringify(args)
                          },
                          () => readToolAdapter.execute(
                            { name: toolName, arguments: args },
                            AbortSignal.timeout(config.prefetchTimeoutMs),
                            { agent }
                          )
                        );
                        const result = batch?.results?.[0]?.result;
                        if (!result || result.isError !== false) return;
                        const tx = transactions.openForSession(snapshot.sessionId);
                        if (!tx || tx.revision !== revision) return;
                        const taskId = taskIdFor(toolName, args);
                        transactions.registerTasks(tx.id, [taskId]);
                        transactions.stageResult(tx.id, taskId, result, { kind: 'tool.preview', tool: toolName, args });
                      } catch {
                        // Auxiliary read-only speculation is best-effort.
                      } finally {
                        searchInFlight.delete(key);
                      }
                    })();
                  }
                }
              }
            }
          }).catch(() => {});
        }
        if (snapshot.phase === 'plain' && candidates.length > 0) {
          prefetcher?.schedule(snapshot, candidates);
          gitPrefetcher?.schedule(snapshot, candidates);
        } else {
          prefetcher?.cancelDraft(snapshot.sessionId);
          gitPrefetcher?.cancel(snapshot.sessionId);
        }
      }
    });
    if (connection?.fetch?.register) {
      ctx.effect(
        () =>
          connection.fetch.register({
            path: '/api/speculative/draft',
            methods: ['POST'],
            requestBody: 'buffered',
            fetch: async (request) => {
              let payload;
              try {
                payload = await request.json();
              } catch {
                payload = null;
              }
              await dashboardSettingsLoaded;
              if (config.dialogueMode === 'private') return Response.json({ ok: false, reason: 'private' });
              if (payload?.withdraw === true) {
                harnessPrediction.edit(payload);
                return Response.json({ ok: true });
              }
              const outcome = ingress(payload);
              return new Response(JSON.stringify(outcome.body), {
                status: outcome.status,
                headers: {
                  'content-type': 'application/json; charset=utf-8',
                  'cache-control': 'no-store'
                }
              });
            }
          }),
        'dsh-speculative:draft-route'
      );
    }
  }

  if (connection?.fetch?.register) {
    const stats = () => ({
      version: VERSION,
      features: {
        draftEnabled: config.draftEnabled,
        prefetchEnabled: config.prefetchEnabled,
        sequenceEnabled: config.sequenceEnabled,
        streamPrefetchEnabled: config.streamPrefetchEnabled,
        gitPrefetchEnabled: config.gitPrefetchEnabled,
        historyEnabled: config.historyEnabled,
        graphEnabled: config.graphEnabled
      },
      settings: {
        enabled: config.enabled,
        maxDraftChars: config.maxDraftChars,
        maxDraftSessions: config.maxDraftSessions,
        maxCandidates: config.maxCandidates,
        prefetchEnabled: config.prefetchEnabled,
        maxPrefetch: config.maxPrefetch,
      prefetchTimeoutMs: config.prefetchTimeoutMs,
      inFlightWaitMs: config.inFlightWaitMs,
        streamPrefetchEnabled: config.streamPrefetchEnabled,
        gitPrefetchEnabled: config.gitPrefetchEnabled,
        historyEnabled: config.historyEnabled,
        sequenceEnabled: config.sequenceEnabled,
        graphEnabled: config.graphEnabled,
      searchReuseEnabled: config.searchReuseEnabled,
      retainCompatibleJobs: config.retainCompatibleJobs,
      regionReuse: config.regionReuse,
      nextIntentMode: config.nextIntentMode,
      idlePrepare: config.idlePrepare,
      proactiveHints: config.proactiveHints,
      attributionMode: config.attributionMode,
      modelPromptAllowed: modelAllowed,
      extraModelCallsPerTurn: dashboardSettings.modelPrompt ? 1 : config.extraModelCallsPerTurn,
      networkPrediction: !!dashboardSettings.modelPrompt || config.networkPrediction,
      persistentLearning: config.persistentLearning,
        searchReuseTtlMs: 3000,
        tokenInputPricePerMillion: config.tokenInputPricePerMillion,
        tokenOutputPricePerMillion: config.tokenOutputPricePerMillion,
        maxSessionTokens: config.maxSessionTokens,
        maxSessionCostUsd: config.maxSessionCostUsd,
        mcpReadOnlyTools: config.mcpReadOnlyTools,
        adaptiveBudget: {
          maxCalls: 2000,
          maxConcurrent: 4,
          maxDepth: 3,
          maxTimeMs: 600000
        }
      },
      reuse: service.stats(),
      searchReuse: searchReuse.stats(),
      toolPreviews: toolPreviews.stats(),
      specbox: specbox.stats(),
      committedResults: { readHits: committedHits.read, gitHits: committedHits.git },
      rollback: { ...rollbackStats },
      draft: { sessions: drafts ? drafts.size() : 0 },
      history: { sessions: history.size() },
      sequence: { sessions: sequence.size() },
      interaction: { sessions: interactionRevisions.size(), events: interactionBus.count() },
      prediction: predictionRuntime ? predictionRuntime.stats() : null,
      trajectoryShared: sharedTrajectoryGraph.stats(),
      modelPrompts: prompts.stats(),
      cost: costAccountant.snapshot(),
      performance: {
        ...performanceStats,
        schedulerTotalDurationMs: typeof prefetchScheduler?.stats === 'function' ? prefetchScheduler.stats().totalDurationMs : 0,
      },
      harnessPrediction: harnessPrediction.api.stats(),
      idlePreparation: { ...idlePreparation, ...(idlePreparer ? idlePreparer.stats() : {}), mode: config.idlePrepare ? config.nextIntentMode : 'off' },
      nextIntent: {
        mode: config.nextIntentMode,
        idlePrepare: config.idlePrepare,
        proactiveHints: guidanceEnabled(),
        dialogueMode: config.draftEnabled ? config.dialogueMode : 'private',
        activity: canvas.stats(),
        learning: intentMemory.stats(),
        learnedPreferences: intentMemory.learnedPreferences(),
        sessions: sessionPredictions.stats(),
        feedback: suggestionFeedback.stats(),
      },
      intentPreparation: intentEngine.stats(),
      dashboardSettings: { ...dashboardSettings },
      planning: planningRuntime.stats(),
      planningDetails: planningRuntime.details(),
      scheduler: prefetchScheduler ? prefetchScheduler.stats() : null,
      transactions: transactions.stats(),
      feedback: feedback.stats(),
      prefetch: prefetcher ? prefetcher.stats() : null,
      sequencePrefetch: sequencePrefetcher ? sequencePrefetcher.stats() : null,
      streamPrefetch: streamPrefetcher ? streamPrefetcher.stats() : null,
      gitReuse: gitService ? gitService.stats() : null,
      gitPrefetch: gitPrefetcher ? gitPrefetcher.stats() : null
    });
    ctx.effect(() => connection.fetch.register({
      path: '/api/speculative/model-prompt',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async request => {
        const reply = prompt => Response.json({ prompt }, { headers: { 'cache-control': 'no-store' } });
        try {
          const { sessionId: id, instanceId, revision, turn, stream, action, receipt } = await request.json();
          if (!activeSessionIds.has(id) || !Number.isSafeInteger(turn) || !Number.isSafeInteger(revision) ||
              typeof instanceId !== 'string' || !request.headers.get('content-type')?.startsWith('application/json')) return reply(null);
          if (action !== undefined && action !== 'check') return Response.json({ ok: prompts.feedback(id, turn, receipt, action) });
          const valid = () => {
            const draft = drafts?.get(id);
            const policy = director(id);
            const cost = costAccountant.snapshot(id);
            return draft?.instanceId === instanceId && draft.revision === revision && draft.phase === 'plain' &&
              draft.rawPhase === 'plain' && draft.text === '' && !policy?.manual && !policy?.quiet && !policy?.canvasOnly &&
              cost.totalTokens < config.maxSessionTokens && cost.costUsd < config.maxSessionCostUsd;
          };
          if (action === 'check') return Response.json({ ok: await prompts.check(id, turn, receipt, valid) });
          if (stream === true && dashboardSettings.sessionPrompt) {
            const encoder = new TextEncoder();
            const abort = new AbortController();
            const signal = AbortSignal.any([abort.signal, request.signal]);
            const body = new ReadableStream({
              async start(controller) {
                const emit = value => {
                  if (!signal.aborted) controller.enqueue(encoder.encode(JSON.stringify(value) + '\n'));
                };
                try {
                  if (!await prompts.predict(id, turn, signal, valid, emit)) emit({prompt:null});
                } catch { emit({prompt:null}); }
                finally { if (!abort.signal.aborted) controller.close(); }
              },
              cancel() { abort.abort(); },
            });
            return new Response(body, { headers:{ 'content-type':'application/x-ndjson', 'cache-control':'no-store' } });
          }
          return reply(await prompts.predict(id, turn, request.signal, valid));
        } catch { return reply(null); }
      },
    }), 'dsh-speculative:model-prompt-route');
    ctx.effect(
      () =>
        connection.fetch.register({
          path: '/api/speculative/next-intents',
          methods: ['GET'],
          fetch: async (request) => {
            const url = new URL(request.url, 'http://localhost');
            const sessionId = url.searchParams.get('sessionId') ?? '';
            const instanceId = url.searchParams.get('instanceId');
            const empty = { sessionId, predictions: [], plans: [], revision: null, expiresAt: null };
            if (!sessionId || sessionId.length > 160 || !activeSessionIds.has(sessionId)) {
              return new Response(JSON.stringify(empty), { status: 200, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
            }
            const draft = drafts?.get(sessionId);
            const matchesDraft = () => !url.searchParams.has('draftRevision') || (
              draft && drafts?.get(sessionId) === draft && draft.phase === 'plain' &&
              draft.instanceId === url.searchParams.get('draftInstance') &&
              String(draft.revision) === url.searchParams.get('draftRevision'));
            const reply = body => Response.json(body, { headers: { 'cache-control': 'no-store' } });
            if (!matchesDraft()) return reply(empty);
            const liveDraft = draft?.phase === 'plain' ? draft.text : '';
            const draftPreview = { predictions: liveDraft.trim().length >= 4 ? draftPreviewMemory.predict(sessionId).slice(0, 2).map((item) => ({ id: item.id, type: item.type, description: item.description, confidence: item.confidence, source: item.source })) : [] };
            const agent = agents?.get?.(sessionId);
            if (url.searchParams.has('receiptTurn')) {
              const turn=url.searchParams.get('receiptTurn');
              if (!agent || !matchesDraft() || !url.searchParams.has('draftRevision') ||
                  !/^\d{1,12}$/.test(turn) || liveDraft || draft?.rawPhase!=='plain' ||
                  config.dialogueMode==='private' || ['off','shadow'].includes(config.nextIntentMode)) return reply(empty);
              const v=await harnessPrediction.visual(agent,Number(turn));
              if(!matchesDraft() || agents.get(sessionId)!==agent || request.signal.aborted ||
                 config.dialogueMode==='private' || !v || v.running) return reply(empty);
              const hit=v.marks.at(-1);
              const receipt=['exact','range','git-hit','search-hit'].includes(hit?.event)?hit.event:null;
              return reply({...empty,draftPreview:{revision:draft.revision,instanceId:draft.instanceId,receipt}});
            }
            const prediction = sessionPredictions.query(sessionId);
            let workspace = '';
            const canvasWorkspace = canvas.workspace(sessionId);
            const resuming = agent && memoryEnabled() && guidanceEnabled() && /^(?:继续|继续，|接下来|continue|next)$/i.test(liveDraft);
            if (prediction?.workspaceId || preparedReads.has(draft) || canvasWorkspace || resuming) {
              try { workspace = await workingDirectory.ensure(agent, request.signal); } catch { return reply(empty); }
              if (!workspace) return reply(empty);
              const scope = sha256Text(path.resolve(workspace));
              if ((canvasWorkspace && canvasWorkspace !== scope) || (prediction?.workspaceId && prediction.workspaceId !== scope)) {
                await revalidatePlans(sessionId, request.signal);
                // Diagnostics may inspect invalidation, but never receive labels or paths from another workspace.
                if (!url.searchParams.has('draftRevision') && prediction?.workspaceId) {
                  return reply({ ...empty, plans: intentEngine.plans(sessionId).filter(plan => plan.status === 'expired').map(plan => ({
                    status: plan.status, requirements: plan.requirements.map(r => ({ coverage: r.coverage })), tasks: [],
                  })) });
                }
                return reply(empty);
              }
            }
            let state = prefetcher?.runningFor(draft) ? 'preparing' : 'idle';
            const refs = preparedReads.get(draft);
            if (refs?.size && agent && state === 'idle') {
              const definition = ctx.tools?.get?.('read', agent);
              const expected = new Set(draft.candidates.filter(c => c.capability === 'file.read')
                .map(c => path.resolve(workspace, c.arguments.path)));
              const verified = [];
              for (const [file, { resultRef, cwd }] of refs) {
                if (cwd !== workspace) continue;
                if (await service.validateReference({ agent, definition, signal: request.signal }, resultRef, file)) {
                  verified.push(path.basename(file));
                  expected.delete(file);
                }
              }
              if (verified.length && !expected.size) {
                state = 'ready';
                if (matchesDraft() && url.searchParams.has('draftRevision') && guidanceEnabled()) {
                  draftPreview.files = verified.slice(0, 3);
                  // Only expose allowlisted script categories from this verified
                  // manifest. No script body, package or dependency name.
                  if (projectMaterial(liveDraft).length && draftPreview.files.includes('package.json')) {
                    const ref=refs.get(path.resolve(workspace,'package.json'));
                    const entry=ref && store.get(ref.resultRef);
                    const pkg=entry?.agentId===agent.id && packageSignal(entry.value,sha256Text(path.resolve(workspace)));
                    if(pkg) draftPreview.project={scripts:pkg.scripts,links:pkg.dependencies.size};
                  }
                }
              }
            }
            Object.assign(draftPreview, { instanceId: draft?.instanceId, revision: draft?.revision, state, pending: !!prefetcher?.pendingFor(draft) });
            if (retainedDrafts.has(draft) && draftPreview.pending) draftPreview.retained = true;
            const revisionParam = url.searchParams.get('revision');
            await revalidatePlans(sessionId, request.signal);
            if (!matchesDraft() || prediction?.createdAt !== sessionPredictions.query(sessionId)?.createdAt) return reply(empty);
            if (guidanceEnabled() && url.searchParams.has('draftRevision') && draft?.rawPhase === 'plain' && liveDraft.trim()) {
              try {
                const cwd = workspace || await workingDirectory.ensure(agent, request.signal);
                if (!matchesDraft() || request.signal.aborted) return reply(empty);
                if (guidanceEnabled() && !pendingGuidance.has(sessionId)) {
                  draftPreview.guidance = guidance.preview(sessionId, sha256Text(cwd), liveDraft, dashboardSettings.localLearning);
                }
              } catch { /* Missing scope must not affect normal predictions. */ }
            }
            if (canvasWorkspace !== canvas.workspace(sessionId) || !matchesDraft()) return reply(empty);
            const policy = director(sessionId);
            const visualTurn = url.searchParams.get('visualTurn');
            if (agent && /^\d{1,12}$/.test(visualTurn) && guidanceEnabled() && !policy?.quiet &&
                !policy?.manual && !policy?.canvasOnly && draft?.rawPhase === 'plain' && !liveDraft &&
                url.searchParams.has('draftRevision') && !request.signal.aborted) {
              const visual = await harnessPrediction.visual(agent, Number(visualTurn));
              if (request.signal.aborted || !matchesDraft() || agents.get(sessionId) !== agent || !guidanceEnabled() ||
                  canvasWorkspace !== canvas.workspace(sessionId) || director(sessionId)?.revision !== policy?.revision) return reply(empty);
              if (visual) draftPreview.visual = visual;
            }
            if (guidanceEnabled() && agent && draft?.rawPhase === 'plain' && url.searchParams.has('draftRevision') &&
                !policy?.manual && !policy?.quiet && !request.signal.aborted) {
              const view = await harnessPrediction.api.dialogue(agent);
              if (!matchesDraft() || request.signal.aborted || !guidanceEnabled() ||
                  canvasWorkspace !== canvas.workspace(sessionId)) return reply(empty);
              if (view && (view.draftRevision === undefined || view.draftRevision === draft.revision)) draftPreview.dialogue = view;
            }
            if (!policy && resuming && !canvasWorkspace && workspace && !draftPreview.guidance &&
                draft?.rawPhase === 'plain' && url.searchParams.has('draftRevision')) {
              const impact = await harnessPrediction.completion(agent, liveDraft);
              if (!matchesDraft() || request.signal.aborted || !guidanceEnabled() || !memoryEnabled() ||
                  canvas.workspace(sessionId) || director(sessionId)) return reply(empty);
              if (impact) {
                draftPreview.impact = impact;
                return reply({ ...empty, draftPreview, director: { revision: impact.revision } });
              }
            }
            if (guidanceEnabled() && config.idlePrepare && policy && !policy.quiet && !policy.manual &&
                workspace && url.searchParams.has('draftRevision') && draft?.rawPhase === 'plain' &&
                !draftPreview.guidance && !request.signal.aborted) {
              if (!liveDraft && !policy.canvasOnly) {
                const view = harnessPrediction.handoffView(agent, sha256Text(path.resolve(workspace)));
                if (view?.handoff) draftPreview.handoff = view.handoff;
              }
              const ready = harnessPrediction.result(sessionId, liveDraft, sha256Text(path.resolve(workspace)));
              if (ready) draftPreview.result = { ...ready, revision: canvas.token(sessionId) };
              else if (liveDraft && agent) {
                const impact = await harnessPrediction.completion(agent, liveDraft);
                if (!matchesDraft() || request.signal.aborted || !guidanceEnabled() ||
                    canvasWorkspace !== canvas.workspace(sessionId) || director(sessionId)?.revision !== policy.revision) return reply(empty);
                if (impact) draftPreview.impact = impact;
              }
            }
            if (workspace && matchesDraft() && guidanceEnabled() && !policy?.quiet && draft?.rawPhase === 'plain' &&
                url.searchParams.has('draftRevision') && canvasWorkspace === canvas.workspace(sessionId)) {
              const records = intentEngine.visualEvidence(sessionId);
              if (records.length) draftPreview.evidence = records;
              const activity = canvas.activity(sessionId);
              if (activity?.idleReads) draftPreview.idleReads = activity.idleReads;
            }
            const entry = sessionPredictions.query(sessionId, { instanceId: instanceId ?? null, turnId: url.searchParams.get('turnId') ?? null, revision: revisionParam !== null && revisionParam !== '' && Number.isInteger(Number(revisionParam)) ? Number(revisionParam) : null });
            if (!entry) return new Response(JSON.stringify({ ...empty, draftPreview, director: policy }), { status: 200, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
            const plans = intentEngine.plans(sessionId).filter(plan =>
              plan.revision === entry.revision && (plan.workspaceId ? sha256Text(plan.workspaceId) : '') === entry.workspaceId
            ).map((plan) => ({
              id: plan.id, intentId: plan.intentId, goal: plan.goal, status: plan.status, revision: plan.revision, expiresAt: plan.expiresAt,
              requirements: plan.requirements.map((req) => ({ id: req.id, type: req.type, target: req.target, required: req.required, coverage: req.coverage, existingEvidenceIds: req.existingEvidenceIds })),
              tasks: plan.tasks.map((task) => ({ id: task.id, capability: task.capability, arguments: task.arguments, status: task.status, started: task.started === true, dependsOn: task.dependsOn, relatedIntentIds: task.relatedIntentIds, utility: task.utility })),
            }));
            return new Response(JSON.stringify({ sessionId: entry.sessionId, agentId: entry.agentId, workspaceId: entry.workspaceId, instanceId: entry.instanceId, turnId: entry.turnId, revision: entry.revision, createdAt: entry.createdAt, expiresAt: entry.expiresAt, predictions: canvas.ordered(sessionId, entry.predictions, true), plans, draftPreview, director: policy }), {
              status: 200, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
            });
          },
        }),
      'dsh-speculative:next-intents-route',
    );
    ctx.effect(
      () =>
        connection.fetch.register({
          path: '/api/speculative/stats',
          methods: ['GET'],
          requestBody: 'buffered',
          fetch: async () => {
            await dashboardSettingsLoaded;
            return new Response(JSON.stringify(stats()), {
              status: 200,
              headers: {
                'content-type': 'application/json; charset=utf-8',
                'cache-control': 'no-store'
              }
            });
          }
        }),
      'dsh-speculative:stats-route'
    );
    ctx.effect(
      () =>
        connection.fetch.register({
          path: '/api/speculative/diagnostics',
          methods: ['GET'],
          requestBody: 'buffered',
          fetch: async () =>
        new Response(JSON.stringify(buildDiagnostics({
          stats: stats(),
          pluginVersion: VERSION,
          events: diagnosticsRecorder.snapshot().events,
          errors: diagnosticsRecorder.snapshot().errors,
        })), {
              status: 200,
              headers: {
                'content-type': 'application/json; charset=utf-8',
                'cache-control': 'no-store'
              }
            })
        }),
      'dsh-speculative:diagnostics-route'
    );
  }

  if (connection?.fetch?.register) {
    ctx.effect(
      () =>
        connection.fetch.register({
          path: '/api/speculative/settings',
          methods: ['GET', 'POST'],
          requestBody: 'buffered',
          fetch: async (request) => {
            await dashboardSettingsLoaded;
            if (request.method === 'POST') {
              let payload = null;
              try { payload = await request.json(); } catch { payload = null; }
              if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
                const before = dashboardSettings;
                if (['collaborate', 'guide'].includes(payload.dialogueMode) &&
                    payload.dialogueMode !== before.dialogueMode && payload.confirmDialogue !== true) {
                  return Response.json({ error: 'confirmation-required' }, { status: 400 });
                }
                const next = sanitizeDashboardSettings({ ...dashboardSettings, ...payload });
                if (next.modelPrompt && !before.modelPrompt && (payload.confirmModelPrompt !== true ||
                    !request.headers.get('content-type')?.startsWith('application/json'))) {
                  return Response.json({ error: 'confirmation-required' }, { status: 400 });
                }
                if (next.sessionPrompt && !before.sessionPrompt && (payload.confirmSessionPrompt !== true ||
                    !request.headers.get('content-type')?.startsWith('application/json'))) {
                  return Response.json({ error: 'session-confirmation-required' }, { status: 400 });
                }
                if (next.hostPrompt && !before.hostPrompt && (payload.confirmHostPrompt !== true ||
                    !request.headers.get('content-type')?.startsWith('application/json'))) {
                  return Response.json({ error: 'host-confirmation-required' }, { status: 400 });
                }
                if (next.hostPrompt !== before.hostPrompt || next.modelPrompt !== before.modelPrompt || next.dialogueMode !== before.dialogueMode ||
                    next.sessionPrompt !== before.sessionPrompt || next.localLearning !== before.localLearning) prompts.clear();
                dashboardSettings = next;
                if (before.dialogueMode !== dashboardSettings.dialogueMode) {
                  config.dialogueMode = dashboardSettings.dialogueMode;
                  clearGuidance();
                  harnessPrediction.resetDialogue();
                  drafts?.clearAll();
                  draftPreviewMemory.clearAll();
                  prefetcher?.cancelAll();
                  for (const id of activeSessionIds) {
                    gitPrefetcher?.cancel(id);
                    intentMemory.cancelDraft(id);
                    transactions.clearSession(id);
                    planningRuntime.clearSession(id);
                  }
                }
                if (before.proactiveHints !== dashboardSettings.proactiveHints ||
                    before.localLearning !== dashboardSettings.localLearning) clearGuidance();
                if (before.localLearning !== dashboardSettings.localLearning) {
                  future.clearAll();
                  canvas.resetPolicy();
                  harnessPrediction.clearAll();
                  suggestionFeedback.clearAll();
                  intentMemory.clearLearning();
                  sessionPredictions.clearAll();
                }
                if (before.proactiveHints !== dashboardSettings.proactiveHints) harnessPrediction.discardResults();
                config.proactiveHints = dashboardSettings.proactiveHints;
                applyRuntimeMode(dashboardSettings.mode);
                dashboardSettingsPersisted = false;
                if (dashboardSettingsPath) {
                  try {
                    await mkdir(path.dirname(dashboardSettingsPath), { recursive: true });
                    await writeFile(dashboardSettingsPath, `${JSON.stringify(dashboardSettings, null, 2)}\n`, 'utf8');
                    dashboardSettingsPersisted = true;
                  } catch {
                    // Persistence failure keeps validated in-memory settings.
                  }
                }
              }
            }
            return new Response(JSON.stringify({ settings: dashboardSettings, persisted: dashboardSettingsPersisted }), {
              status: 200,
              headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
            });
          },
        }),
      'dsh-speculative:settings-route',
    );
    ctx.effect(
      () =>
        connection.fetch.register({
          path: '/api/speculative/privacy/clear',
          methods: ['POST'],
          requestBody: 'buffered',
          fetch: async () => {
            prompts.reset();
            future.clearAll();
            clearGuidance();
            canvas.clearAll();
            harnessPrediction.clearAll();
            intentMemory.clearAll();
            draftPreviewMemory.clearAll();
            idlePreparer?.clearAll();
            intentEngine.clearAll();
            sessionPredictions.clearAll();
            suggestionFeedback.clearAll();
            prefetcher?.cancelAll();
            sequencePrefetcher?.cancelAll();
            streamPrefetcher?.cancelAll();
            streamStates.clear();
            streamJobsBySession.clear();
            for (const id of activeSessionIds) {
              gitPrefetcher?.cancel(id);
              transactions.clearSession(id);
              predictionRuntime?.clearSession(id);
              trajectoryPredictor?.delete(id);
              planningRuntime.clearSession(id);
            }
            activeSessionIds.clear();
            drafts?.clearAll();
            history.clearAll();
            sequence.clearAll();
            feedback.clearAll();
            lastPlainRevision.clear();
            store.clear();
            commandStore?.clear();
            searchReuse.clear();
            toolPreviews.clear();
            try { await Promise.all([workflows.clear(), harnessPrediction.clearPreferences(), harnessPrediction.clearWorkspaceMemory()]); } catch { return Response.json({ cleared: false }, { status: 503 }); }
            return new Response(JSON.stringify({ cleared: true, learning: intentMemory.stats() }), {
              status: 200,
              headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
            });
          },
        }),
      'dsh-speculative:privacy-clear-route',
    );
    ctx.effect(() => connection.fetch.register({
      path:'/api/speculative/document',methods:['POST'],requestBody:'buffered',
      fetch:async request=>{
        const reply=body=>Response.json(body??{}, {headers:{'cache-control':'no-store'}});
        try{
          const {sessionId:id,file,cwd}=await request.json();
          const active=()=>typeof id==='string' && activeSessionIds.has(id) && guidanceEnabled() && config.idlePrepare && !request.signal?.aborted;
          if(!active() || typeof cwd!=='string' || typeof file!=='string')return reply();
          const agent=agents.get(id);
          const result=await harnessPrediction.documentPreview(agent,file,cwd,request.signal);
          return reply(active() && agents.get(id)===agent ? result : null);
        }catch{return reply();}
      }
    }),'dsh-speculative:document-route');
    ctx.effect(
      () => connection.fetch.register({
        path: '/api/speculative/guidance',
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: async request => {
          const reply = valid => Response.json({ valid }, { headers: { 'cache-control': 'no-store' } });
          let payload;
          try { payload = await request.json(); } catch { return reply(false); }
          const id = payload?.sessionId;
          if (typeof id !== 'string' || !activeSessionIds.has(id) || !guidanceEnabled()) return reply(false);
          const draft = drafts?.get(id);
          if (!draft || draft.phase !== 'plain' || draft.rawPhase !== 'plain' ||
              draft.instanceId !== payload.instanceId || draft.revision !== payload.revision) return reply(false);
          let cwd;
          try { cwd = await workingDirectory.ensure(agents.get(id), request.signal); } catch { return reply(false); }
          if (!guidanceEnabled() || pendingGuidance.has(id) || drafts?.get(id) !== draft || request.signal?.aborted) return reply(false);
          return reply(guidance.respond(id, sha256Text(cwd), draft.text, dashboardSettings.localLearning, payload.token, payload.action));
        },
      }),
      'dsh-speculative:guidance-route',
    );
    ctx.effect(
      () => connection.fetch.register({
        path: '/api/speculative/canvas',
        methods: ['GET', 'POST'],
        requestBody: 'buffered',
        fetch: async request => {
          const url = new URL(request.url, 'http://localhost');
          const id = url.searchParams.get('sessionId') ?? '';
          const reply = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
          if (!id || id.length > 160) return reply({ result: 'invalid' }, 400);
          const empty = { sessionId: id, branches: [], replay: [], materials: [] };
          const revision = canvas.token(id);
          let payload;
          if (request.method === 'POST') {
            try { payload = await request.json(); } catch { return reply({ result: 'invalid' }, 400); }
            if (!payload || (revision && payload.revision !== revision)) return reply({ ...empty, result: 'stale' });
          }
          // A restored conversation has no in-process canvas until the first
          // claim. Only the live agent's own memory may be managed here.
          if (!revision) {
            const agent = agents?.get?.(id);
            const current = () => agent?.id === id && !request.signal?.aborted && memoryEnabled() &&
              agents?.get?.(id) === agent && !canvas.token(id);
            if (!current() || !config.idlePrepare) return reply(empty);
            const stamp = value => sha256Text(id + ':memory:' + value);
            let result;
            if (payload) {
              if (!payload.longMemory?.revision || payload.action || payload.memory || payload.text ||
                  payload.revision !== stamp(payload.longMemory.revision)) return reply({ ...empty, result: 'stale' });
              result = await harnessPrediction.workspaceMemory(agent, payload.longMemory, 1000, current) ?? 'stale';
            }
            const longMemory = await harnessPrediction.workspaceMemory(agent, null, 500, current);
            if (!current() || !longMemory?.revision) return reply(empty);
            return reply({ ...empty, longMemory, result, revision: stamp(longMemory.revision) });
          }
          const workspace = canvas.workspace(id);
          if (workspace) {
            let cwd;
            try { cwd = await workingDirectory.ensure(agents?.get?.(id), request.signal); } catch { return reply(empty); }
            if (!cwd || sha256Text(path.resolve(cwd)) !== workspace) return reply(empty);
          }
          // Restoring a label never resurrects an expired read. Check file
          // identity and tool availability again before exposing any status.
          await revalidatePlans(id, AbortSignal.timeout(config.prefetchTimeoutMs));
          if (request.signal?.aborted || revision !== canvas.token(id) || workspace !== canvas.workspace(id)) {
            return reply({ ...empty, result: 'stale' });
          }
          let memory, longMemory, result;
          if (payload?.longMemory && (payload.memory || payload.action || payload.text)) return reply({ ...empty, result: 'invalid' });
          if (memoryEnabled() && workspace && config.idlePrepare) {
            const current = () => memoryEnabled() && !request.signal?.aborted &&
              revision === canvas.token(id) && workspace === canvas.workspace(id);
            const agent = agents?.get?.(id);
            if (payload?.longMemory) result = await harnessPrediction.workspaceMemory(agent, payload.longMemory, 1000, current, workspace);
            longMemory = await harnessPrediction.workspaceMemory(agent, null, 500, current, workspace);
            if (!current()) return reply({ ...empty, result: 'stale' });
          }
          if (memoryEnabled() && future.scope(id)) {
            const scope = future.scope(id);
            try {
              const cwd = await workingDirectory.ensure(agents.get(id), request.signal);
              if (scope !== sha256Text(path.resolve(cwd))) return reply(empty);
              const library = await workflows.read(scope);
              const savedRevision = () => library.saved && sha256Text(JSON.stringify(library.saved));
              const current = () => memoryEnabled() && !request.signal?.aborted && revision === canvas.token(id);
              if (!current()) return reply({ ...empty, result: 'stale' });
              const view = future.view(id, scope);
              const command = payload?.memory;
              if (command?.action === 'save') {
                const valid = () => current() && view?.token === command.token &&
                  !!view?.workflow && future.view(id, scope)?.token === command.token && command.confirm === true;
                if (!valid() || command.savedRevision !== savedRevision()) return reply({ ...empty, result: 'stale' });
                result = await workflows.save(scope, view.workflow, valid, library.saved);
                if (!valid()) return reply({ ...empty, result: 'stale' });
                if (result === 'ok') library.saved = view.workflow;
              } else if (command) {
                result = future.control(id, scope, command, canvas.view(id, intentEngine.plans(id)));
              }
              const latest = future.view(id, scope);
              if (latest) memory = { ...latest, ...library, savedRevision: savedRevision() };
            } catch {
              if (payload?.memory) result = 'unavailable';
            }
          }
          if (request.signal?.aborted || revision !== canvas.token(id)) return reply({ ...empty, result: 'stale' });
          if (payload?.memory || payload?.longMemory) result ??= 'stale';
          else if (payload) result = canvas.control(id, payload, intentEngine.plans(id),
            (taskId, intentId) => intentEngine.requestCancel(id, taskId, intentId),
            (taskId, intentId) => intentEngine.restoreShared(id, intentId, taskId));
          if (revision !== canvas.token(id)) harnessPrediction.discardResults(id);
          const relay = workspace && harnessPrediction.handoffView(agents?.get?.(id), workspace);
          return reply({ ...canvas.view(id, intentEngine.plans(id)), ...relay, director: director(id, memory?.next?.id), memory, longMemory, result });
        },
      }),
      'dsh-speculative:canvas-route',
    );
    ctx.effect(
      () =>
        connection.fetch.register({
          path: '/api/speculative/prepare/cancel',
          methods: ['POST'],
          requestBody: 'buffered',
          fetch: async (request) => {
            let payload = null;
            try { payload = await request.json(); } catch { payload = null; }
            const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId : '';
            const taskId = typeof payload?.taskId === 'string' ? payload.taskId : '';
            const valid = sessionId.length > 0 && sessionId.length <= 160 && activeSessionIds.has(sessionId)
              && taskId.length > 0 && taskId.length <= 320 && (payload.intentId === undefined || typeof payload.intentId === 'string');
            const status = valid ? intentEngine.requestCancel(sessionId, taskId, payload.intentId) : 'unknown';
            const canceled = status === 'stopped';
            return new Response(JSON.stringify({ canceled, status }), { status: status === 'unknown' ? 400 : 200, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
          },
        }),
      'dsh-speculative:prepare-cancel-route',
    );
    ctx.effect(
      () =>
        connection.fetch.register({
          path: '/api/speculative/intent-feedback',
          methods: ['POST'],
          requestBody: 'buffered',
          fetch: async (request) => {
            let payload = null;
            try { payload = await request.json(); } catch { payload = null; }
            const legacyEvent = payload?.outcome === 'rejected' ? 'dismissed' : null;
            const event = payload?.event ?? legacyEvent;
            const id = payload?.sessionId;
            const activity = canvas.activity(id);
            if (payload?.revision !== undefined && (!activity || payload.revision !== canvas.token(id))) {
              return Response.json({ recorded: false, weight: 0, settled: false });
            }
            if (['result-shown', 'result-copied', 'result-dismissed'].includes(event)) {
              const draft = drafts?.get(id);
              const valid = () => guidanceEnabled() && config.idlePrepare && draft && drafts.get(id) === draft &&
                draft.rawPhase === 'plain' && draft.phase === 'plain' && draft.instanceId === payload.draftInstance &&
                draft.revision === payload.draftRevision && payload.revision === canvas.token(id) && !request.signal.aborted;
              if (!valid()) return Response.json({ recorded: false });
              try {
                const cwd = await workingDirectory.ensure(agents?.get?.(id), request.signal);
                const ready = cwd && valid() && harnessPrediction.result(id, draft.text, sha256Text(path.resolve(cwd)));
                const recorded = canvas.resultFeedback(id, ready, payload.key, event);
                if (recorded && event === 'result-dismissed') harnessPrediction.discardResults(id);
                return Response.json({ recorded });
              } catch { return Response.json({ recorded: false }); }
            }
            const visible = typeof id === 'string' ? sessionPredictions.query(id)?.predictions ?? [] : [];
            const current = canvas.ordered(id, visible, true).some(p => p.id === payload?.intentId);
            const signal = activity && guidanceEnabled() && memoryEnabled() && payload.revision === canvas.token(id) &&
              (current || !payload.intentId) && ['displayed', 'inserted', 'dismissed'].includes(event);
            if (signal) {
              activity[event] = true;
              if (!payload.intentId) return Response.json({ recorded: true, weight: 0, settled: false });
            }
            const valid = current && typeof id === 'string' && id.length > 0 && id.length <= 160
              && typeof payload.intentId === 'string' && payload.intentId.length > 0 && payload.intentId.length <= 160
              && typeof event === 'string' && ['displayed', 'clicked', 'inserted', 'edited', 'dismissed', 'abandoned', 'failed'].includes(event);
            const result = valid ? suggestionFeedback.record({ sessionId: payload.sessionId, intentId: payload.intentId, event, natural: payload.natural === true }) : { recorded: false, weight: 0, settled: false };
            let applied = true;
            if (result.recorded && result.weight !== 0) applied = dashboardSettings.localLearning && intentMemory.feedback(payload.sessionId, payload.intentId, result.weight > 0 ? 'accepted' : 'rejected');
            return new Response(JSON.stringify({ recorded: Boolean(result.recorded && applied), weight: result.weight, settled: result.settled ?? false }), {
              status: valid ? 200 : 400,
              headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
            });
          },
        }),
      'dsh-speculative:intent-feedback-route',
    );
  }

  ctx.on('agent/disposed', ({ agent }) => {
    handleFailure('session-switched', agent.id);
    prompts.clear(agent.id);
    costAccountant.clearSession(agent.id);
    intentMemory.clear(agent.id);
    draftPreviewMemory.clear(agent.id);
    clearPreparation(agent.id);
    suggestionFeedback.clearSession(agent.id);
    activeSessionIds.delete(agent.id);
    lastConfirmedDraft.delete(agent.id);
    drafts?.clear(agent.id);
    history.delete(agent.id);
    sequence.delete(agent.id);
    commandStore?.dropAgent(agent.id);
    feedback.delete(agent.id);
    predictionRuntime?.clearSession(agent.id);
    trajectoryPredictor?.delete(agent.id);
    planningRuntime.clearSession(agent.id);
    transactions.clearSession(agent.id);
    lastPlainRevision.delete(agent.id);
    interactionLifecycle.onAgentDisposed(agent);
    interactionRevisions.clear(agent.id);
  });
  ctx.on('agent/assistant-stream', createModelStreamObserver({
    bus: interactionBus,
    revisions: interactionRevisions,
  }));
}
