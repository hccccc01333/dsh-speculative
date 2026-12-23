import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveCandidates } from '../src/intent-rules.js';
import { buildIntentGraph } from '../src/intent-graph.js';
import { DraftStore } from '../src/draft-store.js';
import { createDraftIngress } from '../src/draft-ingress.js';

test('project and git branches share a workspace task with joint probability', () => {
  const text = '帮我看看这个项目最近的提交';
  const graph = buildIntentGraph({ text, candidates: deriveCandidates(text) });

  const workspace = graph.tasks.find((task) => task.capability === 'workspace.resolve');
  assert.ok(workspace);
  assert.deepEqual([...workspace.branches].sort(), ['git', 'project']);
  assert.equal(workspace.probability, 0.825);
  assert.deepEqual(workspace.dependencies, []);

  const gitLog = graph.tasks.find((task) => task.capability === 'git.log');
  const filesList = graph.tasks.find((task) => task.capability === 'files.list');
  assert.deepEqual(gitLog.dependencies, [workspace.id]);
  assert.deepEqual(filesList.dependencies, [workspace.id]);
  assert.deepEqual(graph.branches.map((branch) => branch.id).sort(), ['git', 'project']);
});

test('file and history branches merge on the same task with joint confidence', () => {
  const graph = buildIntentGraph({
    text: '继续看 D:\\repo\\a.ts',
    candidates: [
      {
        capability: 'file.read',
        title: '读取文件',
        arguments: { path: 'D:\\repo\\a.ts' },
        confidence: 0.7,
      },
      {
        capability: 'file.read',
        title: '读取最近文件',
        arguments: { path: 'D:\\repo\\a.ts' },
        confidence: 0.55,
        source: 'history',
      },
    ],
  });

  assert.equal(graph.tasks.length, 1);
  const task = graph.tasks[0];
  assert.deepEqual([...task.branches].sort(), ['file', 'followup']);
  assert.equal(task.probability, 0.865);
  assert.equal(task.status, 'planned');
});

test('draft ingress stores the task graph and returns a summary', () => {
  const store = new DraftStore({ now: () => 1 });
  const ingest = createDraftIngress({ store });
  const response = ingest({
    sessionId: 's1',
    instanceId: 'tab',
    revision: 1,
    phase: 'plain',
    text: '帮我看看这个项目最近的提交',
  });

  assert.ok(response.body.graph);
  assert.equal(response.body.graph.tasks[0].capability, 'workspace.resolve');
  assert.equal(store.get('s1').graph.tasks.length, 3);
  assert.equal(store.get('s1').graph.tasks[0].status, 'planned');
});
