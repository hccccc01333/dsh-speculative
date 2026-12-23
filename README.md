# dsh-speculative

Local, read-only speculative acceleration for DeepSeek Harness (DSH).

**Status:** 0.2.0 — preview (not yet published). Open source under the MIT License. The bundle targets DSH `^0.3.0-rc.2` (`package.json` → `engines.dsh`).

`dsh-speculative` is a DSH Host + Client bundle. It serves a verified, already-read file result when a qualifying local `read` repeats, using an optional provider FsVersion fast path when available and a bounded SHA-256 fallback otherwise; it also serves a version-checked result when a whitelisted local `pwsh` `git log --oneline` command repeats, and may prefetch files that the current draft, a session's tool history, or an in-progress tool call makes likely to be read next. In-memory per-source feedback weights adjust only which file-prefetch candidates are selected and their order; they do not change cached values, candidate confidence values, or real tool results. A `git.log` draft candidate can also trigger one fixed, read-only `pwsh` git-log prefetch. Prediction, storage, and execution stay local and bounded. Every optimization is best-effort: cache errors and failed prefetches fall back to the real tool call or disappear without affecting it. The Client includes a small status indicator and a read-only dashboard tab in the Plugins page.

This preview makes no end-to-end performance or speedup claims; reproducible local
microbenchmarks and their limits are in [docs/BENCHMARKS.md](docs/BENCHMARKS.md). It is not
a model, an agent, a write path, a general shell cache, an MCP/Skills prewarmer, or an
interactive operator console.

## Capabilities in 0.2.0

### Verified `read` result reuse

A successful real `read` can be stored for the session that performed it. The record contains the structured tool result `value`, the file's streaming SHA-256 (`version`), the provider FsVersion string or `null` (`fsVersion`), the canonical call arguments, and a fingerprint of the tool definition (name, description, parameters, output schema, and host fields). A later `read` uses the record without executing the tool when all of these hold:

- the call is `read`, targets the local execution host (`exec.host === undefined`), belongs to a non-empty session id, and its arguments contain only the allowed keys: required non-empty string `file_path` plus optional positive-integer `offset` and `limit`. Any extra argument key makes the call ineligible for reuse, caching, and history recording; the ordinary `read` still runs;
- the requested path is absolute, or a relative path is resolved through the session working directory, and the normalized request matches the recorded path (case-insensitive on Windows);
- verification succeeds through one of two paths: the record has a non-empty `fsVersion` and the optional provider callback returns a non-null current provider version equal to it; or no provider version is usable (the record has no non-empty `fsVersion`, no callback is wired, or the callback returns `null`) and the file's current bytes are a regular file no larger than `maxFileBytes` whose streaming SHA-256 equals the recorded `version`;
- the tool definition fingerprint and canonical arguments are identical, **or** the requested line interval is fully covered by the recorded window, `limit` is explicit, and the projected `value` can be formed with the same shape (`path`, `offset`, `lines`, `totalLines`).

`createReuseService` accepts an optional `fsVersion(agent, filePath, signal)` callback. `index.js` wires it when the Host provides `ctx.get('fs')`: it calls `fs.resolve(filePath, { signal })` (with options omitted when there is no signal), then `fs.stat(target, signal)`, and returns `String(info.version)` only when `info.type === 'file'` and `info.version` is a non-empty string. A missing service or callback, invalid info, or an ordinary provider error contributes no provider version (`null`/`undefined`); errors propagate when the execution signal is aborted. The git-log command cache does not use this callback.

When an entry has a non-empty `fsVersion`, lookup first obtains the current provider version for its canonical path. A non-null current value equal to `entry.fsVersion` verifies the candidate. A non-null mismatch drops the candidate as stale without falling back to SHA-256, even if the file bytes are unchanged; provider-version churn therefore causes a conservative rebuild. If the entry has no provider version, the callback is unavailable, or the current provider value is `null`, lookup falls back to bounded streaming SHA-256: it reads 64 KiB chunks through a handle, checks the size from `stat` and again against cumulative bytes, compares the digest with `version`, and avoids loading the file into one buffer. When several candidates share a canonical path, provider versions and fallback digests are each fetched at most once per lookup through call-local `Map`s.

`handle` samples a read-window guard when lookup misses, before calling `next()`: it first requests `beforeVersion = await providerVersion(exec, normalizedArgs.file_path)`. If that value is `null`, it samples a regular file with `stat` into `beforeStat = { size, mtimeMs, ctimeMs }`; ordinary stat errors yield `null`, and an abort is not downgraded to a benign `null` (the sampling helper propagates it and `handle` bypasses caching and calls `next()`). It passes `{ beforeVersion, beforeStat }` to `remember` after the real read returns.

`remember` still computes SHA-256 before every store and saves it as `version`, and applies the guard before adding a record:

- If `beforeProvider = await providerVersion(exec, value.path)` is non-null: `guard?.beforeVersion`, when present and non-null, must equal `beforeProvider`; in the rare case where the pre-read provider sample was `null` but `guard.beforeStat` was captured, `remember` stats `value.path` now and requires `sameStat`. It then computes a mandatory non-null digest. After digest it samples `afterProvider` and requires `afterProvider === beforeProvider`; any mismatch returns `false` before caching. Only then is `fsVersion` set to `beforeProvider`.
- If `beforeProvider` is `null`: set `baseline = guard?.beforeStat ?? await fileStatGuard(exec, value.path)`. A present `guard.beforeStat` must satisfy `sameStat` against `baseline`; otherwise reject. Compute a mandatory non-null digest. If `baseline` is non-null, stat `value.path` once more after digest and reject unless `sameStat(baseline, afterStat)`; on success the record keeps `fsVersion: null` and its SHA-256 `version` for later fallback verification.

`sameStat` requires exact equality of `size`, `mtimeMs`, and `ctimeMs`. A guard mismatch or failed digest returns `false` before `ReuseStore.add`: the guard adds no audit event, statistics field, or configuration key, does not alter the audit or stats shape, and never changes the real tool result. A rejected store increments neither `reuse.stores` nor `reuse.entries`; ordinary lookup/miss accounting still applies. A live `read` miss has the pre-read guard, so detected provider or stat changes during `next()` or digest skip that cache write while the real result is returned unchanged. Prefetch `recordResult` has no pre-read guard: it still compares a non-null after-read provider/stat baseline with the post-digest sample, but a change during the prefetched `read` itself is not covered. The no-provider stat guard detects only size/mtime/ctime changes, is not content proof, and none of these checks claims to eliminate every filesystem TOCTOU. The callback, lookup Maps, fast path, and guard add no configuration keys or stats fields.

A provider-verified or SHA-256-verified hit returns only `{ isError: false, value }`; the Host's tool pipeline renders content and presentation metadata and logs the call like any other ordinary tool result. No filesystem observation event is re-emitted.

The cache is an in-memory LRU keyed by session, tool, requested path, definition fingerprint, and canonical arguments. On `ReuseStore.add`, a cloneable `value` is stored as a `structuredClone` that is then deep-frozen, so downstream mutation of the original result cannot alter the cached value; if cloning fails, the original value is kept. Entries expire `ttlMs` after insertion. Failures, `concludesTurn: true` results, and results with a non-empty `additionalContexts` are never cached. Serialized `value` payloads above `maxValueChars` UTF-8 bytes are rejected. A cache lookup or population error never changes the result of the real call.

### Whitelisted git-log command cache

A second, independent cache accelerates only a local `pwsh` call whose command has the read-only history shape `git log --oneline` with an explicit limit from 1 through 50 and, optionally, `HEAD`. The accepted limit spellings are `-<n>`, `-n <n>`, and `--max-count=<n>`. After `git log`, the allowed tokens may appear in any order, but every token must be one of those forms: exactly one `--oneline`, exactly one limit, and at most one `HEAD`. Any other argument, command, extra token, duplicate flag, or limit outside 1–50 is rejected from this cache and passes through to the ordinary tool call.

- The call must be a local `pwsh` (`exec.host === undefined`), belong to a non-empty session, have a `pwsh` definition, and run with the `workingDirectory` service available. `description` is not part of the plan key or cache identity.
- `workdir` is optional. It is normalized when absolute or resolved relative to the session cwd; the resolved path must be lexically inside that cwd. An omitted `workdir` uses the session cwd. Before any hit or store, both the session cwd and planned workdir are passed through `fs.realpath`; the real workdir must lie inside the real cwd, and its path key must equal the planned workdir's path key (Windows lowercasing only). A symlink, casing variant, or other alias whose realpath form does not match is rejected and passes through without caching.
- The normalized plan key is `git-log:oneline:<n>` (for example, `git-log:oneline:20`). Token order, limit spelling, and an explicit `HEAD` do not change that key; a different limit does.
- `run_in_background: true` is rejected. Any defined `timeoutMs`, `sandbox_permissions`, or `justification` argument is also rejected. These calls remain ordinary `pwsh` calls and are not cached or scheduled as git prefetch.
- The revision is the repository's current git `HEAD`, read with `git -C <resolved workdir> rev-parse --verify HEAD`. A valid 40–64 hexadecimal object id is required. A missing git executable, non-repository directory, unborn `HEAD`, or other failure makes the call pass through without caching.
- The lookup is scoped to the session `agentId`, the `pwsh` tool-definition fingerprint, the normalized plan key, the normalized workdir path key (case-insensitive on Windows), and `HEAD`. On a hit the service requires the stored `HEAD` to equal the current `HEAD` and the stored command plan to equal the incoming plan. It returns the cached structured `value` as `{ isError: false, value }` without executing `pwsh`; the Host renders content and logs the call normally.
- A candidate whose `HEAD` no longer matches is dropped and produces a `command-stale` audit event; the real `pwsh` call then runs. Candidate pruning also applies the command cache's TTL and capacity.
- Only self-contained foreground successes are stored: the outer result must have `isError: false`, no `concludesTurn: true`, and no additional contexts, and `value` must have `kind: 'foreground'`, `exitCode: 0`, `timedOut !== true`, and `aborted !== true`. The serialized `value` must be no larger than `maxValueChars` UTF-8 bytes. `HEAD` is checked again after execution and must still equal the pre-execution `HEAD` before a write. Interrupted, failed, background, oversized, or otherwise non-qualifying results are never stored. Cached command values receive the same deep-frozen `structuredClone` treatment as read values.
- The command cache is an in-memory LRU bounded by `maxCommandEntries`; entries expire `commandTtlMs` after insertion. Cache failures are swallowed and never change the original tool result. The git cache wrapper, its store, and the git prefetcher are created/registered only when both `prefetchEnabled` and `gitPrefetchEnabled` are true. With `prefetchEnabled: false`, ordinary `pwsh` git-log calls pass through uncached and `gitReuse` is `null`.

The command cache does not generalize to other git commands, revisions, flags, pipes, redirections, shell constructs, or background/timeout/sandbox variants. Its version boundary is `HEAD`, not file bytes or a full repository snapshot: worktree contents and uncommitted changes are not hashed. `git.log` prefetch, described below, uses only the fixed whitelisted command and is a separate feature from the cache.

### Client draft probe

`client.js` registers a headless component in the `conversation.composer.dock` slot (`id: "dsh-speculative-draft"`, `order: 100`). It reads `draft`, `draftRev`, and `phase` from the composer's published input state through the slot's `useInput` hook and sends a same-origin `POST /api/speculative/draft` with:

```json
{ "sessionId": "…", "instanceId": "…", "revision": 0, "phase": "plain", "text": "…" }
```

- After a change, an eligible `plain` draft waits 350 ms before sending. Eligibility means `draft.trim().length >= 4`.
- The Client hard-caps the raw draft at 8192 characters. It does not know the Host's `maxDraftChars`; the Host applies its own cap independently.
- A draft that is ineligible, or any phase other than `plain` (sent as `phase: "busy"`), produces an empty `text` clear immediately (0 ms delay).
- Identical consecutive payloads are not re-sent. A non-OK response or failed fetch resets the dedupe state so a later state change can retry.
- Each effect owns an `AbortController`; cleanup clears the timer and aborts that pending request. A late non-OK response or rejection clears the dedupe ref only if `lastSent` still holds that request's signature.
- This probe renders nothing. Draft text is not written to disk, the session log, the audit file, or a remote model.

### Client status indicator

`client.js` also registers a visible status component in the same `conversation.composer.dock` slot (`id: "dsh-speculative-status"`, `order: 101`).

Both the status indicator and the dashboard tab described below call the shared `useStatsPoll()` hook. It performs the immediate and 5-second same-origin stats polling, visibility refresh, abort-on-refresh, failure retention, and unmount cleanup; each mounted component gets its own instance.

- After mount it immediately requests same-origin `GET /api/speculative/stats` with JSON accept headers. It polls again on a 5-second timer after each refresh. When `document.visibilityState` becomes `visible`, the `visibilitychange` listener triggers an immediate refresh and restarts the timer. A refresh aborts a still-pending prior request and ignores responses from superseded requests.
- A failed request, non-OK response, malformed JSON, or fetch exception is silent and leaves the last valid displayed summary in place. When there is no valid data, or a successful snapshot has no positive displayed count, the component returns `null` and shows nothing.
- The text is `Speculative · reuse N · prefetched M`, where `N = reuse.exactHits + reuse.rangeHits + gitReuse.exactHits` and `M = prefetch.stored + sequencePrefetch.stored + streamPrefetch.stored + gitPrefetch.ok`. Missing, non-numeric, or non-positive values contribute zero; each pointer dereference tolerates absent or `null` buckets.
- It renders a `<span>` with `role="status"`, `aria-live="polite"`, and `aria-atomic="true"`. Styles inherit `color`, set `opacity: 0.65`, `fontSize: 12px`, `lineHeight: 1.4`, `pointerEvents: none`, `userSelect: none`, and `whiteSpace: nowrap`.
- The indicator reads only aggregate counters. It is a compact composer-dock line, separate from the dashboard tab; neither surface displays paths, draft text, session identifiers, or performance ratios, and neither changes any configuration.

### Plugins dashboard tab

`client.js` registers `SpeculativeDashboard` in the Host's `plugins.tab` slot:

```js
{ name: 'plugins.tab', id: 'dsh-speculative-dashboard', order: 100, label: 'Speculative' }
```

After the bundle is loaded, open **Plugins** and select **Speculative** in the page's tab row (Plugins → Speculative). The tab is read-only and non-interactive: it has no buttons, inputs, links, configuration editing, write actions, or new routes. It reads only the existing `GET /api/speculative/stats` snapshot through the same `useStatsPoll()` hook as the status indicator. When no snapshot has arrived yet, it shows `Waiting for Host statistics…`; the status indicator returns `null` in that state. A failed poll keeps the last valid snapshot on screen.

When a snapshot is available, the tab renders:

- A header `Speculative acceleration` with `v{stats.version}`.
- Four summary cards:
  - **Reuse hits** = `reuse.exactHits + reuse.rangeHits + gitReuse.exactHits`;
  - **Prefetched results** = `prefetch.stored + sequencePrefetch.stored + streamPrefetch.stored + gitPrefetch.ok`;
  - **Stale drops** = `reuse.staleDrops + gitReuse.staleDrops`;
  - **Active jobs** = the sum of `active` over the four prefetchers (`prefetch`, `sequencePrefetch`, `streamPrefetch`, `gitPrefetch`).
- **Reuse caches** table: the `read` row, plus a `git-log` row when `gitReuse` is a non-null object; columns `Entries`, `Lookups`, `Exact hits`, `Range hits`, `Misses`, `Stores`, `Stale drops`.
- **Prefetch jobs** table: rows `Draft file`, `Sequence`, and `Stream`, plus a `Git log` row when `gitPrefetch` is a non-null object; columns `Scheduled`, `Stored / ok` (Git log uses `ok`; the others use `stored`), `Skipped`, `Filtered`, `Stale`, `Failed`, `Cancelled`, `Error`, `Active`.
- **Adaptive feedback** table: one row per tracked feedback source, sorted by source label; columns `Source`, `Stored`, `Hits`, `Score`, `Weight`. When there are no samples, a placeholder row `No feedback samples yet` is shown with `Stored` 0, `Hits` 0, `Score` `0.500`, and `Weight` `1.000`.
- A footer with `Draft sessions`, `history sessions`, and `sequence sessions` counts, followed by a label for each `features` entry whose value is exactly `true`.

Missing, non-numeric, non-finite, or non-positive counters count as `0`. Integer values render as-is; non-integer numbers render to three decimal places. The tab shows no file paths, draft text, session identifiers, commands, or cached content. It is not an independent main dashboard panel, has no charts or history browser, keeps no persistent metrics store, and adds no stats fields, configuration keys, or feedback attribution.

Its inline styles use `dsw-alias` CSS variables with fallbacks: `--dsw-alias-label-primary` (`inherit`), `--dsw-alias-label-secondary` (`inherit`), `--dsw-alias-border-l1` (`rgba(127, 127, 127, 0.25)`), `--dsw-alias-bg-layer-1` (`transparent`), and `--dsw-alias-brand-primary` (`inherit`). No stylesheet file or third-party dependency is added.

### Host draft route and memory store

`POST /api/speculative/draft` exists only when `draftEnabled` is true and the Host connection exposes `connection.fetch.register`. The route runs through the Host connection; the Client calls it with `credentials: "same-origin"`. The plugin adds no separate authentication layer.

`DraftStore` keeps one latest record per session in memory, bounded by `maxDraftSessions`:

- `sessionId` must be a non-empty string of at most 128 characters. A non-object request body returns HTTP 400 `{ "ok": false, "error": "bad-request" }`; invalid session input returns HTTP 200 `{ "ok": false, "reason": "bad-session" }`.
- `phase` is `"plain"` only when explicitly `"plain"`; every other value is normalized to `"busy"`. Text is retained only in the plain phase and is truncated to `maxDraftChars`. Leaving the plain phase clears stored text, candidates, and graph.
- A lower `revision` from the same `instanceId` is rejected with HTTP 200 `{ "ok": false, "reason": "stale-revision" }` and does not modify the record. A different page instance may replace the record. A repeat with the same instance, revision, phase, and text returns `unchanged: true` using the stored snapshot, without recomputing candidates or the graph, re-auditing, or rescheduling work.
- The route returns `ok`, `accepted`, `unchanged`, `revision`, `phase`, candidate summaries (`id`, `capability`, `title`, `confidence`), and a compact graph summary when one was built. Candidate arguments and the full stored graph are not included. In the graph summary, every task id is opaque (`t1`, `t2`, …) and each branch's `tasks` and each task's `dependencies` are mapped to those same opaque ids; the response never contains internal task ids, draft queries, or raw file paths.

### Rule candidates

For plain drafts of at least 4 trimmed characters, keyword and path rules derive up to three read-only hints. These are metadata, not commands copied from draft text.

| Candidate | Signal | Arguments | Confidence |
|---|---|---|---:|
| `workspace.resolve` | project or Git language | `{}` | `0.5` |
| `files.list` | project language | `{ "path": "." }` | `0.5` |
| `git.log` | Git language | `{ "limit": 20 }` | `0.65` with a recent/latest cue, otherwise `0.55` |
| `file.read` | explicit path in the draft (at most two unique paths) | `{ "path": "<detected path>" }` | `0.7` |
| `files.search` | search language, no explicit path, and no Git language | `{ "query": "<first 80 characters>" }` | `0.4` |

Project cues include 项目, 仓库, 工程, 代码库, repo, repository. Git cues include 提交, 历史, commit, git log, revision. Search cues include 搜索, 查找, grep, find. Explicit paths may be Windows drive paths, Unix-style paths with an extension, or relative paths with a recognized extension. Candidates are deduplicated, sorted by descending confidence, and capped. Rule-based derivation itself never returns more than three candidates. Every rule candidate carries the internal tag `source: "rule"`; that tag is not included in the draft response.

`file.read` candidates may enter the file prefetchers described below. A `git.log` candidate may trigger the fixed whitelisted git prefetch described below. `workspace.resolve`, `files.list`, and `files.search` remain candidates or planned graph tasks only and are not executed.

### Recent-read (follow-up) candidates

A bounded per-session list records files touched by real, non-speculative `read` calls that reached path resolution. Cache hits and failed reads count as real calls; speculative prefetch reads are excluded. The list is recency-ordered, deduplicated, and bounded by `historyPerSession`; the number of session lists is bounded by `maxDraftSessions`.

When `historyEnabled` is true and a plain draft has no explicit recognized file path, a follow-up cue (继续, 接着, 下一步, 然后, 再看, 再检查, 刚才, 之前, 同样, 还是, 又来) or a project-review cue (project language plus 检查/分析/审查/看看/问题/review/check/bug) turns recent files into low-confidence `file.read` candidates (`confidence: 0.55`, `source: "history"`). At most `min(historyLimit, 2)` files are proposed. They merge with rule candidates by `id` and arguments, sort by confidence, and obey `maxCandidates`.

History recording is wired to the reuse wrapper whenever the Host plugin is enabled. `historyEnabled: false` stops historical files from being proposed as candidates; it does not erase already-recorded in-memory history.

### Intent graph

When `graphEnabled` is true and a plain draft has candidates, the Host builds and stores a branch/task graph on the draft record and returns its summary. The graph itself does not execute anything.

- Branches are `project`, `git`, `file`, `followup`, and `search` (plus `rule` for unmapped candidates).
- Branch probabilities are fixed: `project: 0.5`, `git: 0.65` with a recent/latest cue or `0.55` otherwise, `file: 0.7`, `followup: 0.55`, `search: 0.4`.
- A stored task is keyed internally by capability plus canonical arguments. If several branches reach the same task, its probability is the joint probability `1 - Π(1 - p_branch)`, rounded to three decimals. With a recent/latest Git cue, a `workspace.resolve` task shared by project and Git branches therefore has probability `1 - (1 - 0.5)(1 - 0.65) = 0.825`.
- `files.list` and `git.log` tasks receive a dependency on the `workspace.resolve` task when that task exists. Every task is stored with status `planned`.
- The draft response maps stored task ids (which contain canonical arguments) to opaque ids `t1`, `t2`, … in stored task order. It includes only branch ids/probabilities/opaque task ids and, for each task, opaque `id`, `capability`, `probability`, `branches`, and opaque `dependencies`. It never returns task arguments, query text, or raw paths.

The dedicated git prefetcher reacts to the `git.log` candidate directly; it does not consume graph tasks or execute `workspace.resolve`.

### Guarded read-only prefetch

`prefetchEnabled` is the master gate for all prefetch activity and for the speculation guard. When `prefetchEnabled` is true, file prefetch can be scheduled from three sources: draft `file.read` candidates, predicted next reads from the tool n-gram model, and closed `file_path` arguments seen in the assistant stream. With both `prefetchEnabled` and `gitPrefetchEnabled` true, a fourth, dedicated prefetcher handles draft `git.log` candidates. Each source uses its own prefetcher instance so counters and cancellation keys stay separate.

Common rules for the three file-prefetch sources:

- Only candidates with capability `file.read` and a non-empty path string are considered. `workspace.resolve`, `files.list`, `files.search`, graph tasks, writes, network access, MCP, and Skills are never executed by these prefetchers. `git.log` is handled only by the dedicated fixed-command git prefetcher below.
- The draft, sequence, and stream schedulers weight candidates before selecting targets. Weighted confidence is `(numeric candidate.confidence or 0) * feedback.weight(candidate.source ?? default)`; the default source is `rule` for the draft prefetcher, `sequence` for the sequence prefetcher, and `stream` for the stream prefetcher. `createPrefetcher.schedule` discards candidates with weighted confidence below the fixed `0.35` threshold, sorts the survivors by descending weighted confidence, and only then slices to `maxPerDraft` (`maxPrefetch` for draft, `1` for sequence and stream). Incoming candidate `confidence` values are not modified.
- A new schedule on the same job key aborts the previous active job for that key. Jobs run with an `AbortController` combined with a `prefetchTimeoutMs` timeout.
- The session's working directory is obtained with `workingDirectory.ensure(agent, signal)`. Without a valid cwd, agent, tools registry, or `read` definition, no read is executed. A raw absolute path is normalized; a relative path is resolved with `path.resolve(cwd, raw)`. Every path first passes the lexical containment check. No lexical survivor means `filtered` (`outside-workspace`). The cwd is then `fs.realpath`'d; failure or abort at that stage produces `filtered` (`realpath-failed`) or `cancelled` (`aborted`). Each lexical survivor is also `fs.realpath`'d; nonexistent or unreadable targets are skipped, and a real target must be inside the real cwd. If none survive, the job is again `filtered` (`outside-workspace`). Tool-call arguments keep the normalized absolute lexical path.
- Reads are invoked as `tools.execute({ calls, signal, maxParallelToolCalls: 1, agent })` inside `speculation.run({ agentId: agent.id })`, with `log` and `toolStep` omitted. The file prefetcher's speculation scope permits only `read` (its default `allows` predicate). These calls therefore do not become session call/result events, and the plugin itself never appends session events.
- A successful prefetched result is written to the same in-memory, session-scoped reuse cache through `recordResult`. It can serve a later real read by that session. Prefetch writes do not emit the ordinary `store` audit event, but they do increment `reuse.stores` and affect the `reuse.entries` count; prefetcher outcomes are tracked separately. `recordResult` has no pre-read guard: it still rejects a store if an available after-read provider/stat sample differs from the post-digest sample, but changes during the prefetched `read` itself remain outside the cache guarantee.
- A new schedule on the same key, leaving the plain phase, timeout, or session disposal aborts the affected job. An abort listener removes the active entry from the prefetcher's `active` map when the composite signal aborts, including on timeout. A throw observed while the signal is aborted is `cancelled`; a normal return whose manual controller or composite signal is aborted is `stale` and is not recorded.

### Whitelisted git-log prefetch

When `prefetchEnabled` and `gitPrefetchEnabled` are true, a draft candidate with capability `git.log` triggers a dedicated read-only prefetch. The command is always fixed as:

```json
{ "description": "Show recent git commits", "command": "git log -20 --oneline" }
```

- It runs `pwsh` through local `tools.execute({ calls: [call], signal, agent })` inside `speculation.run`. Neither `log` nor `toolStep` is passed.
- The speculation scope for this job sets `allows` to admit only a `pwsh` call whose arguments still pass the whitelist and resolve to the same session cwd and the same `git-log:oneline:20` plan. Its `read` and other tool names are denied in that scope. The guard's approval handling remains in force.
- The session cwd must resolve; the session cwd must be a git worktree with a readable `HEAD`; and `tools.get('pwsh', agent)` must return a `pwsh` definition. If there is no cwd, the job is `skipped` with reason `no-cwd`. If `HEAD` is unavailable, it is `skipped` with reason `not-a-git-worktree`. If no `pwsh` definition exists, it is `skipped` with reason `no-pwsh-tool`.
- Scheduling a new job for a session cancels the previous active git-prefetch job for that session before considering the new candidates. Only the first `git.log` candidate is used. A new draft, leaving the plain phase, timeout, or agent disposal aborts the job. An abort listener removes its active entry on manual cancellation or timeout even if `run` has not unwound. After execution, an aborted manual controller or composite signal reports `stale` (not `ok`); a throw while the signal is aborted reports `cancelled`.
- `gitPrefetch` counts `scheduled`, `ok`, `failed`, `skipped`, `cancelled`, `stale`, `error`, and `active`. An execution result with `isError === false` counts `ok`; anything else counts `failed`. The job does not append session events and does not read draft text as a command. It is local-only and does not execute `files.list`, `files.search`, or `workspace.resolve`.

### Speculation guard

The speculation guard is installed with prepend priority only when `prefetchEnabled` is true:

- On `tools/pre-execute`, for calls inside a speculation scope matching the same agent id, the guard reads `speculation.getStore().allows`. If `allows` is a function it decides; if absent it defaults to `exec.name === 'read'`. A false decision is denied (`SPEC_NOT_ALLOWED`). For an allowed call, an `ask` decision from the underlying policy is converted to a denial (`SPEC_APPROVAL_REQUIRED`). Prefetch never opens an approval prompt. Calls outside a matching scope pass through.
- On `approval/request`, a request from the same speculative agent scope receives `"rejected"`.
- The three file-prefetch sources use the default `read`-only predicate. The git prefetcher supplies its own narrow `pwsh` predicate for the same-cwd `git-log:oneline:20` plan. This allow-list change does not open ordinary `pwsh` calls to caching: the command-cache wrapper separately accepts only the documented whitelist, local host, foreground result, and success conditions.

### Tool n-gram prediction

With `prefetchEnabled` and `sequenceEnabled` true, the Host observes real `tools/result` events that carry a defined `toolStep` and are not inside a speculation scope.

- A successful `read` (with `isError === false` and a non-empty `value.path`) becomes a read token carrying that path. Every other result, including a failed read, becomes a tool-name token.
- The predictor learns contexts of order 1 through `ngramOrder` (maximum 3) over the last tokens in that session. It predicts by trying the longest context first and backing off to shorter contexts. The best next token must have count at least `sequenceMinCount` and share `count / total` at least `sequenceMinConfidence`.
- A prediction schedules one file-read prefetch only when the next token is a read with a path, and only when that path differs from the read just observed. Only `tools/result` observations update counts; speculative calls and calls without `toolStep` do not.
- The synthetic prediction candidate is tagged `source: "sequence"`; its confidence is multiplied by `feedback.weight("sequence")` only for prefetch selection and ordering.
- Sessions and learned edges are bounded. Sessions are evicted oldest-first beyond `maxDraftSessions`; each session keeps at most 512 learned edges by dropping the lowest-count edge when over budget, and keeps only the last `ngramOrder` tokens. Pruning an edge also subtracts its count from the matching context total; zero totals and empty context tables are removed, so learned edges and context totals stay in sync. Settings are static thresholds; no online tuning is implemented.

### Streaming tool-call prefetch

With `prefetchEnabled` and `streamPrefetchEnabled` true, the Host listens to `agent/assistant-stream`.

- Deltas accumulate per session, attempt, and block index. A `tool-call-delta` contributes its name and `argumentsDelta` to that call slot. Once the accumulated name is exactly `read`, the parser looks for a complete, closed JSON string value for the `file_path` field. A full parse is tried first and may find top-level `file_path` in any key order. For partial arguments, extraction is allowed only when the text (after optional whitespace) begins with `{` and `"file_path"` is the first top-level key (optional whitespace around colon); a scanner then extracts that closed string, including escapes. Partial buffers that start with another key are not prefetched.
- The first closed `file_path` seen for a call schedules one file-read prefetch under a per-call job key (`stream:<sessionId>:<attemptId>:<index>`). Rescheduling the same call key cancels its prior active job. A `block-end` tool-call block named `read` with string arguments is the fallback and replaces the accumulated arguments for that slot.
- The streamed call's synthetic candidate carries fixed confidence `0.75` and `source: "stream"`; weighting with `feedback.weight("stream")` affects only prefetch selection and ordering.
- Buffers are hard-capped: at most 128 attempt buffers (the oldest is evicted when a new attempt would exceed this), at most 64 call slots per attempt (new indices beyond that are ignored), and at most 32768 UTF-16 characters of accumulated arguments per call. Exceeding the per-call size sets an `overflow` marker that stops further partial parsing for that slot; an in-bounds `block-end` can replace the arguments and clear the marker. Full-JSON parsing still follows top-level `file_path`, while partial extraction must start with `file_path` as described above. Evicting an attempt buffer does not cancel already scheduled jobs.
- An `end` frame with `outcome.kind === "abandoned"` cancels all jobs buffered for that attempt. For any `end`, its per-session job keys are removed from the stream registry (and the session map is deleted when empty), and the attempt buffer is discarded. Committed or otherwise non-abandoned attempts leave already scheduled jobs running so a prefetched file can serve the real call. Session disposal cancels outstanding stream jobs and removes related buffers and registry entries.
- Early extraction is a heuristic: a path may be prefetched from arguments that later fail validation or belong to a call the model does not execute. It still passes through the same cwd filter and guard.

### Adaptive feedback

`src/feedback.js` exports `FeedbackStore`, an in-memory per-source counter used to weight speculative file prefetch:

- Production wiring records `stored` and `hits` under five source labels: `rule`, `history`, `sequence`, `stream`, and `git`. The store keeps at most 32 distinct sources by default (`maxSources: 32`). It ignores non-string, empty, or longer-than-64-character source labels, and it does not admit a new source once 32 are tracked; existing sources keep accumulating. There is no new configuration key for this store.
- For a tracked source, `score(source) = (hits + 1) / (stored + 2)` and `weight(source) = 0.5 + score(source)`. With no data, `score` is the `0.5` prior and `weight` is `1.0`. The nominal practical range is about `0.5–1.5`: repeated stores with no hits pull a source toward `0.5`, while frequent hits move it toward or above `1.0`. `hits` and `stored` are independent counters and the weight is not clamped, so repeated hits on the same cached result can exceed `1.5`.
- Rule and history candidates get `source: "rule"` in `src/intent-rules.js` and `source: "history"` respectively. `index.js` tags sequence predictions with `source: "sequence"` and streamed calls with `source: "stream"`. Git command-cache hits and stores report the fixed source label `git`; a store written by the fixed git prefetcher through the same cache is also counted under `git`.
- `createReuseService` accepts `onHit(source)` and `onStore(source)`. A prefetched read records its candidate source through `recordResult`; a successful cache write calls `onStore(source)`. A real, non-speculative `read` served from the cache by an exact or covered-range hit calls `onHit(entry.source)`. A hit inside a `speculation.run` scope is still served and counted in reuse statistics, but does not update feedback. A real read that writes the cache on its ordinary path has no prediction source, so it does not call `onStore`.
- `createGitReuseService` calls `onHit("git")` only for a non-speculative `command-hit`, and `onStore("git")` after a successful `command-store`. The callback invocation is wrapped so feedback errors never alter a tool result.
- Draft file-prefetch candidates use `confidence * feedback.weight(candidate.source ?? "rule")`; sequence and stream prefetchers use their source as the default. All three use `minWeightedConfidence: 0.35`. Weighting affects only prefetch target selection: filter, descending sort, then `maxPerDraft` truncation. The candidates stored for a draft and returned by `POST /api/speculative/draft` keep their original `confidence`; feedback only influences which candidates are prefetched and in what order. The git prefetcher is fixed to one command and does not use candidate weights.
- `GET /api/speculative/stats` includes top-level `feedback` with each tracked source's `stored`, `hits`, `score`, and `weight` (the last two rounded to three decimals). It contains no file paths, draft text, commands, or session identifiers.

Feedback is an in-memory heuristic smoothing ratio, not a validated probabilistic model or a guarantee of online learning. With few samples its weight is close to neutral. Repeated high-hit sources are favored in selection; repeated stores without hits lower the weight, and a source can fall below the `0.35` threshold so its candidates are filtered out at their original confidence. Counters are shared across sessions and agents within one Host plugin instance, are not persisted, and reset on Host restart or plugin reload. See [Known limits and non-goals](#known-limits-and-non-goals).

### Stats endpoint

When the Host connection exposes `connection.fetch.register`, `GET /api/speculative/stats` returns a same-origin JSON snapshot with `Cache-Control: no-store`. It contains aggregate data only:

- `version`: package version string;
- `features`: `draftEnabled`, `prefetchEnabled`, `sequenceEnabled`, `streamPrefetchEnabled`, `gitPrefetchEnabled`, `historyEnabled`, `graphEnabled`;
- `reuse`: `entries`, `lookups`, `exactHits`, `rangeHits`, `misses`, `stores`, `staleDrops`;
- `gitReuse`: `null` unless both `prefetchEnabled` and `gitPrefetchEnabled` are true; otherwise the command store's `entries`, `lookups`, `exactHits`, `rangeHits`, `misses`, `stores`, `staleDrops`. For the current git command path, hits increment `exactHits`, HEAD-change drops increment `staleDrops`, and successful writes increment `stores` (the generic lookup/miss/range counters remain zero);
- `draft`, `history`, `sequence`: each with `sessions`;
- `feedback`: an object keyed by tracked source label (production wiring: `rule`, `history`, `sequence`, `stream`, `git`), each mapping to `{ stored, hits, score, weight }`; `score` and `weight` are rounded to three decimals. It is `{}` until a source is first recorded;
- `prefetch`, `sequencePrefetch`, `streamPrefetch`: each either `null` (disabled) or counters `scheduled`, `stored`, `skipped`, `filtered`, `stale`, `failed`, `cancelled`, `error`, plus `active`;
- `gitPrefetch`: `null` when either master prefetch or git prefetch is disabled, otherwise `scheduled`, `ok`, `failed`, `skipped`, `cancelled`, `stale`, `error`, plus `active`.

There are no file paths, command text, draft texts, or session identifiers in the response. The JSON endpoint is consumed by the small status indicator and the read-only dashboard tab; neither adds fields. Provider FsVersion verification adds no stats fields: `reuse` keeps exactly the seven counters listed above.

## Install

1. Verify that the DSH installation satisfies `engines.dsh: "^0.3.0-rc.2"`.
2. Clone or download this repository and keep the local directory intact.
3. In DSH, open **Plugins** and add the checkout directory as a **local directory / local bundle**. Choose the repository root, which contains `package.json` and `cordis.patch.yml`.
4. The bundle's actual local package name is `@local/dsh-speculative`. Its patch inserts one Host plugin row: id `dsh-speculative`, name `@local/dsh-speculative`, with the configuration preset from `cordis.patch.yml`. The package's `dsh.client` metadata loads the Client module for the web platform, registering the draft probe, the status indicator, and the Plugins dashboard tab. Once loaded, the Plugins page shows a read-only `Speculative` tab; see [Plugins dashboard tab](#plugins-dashboard-tab).
5. Adjust configuration on that Host plugin row. Setting `enabled: false` makes the Host `apply` return before creating any cache, routes, guards, listeners, or prefetchers. Removing the bundle removes both the Host and Client halves.

There is no separate build step for the plugin and no third-party runtime dependency declared in `package.json`. Local development and tests use Node 24's built-in modules plus the git executable used by the git-log helpers and fixtures.

To disable only the diagnostic audit file, set `auditFile: ""`. The shipped bundle preset sets `auditFile: "reuse-audit.jsonl"`, which resolves under the plugin directory's `.state/` folder. A relative `auditFile` that resolves outside `.state` through `..` is rejected and silently disables audit output; absolute paths are used as given.

## Configuration

Defaults and acceptance ranges come from `readConfig` in `index.js`. Invalid, non-integer, or out-of-range numeric values fall back to the listed default. Boolean switches are disabled only by an explicit `false`. The 0.2.0 surface has 25 keys.

| Key | Default | Accepted values | Effect |
|---|---:|---|---|
| `enabled` | `true` | boolean; `false` disables | Master Host switch. `false` returns immediately from `apply`. |
| `maxEntries` | `512` | integer 1–100000 | `read` reuse cache capacity. |
| `ttlMs` | `600000` | integer 1000–86400000 | `read` entry lifetime measured from insertion. |
| `maxFileBytes` | `4194304` | integer 1–2147483647 | Files above this size are not versioned or cached for `read` reuse. |
| `maxValueChars` | `524288` | integer 1–2147483647 | Cap on the UTF-8 byte length of the serialized `value` for both read reuse and git-log command reuse. |
| `draftEnabled` | `true` | boolean; `false` disables | Create `DraftStore`, process draft inputs, and register the draft route. Also required for draft-driven prefetch. |
| `maxCandidates` | `3` | integer 1–20 | Overall cap on merged candidates stored and returned per draft. Rule derivation alone still yields at most three. |
| `maxDraftChars` | `8192` | integer 1–65536 | Host-side truncation of plain-phase draft text kept in memory. The Client's 8192 cap is separate and fixed. |
| `maxDraftSessions` | `64` | integer 1–1024 | Maximum sessions in `DraftStore`, `ReadHistory`, and the n-gram predictor. |
| `prefetchEnabled` | `true` | boolean; `false` disables | Master gate for draft/sequence/stream file prefetch, git.log prefetch, the git command cache, the speculation guard, and their event wiring. `false` leaves `gitReuse` and `gitPrefetch` `null` and makes local pwsh git-log calls pass through uncached. |
| `maxPrefetch` | `2` | integer 1–8 | Maximum `file.read` targets per draft file-prefetch job. Sequence and stream prefetchers each use one target. |
| `prefetchTimeoutMs` | `3000` | integer 200–60000 | Timeout for each prefetch job, including git.log prefetch. |
| `historyEnabled` | `true` | boolean; `false` disables | Offer recent files as follow-up candidates. Recording still occurs while reuse is active. |
| `historyLimit` | `2` | integer 1–8 | Recent files requested per follow-up draft; historical candidate derivation caps the list at two. |
| `historyPerSession` | `16` | integer 1–256 | Maximum files kept in one session's recent-read list. |
| `sequenceEnabled` | `true` | boolean; `false` disables | Learn per-session tool n-grams and prefetch predicted reads. Effective only with `prefetchEnabled`. |
| `sequenceMinCount` | `2` | integer 1–100 | Minimum count of the best next token for a prediction. |
| `sequenceMinConfidence` | `0.5` | finite number 0–1 | Minimum `best.count / total` for a prediction. |
| `ngramOrder` | `2` | integer 1–3 | Longest learned/predicted context order, with backoff to shorter orders. |
| `streamPrefetchEnabled` | `true` | boolean; `false` disables | Buffer streamed tool-call arguments and prefetch closed `read` `file_path` values. Effective only with `prefetchEnabled`. |
| `gitPrefetchEnabled` | `true` | boolean; `false` disables | Secondary git gate. With `prefetchEnabled` true, enables the whitelisted local git-log command cache, the fixed git.log draft prefetcher, and its narrow speculation allow-list. Either this or `prefetchEnabled` being false disables both git features and makes `gitReuse`/`gitPrefetch` `null`. |
| `maxCommandEntries` | `256` | integer 1–100000 | Capacity of the separate git-log command cache (`gitReuse.entries`). |
| `commandTtlMs` | `300000` | integer 1000–86400000 | Git-log command entry lifetime measured from insertion. |
| `graphEnabled` | `true` | boolean; `false` disables | Build and store the intent graph for plain drafts with candidates. |
| `auditFile` | `""` (`readConfig`); bundle preset `"reuse-audit.jsonl"` | string | Empty disables audit output. A non-empty relative path must resolve inside the plugin directory's `.state/`; an escaping `..` path silently disables audit. An absolute path is used as given. |

## Privacy, locality, and safety boundaries

- **Memory-only runtime state.** Read reuse entries, git-log command entries, draft records, read history, n-gram tables, stream buffers, active jobs, feedback counters, and all other counters are held in process memory. Cached `value` objects are deep-frozen clones where cloning succeeds. Restarting the Host loses all state, including feedback weights; both caches start cold. The only optional persistent output is the diagnostic audit file.
- **Read-only.** The plugin implements no writes. Executable speculative actions are `read` and the narrowly whitelisted `pwsh` git-log plan; arbitrary shell, background work, writes, and other git commands are not prewarmed or cached. Speculative calls omit `log` and `toolStep`; speculative work does not write session events or session logs. A real call served from either cache is returned through the ordinary `tools/execute` path and is logged by the Host like any other tool result.
- **Draft handling.** Draft text lives only in `DraftStore` in Host memory, is sliced to `maxDraftChars`, and is cleared when the phase leaves `plain`, the session record is evicted, or the agent is disposed. It is never stored in the session log, the audit file, or sent to a remote model. The draft HTTP response and stats endpoint contain no draft text, and the graph summary uses opaque task ids so neither draft queries nor raw paths appear in the response. Repeating an unchanged snapshot returns the stored summary without recomputing. Draft text is not copied into a command: `file.read` candidates may enter file prefetch, and a `git.log` candidate triggers only the fixed command `git log -20 --oneline`. `workspace.resolve`, `files.list`, and `files.search` are not executed.
- **Diagnostic audit disclosure.** When `auditFile` is non-empty, enabled, and resolves to an allowed path (relative paths may not escape `.state`), the plugin appends JSONL locally with a serialized write chain; write errors are ignored. For a non-speculative `read`, `store`, `hit`, and `stale` events include the requested file path plus offsets/line counts, but never file contents. `hit` events also carry `verifiedBy`: `fs` for a provider FsVersion match or `sha256` for a digest match. Inside speculation, read-reuse `hit`/`stale` audit records replace `file` with `target`, a 12-hex SHA-256 prefix of the requested path (offsets/line limit, hit kind, and `verifiedBy` remain); speculative reads never emit `store`. Draft events record only phase, revision, character count, candidate ids, and timestamp. N-gram, stream, file-prefetch, command-cache (`command-hit`, `command-stale`, `command-store`), and `git-prefetch` events use 12-hex SHA-256 target hashes and/or the canonical plan, never raw paths, raw commands, workdirs, stdout, stderr, draft text, or document content. The audit file is local; treat it as diagnostic metadata.
- **Local execution only for reuse.** Calls targeting a remote host (`exec.host !== undefined`) pass through to the original tool with no `read` hit/history entry/cache write and no git command hit/cache write. Prefetchers run only through the Host's local `tools.execute` path.
- **Path resolution and version checks.** Real reads accept absolute paths directly or resolve relative paths through `workingDirectory.ensure`; if resolution is unavailable, the call passes through. Read reuse compares normalized requested and returned paths (case-insensitive on Windows) and does not unify symlink aliases. File prefetch enforces lexical cwd containment first, then requires `fs.realpath` on cwd and each surviving target with the real target inside the real cwd; nonexistent or unreadable targets are skipped. Git command reuse requires the planned workdir inside the session cwd, then realpaths both and requires the real workdir inside the real cwd and matching the planned workdir path key; aliases that change that key pass through. Git prefetch uses its fixed plan and captured cwd; any git cache hit/store still passes the command wrapper's realpath gate. Git command reuse checks `HEAD` before lookup and again before a store; it does not hash worktree files.
- **Verification window.** With a usable DSH fs service and a stored `fsVersion`, a read hit compares the current provider FsVersion obtained through `fs.resolve(filePath, { signal })` and `fs.stat(target, signal)` with the recorded string; equality passes, and any non-null difference is treated as stale and dropped without a hash comparison. That provider version is the DSH filesystem service's stale-guard contract, not a content-hash proof; a provider that returns an erroneous or stale version is a DSH fs contract issue, outside this plugin's guarantee. Without a usable provider version, lookup falls back to bounded streaming SHA-256 over the file's current bytes: 64 KiB chunks, a regular-file/`maxFileBytes` check from `stat`, and cumulative-byte rechecks. For store population, an ordinary real `read` miss samples a pre-read guard before `next()`: provider version first, otherwise a regular-file stat `{ size, mtimeMs, ctimeMs }`. `remember` samples `beforeProvider` after read. When it is non-null, a present non-null pre-read `guard.beforeVersion` must match it, a pre-read stat guard in the cross-mode case must match the current stat, digest must be non-null, and post-digest `afterProvider` must equal `beforeProvider`; only then is `fsVersion` stored. When `beforeProvider` is null, a pre-read stat baseline (or an after-read stat baseline when no pre-read stat exists) must remain unchanged through digest when non-null, and a successful record stores `fsVersion: null` with its SHA-256 fallback. Any detected mismatch therefore only skips caching; the real result is returned and no `store` audit event is emitted. Prefetch writes through `recordResult` have no pre-read guard: they check from the returned read value through digest, so changes during the prefetched `read` itself remain outside the cache guarantee. When provider versions are unavailable, the stat guard compares only `size`, `mtimeMs`, and `ctimeMs`; it is not a content proof and can miss changes that leave those fields equal. These checks narrow the race window but do not eliminate all filesystem TOCTOU, and changes after hit verification remain outside the guarantee. Files larger than `maxFileBytes`, read values above `maxValueChars` bytes, and command values above `maxValueChars` bytes are not cached. Git output is versioned by `HEAD` only: if `HEAD` changes between checks, the entry is not served or written; if git's output changes while `HEAD` stays the same, that is outside the cache's guarantee.
- **Fail-open behavior.** Lookup errors, cache population errors, history-record errors, feedback callback errors, and audit errors never alter a real tool call's outcome. Realpath failure in the git cache passes the real call through; realpath failure in file prefetch filters it. Prefetch failure is confined to its own counters/audit and never blocks the real call. The speculation guard denies rather than escalating to a prompt when an allowed speculative call would need approval.

## Known limits and non-goals

- **Read-only dashboard tab, not a full operator surface.** `GET /api/speculative/stats` remains a raw JSON endpoint. The Client renders the small `Speculative · reuse N · prefetched M` composer-dock indicator and a read-only `Speculative` tab in the Plugins page. That tab is aggregate-only and non-interactive over the existing snapshot: there is no independent main dashboard panel, charting, history view, filter control, configuration editing UI, or persistent metrics store.
- **No write operations.** There is no write, edit, delete, or write prewarming. General shell execution is not offered: the only cached host command shape is the whitelisted `git log --oneline` query, and the only speculative command is the fixed `git log -20 --oneline` prefetch.
- **No MCP or Skills prewarming.** The plugin does not warm MCP resources or Skills. Executable speculation is only `read` and the whitelisted git-log `pwsh` plan.
- **Limited git command syntax.** Only `git log --oneline` with one explicit limit in 1–50 (`-n`, `-n <n>`, or `--max-count=<n>`), optional `HEAD`, and no other tokens is eligible. Other git subcommands, revisions, flags such as `--graph`, `-C`, pipes, shell metacharacters, duplicate flags, background mode, explicit timeouts, sandbox permissions, and justifications are not cached or prefetched. For an ordinary real `pwsh` call such arguments still pass through; they simply receive no command-cache benefit.
- **Other `git.log`, `files.list`, `files.search`, and `workspace.resolve` tasks are still hints only.** A `git.log` candidate triggers only the fixed `git log -20 --oneline` prefetch; it does not run an arbitrary limit or graph task. `files.list`, `files.search`, and `workspace.resolve` never execute, and graph tasks remain `planned`.
- **Git feature preconditions.** Both `git.log` prefetch and the command cache need both `prefetchEnabled` and `gitPrefetchEnabled`. Prefetch also needs a draft in the plain phase with a `git.log` candidate, an eligible agent, the `workingDirectory` service, a session cwd that is a readable git worktree, and a `pwsh` tool definition; missing any skips or avoids the job. The command cache needs working-directory resolution, a valid local `pwsh` definition, a whitelisted plan, and successful realpath workdir checks.
- **No cache sharing across sessions or restarts.** Read entries and command entries are scoped to the session that produced them and are not shared. The audit file is not reloaded.
- **Cache scope is structured values only.** `read` reuse accepts only valid read values, exact or covered line windows; command reuse accepts only successful foreground `pwsh` results for the whitelist. Neither caches rendered content, presentation metadata, errors, background or aborted calls, turn-concluding results, or results with additional contexts.
- **Relative reuse depends on the working-directory service.** Without `workingDirectory.ensure`, relative reads are not eligible (the absolute-only read path still works), git command reuse passes through, and prefetch without cwd is skipped.
- **Input state is limited.** Cursor position and input-method composition state are not part of the published `InputState` read by the Client draft probe; candidates rely only on draft text, phase, revision, and session history. Candidate generation is keyword/path heuristics, not semantic understanding. The status indicator and dashboard tab use only aggregate stats counters and do not interpret content.
- **Prediction is heuristic and best-effort.** N-gram predictions need enough repeated real results and can be wrong. Stream prefetch triggers on the first closed `file_path` string and may read a file the call never uses. Prefetched data expires or is discarded if the draft is not sent or the model does not read a covered window; it can have no user-visible effect. Git prefetch can run even if the draft never becomes a real tool call.
- **Adaptive feedback is heuristic, in-memory, and shared.** `FeedbackStore` uses a smoothed per-source hit ratio, not a validated probability model or a learned-threshold guarantee. Small samples stay near neutral (`weight 1.0`); frequent hits raise a source's weight, and repeated stores without hits lower it until the fixed `0.35` weighted-confidence threshold can filter its candidates. The nominal weight range is about `0.5–1.5`, but there is no hard upper clamp when hits outpace stores. Feedback counts successful prefetch stores (including git command-cache stores produced by the fixed git prefetcher inside speculation), non-speculative real read cache hits, and non-speculative git command-cache hits; speculative hits and ordinary real read writes do not update feedback. All sources share counters across sessions and agents for the lifetime of the Host plugin instance, so feedback is not isolated per user or session, is lost on restart or reload, and survives individual agent disposal. No performance improvement is claimed or guaranteed.
- **Different layers apply different path rules.** Read reuse matches normalized paths without symlink unification. File prefetch and the git command cache apply lexical checks followed by `fs.realpath` containment; file prefetch skips nonexistent/unreadable targets, and the git cache rejects symlink or alternate-spelling workdirs whose realpath key differs. `maxFileBytes` governs read-cache versioning, not whether the original tool may read a large file.
- **TTL is fixed from insertion.** Hits move an entry in recency order but do not extend its TTL. Expired entries are removed lazily during candidate lookup or by capacity eviction on insertion. Git entries are additionally stale when `HEAD` changes.
- **Provider FsVersion is optional and conservative.** Without `ctx.get('fs')`, a valid non-empty `info.version` for a regular file, or an entry carrying a stored `fsVersion`, read hits use the SHA-256 fallback. A non-null provider-version mismatch drops the entry without hash comparison even when bytes are unchanged. The fast path trusts DSH's filesystem version contract and does not itself prove content identity; it is not used for git-log command entries.
- **Read-window freshness is best-effort.** Ordinary real `read` misses sample a pre-read provider version or fallback stat before execution, and `remember` applies branch-specific provider/stat checks across the read and digest and rejects a store on any detected mismatch (when post-read `beforeProvider` is null, the stat-baseline branch governs). Prefetch writes through `recordResult` have no pre-read guard: changes during the prefetched read itself are not covered; only changes detected from read completion through digest reject the store. With provider versions unavailable, the stat guard compares only `size`, `mtimeMs`, and `ctimeMs`, so it is not content proof and may miss changes that leave those fields equal. A cache hit is verified when served, but changes after verification remain outside the guarantee; full filesystem TOCTOU elimination is not claimed.
- **Bounds and cleanup.** N-gram sessions are capped by `maxDraftSessions`, learned edges at 512 per session, and pruning subtracts the removed count from the matching context total and deletes zero totals/empty contexts. Stream buffers are capped at 128 attempts, 64 call slots per attempt, and 32768 argument characters per call; the per-session stream job-key registry has no separate numeric cap, but a buffered attempt's `end` removes its keys and disposal removes the rest. If an attempt buffer is evicted at the 128 cap, its scheduled job keys are no longer tracked and remain in the registry until disposal. Feedback has a fixed default cap of 32 distinct source labels and no agent-disposal cleanup. Prefetchers remove active entries on completion, cancellation, replacement, or composite timeout; git prefetch keeps at most one active job per session. On agent disposal, DraftStore, ReadHistory, n-gram state, read cache entries, command cache entries, active jobs, stream buffers, and stream registry keys for that agent are removed (cache drops do not increment stale-drop counters); feedback counters are process-wide and remain. Counters stay cumulative for the Host process, and the optional audit file grows by append while enabled.
- **No performance guarantees.** No benchmark, hit-rate, latency, token-savings, or user-count figures are claimed. Read reuse benefits depend on whether a later request reads a covered window of the same unchanged file in the same session. The recorded local microbenchmark measures only the SHA-256 fallback hit path without a DSH fs service; it does not measure the provider FsVersion fast path or real DSH hit latency. Git reuse benefits depend on a repeated whitelisted command in the same session, definition, workdir, and `HEAD`; git prefetch and the Client status/dashboard polling are best-effort and do not promise a speedup.

## Development and tests

Requires Node 24. Run the suite from the repository root with Node's built-in test runner (no package manager needed):

```bash
node --version
node --test "test/*.test.mjs"
```

Run one test file:

```bash
node --test test/reuse.test.mjs
```

The 0.2.0 suite contains 67 tests, including dedicated `fs-version` provider-version and stat read-window race tests, feedback, git-log/git-reuse/git-prefetch, realpath containment, graph-redaction, store-freezing, bounded-digest, n-gram pruning, hard-cap, and Client stub-React rendering tests for the status indicator and dashboard. Validation on Node v24.19.0 ran the command above with **67 tests, 67 passed, 0 failed**. Tests use temporary directories and synthetic fixtures only. CI runs the same command on `ubuntu-latest` and `windows-latest` with Node 24. This is a test-suite result, not a performance benchmark. See [CONTRIBUTING.md](CONTRIBUTING.md) for change guidelines.

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — Host/Client structure, DSH integration points, data flow, state bounds, and invariants.
- [docs/DETAIL.md](docs/DETAIL.md) — behavioral and wire-level reference for reuse decisions, git command grammar/cache, draft payloads, adaptive feedback, prefetch outcomes, prediction, streaming extraction, status indicator, dashboard tab, and audit events.
- [docs/ROADMAP.md](docs/ROADMAP.md) — V0.0–V1.0 milestones with current progress and remaining boundaries.
- [docs/BENCHMARKS.md](docs/BENCHMARKS.md) — reproducible local microbenchmark instructions, sample output, and interpretation limits.
- [CHANGELOG.md](CHANGELOG.md) — 0.2.0 preview contents and known boundaries.
- [CONTRIBUTING.md](CONTRIBUTING.md) — development, tests, documentation, and review expectations.
- [SECURITY.md](SECURITY.md) — private vulnerability reporting and the security model in brief.

## License

MIT. See [LICENSE](LICENSE). Copyright (c) 2026 dsh-speculative contributors.
