<p align="center">
  <img src="showcase/banner.svg" alt="DSH Speculative — Prepare ahead. Reuse only when it still matches." width="100%">
</p>

<h1 align="center">DSH Speculative</h1>

<p align="center">
  <strong>Prepare ahead. Reuse only when it still matches.</strong>
</p>

<p align="center">
  A predictive runtime for DeepSeek Harness, delivered as a plugin.<br>
  It uses task and tool events to anticipate the next step and prepare read-only material, even in headless sessions.<br>
  <sub>Wrong, stale or mismatched work is dropped. DSH native tools always run as the fallback.</sub>
</p>

<p align="center">
  <a href="https://github.com/hccccc01333/dsh-speculative/releases/tag/v6.0.0"><img alt="GitHub Release" src="https://img.shields.io/github/v/release/hccccc01333/dsh-speculative?style=flat-square&amp;logo=github&amp;logoColor=white&amp;color=2f6fed"></a>
  <img alt="Tests" src="https://img.shields.io/badge/tests-538%20passed-2eaa72?style=flat-square&amp;logo=githubactions&amp;logoColor=white">
  <img alt="DSH" src="https://img.shields.io/badge/DSH-0.3.0--rc.2%2B-2f6fed?style=flat-square">
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/github/license/hccccc01333/dsh-speculative?style=flat-square&amp;logo=opensourceinitiative&amp;logoColor=white&amp;color=2eaa72"></a>
</p>

<p align="center">
  <a href="https://github.com/hccccc01333/dsh-speculative/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/hccccc01333/dsh-speculative?style=social"></a>
  <a href="https://github.com/hccccc01333/dsh-speculative/network/members"><img alt="GitHub forks" src="https://img.shields.io/github/forks/hccccc01333/dsh-speculative?style=social"></a>
  <a href="https://github.com/hccccc01333/dsh-speculative/issues"><img alt="Issues welcome" src="https://img.shields.io/badge/issues-welcome-ff69b4?style=flat-square&amp;logo=github&amp;logoColor=white"></a>
</p>

<p align="center">
  <a href="README.zh.md">简体中文</a> · <a href="https://github.com/hccccc01333/dsh-speculative/releases/tag/v6.0.0">Release v6.0.0</a> · <a href="docs/FAQ.md">FAQ</a> · <a href="docs/PRIVACY.md">Privacy</a>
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
dsh plugin --profile my-profile add "github:hccccc01333/dsh-speculative#v6.0.0"
dsh --profile my-profile --dump-config
```

The last command should list `dsh-speculative` with `enabled: true`.

Desktop users can add the same GitHub package from the DSH plugin manager, or run:

```powershell
dsh plugin --profile desktop add "github:hccccc01333/dsh-speculative#v6.0.0"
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

## 6.0.0 · From suggestion to handover

With **proactiveHints** enabled, review the next few paths below a project answer. A file read can suggest specific test cases. Select a path or type to narrow it down. Tab inserts a suggestion. Only an exact send in the same session and workspace within five minutes can carry the plan forward. **harnessContext** controls whether the next request receives that brief. A proposed check never counts as a test result.

[Scope and visual design](docs/V6_ACCEPTANCE.md) · [Native integration](docs/HOST_INTEGRATION.md)

### Optional session predictions

In the Web plugin settings, enable **Predict with the current chat model**. Optionally enable **Predict early with recent turns** and save. For new turns, a separate prediction without tool execution can use up to four prior exchanges from this session and counts of successful and failed tools. Both options are off by default and share a limit of one additional, potentially billed request per turn.

**Reuse the chat request prefix** is a separate opt-in. It can resend system instructions and tool schemas to the current model. This can include project details and increase costs. Cache hits are provider-dependent. [Session behavior](docs/SESSION_PREDICTION.md)

A preview can appear while the assistant is still writing. Wait for **AI · Tab** to accept. The final check runs against the current session, editor revision, model and workspace. [Privacy and costs](docs/PRIVACY.md#optional-next-message-prediction)

## 5.0.0 · Native Web integration

[Build the isolated DSH Web runtime](docs/HOST_INTEGRATION.md) for supported Desktop 0.3.0-rc.5 builds. The optional runtime adds streaming previews to the assistant body, skill and plugin matching, workspace recovery and automation planning. The ordinary plugin keeps its fallback surfaces. Timeline details use anonymous file numbers and observed child quotations.

## 4.1.0 · Edit before sending

Enable context suggestions and try `Manage task board: Research; Design; Review depends on 1,2`. Adjust the prerequisites before submitting. Try `By section: Performance; Memory; Tests` to follow the sections as the reply arrives. Local code previews can now trigger a bounded read. [Interaction scope](docs/VISUAL_FEEDBACK.md)

## 4.0.0 · Predictive Harness

Start typing a project review, a data series or a task plan. A local preview adapts to your draft. Turn on context suggestions to follow material preparation, streamed responses, verified tool reuse and real subagent activity. Opt in to workspace memory separately to resume a planned task. [See the recorded walkthroughs](https://github.com/hccccc01333/dsh-speculative/releases/tag/v4.0.0).

## 3.2.0 · Continuous predictions

Opt into context suggestions to preview visible sections, charts and diffs during a reply. Edit the resulting tables, itineraries, dependency lists or quadratic plots in place. Team proposals and observed worker events are shown separately. Workspace recall requires authorization. [Interaction guide and host limits](docs/VISUAL_FEEDBACK.md)

## 3.1.0 · Visual feedback

Enable context and next-step suggestions in DSH Web and start a new turn. Proposed workflows and parallel roles appear during the reply. Expand **Turn details** below the answer for verified read ranges, failures, context use and outstanding checks. Private input hides these details. See the [surface guide and host limits](docs/VISUAL_FEEDBACK.md) in Chinese.

## 3.0.0 · Inline predictions

In DSH Web, type “Summarize the” and pause. Press **→** when the phrase shortcut appears, **Tab** to accept the remaining text, or **Esc** to dismiss. Accepting edits the draft. You control sending.

Basic local completion is on by default. Enable **Context and next-step suggestions** in plugin settings for follow-ups, file previews and task plans. Private mode disables draft prediction.

## 2.5.0 · Predictive task handoff

After DSH changes a file, open Future Canvas to inspect the proposed review. Enable proactive hints to see a plan under the answer as well. Insert the draft, then send it unchanged to carry the plan forward and track matching tool results in the canvas. Editing it starts a fresh task. [Scope and privacy](docs/PRIVACY.md)

## 2.4.0 · Two-way prediction

Enable hints and try “combine the second and third options” while an answer is streaming. Compare visible excerpts, inspect missing evidence, then insert an editable follow-up. A change of intent pauses conflicting preparation. The default keeps draft signals local. Sharing and guiding require explicit opt-in. Private input disables draft capture. [Modes and limits](docs/PRIVACY.md)

## 2.3.0 · Workspace memory (included in 2.4.0)

In **Future Canvas → Workspace memory**, opt in for the current directory. Ask to “test V2.3 tomorrow”. With proactive hints enabled, typing “Continue” in a new chat in that directory offers a draft even after restart. Review unfinished tasks, habits and project dependencies, correct suggestions or forget this workspace. Off by default. No chat text is stored in workspace memory and drafts are never sent automatically. [Privacy and limits](docs/PRIVACY.md)

## 2.2.0 · Adaptive prediction

After two completed development-to-verification transitions in a session, typing “Continue” can offer an editable regression plan. Enable proactive hints and local learning to try this. Observed project scripts, imports, tool failures and available skills influence the next suggestion.

The headless runtime also reduces read depth, concurrency and waiting when preparation goes unused or verification offsets the expected benefit. [Decision rules and scope](docs/HARNESS_PREDICTION.md#v22-决策和学习)

## 2.1.0 · Preparing for changes (included in 2.2.0)

When a test directly imports a source file seen during a DSH search or read, a successful edit to that source can prepare the related test in the background. Review and regression planning share one bounded read, even without a chat client. No test command runs. Formal reads recheck the workspace, tools, file versions and requested range before reuse.

With proactive hints enabled, typing “Review” can offer a completion with the verified test file count. Accepting it edits the draft only. [Service API, settings and verification](docs/HARNESS_PREDICTION.md)

## 2.0.0 · Predictive Cognitive Layer (included in 2.2.0)

The [Harness prediction service](docs/HARNESS_PREDICTION.md) also runs in headless sessions. It ranks currently available tools and skills using task, project and calendar signals. A single eligible search result can trigger a bounded read ahead of the formal request. Shared history and additional model context are opt-in.

Enable **Context and next-step suggestions** in the plugin settings and save. Use the checklist below a completed answer to copy selected points or prepare a follow-up draft. Try “Compare sales: Spring 24, Summer 36, Autumn 42” to edit the chart in the conversation. Changes stay local and temporary.

Future Canvas highlights one next step. Choose **Use in draft** to edit it, or **Later** to keep it in the session inbox. Choose **••• → First** on another direction to change the suggestion. With hints enabled, the answer follows your choice. The composer provides a fallback if the host lacks a turn tail. Accept a completion to insert only the missing text. You decide when to send.

With hints enabled in balanced mode, try “Analyze sales: East 40 units, West 60 units”. On the confirmed request the plugin prepares possible follow-up results locally. Once the answer finishes, type “Difference?” to see the prepared range before sending. This feature accepts a limited set of structured quantities and task lists.

Ask for two onboarding plans with headings and bullet points. Open the prepared workspace to compare, edit and combine selected items. Structured answers can also open as editable Markdown tables, text drafts or linear flow diagrams. Basic arithmetic requests get an editable calculator. Copy or insert your work before switching sessions or typing in the composer.

[Interface comparison](showcase/README.md) · [Design notes and references in Chinese](docs/PREDICTIVE_UI.md)

Replay shows canvas changes, idle preparation and how DSH served each turn’s reads.

Balanced mode adjusts idle work and optional suggestions using recent outcomes in the current session. Proactive hints remain off by default. [Workflow and limits](docs/ROADMAP.md)

## 1.7.0 · Future Memory

Open **Future Canvas → Future Memory**. After two rounds of “Explain this concept” followed by “Give me an exercise”, the next completed explanation can suggest another exercise. Choose **Later** to keep a direction in the inbox. Interrupted requests can be restored to an empty draft.

Review a repeated workflow or type “draft workflow” under **Adjust directions**. Keep the edited steps in this session, or separately confirm a workspace save. Generating a Skill preview and downloading `SKILL.md` each require confirmation. The plugin never installs or runs the Skill. [Usage and limits](docs/ROADMAP.md) · [Privacy](docs/PRIVACY.md)

## 1.6.0 · Cognitive Augmentation

Enable **Context and next-step suggestions** to see one suggestion with a reason. For example, send “Use first-person narration in this story”, then type “Continue this story”. Edit, use or dismiss the reminder. Only you send the draft. Hints are off by default.

Open **Future Canvas** after asking about a mortgage, comparing values such as “Compare: A 12, B 18” or exploring constant speed. Expand the calculator, chart or experiment to adjust its inputs locally. These tools work with hints off and require no extra model calls.

## 1.5.0 · Future Canvas

Open a new tab in the DSH right sidebar and choose **Future Canvas**. Send a goal to see possible next steps and the read-only work they share. Open **•••** to keep, prioritize or cancel a direction. Select two titles to merge them. The command field under **Adjust directions** accepts phrases such as “keep”, “merge”, “final plan” and “what if we go offline?”. The [Chinese walkthrough](docs/ROADMAP.md) includes more examples.

**Adjust directions → Magnet** shows related directions and shared tasks. **Use in draft** fills an empty editor for review. **Replay** compares suggestions with what you actually send. Closing the tab stops polling. Canvas works independently of proactive hints and makes no extra model calls.

## 1.4.0 · Predictive Conversation

With **Context and next-step suggestions** enabled, a short goal and a possible tool action may appear while DSH is waiting. They disappear when the response starts. A completed reply can offer one editable follow-up. Expand **Explore** for another angle, or select a short phrase and use **Explain with an example** alongside the native Quote action. These local hints are off by default and require no extra model calls.

For a model-generated next message, enable **Predict with the current chat model** and save. This also enables suggestions. From the next turn, the empty composer can show a full suggested message from the model you already use in DSH. **Tab** inserts it for editing. **Esc** dismisses it. No separate API key is needed. This option can send the current question and answer excerpts to the same provider once per completed turn, potentially incurring additional charges. [Privacy and controls](docs/PRIVACY.md#optional-next-message-prediction)

## 1.3.0 · Predictive Input

In **Plugins → Speculative**, enable **Context and next-step suggestions** and save. An empty composer may show one unsent next question. While typing, you can accept a short suffix, refine the request or review a clarification. Every insertion is editable and undoable. You send the message yourself.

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
| **Input assistance** | Local inline completion by default. Conversation-aware suggestions are opt-in. Preparation status is bound to the session and draft. |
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
| `proactiveHints` | `false` | Context and next-step suggestions |
| `dialogueMode` | `local` | Local preview, `private`, or explicitly authorized `collaborate` / `guide` |
| `historySearch` / `sharedHistory` | `false` / `false` | Search explicitly referenced topics in the same workspace / share recent tool patterns |
| `harnessContext` / `predictivePruning` | `false` / `false` | Add bounded context / request host pruning of long tool outputs under pressure |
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
- Dashboard → **Clear learned preferences** or `POST /api/speculative/privacy/clear` clears local preferences, predictions, inboxes, workspace memory and explicitly saved workflows.
- Audit entries carry hashed targets only; diagnostics export recursively redacts sensitive fields.
- New installations default to audit logging off. Dashboard settings stay in memory without `auditFile`. Existing configurations that specify a log file continue logging. Older records may contain plain paths. SQLite prediction history also requires explicit `persistentLearning=true`.
- No external model provider is bundled; A4 model-assisted prediction is unavailable by default.

Read the full [Privacy Notice](docs/PRIVACY.md).

## Verification scope for 6.0.0

- Upgrading from 1.3.0? Install 1.3.1 or later and restart DSH. This fixes loading from `node_modules`.
- See the test counts for Windows and Ubuntu on Node 22 and 24. [CI results](research/ci-evidence.json)
- The [release report](research/release-evidence.json) checks the tested commit against the CI and product evidence.
- Acceptance checks cover installation, disabling, re-enabling, linked-profile removal, inline and mid-sentence insertion, scrolling, native undo, private drafts, task handoff, verified reuse and fallback in DSH 0.3.0-rc.5 Web and headless profiles with a scripted local model. [Acceptance scope](research/product-release-evidence.json)

## Known limits

- This is a lightweight local implementation, not a trained model or a paper reproduction. Intent prediction uses rules, session feedback and tool trajectories.
- In 1.2.1 the first dependency chain covers explicit requests to inspect tests for a single named JS/TS source file. It searches `test/<stem>.test.*` and reads at most one match. Other layouts and general cross-file dependency graphs remain unsupported.
- Range tiers use fixed size/hint thresholds today; they are not yet adapted from historical hit rate or resource pressure.
- Multi-segment reuse only joins verified cached pieces. A missing gap falls back to native, whose result is then cached; there is no separate background gap-fetch before fallback.
- Version 2.5 used an adjacent action. Version 3.0 uses a separate presentation layer and editor-scoped keys on supported Web composers.
- Personalization is session-local by default. Saved workflows and long-term workspace memory require separate confirmation.
- Dashboard overview counters are cumulative/session-scoped, not reset by calendar day.
- Canvas commands and replay use local text matching. Scenario previews cover a limited set of assumptions. If you disable the plugin with a canvas tab open, DSH may keep the tab and show an unavailable-view notice.
- A 300-scenario live paired study is optional performance research and is not a release blocker.

## Documentation

- [Future UI product design](docs/FUTURE_UI.md) · [DSH extension points](docs/DSH_EXTENSIONS.md) · [V1.2.1–V2.4 roadmap](docs/ROADMAP.md) (Chinese)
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
