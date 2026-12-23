import { deriveCandidates, mergeCandidates } from './intent-rules.js';
import { buildIntentGraph } from './intent-graph.js';

export function createDraftIngress({
  store,
  audit = () => {},
  maxCandidates = 3,
  onSnapshot = () => {},
  historicalCandidates = () => [],
  graphEnabled = true,
}) {
  return function ingest(body) {
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      return { status: 400, body: { ok: false, error: 'bad-request' } };
    }
    const result = store.update(body);
    if (!result.accepted) {
      return { status: 200, body: { ok: false, reason: result.reason } };
    }

    const snapshot = result.snapshot;
    let candidates = [];
    if (snapshot.phase === 'plain') {
      candidates = deriveCandidates(snapshot.text);
      const extra = historicalCandidates(snapshot.sessionId, snapshot.text);
      if (Array.isArray(extra) && extra.length > 0) {
        candidates = mergeCandidates(candidates, extra, maxCandidates);
      } else {
        candidates = candidates.slice(0, maxCandidates);
      }
    }
    store.setCandidates(snapshot.sessionId, snapshot.revision, candidates);
    const graph =
      graphEnabled && snapshot.phase === 'plain' && candidates.length > 0
        ? buildIntentGraph({ text: snapshot.text, candidates })
        : null;
    store.setGraph(snapshot.sessionId, snapshot.revision, graph);

    if (!result.unchanged) {
      audit({
        event: 'draft',
        phase: snapshot.phase,
        revision: snapshot.revision,
        chars: snapshot.charCount,
        candidates: candidates.map((candidate) => candidate.id),
      });
      onSnapshot(snapshot, candidates);
    }

    return {
      status: 200,
      body: {
        ok: true,
        accepted: true,
        unchanged: result.unchanged === true,
        revision: snapshot.revision,
        phase: snapshot.phase,
        graph: graph === null ? null : {
          branches: graph.branches,
          tasks: graph.tasks.map(({ id, capability, probability, branches, dependencies }) => ({
            id,
            capability,
            probability,
            branches,
            dependencies,
          })),
        },
        candidates: candidates.map(({ id, capability, title, confidence }) => ({
          id,
          capability,
          title,
          confidence,
        })),
      },
    };
  };
}
