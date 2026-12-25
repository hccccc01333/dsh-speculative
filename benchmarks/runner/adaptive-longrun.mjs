import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AdaptiveController } from '../../src/learning/adaptive-controller.ts';
import { BudgetManager } from '../../src/learning/adaptive.ts';

const STEPS = 5000;
const CONTEXTS = ['short|path:0|git:0', 'short|path:1|git:0', 'medium|path:0|git:0', 'medium|path:0|git:1', 'medium|path:1|git:0', 'long|path:0|git:0', 'long|path:1|git:0', 'long|path:0|git:1'];
const PROBS = {
  'short|path:0|git:0': { A1: 0.20, A2: 0.25, A3: 0.30, A5: 0.22 },
  'short|path:1|git:0': { A1: 0.30, A2: 0.34, A3: 0.42, A5: 0.33 },
  'medium|path:0|git:0': { A1: 0.24, A2: 0.32, A3: 0.38, A5: 0.29 },
  'medium|path:0|git:1': { A1: 0.28, A2: 0.30, A3: 0.34, A5: 0.45 },
  'medium|path:1|git:0': { A1: 0.34, A2: 0.40, A3: 0.48, A5: 0.42 },
  'long|path:0|git:0': { A1: 0.22, A2: 0.34, A3: 0.45, A5: 0.30 },
  'long|path:1|git:0': { A1: 0.30, A2: 0.42, A3: 0.55, A5: 0.41 },
  'long|path:0|git:1': { A1: 0.26, A2: 0.32, A3: 0.36, A5: 0.52 },
};

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = mulberry32(20261225);
const draws = Array.from({ length: STEPS }, () => rng());
const contextAt = Array.from({ length: STEPS }, () => CONTEXTS[Math.floor(rng() * CONTEXTS.length)]);

const staticReward = { total: 0 };
for (let step = 0; step < STEPS; step += 1) {
  const context = contextAt[step];
  staticReward.total += draws[step] < PROBS[context].A1 ? 1 : 0;
}

const controller = new AdaptiveController({
  budget: new BudgetManager({ maxCalls: 100000, maxConcurrent: 4, maxDepth: 3, maxTokens: 1000000000, maxCost: 1000000 }),
  availableArms: ['A1', 'A2', 'A3', 'A5'],
  lowRewardThreshold: 0.25,
  failureWindow: 3,
  cooldownUses: 3,
});
const armCounts = { A0: 0, A1: 0, A2: 0, A3: 0, A4: 0, A5: 0 };
let adaptiveReward = 0;
let oracleExpected = 0;
for (let step = 0; step < STEPS; step += 1) {
  const context = contextAt[step];
  const probs = PROBS[context];
  oracleExpected += Math.max(...Object.values(probs));
  const selection = controller.begin('longrun', context);
  controller.finish('longrun', 0);
  if (!selection.allowed || selection.predictors.length === 0) {
    armCounts.A0 += 1;
    controller.recordOutcome('longrun', 0);
    continue;
  }
  armCounts[selection.arm] = (armCounts[selection.arm] ?? 0) + 1;
  const reward = draws[step] < probs[selection.arm] ? 1 : 0;
  adaptiveReward += reward;
  controller.recordOutcome('longrun', reward);
}

const report = {
  schemaVersion: 1,
  kind: 'adaptive-longrun-synthetic-evaluation',
  generatedAt: new Date().toISOString(),
  note: 'Synthetic paired reward simulation using the real AdaptiveController/UCB1/budget/downgrade code. It is NOT real user traffic or a live DSH/model evaluation.',
  steps: STEPS,
  contexts: CONTEXTS.length,
  seed: 20261225,
  results: {
    staticA1Reward: staticReward.total / STEPS,
    adaptiveReward: adaptiveReward / STEPS,
    liftOverStaticA1: (adaptiveReward - staticReward.total) / STEPS,
    oracleExpectedRewardPerStep: oracleExpected / STEPS,
    cumulativeRegretVsOracleExpected: oracleExpected - adaptiveReward,
    armCounts,
    controllerStats: controller.stats(),
    budgetUsage: new BudgetManager({ maxCalls: 100000 }).usage('longrun'),
  },
};
const here = path.dirname(fileURLToPath(import.meta.url));
const reportDir = path.resolve(here, '..', 'reports');
await mkdir(reportDir, { recursive: true });
const reportPath = path.join(reportDir, 'adaptive-longrun.json');
await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
console.log(JSON.stringify({ steps: STEPS, staticA1Reward: report.results.staticA1Reward, adaptiveReward: report.results.adaptiveReward, liftOverStaticA1: report.results.liftOverStaticA1, controllerStats: report.results.controllerStats, armCounts, reportPath }, null, 2));
