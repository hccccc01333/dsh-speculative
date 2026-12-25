import test from 'node:test';
import assert from 'node:assert/strict';
import { PlanCoordinator, planTasksFromCandidates, taskIdFor } from '../src/planning/planner.ts';
import { createPlanningRuntime } from '../src/planning/runtime.ts';

function candidate(toolName, args, source = 'rule', extra = {}) {
  return {
    intentId: `${source}:${toolName}`,
    toolName,
    arguments: args,
    confidence: 0.6,
    source,
    requiredSlots: toolName === 'read' ? ['file_path'] : [],
    estimatedLatencyMs: 5,
    estimatedCost: 0,
    revision: 1,
    ...extra,
  };
}

test('planner maps candidates to shared task nodes with stable ids and root dependencies', () => {
  const candidates = [
    candidate('workspace.resolve', {}),
    candidate('files.list', {}),
    candidate('git.log', { limit: 20 }),
    candidate('read', { file_path: 'src/a.js' }, 'sequence'),
    candidate('read', { file_path: 'src/a.js' }, 'rule', { confidence: 0.8 }),
  ];
  const tasks = planTasksFromCandidates(3, candidates);
  assert.equal(tasks.length, 4);
  const rootId = taskIdFor('workspace.resolve', {});
  const readId = taskIdFor('read', { file_path: 'src/a.js' });
  const root = tasks.find((task) => task.id === rootId);
  assert.deepEqual(root.args, {});
  assert.deepEqual(root.dependencies, []);
  assert.deepEqual(root.branchIds, ['rule']);
  assert.equal(root.riskLevel, 0.02);

  const read = tasks.find((task) => task.id === readId);
  assert.deepEqual(read.dependencies, [rootId]);
  assert.deepEqual(read.branchIds, ['sequence', 'rule']);
  assert.equal(read.confidence, 0.8);
  assert.deepEqual(read.requiredSlots, ['file_path']);
  assert.ok(taskIdFor('git.log', { limit: 20 }).startsWith('task-'));
  assert.notEqual(taskIdFor('git.log', { limit: 20 }), taskIdFor('git.log', { limit: 10 }));
});

test('plan coordinator prepares ready nodes, completes dependencies and invalidates removed branches', () => {
  const coordinator = new PlanCoordinator({ revision: 1, maxRiskLevel: 0.3 });
  const rootId = taskIdFor('workspace.resolve', {});
  const listId = taskIdFor('files.list', {});
  const gitId = taskIdFor('git.log', { limit: 20 });
  const grepId = taskIdFor('grep', { pattern: 'TODO' });

  const first = coordinator.prepare(1, [
    candidate('workspace.resolve', {}),
    candidate('files.list', {}),
    candidate('git.log', { limit: 20 }),
  ]);
  assert.equal(first.revision, 1);
  assert.deepEqual(first.ready.map((node) => node.id), [rootId]);
  assert.deepEqual(first.diff.addedNodes.map((node) => node.id).sort(), [rootId, listId, gitId].sort());
  assert.equal(first.counts.ready, 1);

  const resolved = coordinator.complete(rootId, true);
  assert.equal(resolved.task.status, 'done');
  assert.deepEqual(resolved.ready.map((node) => node.id).sort(), [listId, gitId].sort());
  assert.equal(resolved.counts.done, 1);
  assert.equal(resolved.counts.ready, 2);

  const second = coordinator.prepare(2, [
    candidate('workspace.resolve', {}),
    candidate('files.list', {}),
    candidate('grep', { pattern: 'TODO' }, 'sequence'),
  ]);
  assert.deepEqual(second.diff.removedNodes.map((node) => node.id), [gitId]);
  assert.deepEqual(second.diff.addedNodes.map((node) => node.id), [grepId]);
  assert.deepEqual(second.diff.retainedNodes.map((node) => node.id).sort(), [listId, rootId].sort());
  assert.deepEqual(second.diff.invalidatedDescendants, []);
  assert.deepEqual(second.ready.map((node) => node.id).sort(), [grepId, listId].sort());
  assert.equal(coordinator.graph().get(rootId).status, 'done');
  assert.equal(coordinator.graph().get(gitId), null);
  assert.equal(coordinator.graph().get(listId).status, 'ready');

  const completedGrep = coordinator.complete(grepId, true);
  assert.equal(completedGrep.task.status, 'done');
  assert.deepEqual(completedGrep.ready.map((node) => node.id), [listId]);
  const cancelled = coordinator.cancel(listId);
  assert.equal(cancelled.task.status, 'cancelled');
  assert.deepEqual(cancelled.ready, []);
  assert.equal(cancelled.counts.cancelled, 1);
  assert.equal(cancelled.counts.done, 2);
});

test('planning runtime isolates sessions, ignores stale revisions, aggregates and clears', () => {
  const runtime = createPlanningRuntime({ maxSessions: 1, maxRiskLevel: 0.3 });
  const rootId = taskIdFor('workspace.resolve', {});
  const listId = taskIdFor('files.list', {});
  const first = runtime.prepare('s1', 1, [candidate('workspace.resolve', {}), candidate('files.list', {})]);
  assert.ok(first);
  assert.deepEqual(first.ready.map((node) => node.id), [rootId]);
  let stats = runtime.stats();
  assert.equal(stats.sessions, 1);
  assert.equal(stats.tasks, 2);
  assert.equal(stats.ready, 1);
  assert.equal(stats.revisions, 1);

  assert.equal(runtime.prepare('s1', 0, [candidate('workspace.resolve', {})]), null);
  const second = runtime.prepare('s1', 2, [candidate('workspace.resolve', {})]);
  assert.ok(second);
  assert.deepEqual(second.diff.removedNodes.map((node) => node.id), [listId]);
  stats = runtime.stats();
  assert.equal(stats.tasks, 1);
  assert.equal(stats.ready, 1);
  assert.equal(stats.revisions, 2);

  assert.ok(runtime.prepare('s2', 1, [candidate('workspace.resolve', {})]));
  stats = runtime.stats();
  assert.equal(stats.sessions, 1);
  assert.equal(stats.tasks, 1);
  runtime.clearSession('s2');
  stats = runtime.stats();
  assert.equal(stats.sessions, 0);
  assert.equal(stats.tasks, 0);
  runtime.close();
});

test('planning runtime links formal tool lifecycle and exposes only sanitized task details', () => {
  const runtime = createPlanningRuntime();
  const prepared = runtime.prepare('s1', 1, [candidate('read', { file_path: 'secret-path.txt' })]);
  assert.ok(prepared);
  assert.equal(runtime.toolStarted('s1', 'read'), 1);
  let details = runtime.details();
  assert.equal(details.length, 1);
  assert.equal(details[0].toolName, 'read');
  assert.equal(details[0].status, 'running');
  assert.equal(Object.hasOwn(details[0], 'args'), false);
  assert.equal(JSON.stringify(details).includes('secret-path.txt'), false);
  assert.equal(runtime.toolFinished('s1', 'read', true), 1);
  details = runtime.details();
  assert.equal(details[0].status, 'done');
  assert.equal(runtime.toolStarted('s1', 'read'), 0);
  assert.ok(runtime.prepare('s1', 2, [candidate('read', { file_path: 'secret-two.txt' })]));
  assert.equal(runtime.toolStarted('s1', 'read'), 1);
  assert.equal(runtime.toolFinished('s1', 'read', false), 1);
  details = runtime.details();
  assert.equal(details.find((item) => item.revision === 2).status, 'failed');
  runtime.close();
});
