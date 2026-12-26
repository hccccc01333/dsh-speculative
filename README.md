<p align="center">
  <img src="showcase/banner.svg" alt="DSH Speculative — Prepare ahead. Reuse only when it still matches." width="100%">
</p>

<h1 align="center">DSH Speculative</h1>

<p align="center">
  <strong>Prepare ahead. Reuse only when it still matches.</strong>
</p>

<p align="center">
  A local, read-only predictive acceleration plugin for DeepSeek Harness.<br>
  Predicts likely next needs and read-only tool work, turns high-value needs into evidence plans, and prepares them ahead of time.<br>
  <sub>Wrong, stale or mismatched work is dropped. DSH native tools always run as the fallback.</sub>
</p>

<p align="center">
  <a href="https://github.com/hccccc01333/dsh-speculative/releases/tag/v1.2.0-product"><img alt="GitHub Release" src="https://img.shields.io/github/v/release/hccccc01333/dsh-speculative?style=flat-square&amp;logo=github&amp;logoColor=white&amp;color=2f6fed"></a>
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
  <a href="README.zh.md">简体中文</a> · <a href="https://github.com/hccccc01333/dsh-speculative/releases/tag/v1.2.0-product">Release v1.2.0</a> · <a href="docs/FAQ.md">FAQ</a> · <a href="docs/PRIVACY.md">Privacy</a>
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
4. **Plan evidence** — predicted needs become requirements and tasks; shared files compile once, and only actual stored results become ready evidence.
5. **Verify** — session/turn/revision, path, workspace, tool definition, arguments, file version/digest or HEAD, range completeness.
6. **Reuse or fall back** — a valid hit is returned to the matching formal call; anything else falls back to DSH native.

Foreground calls preempt background speculation. The speculation guard denies shell/write tools before any approval is considered.

<p align="center">
  <img src="showcase/workflow-en.svg" alt="DSH Speculative workflow: observe, predict, plan evidence, prepare, verify, reuse or fall back" width="100%">
</p>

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

## Preview

<p align="center">
  <img src="showcase/dsh-speculative-draft-live.png" alt="Real isolated DSH: while typing, a floating predictive strip directly above the composer shows inferred next needs" width="860">
</p>

<p align="center"><sub><strong>Predictive interaction while typing:</strong> a compact strip floats above the right side of the composer and updates from the draft (local temporary preview; no model call).</sub></p>

<p align="center">
  <img src="showcase/dsh-speculative-suggestions.png" alt="Idle after an answer: compact Next steps bar above the composer with real Preparing/Prepared states" width="860">
</p>

<p align="center"><sub><strong>Predictive interaction across turns:</strong> after an answer, the same composer-attached strip offers next-step chips with real preparation states instead of covering the transcript.</sub></p>

<p align="center">
  <img src="showcase/dsh-speculative-draft-filled.png" alt="After clicking a suggestion: text inserted into the composer and the strip switches to live draft predictions; not auto-sent" width="860">
</p>

<p align="center"><sub>After a real click: the draft is filled, the strip switches to predictions for that draft, and nothing is auto-sent.</sub></p>

More captures/diagrams: [showcase/README.md](showcase/README.md).

## Main capabilities

| Area | What it actually does |
| --- | --- |
| **Draft prediction** | Reads draft input, normalizes paths, prefetches likely `read`, `git.log`, `git.status/diff/show`, `grep`, `glob` previews. Continuous typing still sends the latest eligible draft by a 900ms max wait while retaining 350ms debounce. |
| **Stream prediction** | Prefetches `read` from streaming arguments. Streamed `grep`, `glob`, `files.list` and `git.status/diff/show` previews require a version covering the entire query. Standard installations without one use native execution. |
| **Compatible job retention** | New draft revisions keep identical in-flight read work instead of restarting it, and cancel work that is no longer compatible. |
| **Bounded in-flight sharing** | A formal `read` may wait up to 25ms (`inFlightWaitMs`, 0–200) for a matching in-flight prefetch; then the normal validation decides reuse. |
| **Read reuse** | Exact and verified range projection; multiple verified cached fragments can be joined with overlap dedupe. Gaps or conflicting overlaps fall back to native. |
| **Git reuse** | `git log` requires matching cwd, format, limit and HEAD. Other Git previews require exact arguments and a version covering all query inputs. |
| **SWAN range policy** | L0 exact hinted range, L1 adjacent extension, L2 bounded 128-line blocks, L3 small file full read (≤96KiB), plus L4 up to one likely related test/spec file. Large files are never prefetched whole. |
| **Local intent memory** | Per-session compact memory across coding, learning, docs, papers, fiction, data, product and daily topics. Handles corrections, topic switches, expiry, feedback and clear; no invented intent when context is missing. |
| **Draft vs confirmed intent** | Typing only updates temporary draft state. Stable goal/topic/corrections update only when a real submission is observed; clearing or abandoning a draft never pollutes learned intent. |
| **Session-isolated predictions** | Predictions and plans bind to session/instance/turn/revision. `/api/speculative/next-intents` returns only the validated current session; global stats expose aggregate counts only. |
| **Dynamic next-step wording** | Suggestions use concrete entities and the confirmed goal, not just fixed templates: a named test file becomes “检查 reuse.js 的相关测试与边界行为”; a story premise becomes “继续创作…”. |
| **Intent → evidence planning** | Idle work shares one bounded read per named file. Code, documents, papers and tables use 128, 96, 192 and 1 leading lines respectively. Conversation alone needs no tool call. Estimated benefit guides scheduling and is excluded from measured savings. |
| **Evidence pool & metadata** | Stores bounded references only. Real stored reads derive document heading index, paper section index, code symbol index, or CSV/TSV field schema; raw file text is not copied into the pool. |
| **Idle preparation** | After 1.5s stable idle, predicts and prepares bounded low-cost tasks (budget follows the active mode); cancels immediately on typing, submission, tool/model or session activity. |
| **Proactive next-step hints** | Off by default. When enabled, shows up to 3 suggestions only on an empty composer, bound to the current session. Buttons show real plan progress (`Preparing n/n`, `Prepared n/n`, `Context ready`). Click fills an editable draft via `inputActions.setDraft`; never auto-sends. |
| **Feedback lifecycle** | `displayed/clicked/inserted/edited/submitted/dismissed/abandoned/failed` are tracked separately. Click/insert are telemetry only; actual submit earns full weight, edited+submit partial, dismiss negative, failed/abandoned zero; a terminal outcome settles once. |
| **Attribution & learning** | Formal call id snapshots candidates; only a successful call actually served by verified evidence earns reward. Native/tool-failure/wrong/expired never rewarded. Accepted suggestion feedback updates local preference counts. |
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
| `searchReuseEnabled` | `false` | Controls streamed and committed grep reuse. Both require a verified query version even when enabled. Retention is 3 seconds. |
| `extraModelCallsPerTurn` | `0` | Hard per-turn extra model predictor budget |
| `networkPrediction` / `persistentLearning` | `false` / `false` | Predictive networking / persisted behavior learning |
| `auditFile` | `''` | Optional local audit/state location |

## Data and Privacy

- The plugin performs read-only operations only. It never writes project files, never runs shell commands and never sends messages on its own.
- Intent memory stays in session memory by default, expires after 30 minutes and clears when the session is disposed or the plugin is disabled. It does not store hidden model reasoning, file contents or full tool results.
- Draft text is temporary until confirmed submission. EvidencePool stores references plus bounded structural metadata (headings/symbols/schema), never raw file contents.
- Dashboard → **Clear learned preferences** or `POST /api/speculative/privacy/clear` clears local preference counters and current predictions.
- Audit entries carry hashed targets only; diagnostics export recursively redacts sensitive fields.
- New installations default to audit logging off. Dashboard settings stay in memory without `auditFile`. Existing configurations that specify a log file continue logging. Older records may contain plain paths. SQLite prediction history also requires explicit `persistentLearning=true`.
- No external model provider is bundled; A4 model-assisted prediction is unavailable by default.

Read the full [Privacy Notice](docs/PRIVACY.md).

## Verification for the previous release (1.2.0)

- **166 / 166 tests pass** with `node --test "test/*.test.mjs"`.
- Product release gate: `node tools/release-evidence.mjs` → **GO** for `1.2.0`, missing `[]`.
- Hosted CI green on Node 22/24 × Windows/Ubuntu for release commit `b329143` (run `51789856764`).
- Clean profile `specinstall12` installed `1.2.0` from GitHub and composed `dsh-speculative enabled: true`.
- Real isolated DSH Web UI + separate headless Edge: actual composer input/Enter submit, suggestions displayed, actual mouse click filled the editable draft, feedback recorded clicked/inserted only, no auto-send. Temporary screenshots were deleted after review.
- Release review with complete/partial/host-limited breakdown: [`research/v1.2-release-review.md`](research/v1.2-release-review.md) · [`UI verification evidence`](research/v1.2-ui-verification.json).

## Known limits

- This is a lightweight local implementation, not a trained model or a paper reproduction. Intent prediction uses rules, session feedback and tool trajectories.
- In 1.2.1 the first dependency chain covers explicit requests to inspect tests for a single named JS/TS source file. It searches `test/<stem>.test.*` and reads at most one match. Other layouts and general cross-file dependency graphs remain unsupported.
- Range tiers use fixed size/hint thresholds today; they are not yet adapted from historical hit rate or resource pressure.
- Multi-segment reuse only joins verified cached pieces. A missing gap falls back to native, whose result is then cached; there is no separate background gap-fetch before fallback.
- Proactive hints use confidence ≥ 0.6, empty-draft and enable-switch gating, with session isolation and real plan-progress labels; full timing/evidence proof and per-N-turn throttling remain partial.
- Personalized feedback is local; cross-session persistent learning stays off by default and is not fully built out.
- Dashboard overview counters are cumulative/session-scoped, not reset by calendar day.
- Light-theme UI was visually reviewed in isolated real browser; screenshots were deleted per operator instruction and not retained. Dark-theme browser re-capture and human multi-session click walkthrough remain unverified beyond automated tests.
- A 300-scenario live paired study is optional performance research and is not a release blocker.

## Documentation

- [Future UI product design](docs/FUTURE_UI.md) · [DSH extension points](docs/DSH_EXTENSIONS.md) · [V1.2.1–V2.0 roadmap](docs/ROADMAP.md) (Chinese)
- [FAQ and troubleshooting](docs/FAQ.md)
- [Privacy Notice](docs/PRIVACY.md)
- [Release review V1.2](research/v1.2-release-review.md)
- [Isolated real-browser UI verification](research/v1.2-ui-verification.json)
- [Product release evidence](research/product-release-evidence.json)
- [Architecture / detailed notes](docs/ARCHITECTURE.md)
- [Contributing](CONTRIBUTING.md)

## Contributing & feedback

Issues and reproducible bug reports are welcome on [GitHub Issues](https://github.com/hccccc01333/dsh-speculative/issues). Keep predictions read-only, keep native fallback intact, add a behavior test for every new configuration flag, and never claim an unverified capability as complete.

## License

[MIT](LICENSE)
