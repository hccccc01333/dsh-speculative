import type { PredictionCandidate, PredictionContext, Predictor } from './types.ts';

export interface SemanticPredictorOptions {
  readonly id?: string;
  readonly pathProvider: (sessionId: string) => readonly string[];
  readonly minMatches?: number;
  readonly limit?: number;
}

function tokensOf(value: string): string[] {
  const text = String(value ?? '').toLowerCase();
  const out = new Set<string>();
  for (const part of text.split(/[^a-z0-9\u4e00-\u9fff]+/u)) {
    if (!part) continue;
    if (/^[a-z0-9]+$/.test(part)) {
      if (part.length >= 2) out.add(part);
    } else {
      for (const char of part) if (/[\u4e00-\u9fff]/u.test(char)) out.add(char);
    }
  }
  return [...out];
}

const CONCEPT_GROUPS: Readonly<Record<string, readonly string[]>> = {
  error: ['error', 'errors', 'bug', 'fail', 'failure', 'crash', 'exception', '报错', '错误', '异常', '故障', '崩溃', '排查'],
  config: ['config', 'configuration', 'setting', 'settings', '配置', '设置', '选项'],
  auth: ['auth', 'authentication', 'authorization', 'login', 'permission', 'permissions', '登录', '认证', '鉴权', '权限'],
  test: ['test', 'tests', 'spec', 'unit', '测试', '用例', '单测'],
  style: ['style', 'styles', 'css', 'theme', '样式', '主题', '配色'],
  routing: ['route', 'routes', 'router', 'routing', '导航', '路由', '跳转'],
  data: ['data', 'database', 'sql', 'storage', '数据', '数据库', '存储', '缓存'],
  docs: ['doc', 'docs', 'readme', 'guide', '文档', '说明', '指南'],
};

function conceptsOf(value: string, tokens?: readonly string[]): Set<string> {
  const text = String(value ?? '').toLowerCase();
  const tokenSet = new Set(tokens ?? tokensOf(text));
  const out = new Set<string>();
  for (const [concept, words] of Object.entries(CONCEPT_GROUPS)) {
    if (words.some((word) => tokenSet.has(word) || (/[\u4e00-\u9fff]/u.test(word) ? text.includes(word) : false))) {
      out.add(concept);
    }
  }
  return out;
}

/**
 * Local lexical-semantic precursor (no model call/network). It ranks recent
 * read paths by token overlap with the draft and emits typed read candidates.
 * This is not embedding retrieval or StreamRAG.
 */
export class SemanticPredictor implements Predictor {
  readonly id: string;
  #pathProvider: (sessionId: string) => readonly string[];
  #minMatches: number;
  #limit: number;

  constructor(options: SemanticPredictorOptions) {
    if (typeof options?.pathProvider !== 'function') throw new TypeError('pathProvider required');
    this.id = typeof options.id === 'string' && options.id.length > 0 ? options.id : 'semantic';
    this.#pathProvider = options.pathProvider;
    const min = options.minMatches ?? 1;
    this.#minMatches = Number.isInteger(min) && min >= 1 ? min : 1;
    const limit = options.limit ?? 2;
    this.#limit = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 8) : 2;
  }

  async predict(context: PredictionContext, signal: AbortSignal): Promise<readonly PredictionCandidate[]> {
    if (signal?.aborted === true) return [];
    if (typeof context?.sessionId !== 'string' || context.sessionId.length === 0) return [];
    if (typeof context.text !== 'string' || context.text.trim().length === 0) return [];
    const query = new Set(tokensOf(context.text));
    if (query.size === 0) return [];
    const queryConcepts = conceptsOf(context.text, [...query]);
    let paths: readonly string[];
    try {
      const value = this.#pathProvider(context.sessionId);
      paths = Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.length > 0) : [];
    } catch {
      return [];
    }
    const ranked = [];
    const seen = new Set<string>();
    for (const path of paths) {
      if (seen.has(path)) continue;
      seen.add(path);
      const pathTokens = tokensOf(path);
      let matches = 0;
      for (const token of pathTokens) if (query.has(token)) matches += 1;
      const pathConcepts = conceptsOf(path, pathTokens);
      let conceptMatches = 0;
      for (const concept of pathConcepts) if (queryConcepts.has(concept)) conceptMatches += 1;
      if (matches + conceptMatches < this.#minMatches) continue;
      ranked.push({
        path,
        matches,
        score: matches + conceptMatches * 0.6,
        confidence: Math.min(0.95, 0.45 + 0.12 * matches + 0.08 * conceptMatches),
      });
    }
    ranked.sort((a, b) => b.score - a.score || b.confidence - a.confidence || a.path.localeCompare(b.path));
    return ranked.slice(0, this.#limit).map((entry, index) => ({
      intentId: `${this.id}:${context.revision}:${index}`,
      toolName: 'read',
      arguments: { file_path: entry.path },
      confidence: entry.confidence,
      source: this.id,
      requiredSlots: ['file_path'],
      estimatedLatencyMs: 5,
      estimatedCost: 0,
      revision: context.revision,
      capability: 'file.read',
    }));
  }
}
