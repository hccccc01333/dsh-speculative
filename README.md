# dsh-speculative

A local, read-only speculative execution layer for DeepSeek Harness (DSH).

It watches what you are about to ask, predicts likely read-only tool calls, runs them in the background, and reuses the result when the real tool call arrives. Nothing here writes files, runs shell commands, or calls a model on its own.

> **Status:** **`1.1.0-dev`** — V1.1 development on top of the released `1.0.0` baseline. Developed as an ordinary installable DSH plugin under [`AGENTS.md`](AGENTS.md); academic 300-scenario studies are optional research, not release blockers. Product release evidence for 1.0.0 is recorded in [`research/product-release-evidence.json`](research/product-release-evidence.json); V1.1 requires fresh verification before release.

## What it actually speeds up

| You're doing | What the plugin does ahead of time | When the real call comes |
| --- | --- | --- |
| Reading a file | Prefetches it on draft input and model streaming | Serves it from cache after checking path/version/range |
| Searching the repo | Runs a small, read-only grep from the draft | Reuses the staged search after checking the pattern and workspace state |
| Looking at changes / listing files | Runs the matching read-only auxiliary tool | Reuses only exact, validated tool + arguments |
| Asking about recent commits | Prefetches `git log` on the shared scheduler | Reuses it after matching plan, limit, cwd and HEAD |
| Model is typing a tool call | Parses read-only tool-call deltas (`read`, `grep`, `glob`, `files.list`, `git.status/diff/show`) | Exact formal calls hit a short-lived preview cache |

Foreground tool calls preempt background speculation. Predicted results never become visible to the agent unless the real call matches and validation passes. The adapter also enforces a hard read-only boundary: shell/write tools are denied before authorization is considered.

## What's in the box

- **Interaction tracking:** draft revisions, intent parsing, model/tool lifecycle events, and revision-aware cancellation. Continuous typing still sends the latest eligible draft by a 900ms max wait while retaining the 350ms silent debounce.
- **Prediction:** rules, history, tool n-grams, local concept-expanded semantic matching, a trajectory predictor with per-tool argument memory, and local low-cost idle preparation (`src/interaction/idle-preparer.ts`, stable 1.5s after idle, cancelled by new typing/tool/model activity, one task per idle, cooldown 5s, no extra model call).
- **Planning & scheduling:** bounded task graphs, one shared scheduler for foreground/background work, budgets, and cooperative preemption.
- **Transactions:** staged results are committed only when final intent, revision, authorization and capabilities match. `committedResults` is consumed directly for read and git.log with fresh version/HEAD checks.
- **Caches:** read/git result reuse, opt-in exact grep reuse (`searchReuseEnabled`, off by default), short-lived stream preview cache, and budgeted `SpecBox` prewarm.
- **Attribution:** formal callId snapshots candidates at start; tool argument normalization and exact/range coverage classification; only a successful call actually served from verified evidence earns reward; same-source duplicates are auxiliary coverage, native/tool-failure/wrong/expired never rewarded; savedMs stays null until paired evidence.
- **Rollback:** every failure class maps to explicit cache/staging cleanup and native fallback.
- **Adaptive control:** UCB1 across strategy arms A0–A5, token/cost accounting from provided usage only, configurable prices, hard budgets, and an injectable model-assisted A4 adapter.
- **Dashboard & diagnostics:** aggregate stats, recent scheduler duration chart, sanitized task lifecycle details, prototype settings persistence, and redacted diagnostics export.

## Install / use

Install from the public GitHub repository into any DSH profile:

```powershell
# Optional: independent profile for testing
dsh --profile my-profile --from-default-profile sdk
dsh plugin --profile my-profile add github:hccccc01333/dsh-speculative
dsh --profile my-profile --dump-config   # should list dsh-speculative enabled: true
```

For the Desktop app, add it through the DSH plugin manager using the same package, or run `dsh plugin --profile desktop add github:hccccc01333/dsh-speculative`.

Disable with a profile overlay:

```yaml
- id: dsh-speculative
  config:
    enabled: false
```

Uninstall:

```powershell
dsh plugin --profile my-profile remove '@local/dsh-speculative'
```

Developer link mode is optional: in a local profile `package.json` use `"@local/dsh-speculative": "link:<absolute repo path>"` and list it in `dsh.profile.bundles`. Reload the plugin after code changes.

More help: [FAQ](docs/FAQ.md) · [Privacy](docs/PRIVACY.md). Typical development commands:

```powershell
node --test "test/*.test.mjs"        # 157 tests
node tools/release-evidence.mjs      # machine-readable V1 gate -> research/release-evidence.json
node benchmarks/runner/adaptive-longrun.mjs
node benchmarks/runner/paired.mjs
```

The independent headless profile used for live experiments is `speclive`, with overlay [`benchmarks/live/speclive.patch.yml`](benchmarks/live/speclive.patch.yml). A persistent stdio SDK profile `specsdk` + overlay [`benchmarks/live/specsdk.patch.yml`](benchmarks/live/specsdk.patch.yml) is scaffolded for lower-startup multi-turn experiments; `benchmarks/runner/sdk-smoke.mjs` verified initialize/query/status-idle against the real model; set `SDK_PATCH` to select the baseline overlay for paired pilots. The live paired runner enforces per-arm wall time and `--max-tokens` and `--max-tool-calls` budgets while streaming real usage and can price tokens with optional `--input-price`/`--output-price` USD per million.

## Configuration

All settings are optional; defaults are conservative. The main switches:

| Key | Default | What it does |
| --- | --- | --- |
| `enabled` | `true` | Master switch |
| `draftEnabled` / `prefetchEnabled` | `true` | Draft ingress and read prefetch/store |
| `gitPrefetchEnabled` | `true` | Git-log prefetch on draft hints |
| `streamPrefetchEnabled` | `true` | Model-stream read prefetch + read-only tool previews |
| `searchReuseEnabled` | `false` | Opt-in exact single-pattern committed grep reuse (TTL 3 s, max 64) |
| `sequenceEnabled` | `true` | Tool n-gram / trajectory prediction |
| `retainCompatibleJobs` | `true` | Keep identical in-flight read prefetch across draft revisions |
| `regionReuse` | `verified` | Range reuse: `off` / `shadow` / `verified` |
| `nextIntentMode` | `local` | Local next-intent prediction: `off` / `shadow` / `local` / `model` (model falls back when extra calls disabled) |
| `idlePrepare` | `true` | Low-cost local preparation after 1.5s stable idle |
| `proactiveHints` | `false` | Composer-dock suggestions; click fills editable draft only |
| `extraModelCallsPerTurn` | `0` | Hard per-turn extra model predictor budget |
| `networkPrediction` | `false` | Predictive network requests disabled |
| `persistentLearning` | `false` | Persist prediction history/counters; session intent memory stays in-memory |
| `maxPrefetch` / `prefetchTimeoutMs` | `2` / `3000` | Background concurrency and per-job timeout |
| `inFlightWaitMs` | `25` | Formal read may briefly wait for a matching in-flight prefetch (0 disables; caps at 200ms) |
| `searchReuseTtlMs` | `3000` | TTL for exact grep reuse |
| `tokenInputPricePerMillion` / `tokenOutputPricePerMillion` | `0` | USD prices used by `CostAccountant`; 0 leaves cost at 0 |
| `maxSessionTokens` / `maxSessionCostUsd` | `500000` / `5` | Hard per-session budgets; exceeding forces prediction off for a cooldown |
| `adaptiveBudget` | calls 2000, concurrent 4, depth 3, time 600000 ms | Adaptive controller budget dimensions |

The full list (31 keys) and ranges live in `readConfig` in [`index.js`](index.js) and the Settings table in [`docs/DETAIL.md`](docs/DETAIL.md). The dashboard's settings endpoint only accepts prototype preferences (`mode`, background concurrency 1–8, network/extra-model/local-learning flags) and never edits host DSH configuration.

## Repository layout

- `index.js` – Host plugin composition, routes, tool wrappers, stream/draft observers, accounting.
- `client.js` – DSH client extension: composer status and Plugins dashboard.
- `src/interaction`, `src/prediction`, `src/planning`, `src/execution`, `src/learning`, `src/verification` – core runtime.
- `test/` – Node test suite (157 tests, no external dependencies).
- `benchmarks/` – scenario library, runners, reports and the live `speclive` overlay.
- `docs/` – architecture, detailed behavior, roadmap, version ladder.
- `research/` – readiness audits, release gate evidence and decisions.

## Honest limits

- The predictive pieces are bounded local heuristics: curated concept groups for semantic ranking, per-tool argument memory for trajectory prediction, order-1..3 name transitions, and short TTL preview caches. They are not neural embeddings, a trained model, or versioned cache invalidation.
- A4 model-assisted prediction requires an explicitly injected provider. No provider is bundled and the default plugin does not enable A4.
- Token/cost accounting only records usage the host actually reports. Missing usage is never estimated. Default prices are zero.
- Engineering tests prove reuse correctness/invalidation/fallback under fixtures; cold no-overlap traces were slower. Real-model latency studies are optional performance research, not a product release blocker.
- The dashboard settings prototype writes a plugin-local file only when `auditFile` is configured; it does not override DSH host settings.
- Real live pilots/audit slices exist under `benchmarks/reports/` as supporting evidence. They show large model-run variance; no statistical-significance claim is made and none blocks product release.

## Release gate

The operator-approved product-first release standard is in [`AGENTS.md`](AGENTS.md). `npm run release:gate` writes [`research/release-evidence.json`](research/release-evidence.json) and exits non-zero unless these are real and present:

- package version `1.0.0`, local suite green;
- product evidence `research/product-release-evidence.json`: install / enable / disable / uninstall, real DSH core use, reuse correctness, intent-change adjustment, file-change invalidation, automatic fallback, no extra fees, bounded memory and usable UI;
- green hosted CI on Windows and Ubuntu;
- recorded operator approval for public release and README restyle.

The optional 300-scenario live paired study is research evidence only and is never required for release.

## License

MIT. See [`LICENSE`](LICENSE).
