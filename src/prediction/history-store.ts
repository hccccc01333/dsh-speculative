import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function predictionScopeHash(sessionId: string): string {
  return createHash('sha256').update(`scope:${sessionId}`).digest('hex');
}

export function predictionContextHash(text: string): string {
  return createHash('sha256').update(String(text ?? '').trim()).digest('hex');
}

export interface PredictionHistoryInput {
  readonly sessionId: string;
  readonly contextText: string;
  readonly predictorId: string;
  readonly toolName: string;
  readonly confidence: number;
  readonly accepted?: boolean | null;
  readonly latencySavedMs?: number | null;
  readonly extraCost?: number | null;
  readonly createdAt?: number;
  readonly id?: string;
}

export interface PredictionHistoryRow {
  readonly id: string;
  readonly sessionScope: string;
  readonly contextHash: string;
  readonly predictorId: string;
  readonly toolName: string;
  readonly confidence: number;
  readonly accepted: boolean | null;
  readonly latencySavedMs: number | null;
  readonly extraCost: number | null;
  readonly createdAt: number;
}

export interface PredictionHistoryStoreOptions {
  readonly filePath?: string;
  readonly maxRowsPerScope?: number;
}

/**
 * Local SQLite prediction history. It stores hashed session scope and hashed
 * context only, never raw draft text, paths, or tool arguments.
 */
export class PredictionHistoryStore {
  #db: DatabaseSync;
  #maxRowsPerScope: number;

  constructor(options: PredictionHistoryStoreOptions = {}) {
    const filePath = typeof options.filePath === 'string' && options.filePath.length > 0
      ? options.filePath
      : ':memory:';
    if (filePath !== ':memory:') mkdirSync(path.dirname(filePath), { recursive: true });
    const maxRows = options.maxRowsPerScope ?? 1000;
    this.#maxRowsPerScope = Number.isInteger(maxRows) && maxRows > 0 ? maxRows : 1000;
    this.#db = new DatabaseSync(filePath);
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS prediction_history (
        id TEXT PRIMARY KEY,
        session_scope TEXT NOT NULL,
        context_hash TEXT NOT NULL,
        predictor_id TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        confidence REAL NOT NULL,
        accepted INTEGER,
        latency_saved_ms REAL,
        extra_cost REAL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_prediction_history_scope_created
        ON prediction_history(session_scope, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_prediction_history_scope_context
        ON prediction_history(session_scope, context_hash, accepted, created_at DESC);
    `);
  }

  record(input: PredictionHistoryInput): PredictionHistoryRow {
    if (typeof input?.sessionId !== 'string' || input.sessionId.length === 0) throw new TypeError('sessionId required');
    if (typeof input.predictorId !== 'string' || input.predictorId.length === 0) throw new TypeError('predictorId required');
    if (typeof input.toolName !== 'string' || input.toolName.length === 0) throw new TypeError('toolName required');
    if (typeof input.confidence !== 'number' || !Number.isFinite(input.confidence)) throw new TypeError('confidence required');
    const sessionScope = predictionScopeHash(input.sessionId);
    const contextHash = predictionContextHash(input.contextText ?? '');
    const accepted = input.accepted === true ? 1 : input.accepted === false ? 0 : null;
    const latencySavedMs = typeof input.latencySavedMs === 'number' && Number.isFinite(input.latencySavedMs)
      ? input.latencySavedMs
      : null;
    const extraCost = typeof input.extraCost === 'number' && Number.isFinite(input.extraCost)
      ? input.extraCost
      : null;
    const createdAt = Number.isInteger(input.createdAt) ? input.createdAt : Date.now();
    const id = typeof input.id === 'string' && input.id.length > 0 ? input.id : randomUUID();
    this.#db.prepare(`
      INSERT INTO prediction_history
        (id, session_scope, context_hash, predictor_id, tool_name, confidence, accepted, latency_saved_ms, extra_cost, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      sessionScope,
      contextHash,
      input.predictorId,
      input.toolName,
      input.confidence,
      accepted,
      latencySavedMs,
      extraCost,
      createdAt,
    );
    this.#db.prepare(`
      DELETE FROM prediction_history
      WHERE session_scope = ?
        AND id NOT IN (
          SELECT id FROM prediction_history
          WHERE session_scope = ?
          ORDER BY created_at DESC, rowid DESC
          LIMIT ?
        )
    `).run(sessionScope, sessionScope, this.#maxRowsPerScope);
    return {
      id,
      sessionScope,
      contextHash,
      predictorId: input.predictorId,
      toolName: input.toolName,
      confidence: input.confidence,
      accepted: accepted === null ? null : accepted === 1,
      latencySavedMs,
      extraCost,
      createdAt,
    };
  }

  recent(sessionId: string, limit = 20): PredictionHistoryRow[] {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return [];
    const scope = predictionScopeHash(sessionId);
    const count = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 500) : 20;
    const rows = this.#db.prepare(`
      SELECT id, session_scope, context_hash, predictor_id, tool_name, confidence,
             accepted, latency_saved_ms, extra_cost, created_at
      FROM prediction_history
      WHERE session_scope = ?
      ORDER BY created_at DESC, rowid DESC
      LIMIT ?
    `).all(scope, count);
    return rows.map((row: any) => ({
      id: row.id,
      sessionScope: row.session_scope,
      contextHash: row.context_hash,
      predictorId: row.predictor_id,
      toolName: row.tool_name,
      confidence: row.confidence,
      accepted: row.accepted === null || row.accepted === undefined ? null : row.accepted === 1,
      latencySavedMs: row.latency_saved_ms ?? null,
      extraCost: row.extra_cost ?? null,
      createdAt: row.created_at,
    }));
  }

  acceptedForContext(sessionId: string, contextText: string, limit = 10): PredictionHistoryRow[] {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return [];
    const scope = predictionScopeHash(sessionId);
    const contextHash = predictionContextHash(contextText ?? '');
    const count = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 100) : 10;
    const rows = this.#db.prepare(`
      SELECT id, session_scope, context_hash, predictor_id, tool_name, confidence,
             accepted, latency_saved_ms, extra_cost, created_at
      FROM prediction_history
      WHERE session_scope = ? AND context_hash = ? AND accepted = 1
      ORDER BY created_at DESC, rowid DESC
      LIMIT ?
    `).all(scope, contextHash, count);
    return rows.map((row: any) => ({
      id: row.id,
      sessionScope: row.session_scope,
      contextHash: row.context_hash,
      predictorId: row.predictor_id,
      toolName: row.tool_name,
      confidence: row.confidence,
      accepted: true,
      latencySavedMs: row.latency_saved_ms ?? null,
      extraCost: row.extra_cost ?? null,
      createdAt: row.created_at,
    }));
  }

  close(): void {
    this.#db.close();
  }
}
