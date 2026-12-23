const PRIOR_SCORE = 0.5;

function round3(value) {
  return Math.round(value * 1000) / 1000;
}

/**
 * Per-source success tracking for speculative predictions.
 * Sources earn a smoothed hit rate from stored prefetch results and later
 * cache hits. The weight is neutral (1.0) with no data and ranges from
 * 0.5 (repeated misses) to 1.5 (repeated hits).
 */
export class FeedbackStore {
  #sources = new Map();

  constructor({ maxSources = 32 } = {}) {
    this.maxSources = maxSources;
  }

  #entry(source) {
    if (typeof source !== 'string' || source.length === 0 || source.length > 64) return null;
    let entry = this.#sources.get(source);
    if (!entry) {
      if (this.#sources.size >= this.maxSources) return null;
      entry = { stored: 0, hits: 0 };
      this.#sources.set(source, entry);
    }
    return entry;
  }

  noteStore(source) {
    const entry = this.#entry(source);
    if (entry) entry.stored += 1;
  }

  noteHit(source) {
    const entry = this.#entry(source);
    if (entry) entry.hits += 1;
  }

  score(source) {
    const entry = this.#sources.get(source);
    if (!entry) return PRIOR_SCORE;
    return (entry.hits + 1) / (entry.stored + 2);
  }

  weight(source) {
    return 0.5 + this.score(source);
  }

  stats() {
    const out = {};
    for (const [source, entry] of this.#sources) {
      out[source] = {
        stored: entry.stored,
        hits: entry.hits,
        score: round3(this.score(source)),
        weight: round3(this.weight(source)),
      };
    }
    return out;
  }
}
