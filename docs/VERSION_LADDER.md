# Version Ladder — historical research milestones

> **2026-12-25:** `1.0.0` first product release supersedes this academic ladder for release decisions. See `AGENTS.md` and `research/product-release-evidence.json`. Earlier 0.1–0.9 entries are retained as history.

Policy adopted 2026-12-24 after operator feedback: iterate one version at a time (`0.1 → … → 0.9 → 1.0`), never bundle multiple plan milestones into one bump.

## Current version

- `package.json` is **`0.9.0-dev`** (unreleased).
- **0.9.0-dev was earned** by completing the V0.9 implementation checklist below on top of `0.9.0-dev`, with the explicit live-browser verification limitation recorded.
- Earlier `0.1.0-dev`…`0.9.0-dev` are prior development baselines; V0.4–V0.8 earned under ladder policy; no dev tags/releases.
- **Freeze:** feature milestones V0.1–V0.9 are now implemented in `0.9.0-dev`. Next work is **V1.0 release-gate evidence only** (no new feature bundling). V1.0 is NOT yet achieved.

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
| 0.4.0-dev | V0.4 tool execution/cache | Scheduler/registry/adapter, read/git/grep/aux execution and caches | EARNED |
| 0.5.0-dev | V0.5 dynamic correction/transactions | Equivalence gates, direct committedResults, full rollback/boundary, route-level transcripts | EARNED |
| 0.6.0-dev | V0.6 asynchronous predictive interaction | Streamed read-only previews, background execution, formal preview hits, cross-turn trajectory, scheduling evidence | EARNED |
| 0.7.0-dev | V0.7 advanced prediction | Trajectory argument memory/derived dependencies, shared name-only fallback, concept-expanded semantic predictor, budgeted SpecBox prewarm | EARNED |
| 0.9.0-dev | V0.8 adaptive/cost | Real provided-usage accounting/prices, hard token/cost budgets, A4 adapter, justified UCB1 alternative, synthetic long-run reward eval | EARNED |
| **0.9.0-dev** | **V0.9 UI/productization** | **Only V0.9:** cumulative scheduler/saved metrics, recent duration bar chart, sanitized task lifecycle/details breakdown, dashboard settings GET/POST validation + optional plugin-state persistence, diagnostics redaction/export existing; tests/documentation | **CURRENT — EARNED for code/tests; live-browser verification NOT performed (V1.0 gate); 141 tests pass** |
| **1.0.0** | **Final release** | **Release-gate evidence only:** live browser click/copy/download & real long-session diagnostics, 300 live DSH+model paired experiments, §14 gates, confidence intervals, real usage/cost where host provides usage, hosted CI, compatibility, README restyle per operator, public open-source with consent | **NOT ACHIEVED — NO-GO** |

## 0.9.0-dev implementation checklist — completed with limitations

- [x] **Cumulative performance metrics:** `AsyncScheduler.stats()` adds `totalDurationMs` and per-outcome `durationTotals` for completed/failed/timed-out/cancelled/preempted jobs. Index `stats.performance` includes `schedulerTotalDurationMs`, `trackedSavedMs`, `trackedSavedHits`; read/git reuse store measures actual native call duration (`nativeDurationMs`) for entries stored by a formal native call and on hit adds it to tracked saved time. Prefetch-stored entries are excluded → conservative underestimation, not a claim of total real-world speedup. UI metric cards Tracked saved ms / Scheduler work ms.
- [x] **Historical/rolling chart:** client renders `Recent scheduler duration chart (ms, latest 8)` as normalized horizontal bars from real scheduler recent samples; no fake time-series history beyond existing rolling jobs.
- [x] **Per-task detail breakdown:** `PlanningRuntime.details()` returns up to 64 sanitized rows (task id, revision, toolName, status, dependencies, confidence/risk, estimated latency/cost, requiredSlots; no args/paths/session ids). `toolStarted/toolFinished` transition matching ready/planned → running → done/failed; index tool observer calls them, so formal read in e2e shows task done. Dashboard table shows latest 12 rows. `test/planning.test.mjs` asserts lifecycle + secret path not present in details.
- [x] **Persisted settings flow (dashboard prototype):** `GET/POST /api/speculative/settings` validates allowlisted keys, clamps concurrency 1..8, rejects unknown keys; saves to plugin `.state/dashboard-settings.json` only when `auditFile` configured, otherwise memory. Dashboard Settings prototype initializes from saved stats and adds Save button. Wiring test covers GET/POST/clamp/reject; `test/dashboard-settings.test.mjs` now verifies persistence to a file beside an absolute configured audit path, reload in a fresh plugin instance, exact on-disk JSON, and malformed-JSON fallback to defaults. Hosted CI Linux/Windows failures fixed: POSIX path separator test + Windows 8.3 alias containment in git-reuse.
- [x] **Diagnostics capture/export:** existing redacted recorder/export route + Download link retained; tests cover redaction/routes/UI label. **Not performed:** real long-running desktop-session diagnostics export or live browser click/download verification. CUA capabilities checked (Windows; accessibility/screenshot true, systemInput false, browser false); DSH window is the user's active conversation and was not driven. This is recorded as V1.0 release-gate evidence, not claimed as verified.
- [x] **Tests/docs/version:** full suite **141/141 pass** (added planning task lifecycle/detail test; fixed v04 polling race to wait for staged>=3 and prediction completion; wiring routes 4 incl. settings). README/CHANGELOG/ROADMAP/ARCHITECTURE/audit updated; version bumped **0.9.0-dev → 0.9.0-dev** only after checks. V1.0 remains NO-GO/unreleased; repo private.

## Next: V1.0 release gate only (NO version bump yet)

No new feature phase remains in ladder. To claim 1.0.0, collect missing release evidence: live browser click/copy/download + real-session diagnostics, file-backed settings persistence verified, real live DSH+model 300-scenario paired experiments with confidence intervals and actual usage/cost where provided, §14 gates, hosted CI/compatibility evidence, operator approval for README restyle/public open-source. Until then version remains **0.9.0-dev unreleased**, release gate NO-GO.
