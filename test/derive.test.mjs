import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalArgs, isReadArgs, isReadValue, projectReadValue } from '../src/derive.js';

function lines(from, to) {
  const out = [];
  for (let n = from; n <= to; n += 1) out.push({ number: n, text: `line ${n}` });
  return out;
}

function readValue(totalLines, from, to) {
  return { path: 'D:\\repo\\a.txt', offset: from, lines: lines(from, to), totalLines };
}

test('canonicalArgs sorts keys and drops undefined', () => {
  assert.equal(canonicalArgs({ b: 1, a: { y: 2, x: 1 } }), '{"a":{"x":1,"y":2},"b":1}');
  assert.equal(canonicalArgs({ a: 1, b: undefined }), '{"a":1}');
  assert.equal(canonicalArgs({ a: [1, undefined, 3] }), '{"a":[1,null,3]}');
});

test('isReadArgs validates the read tool contract', () => {
  assert.equal(isReadArgs({ file_path: 'D:\\repo\\a.txt' }), true);
  assert.equal(isReadArgs({ file_path: 'D:\\repo\\a.txt', offset: 1, limit: 20 }), true);
  assert.equal(isReadArgs({ file_path: '' }), false);
  assert.equal(isReadArgs({ file_path: 'x', offset: 0 }), false);
  assert.equal(isReadArgs({ file_path: 'x', limit: 1.5 }), false);
  assert.equal(isReadArgs({ file_path: 'x', extra: 1 }), false);
  assert.equal(isReadArgs(null), false);
});

test('isReadValue validates shape, ordering and bounds', () => {
  assert.equal(isReadValue(readValue(10, 1, 4)), true);
  assert.equal(isReadValue({ path: 'x', offset: 1, lines: [], totalLines: 0 }), true);
  assert.equal(isReadValue({ path: 'x', offset: 1, lines: [{ number: 2, text: 'a' }], totalLines: 3 }), false);
  assert.equal(isReadValue({ path: 'x', offset: 1, lines: [{ number: 1, text: 'a' }, { number: 1, text: 'b' }], totalLines: 3 }), false);
  assert.equal(isReadValue({ path: 'x', offset: 1, lines: [{ number: 1, text: 'a' }], totalLines: 0 }), false);
  assert.equal(isReadValue(null), false);
});

test('projectReadValue narrows a covered line interval', () => {
  const cached = readValue(10, 1, 10);
  const projected = projectReadValue(cached, { file_path: 'x', offset: 3, limit: 4 });
  assert.equal(projected.offset, 3);
  assert.equal(projected.totalLines, 10);
  assert.deepEqual(projected.lines.map((line) => line.number), [3, 4, 5, 6]);
  assert.equal(projected.path, cached.path);
});

test('projectReadValue defaults offset to 1 and clamps the end at totalLines', () => {
  const cached = readValue(10, 1, 10);
  const first = projectReadValue(cached, { file_path: 'x', limit: 2 });
  assert.deepEqual(first.lines.map((line) => line.number), [1, 2]);
  const tail = projectReadValue(cached, { file_path: 'x', offset: 9, limit: 50 });
  assert.deepEqual(tail.lines.map((line) => line.number), [9, 10]);
});

test('projectReadValue refuses intervals outside the cached window', () => {
  const partial = readValue(10, 1, 4);
  assert.equal(projectReadValue(partial, { file_path: 'x', offset: 3, limit: 3 }), null);
  assert.equal(projectReadValue(partial, { file_path: 'x', offset: 11, limit: 1 }), null);
  assert.equal(projectReadValue(partial, { file_path: 'x', offset: 1 }), null);
});

test('projectReadValue handles an empty file and its single valid offset', () => {
  const empty = { path: 'D:\\repo\\empty.txt', offset: 1, lines: [], totalLines: 0 };
  const hit = projectReadValue(empty, { file_path: 'x', offset: 1, limit: 5 });
  assert.deepEqual(hit.lines, []);
  assert.equal(hit.totalLines, 0);
  assert.equal(projectReadValue(empty, { file_path: 'x', offset: 2, limit: 5 }), null);
});
