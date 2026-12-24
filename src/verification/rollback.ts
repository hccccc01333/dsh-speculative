export type PredictionFailure =
  | 'user-changed-intent'
  | 'file-modified'
  | 'tool-timeout'
  | 'permission-revoked'
  | 'draft-cancelled'
  | 'prediction-wrong'
  | 'plugin-error'
  | 'session-switched'
  | 'final-intent-mismatch'
  | 'stale-revision';

export type RollbackKind =
  | 'cancel-speculative-tasks'
  | 'invalidate-cache'
  | 'fallback-native'
  | 'cancel-and-cleanup'
  | 'abort-transaction'
  | 'discard-result'
  | 'native-dsh'
  | 'isolate-session';

export interface RollbackAction {
  readonly failure: PredictionFailure;
  readonly action: RollbackKind;
  readonly nativeFallback: boolean;
  readonly clearStaged: boolean;
  readonly dropPrefetchedCache: boolean;
}

const TABLE: Readonly<Record<PredictionFailure, RollbackAction>> = {
  'user-changed-intent': { failure: 'user-changed-intent', action: 'cancel-speculative-tasks', nativeFallback: true, clearStaged: true, dropPrefetchedCache: true },
  'file-modified': { failure: 'file-modified', action: 'invalidate-cache', nativeFallback: true, clearStaged: true, dropPrefetchedCache: true },
  'tool-timeout': { failure: 'tool-timeout', action: 'fallback-native', nativeFallback: true, clearStaged: true, dropPrefetchedCache: false },
  'permission-revoked': { failure: 'permission-revoked', action: 'cancel-and-cleanup', nativeFallback: true, clearStaged: true, dropPrefetchedCache: true },
  'draft-cancelled': { failure: 'draft-cancelled', action: 'abort-transaction', nativeFallback: true, clearStaged: true, dropPrefetchedCache: true },
  'prediction-wrong': { failure: 'prediction-wrong', action: 'discard-result', nativeFallback: true, clearStaged: true, dropPrefetchedCache: true },
  'plugin-error': { failure: 'plugin-error', action: 'native-dsh', nativeFallback: true, clearStaged: true, dropPrefetchedCache: false },
  'session-switched': { failure: 'session-switched', action: 'isolate-session', nativeFallback: true, clearStaged: true, dropPrefetchedCache: false },
  'final-intent-mismatch': { failure: 'final-intent-mismatch', action: 'abort-transaction', nativeFallback: true, clearStaged: true, dropPrefetchedCache: true },
  'stale-revision': { failure: 'stale-revision', action: 'invalidate-cache', nativeFallback: true, clearStaged: true, dropPrefetchedCache: true },
};

export function rollbackAction(failure: PredictionFailure): RollbackAction {
  const known = TABLE[failure];
  if (known) return { ...known };
  return { failure, action: 'native-dsh', nativeFallback: true, clearStaged: true, dropPrefetchedCache: false };
}

export function rollbackTable(): readonly RollbackAction[] {
  return Object.values(TABLE).map((entry) => ({ ...entry }));
}

const WRITE_OR_SHELL_NAMES = new Set([
  'pwsh', 'bash', 'shell', 'terminal', 'exec', 'run_code',
  'write', 'edit', 'delete', 'remove', 'create', 'move', 'rename',
  'write_file', 'edit_file', 'delete_file',
]);

/**
 * Hard boundary for speculative execution: only explicitly read-only tool
 * names can be staged; write/edit/delete/shell names are rejected before any
 * side effect could be prepared. This is separate from the registry allow-list
 * and remains enforced even if a caller bypasses registry checks.
 */
export class SideEffectBoundary {
  isReadOnly(toolName: string): boolean {
    return typeof toolName === 'string' && toolName.length > 0 && !WRITE_OR_SHELL_NAMES.has(toolName);
  }

  assertSpeculativeAllowed(toolName: string): true {
    if (!this.isReadOnly(toolName)) {
      const error = new Error(`write or shell side effects are not allowed in speculation: ${String(toolName)}`);
      (error as Error & { code?: string }).code = 'WRITE_SIDE_EFFECT_BLOCKED';
      throw error;
    }
    return true;
  }
}
