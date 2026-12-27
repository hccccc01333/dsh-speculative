const PATTERNS = {
  project: /(?:项目|仓库|工程|代码库|repo(?:sitory)?)/i,
  git: /(?:提交|历史|commit|git\s*log|revision)/i,
  recent: /(?:最近|近期|recent|latest)/i,
  review: /(?:检查|分析|审查|看看|问题|review|check|bug)/i,
  search: /(?:搜索|查找|grep|find\b)/i,
  tests: /(?:测试|\btests?\b|spec)/i,
};

const CONTINUE_PATTERN = /(?:继续|接着|下一步|然后|再看|再检查|刚才|之前|同样|还是|又来)/;

const GIT_READ_PATTERNS = {
  status: /\bgit\s+status\b/i,
  diff: /\bgit\s+diff\b/i,
  show: /\bgit\s+show\b/i,
};

const FILE_PATTERN =
  /(?:[A-Za-z]:\\[^\s"'`<>|]+|\/(?:[\w.-]+\/)+[\w.-]+\.\w+|(?:[\w.-]+\/)*[\w.-]+\.(?:json|mjs|cjs|tsx|jsx|ts|js|md|py|go|rs|java|kts|kt|toml|ya?ml|txt|sh|ps1|css|html|vue|svelte))/gi;

const GIT_LIMIT_PATTERNS = [
  /(?:最近|近期|recent|latest|last)\s*(\d{1,2})\s*(?:条|次|个)?\s*(?:提交|commits?|revisions?)/i,
  /(?:前|first|top|last)\s*(\d{1,2})\s*(?:条|个)?\s*(?:提交|commits?)/i,
  /\bgit\s+log\b[^\r\n]*?(?:-n\s*|-)(\d{1,2})\b/i,
];

function dedupe(candidates) {
  const seen = new Set();
  const out = [];
  for (const candidate of candidates) {
    const key = `${candidate.id}\u0000${JSON.stringify(candidate.arguments ?? {})}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(candidate);
  }
  return out;
}

function searchPatternFromInput(input) {
  const text = typeof input === 'string' ? input.trim() : '';
  if (text.length === 0) return '';
  const quoted = /[`"']([^`"']{1,80})[`"']/.exec(text);
  if (quoted && quoted[1].trim().length > 0) return quoted[1].trim();
  const marker = /\b(TODO|FIXME|HACK|XXX)\b/i.exec(text);
  if (marker) return marker[1].toUpperCase();
  const after = /(?:搜索|查找|检索|grep|find)\s*(?:仓库中(?:的)?|项目中(?:的)?|代码中(?:的)?|文件里(?:的)?)?\s*(?:与\s*)?(.+?)(?:\s*(?:相关的引用|相关内容|相关代码|标记|的引用))?$/i.exec(text);
  if (after && after[1].trim().length > 0) return after[1].trim().slice(0, 80);
  return text.slice(0, 80);
}

export function intentSignals(text) {
  const input = typeof text === 'string' ? text.trim() : '';
  const flags = {
    project: PATTERNS.project.test(input),
    git: PATTERNS.git.test(input),
    recent: PATTERNS.recent.test(input),
    review: PATTERNS.review.test(input),
    search: PATTERNS.search.test(input),
    tests: PATTERNS.tests.test(input),
    status: GIT_READ_PATTERNS.status.test(input),
    diff: GIT_READ_PATTERNS.diff.test(input),
    show: GIT_READ_PATTERNS.show.test(input),
  };
  const paths = [...new Set(input.match(FILE_PATTERN) ?? [])].slice(0, 2);
  return { input, flags, paths };
}

function gitLimitFromText(input) {
  for (const pattern of GIT_LIMIT_PATTERNS) {
    const match = pattern.exec(input);
    if (!match) continue;
    const value = Number(match[1]);
    if (Number.isInteger(value) && value >= 1 && value <= 50) return value;
  }
  return 20;
}

export function deriveCandidates(text) {
  const { input, flags, paths } = intentSignals(text);
  if (input.length < 4) return [];
  const candidates = [];

  if (flags.project || flags.git) {
    candidates.push({
      id: 'workspace.resolve',
      capability: 'workspace.resolve',
      title: '定位工作目录',
      arguments: {},
      confidence: 0.5,
      source: 'rule',
    });
  }
  if (flags.project) {
    candidates.push({
      id: 'files.list',
      capability: 'files.list',
      title: '读取项目结构',
      arguments: { path: '.' },
      confidence: 0.5,
      source: 'rule',
    });
  }
  if (flags.git) {
    candidates.push({
      id: 'git.log',
      capability: 'git.log',
      title: '读取 Git 历史',
      arguments: { limit: gitLimitFromText(input) },
      confidence: flags.recent ? 0.65 : 0.55,
      source: 'rule',
    });
  }
  for (const path of paths) {
    candidates.push({
      id: 'file.read',
      capability: 'file.read',
      title: '读取文件',
      arguments: { path },
      confidence: 0.7,
      source: 'rule',
    });
  }
  if (flags.search && paths.length === 0 && !flags.git) {
    candidates.push({
      id: 'files.search',
      capability: 'files.search',
      title: '搜索代码',
      arguments: { query: searchPatternFromInput(input) || input.slice(0, 80) },
      confidence: 0.4,
      source: 'rule',
    });
  }
  return dedupe(candidates)
    .sort((a, b) => b.confidence - a.confidence)
    .slice(0, 3);
}

// Use only a fixed, workspace-relative manifest for an explicit review.
// Existing security checks, retention policy and resource budgets still apply.
export function projectMaterial(text) {
  if (typeof text !== 'string' || text.length>180 ||
      !/^(?:请)?(?:帮我)?(?:分析|检查|审查|梳理|评估)(?:一下)?(?:这个|当前|本|该)?(?:代码库|项目|仓库|工程)(?:的)?(?:架构|性能|依赖|安全|测试)?[。？]?$|^(?:review|analyze) (?:this |the )?(?:project|repository)$/i.test(text.trim())) return [];
  return [{id:'file.read',capability:'file.read',title:'项目清单',arguments:{path:'package.json'},
    confidence:.68,source:'rule'}];
}

export function deriveHistoryCandidates(text, paths) {
  const input = typeof text === 'string' ? text.trim() : '';
  if (input.length < 4) return [];
  if (!Array.isArray(paths) || paths.length === 0) return [];
  if ((input.match(FILE_PATTERN) ?? []).length > 0) return [];

  const projectReview = PATTERNS.project.test(input) && PATTERNS.review.test(input);
  if (!CONTINUE_PATTERN.test(input) && !projectReview) return [];

  return paths.slice(0, 2).map((filePath) => ({
    id: 'file.read',
    capability: 'file.read',
    title: '读取最近文件',
    arguments: { path: filePath },
    confidence: 0.55,
    source: 'history',
  }));
}

export function mergeCandidates(base, extra, limit = 3) {
  const merged = dedupe([...(base ?? []), ...(extra ?? [])]);
  merged.sort((a, b) => b.confidence - a.confidence);
  return merged.slice(0, limit);
}
