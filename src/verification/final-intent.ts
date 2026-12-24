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
    ? input.intent as { candidateTools?: unknown; confidence?: unknown }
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
  if (input.stagedCount > 0) {
    if (candidates.length === 0) return { allowed: false, reason: 'no-supported-final-intent' };
    if (typeof intent.confidence !== 'number' || !Number.isFinite(intent.confidence) || intent.confidence <= 0) {
      return { allowed: false, reason: 'ambiguous-final-intent' };
    }
  }
  return { allowed: true, reason: input.stagedCount > 0 ? 'final-intent-supported' : 'no-staged-results' };
}
