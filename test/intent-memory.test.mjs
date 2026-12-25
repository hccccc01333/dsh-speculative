import test from 'node:test';
import assert from 'node:assert/strict';
import { IntentMemoryStore } from '../src/prediction/intent-memory.ts';

test('local intent memory predicts non-coding next needs across domains and keeps at most three distinct candidates', () => {
  let now = 1000;
  const store = new IntentMemoryStore({ now: () => now });
  assert.deepEqual(store.predict('empty'), [], 'no context must not invent intent');
  const samples = [
    ['学习这个概念的原理，能教我吗？', 'learning', 'examples'],
    ['帮我总结这份文档的要点', 'docs', 'summarize'],
    ['这篇论文的方法局限是什么？', 'paper', 'limitations'],
    ['帮我续写这段小说情节', 'fiction', 'continue-writing'],
    ['分析销售数据异常的原因', 'data', 'explain-anomaly'],
    ['这个产品功能缺口和竞品怎么对比', 'product', 'feature-gaps'],
    ['定位 src/app.js 的报错原因', 'coding', 'inspect-tests'],
    ['想买咖啡机，对比一下哪个好', 'daily', 'compare'],
  ];
  for (const [text, topic, expectedType] of samples) {
    store.clear('s1');
    assert.equal(store.observeUserText('s1', text), true);
    const snapshot = store.snapshot('s1');
    assert.equal(snapshot.currentTopic, topic, text);
    const predictions = store.predict('s1');
    assert.ok(predictions.length >= 1 && predictions.length <= 3);
    assert.equal(predictions[0].type, expectedType, text);
    assert.ok(predictions[0].source.includes('current-input'));
    assert.equal(predictions[0].estimatedCost, 0);
    assert.ok(predictions.every((p) => p.expiresAt > now));
    assert.equal(new Set(predictions.map((p) => p.type)).size, predictions.length);
  }
});

test('intent memory handles incremental tasks, corrections, topic switch, evidence, feedback and clearing', () => {
  let now = 2000;
  const store = new IntentMemoryStore({ now: () => now, ttlMs: 1000 });
  store.observeUserText('s1', '帮我分析 src/app.js 的报错，只看代码，不要改文件。');
  store.observeTool('s1', 'read', true, { file_path: 'src/app.js' });
  let snap = store.snapshot('s1');
  assert.equal(snap.currentTopic, 'coding');
  assert.ok(snap.mentionedEntities.includes('src/app.js'));
  assert.ok(snap.userConstraints.some((x) => x.includes('只看代码')));
  assert.ok(snap.pendingTasks.length >= 1);
  assert.ok(snap.evidenceRefs.length >= 1);
  const first = store.predict('s1');
  assert.ok(first[0].source.includes('recent-action'));
  assert.equal(store.feedback('s1', first[0].id, 'accepted'), true);
  let next = store.predict('s1');
  assert.ok(next[0].confidence >= first[0].confidence);
  assert.equal(store.feedback('s1', next[0].id, 'rejected'), true);

  store.observeUserText('s1', '不对，太复杂了，改成简洁一点的方案');
  snap = store.snapshot('s1');
  assert.ok(snap.recentCorrections.length >= 1);
  assert.deepEqual(snap.predictedIntents, [], 'correction should invalidate old candidates');
  const corrected = store.predict('s1');
  assert.ok(corrected[0].source.includes('user-correction'));

  const beforeSwitch = store.predict('s1')[0].id;
  store.observeUserText('s1', '帮我续写小说下一段');
  snap = store.snapshot('s1');
  assert.equal(snap.currentTopic, 'fiction');
  assert.deepEqual(snap.pendingTasks.length <= 1, true);
  assert.ok(store.stats().topicSwitches >= 1);
  assert.notEqual(store.predict('s1')[0].id, beforeSwitch);

  assert.ok(store.stats().learnedKeys >= 1);
  store.clearLearning();
  assert.equal(store.stats().learnedKeys, 0);
  const refs = store.learnedPreferences();
  assert.deepEqual(refs, {});
  store.clear('s1');
  assert.equal(store.snapshot('s1'), null);

  store.observeUserText('s2', '解释一下这个概念');
  now += 1001;
  assert.equal(store.snapshot('s2'), null, 'expired memory is removed');
  assert.ok(store.stats().expirations >= 1);
  store.clearAll();
});
