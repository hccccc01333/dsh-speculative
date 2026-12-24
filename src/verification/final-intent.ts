export interface FinalIntentValidationInput {
  readonly transaction: {
    readonly id: string;
    readonly status: string;
    readonly revision: number;
  };
  readonly expectedRevision: number;
  readonly submittedRevision: number;
  readonly intent: unknown;
  readonly stagedCount: number;
  readonly allowedCapabilities: readonly string[];
  readonly stagedReads?: readonly StagedReadRange[];
  readonly stagedGitLogs?: readonly StagedGitLogRange[];
  readonly stagedSearches?: readonly StagedSearchRange[];
  readonly stagedPreviews?: readonly StagedToolPreview[];
}

export interface StagedReadRange {
  readonly path: string;
  readonly offset: number;
  readonly lines: number;
}

export interface StagedGitLogRange {
  readonly limit: number;
}

export interface StagedSearchRange {
  readonly pattern: string;
}

export interface StagedToolPreview {
  readonly tool: string;
  readonly args: Readonly<Record<string, unknown>>;
}

export interface FinalIntentValidationResult {
  readonly allowed: boolean;
  readonly reason: string;
  readonly unsupportedCapabilities?: readonly string[];
}

/**
 * V0.5 final-intent gate (foundation): checks transaction state, revision
 * consistency, supported capability set and whether staged results have a
 * supported final intent. It is stricter than an unconditional allow but does
 * not yet perform full parameter/negation/permission equivalence checks.
 */
export function validateFinalIntent(input: FinalIntentValidationInput): FinalIntentValidationResult {
  const tx = input?.transaction;
  if (!tx || (tx.status !== 'open' && tx.status !== 'validating')) {
    return { allowed: false, reason: 'transaction-not-open' };
  }
  if (!Number.isInteger(input.expectedRevision) || input.expectedRevision !== tx.revision) {
    return { allowed: false, reason: 'transaction-revision-mismatch' };
  }
  if (!Number.isInteger(input.submittedRevision) || input.submittedRevision < tx.revision) {
    return { allowed: false, reason: 'stale-submission' };
  }
  const intent = input.intent && typeof input.intent === 'object'
    ? input.intent as {
      candidateTools?: unknown;
      confidence?: unknown;
      arguments?: unknown;
      negations?: unknown;
      authorization?: unknown;
    }
    : null;
  if (!intent) {
    return input.stagedCount > 0
      ? { allowed: false, reason: 'missing-final-intent' }
      : { allowed: true, reason: 'no-staged-results' };
  }
  const candidates = Array.isArray(intent.candidateTools)
    ? intent.candidateTools.filter((tool): tool is string => typeof tool === 'string' && tool.length > 0)
    : [];
  const allowedSet = new Set(Array.isArray(input.allowedCapabilities)
    ? input.allowedCapabilities.filter((tool): tool is string => typeof tool === 'string')
    : []);
  const unsupported = candidates.filter((tool) => !allowedSet.has(tool));
  if (unsupported.length > 0) {
    return { allowed: false, reason: `unsupported-capability:${unsupported.join(',')}`, unsupportedCapabilities: unsupported };
  }
  if (typeof intent.authorization === 'string' && intent.authorization !== 'read-only') {
    return { allowed: false, reason: 'authorization-not-read-only' };
  }
  const negations = Array.isArray(intent.negations)
    ? intent.negations.filter((clause): clause is string => typeof clause === 'string' && clause.length > 0)
    : [];
  const negationPatterns: Readonly<Record<string, RegExp>> = {
    'file.read': /读取|查看文件|读文件|分析代码/,
    'files.search': /搜索|查找|检索/,
  'files.list': /列出|文件列表|目录列表/,
  'git.log': /提交历史|查看提交|git\s*log/i,
  'git.status': /工作区状态|查看状态|git\s*status/i,
  'git.diff': /查看差异|代码差异|git\s*diff/i,
  'git.show': /查看提交详情|git\s*show/i,
  };
  const negatedConflicts: string[] = [];
  for (const capability of candidates) {
    const pattern = negationPatterns[capability];
    if (pattern && negations.some((clause) => pattern.test(clause))) negatedConflicts.push(capability);
  }
  if (negatedConflicts.length > 0) {
    return { allowed: false, reason: `negated-capability:${negatedConflicts.join(',')}`, unsupportedCapabilities: negatedConflicts };
  }
  const intentArgs = intent.arguments && typeof intent.arguments === 'object' && !Array.isArray(intent.arguments)
    ? intent.arguments as Record<string, unknown>
    : {};
  const finalPaths = Array.isArray(intentArgs.paths)
    ? intentArgs.paths.filter((item): item is string => typeof item === 'string' && item.length > 0)
    : [];
  const stagedReads = Array.isArray(input.stagedReads) ? input.stagedReads : [];
  const normalizePath = (value: string): string => value.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/$/, '').toLowerCase();
  const pathMatches = (stagedPath: string, requestedPath: string): boolean => {
    const staged = normalizePath(stagedPath);
    const requested = normalizePath(requestedPath);
    return staged === requested || staged.endsWith(`/${requested.replace(/^\/+/, '')}`);
  };
  if (input.stagedCount > 0 && stagedReads.length > 0) {
    if (!candidates.includes('file.read')) return { allowed: false, reason: 'object-mismatch:missing-read-capability' };
    if (finalPaths.length === 0) return { allowed: false, reason: 'object-mismatch:no-final-paths' };
    for (const read of stagedReads) {
      if (!finalPaths.some((path) => pathMatches(read.path, path))) {
        return { allowed: false, reason: 'object-mismatch' };
      }
    }
    const requestedOffset = Number.isInteger(intentArgs.offset) && Number(intentArgs.offset) >= 1 ? Number(intentArgs.offset) : 1;
    const requestedLimit = Number.isInteger(intentArgs.limit) && Number(intentArgs.limit) >= 1 ? Number(intentArgs.limit) : null;
    const requestedEnd = requestedLimit === null ? Infinity : requestedOffset + requestedLimit - 1;
    const covering = stagedReads.some((read) =>
      finalPaths.some((path) => pathMatches(read.path, path))
      && read.offset <= requestedOffset
      && (requestedEnd === Infinity ? read.offset + read.lines - 1 >= requestedOffset : read.offset + read.lines - 1 >= requestedEnd),
    );
    if (!covering) return { allowed: false, reason: 'range-mismatch' };
  }
  const stagedGitLogs = Array.isArray(input.stagedGitLogs) ? input.stagedGitLogs : [];
  if (input.stagedCount > 0 && stagedGitLogs.length > 0) {
    if (!candidates.includes('git.log')) return { allowed: false, reason: 'object-mismatch:missing-git-log-capability' };
    const requestedLimit = Number.isInteger(intentArgs.limit) && Number(intentArgs.limit) >= 1 ? Number(intentArgs.limit) : 20;
    const covering = stagedGitLogs.some((log) => Number.isInteger(log.limit) && log.limit >= requestedLimit);
    if (!covering) return { allowed: false, reason: 'range-mismatch:git-log-limit' };
  }
  const stagedSearches = Array.isArray(input.stagedSearches) ? input.stagedSearches : [];
  if (input.stagedCount > 0 && stagedSearches.length > 0) {
    if (!candidates.includes('files.search')) return { allowed: false, reason: 'object-mismatch:missing-search-capability' };
    const requested = typeof intentArgs.query === 'string' && intentArgs.query.trim().length > 0
      ? intentArgs.query.trim().toLowerCase()
      : typeof intentArgs.pattern === 'string' && intentArgs.pattern.trim().length > 0
        ? intentArgs.pattern.trim().toLowerCase()
        : null;
    if (requested === null) return { allowed: false, reason: 'object-mismatch:no-final-search-pattern' };
    const covering = stagedSearches.some((search) => typeof search.pattern === 'string' && search.pattern.trim().toLowerCase() === requested);
    if (!covering) return { allowed: false, reason: 'object-mismatch:search-pattern' };
  }
  const stagedPreviews = Array.isArray(input.stagedPreviews) ? input.stagedPreviews : [];
  if (input.stagedCount > 0 && stagedPreviews.length > 0) {
    for (const preview of stagedPreviews) {
      const tool = typeof preview?.tool === 'string' ? preview.tool : '';
      const capability = tool === 'glob' ? 'files.search' : tool;
      if (!['glob', 'files.list', 'git.status', 'git.diff', 'git.show'].includes(tool)) {
        return { allowed: false, reason: 'unsupported-preview:' + tool };
      }
      if (!candidates.includes(capability)) {
        return { allowed: false, reason: 'object-mismatch:missing-preview-capability:' + tool };
      }
      if (tool === 'glob') {
        const requested = typeof intentArgs.query === 'string' && intentArgs.query.trim().length > 0
          ? intentArgs.query.trim()
          : typeof intentArgs.pattern === 'string' && intentArgs.pattern.trim().length > 0
            ? intentArgs.pattern.trim()
            : null;
        if (requested === null) return { allowed: false, reason: 'object-mismatch:no-final-search-pattern' };
        if (typeof preview.args?.pattern !== 'string' || preview.args.pattern !== requested) {
          return { allowed: false, reason: 'object-mismatch:preview-args:glob' };
        }
      }
    }
  }
  if (input.stagedCount > 0) {
    if (candidates.length === 0) return { allowed: false, reason: 'no-supported-final-intent' };
    if (typeof intent.confidence !== 'number' || !Number.isFinite(intent.confidence) || intent.confidence <= 0) {
      return { allowed: false, reason: 'ambiguous-final-intent' };
    }
  }
  return { allowed: true, reason: input.stagedCount > 0 ? 'final-intent-supported' : 'no-staged-results' };
}
