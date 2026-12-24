# V0.0 — Five Real-Environment POC Report

Date: 2026-12-24 (Asia/Shanghai)

Runtime and baseline:

- Running DSH: `0.3.0-rc.5` (`cordis_inspect` Runtime.getVersion).
- Install anchor: `D:\deepseekharness\resources\app\dsh\node_modules\@deepseek-ai\dsh`.
- Profile: `desktop`.
- Repository baseline: `D:\Projects\dsh-speculative`, commit `138b94e` (`v1.0.0` local tag), package `@local/dsh-speculative@1.0.0`.
- Local audit file used as evidence: `.state/reuse-audit.jsonl` (gitignored).

These POCs evaluate the existing prototype against the V0.0 gates of the new implementation plan. Passing a POC here establishes feasibility; it does not claim the full V0.1–V1.0 plan is complete.

## Summary

| POC | Required capability | Result | Evidence type |
|---|---|---|---|
| POC-01 | Read input changes before the user sends a message | Pass, with UI-state limits | Live draft audit events + Client slot code/tests |
| POC-02 | Independently execute an authorized read-only tool | Pass | Live stream/prefetch audit + guard tests |
| POC-03 | Intercept a formal tool call and reuse a valid result | Pass | Live `hit` audit with `verifiedBy: "fs"` + tests |
| POC-04 | Cancel or invalidate background work when input changes | Pass, test-backed | Prefetch cancellation tests + controller identity code |
| POC-05 | Disabled plugin restores native DSH behavior | Pass, state restored | Live disable/read/enable experiment |

## POC-01 — Unsent input observation

Requirement: when the user changes composer input without sending a message, the plugin can observe the change.

Evidence:

- Client module registers `dsh-speculative-draft` in `conversation.composer.dock` and selects `draft`, `draftRev`, and `phase` through the slot's `useInput` hook (`client.js`).
- Live audit contains 125 `draft` events. Example consecutive events captured at `2026-12-24T05:44:47.726Z` and `.988Z`:

```json
{"ts":"2026-12-24T05:44:47.726Z","event":"draft","phase":"busy","revision":17,"chars":0,"candidates":[]}
{"ts":"2026-12-24T05:44:47.988Z","event":"draft","phase":"plain","revision":18,"chars":0,"candidates":[]}
```

- `test/client.test.mjs` verifies both composer and Plugins tab registrations; `test/draft.test.mjs` verifies revision validation, busy/plain phase clearing, and `stale-instance` rejection.
- POC-05's disable/enable experiment confirms the Client module is part of the live bundle.

Limitations:

- The public input state exposes `draft`, `draftRev`, and `phase`; it does not expose cursor position or IME composition events. `draft.composition.started/ended` from the new plan are not implemented as separate events.
- The Client posts a debounced draft snapshot (350 ms, minimum 4 trimmed characters, 8192-character cap). Future plan work can rename or wrap this into the richer `InteractionEvent` envelope.

## POC-02 — Independent authorized read-only execution

Requirement: the plugin can execute an authorized read-only tool without a user-sent message.

Evidence:

- Live audit records 461 `stream` events and 473 `prefetch` events. A representative post-enable sequence at `2026-12-24T05:49:13Z`:

```json
{"ts":"2026-12-24T05:49:13.220Z","event":"stream","tool":"read","to":"e3d5eb70a5ba"}
{"ts":"2026-12-24T05:49:13.231Z","event":"store","tool":"read","file":"D:\\Projects\\dsh-speculative\\src\\hash.js","offset":1,"lines":1}
{"ts":"2026-12-24T05:49:13.248Z","event":"prefetch","outcome":"stored","target":"e3d5eb70a5ba","ms":28,"source":"stream"}
```

- File prefetch calls `tools.execute({ calls, signal, maxParallelToolCalls: 1, agent })` inside `speculation.run`, without `log` or `toolStep`; the speculation guard permits the allow-listed `read` call only.
- Git prefetch uses a fixed template `git log -${limit} --oneline` through `pwsh` with a per-job `allows` predicate.
- Tests: `test/wiring.test.mjs`, `test/prefetch.test.mjs`, `test/prefetch-race.test.mjs`, `test/git-prefetch.test.mjs`.

Limitations:

- Only `read` and whitelisted local `git log --oneline` are executable speculative actions. `files.list`, `files.search`, `workspace.resolve` as tools, arbitrary shell commands, and write operations are not executed.
- Whether every real host/worker deployment preserves the AsyncLocalStorage context was not exhaustively tested across process boundaries; the local desktop runtime and mocks pass.

## POC-03 — Formal tool-call interception and reuse

Requirement: when the formal Agent calls a tool, the plugin can intercept it and serve a valid cached result.

Evidence:

- Live audit contains 494 `hit` events. Example exact hit with provider FsVersion verification:

```json
{"ts":"2026-12-24T03:22:10.565Z","event":"hit","kind":"exact","tool":"read","file":"D:\\Projects\\dsh-speculative\\RELEASE_CHECKLIST.md","verifiedBy":"fs"}
```

- Live command cache: `command-store` and `command-hit` both occur for `git-log:oneline:20` (2 command hits observed).
- Interception is installed on `tools/execute`; the wrapper returns `{ isError: false, value }` only after path/definition/argument/version checks and otherwise calls the original `next()`.
- Tests: `test/reuse.test.mjs`, `test/fs-version.test.mjs`, `test/fs-identity.test.mjs`, `test/git-reuse.test.mjs`, `test/wiring.test.mjs`.

Limitations:

- Reuse is same-session only, memory-only, local-host only, and limited to strict `read` shapes or the whitelisted git-log plan.
- A hit still triggers the Host rendering/logging path; no filesystem observation event is re-emitted.

## POC-04 — Cancel or invalidate background work on input change

Requirement: when the user changes input, background tasks can be cancelled or invalidated.

Evidence:

- `createPrefetcher.schedule` cancels the previous job with the same job key; `cancel` removes the active entry and aborts its controller. A composite timeout also removes the active entry through an abort listener.
- `index.js` calls `prefetcher?.cancel` / `gitPrefetcher?.cancel` on non-plain snapshots and cancels stream jobs on abandoned attempts or `agent/disposed`.
- `test/prefetch.test.mjs` includes "a new draft cancels the previous prefetch before its result is recorded"; `test/git-prefetch.test.mjs` and `test/prefetch-race.test.mjs` cover replacement/abort behavior. A stale result is discarded and never credited as stored.
- Draft revision/phase changes in audit (`revision` 17 busy → 18 plain) are the live trigger source for these cancellations.

Limitations:

- The live audit records draft changes and prefetch outcomes, not an explicit `cancelled` event for a particular user keystroke. POC-04 is established by deterministic tests and controller code rather than a synchronized live keystroke-cancel trace.
- No cross-turn speculative transaction / commit-abort layer exists yet; this is V0.5 plan scope.

## POC-05 — Disabled plugin restores native behavior

Procedure and observations (2026-12-24, local time 13:47–13:49):

1. Baseline audit line count: 2564 (after in-flight activity settled).
2. `plugin_manager set_plugin(target: include:dsh-speculative, enabled: false)` → `changed: true`, `application: applied`, `warnings: []`.
3. Native `read` of `D:\Projects\dsh-speculative\src\store.js` (line 1) completed normally and returned `function deepFreeze(value) {`.
4. Audit count remained **2564** after the read and a 500 ms wait; last audit entries were still from the pre-disable period.
5. `plugin_manager set_plugin(..., enabled: true)` → `changed: true`, `application: applied`, `warnings: []`.
6. Subsequent `read` of `src/hash.js` produced new `stream` / `store` / `prefetch` audit entries and the count advanced to **2568**, confirming the plugin resumed.

Result: pass; native DSH behavior was intact while the plugin was disabled and the plugin state was restored to enabled.

## Not yet established by V0.0

- Full official source/interface matrix (in progress under `research/dsh-interface-matrix.md`).
- Upstream technology/licenses verification (in progress under `research/upstream-manifest.yaml`).
- 300-scenario benchmark library, paired baseline/speculative latency studies, or performance gates from plan §14.
- TypeScript migration of the existing JavaScript ESM implementation.
- UI settings panel, interactive diagnostics export, Contextual Bandit, multi-step trajectory prediction, or MCP/resource prewarming.
