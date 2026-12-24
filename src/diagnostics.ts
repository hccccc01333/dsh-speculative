const SENSITIVE_KEYS = new Set([
  'file', 'filePath', 'path', 'text', 'draft', 'draftText', 'payload',
  'arguments', 'args', 'sessionId', 'value', 'secret', 'content',
]);

export interface DiagnosticsInput {
  readonly stats: unknown;
  readonly pluginVersion: string;
  readonly generatedAt?: number | string;
  readonly nodeVersion?: string;
  readonly platform?: string;
  readonly arch?: string;
  readonly events?: unknown;
  readonly errors?: unknown;
}

function sanitize(value: unknown, depth = 0): unknown {
  if (depth > 10) return null;
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => sanitize(item, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEYS.has(key)) continue;
    out[key] = sanitize(item, depth + 1);
  }
  return out;
}

interface RecordedEvent {
  readonly at: string;
  readonly type: string;
  readonly data: Record<string, unknown>;
}

/**
 * Bounded redacted diagnostics recorder. It stores only safe metadata fields
 * (never draft text, raw arguments, file paths or session ids) so the
 * diagnostics export can include a recent event/error trace without exposing
 * user content.
 */
export class DiagnosticsRecorder {
  #events: RecordedEvent[] = [];
  #errors: RecordedEvent[] = [];
  #maxEvents: number;
  #maxErrors: number;
  #totalEvents = 0;
  #totalErrors = 0;

  constructor(options: { maxEvents?: number; maxErrors?: number } = {}) {
    this.#maxEvents = Number.isInteger(options.maxEvents) && options.maxEvents > 0 ? Math.min(options.maxEvents, 512) : 64;
    this.#maxErrors = Number.isInteger(options.maxErrors) && options.maxErrors > 0 ? Math.min(options.maxErrors, 128) : 32;
  }

  #push(target: RecordedEvent[], limit: number, type: string, data: unknown): void {
    const clean = sanitize(data ?? {}, 0);
    const record = clean && typeof clean === 'object' && !Array.isArray(clean) ? clean as Record<string, unknown> : {};
    target.push(Object.freeze({ at: new Date().toISOString(), type: String(type).slice(0, 80), data: Object.freeze(record) }));
    while (target.length > limit) target.shift();
  }

  recordEvent(type: string, data: unknown = {}): void {
    if (typeof type !== 'string' || type.length === 0) return;
    this.#totalEvents += 1;
    this.#push(this.#events, this.#maxEvents, type, data);
  }

  recordError(scope: string, reason: unknown = 'error'): void {
    if (typeof scope !== 'string' || scope.length === 0) return;
    this.#totalErrors += 1;
    const safeReason = reason && typeof reason === 'object'
      ? { name: String((reason as { name?: unknown }).name ?? 'Error').slice(0, 80), code: typeof (reason as { code?: unknown }).code === 'string' ? (reason as { code: string }).code.slice(0, 80) : undefined }
      : { reason: String(reason ?? 'error').slice(0, 80) };
    this.#push(this.#errors, this.#maxErrors, scope, safeReason);
  }

  recordAudit(event: unknown): void {
    if (!event || typeof event !== 'object') return;
    const source = event as Record<string, unknown>;
    const name = typeof source.event === 'string' && source.event.length > 0 ? source.event : 'event';
    if (source.outcome === 'error') {
      this.recordError(`audit:${name}`, source.reason ?? 'error');
      return;
    }
    this.recordEvent(`audit:${name}`, {
      outcome: source.outcome,
      kind: source.kind,
      tool: source.tool,
      verifiedBy: source.verifiedBy,
      source: source.source,
    });
  }

  clear(): void {
    this.#events = [];
    this.#errors = [];
  }

  snapshot(): Readonly<{ events: readonly RecordedEvent[]; errors: readonly RecordedEvent[]; totalEvents: number; totalErrors: number }> {
    return {
      events: [...this.#events],
      errors: [...this.#errors],
      totalEvents: this.#totalEvents,
      totalErrors: this.#totalErrors,
    };
  }
}

/**
 * V0.9 diagnostics snapshot builder. Only aggregate stats and runtime metadata
 * are emitted; known raw-content/path/session-id fields are stripped
 * recursively before serialization. Callers must still avoid placing secrets
 * in new aggregate field names.
 */
export function buildDiagnostics(input: DiagnosticsInput): Readonly<Record<string, unknown>> {
  const timestamp = input.generatedAt === undefined
    ? Date.now()
    : typeof input.generatedAt === 'number'
      ? input.generatedAt
      : Date.parse(input.generatedAt);
  const generatedAt = Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : new Date(0).toISOString();
  const stats = input.stats && typeof input.stats === 'object' ? input.stats as Record<string, unknown> : {};
  const sanitized = sanitize(stats) as Record<string, unknown>;
  return {
    schemaVersion: 1,
    generatedAt,
    plugin: {
      name: '@local/dsh-speculative',
      version: typeof input.pluginVersion === 'string' ? input.pluginVersion : 'unknown',
    },
    runtime: {
      nodeVersion: typeof input.nodeVersion === 'string' ? input.nodeVersion : process.version,
      platform: typeof input.platform === 'string' ? input.platform : process.platform,
      arch: typeof input.arch === 'string' ? input.arch : process.arch,
      dshVersion: 'not-collected',
    },
    features: sanitize(stats.features) ?? {},
    stats: sanitized,
    events: sanitize(Array.isArray(input.events) ? input.events : []),
    errors: sanitize(Array.isArray(input.errors) ? input.errors : []),
    privacy: {
      rawDraftsIncluded: false,
      filePathsIncluded: false,
      sessionIdsIncluded: false,
      note: 'Aggregate counters and runtime metadata only; sensitive keys are removed recursively.',
    },
  };
}
