# Paired in-process pilot — 2026-12-24

## What was run

```bash
node benchmarks/runner/paired.mjs
```

Report: `benchmarks/reports/paired-inprocess.json` (schema `paired-inprocess-pilot`).

- Catalog total: **300** (`benchmarks/scenarios.mjs`).
- Executed: **B01 (git-log) + B02 + B03 = 30+30+30 = 90 scenarios**; successful **90/90**, extra native formal calls **0**.
- Fixture: **3000 lines per file** (`fixtureLines: 3000`, ≈120 KB), plus a real temporary git repo with a committed fixture commit; configurable with `PAIRED_FIXTURE_LINES`.
- Skipped: B04–B10 (210 scenarios); reasons per suite in report.
- Harness: real `apply()` plugin wiring, fixture `fs.resolve/stat` provider Version, fixture `pwsh` executing real `git log -N --oneline`, real `read`; per-scenario session disposal; measurement waits for `scheduler.active===0 && queued===0`; `TransactionManager` staging uses `structuredClone`.
- Baseline: direct native `read` or `git log -N --oneline`.
- Speculative: draft POST triggers read/git prefetch; formal `read`/`pwsh` call is timed alone after prefetch stored and scheduler idle. Formal-call timing excludes prefetch wait.

## Latest combined metrics (90 scenarios)

| Metric | Baseline | Speculative formal call |
|---|---:|---:|
| Count | 90 | 90 |
| Mean | 14.3345 ms | 19.3929 ms |
| Median | 1.2993 ms | 1.2977 ms |
| P95 | 43.6808 ms | 60.0818 ms |
| Task success | — | 90/90 = 1.0 |
| Extra native formal calls | — | 0 |

- Combined mean `ΔT = −5.0584 ms` (spec slower), median `ΔT = −0.1421 ms`, median speedup **0.8971×**.
- Prefetch-to-stored: median **23.90 ms**, mean 87.71 ms, P95 237.62 ms (combined; see by-suite).

## Per-suite metrics

| Suite | Success | Baseline median | Speculative median | Median speedup | Prefetch median |
|---|---:|---:|---:|---:|---:|
| B01 git-log | 30/30 | 38.0715 ms | 53.7694 ms | **0.7081×** (slower) | 214.5614 ms |
| B02 | 30/30 | 1.0533 ms | 0.7769 ms | **1.3558×** (~26.2% reduction) | 21.8699 ms |
| B03 | 30/30 | 1.1624 ms | 0.7837 ms | **1.4831×** (~32.6% reduction) | 21.0207 ms |

## Findings

- Adding B01 changed the combined result from “read suites look better” to **overall slightly slower** (median speedup 0.897×, mean −5.06 ms). The honest overall conclusion for this pilot: **does not meet §14 median ≥20% latency reduction or no-regression goals.**
- Read suites B02/B03 improve their formal-call median (speedup ~1.36×/1.48×), but each still pays ~21 ms prefetch wait and their P95 is not uniformly improved (combined P95 60.08 ms vs 43.68 ms).
- B01 git-log reuse is **slower** than direct git log: each hit re-validates repository HEAD by spawning `git rev-parse HEAD` (≈35–40 ms process), while baseline `git log -N --oneline` is one spawn (~38 ms); cached payload saves output parsing but adds validation spawn + git-reuse overhead, yielding median 53.77 ms vs 38.07 ms. Prefetch for git takes ≈215 ms. Correctness/reuse works (30/30 identical output, zero extra native formal calls), latency benefit does not.
- Earlier 3000-line B02+B03-only results (no B01) improved formal-call mean/median after per-session disposal; those are a read-only subset, not the full 90-scenario result.
- Size sensitivity: 180-line fixtures showed negative read formal-call median; 3000-line fixtures improved read medians; a 12000-line trial yielded 0 stored within 2 s (root cause not investigated).

## Honest limits

This is an **in-process DSH-like harness**, not live DSH+model, not cross-platform CI, not §14 release evidence. It covers 90/300 scenarios; 210 are skipped for unimplemented paths. Timing excludes typing/model overlap and counts prefetch wait separately; no confidence intervals or real token/model cost. **V1.0 is NOT achieved.** Next work: avoid per-hit git HEAD process spawn (provider/version-based git state validation), reduce prefetch wait/P95, execute more suites and run live DSH paired sessions.
