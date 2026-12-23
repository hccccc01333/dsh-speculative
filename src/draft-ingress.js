import { deriveCandidates, mergeCandidates } from './intent-rules.js';
import { buildIntentGraph } from './intent-graph.js';

function summarizeGraph(graph) {
  if (!graph || !Array.isArray(graph.tasks)) return null;
  const ids = new Map();
  graph.tasks.forEach((task, index) => ids.set(task.id, `t${index + 1}`));
  return {
    branches: (graph.branches ?? []).map((branch) => ({
      id: branch.id,
      probability: branch.probability,
      tasks: (branch.tasks ?? []).map((id) => ids.get(id)).filter(Boolean),
    })),
    tasks: graph.tasks.map((task) => ({
      id: ids.get(task.id),
      capability: task.capability,
      probability: task.probability,
      branches: task.branches,
      dependencies: (task.dependencies ?? []).map((id) => ids.get(id)).filter(Boolean),
    })),
  };
}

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
    let candidates = Array.isArray(snapshot.candidates) ? snapshot.candidates : [];
    let graph = snapshot.graph ?? null;

    if (!result.unchanged) {
      candidates = [];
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
      graph =
        graphEnabled && snapshot.phase === 'plain' && candidates.length > 0
          ? buildIntentGraph({ text: snapshot.text, candidates })
          : null;
      store.setGraph(snapshot.sessionId, snapshot.revision, graph);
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
          ...summarizeGraph(graph),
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
