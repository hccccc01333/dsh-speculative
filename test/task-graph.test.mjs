import test from 'node:test';
import assert from 'node:assert/strict';
import { TaskGraph, taskSignature } from '../src/planning/task-graph.ts';

test('task graph merges shared tasks across branches', () => {
  const graph = new TaskGraph(1);
  const first = graph.addOrMergeTask({
    id: 't-read',
    toolName: 'read',
    args: { file_path: 'src/a.js' },
    dependencies: ['t-root'],
    branchIds: ['branch-1'],
    confidence: 0.5,
    riskLevel: 0,
    requiredSlots: ['file_path'],
  });
  const merged = graph.addOrMergeTask({
    id: 't-read-branch-2',
    toolName: 'read',
    args: { file_path: 'src/a.js' },
    dependencies: ['t-root', 't-tests'],
    branchIds: ['branch-2'],
    confidence: 0.8,
    riskLevel: 0.1,
    estimatedLatencyMs: 12,
    requiredSlots: ['file_path'],
  });
  assert.equal(merged.id, first.id);
  assert.deepEqual(merged.branchIds, ['branch-1', 'branch-2']);
  assert.deepEqual(merged.dependencies, ['t-root', 't-tests']);
  assert.equal(merged.confidence, 0.8);
  assert.equal(merged.riskLevel, 0.1);
  assert.equal(graph.size(), 1);
  assert.equal(taskSignature('read', { file_path: 'src/a.js' }), taskSignature('read', { file_path: 'src/a.js' }));
  assert.notEqual(taskSignature('read', { file_path: 'src/a.js' }), taskSignature('read', { file_path: 'src/b.js' }));
});

test('task graph diff retains, changes, removes and invalidates transitive descendants', () => {
  const graph = new TaskGraph(1);
  graph.addTask({ id: 'a', toolName: 'workspace.resolve', args: {}, confidence: 0.9, status: 'done' });
  graph.addTask({ id: 'b', toolName: 'files.list', args: { path: 'src' }, dependencies: ['a'], confidence: 0.6 });
  graph.addTask({ id: 'c', toolName: 'read', args: { file_path: 'src/old.js' }, dependencies: ['b'], confidence: 0.5 });
  graph.addTask({ id: 'd', toolName: 'git.log', args: { limit: 20 }, dependencies: ['a'], confidence: 0.6 });
  graph.addTask({ id: 'e', toolName: 'files.search', args: { query: 'TODO' }, dependencies: ['c'], confidence: 0.4 });

  const diff = graph.applyUpdate(2, [
    { id: 'a', toolName: 'workspace.resolve', args: {}, confidence: 0.9 },
    { id: 'b', toolName: 'files.list', args: { path: 'src/new' }, dependencies: ['a'], confidence: 0.6 },
    { id: 'd', toolName: 'git.log', args: { limit: 20 }, dependencies: ['a'], confidence: 0.6 },
    { id: 'e', toolName: 'files.search', args: { query: 'TODO' }, dependencies: ['c'], confidence: 0.4 },
    { id: 'f', toolName: 'read', args: { file_path: 'src/new.js' }, dependencies: ['b'], confidence: 0.7 },
  ]);

  assert.deepEqual(diff.removedNodes.map((node) => node.id), ['c']);
  assert.deepEqual(diff.changedNodes.map((node) => node.id), ['b']);
  assert.deepEqual(diff.addedNodes.map((node) => node.id), ['f']);
  assert.deepEqual(diff.retainedNodes.map((node) => node.id).sort(), ['a', 'd']);
  assert.deepEqual(diff.invalidatedDescendants.map((node) => node.id).sort(), ['e', 'f']);

  assert.equal(graph.revision(), 2);
  assert.equal(graph.get('c'), null);
  assert.equal(graph.get('a').status, 'done');
  assert.equal(graph.get('b').status, 'planned');
  assert.equal(graph.get('b').args.path, 'src/new');
  assert.equal(graph.get('e').status, 'stale');
  assert.equal(graph.get('f').status, 'stale');
  assert.equal(graph.get('d').status, 'planned');
  assert.equal(graph.get('b').revision, 2);
  assert.deepEqual(graph.statusCounts(), { planned: 2, ready: 0, running: 0, done: 1, failed: 0, cancelled: 0, stale: 2 });
});

test('task graph readiness checks dependencies, slots, revision, risk, budget, authorization and transitions', () => {
  const graph = new TaskGraph(1);
  graph.addTask({
    id: 't1', toolName: 'read', args: { file_path: 'src/a.js' }, confidence: 0.8,
    requiredSlots: ['file_path'], riskLevel: 0.1, estimatedLatencyMs: 10, estimatedCost: 0,
  });
  graph.addTask({
    id: 't2', toolName: 'read', args: {}, dependencies: ['t1'], confidence: 0.7,
    requiredSlots: ['file_path'], riskLevel: 0.2, estimatedLatencyMs: 10, estimatedCost: 0,
  });
  graph.addTask({
    id: 't3', toolName: 'files.list', args: { path: 'src' }, dependencies: ['t1'], confidence: 0.6,
    riskLevel: 0.4, estimatedLatencyMs: 50, estimatedCost: 2,
  });

  const base = { currentRevision: 1, allowedRiskLevel: 0.5, budgetRemainingCost: 5, budgetRemainingMs: 100 };
  assert.deepEqual(graph.readyNodes(base).map((node) => node.id), ['t1']);
  assert.deepEqual(graph.readyNodes({ ...base, currentRevision: 2 }).map((node) => node.id), []);
  assert.deepEqual(graph.readyNodes({ ...base, budgetRemainingMs: 5 }).map((node) => node.id), []);
  assert.deepEqual(graph.readyNodes({ ...base, authorized: () => false }).map((node) => node.id), []);
  assert.deepEqual(graph.readyNodes({ ...base, authorized: () => true }).map((node) => node.id), ['t1']);

  const marked = graph.markReady(base);
  assert.deepEqual(marked.map((node) => node.id), ['t1']);
  assert.equal(graph.get('t1').status, 'ready');
  assert.deepEqual(graph.readyNodes(base), []);
  assert.throws(() => graph.transition('t1', 'done'), /invalid task transition/);
  graph.transition('t1', 'running');
  graph.transition('t1', 'done');

  assert.deepEqual(graph.readyNodes(base).map((node) => node.id), ['t3']);
  assert.deepEqual(graph.readyNodes({ ...base, allowedRiskLevel: 0.3, budgetRemainingCost: 1 }).map((node) => node.id), []);
  assert.deepEqual(graph.readyNodes({ ...base, budgetRemainingCost: 1 }).map((node) => node.id), []);
  const afterT1 = graph.readyNodes({ ...base, budgetRemainingMs: 20 }).map((node) => node.id);
  assert.deepEqual(afterT1, []);
  assert.deepEqual(graph.readyNodes(base).map((node) => node.id), ['t3']);
});
