import test from 'node:test';
import assert from 'node:assert/strict';
import { CognitiveGuide } from '../src/prediction/cognitive.js';

function session() {
  const g = new CognitiveGuide(2);
  return {
    g, confirm: (text, enabled) => g.confirm('s', 'one', text, enabled),
    preview: (text, enabled) => g.preview('s', 'one', text, enabled),
    answer: (text, token, action) => g.respond('s', 'one', text, true, token, action),
  };
}

test('local checks cover learning, fiction, office work, coding and design without inventing confirmed needs', () => {
  const { preview } = session();
  for (const [text, kind, part] of [
    ['我没听懂递归原理', 'adapt', '类比'],
    ['请帮我续写小说', 'need', '视角'],
    ['帮我写本周周报', 'need', '汇报对象'],
    ['整理今天的会议纪要', 'task', '待确认'],
    ['修复登录问题', 'task', '回归测试'],
    ['帮我重新设计这个软件', 'divergence', '确认'],
    ['学习英语还能帮我做什么', 'capability', '自测'],
    ['What else can you do with meeting notes?', 'capability', 'action list'],
    ['Continue this story', 'need', 'point of view'],
    ['Write a weekly report', 'need', 'level of detail'],
  ]) {
    const suggestion = preview(text);
    assert.equal(suggestion?.kind, kind, text);
    assert.equal(suggestion.evidence, 'possible');
    assert.ok(suggestion.reason && suggestion.insert.includes(part));
    assert.ok(!Array.isArray(suggestion));
  }
});

test('quiet cases respect explicit choices, unsupported drafts, credentials and topic changes', () => {
  const { preview, confirm } = session();
  for (const text of ['你好', '讲解递归原理，举例说明', '写一份周报给经理', '写给团队的周报',
    '续写小说，保持第一人称', '整理会议纪要，列出责任人和截止日期', '帮我修复问题并写测试',
    '重新设计界面，保留现有流程', '/写一份周报', '写周报 password=demo', '请帮我写周报 https://example.org']) {
    assert.equal(preview(text), undefined, text);
  }
  assert.deepEqual(preview('请写周报，不用建议'), { muted: true });
  confirm('请面向初学者解释这个概念');
  assert.equal(preview('写一份周报').kind, 'need');
  confirm('换个话题，请给团队写周报');
  assert.equal(preview('再解释递归原理'), undefined);
  confirm('小说要用第一人称吗？');
  assert.equal(preview('继续写这个故事')?.evidence, 'possible');
});

test('only confirmed constraints survive, an intentional override wins, and rejection is stable across edits', () => {
  const { confirm, preview, answer } = session();
  const draft = '请续写下一章';
  preview('请用第一人称写小说');
  assert.equal(preview(draft).kind, 'need');
  confirm('用第一人称写这篇小说');
  const hint = preview(draft);
  assert.equal(hint.kind, 'recall');
  assert.match(hint.reason, /第一人称/);
  assert.equal(hint.evidence, 'confirmed');
  assert.equal(preview('续写小说，这次改用第三人称'), undefined);
  assert.equal(preview('续写下一章，用第三人称').kind, 'divergence');
  assert.equal(answer(draft, hint.token, 'dismiss'), true);
  assert.deepEqual(preview('请继续续写下一章'), { muted: true });
  assert.equal(answer(draft, hint.token, 'verify'), false);
  assert.equal(preview('写一份周报').kind, 'need');
});

test('a prior explicit correction informs a repeat conflict but does not silently change the draft', () => {
  const { confirm, preview, answer } = session();
  confirm('更正，小说改用第一人称');
  const draft = '用第三人称续写这篇小说';
  const hint = preview(draft);
  assert.equal(hint.kind, 'correction');
  assert.match(hint.insert, /确认/);
  assert.equal(preview(draft, false).kind, 'divergence');
  assert.equal(answer(draft, hint.token, 'correct'), true);
  assert.deepEqual(preview(draft), { muted: true });
  assert.match(preview('继续续写这篇小说').reason, /第一人称/);
  confirm('这次改用第三人称续写小说');
  assert.match(preview('继续续写这篇小说').reason, /第三人称/);
});

test('answer adaptation is optional and explicit new instructions supersede a previous format', () => {
  const { preview, confirm } = session();
  confirm('请分步骤解释递归原理');
  assert.equal(preview('接着解释另一个概念'), undefined);
  const hint = preview('接着解释回溯原理');
  assert.equal(hint.kind, 'adapt');
  assert.match(hint.insert, /分步骤/);
  assert.equal(preview('接着解释回溯原理', false), undefined);
  assert.equal(preview('接着用表格解释回溯原理'), undefined);
  assert.equal(preview('接着详细解释回溯原理'), undefined);
});

test('guide responses cannot outlive the confirmed turn, session budget, workspace, clear or timeout', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100 });
  const { g, preview, confirm, answer } = session();
  const base = '继续写本周周报', previous = '请写周报，面向团队';
  confirm(previous);
  const token = preview(base).token;
  assert.equal(g.respond('other', 'one', base, true, token, 'verify'), false);
  confirm(previous);
  assert.equal(answer(base, token, 'verify'), false);
  assert.equal(g.preview('s', 'changed', base).kind, 'need');
  confirm(previous);
  g.confirm('two', 'one', previous); g.confirm('three', 'one', previous);
  assert.equal(preview(base).kind, 'need');
  confirm(previous);
  t.mock.timers.tick(1800000);
  assert.equal(preview(base).kind, 'need');
  confirm(previous);
  g.clearAll();
  assert.equal(preview(base).kind, 'need');
});

test('submitted denials, quoted examples and amounts do not create spurious requirements', () => {
  const { confirm, preview } = session();
  for (const text of ['续写小说，不用第一人称', '写小说，比如用第一人称', '小说里提到“第一人称”',
    '写小说，不需要采用第一人称', '写小说，可以用第一人称吗']) {
    confirm(text);
    assert.equal(preview('帮我续写小说').evidence, 'possible', text);
  }
  confirm('重新设计界面，不改变交互流程');
  assert.match(preview('继续改版这个界面').insert, /保留/);
  confirm('周报中的销售金额100万元');
  assert.equal(preview('继续写本周销售额周报').kind, 'need');
  confirm('周报金额单位为万元');
  assert.match(preview('继续写本周销售额周报').insert, /万元/);
});

test('a submitted word limit is bounded by the topic and a changed or cancelled limit wins', () => {
  const { confirm, preview } = session();
  confirm('用第一人称续写小说，控制在500字以内');
  const draft = '接着续写下一章，保持第一人称';
  assert.match(preview(draft).insert, /不超过500字/);
  assert.equal(preview(draft + '，写800字'), undefined);
  assert.equal(preview(draft + '，不限字数'), undefined);
  assert.equal(preview('新故事用第一人称'), undefined);
  confirm('继续写小说，取消字数限制');
  assert.equal(preview(draft), undefined);
});

test('a suggestion already inserted in the draft never prompts for the same detail again', () => {
  const { preview } = session();
  for (const draft of ['帮我写本周周报', '学习英语还能帮我做什么', 'Write a weekly report', '请重新设计这个界面']) {
    const suggestion = preview(draft);
    assert.ok(suggestion.insert);
    assert.equal(preview(draft + suggestion.insert)?.key, undefined, draft);
  }
});

test('sending a clarification does not confirm the disputed change or turn it into a new preference', () => {
  const { confirm, preview } = session();
  confirm('更正，小说改用第三人称');
  const draft = '用第一人称续写这篇小说';
  const question = preview(draft);
  confirm(draft + question.insert);
  assert.equal(preview(draft)?.kind, 'correction');
  assert.match(preview('继续写这个故事').insert, /第三人称/);
});

test('a replacement limit or an explicit removal overrides the last confirmed cap on this and future turns', () => {
  const { confirm, preview } = session();
  const draft = '写一份周报，面向客户';
  for (const removal of ['不限长度', '长度不限', '取消篇幅限制', '不限制字数', '没有字数上限']) {
    confirm(draft + '，控制在500字以内');
    assert.match(preview(draft).insert, /500字/);
    assert.equal(preview(draft + '，' + removal), undefined, removal);
    confirm(draft + '，' + removal);
    assert.equal(preview(draft), undefined, removal);
  }
  confirm(draft + '，500字以内');
  assert.match(preview(draft).insert, /500字/);
  confirm(draft + '，改为800字以内');
  assert.match(preview(draft).insert, /800字/);
  confirm(draft + '，写1000字左右');
  assert.equal(preview(draft), undefined);
});
