export interface PrefetchRangeInput {
  readonly fileSize: number;
  readonly hint?: { readonly offset?: number; readonly limit?: number } | null;
  readonly smallFileBytes?: number;
  readonly maxFileBytes?: number;
  readonly blockLines?: number;
}

export interface PrefetchRangeDecision {
  readonly level: 'L0' | 'L1' | 'L2' | 'L3';
  readonly args: { readonly offset?: number; readonly limit?: number };
}

/**
 * SWAN-style initial range tiers for read prefetch. L0 exact hint, L1 adjacent
 * hint extension, L3 small full file, L2 bounded block for larger files.
 * Never requests an unbounded whole file for large/unknown resources; L4
 * related-file preparation is handled by candidate selection (maxPerDraft).
 */
export function choosePrefetchRange(input: PrefetchRangeInput): PrefetchRangeDecision | null {
  if (!Number.isFinite(input.fileSize) || input.fileSize! < 0) return null;
  const small = Number.isInteger(input.smallFileBytes) && input.smallFileBytes! > 0 ? input.smallFileBytes! : 96 * 1024;
  const maxBytes = Number.isInteger(input.maxFileBytes) && input.maxFileBytes! > 0 ? input.maxFileBytes! : 4 * 1024 * 1024;
  const block = Number.isInteger(input.blockLines) && input.blockLines! > 0 ? Math.min(512, input.blockLines!) : 128;
  const hint = input.hint;
  if (hint && Number.isInteger(hint.limit) && hint.limit! > 0) {
    const offset = Number.isInteger(hint.offset) && hint.offset! > 0 ? hint.offset! : 1;
    // L0: exact predicted range when it is already small enough to be bounded.
    if (hint.limit! <= block * 2) return { level: 'L0', args: { offset, limit: hint.limit } };
    // L1: adjacent extension around a large predicted range, bounded.
    const start = Math.max(1, offset - 32);
    const end = Math.min(offset + hint.limit! - 1 + 64, start + 512 - 1);
    return { level: 'L1', args: { offset: start, limit: end - start + 1 } };
  }
  if (input.fileSize! <= small) return { level: 'L3', args: {} };
  if (input.fileSize! > maxBytes) {
    // Large file: only bounded leading block, never whole file.
    return { level: 'L2', args: { offset: 1, limit: block } };
  }
  return { level: 'L2', args: { offset: 1, limit: block } };
}
