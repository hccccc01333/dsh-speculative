# Privacy

DSH Speculative is a local read-only plugin. It does not have its own network service, telemetry endpoint, ads, or bundled model provider.

## What is processed locally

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
