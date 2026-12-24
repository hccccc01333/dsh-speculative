#!/usr/bin/env node

import os from 'node:os';
import process from 'node:process';
import { FeedbackStore } from '../src/feedback.js';

const SEED = 20261224;
const DEFAULT_ROUNDS = 4000;
const BUDGET = 2;
const VALUE_PER_HIT = 1;
const COST_PER_ATTEMPT = 0.15;
const STATIC_THRESHOLD = 0.35;
const SESSION = 'policy-simulation';

const CANDIDATES = [
  { source: 'history', confidence: 0.72, useful: 0.1 },
  { source: 'stream', confidence: 0.6, useful: 0.8 },
  { source: 'rule', confidence: 0.55, useful: 0.6 },
  { source: 'sequence', confidence: 0.5, useful: 0.75 },
];

function mulberry32(seed) {
  let state = seed;
  return function next() {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function emptySourceStats() {
  const out = {};
  for (const candidate of CANDIDATES) out[candidate.source] = { selected: 0, hits: 0 };
  return out;
}

function selectStatic(candidates) {
  return candidates
    .filter((candidate) => candidate.confidence >= STATIC_THRESHOLD)
    .sort((a, b) => b.confidence - a.confidence)
    .slice(0, BUDGET);
}

function selectAdaptive(candidates, feedback) {
  const threshold = feedback.threshold(SESSION);
  return candidates
    .map((candidate) => ({
      ...candidate,
      weight: candidate.confidence * feedback.weight(candidate.source, SESSION),
    }))
    .filter((candidate) => candidate.weight >= threshold)
    .sort((a, b) => b.weight - a.weight)
    .slice(0, BUDGET);
}

function run(strategy, rounds) {
  const random = mulberry32(SEED);
  const feedback = new FeedbackStore();
  const sourceStats = emptySourceStats();
  let attempts = 0;
  let hits = 0;
  for (let round = 0; round < rounds; round += 1) {
    const candidates = CANDIDATES.map((candidate) => ({
      ...candidate,
      used: random() < candidate.useful,
    }));
    const selected = strategy === 'static' ? selectStatic(candidates) : selectAdaptive(candidates, feedback);
    for (const candidate of selected) {
      attempts += 1;
      sourceStats[candidate.source].selected += 1;
      if (candidate.used) {
        hits += 1;
        sourceStats[candidate.source].hits += 1;
      }
      if (strategy === 'adaptive') {
        feedback.noteStore(candidate.source, SESSION);
        if (candidate.used) feedback.noteHit(candidate.source, SESSION);
      }
    }
  }
  const result = {
    attempts,
    hits,
    precision: attempts === 0 ? 0 : Math.round((hits / attempts) * 1000) / 1000,
    utility: Math.round((hits * VALUE_PER_HIT - attempts * COST_PER_ATTEMPT) * 1000) / 1000,
    attemptsPerRound: Math.round((attempts / rounds) * 1000) / 1000,
    hitsPerRound: Math.round((hits / rounds) * 1000) / 1000,
    selectedBySource: sourceStats,
  };
  if (strategy === 'adaptive') {
    result.finalThreshold = feedback.threshold(SESSION);
    result.finalFeedback = feedback.stats();
  }
  return result;
}

const quick = process.argv.includes('--quick');
const rounds = quick ? 1000 : DEFAULT_ROUNDS;
const report = {
  schemaVersion: 1,
  timestamp: new Date().toISOString(),
  environment: {
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    osRelease: os.release(),
    cpuModel: os.cpus()[0]?.model ?? 'unknown',
  },
  simulation: {
    seed: SEED,
    rounds,
    budgetPerRound: BUDGET,
    valuePerHit: VALUE_PER_HIT,
    costPerAttempt: COST_PER_ATTEMPT,
    staticThreshold: STATIC_THRESHOLD,
    candidates: CANDIDATES,
    note: 'Deterministic synthetic Bernoulli stream evaluated against the real FeedbackStore; not a DSH measurement or a real-user performance claim.',
  },
  results: {
    static: run('static', rounds),
    adaptive: run('adaptive', rounds),
  },
};

process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
