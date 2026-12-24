# Roadmap

**Version ladder policy (2026-12-24):** one plan milestone per minor version, no bundling. Current **0.4.0-dev** completed the V0.4 exit checklist; next is **0.5.0-dev** only. See [`docs/VERSION_LADDER.md`](VERSION_LADDER.md).
 — DSH Speculative V0.0–V1.0

This roadmap follows the user's original implementation plan. It is a progress record against that plan, not a claim that a smaller prototype scope can substitute for plan acceptance. Earlier prototype work is reused as a baseline; the package development version is `0.4.0-dev`.

**The earlier local `v1.0.0` tag was a prototype-scope milestone, not acceptance against this plan's V1.0 gates.** In particular, the 49 plan tasks, 300-scenario benchmark library, paired measurements, transactions, contextual bandit, trajectory/prewarm features, full native UI controls, and public release items were not completed when that tag was created.

## Status summary

| Plan stage | Theme | Actual status | Evidence / gap |
|---|---|---|---|
| V0.0 | Access validation | **Complete (technical gates)** | `research/v0-acceptance.md`, interface matrix, upstream manifest/license audit, five POCs. Conditions/caveats: missing `dsh-agent-spine-demo`, no cursor/IME public fields, fresh-install pnpm path missing in this environment |
| V0.1 | Real-time input and incremental intent | **In progress** | Existing draft probe/DraftStore; new Host TS `InteractionEventBus`, `EventEnvelope`, `RevisionManager`, incremental intent parser, `rawPhase` passthrough for `draft.submitted`, `tool.started/finished` observer, and `session.changed`/`agent.started`/`agent.finished` lifecycle mappings with tests. Not complete: cursor/IME composition, `workspace.changed`, deeper intent/authorization parsing and real keyboard/IME acceptance |
| V0.2 | Multi-strategy prediction | **Partial** | Host TS `Predictor` protocol/engine, Rule/History/NGram/Semantic/Trajectory predictors, hashed SQLite history, runtime invocation, formal tool outcome feedback; focused search-pattern extraction for files.search→grep candidates (quoted/backticked terms, TODO/FIXME markers, keyword/suffix stripping); SemanticPredictor recalls recent paths and engine `read` candidates now drive an additional prefetch pass (verified in `v04-e2e`). Missing: LLM predictor, calibrated fusion, broader engine-driven execution/cache integration, real quality evaluation |
| V0.3 | Multi-branch incremental task graph | **Partial** | Existing data-only intent graph plus Host TS `TaskGraph`, `PlanCoordinator` and per-session `PlanningRuntime`: task states, shared-node merge, diff/transitive invalidation, readiness gate, candidate→task mapping, revision prepare/complete/cancel progression; runtime is invoked from the draft prediction path and stats exposed. Not yet executing tasks or integrated with DSH scheduler/concurrency enforcement |
| V0.4 | Speculative tool execution and cache | **Complete for 0.4.0-dev** | Shared scheduler foreground/preemption; registry+adapter preserving speculation ALS; parallel independent read prefetch; git-log prefetch on shared scheduler + gitHead file-read fast path; auto guarded grep execution + staging; opt-in (default false) committed exact-pattern grep reuse via bounded 3000ms TTL `searchReuse` cache with hashed-target audit and fail-closed extra args; auxiliary `glob`, `files.list`, `git.status`, `git.diff`, `git.show` candidates auto-execute through narrow allows predicates and stage `{kind:"tool.preview"}` previews; MCP explicit config registration only. `test/v04-e2e.test.mjs` covers read/grep/auxiliary flows in-process; paired pilot/runner covers git-log. Deferred beyond 0.4: workspace-versioned invalidation and rich grep projection; formal reuse of auxiliary previews; real MCP auto surface/server integration; live UI/model transcript. |
| V0.5 | Dynamic correction and speculative transactions | **In progress (0.5.0-dev not bumped yet)** | `TransactionManager` lifecycle, staged read and git-log prefetch results (optional metadata), abort cache eviction; `validateFinalIntent` checks state/revisions, capability set, authorization, keyword negations, staged path/object equivalence, staged-kind coverage (`missing-read-capability`/`missing-git-log-capability`), read range containment, git.log limit containment (`range-mismatch:git-log-limit`) and optional staged search pattern equivalence (`stagedSearches` populated by automatic grep staging; committed simple grep results now consumed via short-lived `searchReuse` cache; workspace-versioned search invalidation and glob staging still missing); rollback table + `SideEffectBoundary` now enforced in `DshToolAdapter`; staged previews for glob/files.list/git.status/diff/show validated against final capability/pattern and negations extended; rollback helper covers user-changed-intent/draft-cancelled/stale-revision/final-intent-mismatch; tests. Read/git/search formal paths now consume committedResults directly with version/HEAD revalidation and zero-native-hit tests (`v04-e2e` read, `committed-git.test.mjs` git). Still missing: timeout/file-modified/permission-revoked/plugin-error/prediction-wrong/session-switched rollback wiring and live/external submit→reuse transcript. Still missing: production search/MCP staging, exact equivalence for other non-read parameters/permissions/dependencies, consuming `committedResults` in formal Agent path, full write side-effect isolation |
| V0.6 | Asynchronous predictive interaction | **Partial** | Unified bus carries draft/tool/session/agent/model-stream/task-graph metadata; streaming read prefetch/N-gram; independent read prefetch targets execute in parallel under shared scheduler; formal tools preempt background speculation. Still missing: generic inference-time tool prediction beyond read args, parallel tool types beyond reads, cross-turn prediction and broader scheduling evidence |
| V0.7 | Advanced prediction | **Partial** | `TrajectoryPredictor` registered in runtime and fed by formal tool starts; depth ≤3 chain candidates, first step executable/rest plan-only, recent tools passed to engine; Semantic lexical predictor recalls recent paths and drives extra prefetch. Still missing: parameter-dependency patterns (PASTE), embedding/StreamRAG retrieval, resource prewarming (SpecBox), shared trajectory nodes and real evidence |
| V0.8 | Adaptive prediction and cost control | **Partial** | `speculativeUtility`, `BudgetManager`, UCB1 `ContextualBandit` and `AdaptiveController` now drive prediction predictor subsets in the runtime; per-session call/concurrency/depth/time budgets; matched formal outcomes and zero-result feedback update arm rewards; consecutive low rewards downgrade to A1, budget refusal forces prediction-off cooldown; `stats.prediction.adaptive`. Still missing: real token/cost accounting, LinUCB, full A4 model-assisted arm, real long-run quality evaluation |
| V0.9 | Native UI and productization | **Partial** | Composer status (`prepared N`), Plugins dashboard with reuse/prefetch/feedback plus prediction/adaptive and planning/scheduler/transaction tables; SettingsPrototype preview JSON + Copy JSON; sanitized `settings`; redacted diagnostics endpoint/download link includes bounded DiagnosticsRecorder event/error trace; dashboard shows recent scheduler jobs table from bounded `stats.scheduler.recent` history; tests | Live browser click/copy/download verification not done; cumulative time-series charts/time-saved aggregations absent (only recent-job ring); detailed per-task breakdown absent; real long-session diagnostics capture not evaluated; prototype settings not persisted |
| V1.0 | Formal release | **Not achieved / NO-GO** | Formal release-gate assessment in `research/v1-release-gate.md`: 127 local tests pass; 90/300 paired pilot 90/90 success, formal-only median speedup 1.799×, but cold no-overlap median ΔT −22.40 ms and coldNoOverlapSuccess **0/90**; B07 20/20 abort + 8/8 stored prefetches evicted; 110/300 touched, 190 not executed. All V0.1–V0.9 rows remain partial; no live DSH+model E2E, real token/cost accounting, hosted CI or release validation. Package stays `0.4.0-dev`; historical `v1.0.0` is prototype only. | Full 300 live DSH/model paired experiments, confidence intervals, extra cost, §14 end-to-end threshold evidence, remaining V0.4–V0.9 gaps and public release/compatibility validation missing |

## V0.0 — Access validation (complete)

Delivered artifacts:

- `research/dsh-interface-matrix.md` and `research/v0-source-review.md`: DSH 0.3.0-rc.5 source-verified contracts for tools, agent/agent-loop, session persistence, Composer/Slots, workingDirectory, fs, connection, MCP packages; `dsh-agent-spine-demo` absent.
- `research/upstream-manifest.yaml` and `research/license-audit.md`: UP-001..UP-015; identities 15/15 verified, overall 8 verified / 7 pending; no upstream code imported.
- `research/poc-report.md`: POC-01..05 real-environment evidence and limits.
- `research/v0-engineering-decision.md`: Host TypeScript via Node/Electron 24 native type stripping accepted; first production module `src/package-version.ts` loaded by real DSH; browser Client remains JavaScript until a build path exists.
- `research/v0-task-tracking.yaml`, `research/implementation-mapping.md`, `research/v0-acceptance.md`.

Open environment/contract issues are tracked in `research/v0-acceptance.md`; they do not mark later stages complete.

## V0.1 — Real-time input and incremental intent (in progress)

Current slice:

- `src/interaction/events.ts`: typed 11-event protocol and `EventEnvelope`, bounded memory-only bus.
- `src/interaction/revision-manager.ts`: stale-revision ignore, per-session state, `draft.changed`, `draft.cancelled` on cleared plain text, optional `draft.submitted` for a supplied raw phase, eviction/disposal cleanup.
- `src/interaction/intent-parser.ts`: rule/schema incremental parsing of goal, object, candidate tools, arguments, required/missing slots (optionally fed by live `read`/`grep` tool schema `required` arrays), constraints, negations, authorization state, confidence, signals.
- `src/interaction/tool-observer.ts`: formal non-speculative tool calls emit `tool.started`/`tool.finished`; speculative calls are skipped; result unaffected.
- `src/interaction/lifecycle-observer.ts`: `session/created|disposed` → `session.changed`; `agent/status` running/idle → `agent.started`/`agent.finished` with duplicate suppression.
- `client.js` / `src/draft-store.js`: raw `InputState.phase` is carried as `rawPhase` in memory; `draft.submitted` now has a real payload path when the raw phase is `submitting`/`sending`.
- `index.js`: draft `onSnapshot` feeds the revision manager; tool observer registered on `tools/execute`; stats exposes aggregate `interaction: { sessions, events }`; disposal clears session interaction state.
- `test/interaction.test.mjs` and wiring assertions cover these mechanics.

Still required for V0.1 acceptance:

- Real DSH input creates versioned intent events on edit, deletion, cancellation, submission with official hooks; cursor and IME composition are still not published by `InputState`. `draft.submitted` payload path is wired and unit-tested; a live keyboard/IME acceptance run remains to be recorded.
- `workspace.changed` still needs an official hook; `tool.started/finished`, `session.changed`, and `agent.started/finished` are wired and tested.
- Deepen incremental intent parsing (schema-derived required slots, negation constraints, authorization states) and verify real keyboard/IME scenarios where possible.

## V0.2–V0.8 (remaining work)

The detailed gaps for V0.2 through V0.8 are recorded in `research/implementation-mapping.md`. In summary:

- V0.2 now has the unified async `Predictor` interface, engine, Rule/History/N-gram/Semantic/Trajectory predictors, hashed SQLite history, runtime composition, formal-tool feedback and engine-driven extra read prefetch (see `src/prediction/`). It still needs LLM prediction (off by default), confidence calibration, broader engine-driven execution/cache integration, and real quality evaluation.
- V0.3 now has `TaskGraph` + `PlanCoordinator` + per-session `PlanningRuntime` (`src/planning/`), invoked from the draft prediction path: state machine, shared-task merge, diff/transitive invalidation, READY checks, candidate→task mapping and prepare/complete/cancel progression. It still needs task execution through DSH tools, scheduler concurrency/priority enforcement and real lifecycle evidence.
- V0.4 now has a shared foreground/background scheduler, formal priority/preemption, speculation-context preservation, adapter read/grep, git-log prefetch on the shared scheduler, parallel independent read prefetch, and an in-process end-to-end plugin demo (see `src/execution/`, `test/v04-e2e.test.mjs`). It still needs grep/glob and other read-only/MCP tools wired into automatic prefetch/planning and a live UI/model end-to-end transcript.
- V0.5 now has `TransactionManager` lifecycle, staged read prefetch results, abort cache eviction, an equivalence gate (revision/capability/authorization/negation/path/read-range) and a rollback table/write boundary foundation (`src/verification/`). It still needs exact equivalence for non-read parameters, permissions/dependencies, `committedResults` consumption by the formal path, and full side-effect isolation for any future write-capable tool.
- V0.6 now has a unified interaction event bus carrying draft/tool/session/agent/model-stream/task-graph metadata (`src/interaction/`). It still needs inference-time tool prediction beyond read arguments, independent parallel tools, interactive preemption priority, cross-turn prediction and real evidence.
- V0.7 now has a runtime-registered `TrajectoryPredictor`, formal-tool feeding and a lexical SemanticPredictor driving extra read prefetch. It still needs parameter-dependency pattern learning, real embedding/incremental retrieval, budgeted resource prewarming, shared trajectory nodes and real evidence.
- V0.8 now has utility formula, hard-budget manager, context-bucketed UCB1 bandit and an AdaptiveController wired into prediction-runtime strategy selection/reward updates/downgrade. It still needs real token/cost accounting, LinUCB or equivalent, full A4 model-assisted strategy and real-world evaluation.

## V0.9 — Native UI and productization (partial)

Current prototype has a compact composer status and a read-only Plugins dashboard tab over aggregate stats. It lacks the planned task-detail breakdown with prepared/running rows and timings, the settings panel (conservative/balanced/aggressive, concurrency, network/extra-model toggles, local learning), a performance statistics panel, and a diagnostics export flow. `docs/BENCHMARKS.md` and `docs/POLICY_EVAL.md` are local micro/synthetic tools, not the full product benchmark suite.

## V1.0 — Formal release gates (not yet met)

Status: scenario catalog foundation exists; the §14 gates have **not** been measured or demonstrated:

- 300-scenario B01–B10 test library and paired baseline/speculative runner.
- Report mean/median/P95, confidence intervals, success rate, extra cost, extra token usage.
- Target/acceptance thresholds (e.g. suitable-case median latency reduction ≥20%, overall no significant degradation, prediction effectiveness ≥80%, zero default extra model calls, zero unauthorized external side effects/uploads, zero stale-cache reuse, non-inferior task success, plugin-disable compatibility, zero known severe security defects).
- Installation/packaging, compatibility matrix across supported DSH versions, public repository and release notes based on measured data.

No performance numbers are claimed until such measurements exist. The local `v1.0.0` tag remains a prototype milestone only.
