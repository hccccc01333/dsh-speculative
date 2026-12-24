import test from 'node:test';
import assert from 'node:assert/strict';
import { validateFinalIntent } from '../src/verification/final-intent.ts';

const allowed = ['workspace.resolve', 'files.list', 'git.log', 'git.status', 'git.diff', 'git.show', 'file.read', 'files.search'];
const base = {
  transaction: { id: 'tx-1', status: 'open', revision: 4 },
  expectedRevision: 4,
  submittedRevision: 5,
  stagedCount: 1,
  allowedCapabilities: allowed,
};
const intent = { candidateTools: ['workspace.resolve', 'files.list', 'git.log'], confidence: 0.65 };

test('final intent validator accepts supported staged intent and rejects stale or unsupported cases', () => {
  const ok = validateFinalIntent({ ...base, intent });
  assert.equal(ok.allowed, true);
  assert.equal(ok.reason, 'final-intent-supported');

  assert.equal(validateFinalIntent({ ...base, transaction: { ...base.transaction, status: 'committed' }, intent }).reason, 'transaction-not-open');
  assert.equal(validateFinalIntent({ ...base, expectedRevision: 3, intent }).reason, 'transaction-revision-mismatch');
  assert.equal(validateFinalIntent({ ...base, submittedRevision: 3, intent }).reason, 'stale-submission');
  const unsupported = validateFinalIntent({ ...base, intent: { candidateTools: ['pwsh'], confidence: 0.8 } });
  assert.equal(unsupported.allowed, false);
  assert.equal(unsupported.reason, 'unsupported-capability:pwsh');
  assert.deepEqual(unsupported.unsupportedCapabilities, ['pwsh']);
  assert.equal(validateFinalIntent({ ...base, intent: { candidateTools: [], confidence: 0.2 } }).reason, 'no-supported-final-intent');
  assert.equal(validateFinalIntent({ ...base, intent: { candidateTools: ['file.read'], confidence: 0 } }).reason, 'ambiguous-final-intent');
  assert.equal(validateFinalIntent({ ...base, intent: null }).reason, 'missing-final-intent');

  const readIntent = {
    candidateTools: ['file.read'],
    confidence: 0.7,
    arguments: { paths: ['src/a.js'], offset: 10, limit: 20 },
    negations: [],
    authorization: 'read-only',
  };
  const stagedReads = [{ path: 'D:\\proj\\src\\a.js', offset: 1, lines: 100 }];
  const matched = validateFinalIntent({ ...base, intent: readIntent, stagedReads });
  assert.equal(matched.allowed, true);
  assert.equal(matched.reason, 'final-intent-supported');
  assert.equal(validateFinalIntent({ ...base, intent: readIntent, stagedReads: [{ path: 'D:\\proj\\src\\b.js', offset: 1, lines: 100 }] }).reason, 'object-mismatch');
  assert.equal(validateFinalIntent({ ...base, intent: { ...readIntent, arguments: {} }, stagedReads }).reason, 'object-mismatch:no-final-paths');
  assert.equal(validateFinalIntent({ ...base, intent: readIntent, stagedReads: [{ path: 'D:\\proj\\src\\a.js', offset: 1, lines: 15 }] }).reason, 'range-mismatch');
  assert.equal(validateFinalIntent({ ...base, intent: { ...readIntent, arguments: { paths: ['src/a.js'] }, negations: ['不用分析代码'] }, stagedReads }).reason, 'negated-capability:file.read');
  assert.equal(validateFinalIntent({ ...base, intent: { ...readIntent, authorization: 'unknown' }, stagedReads }).reason, 'authorization-not-read-only');
  assert.equal(validateFinalIntent({ ...base, intent: { ...readIntent, candidateTools: ['git.log'] }, stagedReads }).reason, 'object-mismatch:missing-read-capability');
  const gitIntent = { candidateTools: ['git.log'], confidence: 0.7, arguments: { limit: 30 }, negations: [], authorization: 'read-only' };
  assert.equal(validateFinalIntent({ ...base, intent: gitIntent, stagedGitLogs: [{ limit: 20 }] }).reason, 'range-mismatch:git-log-limit');
  assert.equal(validateFinalIntent({ ...base, intent: { ...gitIntent, arguments: { limit: 10 } }, stagedGitLogs: [{ limit: 20 }] }).allowed, true);
  assert.equal(validateFinalIntent({ ...base, intent: { ...gitIntent, arguments: {} }, stagedGitLogs: [{ limit: 10 }] }).reason, 'range-mismatch:git-log-limit');
  assert.equal(validateFinalIntent({ ...base, intent: { ...gitIntent, arguments: {} }, stagedGitLogs: [{ limit: 20 }] }).allowed, true);
  assert.equal(validateFinalIntent({ ...base, intent: { ...gitIntent, candidateTools: ['file.read'] }, stagedGitLogs: [{ limit: 30 }] }).reason, 'object-mismatch:missing-git-log-capability');
  const combinedIntent = { candidateTools: ['file.read', 'git.log'], confidence: 0.7, arguments: { paths: ['src/a.js'], offset: 1, limit: 20 }, negations: [], authorization: 'read-only' };
  assert.equal(validateFinalIntent({ ...base, intent: combinedIntent, stagedReads, stagedGitLogs: [{ limit: 20 }] }).allowed, true);
  assert.equal(validateFinalIntent({ ...base, intent: combinedIntent, stagedReads, stagedGitLogs: [{ limit: 10 }] }).reason, 'range-mismatch:git-log-limit');
  const searchIntent = { candidateTools: ['files.search'], confidence: 0.7, arguments: { query: 'TODO' }, negations: [], authorization: 'read-only' };
  const stagedSearches = [{ pattern: 'TODO' }];
  assert.equal(validateFinalIntent({ ...base, intent: searchIntent, stagedSearches }).allowed, true);
  assert.equal(validateFinalIntent({ ...base, intent: { ...searchIntent, arguments: { query: 'FIXME' } }, stagedSearches }).reason, 'object-mismatch:search-pattern');
  assert.equal(validateFinalIntent({ ...base, intent: { ...searchIntent, arguments: {} }, stagedSearches }).reason, 'object-mismatch:no-final-search-pattern');
  assert.equal(validateFinalIntent({ ...base, intent: { ...searchIntent, candidateTools: ['file.read'] }, stagedSearches }).reason, 'object-mismatch:missing-search-capability');
  assert.equal(validateFinalIntent({ ...base, intent: { ...searchIntent, arguments: { pattern: 'todo' } }, stagedSearches }).allowed, true);
  const listIntent = { candidateTools: ['files.list'], confidence: 0.5, arguments: {}, negations: [], authorization: 'read-only' };
  assert.equal(validateFinalIntent({ ...base, intent: listIntent, stagedPreviews: [{ tool: 'files.list', args: {} }] }).allowed, true);
  assert.equal(validateFinalIntent({ ...base, intent: { ...listIntent, candidateTools: ['file.read'] }, stagedPreviews: [{ tool: 'git.diff', args: {} }] }).reason, 'object-mismatch:missing-preview-capability:git.diff');
  const globIntent = { candidateTools: ['files.search'], confidence: 0.5, arguments: { query: '**/*.ts' }, negations: [], authorization: 'read-only' };
  assert.equal(validateFinalIntent({ ...base, intent: globIntent, stagedPreviews: [{ tool: 'glob', args: { pattern: '**/*.ts' } }] }).allowed, true);
  assert.equal(validateFinalIntent({ ...base, intent: { ...globIntent, arguments: { query: '*.js' } }, stagedPreviews: [{ tool: 'glob', args: { pattern: '**/*.ts' } }] }).reason, 'object-mismatch:preview-args:glob');
  assert.equal(validateFinalIntent({ ...base, intent: { ...globIntent, arguments: {} }, stagedPreviews: [{ tool: 'glob', args: { pattern: '**/*.ts' } }] }).reason, 'object-mismatch:no-final-search-pattern');
  assert.equal(validateFinalIntent({ ...base, intent: globIntent, stagedPreviews: [{ tool: 'unknown.tool', args: {} }] }).reason, 'unsupported-preview:unknown.tool');
  const diffIntent = { candidateTools: ['git.diff'], confidence: 0.6, arguments: {}, negations: ['不用查看差异'], authorization: 'read-only' };
  assert.equal(validateFinalIntent({ ...base, intent: diffIntent }).reason, 'negated-capability:git.diff');
  assert.equal(validateFinalIntent({ ...base, intent: { ...diffIntent, negations: [] }, stagedPreviews: [{ tool: 'git.diff', args: {} }] }).allowed, true);
  const statusIntent = { candidateTools: ['git.status'], confidence: 0.6, arguments: {}, negations: [], authorization: 'read-only' };
  assert.equal(validateFinalIntent({ ...base, intent: statusIntent, stagedPreviews: [{ tool: 'git.status', args: {} }] }).allowed, true);
  const showIntent = { candidateTools: ['git.show'], confidence: 0.6, arguments: {}, negations: [], authorization: 'read-only' };
  assert.equal(validateFinalIntent({ ...base, intent: showIntent, stagedPreviews: [{ tool: 'git.show', args: {} }] }).allowed, true);
});

test('final intent validator allows commits without staged results and requires complete inputs', () => {
  const noStaged = validateFinalIntent({ ...base, stagedCount: 0, intent: { candidateTools: [], confidence: 0.2 } });
  assert.equal(noStaged.allowed, true);
  assert.equal(noStaged.reason, 'no-staged-results');
  const noIntentNoStaged = validateFinalIntent({ ...base, stagedCount: 0, intent: null });
  assert.equal(noIntentNoStaged.allowed, true);
  const readOnly = validateFinalIntent({ ...base, intent: { candidateTools: ['file.read'], confidence: 0.7 } });
  assert.equal(readOnly.allowed, true);
  assert.equal(validateFinalIntent({ ...base, submittedRevision: 4, intent }).allowed, true);
});
