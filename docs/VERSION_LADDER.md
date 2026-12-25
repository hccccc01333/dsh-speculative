# Version Ladder — one plan milestone per version

Policy adopted 2026-12-24 after operator feedback: iterate one version at a time (`0.1 → 0.2 → … → 0.9 → 1.0`), not bundle multiple plan milestones into one bump.

## Current version

- `package.json` is **`0.6.0-dev`** (unreleased).
- **0.6.0-dev was earned** by completing the V0.6 exit checklist below on top of the `0.6.0-dev` baseline.
- `0.1.0-dev`…`0.6.0-dev` are prior development baselines; V0.4 and V0.5 were earned under the ladder policy. No tags/releases created for dev versions.
- **Freeze for next step:** `0.6.0-dev` contains V0.6 completion + prerequisite fixes. Work on **0.7.0-dev** starts next; do not add V0.7+ features to 0.6.0-dev.

## Rules

1. One minor version = one plan phase plus prerequisite fixes only.
2. No bump before exit criteria pass; dev versions are never V1.0 and never published as final.
3. No bundling ahead.
4. Every bump updates package.json, CHANGELOG, README, ROADMAP, version docs/tests, VERSION_LADDER, readiness audit, release gate status.
5. Open-source/README restyle happens only after feature completion and operator approval.

## Ladder

| Version | Plan phase | Scope | Status |
|---|---|---|---|
| 0.1.0-dev–0.3.0-dev | V0.1–V0.3 | Interaction events, prediction/planning/execution foundations | Historical baselines |
| 0.4.0-dev | V0.4 tool execution/cache | Scheduler/registry/adapter, read/git/grep/aux execution and caches | EARNED |
| 0.6.0-dev | V0.5 dynamic correction/transactions | Equivalence gates, direct committedResults read/git/search, full rollback wiring/boundary, route-level submit→reuse transcripts | EARNED |
| **0.6.0-dev** | **V0.6 asynchronous predictive interaction** | **Only V0.6:** generic inference-time tool-call prediction during model stream for structured read-only tools; independent tool classes through shared background scheduler; foreground preemption priority; cross-turn trajectory persistence/feeding; event metadata | **CURRENT — EARNED; 132 tests pass** |
| **0.7.0-dev** | **V0.7 advanced prediction** | **Only V0.7:** trajectory parameter/dependency learning (PASTE-like), real semantic retrieval beyond lexical, budgeted SpecBox prewarming, shared trajectory nodes | **NEXT — not started; no 0.8+ bundling** |
| 0.8.0-dev | V0.8 adaptive/cost | Real token/cost accounting, LinUCB-equivalent or justified alternative, full A0–A5 incl. model-assisted A4, long-run reward evaluation | Queued |
| 0.9.0-dev | V0.9 UI/productization | Live browser verified settings/copy/download, cumulative performance charts/time-saved, per-task breakdown, real-session diagnostics, persisted settings | Queued |
| 1.0.0 | Final release | All V0.1–V0.9 complete; 300 live DSH+model paired experiments, §14 gates, confidence intervals, real cost, hosted CI, README restyle + public open source | Not achieved; NO-GO |

## 0.6.0-dev exit checklist — completed

- [x] **Generic inference-time tool-call prediction from the model stream:** `stream-tool-preview.js` recognizes streamed `grep`/`glob` with a complete single quoted `pattern` (including partial JSON after the pattern string closes) and no-arg `files.list`/`git.status`/`git.diff`/`git.show` with complete JSON; unknown/write/`pwsh` tools rejected. Existing streamed `read` file_path prefetch remains.
- [x] **Speculative execution + exact formal reuse for previews:** stream handler executes each recognized preview once under a narrow `speculation.run` allows predicate (tool + exact args) through adapter/registry/shared scheduler at background priority; non-error result goes into `tool-preview-cache` (per agent/tool/args, TTL 3000ms, max 64, cloned, session-drop invalidated) and stages `files.search`/`tool.preview` metadata into any open transaction. A `tools/execute` wrapper serves formal non-speculative exact matches; `stats.toolPreviews`. TTL is explicitly a short freshness heuristic, not workspace-versioned, and only exact simple read-only shapes are covered.
- [x] **Independent tool classes / scheduling:** previews of different tools (grep/glob/git.diff etc.) are dispatched independently through the shared scheduler; background concurrency/priority/preemption behavior is covered by scheduler/formal tool tests and stream e2e uses stats/scheduler quiescence. This is bounded in-process evidence, not live multi-agent scheduling.
- [x] **Interactive preemption priority:** formal non-speculative tools remain foreground and cooperatively preempt background stream/read/git speculation through the shared scheduler (existing scheduler/tool-scheduler tests).
- [x] **Cross-turn prediction:** session-scoped TrajectoryPredictor keeps formal tool-start observations across draft turns until agent disposal and feeds `recentTools` into subsequent draft predictions; covered by trajectory/prediction tests. LLM prediction/calibration is not part of this version.
- [x] **Evidence & docs:** `test/stream-tool-preview.test.mjs` 2 tests (132 total pass); `test/v04-e2e.test.mjs` streams grep/glob/git.diff, observes one background native execution each, then exact formal calls hit previews with zero extra native calls and `toolPreviews.hits >= 3`; README/CHANGELOG/ROADMAP/audit updated; version bumped to **0.6.0-dev** only after checks. V1.0 remains NO-GO/unreleased.

## Next: 0.7.0-dev only

Start from the 0.6.0-dev baseline. Do not add 0.8+ features. V0.7 scope: trajectory parameter/dependency patterns, real semantic retrieval beyond local lexical ranking, budgeted resource prewarming, shared trajectory nodes; bump only when its exit checklist passes.
