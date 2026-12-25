# Version Ladder — one plan milestone per version

Policy adopted 2026-12-24 after operator feedback: iterate one version at a time (`0.1 → 0.2 → … → 0.9 → 1.0`), never bundle multiple plan milestones into one bump.

## Current version

- `package.json` is **`0.7.0-dev`** (unreleased).
- **0.7.0-dev was earned** by completing the V0.7 exit checklist below on top of `0.7.0-dev`.
- Earlier 0.1.0-dev…0.7.0-dev are prior development baselines; V0.4/V0.5/V0.6 were earned under the ladder policy. No dev tags/releases were created.
- **Freeze for next step:** `0.7.0-dev` contains V0.7 completion + prerequisite fixes. Work on **0.8.0-dev** starts next; do not add V0.8+ features to 0.7.0-dev.

## Rules

1. One minor version = one plan phase plus prerequisite fixes only.
2. No bump before exit criteria pass; dev versions are never V1.0 and never final published releases.
3. No bundling ahead.
4. Every bump updates package.json, CHANGELOG, README, ROADMAP, version docs/tests, VERSION_LADDER, readiness audit, release gate status.
5. Open-source/README restyle happens only after feature completion and operator approval.

## Ladder

| Version | Plan phase | Scope | Status |
|---|---|---|---|
| 0.1.0-dev–0.3.0-dev | V0.1–V0.3 | Interaction events, prediction/planning/execution foundations | Historical baselines |
| 0.4.0-dev | V0.4 tool execution/cache | Scheduler/registry/adapter, read/git/grep/aux execution and caches | EARNED |
| 0.5.0-dev | V0.5 dynamic correction/transactions | Equivalence gates, direct committedResults, full rollback/boundary, route-level transcripts | EARNED |
| 0.7.0-dev | V0.6 asynchronous predictive interaction | Generic streamed read-only tool-call previews, background execution, exact formal preview hits, cross-turn trajectory persistence, scheduling evidence | EARNED |
| **0.7.0-dev** | **V0.7 advanced prediction** | **Only V0.7:** per-tool argument memory + derived parameter dependencies in trajectory predictor, bounded name-only shared trajectory graph fallback, concept-expanded local semantic retrieval (Chinese/English developer concepts), budgeted single-flight `SpecBox` prewarm integrated into streamed preview execution | **CURRENT — EARNED; 136 tests pass** |
| **0.8.0-dev** | **V0.8 adaptive/cost** | **Only V0.8:** real token/cost accounting, LinUCB-equivalent or justified alternative, full A0–A5 incl. model-assisted A4, long-run reward evaluation | **NEXT — not started; no 0.9+ bundling** |
| 0.9.0-dev | V0.9 UI/productization | Live browser verified settings/copy/download, cumulative performance charts/time-saved, per-task breakdown, real-session diagnostics, persisted settings | Queued |
| 1.0.0 | Final release | All V0.1–V0.9 complete; 300 live DSH+model paired experiments, §14 gates, confidence intervals, real cost, hosted CI, README restyle + public open source | Not achieved; NO-GO |

## 0.7.0-dev exit checklist — completed

- [x] **Trajectory parameter/dependency learning:** `TrajectoryPredictor.observeTool(sessionId, toolName, args?)` stores sanitized per-tool argument memory for known read-only tools (read path/offset/limit, grep/glob pattern, git.log limit); first predicted candidate is populated with cloned remembered arguments (`argumentsSource:"memory"`) or derives a missing grep/glob pattern from previous observed args (`argumentsSource:"derived"`, `dependencies:["previousArgs:pattern"]`). Tool observer now passes formal tool-start arguments; index calls `observeTool`. Tests in `test/trajectory.test.mjs`. This is bounded memory/derivation, not full PASTE program analysis.
- [x] **Shared trajectory fallback:** `SharedTrajectoryGraph` is a process-local bounded shared transition table populated from per-session learning; only tool names/transitions are stored, never arguments/paths/sessions. When a session's own support is below threshold, predictor falls back to shared statistics requiring `minCount+1` and marks candidate `sharedTrajectory:true`; index constructs/passes one shared graph and exposes `stats.trajectoryShared`. Tests cover s1 learning → s2 name-only fallback and shared stats.
- [x] **Semantic retrieval beyond exact lexical tokens:** `SemanticPredictor` now expands curated Chinese/English developer concept groups (error/config/auth/test/style/routing/data/docs) for both query and path, scoring lexical overlap + concept overlap; e.g. `排查登录权限问题` selects `src/auth/permissions.ts` with no exact lexical token match. Deterministic local heuristic, explicitly **not neural embeddings/StreamRAG**.
- [x] **Budgeted SpecBox prewarming:** `SpecBox` class implements single-flight dedupe, cost+entry budgets, LRU eviction, oversized rejection, TTL expiry, session drop and stats; index uses maxEntries 64/maxCost 64/TTL 5000ms and routes streamed preview execution through `SpecBox.prewarm` per agent/tool/args key. `stats.specbox` exposes entries/cost/hits/shared/stored/evicted/rejected/expired; `test/specbox.test.mjs` + v04 e2e `specbox.stored>=3`.
- [x] **Evidence & docs:** full suite **136/136 tests pass** (new trajectory parameter/shared tests, semantic concept assertion, 2 SpecBox tests, e2e SpecBox assertion); README/CHANGELOG/ROADMAP/ARCHITECTURE/audit updated; candidate metadata preserved through `PredictionEngine` (`argumentsSource`, `dependencies`, `sharedTrajectory`). Version bumped **0.7.0-dev → 0.7.0-dev** only after checks. No real trajectory quality dataset claimed; V1.0 remains NO-GO/unreleased.

## Next: 0.8.0-dev only

Start from the 0.7.0-dev baseline. Do not add 0.9+ features. V0.8 scope: real token/cost accounting, LinUCB-equivalent or justified alternative, full A0–A5 strategy semantics including model-assisted A4, long-run reward evaluation; bump only after its exit checklist passes.
