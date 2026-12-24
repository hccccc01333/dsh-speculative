# Version Ladder — one plan milestone per version

Policy adopted 2026-12-24 after operator feedback: iterate one version at a time (`0.1 → 0.2 → 0.3 → 0.4 → 0.5 → …`), not bundle multiple plan milestones into one bump.

## Current baseline (honest status)

- `package.json` is currently **`0.3.0-dev`** (unreleased). It was reached after the earlier rapid iteration that bundled prototype groundwork from several plan phases into 0.1.0-dev / 0.2.0-dev / 0.3.0-dev.
- Those already-landed commits remain in history for traceability; this policy does not retroactively relabel them as complete plan-milestone releases, and no tags/releases are created for them.
- **Freeze:** from this point no new plan phase is added to 0.3.0-dev. Work now proceeds on the next version's scope only.

## Rules from now on

1. **One minor version = one plan phase.** Each `0.x.0-dev` version contains only the scope of its matching V0.x phase plus fixes needed by already-shipped lower versions.
2. **No bump before exit criteria pass.** Stay on the current version while completing its scope; bump `package.json` only when that version's scope tests/evidence are recorded.
3. **No bundling ahead.** While working on 0.4, do not add 0.5/0.6/… features to the same version; record them for the later version instead.
4. **Every bump updates:** package.json, CHANGELOG, README, ROADMAP, version docs/tests, VERSION_LADDER, readiness audit. V1.0 is never declared from a dev bump.
5. **Prerelease is explicit:** versions remain `-dev` until the final V1.0 release gate passes; dev versions are not advertised as completed releases.

## Ladder

| Version | Plan phase | Scope of this version (and only this phase plus prerequisite fixes) | Exit criteria before bumping to next | Current status |
|---|---|---|---|---|
| 0.1.0-dev | V0.1 interaction events | InteractionEventBus, incremental intent parser, revision manager, tool/lifecycle/model observers, composer/dashboard skeleton; documented DSH InputState limits | Core event tests + wiring pass; documented unsupported cursor/IME events | Landed in earlier baseline (history only) |
| 0.2.0-dev | V0.2 multi-strategy prediction | Predictor protocol, PredictionEngine, Rule/History/NGram/Semantic/Trajectory predictors, hashed SQLite history, formal outcome feedback | Predictor isolation/fusion/history/privacy tests; candidate-drive wiring documented | Landed in earlier baseline (history only; LLM calibration remains later work) |
| 0.3.0-dev | V0.3 task graph/planning + execution baseline | TaskGraph state/diff/READY gate, PlanCoordinator/runtime, shared scheduler, read-only registry/adapter, gitHead fast path, transaction/search-reuse groundwork | Planning/scheduler/transaction/read/grep/git tests pass; honest partial audit | **Current frozen baseline** |
| **0.4.0-dev** | **V0.4 tool execution/cache** | Only V0.4 completion: formal grep reuse with robust invalidation (or explicitly bounded opt-in), rich grep args/projection, glob/files.list/git status/diff/show automatic execution, MCP automatic prefetch/versioned reuse only where a real read-only MCP surface exists, live/in-process V0.4 end-to-end record | V0.4 exit checklist below complete; full tests pass; CHANGELOG/README/ROADMAP/audit updated; V0.4 evidence recorded | **Next — not started as a version bump** |
| 0.5.0-dev | V0.5 dynamic correction/transactions | Only V0.5 completion: exact argument/negation/permission equivalence for non-read tools, full `committedResults` consumption in formal path, complete rollback table application and write-side-effect boundary, real submit→reuse transcript | V0.5 exit checklist; tests; audit updated | Queued |
| 0.6.0-dev | V0.6 asynchronous predictive interaction | Only V0.6 completion: generic inference-time tool prediction, independent parallel tool classes, interactive preemption priority, cross-turn prediction, scheduling evidence | V0.6 exit checklist; tests; audit updated | Queued |
| 0.7.0-dev | V0.7 advanced prediction | Only V0.7 completion: trajectory parameter/dependency patterns, real semantic retrieval (not only lexical), budgeted SpecBox prewarm, shared trajectory nodes | V0.7 exit checklist; tests; audit updated | Queued |
| 0.8.0-dev | V0.8 adaptive/cost control | Only V0.8 completion: real token/cost accounting, LinUCB-equivalent or justified alternative, full A0–A5 arm semantics incl. model-assisted A4, long-run reward evaluation | V0.8 exit checklist; tests; audit updated | Queued |
| 0.9.0-dev | V0.9 UI/productization | Only V0.9 completion: live browser verified settings prototype/copy/download, cumulative performance charts/time-saved, per-task breakdown, real-session diagnostics capture, persisted settings flow | V0.9 exit checklist; tests; audit updated | Queued |
| 1.0.0 | Final release | All V0.1–V0.9 complete; full 300-scenario live DSH+model paired experiments, §14 gates, confidence intervals, token/cost, hosted CI/compatibility, README per operator's other repos, open-source repo | `research/v1-release-gate.md` changed to GO with real evidence; operator release approval | Not achieved |

## 0.4.0-dev exit checklist (next version)

Current `0.3.0-dev` already contains partial V0.4 groundwork (shared scheduler, adapter/registry, git-log prefetch on scheduler, auto grep staging, simple committed grep TTL reuse, search tests). For 0.4.0-dev to be earned, finish:

- [ ] Formal grep reuse invalidation stronger than the 3000ms TTL/session drop heuristic, or an explicit documented opt-in boundary accepted in tests/docs.
- [ ] Rich grep parameter handling (`path`, glob/include/exclude options) or strict rejection of unsupported args with tests; result projection if required.
- [ ] `glob`, `files.list`, `git.status`, `git.diff`, `git.show` automatic execution paths through adapter/scheduler with read-only guards and tests; only expose MCP auto paths when actually backed by a real read-only MCP surface (configuration registration exists, auto reuse does not).
- [ ] In-process (and where possible live) V0.4 end-to-end transcript covering draft → auto execution/staging → final validation/commit → formal reuse for read, grep, git log.
- [ ] Update package version to **0.4.0-dev** only after the above checks pass; keep V1.0 NO-GO.

## What this means for the next turn

- Do **not** bump version for work that belongs to 0.5 or later.
- Do **not** advertise 0.4.0-dev merely because grep TTL reuse exists; that is partial groundwork inside the frozen 0.3 baseline.
- After 0.4 is earned, repeat the same single-version discipline for 0.5, then 0.6, … and only open-source/README-restyle after V1.0 gates (or an operator-approved release milestone).
