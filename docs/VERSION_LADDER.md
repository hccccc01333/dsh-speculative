# Version Ladder — one plan milestone per version

Policy adopted 2026-12-24 after operator feedback: iterate one version at a time (`0.1 → … → 0.9 → 1.0`), never bundle multiple plan milestones into one bump.

## Current version

- `package.json` is **`0.8.0-dev`** (unreleased).
- **0.8.0-dev was earned** by completing the V0.8 exit checklist below on top of `0.8.0-dev`.
- Earlier `0.1.0-dev`…`0.8.0-dev` are prior development baselines (V0.4–V0.7 earned under ladder policy; no dev tags/releases).
- **Freeze for next step:** `0.8.0-dev` contains V0.8 completion + prerequisite fixes. Work on **0.9.0-dev** starts next; do not add V0.9+ work to 0.8.0-dev.

## Rules

1. One minor version = one plan phase plus prerequisite fixes only.
2. No bump before exit criteria pass; dev versions are never V1.0/final releases.
3. No bundling ahead.
4. Every bump updates package.json, CHANGELOG, README, ROADMAP, version docs/tests, VERSION_LADDER, readiness audit, release gate status.
5. Open-source/README restyle happens only after feature completion and operator approval.

## Ladder

| Version | Plan phase | Scope | Status |
|---|---|---|---|
| 0.1.0-dev–0.3.0-dev | V0.1–V0.3 | Interaction events, prediction/planning/execution foundations | Historical baselines |
| 0.4.0-dev | V0.4 tool execution/cache | Shared scheduler/registry/adapter, read/git/grep/aux execution and caches | EARNED |
| 0.5.0-dev | V0.5 dynamic correction/transactions | Equivalence gates, direct committedResults, full rollback/boundary, route-level transcripts | EARNED |
| 0.6.0-dev | V0.6 asynchronous predictive interaction | Generic streamed read-only previews, background execution, formal preview hits, cross-turn trajectory, scheduling evidence | EARNED |
| 0.8.0-dev | V0.7 advanced prediction | Trajectory argument memory/derived dependencies, shared name-only fallback, concept-expanded semantic predictor, budgeted SpecBox prewarming | EARNED |
| **0.8.0-dev** | **V0.8 adaptive/cost** | **Only V0.8:** real token/cost accounting from provided usage + configurable prices, hard token/cost budgets, full A0–A5 strategy semantics incl. injectable model-assisted A4, justified UCB1 alternative, paired long-run synthetic reward evaluation | **CURRENT — EARNED; 138 tests pass** |
| **0.9.0-dev** | **V0.9 UI/productization** | **Only V0.9:** live browser verified settings/copy/download, cumulative performance charts/time-saved, per-task breakdown, real-session diagnostics capture, persisted settings | **NEXT — not started; no V1.0 release bundling** |
| 1.0.0 | Final release | All V0.1–V0.9 complete; 300 live DSH+model paired experiments, §14 gates, confidence intervals, real cost, hosted CI, README restyle + public open source | Not achieved; NO-GO |

## 0.8.0-dev exit checklist — completed

- [x] **Real token/cost accounting:** `src/learning/cost-accounting.ts` `usageFromFrame` extracts only genuinely provided numeric usage (`usage` or `outcome.usage`, input/prompt/output/completion/total variants); absent/invalid usage yields null and is never estimated. `CostAccountant` records per-session modelCalls/inputTokens/outputTokens/totalTokens/costUsd/predictionCalls/predictionTokens/speculationJobs/speculationElapsedMs, computes USD cost using configurable per-million input/output prices (`tokenInputPricePerMillion`/`tokenOutputPricePerMillion`, defaults 0), bounded sessions, aggregate snapshot, clearSession/clear. Index listens to stream end frames, records provided usage, and charges it via `adaptive.noteUsage`; `stats.cost` exposes aggregate and prices. `test/cost-accounting.test.mjs`.
- [x] **Hard token/cost budget + auto-off:** BudgetManager already supports tokens/cost limits; index AdaptiveController budget now also uses `maxTokens` (config maxSessionTokens default 500000) and `maxCost` (maxSessionCostUsd default 5). `AdaptiveController.noteUsage({tokens,cost})` atomically consumes actual usage; exceeding either budget increments budgetRejected and forces prediction-off cooldown. Test: 120 tokens vs maxTokens 50 → rejected, next prediction makes no provider call.
- [x] **Full A0–A5 semantics incl. model-assisted A4:** STRATEGY_ARMS A4 now selects `rule/history/semantic/trajectory/model`; enabled only when controller `availableArms` includes A4 and runtime receives a `ModelPredictor`. `ModelPredictor` (`src/prediction/model-predictor.ts`) accepts an explicitly injected local provider returning candidates + actual usage; filters read-only safe tool names/plain args, confidence clamp, abort/provider-error → [], token usage recorded from response (never invented), stats enabled/calls/errors/tokens. No network/model provider is bundled; default plugin controller leaves A4 unavailable (honest). Tests exercise A4 selection, usage callback, token over-budget off. A0 forced off, A1 conservative, A2 sequence, A3 semantic, A5 trajectory remain.
- [x] **UCB1 justified alternative:** `ContextualBandit` remains context-bucketed UCB1, documented as the lightweight justified alternative to LinUCB (no linear algebra dependency; deterministic exploration/exploitation, bounded contexts, normalized rewards). LinUCB itself not implemented; no claim of superiority over LinUCB beyond the synthetic evaluation.
- [x] **Long-run reward evaluation:** `benchmarks/runner/adaptive-longrun.mjs` runs 5000 paired synthetic steps with the real AdaptiveController/UCB1/budget/downgrade code across 8 context buckets, shared seeded reward draws; report `benchmarks/reports/adaptive-longrun.json`: static A1 reward 0.2662, adaptive 0.3394, lift +0.0732; controller selections 2966, downgrades 2712, budgetRejected 0; arm counts A1 2039/A2 770/A3 1145/A5 1046/A0 0 (A4 unavailable in default controller). Explicitly synthetic, NOT real user traffic/live DSH/model evaluation.
- [x] **Tests/docs/version:** full suite **138/138 pass** (`test/cost-accounting.test.mjs` adds 2 tests; wiring stream listeners invoke all handlers for new cost observer). README config table now 31 keys with token prices/max budgets; README/CHANGELOG/ROADMAP/audit/release gate updated; version bumped **0.8.0-dev → 0.8.0-dev** only after checks. V1.0 remains NO-GO/unreleased; live token streams without usage fields still cannot be accounted (never fabricated).

## Next: 0.9.0-dev only

Start from the 0.8.0-dev baseline. Do not add V1.0 release work or claim release. V0.9 scope: live browser verified settings/copy/download, cumulative performance charts/time-saved metrics, per-task detail breakdown, real-session diagnostics capture, persisted settings flow; bump only when its exit checklist passes. Live model/desktop evidence, 300-scenario full experiments and public release remain V1.0 gates.
