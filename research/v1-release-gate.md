# V1.0 Release Gate Assessment

Date: 2026-12-24
Decision: **NO-GO — V1.0 is not released.** Package version remains `0.6.0-dev`. The historical `v1.0.0` tag is prototype history only and is not plan-V1.0 acceptance.

## Evidence used

- Local suite: `node --test "test/*.test.mjs"` → **127 tests / 127 passed / 0 failed** (Node v24.19.0, Windows local; not hosted CI).
- Paired in-process pilot: `node benchmarks/runner/paired.mjs`, B01+B02+B03 = 90/300 scenarios, fixture 3000 lines/file, real temp git repository, fixture provider FsVersion, **90/90 task success, 0 extra native formal calls**.
- Cancellation protocol pilot: `node benchmarks/runner/cancellation.mjs`, B07 20 traces through real routes/tool wrappers, **20/20 abort observed**, **8/8 stored prefetches evicted** (4 read + 4 git) after awaiting store; remaining 12 had no stored prefetch.
- Reports: `benchmarks/reports/paired-inprocess.json`, `benchmarks/reports/cancellation-inprocess.json`, `benchmarks/reports/scenarios.json`.

## Gate table

| Gate | Required for V1.0 | Observed | Status |
|---|---|---|---|
| Implementation completeness V0.1–V0.9 | All plan features complete and verified | V0.4 is **complete for its 0.6.0-dev scope**; V0.1–V0.3 and V0.5–V0.9 remain partial/queued per `v1-readiness-audit.md`; missing LLM predictor, generic/comprehensive scheduling, non-read equivalence, remaining rollback failure mappings and external/live submit→reuse transcript, versioned glob/MCP/rich-grep reuse, live UI verification | **FAIL** |
| Scenario coverage | 300 paired scenarios B01–B10 | 90 paired (B01–B03) + 20 B07 cancellation-protocol = **110/300 touched; 190 not executed** (B04–B10 gaps) | **FAIL** |
| Suitable-case latency improvement | Median reduction ≥20% end-to-end with real DSH+model/typing overlap | Formal-call-only median speedup 1.799× (baseline 1.4446 ms → 1.0890 ms) looks positive, but prefetch-to-stored median 26.5174 ms is excluded. Cold no-overlap: spec mean/median/P95 35.7392/27.7469/58.9583 ms vs baseline 14.0551/1.4446/42.4445 ms; median cold ΔT **−22.3994 ms**; cold median speedup **0.0554×**; `coldNoOverlapSuccess = 0/90`. | **FAIL** (no live overlap evidence; cold no-overlap negative) |
| No meaningful regression | No significant degradation on supported cases | B02 formal P95 2.2123 ms vs baseline 1.8578 ms (worse); cold no-overlap all 90 slower; 180-line fixture formal medians negative in earlier runs | **FAIL** |
| Correctness / cache safety | Results identical, invalidations safe | 90/90 identical outputs; B07 4/4 read + 4/4 git stored prefetches evicted; unit test confirms formal git entries retained after dropPrefetched | Partial evidence only (no live cache-invalidation/fault suite across 300) |
| Extra cost / token accounting | Real extra model/token/cost measured and bounded | AdaptiveController budgets calls/concurrent/depth/time only; no real token/model cost accounting; prefetch adds median 26.52 ms cold time | **FAIL / not measured** |
| Live DSH + model E2E | Real desktop DSH/model paired transcript | None; all measurements are in-process DSH-like harness with fixture tools | **FAIL** |
| CI/compatibility/release | Hosted cross-platform CI, compatibility matrix, public release validation | Local Windows Node tests only; plugin bundle install has known environment pnpm path issue; no hosted CI or release validation | **FAIL / not done** |

## Honest interpretation

- The formal-call-only optimization is real in the in-process harness: after the gitHead file-read fast path, git-log reuse hit is ~1.7 ms vs ~39 ms native spawn; read suites formal medians also improved on the 3000-line fixture.
- The gain is conditional on prefetch completing before the formal call and its cost being hidden by typing/model generation. When that overlap is removed (cold metric), **every one of 90 traces is slower**. No evidence yet demonstrates that real DSH/model overlap hides the ~26 ms median prefetch cost without regressions.
- Task success (identical results and zero extra native formal calls) is not a latency or release gate. Do not report the pilot as §14 passed.

## Required work before reconsidering V1.0

1. Live DSH + real model paired experiments across full 300-scenario coverage, measuring end-to-end user-perceived latency with typing/model overlap, confidence intervals, per-suite P50/P95, task success and extra token/model cost.
2. Resolve all remaining V0.4–V0.9 partial items listed in `research/v1-readiness-audit.md`.
3. Fix B02 read formal P95 and prefetch wait overhead; evaluate cold-start behavior and conservative auto-downgrade (e.g., by budget/latency).
4. Add hosted cross-platform CI and release/compatibility validation; publish only after gates pass with evidence.

Until then this repository should be treated as a **development prototype**, not V1.0.
