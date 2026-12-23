import test from 'node:test';
import assert from 'node:assert/strict';
import { extractJsonStringField, filePathFromArguments } from '../src/stream-args.js';

test('extracts a complete JSON string field from partial tool arguments', () => {
  const full = JSON.stringify({ file_path: 'D:\\repo\\src\\a.js', offset: 3, limit: 10 });
  assert.equal(extractJsonStringField(full, 'file_path'), 'D:\\repo\\src\\a.js');
  assert.equal(extractJsonStringField(full.slice(0, full.indexOf('offset')), 'file_path'), 'D:\\repo\\src\\a.js');

  const halfway = full.slice(0, full.indexOf('a.js') + 2);
  assert.equal(extractJsonStringField(halfway, 'file_path'), null);
});

test('handles whitespace, escapes and missing fields', () => {
  assert.equal(extractJsonStringField('{ "file_path" : "C:\\\\x\\\\y.txt" }', 'file_path'), 'C:\\x\\y.txt');
  assert.equal(extractJsonStringField('{"file_path": ""}', 'file_path'), null);
  assert.equal(extractJsonStringField('{"other":"x"}', 'file_path'), null);
  assert.equal(extractJsonStringField('not json', 'file_path'), null);
});

test('filePathFromArguments accepts full JSON and falls back to partial parsing', () => {
  assert.equal(filePathFromArguments('{"file_path":"relative/a.ts","limit":2}'), 'relative/a.ts');
  assert.equal(filePathFromArguments('{"file_path":"D:\\\\repo\\\\a.ts","off'), 'D:\\repo\\a.ts');
  assert.equal(filePathFromArguments('{"file_path":'), null);
  assert.equal(
    filePathFromArguments('{"meta":{"file_path":"C:\\\\repo\\\\decoy.txt"},"file_path":"C:\\\\repo\\\\real.txt"'),
    null,
  );
});
