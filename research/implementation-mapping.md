# V0.0 — Plan-to-Prototype Implementation Mapping

Date: 2026-12-24

This maps the new plan's technical areas and upstream list to the existing `@local/dsh-speculative@1.0.0` JavaScript prototype. "Prototype" means local original code already exists but is not a verified upstream port. It does not mean the new plan's milestone is complete.

## Plan modules → current implementation

| Plan area | Existing files/features | Status vs new plan | Gap |
|---|---|---|---|
| `interaction/` — draft observer, revision manager, event envelope | `client.js` DraftProbe (`useInput`: `draft`, `draftRev`, `phase`), `index.js` `/api/speculative/draft`, `src/draft-store.js`, `src/draft-ingress.js` | Partial prototype | Events are HTTP drafts + hashed audit, not typed `InteractionEvent`/`EventEnvelope`; no `draft.submitted`/`agent.started`/`tool.started` unified bus; cursor/IME unavailable publicly |
| `prediction/` — multi-strategy predictors/fusion | `src/intent-rules.js` rules/history, `src/sequence-predictor.js` N-gram, `src/feedback.js` weights/threshold; `src/intent-graph.js` | Partial | No unified async `Predictor` protocol, LLM/Semantic predictors, calibrated fusion, or persisted prediction history |
| `planning/` — DAG, diff, shared tasks | `src/intent-graph.js` branch/task probabilities, dependencies; `src/draft-ingress.js` summary | Data-only partial | Tasks always `planned`; no scheduler, graph diff/invalidation, READY state check, or execution |
| `execution/` — tool adapter, registry, scheduler, cache | `index.js` + `src/reuse.js` + `src/git-reuse.js` + `src/prefetch.js` + `src/git-prefetch.js`; `src/store.js`; `src/version.js` | Partial | Only local `read` and whitelisted `git log --oneline`; no general `DshToolAdapter` interface, no `files.list`/`files.search`/git status/diff/show execution, no general priority scheduler/budget |
| `verification/` — transaction manager/commit | none beyond read-only cache revalidation | Not implemented | No staged speculative transaction or final-intent validation; write operations remain out of scope |
| `learning/` — online policy/utility/budget | `src/feedback.js` per-session/source weights + learned threshold; `bench/policy.mjs` synthetic evaluation | Heuristic partial | No LinUCB/Contextual Bandit, utility model with latency/cost, hard budgets, automatic mode downgrade, or real-user evaluation |
| `storage/` — history/upstream | In-memory `ReuseStore`, `DraftStore`, `ReadHistory`, predictor tables, command store; optional local JSONL audit | Partial | No SQLite/DSH persistence adapter for `prediction_history`; memory lost on restart |
| `adapters/dsh/` — tool adapter isolation | Direct calls in `index.js` to public `ctx.tools`, `workingDirectory`, `fs`, `connection` | Not extracted | Adapter interfaces are conceptual; current code is coupled directly to DSH services (verified for rc.5) |
| `ui/` — native UI | `client.js`: draft probe, composer status indicator, read-only `plugins.tab` Speculative dashboard | Partial | No settings/controls panel, no diagnostics export UI, no interactive detail breakdown or copyable config; dashboard is read-only aggregate |
| `benchmarks/` — 300 scenarios/paired runs | `bench/run.mjs` microbenchmarks, `bench/policy.mjs` synthetic simulation | Not built | No scenario library datasets/traces/runner/reports, no paired DSH baseline-vs-speculative latency measurement |

## Upstream list → local status

| ID | Upstream | Local status (as of V0.0 audit) | Evidence / caveat |
|---|---|---|---|
| UP-001 | Speculative Interaction Agents | Prototype-like incremental draft capture + cancellation | Not an upstream code port; no async interaction protocol |
| UP-002 | speculative-tools | Prototype N-gram/history/TTL reuse fragments | Independent JS code; upstream MIT verified but not imported |
| UP-003 | PredGen | None | No remaining-input/potential-intent predictor |
| UP-004 | LLMCompiler | Data-only intent graph | No DAG executor/scheduler; not a port |
| UP-005 | Speculative Actions | None (read-only cache revalidation only) | No transaction stage/commit/rollback |
| UP-006 | PASTE | Streaming argument prefetch precursor only | No learned tool dependency patterns; upstream license/code pending and high risk |
| UP-007 | SPORK | Streaming prefetch while assistant streams | No inference/tool overlap scheduler |
| UP-008 | SHANKS | Draft/stream prefetch are independent hooks | No unified interleaving event bus |
| UP-009 | SpecAgent | None | No multi-step trajectory prediction |
| UP-010 | StreamRAG | Partial streaming file prefetch | No semantic retrieval/knowledge base |
| UP-011 | SpecBox | None | No sandbox/resource prewarming |
| UP-012 | Contextual Bandit | Per-session smoothed weights/threshold, synthetic policy evaluation | Not LinUCB/contextual bandit |
| UP-013 | Incremental computation | Hash/version invalidation + draft state revision | No dependency graph diff/local invalidation |
| UP-014 | Content-addressed cache | SHA-256 content verification + provider FsVersion | Not a general content-addressed store; memory-keyed cache |
| UP-015 | CPU speculative execution | Branch-like speculative read + safe fallback/cancel | Read-only only; no write rollback |

## New-plan task interpretation

The prototype already demonstrates feasibility for parts of the new plan's early stages, but the new plan's stricter requirements (TypeScript, research manifest, typed events, predictor protocol, 300 benchmarks, transaction/bandit/trajectory, UI controls) are not met yet. The V0.0 task tracker is `research/v0-task-tracking.yaml`; next-stage work should preserve the 132-test baseline and avoid claiming imported implementations that do not exist.
