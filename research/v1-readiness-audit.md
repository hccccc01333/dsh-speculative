# V1.0 Readiness Audit — 2026-12-24

## Verdict

**V1.0 is NOT achieved.** The repository contains a substantially extended, locally tested prototype (127 passing tests, package `0.5.0-dev`), but the original implementation plan's V0.1–V0.9 milestones are not all complete and the §14 release gates have not been measured. The earlier local `v1.0.0` tag remains a prototype-scope milestone and is not acceptance against this plan.

This audit closes the 24-round autonomous goal window honestly. No benchmark, latency, success-rate or "zero defect" claim is made beyond what the listed local tests and earlier live POCs actually establish.

## Baseline and verification

- Repository: `D:\Projects\dsh-speculative`, branch `main`; latest code state is **0.5.0-dev** at commit `1baf219` (V0.4 and V0.5 exit checklists complete; 130 tests pass; V0.6 queued); release-gate NO-GO assessment remains in `research/v1-release-gate.md`.
- Version ladder policy: see `docs/VERSION_LADDER.md` — one plan milestone per minor version. Current `0.5.0-dev` is frozen as baseline; next candidate `0.5.0-dev` only after V0.4 exit checklist; 0.5+ queued, no bundling.
- Package: `@local/dsh-speculative@0.5.0-dev` (deliberately set from the misleading prototype `1.0.0` to the actual plan stage).
- Runtime used for live POCs: DSH `0.3.0-rc.5`, Electron Node `v24.22.3`, `desktop` profile.
- Local suite: `node --test "test/*.test.mjs"` → **127 tests / 127 passed / 0 failed** on Node `v24.19.0`.
- Plugin: installed local bundle `include:dsh-speculative`; last reload reported `changed:false, application:applied, warnings:[]`; live audit showed prefetch stored/hit events.
- Local environment limitation still recorded: `plugin_manager.install_bundle` for a fresh disposable bundle failed because `D:\deepseekharness\resources\runtime\primary-runtime\dependencies\pnpm\bin\pnpm.mjs` and its parent path are absent. Existing linked bundle reload works. Host TypeScript native type-stripping loading was proven (`src/package-version.ts`, later TS modules).

## Milestone status against the original plan

| Plan stage | Status | What exists | What is still missing |
|---|---|---|---|
| V0.0 Access validation | **Complete for V0.0 technical gates** | `research/dsh-interface-matrix.md`, `v0-source-review.md`, `upstream-manifest.yaml`, `license-audit.md`, `poc-report.md`, `v0-acceptance.md`; five live POCs; DSH `dsh-agent-spine-demo` confirmed absent; Host TS route proven | 7 upstream code/license items still pending; fresh bundle install blocked by missing pnpm runtime; remote/Worker/PTC paths unverified |
| V0.1 Real-time input/intent | **In progress / partial** | Typed 11+ event bus, `InteractionRevisionManager`, `rawPhase` passthrough, incremental rule/schema parser with required/missing slots from live `read`/`grep` schemas, tool/session/agent/model-stream/task-graph event mappings, tests | Cursor/IME composition events unavailable in public `InputState`; `workspace.changed` unwired; intent/constraint/authorization semantics still rule-level; no real keyboard/IME acceptance transcript |
| V0.2 Multi-strategy prediction | **Partial** | `Predictor` protocol/engine, Rule/History/NGram/Semantic/Trajectory predictors, hashed SQLite history, runtime draft invocation, formal outcome feedback; `files.search` candidates extract focused grep patterns (quoted/backticked terms, TODO/FIXME markers, keyword/suffix stripping); `SemanticPredictor` scores recent read paths by lexical overlap; engine `read` candidates with a new path schedule an extra prefetch pass, verified by `test/v04-e2e.test.mjs` | LLM predictor absent; calibrated fusion and broader engine-driven execution/cache integration not done; real quality evaluation missing |
| V0.3 Task graph/scheduling | **Partial** | `TaskGraph` state machine, shared task merge, diff with transitive invalidation, slot/risk/budget/authorization READY gate, `planTasksFromCandidates`, `PlanCoordinator`, per-session `PlanningRuntime` invoked from draft prediction path, stats | Tasks never execute through DSH tools; no scheduler integration; no real shared-task lifecycle evidence; graph completion not connected to formal tool outcomes |
| V0.4 Tool execution/cache | **Complete for 0.5.0-dev** | V0.4 exit checklist verified: shared scheduler foreground/preemption, read prefetch/formal reuse with provider FsVersion fallback, parallel read targets, git-log prefetch on scheduler + gitHead fast path, guarded auto grep execution/staging, **opt-in** (`searchReuseEnabled` default false) committed exact-pattern grep reuse via bounded 3000ms TTL cache with fail-closed extra args, auxiliary glob/files.list/git.status/diff/show auto execution staging `{kind:"tool.preview"}`, MCP explicit config registration only; `v04-e2e` read/grep/aux in-process + paired pilot git-log | Deferred beyond 0.4: workspace-versioned search invalidation, rich grep path/glob/include projection + result projection, formal reuse of auxiliary previews, automatic MCP candidates/reuse/real server integration, live UI/model transcript |
| V0.5 Transactions | **Complete for 0.5.0-dev** | `TransactionManager` lifecycle/staged metadata/latestCommittedForSession/committedAt; final-intent validation: state/revision/capability/authorization, negations incl. git.status/diff/show, read path/range, git.log limit, search pattern, preview capability+glob pattern, staged-kind coverage; same-revision submitting snapshots preserve staged tx; formal read/git directly consume committedResults with fsVersion-or-digest / HEAD+plan+limit revalidation and zero-native tests (`v04-e2e`, `committed-git.test.mjs`); simple grep committed reuse opt-in via `searchReuseEnabled`; `DshToolAdapter` enforces `SideEffectBoundary` WRITE_SIDE_EFFECT_BLOCKED; rollback table wired across all failure classes with stats.rollback and handleFailure cleanup; route-level real file/git submit→reuse transcripts; git/read/search eviction verified (8/8 B07). | V1.0 live desktop/model submit→reuse transcript not claimed (remains release gate); broader 300-scenario evidence/CI still pending. Package is 0.5.0-dev. |
| V0.6 Async predictive interaction | **Partial** | Streaming read argument prefetch; unified interaction bus now carries draft/tool/session/agent/model stream metadata/task-graph updates; model observer excludes chunk content | Independent read prefetch targets now execute in parallel under the shared scheduler and formal tools preempt background jobs; still no generic inference-time tool prediction beyond read arguments, no parallel tool classes beyond reads, no cross-turn prediction, no full inference scheduler evidence |
| V0.7 Advanced prediction | **Partial** | `TrajectoryPredictor` registered in runtime and fed by formal `tool.started`; depth ≤3 chain candidates (first executable/rest plan-only); recent tools passed to engine; lexical `SemanticPredictor` drives extra read prefetch | Parameter-dependency learning (PASTE), embedding/incremental retrieval (StreamRAG), resource prewarming (SpecBox), shared trajectory nodes and real evidence absent |
| V0.8 Adaptive/cost control | **Partial** | `speculativeUtility`, `BudgetManager`, UCB1 `ContextualBandit` and `AdaptiveController` now drive predictor subsets in the runtime; per-session call/concurrency/depth/time budgets; matched formal outcomes and zero-result feedback update arm rewards; low-reward streak downgrades to A1; budget refusal forces prediction-off cooldown; `stats.prediction.adaptive`. | Real token/cost accounting, LinUCB/equivalent, full A4 model-assisted arm and real long-run reward evaluation absent; budgets are fixed constants, not user-configurable |
| V0.9 Native UI/productization | **Partial** | Composer status (`prepared N`), Plugins dashboard with reuse/prefetch/feedback plus prediction/adaptive and planning/scheduler/transaction tables; SettingsPrototype preview JSON + Copy JSON; sanitized `settings`; bounded `DiagnosticsRecorder` event/error trace in diagnostics export/download; bounded recent scheduler job latency ring (`stats.scheduler.recent`, latest 8 shown in dashboard); tests | Live browser click/copy/download verification not done; cumulative time-series charts/time-saved aggregations absent (only recent-job ring); detailed per-task breakdown absent; real long-session diagnostics capture not evaluated; prototype settings not persisted |
| V1.0 Formal release | **Not achieved** | 300-scenario catalog; in-process paired pilot 90/300 (B01+B02+B03), 90/90 success, 0 extra native formal calls. After `gitHead` file-read fast path: B01 median speedup 23.52× (1.645 vs 38.694 ms), B02 1.386×, B03 1.492×; combined mean 13.69→1.19 ms, median 1.394→0.881 ms (1.873× / ~36.8%), P95 41.07→2.33 ms, prefetch-to-stored median 24.58 ms (excluded from formal metric); B02 P95 slightly worse. Separate B07 cancellation protocol pilot (`benchmarks/runner/cancellation.mjs`) ran 20 traces: 20/20 abort observed; for 8 eligible prefetch traces (4 read + 4 git) prefetch was awaited: 4/4 read entries and 4/4 git entries stored and **8/8 evicted** (cacheDropObserved 8/20 overall), other 12 had no stored prefetch. Not latency pairs. **V1.0 still not achieved**: 190 scenarios unexecuted (90 paired + 20 cancellation protocol = 110/300 touched), live/end-to-end DSH evidence including prefetch wait, confidence intervals, real cost and release validation missing (`docs/PAIRED_PILOT.md`). | Full 300 live DSH/model paired experiments, confidence intervals, extra cost, §14 end-to-end threshold evidence and public release/compatibility validation missing |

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
- The 127 tests are local Windows Node tests, not cross-platform hosted CI results.
- The earlier `v1.0.0` tag is retained only as a historical prototype milestone.
