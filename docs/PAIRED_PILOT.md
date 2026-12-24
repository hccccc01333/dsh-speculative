# Paired in-process pilot — 2026-12-24

## What was run

```bash
node benchmarks/runner/paired.mjs
```

Report: `benchmarks/reports/paired-inprocess.json` (schema `paired-inprocess-pilot`).

- Catalog total: **300** (`benchmarks/scenarios.mjs`).
- Executed: **B01 git-log + B02 + B03 = 30+30+30 = 90 scenarios**; successful **90/90**, extra native formal calls **0**.
- Fixture: **3000 lines per file** (≈120 KB), plus a real temporary git repo committed once; configurable with `PAIRED_FIXTURE_LINES`.
- Harness: real `apply()` plugin wiring; fixture `fs.resolve/stat` provider Version; real `read` and `git log -N --oneline`; per-scenario session disposal; measurement waits for prefetch stored **and scheduler idle**; gitHead uses file-read fast path; TransactionManager stages use structuredClone.
- Baseline: direct native read or git log.
- Speculative: draft POST starts prefetch; formal read/pwsh call is timed alone. `coldSpeculativeMs = prefetchToStored + speculative formal call`, which adds the prefetch wait back and represents no typing/model overlap.

## Latest combined metrics (90 scenarios)

| Metric | Baseline | Speculative formal call only |
|---|---:|---:|
| Count | 90 | 90 |
| Mean | 14.0551 ms | 1.3145 ms |
| Median | 1.4446 ms | 1.0890 ms |
| P95 | 42.4445 ms | 2.2386 ms |
| Task success | — | 90/90 = 1.0 |
| Extra native formal calls | — | 0 |

- Formal-only: median ΔT +0.5814 ms, median speedup **1.799×**; mean ΔT +12.7406 ms, mean speedup 8.2932×.
- Prefetch-to-stored: median 26.5174 ms, mean 34.4247 ms, P95 57.4278 ms.
- **Cold no-overlap** (`baseline native call` vs `prefetch wait + speculative formal call`): speculative cold mean 35.7392 ms, median 27.7469 ms, P95 58.9583 ms; median cold ΔT **−22.3994 ms** (worse), median cold speedup **0.0554×**. `coldNoOverlapSuccess` = **0/90** — without typing/model-overlap hiding the prefetch, every scenario was slower end-to-end in this in-process harness.

## Per-suite metrics

| Suite | Success | Baseline median | Speculative formal median | Formal median speedup | Prefetch median |
|---|---:|---:|---:|---:|---:|
| B01 git-log | 30/30 | 39.2947 ms | 1.7417 ms | **22.5617×** | 52.0321 ms |
| B02 | 30/30 | 1.1522 ms | 1.0235 ms | **1.1257×** | 24.8844 ms |
| B03 | 30/30 | 1.1924 ms | 0.7720 ms | **1.5446×** | 23.2986 ms |

- B01 baseline spawns git (~39 ms); hit reads `.git/HEAD`/ref with gitHead fast path (~1.7 ms). Correctness: identical stdout, zero extra native formal calls.
- B02 formal P95 2.2123 ms vs baseline 1.8578 ms (worse); B03 P95 1.0109 ms vs 1.9941 ms (better).
- Earlier runs: 180-line fixtures had negative read formal medians; 12000-line trial yielded 0 stored within 2 s (root cause not investigated). Session disposal + structuredClone reduced GC outliers.

## B07 cancellation protocol pilot (separate)

Command: `node benchmarks/runner/cancellation.mjs` → `benchmarks/reports/cancellation-inprocess.json`.

- 20 B07 trace scenarios through real draft/stats routes and plugin tools/execute wrappers (scheduler, read-reuse, git-reuse) over a temp fixture with a real git repo; gitPrefetchEnabled true.
- `draft.cancelled` simulated as busy snapshot `rawPhase:null` (phase-busy abort path, not native draft.cancelled).
- 20/20 observed transaction abort. For the 8 eligible prefetch traces (4 explicit `src/app.js` reads + 4 recent-commit git-log prompts), waited for stored prefetch + scheduler idle before cancel: 4/4 read entries stored, 4/4 git entries stored, **8/8 stored entries evicted** (`reuse.staleDrops` + `gitReuse.staleDrops`; cacheDropObserved=8/20). Remaining 12 had no stored read/git prefetch.
- Not a latency pair; no MCP/search cache paths; not live DSH evidence.

## Honest limits

This is an **in-process DSH-like harness**, not live DSH+model, not cross-platform CI, not §14 release evidence. It covers 90 paired + 20 cancellation-protocol = **110/300 touched; 190 not executed**. Formal-call savings depend on prefetch already being stored and hidden by typing/model latency; cold no-overlap results are worse for all 90 traces. No confidence intervals, real task success, real token/model cost, or live end-to-end typing/model-overlap measurements. **V1.0 is NOT achieved.**
