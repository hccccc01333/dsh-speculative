# Version Ladder — one plan milestone per version

Policy adopted 2026-12-24 after operator feedback: iterate one version at a time (`0.1 → 0.2 → 0.3 → 0.4 → 0.5 → …`), not bundle multiple plan milestones into one bump.

## Current version

- `package.json` is **`0.5.0-dev`** (unreleased).
- **0.5.0-dev was earned** by completing the V0.5 exit checklist below after the `0.5.0-dev` V0.4 release candidate.
- Earlier `0.1.0-dev`, `0.2.0-dev`, `0.3.0-dev` were development baselines from rapid iteration; `0.5.0-dev` earned V0.4; `0.5.0-dev` earned V0.5. No tags/releases created for dev versions.
- **Freeze for next step:** `0.5.0-dev` contains V0.5 completion + prerequisite fixes. Work on **0.6.0-dev** starts next; do not add V0.6+ features to 0.5.0-dev.

## Rules

1. One minor version = one plan phase plus prerequisite fixes only.
2. No bump before exit criteria pass; dev versions are never V1.0 and never published as final.
3. No bundling ahead.
4. Every bump updates package.json, CHANGELOG, README, ROADMAP, version docs/tests, VERSION_LADDER, readiness audit, release gate status.
5. Open-source/README restyle happens only after feature completion and operator approval.

## Ladder

| Version | Plan phase | Scope | Exit criteria / status |
|---|---|---|---|
| 0.1.0-dev | V0.1 interaction events | Event bus, intent parser, revision manager, observers, composer/dashboard hooks | Historical baseline |
| 0.2.0-dev | V0.2 multi-strategy prediction | Predictor protocol/engine, Rule/History/Sequence/Semantic/Trajectory, SQLite hashed history, feedback | Historical baseline; LLM/calibration deferred |
| 0.3.0-dev | V0.3 planning/execution baseline | TaskGraph/PlanCoordinator, scheduler, registry/adapter, gitHead fast path, transaction/search groundwork | Frozen prior baseline |
| 0.5.0-dev | V0.4 tool execution/cache | Shared scheduler/registry/adapter, read/git prefetch+reuse, auto grep staging, opt-in committed grep TTL reuse, auxiliary auto execution + previews, V0.4 e2e | **EARNED** (previous version) |
| **0.5.0-dev** | **V0.5 dynamic correction/transactions** | **Only V0.5:** exact argument/negation/authorization equivalence for read/git/search/auxiliary tools, direct committedResults consumption for read/git/search with freshness revalidation, full rollback table wired across failure classes + adapter write side-effect boundary, route-level real file/git submit→reuse transcript | **CURRENT — EARNED; 130 tests pass** |
| 0.6.0-dev | V0.6 asynchronous predictive interaction | Generic inference-time prediction, independent tool classes, interactive preemption priority, cross-turn prediction | Next — not started; no 0.7+ bundling |
| 0.7.0-dev | V0.7 advanced prediction | Trajectory parameter/dependency patterns, real semantic retrieval beyond lexical, budgeted SpecBox prewarm, shared trajectory nodes | Queued |
| 0.8.0-dev | V0.8 adaptive/cost | Real token/cost accounting, LinUCB-equivalent or justified alternative, full A0–A5 incl. model-assisted A4, long-run reward evaluation | Queued |
| 0.9.0-dev | V0.9 UI/productization | Live browser verified settings/copy/download, cumulative performance charts/time-saved, per-task breakdown, real-session diagnostics, persisted settings | Queued |
| 1.0.0 | Final release | All V0.1–V0.9 complete; full 300-scenario live DSH+model paired experiments, §14 gates, confidence intervals, token/cost, hosted CI/compatibility, README restyled per operator's other repos, open-source repo | Not achieved; release gate NO-GO |

## 0.5.0-dev exit checklist — completed

- [x] **Non-read exact equivalence:** final-intent validates staged reads (path/offset/limit/range), git.log limit, search pattern, and auxiliary previews (`glob` mapped to files.search with exact pattern; `files.list`/`git.status`/`git.diff`/`git.show` capability coverage; unsupported previews rejected); negations extended to git.status/diff/show; staged kind coverage rejects missing capabilities; mixed kinds validated. Authorization stays read-only.
- [x] **Direct committedResults consumption:** `latestCommittedForSession`/`committedAt` added; formal read consumes committed read values only after matching canonical path and revalidating provider FsVersion or streaming SHA-256 digest, with offset/limit projection (default full file range) and `stats.committedResults.readHits`; git.log consumes committed pwsh values only for exact limit/cwd/plan key with current `gitHead` equal to staged head and increments `gitHits`; simple exact-pattern grep uses opt-in committed search cache when `searchReuseEnabled:true`. All three have zero-extra-native tests (`v04-e2e` read, `committed-git.test.mjs`, v04 grep). Mismatch falls back to normal validated caches then native.
- [x] **Rollback table wired across failure classes:** `applyRollback` increments `stats.rollback` counters; `handleFailure` drops caches and aborts staged transaction when `clearStaged` says so. Wired: `user-changed-intent` (new revision/busy), `draft-cancelled` (empty/cancel), `stale-revision`/`final-intent-mismatch` (rejected submission), `file-modified` (reuse/git stale callbacks), `tool-timeout` (prefetch/git failure callbacks + tool execute timeout errors), `permission-revoked` (adapter/authorization denial wrapper), `prediction-wrong` (runtime rejected outcome callback), `plugin-error` (transaction handler catch), `session-switched` (agent disposed). Boundary enforcement is real: `DshToolAdapter` calls `SideEffectBoundary` before authorization and throws `WRITE_SIDE_EFFECT_BLOCKED` for shell/write names; unknown failures default to native fallback.
- [x] **Route-level real file/git submit→reuse transcript:** `test/v04-e2e.test.mjs` uses real plugin `apply()`, real routes, real temp files and fake host descriptors: draft → prefetch/auto grep/aux execution → same-revision submit commit → formal read committedResults hit, formal grep committed search hit, staged git.show preview commit. `test/committed-git.test.mjs` uses a real temp git repo/HEAD and real `git log` to verify committed git.log hit. **Not claimed:** a live DSH desktop/model session transcript; the host UI automation was not performed. Live/model evidence remains a V1.0 release gate, not a 0.5 dev blocker.
- [x] Full suite **130/130 tests pass**; CHANGELOG/README/ROADMAP/audit updated; package bumped to **0.5.0-dev** only after these checks. V1.0 remains NO-GO/unreleased.

## Next: 0.6.0-dev only

Do not bump or bundle 0.7+. V0.6 work starts from the clean 0.5.0-dev baseline and must not alter V0.5 behavior except prerequisite fixes/tests.
