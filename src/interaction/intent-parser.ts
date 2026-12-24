import { deriveCandidates, intentSignals } from '../intent-rules.js';

export type IntentGoal =
  | 'file-read'
  | 'git-history'
  | 'code-search'
  | 'project-review'
  | 'project-inspect'
  | 'unknown';

export type AuthorizationState = 'read-only' | 'unknown';

export interface ParsedIntent {
  readonly goal: IntentGoal;
  readonly object: string | null;
  readonly candidateTools: readonly string[];
  readonly arguments: Readonly<Record<string, unknown>>;
  readonly requiredSlots: readonly string[];
  readonly missingSlots: readonly string[];
  readonly constraints: readonly string[];
  readonly negations: readonly string[];
  readonly authorization: AuthorizationState;
  readonly confidence: number;
  readonly signals: readonly string[];
}

export interface IntentParserContext {
  /** Optional tool-schema hints keyed by capability or tool name. */
  readonly slotHints?: Readonly<Record<string, readonly string[]>>;
}

const DEFAULT_SLOT_HINTS: Readonly<Record<string, readonly string[]>> = {
  'file.read': ['file_path'],
  'files.search': ['query'],
  'files.list': [],
  'git.log': [],
  'git.status': [],
  'git.diff': [],
  'git.show': [],
  'workspace.resolve': [],
};

const NEGATION_PATTERN = /(?:不要|不用|别|无需|不需要|不必|don't|do not|without|no need to)\s*([^，。,.!?;；\r\n]{1,48})/i;
const CONSTRAINT_PATTERN = /(?:只|仅|必须|需要|最多|至少|限定|only|must|at most|at least|limit(?:ed)? to)\s*([^，。,.!?;；\r\n]{1,48})/i;
const WRITE_PATTERN = /(?:写入文件|写到文件|修改文件|编辑文件|删除文件|创建文件|执行命令|运行命令|提交更改|commit\s+changes|write\s+to|modify\s+file|delete\s+file)/i;

function collectClauses(input: string, pattern: RegExp, limit = 4): string[] {
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
  const matcher = new RegExp(pattern.source, flags);
  const out: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = matcher.exec(input)) !== null && out.length < limit) {
    const clause = (match[1] ?? match[0]).trim().slice(0, 120);
    if (clause.length > 0 && !out.includes(clause)) out.push(clause);
    if (match[0].length === 0) matcher.lastIndex += 1;
  }
  return out;
}

/**
 * Incremental rule/schema intent parser. It uses no model call, no network,
 * and no tool execution; the Host invokes it on each changed draft revision.
 */
export function parseIncrementalIntent(text: string, context: IntentParserContext = {}): ParsedIntent {
  const input = typeof text === 'string' ? text.trim() : '';
  if (input.length === 0) {
    return {
      goal: 'unknown',
      object: null,
      candidateTools: [],
      arguments: {},
      requiredSlots: [],
      missingSlots: [],
      constraints: [],
      negations: [],
      authorization: 'read-only',
      confidence: 0,
      signals: [],
    };
  }

  const { flags, paths } = intentSignals(input);
  const candidates = deriveCandidates(input);
  const signals: string[] = [];
  for (const key of ['project', 'git', 'recent', 'review', 'search', 'tests']) {
    if (flags[key]) signals.push(key);
  }
  if (paths.length > 0) signals.push(`paths:${paths.length}`);

  const candidateTools: string[] = [];
  if (flags.project || flags.git) candidateTools.push('workspace.resolve');
  if (flags.project) candidateTools.push('files.list');
  if (flags.git) candidateTools.push('git.log');
  if (flags.status) candidateTools.push('git.status');
  if (flags.diff) candidateTools.push('git.diff');
  if (flags.show) candidateTools.push('git.show');
  if (paths.length > 0) candidateTools.push('file.read');
  if (flags.search && paths.length === 0 && !flags.git) candidateTools.push('files.search');

  let goal: IntentGoal = 'unknown';
  if (paths.length > 0) goal = 'file-read';
  else if (flags.git) goal = 'git-history';
  else if (flags.project && flags.review) goal = 'project-review';
  else if (flags.project) goal = 'project-inspect';
  else if (flags.search) goal = 'code-search';

  const argumentsOut: Record<string, unknown> = {};
  if (paths.length > 0) argumentsOut.paths = [...paths];
  const gitCandidate = candidates.find((candidate: { id?: string; arguments?: Record<string, unknown> }) => candidate.id === 'git.log');
  if (gitCandidate?.arguments && Number.isInteger(gitCandidate.arguments.limit)) {
    argumentsOut.limit = gitCandidate.arguments.limit;
  }
  const searchCandidate = candidates.find((candidate: { id?: string; arguments?: Record<string, unknown> }) => candidate.id === 'files.search');
  if (typeof searchCandidate?.arguments?.query === 'string') argumentsOut.query = searchCandidate.arguments.query;
  const offsetMatch = input.match(/(?:从第|offset)\s*(\d+)\s*行?/i);
  if (offsetMatch) {
    const offset = Number(offsetMatch[1]);
    if (Number.isInteger(offset) && offset >= 1) argumentsOut.offset = offset;
  }
  const limitMatch = input.match(/(?:前|最多|只看前|只读前|limit)\s*(\d+)\s*行/i);
  if (limitMatch) {
    const limit = Number(limitMatch[1]);
    if (Number.isInteger(limit) && limit >= 1) argumentsOut.limit = limit;
  }

  const hints = context?.slotHints && typeof context.slotHints === 'object' ? context.slotHints : {};
  const requiredSlots: string[] = [];
  for (const capability of candidateTools) {
    const schemaSlots = Array.isArray(hints[capability]) ? hints[capability] : DEFAULT_SLOT_HINTS[capability] ?? [];
    for (const slot of schemaSlots) {
      if (typeof slot === 'string' && slot.length > 0 && !requiredSlots.includes(slot)) requiredSlots.push(slot);
    }
  }
  const missingSlots = requiredSlots.filter((slot) => {
    if (slot === 'file_path') return paths.length === 0;
    const value = argumentsOut[slot];
    return typeof value !== 'string' && !Array.isArray(value) && typeof value !== 'number';
  });

  const confidence = paths.length > 0
    ? 0.7
    : flags.git
      ? (flags.recent ? 0.65 : 0.55)
      : flags.project
        ? 0.5
        : flags.search
          ? 0.4
          : 0.2;

  return {
    goal,
    object: paths[0] ?? (flags.git ? 'git-history' : flags.project ? 'project' : flags.search ? 'code-search' : null),
    candidateTools,
    arguments: argumentsOut,
    requiredSlots,
    missingSlots,
    constraints: collectClauses(input, CONSTRAINT_PATTERN),
    negations: collectClauses(input, NEGATION_PATTERN),
    authorization: WRITE_PATTERN.test(input) ? 'unknown' : 'read-only',
    confidence,
    signals,
  };
}
