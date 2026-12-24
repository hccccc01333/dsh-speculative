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
    privacy: {
      rawDraftsIncluded: false,
      filePathsIncluded: false,
      sessionIdsIncluded: false,
      note: 'Aggregate counters and runtime metadata only; sensitive keys are removed recursively.',
    },
  };
}
