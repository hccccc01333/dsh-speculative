# Version Ladder — one plan milestone per version

Policy adopted 2026-12-24 after operator feedback: iterate one version at a time (`0.1 → 0.2 → 0.3 → 0.4 → 0.5 → …`), not bundle multiple plan milestones into one bump.

## Current version

- `package.json` is **`0.4.0-dev`** (unreleased).
- **0.4.0-dev was earned** by completing the V0.4 exit checklist below after freezing `0.3.0-dev` as the previous baseline.
- `0.1.0-dev`, `0.2.0-dev`, `0.3.0-dev` were reached during earlier rapid iteration that bundled groundwork from several phases. Those commits remain in history for traceability; this policy does not retroactively relabel them as clean milestone releases, and no tags/releases were created for them.
- **Next step in progress:** `0.5.0-dev` is being developed on main while package version still reads `0.4.0-dev` (the last earned version); the version bump happens only when the V0.5 exit checklist passes. Do not bundle 0.6+ work.

## Rules

1. **One minor version = one plan phase** plus prerequisite fixes only.
2. **No bump before exit criteria pass.** Stay on current version while completing its scope; bump `package.json` only when that version's tests/evidence are recorded.
3. **No bundling ahead.** While working on 0.5, do not add 0.6+ features to the same version.
4. **Every bump updates:** package.json, CHANGELOG, README, ROADMAP, version docs/tests, VERSION_LADDER, readiness audit, release gate status. Dev versions are never V1.0 and never published as final.
5. **Open-source/README restyle** happens only after feature completion and operator approval (currently planned after V1.0 gates, or an operator-approved release milestone).

## Ladder

| Version | Plan phase | Scope | Exit criteria / status |
|---|---|---|---|
| 0.1.0-dev | V0.1 interaction events | Event bus, intent parser, revision manager, tool/lifecycle/model observers, composer/dashboard hooks | Historical baseline landed; not retroactively tagged as release |
| 0.2.0-dev | V0.2 multi-strategy prediction | Predictor protocol/engine, Rule/History/Sequence/Semantic/Trajectory, hashed SQLite history, outcome feedback | Historical baseline landed; LLM/calibration deferred |
| 0.3.0-dev | V0.3 planning + execution baseline | TaskGraph/PlanCoordinator, scheduler, registry/adapter, gitHead fast path, transaction/search groundwork | Frozen prior baseline |
| **0.4.0-dev** | **V0.4 tool execution/cache** | V0.4 completion: guarded grep auto execution + committed exact-pattern reuse behind opt-in TTL, auxiliary read-only auto execution, V0.4 e2e tests | **CURRENT — exit checklist complete (below), 128 tests pass** |
| **0.5.0-dev** | **V0.5 dynamic correction/transactions** | **Only V0.5:** exact arg/negation/permission equivalence for non-read tools, full `committedResults` consumption for read/git/search, complete rollback application + write-side-effect boundary, real submit→reuse transcript | **IN PROGRESS (version not bumped yet):** staged previews for glob/files.list/git.status/diff/show validated in final-intent (pattern/missing-capability/negation), `SideEffectBoundary` now used by `DshToolAdapter`, rollback helper wired to draft change/cancel/busy/empty/stale-final paths. Read/git/search committedResults direct consumption now implemented and tested (read digest/fsVersion projection, git HEAD/plan revalidation, search exact opt-in). Remaining: timeout/file-modified/permission-revoked/plugin-error/prediction-wrong/session-switched rollback mappings and live/beyond-in-process submit→reuse transcript. Keep package `0.4.0-dev` until exit. |
| 0.6.0-dev | V0.6 asynchronous predictive interaction | Generic inference-time prediction, independent tool classes, interactive preemption priority, cross-turn prediction | Queued |
| 0.7.0-dev | V0.7 advanced prediction | Trajectory parameter/dependency patterns, real semantic retrieval beyond lexical, budgeted SpecBox prewarm, shared trajectory nodes | Queued |
| 0.8.0-dev | V0.8 adaptive/cost | Real token/cost accounting, LinUCB-equivalent or justified alternative, full A0–A5 incl. model-assisted A4, long-run reward evaluation | Queued |
| 0.9.0-dev | V0.9 UI/productization | Live browser verified settings/copy/download, cumulative performance charts/time-saved, per-task breakdown, real-session diagnostics, persisted settings | Queued |
| 1.0.0 | Final release | All V0.1–V0.9 complete; full 300-scenario live DSH+model paired experiments, §14 gates, confidence intervals, token/cost, hosted CI/compatibility, README restyled per operator's other repos, open-source repo | Not achieved; release gate NO-GO |

## 0.4.0-dev exit checklist — completed

- [x] **Search reuse boundary stronger than an implicit default:** formal grep reuse is off by default (`searchReuseEnabled: false`); opting in serves only simple `{pattern}` exact matches per agent from committed results, bounded by 3000 ms TTL / max 64 entries; dropPrefetched cache invalidation and expiry clear entries. This is explicitly documented as a bounded TTL heuristic, not a workspace-version guarantee.
- [x] **Unsupported rich grep params fail closed:** lookup accepts only exact one-key `{pattern}`; extra args (`path`, glob/include/exclude, etc.) return miss and fall back to native. Covered by `test/search-reuse.test.mjs`; no result projection is claimed.
- [x] **Auxiliary read-only automatic execution:** engine candidates for `glob`, `files.list`, `git.status`, `git.diff`, `git.show` execute once per session/revision/tool under a narrow `speculation.run` allows predicate through the adapter/registry/shared scheduler; non-error results are staged into the matching open transaction with `{kind:'tool.preview', tool, args}`. Tests in `test/v04-e2e.test.mjs` cover each tool with fake descriptors/native counters; RulePredictor test covers git.status/diff/show/glob candidate generation. Good result shapes/real tool availability still depend on the host tools; failures fall back silently.
- [x] **MCP boundary honest:** only operator-vetted names from `mcpReadOnlyTools` are registered as read-only policies for adapter execution. No automatic MCP candidate prediction/prefetch/reuse is exposed without a real read-only MCP surface; no MCP server integration test is claimed.
- [x] **V0.4 in-process end-to-end transcript:** `test/v04-e2e.test.mjs` covers draft → read prefetch reuse; `搜索 TODO 标记` → one guarded native grep → staged `files.search` → final submit commit → formal simple grep served from committed search cache with zero extra native grep; auxiliary tools auto-execute once and stage. Git-log draft/preload/formal reuse is covered by the paired pilot/runner tests.
- [x] **Full suite + docs:** 128/128 tests pass; CHANGELOG/README/ROADMAP/audit updated; package bumped to **0.4.0-dev** only after these checks. V1.0 remains NO-GO/unreleased.

## Next: 0.5.0-dev only

Do not bump or bundle 0.6+. Work items for 0.5:
- Complete exact parameter/negation/authorization/dependency equivalence for non-read tools (git.log/status/diff/show, files.search glob/grep, files.list).
- Make formal read/git/search paths consume `committedResults` consistently (search exact-pattern already does; read/git still rely on ReuseStore/git command cache with their own validation).
- Apply the full rollback table on every failure path and enforce write/shell side-effect boundaries completely.
- Add a real submit→reuse transcript beyond the in-process harness where the host permits.
- Bump to `0.5.0-dev` only when those checks pass.
