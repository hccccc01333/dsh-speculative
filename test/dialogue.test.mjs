import assert from 'node:assert/strict';
import test from 'node:test';
import { beginDialogue, dialogueView, observeAnswer, observeDraft, draftSignal, dialogueReminder } from '../src/prediction/dialogue.js';

const create = (text = '准备发布 V2.4') => ({ turn: 4, scope: 'scope', outcome: 'running', dialogue: beginDialogue(text) });
const snapshot = (text, revision = 10) => ({ text, revision, dialogueTurn: 4, instanceId: 'A', phase: 'plain', rawPhase: 'plain' });
const view = s => dialogueView(s, 'local');
function frame(s, revision, chunk, extra = {}) {
  observeAnswer(s.dialogue, s.turn, { attemptId: 'A', revision, type: chunk ? 'chunk' : 'start', turn: 4, chunk, ...extra });
}

test('a bounded forecast exists before typing, partial public text changes it, and caller mutations are detached', () => {
  const s = create();
  assert.deepEqual(view(s).branches.map(b => b.kind), ['tests','risk','design']);
  frame(s, 1);
  frame(s, 2, { type: 'reasoning-delta', text: '测试 private' });
  frame(s, 3, { type: 'tool-call-delta', argumentsDelta: '设计' });
  assert.equal(view(s).direction, 'release');
  frame(s, 4, { type: 'text-delta', text: '建议采用本地预读方' });
  frame(s, 5, { type: 'text-delta', text: '案。' });
  const visible = view(s);
  assert.equal(visible.direction, 'compare');
  assert.equal(visible.phase, 'streaming');
  assert.equal(visible.branches[0].source, 'answer');
  assert.doesNotMatch(JSON.stringify(visible), /private|测试|本地预读|设计/);
  visible.branches[0].steps[0] = 'malicious';
  assert.equal(view(s).branches[0].steps[0], 'cost');
  frame(s, 6, null, { type: 'end', outcome: { kind: 'committed', eventType: 'assistant/message' } });
  assert.equal(s.dialogue.stream, null);
  assert.equal(view(s).direction, 'compare');
});

test('stale frames, abandoned attempts, another turn and private blocks cannot steer a forecast', () => {
  const s = create();
  frame(s, 1);
  frame(s, 2, { type: 'text-delta', text: '发布' });
  frame(s, 2, { type: 'text-delta', text: '开发' });
  frame(s, 3, { type: 'text-delta', text: '设计' }, { attemptId: 'B' });
  frame(s, 4, null, { turn: 5 });
  assert.equal(view(s).direction, 'release');
  frame(s, 5, { type: 'text-delta', text: '测试' });
  frame(s, 6, null, { type: 'end', outcome: { kind: 'abandoned' } });
  assert.equal(view(s).direction, 'release');
  frame(s, 7);
  frame(s, 8, { type: 'text-delta', text: 'password=123 请修改设计' });
  frame(s, 9, { type: 'text-delta', text: '比较方案' });
  assert.equal(view(s).direction, 'release');
  assert.equal(view(create('token=x 设计')), undefined);
  assert.equal(dialogueView(s, 'private'), undefined);
  s.outcome = 'aborted';
  assert.equal(view(s), undefined);
});

test('draft edits reorder forecasts, maintain ordinal selections, detect conflict and revert on erasure or expiry', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const s = create();
  const edit = text => observeDraft(s.dialogue, snapshot(text), 'local');
  edit('第二个方案如果');
  assert.deepEqual(view(s).selected, [2]);
  edit('第二个方案如果和第三个结合');
  assert.deepEqual(view(s).selected, [2, 3]);
  assert.equal(view(s).branches[0].kind, 'merge');
  assert.deepEqual(draftSignal('combine the second and third options').selected, [2, 3]);
  edit('先不要发布，我想重新设计交互');
  assert.equal(view(s).conflict, true);
  assert.equal(view(s).branches[0].kind, 'design');
  assert.equal(view(s).branches[0].policy, 'proposal-only');
  edit('先不要发布');
  assert.equal(view(s).branches[0].kind, 'redirect');
  edit('');
  assert.equal(view(s).conflict, false);
  edit('检查风险');
  t.mock.timers.tick(15001);
  assert.equal(view(s).draftRevision, undefined);
  assert.equal(view(s).branches[0].kind, 'tests');
  for (const text of ['!test', '/test', 'token=abc 发布', '密钥 方案', 'https://example.com/compare', 'a'.repeat(520) + '发布']) {
    assert.equal(draftSignal(text), undefined);
  }
});

test('a design asset in a task list does not switch to interface design', () => {
  assert.equal(draftSignal('管理任务：设计稿；接口；联调 依赖1,2；内测 依赖3'), undefined);
  assert.equal(draftSignal('设计一个输入框').kind, 'design');
});

test('sharing is limited to one subsequent step per edit, suppresses unsafe states and excludes raw text', () => {
  const s = create();
  const snap = snapshot('先不要发布，我想重新设计客户代号 ALPHA123');
  observeDraft(s.dialogue, snap, 'guide');
  for (const mode of ['private', 'local']) assert.equal(dialogueReminder(s, mode, snap, 2), undefined);
  assert.equal(dialogueReminder(s, 'guide', snap, 1), undefined);
  assert.equal(dialogueReminder(s, 'guide', { ...snap, instanceId: 'B' }, 2), undefined);
  assert.equal(dialogueReminder(s, 'guide', { ...snap, revision: 8 }, 2), undefined);
  s.pressure = { mode: 'critical' };
  assert.equal(dialogueReminder(s, 'guide', snap, 2), undefined);
  s.pressure.mode = 'normal';
  const reminder = dialogueReminder(s, 'guide', snap, 2);
  assert.match(reminder.content[0].text, /outline.*prototype/);
  assert.doesNotMatch(JSON.stringify(reminder), /ALPHA|设计|发布/);
  assert.equal(dialogueReminder(s, 'guide', snap, 3), undefined);
});

test('withdrawal arriving first blocks delayed sharing and cannot invalidate a newer revision', () => {
  const s = create();
  const withdraw = { ...snapshot('', 7), withdraw: true };
  observeDraft(s.dialogue, withdraw, 'guide');
  observeDraft(s.dialogue, snapshot('比较方案', 7), 'guide');
  assert.equal(view(s).draftRevision, undefined);
  const next = snapshot('比较方案', 8);
  observeDraft(s.dialogue, next, 'guide');
  observeDraft(s.dialogue, withdraw, 'guide');
  assert.equal(view(s).draftRevision, 8);
  assert.equal(dialogueReminder(s, 'guide', { ...next, dialogueTurn: 3 }, 2), undefined);
  assert.ok(dialogueReminder(s, 'guide', next, 2));
});

test('corrections retain the new goal across sentence endings and never revive a negated action', () => {
  for (const text of ['先不要发布，我想重新设计交互。', '不要发布，先做设计，', '不要发布，改为设计！']) {
    assert.deepEqual(draftSignal(text), { kind: 'design', conflict: true, selected: [] });
  }
  assert.equal(draftSignal('Do not release, run tests instead.').kind, 'tests');
  assert.equal(draftSignal('不要发布。').kind, 'redirect');
  assert.equal(draftSignal('不要改为发布').kind, 'redirect');
  assert.equal(draftSignal('Do not release, please.').kind, 'redirect');
});

test('ordinals require valid option references and never truncate a larger number', () => {
  assert.equal(draftSignal('First review the tests').kind, 'tests');
  assert.equal(draftSignal('first aid'), undefined);
  for (const text of ['请比较方案10和方案2', '第六个和第二个结合', 'compare option 10 and option 2', '第12个和第三个结合']) {
    assert.equal(draftSignal(text), undefined);
  }
  assert.deepEqual(draftSignal('compare the first and third options').selected, [1, 3]);
  assert.deepEqual(draftSignal('合并方案 1 和方案 3').selected, [1, 3]);
});
