> **2026-12-25 product-first revision:** This file is retained as research history. The operator-approved development/release standard is now `AGENTS.md`; 300-scenario paired studies and statistical significance are optional research, not product release blockers. The machine gate `tools/release-evidence.mjs` now evaluates product lifecycle/core/correctness/fallback/cost/memory/UI evidence.

# V1.0 Release Gate Assessment

Date: 2026-12-25
Decision: **NO-GO — V1.0 is not released.** Package version remains `0.9.0-dev`. The historical `v1.0.0` tag is prototype history only and is not plan-V1.0 acceptance.

## Evidence used

- Local suite: `node --test "test/*.test.mjs"` → **141 tests / 141 passed / 0 failed** (Node v24.19.0, Windows local).
- **Hosted CI GREEN:** GitHub Actions run `51724719409` on commit `818bf77` — `Node 24 on windows-latest`: success; `Node 24 on ubuntu-latest`: success. Evidence: [`research/ci-evidence.json`](ci-evidence.json). Earlier runs failed on a POSIX path separator assertion and Windows 8.3 temp-path alias rejection in git-reuse; both fixed (`test/git-log.test.mjs`, `src/git-reuse.js`).
- File-backed dashboard settings persistence verified: [`test/dashboard-settings.test.mjs`](../test/dashboard-settings.test.mjs) writes to `dashboard-settings.json` beside an absolute configured audit path, reloads in a fresh plugin instance, verifies exact on-disk JSON, and verifies malformed JSON falls back to defaults. Memory-only mode remains covered in `test/wiring.test.mjs`.
- Paired in-process pilot: `benchmarks/reports/paired-inprocess.json` — 90/300 scenarios (B01–B03), fixture tools; NOT live DSH+model evidence.
- Cancellation pilot: `benchmarks/reports/cancellation-inprocess.json` — 20 B07 traces in-process.
- Synthetic adaptive long-run: `benchmarks/reports/adaptive-longrun.json` — 5000 paired synthetic steps; NOT real traffic.

## Gate table

| Gate | Required for V1.0 | Observed | Status |
|---|---|---|---|
| Implementation V0.1–V0.9 dev | Features implemented and tested | V0.1–V0.9 implementation milestones complete in dev per VERSION_LADDER; 141 local tests and hosted Windows/Ubuntu CI green; known bounded heuristics (concept semantic, argument memory, SpecBox/stream preview TTL, UCB1 alternative) | **PASS for dev implementation scope** |
| Settings persistence | File-backed save/reload/fallback | Verified by `dashboard-settings.test.mjs` | **PASS** |
| Hosted CI/compatibility | Hosted cross-platform CI green | GitHub Actions run 51724719409 success on windows-latest + ubuntu-latest Node 24; Node 22/DSH host matrix not covered | **PASS for Node24 Windows/Ubuntu; broader matrix not done** |
| Live browser/desktop verification | Real click/copy/download + long real-session diagnostics export | Not performed. CUA capability check only: Windows accessibility/screenshot true, systemInput false, browser false; user's active DSH conversation was not driven. | **FAIL / not done** |
| Scenario coverage | 300 paired scenarios B01–B10 live DSH+model | In-process 90 paired + 20 B07 cancellation = 110/300 touched; no live DSH+model run; `v1-live-paired.json` absent | **FAIL** |
| Suitable-case latency improvement | Median reduction ≥20% end-to-end with real DSH+model/typing overlap | Formal-call-only median speedup 1.799× in-process; cold no-overlap median slower (27.75 ms vs 1.445 ms, coldNoOverlapSuccess 0/90). No live overlap evidence. | **FAIL** |
| No meaningful regression | No significant degradation on supported cases | B02 formal P95 slightly worse in pilot; cold no-overlap all 90 slower | **FAIL** |
| Correctness/cache safety | Identical results, invalidation safe | 90/90 identical in-process; B07 4/4 read + 4/4 git evicted; unit tests for version/digest/HEAD/stale/drop; no live fault/invalidations across 300 | **Partial evidence only** |
| Real token/cost accounting | Real extra model/token/cost measured and bounded | CostAccountant records only provided usage, configurable prices; hard token/cost budgets; default prices 0 and host may omit usage; no real live model usage measured | **Mechanism implemented; live evidence FAIL** |
| Live DSH+model E2E | Real desktop DSH/model paired transcript | None; all latency measurements in-process fixture harness | **FAIL** |
| Release governance | Operator approval for public release + README restyle | Repository private; no `research/operator-approval.json`; README restyle not done | **FAIL / not approved** |

## Required work before reconsidering V1.0

1. Live DSH + real model paired experiments across full 300-scenario coverage (B01–B10), measuring end-to-end latency with typing/model overlap, confidence intervals, per-suite P50/P95, task success and actual token/model cost where host provides usage. Artifact target: `benchmarks/reports/v1-live-paired.json`.
2. Real browser/desktop verification of click/copy/download and real long-session diagnostics export. Artifact target: `benchmarks/reports/v1-browser-verification.json`.
3. Additional compatibility matrix if claimed (Node 22/DSH host versions); current hosted CI green only Node 24 on Windows/Ubuntu.
4. Operator explicit approval for public release and README restyle (`research/operator-approval.json`).
5. Re-evaluate cold-start regression and conservative auto-downgrade on real overlap traces; do not report the in-process pilot as §14 passed.

Until then this repository is a **development prototype**, version `0.9.0-dev` unreleased, V1.0 NO-GO.

## Machine-readable gate

Run `npm run release:gate` (or `node tools/release-evidence.mjs`). It writes [`research/release-evidence.json`](release-evidence.json) and currently reports **NO-GO**, missing: final `1.0.0` version, live DSH+model 300-scenario paired evidence, live browser verification. Passing checks: local tests **141/141**, hosted CI green, operator approval recorded (`operator-approval.json`). In-process and synthetic reports are rejected as live evidence. Independent headless profile `speclive` installed `@local/dsh-speculative`; overlay at `benchmarks/live/speclive.patch.yml`; real smoke test blocked only by missing `OPENDESIGN_GO_API_KEY` in CLI credentials.

## First live paired pilot (2026-12-25, not release evidence)

- Runner: `benchmarks/runner/live-paired.mjs`; independent profile `speclive` with credentials store enabled via overlay; real provider `opendesign-go` / `deepseek-v4.1-flash-eco-1214`.
- Scenario B01-001 ran both arms: treatment (plugin on) completed in 26085 ms, baseline (plugin disabled) completed in 26038 ms; paired speedup 0.998x.
- Actual reported usage: treatment 11468 input / 945 output / 94333 total / 81920 cache-read tokens; baseline 1199 input / 870 output / 94101 total / 92032 cache-read tokens. Both made 2 tool calls.
- Final prose differed in wording, so strict identicalFinal=false; coverage is 1/300. This is genuine live DSH+model evidence but a single pilot, not V1 acceptance. Wall time includes ~15 s headless process startup; no claim of >=20% end-to-end improvement.
- Report: [`benchmarks/reports/v1-live-pilot.json`](../benchmarks/reports/v1-live-pilot.json). The gate artifact `benchmarks/reports/v1-live-paired.json` remains absent.

## Second live paired attempt (B02-013, 2026-12-25)

- After fixing runner tool-call parsing (`tool` field), reran B02-013 on real package.json:
  - treatment completed in **65,433 ms**, 11 tool calls (`pwsh,glob,read,...`), actual usage 317,775 total tokens.
  - baseline timed out at the 150,000 ms cap after 38 tool calls, actual recorded usage 1,213,439 total tokens; baseline.completed=false.
- Earlier same-scenario attempt with old parser: treatment 55,551 ms / baseline 58,949 ms, but both used different token counts (225,183 vs 313,142) and final wording differed.
- Conclusion: real model runs have high variance and can loop; timeout outcome is not a valid speedup. Report v2 kept at `benchmarks/reports/v1-live-pilot-b02-v2.json`; it is not V1 release evidence. Need a controlled harness with deterministic tool scenarios / warm session to make paired comparison meaningful, plus budgets to bound model cost.

## Live headless audit slice (B02-013 treatment)

The independent headless treatment run appended real plugin audit events recorded at 2026-12-25T08:30Z, preserved in [`benchmarks/reports/v1-live-audit-b02.json`](../benchmarks/reports/v1-live-audit-b02.json): stream grep/read/glob parsing, an outside-workspace read correctly filtered, and a real `stream-preview-hit` for `glob` (hashed target). This confirms the V0.6 generic stream preview path fires under a real DSH headless model run, beyond in-process fixtures. It is supporting audit evidence, not a 300-scenario/browser release artifact.

## First SDK stdio paired pilot (B01-001, not release evidence)

- Persistent SDK runtime (`specsdk` profile) with treatment overlay vs `specsdk-baseline.patch.yml` (plugin disabled).
- Treatment: init 11,530 ms, query elapsed 21,390 ms, total 32,920 ms; 3 `pwsh` calls; actual usage 104,342 total tokens (12,578 input / 1,012 output / 90,752 cache-read); completed.
- Baseline: init 7,907 ms, query elapsed 21,670 ms, total 29,577 ms; 2 `pwsh` calls; actual usage 105,528 total tokens (1,909 input / 1,347 output / 102,272 cache-read); completed.
- Query-elapsed speedup 1.013x; total wall speedup 0.899x; prose outputs differed. Single pilot only; init variance dominates total wall. Report: `benchmarks/reports/v1-sdk-pilot-b01.json`.

## SDK persistent paired runner pilot (B01-001, second SDK run)

- Added `benchmarks/runner/sdk-paired.mjs`: starts one persistent SDK runtime per arm, runs real `session/query` per scenario with fresh session ids, reads assistant text/usage/tool events until running→idle, enforces per-query timeout and total token budget, supports resume/intermediate reports, bootstrap CI.
- Single pilot run: treatment query 15,754 ms with 2 tools and 70,254 tokens; baseline query 39,235 ms with 7 tools and 216,956 tokens; both completed, prose differs. Single-sample speedup 2.490× is dominated by nondeterministic model tool-loop variance and is NOT evidence of >=20% reliable improvement. Report `benchmarks/reports/v1-sdk-paired-pilot-b01.json`.

## SDK three-scenario pilot B01-001..003 (not release evidence)

- B01-001: treatment 11,173 ms / 1 tool / 68,314 tokens; baseline 23,898 ms / 4 tools / 145,558 tokens; both completed.
- B01-002: treatment hit token budget at 186,604 tokens in 29,630 ms; baseline at 229,124 tokens in 31,544 ms; both marked usageExceeded/completed=false (re-run report `v1-sdk-budget-pilot-b01-002.json` records accurate elapsed/usage).
- B01-003: treatment 17,126 ms / 2 tools / 102,622 tokens; baseline 15,247 ms / 2 tools / 103,585 tokens; both completed.
- Coverage 3/300; only 2/3 paired completed. Two-sample median speedup 1.514x with bootstrap CI [0.890, 2.139], too small/wide; prose outputs differ. Runner now preserves elapsed/usage/tool data on budget/timeout failure rows. Reports `v1-sdk-paired-b01-3.json`, `v1-sdk-budget-pilot-b01-002.json`.

## Own specweb startup check (live UI reachability only)

- Created independent profile `specweb` from web template, installed `@local/dsh-speculative`; overlay `benchmarks/live/specweb.patch.yml` (credentials/model route). Started `dsh --profile specweb ... --no-open --host 127.0.0.1 --port 53921`; server printed authenticated URL; HTTP GET returned **200**, HTML length 51,726 bytes, correct content-type. Temp server stopped after check. Report `benchmarks/reports/v1-specweb-startup.json` (token omitted).
- Live browser click/copy/download/diagnostics still false: CUA `browser:false`; only visible Edge window is the user's active multi-tab window, not ours, so it was not driven. Startup check is NOT browser verification.
