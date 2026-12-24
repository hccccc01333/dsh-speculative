# V1.0 Readiness Audit — 2026-12-24

## Verdict

**V1.0 is NOT achieved.** The repository contains a substantially extended, locally tested prototype (125 passing tests, package `0.1.0-dev`), but the original implementation plan's V0.1–V0.9 milestones are not all complete and the §14 release gates have not been measured. The earlier local `v1.0.0` tag remains a prototype-scope milestone and is not acceptance against this plan.

This audit closes the 24-round autonomous goal window honestly. No benchmark, latency, success-rate or "zero defect" claim is made beyond what the listed local tests and earlier live POCs actually establish.

## Baseline and verification

- Repository: `D:\Projects\dsh-speculative`, branch `main`; latest code state includes paired size-sweep commit `78f4c15`.
- Package: `@local/dsh-speculative@0.1.0-dev` (deliberately set from the misleading prototype `1.0.0` to the actual plan stage).
- Runtime used for live POCs: DSH `0.3.0-rc.5`, Electron Node `v24.22.3`, `desktop` profile.
- Local suite: `node --test "test/*.test.mjs"` → **125 tests / 125 passed / 0 failed** on Node `v24.19.0`.
- Plugin: installed local bundle `include:dsh-speculative`; last reload reported `changed:false, application:applied, warnings:[]`; live audit showed prefetch stored/hit events.
- Local environment limitation still recorded: `plugin_manager.install_bundle` for a fresh disposable bundle failed because `D:\deepseekharness\resources\runtime\primary-runtime\dependencies\pnpm\bin\pnpm.mjs` and its parent path are absent. Existing linked bundle reload works. Host TypeScript native type-stripping loading was proven (`src/package-version.ts`, later TS modules).

## Milestone status against the original plan

| Plan stage | Status | What exists | What is still missing |
|---|---|---|---|
| V0.0 Access validation | **Complete for V0.0 technical gates** | `research/dsh-interface-matrix.md`, `v0-source-review.md`, `upstream-manifest.yaml`, `license-audit.md`, `poc-report.md`, `v0-acceptance.md`; five live POCs; DSH `dsh-agent-spine-demo` confirmed absent; Host TS route proven | 7 upstream code/license items still pending; fresh bundle install blocked by missing pnpm runtime; remote/Worker/PTC paths unverified |
| V0.1 Real-time input/intent | **In progress / partial** | Typed 11+ event bus, `InteractionRevisionManager`, `rawPhase` passthrough, incremental rule/schema parser with required/missing slots from live `read`/`grep` schemas, tool/session/agent/model-stream/task-graph event mappings, tests | Cursor/IME composition events unavailable in public `InputState`; `workspace.changed` unwired; intent/constraint/authorization semantics still rule-level; no real keyboard/IME acceptance transcript |
| V0.2 Multi-strategy prediction | **Partial** | `Predictor` protocol/engine, Rule/History/NGram/Semantic/Trajectory predictors, hashed SQLite history, runtime draft invocation, formal outcome feedback; `SemanticPredictor` scores recent read paths by lexical overlap; engine `read` candidates with a new path schedule an extra prefetch pass, verified by `test/v04-e2e.test.mjs` | LLM predictor absent; calibrated fusion and broader engine-driven execution/cache integration not done; real quality evaluation missing |
| V0.3 Task graph/scheduling | **Partial** | `TaskGraph` state machine, shared task merge, diff with transitive invalidation, slot/risk/budget/authorization READY gate, `planTasksFromCandidates`, `PlanCoordinator`, per-session `PlanningRuntime` invoked from draft prediction path, stats | Tasks never execute through DSH tools; no scheduler integration; no real shared-task lifecycle evidence; graph completion not connected to formal tool outcomes |
| V0.4 Tool execution/cache | **Partial** | Shared `AsyncScheduler`: formal non-speculative `tools/execute` calls queue at foreground priority via `tool-scheduler.ts` and cooperatively preempt background read prefetch; adapter preserves the speculation `AsyncLocalStorage` store across queueing; adapter executes `read` and `grep` under the registry; in-process plugin demo `test/v04-e2e.test.mjs` proves unsent draft → scheduled prefetch → formal read reuse with zero additional native reads; `read` + whitelisted git log caching with path/version/HEAD guards | Git-log prefetch now runs on the shared background scheduler with its own narrow predicate; independent read prefetch targets run in parallel under the shared concurrency cap. Still missing: grep/glob automatic prefetch/planning; files.list/git status/diff/show/MCP execution; live UI/model transcript → prefetch → formal Agent reuse); full cache-key field coverage missing |
| V0.5 Transactions | **Partial** | `TransactionManager` staged results, revision supersession, validation/commit/abort, session cleanup, `registerTasks`, `openForSession`; draft lifecycle wiring; prefetch `onStored` stages canonical read values; abort/supersede drops prefetched reuse entries; final-intent gate extended with authorization, keyword-negation conflicts, staged read path/object matching and requested range containment; rollback table (10 failures) and `SideEffectBoundary` added; prefetch scheduler preemption classified as cancelled | Exact equivalence for non-read parameters/permissions/dependencies not implemented; `committedResults` not consumed by formal path (reuse still comes from ReuseStore); keyword negation heuristics are limited; no real submit→reuse transcript |
| V0.6 Async predictive interaction | **Partial** | Streaming read argument prefetch; unified interaction bus now carries draft/tool/session/agent/model stream metadata/task-graph updates; model observer excludes chunk content | Independent read prefetch targets now execute in parallel under the shared scheduler and formal tools preempt background jobs; still no generic inference-time tool prediction beyond read arguments, no parallel tool classes beyond reads, no cross-turn prediction, no full inference scheduler evidence |
| V0.7 Advanced prediction | **Partial** | `TrajectoryPredictor` registered in runtime and fed by formal `tool.started`; depth ≤3 chain candidates (first executable/rest plan-only); recent tools passed to engine; lexical `SemanticPredictor` drives extra read prefetch | Parameter-dependency learning (PASTE), embedding/incremental retrieval (StreamRAG), resource prewarming (SpecBox), shared trajectory nodes and real evidence absent |
| V0.8 Adaptive/cost control | **Partial** | `speculativeUtility`, `BudgetManager`, UCB1 `ContextualBandit` and `AdaptiveController` now drive predictor subsets in the runtime; per-session call/concurrency/depth/time budgets; matched formal outcomes and zero-result feedback update arm rewards; low-reward streak downgrades to A1; budget refusal forces prediction-off cooldown; `stats.prediction.adaptive`. | Real token/cost accounting, LinUCB/equivalent, full A4 model-assisted arm and real long-run reward evaluation absent; budgets are fixed constants, not user-configurable |
| V0.9 Native UI/productization | **Partial** | Composer status (`prepared N`), Plugins dashboard with reuse/prefetch/feedback plus prediction/adaptive and planning/scheduler/transaction aggregate tables; SettingsPrototype component (mode/concurrency/network/extra-model/local-learning preview JSON + Copy JSON) with sanitized `settings` in stats; redacted diagnostics endpoint + download link; tests | Live browser click/copy verification not done; historical performance charts/cumulative time-saved metrics absent; detailed per-task prepared/running breakdown absent; diagnostics export from real session not verified; prototype settings not persisted to real configuration |
| V1.0 Formal release | **Not achieved** | 300-scenario catalog exists; in-process paired pilot (`benchmarks/runner/paired.mjs`, B02+B03=60) 60/60 success, 0 extra native formal reads. On 3000-line fixtures with fixture provider FsVersion: formal-call median 0.862 ms vs baseline 1.249 ms (speedup 1.47× / ~32.7% median reduction) — numerically above median target on this fixture only — but mean slower (1.493 vs 1.302 ms), P95 5.65 vs 1.94 ms, prefetch median 20.83 ms. On 180-line fixtures formal median was slower. **§14 overall gates not met**; live DSH/model 300-scenario experiments, confidence intervals, extra cost and public release still missing (`docs/PAIRED_PILOT.md`). | Full 300 live DSH/model paired experiments, confidence intervals, §14 threshold evidence, public release/compatibility validation missing; pilot is in-process and excludes prefetch wait from formal-call metric; 240 scenarios not executed |

## §14 V1.0 gate audit

| Suggested gate | Evidence status |
|---|---|
| Suitable-case median latency reduction ≥20% | **Not measured** — no paired baseline/speculative runs. |
| Overall latency no significant degradation | **Not measured**. |
| Prediction effectiveness ≥80% | **Not measured** — synthetic policy simulation is not real prediction-effectiveness data. |
| Default extra model calls = 0 | Current code has no LLM predictor/extra model call; structurally likely, but not audited across all 300 scenarios. |
| Unauthorized external side-effect = 0 | Read-only registry/adapter and speculation guard tests exist; no full §14 audit. |
| Unauthorized upload = 0 | Plugin code contains no telemetry/upload path observed; not independently audited across all paths/dependencies. |
| Stale cache reuse = 0 | Version/stat guards, prefetch-race tests and abort-driven `dropPrefetched` exist; tiny TOCTOU windows and no full measurement mean absolute zero is not claimed. |
| Formal task success non-inferior | **Not measured** — no paired task-success experiment. |
| Plugin-disable compatibility | POC-05 live disable/native-read/re-enable passed; broader compatibility matrix not run. |
| Known severe security defects = 0 | No comprehensive independent audit of the expanded code (transactions, adapter, scheduler, diagnostics); not claimed. |

## Honest remaining work (priority order)

1. **V0.5 completion**: read path/range/authorization/keyword-negation checks and rollback table now exist; still implement exact equivalence for non-read parameters, permission/version/dependency relations, consuming `committedResults` in the formal path, and comprehensive side-effect isolation for future write-capable tools.
2. **V0.4 integration**: foreground/formal scheduling + preemption and in-process end-to-end demo are now in place; still wire grep/glob/git status/diff/show and explicitly registered MCP into the automatic read-only execution path, unify git-log prefetch onto the shared scheduler, and record a live UI/model end-to-end transcript.
3. **V0.2/V0.7 integration**: register `TrajectoryPredictor` and optional Semantic predictor; use engine candidates in prefetch/planning; calibrate fusion; connect accepted outcomes to history across real tasks.
4. **V0.6/V0.8 wiring**: async scheduling/preemption/cross-turn behavior; bandit selects predictor modes from real context/reward; budget accounting and automatic downgrade.
5. **V0.9 UI**: interactive settings prototype with copyable JSON, performance history/charts, detailed task breakdown, real diagnostics export verification.
6. **§14 benchmark execution**: build paired baseline/speculative runner for the 300-scenario catalog, collect real metrics with confidence intervals, fix failures, rerun until thresholds hold or document noncompliance.
7. **Release engineering**: repair/sidestep missing pnpm runtime for fresh installation testing; hosted Ubuntu/Windows CI; compatibility matrix; public remote/release only after gates.

## Non-claims

- This repository does **not** currently satisfy V1.0 of the user's original implementation plan.
- The 300-scenario catalog is a fixture library, not measurement evidence.
- The 125 tests are local Windows Node tests, not cross-platform hosted CI results.
- The earlier `v1.0.0` tag is retained only as a historical prototype milestone.
