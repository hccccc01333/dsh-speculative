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
  <a href="https://github.com/hccccc01333/dsh-speculative/releases/tag/v1.7.0"><img alt="GitHub Release" src="https://img.shields.io/github/v/release/hccccc01333/dsh-speculative?style=flat-square&amp;logo=github&amp;logoColor=white&amp;color=2f6fed"></a>
  <img alt="Tests" src="https://img.shields.io/badge/tests-297%20passed-2eaa72?style=flat-square&amp;logo=githubactions&amp;logoColor=white">
  <img alt="DSH" src="https://img.shields.io/badge/DSH-0.3.0--rc.2%2B-2f6fed?style=flat-square">
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/github/license/hccccc01333/dsh-speculative?style=flat-square&amp;logo=opensourceinitiative&amp;logoColor=white&amp;color=2eaa72"></a>
</p>

<p align="center">
  <a href="https://github.com/hccccc01333/dsh-speculative/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/hccccc01333/dsh-speculative?style=social"></a>
  <a href="https://github.com/hccccc01333/dsh-speculative/network/members"><img alt="GitHub forks" src="https://img.shields.io/github/forks/hccccc01333/dsh-speculative?style=social"></a>
  <a href="https://github.com/hccccc01333/dsh-speculative/issues"><img alt="Issues welcome" src="https://img.shields.io/badge/issues-welcome-ff69b4?style=flat-square&amp;logo=github&amp;logoColor=white"></a>
</p>

<p align="center">
  <a href="README.zh.md">简体中文</a> · <a href="https://github.com/hccccc01333/dsh-speculative/releases/tag/v1.7.0">Release v1.7.0</a> · <a href="docs/FAQ.md">FAQ</a> · <a href="docs/PRIVACY.md">Privacy</a>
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

## 2.0.0 · Predictive Cognitive Layer (in development)

Choose **Prioritize** in Future Canvas. With hints enabled, the empty composer favors that direction. You can edit the draft before sending. Replay shows canvas changes, idle preparation and how DSH served each turn’s reads.

Balanced mode adjusts idle work and optional suggestions using recent outcomes in the current session. Proactive hints remain off by default. [Workflow and limits](docs/ROADMAP.md)

## 1.7.0 · Future Memory

Open **Future Canvas → Future Memory**. After two rounds of “Explain this concept” followed by “Give me an exercise”, the next completed explanation can suggest another exercise. Choose **Later** to keep a direction in the inbox. Interrupted requests can be restored to an empty draft.

Review a repeated workflow or type “draft workflow” in the canvas command field. Keep the edited steps in this session, or separately confirm a workspace save. Generating a Skill preview and downloading `SKILL.md` each require confirmation. The plugin never installs or runs the Skill. [Usage and limits](docs/ROADMAP.md) · [Privacy](docs/PRIVACY.md)

## 1.6.0 · Cognitive Augmentation

Enable **Completions and next-step hints** to see one suggestion with a reason. For example, send “Use first-person narration in this story”, then type “Continue this story”. Edit, use or dismiss the reminder. Only you send the draft. Hints are off by default.

Open **Future Canvas** after asking about a mortgage, comparing values such as “Compare: A 12, B 18” or exploring constant speed. Expand the calculator, chart or experiment to adjust its inputs locally. These tools work with hints off and require no extra model calls.

## 1.5.0 · Future Canvas

Open a new tab in the DSH right sidebar and choose **Future Canvas**. Send a goal to see possible next steps and the read-only work they share. Select a direction to keep, prioritize or cancel it. Select two to merge them. The canvas command field accepts phrases such as “keep”, “merge”, “final plan” and “what if we go offline?”. The [Chinese walkthrough](docs/ROADMAP.md) includes more examples.

**Magnet** shows related directions and shared tasks. **Use in draft** fills an empty editor for review. **Replay** compares suggestions with what you actually send. Closing the tab stops polling. Canvas works independently of proactive hints and makes no extra model calls.

## 1.4.0 · Predictive Conversation

With **Completions and next-step hints** enabled, a short goal and a possible tool action may appear while DSH is waiting. They disappear when the response starts. A completed reply can offer one editable follow-up. Expand **Explore** for another angle, or select a short phrase and use **Explain with an example** alongside the native Quote action. No extra model calls are made. These hints are off by default.

## 1.3.0 · Predictive Input

In **Plugins → Speculative**, enable **Completions and next-step hints** and save. An empty composer may show one unsent next question. While typing, you can accept a short suffix, refine the request or review a clarification. Every insertion is editable and undoable. You send the message yourself.

Try typing “Explain with a concrete” to see a continuation. Complex requests can show goals and constraints. Attachment reminders only suggest filenames already mentioned in the draft.

[Earlier interface screenshots](showcase/README.md).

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
| **Input assistance** | Off by default. One native placeholder or adjacent hint at a time, with session and draft checks before showing progress. |
| **Feedback lifecycle** | `displayed/clicked/inserted/edited/submitted/dismissed/abandoned/failed` are tracked separately. Click/insert are telemetry only; actual submit earns full weight, edited+submit partial, dismiss negative, failed/abandoned zero; a terminal outcome settles once. |
| **Attribution & learning** | Formal call id snapshots candidates; only a successful call actually served by verified evidence earns reward. Native/tool-failure/wrong/expired never rewarded. Accepted suggestion feedback updates local preference counts. |
| **Dashboard** | Input preferences, privacy and learning controls, usage summary and expandable diagnostics. |
| **Safety & rollback** | Read-only adapter, budgets, timeouts, cancellation, version/HEAD checks, explicit cleanup and automatic native fallback. |

## Modes

Dashboard presets apply to the running plugin immediately:

| Mode | Prefetch concurrency | Idle preparation | Proactive hints |
| --- | ---: | --- | --- |
| Conservative | 1 | off | User choice |
| Balanced (default) | 2 | on | User choice |
| Aggressive | 4 | on | User choice |

Extra model calls, network prediction and cross-session persistent learning stay off by default; Aggressive never enables them behind your back.

## Settings

All optional. Full list and defaults live in `readConfig` in [`index.js`](index.js).

| Key | Default | Purpose |
| --- | --- | --- |
| `enabled` | `true` | Master switch |
| `regionReuse` | `verified` | `off` native only · `shadow` audit only · `verified` serve validated ranges |
| `idlePrepare` / `nextIntentMode` | `true` / `local` | Local idle preparation; `off` disables, `shadow` counts only, `model` falls back local without budget |
| `proactiveHints` | `false` | Completions and next-step hints |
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
- Dashboard → **Clear learned preferences** or `POST /api/speculative/privacy/clear` clears local preferences, predictions, inboxes and explicitly saved workflows.
- Audit entries carry hashed targets only; diagnostics export recursively redacts sensitive fields.
- New installations default to audit logging off. Dashboard settings stay in memory without `auditFile`. Existing configurations that specify a log file continue logging. Older records may contain plain paths. SQLite prediction history also requires explicit `persistentLearning=true`.
- No external model provider is bundled; A4 model-assisted prediction is unavailable by default.

Read the full [Privacy Notice](docs/PRIVACY.md).

## Verification for 1.7.0

- Upgrading from 1.3.0? Install 1.3.1 or later and restart DSH. This fixes loading from `node_modules`.
- All **297 tests** passed on Windows and Ubuntu with Node 22 and 24. [CI results](research/ci-evidence.json)
- The [release report](research/release-evidence.json) checks the tested commit against the CI and product evidence.
- In an isolated DSH 0.3.0-rc.5 Web profile, we used Edge and a scripted local model to verify installation, enablement, disablement, removal, next-step suggestions, task recovery, saved workflows, Skill export, undo, read reuse and fallback after file changes. [Acceptance scope](research/product-release-evidence.json)

## Known limits

- This is a lightweight local implementation, not a trained model or a paper reproduction. Intent prediction uses rules, session feedback and tool trajectories.
- In 1.2.1 the first dependency chain covers explicit requests to inspect tests for a single named JS/TS source file. It searches `test/<stem>.test.*` and reads at most one match. Other layouts and general cross-file dependency graphs remain unsupported.
- Range tiers use fixed size/hint thresholds today; they are not yet adapted from historical hit rate or resource pressure.
- Multi-segment reuse only joins verified cached pieces. A missing gap falls back to native, whose result is then cached; there is no separate background gap-fetch before fallback.
- Completions use an adjacent action. Native inline decoration and Tab arbitration remain unverified in DSH.
- Personalized feedback is session-local. Only explicitly saved workflow steps carry over to another session in the same workspace.
- Dashboard overview counters are cumulative/session-scoped, not reset by calendar day.
- Canvas commands and replay use local text matching. Scenario previews cover a limited set of assumptions. If you disable the plugin with a canvas tab open, DSH may keep the tab and show an unavailable-view notice.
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
