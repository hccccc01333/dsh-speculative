# Privacy

DSH Speculative prepares local read-only tool results. Optional history and context features use DSH services. It does not have its own network service, telemetry endpoint, ads, or bundled model provider.

## Predictive task handoff in 2.5.0

After a completed turn, each session can hold one proposed next task for five minutes. The proposal uses task categories, an optional version number, project signals, visible capability names and fixed draft templates. Up to 16 normalized file identities are hashed in memory to correlate edits with later reads. The handoff adds no persistent store and never replays tool arguments or chat transcripts.

Inserting a draft does not submit it. Only a matching next user turn in the same session and workspace can link the tasks. A correction, timeout, permission change or unavailable capability prevents reuse. Private input disables handoff. Optional context sharing follows the existing `harnessContext` switch and pressure limits. A successful read is evidence for that tool only.

## Two-way prediction in 2.4.0

- `dialogueMode` defaults to `local`. Ordinary drafts are processed by the local plugin. A transient window of up to 768 characters of public answer text helps identify directions. The browser matches visible options and excerpts locally. No reasoning deltas or tool arguments enter this forecast. Trusted local consumers can access the current agent's proposed categories, option numbers and steps.
- `private` disables draft capture, rejects stale draft submissions at the local endpoint and clears active draft forecasts. Confirmed messages still reach DSH normally. For a persistent private default, set the plugin configuration explicitly when dashboard settings are memory-only.
- Only explicitly selected `collaborate` and `guide` modes allow tentative labels from **unsent drafts** in later model requests within the same turn. These modes operate independently of the visible hints and Harness context switches. Guided mode also includes a fixed response outline. The plugin does not forward raw draft text through this mechanism. No extra model request is started. Normal input costs and retention by DSH or the configured provider may apply.
- Draft signals expire after 15 seconds. A new edit withdraws the previous shared signal. Delivery already in progress cannot be undone. Use local or private mode when intent itself is sensitive. Pattern filters cannot identify every secret. Temporary previews do not edit the transcript or authorize execution.

## Workspace memory in 2.3.0

- Off by default. Enable separately per directory in Future Canvas. A trusted local DSH plugin can also present the confirmation through the prediction service. This uses the host's `speculative_workspace_memory` domain, separately from SQLite history, saved workflows and tool preferences. Profiles sharing DSH storage can access the same directory's record. A profile name alone is not an isolation boundary.
- Up to 32 workspace records, keyed by directory digest. Each can contain 64 task transitions and style labels (90 days), 12 open tasks (30 days after the later of last activity and due date), 96 observed module edges (30 days) and one package summary (7 days, up to 64 workspace dependencies). Expiry runs on access. Explicit preferences and consent persist until changed or cleared.
- The domain stores categories, version labels, timestamps, local due dates, random identifiers, pin state, fixed script labels and digests of paths and package names. Digests can be correlated or guessed. The domain excludes raw paths, chat text, file bodies, tool arguments and script commands.
- Shared dependency links require both workspaces to opt in, explicit grouping and `sharedHistory`. Tasks stay in their original directory. Optional `harnessContext` may include the task category, version and reason in the configured provider's request. Accepted drafts become ordinary chat input when submitted.
- Pause suspends recall and learning. Forget removes this workspace's record. Dashboard **Clear learned preferences** also clears the entire workspace memory domain. Disabling the plugin alone retains saved data.

## Harness prediction in 2.2.0

- Adaptive prediction keeps the last 16 completed task transitions as category and style labels in the session. A correction can suppress a category until the user returns to it. The read budget uses up to eight local timing samples per source and up to eight native read times. No new persistent store is created. Project summaries use recognized script names and counts of workspace dependencies. Script bodies stay out of recommendations.
- A successful foreground search or read may reveal a local test import. A subsequent edit can cause a bounded read of the test file. The service keeps up to 128 references per tracked session, valid for five minutes. The current agent's trusted DSH plugins can request verified relative paths and line numbers. The optional draft completion and model context receive only a count for this feature. No tests are launched.
- With local learning on, a session can retain up to 16 successful tool sequences and a ranking of up to 32 relevant test paths in memory. `sharedHistory` allows a bounded set of tool names, dates, task categories and project signals across sessions. Workspace groups are explicit. File contents and prepared reads are never shared across agents.
- `historySearch` separately permits scoped DSH history searches. Matching excerpts can be returned to trusted plugins. `harnessContext` can add a small message to the user's normal model request. That message can incur input costs and be retained by DSH or the user's configured provider. It excludes excerpts and file contents.
- `predictivePruning` allows the host to replace long tool results in session context when supported. `persistentLearning` allows confirmed tool preferences in the local `speculative_preferences` domain. These options and cross-session features are off by default. See [Harness settings and limits](HARNESS_PREDICTION.md).

## What is processed locally

- The current canvas turn and up to eight previous turns retain counts of dispatched idle reads, branch changes, read results and total elapsed read time. The dashboard sums these records without exporting their text, file names or session identifiers. Missing time is displayed as unknown.
- With hints and learning enabled, turn-level feedback uses a canvas revision and an event name. The activity record keeps flags for display, insertion and dismissal. Only completed turns with observed preparation inform the balanced idle budget. These adjustments stay in session memory and never change account settings or enable model or network prediction.
- Clearing learning also revokes pending preparation, drafts held by the plugin, cached reads, replay, hint decisions and saved workflows. This leaves the native editor, DSH chat history and downloaded Skills intact. Lifetime operational counters can remain visible.

- Optional draft guidance keeps a topic, a bounded set of constraint labels, a character limit if specified, and dismissed rule IDs per session and workspace in memory. Only claimed user messages update constraints. Turning off learning disables personalized correction and format reuse. Changing the hints or learning switch, clearing learning data or disposing the session resets guidance. Records expire after 30 minutes without a confirmed turn and are discarded on next access or eviction.
- Using, editing or dismissing a reminder sends its scope, draft revision, opaque token and action to DSH for validation. Edited text enters the normal draft path only on insertion. The three interactive Canvas tools run in the client. Changes to their fields stay in the panel and do not run a tool or submit a message.
- Future Canvas keeps short confirmed goals, branch choices, local hypotheses and up to eight replay entries in session memory. Its panel requests only the current session while visible. Canvas commands stay local. Using a direction in a draft makes it editable under normal draft rules. Clearing learning data also clears the canvas.

- When conversation hints are enabled, the client examines the latest user request and visible reply text locally. It skips reasoning blocks and raw tool arguments. Selected text becomes part of an ordinary draft only when you choose the example action. The normal draft rules then apply.
- Draft text, revision and phase while you type, to predict read-only tool work. The optional input assistant uses local phrases and session predictions. It can suggest a mentioned filename but cannot attach or upload files.
- A claimed user message confirms its goal. Typing, clicking, insertion and a failed send do not grant positive preference feedback. The plugin does not auto-send suggestions.
- Model-stream tool-call fragments (name/argument pieces for supported read-only tools).
- File contents / git output / search output for the duration of a session cache, validated against file versions or HEAD.
- Formal tool names, call ids, success/failure flags, timing and cache-hit attribution.
- Small local intent-memory fields for the current session: goal, topic, entities, constraints, corrections, pending/completed task labels, evidence references and predicted intents.

## Future Memory

- The optional learning setting controls the Future Memory panel. Positive feedback requires a real claimed message and a completed DSH turn without an observed failed tool. Predictions use up to 24 recent action labels in the same session and workspace. A completed turn does not guarantee that the answer is correct.
- The local inbox holds up to eight parked directions or interrupted requests, including short user text and names of completed read-only tools. The plugin skips long and potentially sensitive requests using local rules. Review the text before reuse. Saving a workflow never saves the inbox or transition history.
- A separate **Confirm workspace save** stores the reviewed steps under a digest of the workspace path in DSH's local `speculative_workflows` storage domain. One workflow per workspace is supported, up to 32 workspaces. This storage is independent of the audit log and SQLite history. Avoid entering secrets. Closing a session or disabling learning leaves these explicitly saved workflows in storage.
- **Clear learned preferences** resets all saved workflows in this DSH storage domain, session memory, predictions and inboxes. Clear before uninstalling if you want to remove saved steps. A failed storage clear is reported. Review or remove any exported files separately.
- A Skill preview is generated locally. Only a separate download action exports `SKILL.md` to the browser's download location. The generated Skill requests manual invocation. The plugin does not install it, modify project files or grant the Skill permissions.

## Defaults

- Intent memory is in-memory per session and expires after 30 minutes; it is cleared when the session is disposed or the plugin is disabled.
- Prediction history defaults to in-memory (`persistentLearning=false`). SQLite prediction history is used only when you explicitly enable `persistentLearning` and configure `auditFile`.
- Extra model calls (`extraModelCallsPerTurn=0`), network prediction (`networkPrediction=false`) and cross-session learning are off by default.
- The model-assisted A4 path has no bundled provider and is unavailable by default.

## What is never stored in intent memory

- Model hidden reasoning or assistant private text.
- File contents or full tool results.
- Raw draft history beyond the compact fields above.

## Diagnostics and dashboard

Dashboard stats are aggregate/sanitized. The diagnostic recorder redacts sensitive keys and never includes raw file contents. `POST /api/speculative/privacy/clear` clears learned preference counters and current predictions; closing the session or disabling the plugin clears session memory.

## Local state files

New installations leave `auditFile` unset. Older profiles may explicitly set
it to `reuse-audit.jsonl`. Set it to an empty string to stop logging. Existing
logs may contain raw paths and are left untouched. With auditing disabled,
dashboard settings stay in memory.

When `auditFile` is configured, the plugin may write:

- the audit log at the configured path (hashed targets only);
- `dashboard-settings.json` beside it (plugin-local preferences);
- `prediction-history.sqlite` only with explicit `persistentLearning=true`.

You can delete these local `.state` files to remove persisted data. Removing the plugin/profile dependency removes its code but does not automatically delete those data files.

## 4.1 local document and worker signals

With proactive hints and idle preparation enabled, opening a supported code preview can request a bounded local read via DSH. The document endpoint receives the active workspace and relative filename. It returns aggregate line, declaration and import counts only after workspace, ownership and read-reference validation. The worker display uses allowlisted role categories and run positions. It checks exact line matches against short-lived hashes of distinct completed outputs. No child output, child identifier or worker prompt is sent in the visual payload. Draft table changes stay in the local editor until explicitly inserted or sent.

## V5.0 optional host

The local Web host retains a coarse task category for up to 60 seconds across pages, only with suggestions enabled. It does not copy the draft into a catalog or run a schedule. Repeated suffixes are derived from visible submissions during this page lifetime. A turn can hold 32 anonymous file numbers and 32 evidence events. Exact branch-line matches use ephemeral digests. When learning is enabled, the last four completed turns can retain event types within that same session. See [configuration and limits](HOST_INTEGRATION.md).
