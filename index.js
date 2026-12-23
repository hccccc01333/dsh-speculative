import { appendFile, mkdir } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ReuseStore } from './src/store.js';
import { createReuseService } from './src/reuse.js';
import { ReadHistory } from './src/read-history.js';
import { ToolNgramPredictor, tokenFromToolResult } from './src/sequence-predictor.js';
import { DraftStore } from './src/draft-store.js';
import { createDraftIngress } from './src/draft-ingress.js';
import { createPrefetcher, createSpeculationGuard, speculation } from './src/prefetch.js';
import { deriveHistoryCandidates } from './src/intent-rules.js';
import { sha256Text } from './src/hash.js';
import { filePathFromArguments } from './src/stream-args.js';

export const name = 'dsh-speculative';
export const inject = ['tools'];

const pluginDir = path.dirname(fileURLToPath(import.meta.url));
const VERSION = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf8')
).version;

function integer(value, fallback, min, max) {
  return Number.isInteger(value) && value >= min && value <= max ? value : fallback;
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
    historyEnabled: config.historyEnabled !== false,
    historyLimit: integer(config.historyLimit, 2, 1, 8),
    historyPerSession: integer(config.historyPerSession, 16, 1, 256),
    sequenceEnabled: config.sequenceEnabled !== false,
    sequenceMinCount: integer(config.sequenceMinCount, 2, 1, 100),
    sequenceMinConfidence: numberInRange(config.sequenceMinConfidence, 0.5, 0, 1),
    ngramOrder: integer(config.ngramOrder, 2, 1, 3),
    streamPrefetchEnabled: config.streamPrefetchEnabled !== false,
    graphEnabled: config.graphEnabled !== false,
    auditFile: typeof config.auditFile === 'string' ? config.auditFile : ''
  };
}

export function apply(ctx, rawConfig) {
  const config = readConfig(rawConfig);
  if (!config.enabled) return;

  const store = new ReuseStore({
    maxEntries: config.maxEntries,
    ttlMs: config.ttlMs
  });

  let audit = () => {};
  if (config.auditFile.length > 0) {
    const auditPath = path.isAbsolute(config.auditFile)
      ? config.auditFile
      : path.join(pluginDir, '.state', config.auditFile);
    let chain = mkdir(path.dirname(auditPath), { recursive: true }).catch(() => {});
    audit = (event) => {
      const line = `${JSON.stringify({ ts: new Date().toISOString(), ...event })}\n`;
      chain = chain.then(() => appendFile(auditPath, line, 'utf8')).catch(() => {});
    };
  }

  const getService = (name) => (typeof ctx.get === 'function' ? ctx.get(name) : undefined);
  const workingDirectory = getService('workingDirectory');
  const agents = getService('agents');
  const connection = getService('connection');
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
  let sequencePrefetcher = null;
  let streamPrefetcher = null;
  let sequenceRevision = 0;
  let streamRevision = 0;
  const streamStates = new Map();
  const streamJobsBySession = new Map();
  const resolvePath = workingDirectory
    ? async (agent, signal, filePath) => {
        const cwd = await workingDirectory.ensure(agent, signal);
        return path.resolve(cwd, filePath);
      }
    : undefined;

  const service = createReuseService({
    store,
    maxFileBytes: config.maxFileBytes,
    maxValueChars: config.maxValueChars,
    audit,
    resolvePath,
    onRead: (agentId, filePath) => {
      history.record(agentId, filePath);
    }
  });

  ctx.on('tools/execute', (exec, next) => service.handle(exec, next));

  let prefetcher = null;
  if (config.prefetchEnabled) {
    prefetcher = createPrefetcher({
      tools: ctx.tools,
      getAgent: (sessionId) => agents?.get?.(sessionId),
      workingDirectory,
      recordResult: service.recordResult,
      audit,
      maxPerDraft: config.maxPrefetch,
      timeoutMs: config.prefetchTimeoutMs
    });
    if (config.sequenceEnabled) {
      sequencePrefetcher = createPrefetcher({
        tools: ctx.tools,
        getAgent: (sessionId) => agents?.get?.(sessionId),
        workingDirectory,
        recordResult: service.recordResult,
        audit: (event) => audit({ ...event, source: 'sequence' }),
        maxPerDraft: 1,
        timeoutMs: config.prefetchTimeoutMs
      });
    }
    if (config.streamPrefetchEnabled) {
      streamPrefetcher = createPrefetcher({
        tools: ctx.tools,
        getAgent: (sessionId) => agents?.get?.(sessionId),
        workingDirectory,
        recordResult: service.recordResult,
        audit: (event) => audit({ ...event, source: 'stream' }),
        maxPerDraft: 1,
        timeoutMs: config.prefetchTimeoutMs
      });
    }
    const guard = createSpeculationGuard();
    ctx.on('tools/pre-execute', (exec, next) => guard.preExecute(exec, next), { prepend: true });
    ctx.on('approval/request', (request, next) => guard.approval(request, next), { prepend: true });
    ctx.on('agent/disposed', ({ agent }) => {
      prefetcher?.cancel(agent.id);
      sequencePrefetcher?.cancel(agent.id);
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
        if (!exec || exec.toolStep === undefined) return;
        const sessionId = exec.agent?.id;
        if (typeof sessionId !== 'string' || sessionId.length === 0) return;

        const token = tokenFromToolResult(exec, result);
        const prediction = sequence.observe(sessionId, token);
        if (!prediction) return;
        if (prediction.token.kind !== 'read' || typeof prediction.token.path !== 'string') return;
        if (prediction.token.path === token.path) return;

        sequenceRevision += 1;
        sequencePrefetcher.schedule(
          { sessionId, revision: sequenceRevision, instanceId: 'sequence' },
          [
            {
              id: 'file.read',
              capability: 'file.read',
              arguments: { path: prediction.token.path },
              confidence: prediction.confidence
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
          state = { sessionId: agent.id, calls: new Map(), jobs: new Set() };
          streamStates.set(attemptKey, state);
        }

        const scheduleRead = (index, path) => {
          if (typeof path !== 'string' || path.length === 0) return;
          const call = state.calls.get(index) ?? { name: '', args: '', scheduledPath: null };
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
                confidence: 0.75
              }
            ]
          );
          audit({ event: 'stream', tool: 'read', to: sha256Text(path).slice(0, 12) });
        };

        if (frame.type === 'chunk') {
          const chunk = frame.chunk;
          if (!chunk) return;
          if (chunk.type === 'tool-call-delta') {
            const call = state.calls.get(chunk.index) ?? { name: '', args: '', scheduledPath: null };
            if (typeof chunk.name === 'string' && chunk.name.length > 0) call.name = chunk.name;
            if (typeof chunk.argumentsDelta === 'string') call.args += chunk.argumentsDelta;
            state.calls.set(chunk.index, call);
            if (call.name === 'read') {
              const path = filePathFromArguments(call.args);
              if (path) scheduleRead(chunk.index, path);
            }
          } else if (chunk.type === 'block-end') {
            const block = chunk.block;
            if (block && block.type === 'tool-call' && block.name === 'read' && typeof block.arguments === 'string') {
              const call = state.calls.get(chunk.index) ?? { name: '', args: '', scheduledPath: null };
              call.name = 'read';
              call.args = block.arguments;
              state.calls.set(chunk.index, call);
              const path = filePathFromArguments(block.arguments);
              if (path) scheduleRead(chunk.index, path);
            }
          }
        } else if (frame.type === 'end') {
          if (frame.outcome?.kind === 'abandoned') {
            for (const jobKey of state.jobs) streamPrefetcher.cancel(jobKey);
          }
          streamStates.delete(attemptKey);
        }
      });
    }
  }

  let drafts = null;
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
      historicalCandidates: (sessionId, text) =>
        config.historyEnabled
          ? deriveHistoryCandidates(text, history.recent(sessionId, config.historyLimit))
          : [],
      onSnapshot: (snapshot, candidates) => {
        if (snapshot.phase === 'plain' && candidates.length > 0) prefetcher?.schedule(snapshot, candidates);
        else prefetcher?.cancel(snapshot.sessionId);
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
        historyEnabled: config.historyEnabled,
        graphEnabled: config.graphEnabled
      },
      reuse: service.stats(),
      draft: { sessions: drafts ? drafts.size() : 0 },
      history: { sessions: history.size() },
      sequence: { sessions: sequence.size() },
      prefetch: prefetcher ? prefetcher.stats() : null,
      sequencePrefetch: sequencePrefetcher ? sequencePrefetcher.stats() : null,
      streamPrefetch: streamPrefetcher ? streamPrefetcher.stats() : null
    });
    ctx.effect(
      () =>
        connection.fetch.register({
          path: '/api/speculative/stats',
          methods: ['GET'],
          requestBody: 'buffered',
          fetch: async () =>
            new Response(JSON.stringify(stats()), {
              status: 200,
              headers: {
                'content-type': 'application/json; charset=utf-8',
                'cache-control': 'no-store'
              }
            })
        }),
      'dsh-speculative:stats-route'
    );
  }
}
