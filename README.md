<p align="center">
  <img src="showcase/banner.svg" alt="DSH Speculative — Prepare ahead. Reuse only when it still matches." width="100%">
</p>

<h1 align="center">DSH Speculative</h1>

<p align="center">
  <strong>Prepare ahead. Reuse only when it still matches.</strong>
</p>

<p align="center">
  A local, read-only predictive acceleration plugin for DeepSeek Harness.<br>
  Predicts likely file reads, git logs and search previews while you type or while the model streams a tool call.<br>
  <sub>Wrong, stale or mismatched work is dropped. DSH native tools always run as the fallback.</sub>
</p>

<p align="center">
  <a href="https://github.com/hccccc01333/dsh-speculative/releases/tag/v1.1.0-product"><img alt="GitHub Release" src="https://img.shields.io/github/v/release/hccccc01333/dsh-speculative?style=flat-square&amp;logo=github&amp;logoColor=white&amp;color=2f6fed"></a>
  <img alt="Tests" src="https://img.shields.io/badge/tests-166%20passed-2eaa72?style=flat-square&amp;logo=githubactions&amp;logoColor=white">
  <img alt="DSH" src="https://img.shields.io/badge/DSH-0.3.0--rc.2%2B-2f6fed?style=flat-square">
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/github/license/hccccc01333/dsh-speculative?style=flat-square&amp;logo=opensourceinitiative&amp;logoColor=white&amp;color=2eaa72"></a>
</p>

<p align="center">
  <a href="https://github.com/hccccc01333/dsh-speculative/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/hccccc01333/dsh-speculative?style=social"></a>
  <a href="https://github.com/hccccc01333/dsh-speculative/network/members"><img alt="GitHub forks" src="https://img.shields.io/github/forks/hccccc01333/dsh-speculative?style=social"></a>
  <a href="https://github.com/hccccc01333/dsh-speculative/issues"><img alt="Issues welcome" src="https://img.shields.io/badge/issues-welcome-ff69b4?style=flat-square&amp;logo=github&amp;logoColor=white"></a>
</p>

<p align="center">
  <a href="README.zh.md">简体中文</a> · <a href="https://github.com/hccccc01333/dsh-speculative/releases/tag/v1.1.0-product">Release v1.1.0</a> · <a href="docs/FAQ.md">FAQ</a> · <a href="docs/PRIVACY.md">Privacy</a>
</p>

<p align="center">
  <a href="#why-this-plugin">Why</a> · <a href="#how-it-works">How it works</a> · <a href="#quick-start">Install</a> · <a href="#main-capabilities">Features</a> · <a href="#modes">Modes</a> · <a href="#settings">Settings</a> · <a href="#known-limits">Limits</a>
</p>

> **TL;DR** — DSH is about to call a read-only tool. DSH Speculative has already prepared the likely result in the background. If the real call still matches path, arguments, permissions, workspace and version, the result is reused; otherwise the native tool runs. No writes, no shell, no auto-send, no extra model calls by default.

---

## Why this plugin

Tool calls spend real time on local I/O: reading a file, checking recent commits, grepping a symbol, listing a folder. When the next request is already clear from your draft or the model's streamed tool arguments, waiting for that I/O is wasted time.

DSH Speculative turns that waiting into useful preparation **without changing the result of the tool call**. It is not a faster model and not an autonomous coding agent. It saves local read-only tool execution time when preparation finishes in time.

## How it works

1. **Observe** — draft text, revisions, model stream frames and formal tool lifecycle events.
2. **Predict** — rules + history + tool trajectories + local intent memory. Nothing is sent to an external service.
3. **Prepare** — at most a few bounded, read-only tasks on one shared foreground/background scheduler.
4. **Verify** — path, workspace, tool definition, arguments, file version/digest or HEAD, range completeness, intent/revision.
5. **Reuse or fall back** — a valid hit is returned to the matching formal call; anything else falls back to DSH native.

Foreground calls preempt background speculation. The speculation guard denies shell/write tools before any approval is considered.

## Quick Start

### Install from GitHub (recommended)

```powershell
# Optional: use an isolated profile first
dsh --profile my-profile --from-default-profile sdk
dsh plugin --profile my-profile add github:hccccc01333/dsh-speculative
dsh --profile my-profile --dump-config
```

The last command should list `dsh-speculative` with `enabled: true`.

Desktop users can add the same GitHub package from the DSH plugin manager, or run:

```powershell
dsh plugin --profile desktop add github:hccccc01333/dsh-speculative
```

No environment variables and no local checkout path are required.

### Disable or uninstall

Disable in the plugin manager, or add this to a profile overlay:

```yaml
- id: dsh-speculative
  config:
    enabled: false
```

Uninstall:

```powershell
dsh plugin --profile my-profile remove '@local/dsh-speculative'
```

Uninstalling does not automatically delete optional `.state` data files; remove them manually if desired. See [FAQ](docs/FAQ.md) for troubleshooting.

## Main capabilities

| Area | What it actually does |
| --- | --- |
| **Draft prediction** | Reads draft input, normalizes paths, prefetches likely `read`, `git.log`, `git.status/diff/show`, `grep`, `glob` previews. Continuous typing still sends the latest eligible draft by a 900ms max wait while retaining 350ms debounce. |
| **Stream prediction** | Parses read-only tool-call deltas while the model streams and prepares exact short-lived previews for `read`, `grep`, `glob`, `files.list`, `git.status/diff/show`. |
| **Compatible job retention** | New draft revisions keep identical in-flight read work instead of restarting it, and cancel work that is no longer compatible. |
| **Bounded in-flight sharing** | A formal `read` may wait up to 25ms (`inFlightWaitMs`, 0–200) for a matching in-flight prefetch; then the normal validation decides reuse. |
| **Read reuse** | Exact and verified range projection; multiple verified cached fragments can be joined with overlap dedupe. Gaps or conflicting overlaps fall back to native. |
| **Git reuse** | `git log` reused only for the same cwd, format, limit and HEAD; other git previews require exact validated arguments. |
| **SWAN range policy** | L0 exact hinted range, L1 adjacent extension, L2 bounded 128-line blocks, L3 small file full read (≤96KiB), plus L4 up to one likely related test/spec file. Large files are never prefetched whole. |
| **Local intent memory** | Per-session compact memory across coding, learning, docs, papers, fiction, data, product and daily topics. Handles corrections, topic switches, expiry, feedback and clear; no invented intent when context is missing. |
| **Idle preparation** | After 1.5s stable idle, predicts and prepares at most one low-cost item; cancels immediately on typing, submission, tool/model or session activity. |
| **Proactive next-step hints** | Off by default. When enabled in Dashboard, shows up to 3 high-confidence suggestions only on an empty composer. Click fills an editable draft via `inputActions.setDraft`; never auto-sends. |
| **Attribution & learning** | Formal call id snapshots candidates; only a successful call actually served by verified evidence earns reward. Native/tool-failure/wrong/expired never rewarded. Accepted suggestions update local preference counts. |
| **Dashboard** | Work overview, current predictions with source and status, personalization settings, privacy/learning controls, scheduler/task diagnostics and duration chart. |
| **Safety & rollback** | Read-only adapter, budgets, timeouts, cancellation, version/HEAD checks, explicit cleanup and automatic native fallback. |

## Modes

Dashboard presets apply to the running plugin immediately:

| Mode | Prefetch concurrency | Idle preparation | Proactive hints |
| --- | ---: | --- | --- |
| Conservative | 1 | off | off |
| Balanced (default) | 2 | on | off |
| Aggressive | 4 | on | turned on in UI |

Extra model calls, network prediction and cross-session persistent learning stay off by default; Aggressive never enables them behind your back.

## Settings

All optional. Full list and defaults live in `readConfig` in [`index.js`](index.js).

| Key | Default | Purpose |
| --- | --- | --- |
| `enabled` | `true` | Master switch |
| `regionReuse` | `verified` | `off` native only · `shadow` audit only · `verified` serve validated ranges |
| `idlePrepare` / `nextIntentMode` | `true` / `local` | Local idle preparation; `off` disables, `shadow` counts only, `model` falls back local without budget |
| `proactiveHints` | `false` | Composer next-step suggestions |
| `retainCompatibleJobs` | `true` | Keep identical in-flight read work across revisions |
| `inFlightWaitMs` | `25` | Hard cap for a formal read waiting on matching in-flight work |
| `searchReuseEnabled` | `false` | Exact grep reuse (TTL 3s, off by default because TTL is not a freshness proof) |
| `extraModelCallsPerTurn` | `0` | Hard per-turn extra model predictor budget |
| `networkPrediction` / `persistentLearning` | `false` / `false` | Predictive networking / persisted behavior learning |
| `auditFile` | `''` | Optional local audit/state location |

## Data and Privacy

- The plugin performs read-only operations only. It never writes project files, never runs shell commands and never sends messages on its own.
- Intent memory stays in session memory by default, expires after 30 minutes and clears when the session is disposed or the plugin is disabled. It does not store hidden model reasoning, file contents or full tool results.
- Dashboard → **Clear learned preferences** or `POST /api/speculative/privacy/clear` clears local preference counters and current predictions.
- Audit entries carry hashed targets only; diagnostics export recursively redacts sensitive fields.
- Optional `.state` files are written only when `auditFile` is configured. SQLite prediction history requires explicit `persistentLearning=true`.
- No external model provider is bundled; A4 model-assisted prediction is unavailable by default.

Read the full [Privacy Notice](docs/PRIVACY.md).

## Verification

- **158 / 166 tests pass** with `node --test "test/*.test.mjs"`.
- Product release gate: `node tools/release-evidence.mjs` → **GO** for `1.1.0`, missing `[]`.
- Hosted CI green on Node 22/24 × Windows/Ubuntu for release commit `354de24` (run `51782709489`).
- Clean profile `specinstall11` installed `1.1.0` from GitHub and composed `dsh-speculative enabled: true`.
- Real DSH stdio SDK smoke returned an assistant response with actual usage; independent `specweb` startup served an authenticated page over HTTP.
- Release review with complete/partial/host-limited breakdown: [`research/v1.1-release-review.md`](research/v1.1-release-review.md).

## Known limits

- This is a lightweight local implementation, not a trained model or a paper reproduction. Intent prediction uses rules, session feedback and tool trajectories.
- Range tiers use fixed size/hint thresholds today; they are not yet adapted from historical hit rate or resource pressure.
- Multi-segment reuse only joins verified cached pieces. A missing gap falls back to native, whose result is then cached; there is no separate background gap-fetch before fallback.
- Proactive hints use confidence ≥ 0.6, empty-draft and enable-switch gating; there is no full three-layer evidence-freshness proof or per-N-turn throttling yet.
- Personalized feedback is local; cross-session persistent learning stays off by default and is not fully built out.
- Dashboard overview counters are cumulative/session-scoped, not reset by calendar day.
- Real screenshots and human visual/aesthetic review have not been done. UI is covered by deterministic client render tests, authenticated own-`specweb` HTTP startup, and DSH theme-token checks.
- A 300-scenario live paired study is optional performance research and is not a release blocker.

## Documentation

- [FAQ and troubleshooting](docs/FAQ.md)
- [Privacy Notice](docs/PRIVACY.md)
- [Release review V1.1](research/v1.1-release-review.md)
- [Product release evidence](research/product-release-evidence.json)
- [Architecture / detailed notes](docs/ARCHITECTURE.md)
- [Contributing](CONTRIBUTING.md)

## Contributing & feedback

Issues and reproducible bug reports are welcome on [GitHub Issues](https://github.com/hccccc01333/dsh-speculative/issues). Keep predictions read-only, keep native fallback intact, add a behavior test for every new configuration flag, and never claim an unverified capability as complete.

## License

[MIT](LICENSE)
