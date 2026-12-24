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
- **New this round:** `gitHead` in `src/git-log.js` now reads `.git/HEAD` + loose/packed refs directly (walking up parent dirs and supporting worktree gitdir pointers), falling back to `git rev-parse --verify HEAD` only when file parsing fails. This removes a git process spawn from every git-log reuse hit and git prefetch validation. A missing/non-directory cwd returns null; nested subdirectory lookup is tested.
- Baseline: direct native `read` or `git log -N --oneline`.
- Speculative: draft POST triggers read/git prefetch; formal `read`/`pwsh` call is timed alone after prefetch stored and scheduler idle. Formal-call timing excludes prefetch wait.

## Latest combined metrics (90 scenarios)

| Metric | Baseline | Speculative formal call |
|---|---:|---:|
| Count | 90 | 90 |
| Mean | 13.6912 ms | **1.1861 ms** |
| Median | 1.3943 ms | **0.8810 ms** |
| P95 | 41.0676 ms | **2.3259 ms** |
| Task success | — | 90/90 = 1.0 |
| Extra native formal calls | — | 0 |

- Mean `ΔT = +12.5050 ms`; mean speedup 8.7168× (dominated by git-log spawn savings).
- Median `ΔT = +0.6086 ms`; median speedup **1.8726×** (~36.8% median formal-call reduction).
- P95 speedup 26.14× (combined; B02 P95 is still slightly worse than its baseline).
- Prefetch-to-stored: median **24.58 ms**, mean 32.98 ms, P95 55.01 ms (combined; additional wait excluded from formal-call metric).

## Per-suite metrics

| Suite | Success | Baseline median | Speculative median | Median speedup | Prefetch median |
|---|---:|---:|---:|---:|---:|
| B01 git-log | 30/30 | 38.6944 ms | 1.6453 ms | **23.5182×** | 52.8375 ms |
| B02 | 30/30 | 1.0966 ms | 0.7913 ms | **1.3857×** (~27.8% reduction) | 22.8100 ms |
| B03 | 30/30 | 1.0489 ms | 0.7033 ms | **1.4915×** (~32.9% reduction) | 21.9888 ms |

Per-suite P95:
- B01: baseline 42.37 ms → speculative 2.22 ms (huge improvement; baseline spawns git, hit reads files directly).
- B02: baseline 2.03 ms → speculative 2.66 ms (**worse**).
- B03: baseline 1.75 ms → speculative 0.88 ms.

## Findings

- Previous round's B01 regression (53.77 ms hit because every hit spawned `git rev-parse HEAD`) is fixed for the normal loose-ref/packed-ref/detached case: git-log reuse hit median dropped to 1.65 ms, speedup 23.52×, with identical output and zero extra native formal calls. If `.git` layout cannot be parsed, fallback `git rev-parse` still applies.
- Combined formal-call mean/median/P95 all improve strongly in this pilot, and read suites also show median improvement. **However the formal-call metric excludes prefetch wait (~24.6 ms combined median; ~52.8 ms git, ~22 ms reads),** and B02 P95 is slightly worse. End-to-end user latency including drafting/typing overlap, prefetch wait, model latency, and real DSH scheduling is not measured.
- Earlier 180-line fixtures showed negative read-suite median speedup; 3000-line fixtures improved read medians; a 12000-line trial yielded 0 stored within 2 s (root cause not investigated).

## Honest limits

This is an **in-process DSH-like harness**, not live DSH+model, not cross-platform CI, not §14 release evidence. It covers 90/300 scenarios; 210 are skipped for unimplemented paths. Timing excludes typing/model overlap and counts prefetch wait separately; no confidence intervals or real token/model cost, no real user task-success evaluation. **V1.0 is NOT achieved.** Next work: end-to-end/live DSH measurements including prefetch wait, B02 P95, more suites, and the remaining V0.4–V0.9 gaps.

## B07 cancellation protocol pilot (separate from latency pairs)

Command: `node benchmarks/runner/cancellation.mjs` -> `benchmarks/reports/cancellation-inprocess.json`.

- Ran 20 B07 trace scenarios through the real draft/stats routes and plugin tool-execution wrappers (scheduler, read reuse, git reuse) over a temp fixture with a real git repo.
- `draft.cancelled` is simulated as a busy draft snapshot (`rawPhase:null`) because the public draft route has no explicit cancel event type; it exercises the phase-busy abort path, not a native `draft.cancelled` event.
- Result: **20/20 traces observed at least one transaction abort**.
- For the 8 scenarios whose first draft has a prefetch candidate (4 explicit `src/app.js` reads, 4 project recent-commit git-log prompts), the runner waits until the first prefetch is stored and the scheduler is idle before sending the cancel step. Result: **4/4 read prefetch entries stored, 4/4 git prefetch entries stored, 8/8 stored entries evicted** (`reuse.staleDrops` + `gitReuse.staleDrops` each increased; overall `cacheDropObserved=8/20`). Read and git `expectPrefetchedCacheDrop` are verified for these 8 traces.
- The remaining 12 traces had no stored read/git prefetch before cancellation (`cacheDropObserved=0` for them). This pilot does not cover MCP/search caches or every B07 variant.
- This is not a latency pair, not counted in the 90 paired scenarios above, and not live DSH evidence. Total catalog coverage remains 90 paired + 20 cancellation-protocol = 110/300 touched; 190 not executed.
