import test from 'node:test';
import path from 'node:path';
import { ReuseStore } from '../src/store.js';

const workspaceId = process.cwd();
function fixture(now) {
  const store = new ReuseStore({ now });
  const engine = new IntentPreparationEngine({ now, lookup: id => store.get(id) });
  const complete = (sessionId, task, lines = [{ number: 1, text: 'ok' }]) => {
    const canonicalPath = path.resolve(workspaceId, task.pathHint);
    const id = store.add({
      tool: 'read', workspace: workspaceId, agentId: sessionId, taskId: task.id, requestedPath: canonicalPath,
      canonicalPath, version: 'sha-' + task.id, stamp: 'stamp-' + task.id,
      value: { path: canonicalPath, offset: 1, totalLines: lines.length, lines },
    });
    return engine.onEvidenceStored(sessionId, task.id, id);
  };
  return { engine, complete };
}
import assert from 'node:assert/strict';
import { IntentMemoryStore } from '../src/prediction/intent-memory.ts';
import { IntentPreparationEngine, extractEvidenceMetadata } from '../src/planning/intent-preparer.ts';

test('dynamic suggestions include concrete task entities and goals instead of repeating fixed templates', () => {
  const memory = new IntentMemoryStore({ now: () => 1000 });
  memory.observeUserText('n', '帮我续写德莱尔与奥古斯特决裂后的战斗');
  assert.equal(memory.predict('n')[0].description, '继续创作德莱尔与奥古斯特决裂后的战斗');
  memory.clear('n');
  memory.observeUserText('l', '为什么类别不平衡时准确率可能具有误导性？');
  assert.equal(memory.predict('l')[0].description, '用具体例子说明：为什么类别不平衡时准确率可能具有误导性');
  memory.clear('c');
  memory.observeUserText('c', '帮我检查 src/execution/reuse.js 的测试覆盖');
  assert.equal(memory.predict('c')[0].description, '检查 reuse.js 的相关测试与边界行为');
});

test('intent planner compiles file needs, merges shared tasks, tracks real evidence and cancels stale plans', () => {
  let now = 5000;
  const memory = new IntentMemoryStore({ now: () => now });
  memory.observeUserText('s1', '帮我分析 src/execution/reuse.js 和 src/prefetch.js 的测试与修改方案');
  const predictions = memory.predict('s1');
  const { engine, complete } = fixture(() => now);
  const result = engine.plan({ workspaceId, sessionId: 's1', revision: 2, snapshot: memory.snapshot('s1'), predictions, taskBudget: 2 });
  assert.ok(result.plans.length >= 1 && result.plans.length <= 3);
  assert.equal(result.tasks.length, 2);
  assert.deepEqual(result.tasks.map((task) => task.arguments.path).sort(), ['src/execution/reuse.js', 'src/prefetch.js']);
  assert.ok(result.sharedCount >= 1, 'same file resources are shared across predicted intents');
  assert.ok(result.tasks.every((task) => task.relatedIntentIds.length >= 2));
  assert.ok(result.tasks.every((task) => typeof task.utility === 'number'));
  engine.markScheduled(result.tasks.map((task) => task.id));
  assert.equal(engine.plans('s1')[0].status, 'preparing');
  assert.equal(complete('s1', result.tasks[0]), 1);
  assert.equal(engine.plans('s1')[0].status, 'preparing');
  assert.equal(complete('s1', result.tasks[1]), 1);
  assert.ok(engine.plans('s1').every((plan) => plan.status === 'ready'));
  assert.equal(engine.evidenceStats().entries, 2);
  // Already prepared evidence is not scheduled again.
  const again = engine.plan({ workspaceId, sessionId: 's1', revision: 3, snapshot: memory.snapshot('s1'), predictions, taskBudget: 2 });
  assert.equal(again.tasks.length, 0);
  assert.ok(again.plans.every((plan) => plan.status === 'ready'));
  assert.equal(engine.stats().sharedTasks >= 1, true);
  engine.cancelSession('s1');
  assert.equal(engine.evidenceStats().entries, 0);
});

test('non-code intent still produces a ready context plan without speculative file reads', () => {
  const memory = new IntentMemoryStore({ now: () => 1000 });
  memory.observeUserText('s2', '解释一下类别不平衡时为什么准确率会误导');
  const engine = new IntentPreparationEngine({ now: () => 1000 });
  const result = engine.plan({ sessionId: 's2', snapshot: memory.snapshot('s2'), predictions: memory.predict('s2') });
  assert.ok(result.plans.length >= 1);
  assert.equal(result.tasks.length, 0);
  for (const plan of result.plans) {
    assert.equal(plan.status, 'ready');
    assert.ok(plan.requirements.every((req) => req.type === 'conversation-reference' && req.coverage === 1));
  }
});

test('prepared documents expose bounded structural metadata without storing raw content', () => {
  const md = { isError: false, value: { lines: [{ number: 1, text: '# Guide' }, { number: 2, text: '## Install' }, { number: 3, text: 'raw body secret' }] } };
  const meta = extractEvidenceMetadata('docs/guide.md', md);
  assert.equal(meta.kind, 'document-index');
  assert.equal(meta.headings.length, 2);
  assert.equal(meta.headings[1].text, 'Install');
  assert.equal(JSON.stringify(meta).includes('raw body'), false);
  assert.deepEqual(extractEvidenceMetadata('src/a.ts', { isError: false, value: { lines: [{ number: 1, text: 'export async function runTask() {}' }, { number: 2, text: 'class CachePool {}' }] } }).symbols.map((s) => s.name), ['runTask', 'CachePool']);
  assert.deepEqual(extractEvidenceMetadata('data/table.csv', { isError: false, value: { lines: [{ number: 1, text: 'date,region,sales' }] } }).fields, ['date', 'region', 'sales']);
  const paper = extractEvidenceMetadata('paper.md', { isError: false, value: { lines: [{ number: 1, text: 'Abstract' }, { number: 2, text: '1 Introduction' }, { number: 3, text: 'Limitations' }] } });
  assert.equal(paper.kind, 'paper-sections');
  const memory = new IntentMemoryStore({ now: () => 1000 });
  memory.observeUserText('docs', '帮我总结 docs/guide.md 的要点');
  const { engine, complete } = fixture(() => 1000);
  const planned = engine.plan({ workspaceId, sessionId: 'docs', snapshot: memory.snapshot('docs'), predictions: memory.predict('docs') });
  assert.equal(planned.tasks.length, 1);
  assert.ok(planned.plans[0].requirements.some((req) => req.type === 'document-index'));
  engine.markScheduled(planned.tasks.map((task) => task.id));
  assert.equal(complete('docs', planned.tasks[0], md.value.lines), 1);
  const evidence = engine.findEvidence('docs', 'docs/guide.md');
  assert.equal(evidence.length, 1);
  assert.equal(evidence[0].metadata.kind, 'document-index');
  assert.equal(engine.stats().metadata, 1);
  const [record] = engine.visualEvidence('docs');
  assert.equal(record.size, 2);
  assert.equal(record.lines, 3);
  assert.doesNotMatch(JSON.stringify(record), /Guide|Install|secret|guide.md/);
  assert.deepEqual(engine.visualEvidence('unknown'), []);
});

test('cancelTask cancels only an active preparation task and later evidence cannot revive it', () => {
  const memory = new IntentMemoryStore({ now: () => 2000 });
  memory.observeUserText('s3', '帮我检查 src/a.js 的代码');
  const engine = new IntentPreparationEngine({ now: () => 2000 });
  const planned = engine.plan({ workspaceId, sessionId: 's3', snapshot: memory.snapshot('s3'), predictions: memory.predict('s3').slice(0, 1), taskBudget: 1 });
  assert.equal(planned.tasks.length, 1);
  const taskId = planned.tasks[0].id;
  engine.markScheduled([taskId]);
  assert.equal(engine.cancelTask(taskId), true);
  assert.equal(engine.cancelTask(taskId), false, 'already cancelled task cannot be cancelled twice');
  assert.equal(engine.plans('s3')[0].status, 'cancelled');
  assert.equal(engine.onEvidenceStored('s3', taskId, 1), 0);
  assert.equal(engine.findEvidence('s3', 'src/a.js').length, 0);
});
