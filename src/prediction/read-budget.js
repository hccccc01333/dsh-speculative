// One budget per active workspace/session. Only guarded local read paths
// can reserve capacity. Other tools remain suggestions even on a perfect hit rate.
const allowed = new Set(['change-impact', 'harness-glob', 'local-skill']);
const mean = values => values.length ? values.reduce((sum, n) => sum + n, 0) / values.length : null;
const ms = n => Math.max(0, Math.min(3000, n));
const round = n => n == null ? null : Math.round(n * 100) / 100;

export function createReadBudget(config, learning) {
  const native = [], paths = new Map();
  let active = 0, skipped = 0, launched = 0;
  function baseline(duration) {
    if (!learning() || !Number.isFinite(duration)) return;
    native.push(ms(duration));
    if (native.length > 8) native.shift();
  }
  function assess(source, confidence, pressure, risk = 'local-read') {
    const local = allowed.has(source) && risk === 'local-read';
    const state = paths.get(source);
    const rows = learning() ? state?.rows ?? [] : [];
    const hits = rows.filter(r => r.used);
    const probability = (2 * confidence + hits.length) / (2 + rows.length);
    const wait = learning() ? mean(native) : null;
    const verification = mean(hits.map(r => r.elapsed));
    const cost = mean(rows.map(r => r.cost));
    // A small charge for background work keeps borderline guesses from
    // consuming the entire budget. This is an estimate, never a savings claim.
    const gain = wait == null || verification == null ? null :
      probability * (wait - verification) - cost * 0.1;
    const recent = rows.slice(-3);
    const waste = recent.length === 3 && recent.every(r => !r.used);
    const expensive = native.length >= 2 && hits.length >= 2 && gain != null && gain <= 0;
    const poor = waste || expensive;
    const limited = poor || pressure === 'prepare' || (rows.length >= 2 && probability < 0.6);
    const concurrency = limited ? 1 : config.maxPrefetch;
    const reason = !local ? 'proposal-only'
      : !config.prefetchEnabled || !config.idlePrepare ? 'disabled'
      : !Number.isFinite(confidence) || confidence < 0.6 || confidence > 1 ? 'weak-evidence'
      : pressure === 'critical' ? 'context-pressure'
      : poor && state.skips < 2 ? waste ? 'unused' : 'low-benefit'
      : active >= concurrency ? 'capacity'
      : poor ? 'probe' : limited ? 'limited' : rows.length ? 'observed' : 'cold-start';
    const prepare = ['cold-start', 'observed', 'probe', 'limited'].includes(reason);
    return { source, action: prepare ? 'prepare' : 'skip', reason, confidence: round(probability),
      samples: rows.length, hits: hits.length, nativeMs: round(wait), verificationMs: round(verification),
      preparationMs: round(cost), expectedNetMs: round(gain), concurrency,
      lines: limited ? 64 : 128, waitMs: limited ? 0 :
        Math.min(config.inFlightWaitMs ?? 0, wait == null ? 25 : Math.floor(wait * probability)) };
  }
  function reserve(source, confidence, pressure, risk, { line = 1, selected = 0 } = {}) {
    const decision = assess(source, confidence, pressure, risk);
    if (!allowed.has(source)) return;
    if (decision.action === 'prepare' && (selected >= decision.concurrency || line > decision.lines)) {
      decision.action = 'skip';
      decision.reason = selected >= decision.concurrency ? 'capacity' : 'range';
    }
    const state = paths.get(source) ?? { rows: [], skips: 0 };
    paths.set(source, state);
    state.last = decision.reason;
    if (decision.action === 'skip') {
      if (['unused', 'low-benefit'].includes(decision.reason)) state.skips++;
      skipped++;
      return;
    }
    launched++;
    state.skips = 0;
    active++;
    const start = performance.now();
    let ready, recorded = false;
    function done() {
      if (ready !== undefined) return;
      ready = ms(performance.now() - start);
      active--;
    }
    function outcome(used, elapsed = 0) {
      if (recorded) return;
      done();
      recorded = true;
      if (!learning()) return;
      state.rows.push({ used, elapsed: ms(elapsed), cost: ready });
      if (state.rows.length > 8) state.rows.shift();
    }
    return { decision, done, outcome };
  }
  function snapshot(pressure) {
    return { active, launched, skipped, paths: [...allowed].map(name => ({
      ...assess(name, name === 'change-impact' ? 0.9 : 0.85, pressure), last: paths.get(name)?.last,
    })) };
  }
  return { baseline, assess, reserve, snapshot, last: source => paths.get(source)?.last };
}
