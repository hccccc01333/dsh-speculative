# Changelog

This is the first changelog entry for `dsh-speculative`. Versions before 0.2.0 were internal and are not released. The 0.2.0 preview is prepared but not yet published.

## 0.2.0 — First preview (not yet published)

`dsh-speculative` 0.2.0 is the first open-source preview of a Host + Client DeepSeek Harness bundle for local, read-only speculative acceleration. It targets DSH `^0.3.0-rc.2` and is licensed under the MIT License.

### Included in this preview

**Verified read result reuse**

- Wraps local `read` execution on `tools/execute` and serves a verified prior result without re-executing the read tool.
- Accepts same-session calls with identical canonical arguments or a line interval fully covered by the cached window when `limit` is explicit.
- Checks a tool-definition fingerprint over name, description, parameters, output schema, and host fields.
- Verifies a hit with the optional provider FsVersion fast path first when the record has a non-empty `fsVersion`: a non-null current provider version equal to it passes, while a non-null mismatch drops the candidate as stale without a hash fallback, even if file bytes are unchanged. If the record has no provider version, the callback is unavailable, or the current value is `null`, lookup falls back to bounded streaming SHA-256 (64 KiB reads, `stat` plus cumulative byte checks against `maxFileBytes`) compared with the recorded `version`.
- Adds optional `createReuseService` callback `fsVersion(agent, filePath, signal)`. `index.js` wires it only when the Host exposes `ctx.get('fs')`: `fs.resolve(filePath, { signal })` followed by `fs.stat(target, signal)` supplies `info.version`; only a regular file (`info.type === 'file'`) with a non-empty string version returns `String(info.version)`. An absent service, invalid info, or ordinary error yields `null`/`undefined`; errors propagate when the execution signal is aborted. The git-log command cache does not use this callback.
- `remember` still computes a streaming SHA-256 before every store and records it as `version`. It first samples `beforeProvider = await providerVersion(exec, value.path)`. If `beforeProvider` is non-null, a pre-read `guard.beforeVersion` that is present and non-null must equal it; in the rare case where the pre-read provider sample was `null` but `guard.beforeStat` was captured, `remember` stats `value.path` now and requires `sameStat`. It then computes a mandatory non-null digest and samples `afterProvider`; `afterProvider === beforeProvider` is required before caching, and only then is `fsVersion` set to `beforeProvider`. If `beforeProvider` is `null`, it sets `baseline = guard?.beforeStat ?? await fileStatGuard(exec, value.path)`, rejects a present pre-read stat that does not `sameStat` against `baseline`, computes a mandatory non-null digest, and, when `baseline` is non-null, re-stats after digest and rejects unless `sameStat(baseline, afterStat)`; only then is the record stored with `fsVersion: null` and its SHA-256 fallback. `sameStat` compares `size`, `mtimeMs`, and `ctimeMs` for exact equality. A detected mismatch now skips caching instead of storing a `null` provider version after unequal samples. Records therefore contain both `version` and `fsVersion`. Several candidates sharing a canonical path reuse one provider-version read and one fallback digest per lookup through call-local `Map`s. `maxFileBytes`, `maxValueChars`, strict read argument keys, audit shape, feedback attribution, stats shape, and the 25 configuration keys are unchanged.
- Adds a pre-read guard for ordinary real `read` misses: after lookup misses and before `next()`, `handle` samples `beforeVersion = await providerVersion(exec, normalizedArgs.file_path)`; if that is `null`, it sets `beforeStat = await fileStatGuard(...)`, which accepts only a regular file and captures `{ size, mtimeMs, ctimeMs }`, yields `null` on ordinary stat errors, and propagates abort. It passes `{ beforeVersion, beforeStat }` to `remember`.
- Guard rejection only suppresses cache population: it returns `false` before `ReuseStore.add`, emits no `store` audit event, adds no statistics field or configuration key, and does not increment `reuse.stores` or `reuse.entries`; the real tool result is returned unchanged and ordinary lookup/miss accounting still applies. Prefetch writes through `recordResult` have no pre-read guard and still compare only a non-null after-read provider/stat baseline with the post-digest sample, so changes during the prefetched read itself remain outside the cache guarantee. The stat guard detects only `size`/`mtimeMs`/`ctimeMs` changes, is not content proof, and does not eliminate all filesystem TOCTOU. Version `0.2.0`, the 25 configuration keys, audit events, and stats fields are unchanged.
- Adds two `fs-version` tests: a provider-version change during the read prevents caching the stale value while the next stable read caches; and a file change during the read prevents caching when no provider version exists.
- Accepts only `read` arguments containing `file_path`, `offset`, and `limit`; any extra key makes the call ineligible for hits, caching, and history. Stored read values are deep-frozen `structuredClone` copies so downstream mutation cannot alter cache entries.
- Writes speculative read-reuse `hit`/`stale` audit records with `target` (12-hex SHA-256 prefix of the requested path) instead of raw `file`; ordinary non-speculative hit/stale/store events retain raw path metadata and speculative reads never emit `store`. `hit` events include `verifiedBy: "fs"` for a provider FsVersion match or `"sha256"` for a fallback digest match.
- Resolves absolute paths directly and relative paths through `workingDirectory.ensure`; passes remote-host calls through.
- Stores only validated structured read values, within `maxFileBytes` and `maxValueChars`; skips errors, turn-concluding results, and results with additional contexts.
- Uses bounded in-memory LRU storage (`maxEntries`) with fixed-from-insertion TTL (`ttlMs`), session isolation, stale-entry dropping, and fail-open lookup/population behavior.
- Tracks lookups, exact/range hits, misses, stores, stale drops, and entries for the stats endpoint.

**Whitelisted git-log command cache**

- Adds a local-only command reuse wrapper for `pwsh` on `tools/execute`, independent of the `read` cache and created/registered only when both `prefetchEnabled` and `gitPrefetchEnabled` are true.
- Accepts only `git log --oneline` with one explicit limit in 1–50 (`-<n>`, `-n <n>`, or `--max-count=<n>`) and optional `HEAD`. Tokens after `git log` may be ordered arbitrarily; duplicates and every other token are rejected.
- Resolves optional `workdir` relative to the session cwd, requires lexical containment inside that cwd, then realpaths both cwd and planned workdir and requires the real workdir inside the real cwd with a matching path key. Symlink or alternate-spelling aliases that fail that check pass through uncached.
- Rejects `run_in_background: true`, any defined `timeoutMs`, `sandbox_permissions`, or `justification`.
- Uses plan key `git-log:oneline:<n>` plus the resolved workdir path key, the session `agentId`, and the `pwsh` definition fingerprint. `description` is ignored for cache identity.
- Versions entries with git `HEAD` from `git rev-parse --verify HEAD` (40–64 hex characters). A hit requires the same version and plan. A HEAD change drops the old candidate (`staleDrops`, `command-stale`) and lets the real command run.
- Caches only successful foreground results: outer `isError: false`, `concludesTurn !== true`, no additional contexts, `value.kind === 'foreground'`, `value.exitCode === 0`, not timed out or aborted, and serialized value ≤ `maxValueChars` UTF-8 bytes. It rechecks `HEAD` after execution and stores only if it still equals the pre-execution value. Stored command values are deep-frozen clones where cloning succeeds.
- Returns `{ isError: false, value }` on a hit without executing `pwsh`; the Host renders content and logs the call normally. Lookup/population errors never alter the original call.
- Uses a separate in-memory `ReuseStore` bounded by `maxCommandEntries` and `commandTtlMs`; created/registered only when `prefetchEnabled && gitPrefetchEnabled`. Tracks entries/hits/stores/stale drops under `gitReuse`.

**Git-log draft prefetch**

- A plain-phase draft with a `git.log` candidate schedules the dedicated git prefetcher when both `prefetchEnabled` and `gitPrefetchEnabled` are true.
- Always issues the fixed local `pwsh` call `{ description: 'Show recent git commits', command: 'git log -20 --oneline' }` inside `speculation.run`, with `tools.execute` called without `log` or `toolStep`.
- The speculation scope's `allows` predicate admits only `pwsh` calls that still pass the whitelist and resolve to the same session cwd and `git-log:oneline:20` plan; `read` and other tool names are denied in that git scope.
- Skips when the session cwd is absent, `HEAD` cannot be read as a git worktree, or no `pwsh` tool definition is available. Reports `no-cwd`, `not-a-git-worktree`, or `no-pwsh-tool` reasons.
- Keeps one active job per session; a new schedule cancels the prior job, and leaving plain phase, timeout, or agent disposal aborts it. An abort listener removes the active entry on manual cancellation or composite timeout; a throw while aborted reports `cancelled`, and a normal return after controller or composite-signal abort reports `stale`. Tracks `scheduled`, `ok`, `failed`, `skipped`, `cancelled`, `stale`, `error`, and `active` under `gitPrefetch`.
- Emits `git-prefetch` audit events tagged `source: 'git'`, with hash-prefixed target where present, outcome, optional reason, and elapsed milliseconds. Raw commands and outputs are not audited.

**Speculation guard**

- The prepended `tools/pre-execute` guard now decides through `speculation.getStore().allows`: a function when supplied, otherwise the default `read`-only predicate.
- File draft/sequence/stream prefetch uses the default (`read` only). Git prefetch supplies the narrow same-cwd `git-log:oneline:20` `pwsh` predicate.
- For an allowed call, an `ask` decision from the underlying policy becomes a denial (`SPEC_APPROVAL_REQUIRED`); a disallowed call is denied (`SPEC_NOT_ALLOWED`). Prefetch never opens an approval prompt.
- The prepended `approval/request` guard still returns `"rejected"` for requests from the same speculative agent scope.

**Client draft probe**

- Registers a headless component in `conversation.composer.dock` (`id: dsh-speculative-draft`, `order: 100`).
- Reads `draft`, `draftRev`, and `phase` through `useInput`.
- Debounces eligible plain drafts by 350 ms after the last change, requires at least 4 trimmed characters, hard-caps sent raw text at 8192 characters, and clears immediately outside the plain phase.
- Clears timers and aborts pending draft fetches on effect cleanup; a late non-OK/failure clears the dedupe ref only when it still holds that request's signature.
- Posts only to same-origin `POST /api/speculative/draft`; renders nothing; does not send draft text to a remote model or write it to disk.

**Client status indicator**

- Registers `dsh-speculative-status` in `conversation.composer.dock` at order `101`.
- Immediately requests same-origin `GET /api/speculative/stats` and polls again every 5 seconds; a `visibilitychange` to visible triggers an immediate refresh. A newer refresh aborts the prior in-flight request.
- Failures and malformed responses are silent and keep the last valid summary. With no valid data, or a successful snapshot with no positive displayed count, the component returns `null`.
- Displays `Speculative · reuse N · prefetched M`, with `N = reuse.exactHits + reuse.rangeHits + gitReuse.exactHits` and `M = prefetch.stored + sequencePrefetch.stored + streamPrefetch.stored + gitPrefetch.ok`.
- Inherits `color`, uses `opacity: 0.65`, `fontSize: 12px`, `pointerEvents: none`, and exposes `role="status"`, `aria-live="polite"`, `aria-atomic="true"`.
- This is a compact counter indicator; it shares `useStatsPoll()` with the separate read-only Plugins dashboard tab and is not an operator control surface.

**Client dashboard tab**

- Adds `SpeculativeDashboard` and registers it in the Host's `plugins.tab` slot as `{ name: 'plugins.tab', id: 'dsh-speculative-dashboard', order: 100, label: 'Speculative' }`. Users open the `Speculative` tab in the Plugins page's tab row (Plugins → Speculative).
- Extracts the stats polling logic into a shared `useStatsPoll()` hook used by both `SpeculativeStatus` and `SpeculativeDashboard`. On mount it immediately requests same-origin `GET /api/speculative/stats` with `credentials: 'same-origin'`; each refresh aborts the previous in-flight request and schedules the next poll after 5000 ms. A `visibilitychange` to visible refreshes immediately and resets the timer. Cleanup clears the timeout, removes the listener, aborts the current request, and ignores late responses.
- Failed requests, non-2xx responses, malformed JSON, and fetch exceptions are silent and retain the last valid stats snapshot. With no snapshot yet, the dashboard renders `Waiting for Host statistics…` and the status indicator returns `null`.
- The tab is read-only and non-interactive over the existing stats payload: no buttons, inputs, configuration editing, write actions, new routes, or persistent metrics store; stats shape, the 25 configuration keys, and feedback attribution are unchanged.
- Renders the header `Speculative acceleration` with `v{stats.version}` and four summary cards: `Reuse hits` = `reuse.exactHits + reuse.rangeHits + gitReuse.exactHits`; `Prefetched results` = `prefetch.stored + sequencePrefetch.stored + streamPrefetch.stored + gitPrefetch.ok`; `Stale drops` = `reuse.staleDrops + gitReuse.staleDrops`; `Active jobs` = the `active` counts of all four prefetchers.
- Renders a `Reuse caches` table with a `read` row and, when `gitReuse` is a non-null object, a `git-log` row; columns `Entries`, `Lookups`, `Exact hits`, `Range hits`, `Misses`, `Stores`, `Stale drops`.
- Renders a `Prefetch jobs` table with rows `Draft file`, `Sequence`, and `Stream`, plus `Git log` when `gitPrefetch` is a non-null object; columns `Scheduled`, `Stored / ok` (Git log uses `ok`, the others use `stored`), `Skipped`, `Filtered`, `Stale`, `Failed`, `Cancelled`, `Error`, `Active`.
- Renders an `Adaptive feedback` table with one row per feedback source sorted by source label; columns `Source`, `Stored`, `Hits`, `Score`, `Weight`. With no samples it shows the placeholder row `No feedback samples yet` (Stored 0, Hits 0, Score `0.500`, Weight `1.000`).
- Footer shows `Draft sessions`, `history sessions`, and `sequence sessions` counts and a label for each `features` entry whose value is `true`. Missing, non-numeric, non-finite, or non-positive counters render as `0`; integers render as-is and non-integers to three decimal places.
- Displays no file paths, draft text, session identifiers, commands, or cached content. Inline styles use `dsw-alias` CSS variables with `inherit`/`rgba` fallbacks (`--dsw-alias-label-primary`, `--dsw-alias-label-secondary`, `--dsw-alias-border-l1`, `--dsw-alias-bg-layer-1`, `--dsw-alias-brand-primary`); no third-party dependency or separate CSS file is added.
- Extends `test/client.test.mjs` to assert the third registration (`plugins.tab`) and adds a stub-React render test covering the status text `Speculative · reuse 3 · prefetched 2` and the dashboard's key table text and feedback weight.

**Host draft ingress and memory store**

- Registers `POST /api/speculative/draft` through the Host connection when `draftEnabled` and `connection.fetch.register` are available.
- Normalizes and bounds payloads in `DraftStore`: `sessionId` ≤128 characters, `instanceId` ≤64 characters, normalized revision and phase, text truncated to `maxDraftChars` only in plain phase.
- Rejects lower revisions from the same page instance as `stale-revision`; accepts replacement from a different instance; de-duplicates identical repeats as `unchanged` and returns the stored candidates/graph without recomputing, re-auditing, or rescheduling.
- Clears text, candidates, and graph when leaving plain phase; bounds concurrent session records by `maxDraftSessions`.
- Emits draft audit events with no draft text (phase, revision, character count, candidate ids only).
- On agent disposal, removes that session's `DraftStore` record.

**Candidate hints**

- Rule candidates for project, Git, explicit file paths, and search language: `workspace.resolve`, `files.list`, `git.log`, `file.read`, `files.search`, with fixed confidences and at most three rule candidates per draft.
- Per-session recent-read history from real, non-speculative reads (including cache hits and failed reads); speculative prefetch reads are excluded.
- Follow-up cues or project-review cues propose recent files as low-confidence `file.read` candidates when the draft contains no explicit path; merged, deduplicated, and capped by `maxCandidates`.
- Draft text is never executed as a command. `git.log` triggers only the fixed git prefetch; the other non-read hints remain metadata.

**Intent graph**

- Builds a per-draft branch/task graph when `graphEnabled` and plain-phase candidates exist.
- Branches `project`, `git`, `file`, `followup`, and `search` (plus `rule` for unmapped candidates).
- Computes joint task probability `1 - Π(1 - p_branch)`, rounded to three decimals, and gives `files.list`/`git.log` tasks a dependency on the shared `workspace.resolve` task when present.
- Stores tasks with `status: "planned"` and returns a compact graph summary in the draft response; the graph executes nothing.
- Graph responses map every stored task id to opaque `t1`, `t2`, … ids in task order; branch task lists and task dependencies use the same opaque ids. Internal ids, arguments, draft queries, and raw paths never appear in the response.

**Guarded file prefetch**

- Runs draft `file.read` candidates (up to `maxPrefetch`), n-gram predicted read paths (one), and streamed `read` tool-call paths (one) through a dedicated prefetcher per source.
- Resolves targets against the session working directory and keeps only lexically contained paths. It then realpaths cwd and each surviving target; nonexistent/unreadable targets are skipped and real targets must lie inside the real cwd. Missing cwd, agent, tools, or a `read` definition skips/avoids work as documented.
- Invokes `tools.execute` with `maxParallelToolCalls: 1`, `agent`, and abort signal, with `log` and `toolStep` omitted, inside a speculation scope.
- New draft snapshots reschedule/cancel; leaving plain phase cancels; timeout and session disposal abort. Composite-signal abort (including timeout) removes the active entry via an abort listener even before the run unwinds; a throw while aborted reports `cancelled`, a normal return after manual or composite abort is `stale` and discarded, and a replaced job cannot remove a newer job's active entry.
- Successful read results are recorded into the same session-scoped reuse cache for a later real read; prefetch writes suppress the ordinary `store` audit event while still counting toward `reuse.stores` and affecting `reuse.entries`.
- Prefetch audit uses hashed targets and outcome metadata, never raw paths, draft text, or file contents.

**Tool n-gram prediction**

- Observes real `tools/result` events with a defined `toolStep` outside speculation.
- Successful reads become path-bearing read tokens; every other result, including failed reads, becomes a tool-name token.
- Learns contexts of orders 1 through `ngramOrder` (max 3) and predicts with backoff to shorter contexts when count and share meet `sequenceMinCount` and `sequenceMinConfidence`.
- Schedules a single file-read prefetch when the predicted next token is a read with a path different from the just-observed read.
- Bounds predictor sessions by `maxDraftSessions` and learned edges by a fixed 512 per session. Pruning subtracts the removed edge's count from the matching context total, deletes a zero total, and removes an empty next-token context/table, keeping edge and context-total counts consistent. Speculative calls do not train the model; agent disposal removes that session's predictor state.

**Streaming tool-call prefetch**

- Buffers `agent/assistant-stream` `tool-call-delta` name/argument fragments per session, attempt, and block index.
- Caps stream state: at most 128 attempt buffers (oldest evicted first), 64 call slots per attempt (new indices beyond that ignored), and 32768 UTF-16 characters of arguments per call. An oversized delta sets `overflow` and stops partial extraction for that slot until a later in-bounds `block-end` may replace the arguments.
- Full JSON parses can locate top-level `file_path` in any key order. Partial JSON is parsed only when its text, after optional whitespace, starts with `{` and `"file_path"` as the first top-level key; the scanner then extracts a closed non-empty string including escapes.
- When the accumulated name is `read` and a closed non-empty `file_path` JSON string is accepted, schedules a file-read prefetch for that path under a per-call job key.
- Uses `block-end` `tool-call` arguments as fallback.
- Cancels attempt jobs on `outcome.kind === "abandoned"`. For a buffered attempt, every `end` removes that attempt's per-session job keys from the registry (deleting the session set when empty) and discards its buffer; committed/non-abandoned attempts leave already scheduled jobs running to feed the cache. Evicting the oldest attempt buffer at the 128 cap does not cancel its jobs or remove keys already placed in the registry that the evicted buffer no longer tracks; those remain until disposal.
- Session disposal cancels stream jobs and removes associated buffers and registry entries.

**Adaptive feedback**

- Adds `src/feedback.js` with `FeedbackStore`, an in-memory per-source tracker for `stored` and `hits`. Production wiring uses the source labels `rule`, `history`, `sequence`, `stream`, and `git`; the store defaults to at most 32 distinct source strings and ignores non-string, empty, over-64-character labels, and new labels beyond the cap.
- Scores each tracked source as `(hits + 1) / (stored + 2)` with a `0.5` prior when no data exists, and weights it as `0.5 + score` (neutral `1.0` with no data). The nominal practical weight range is about `0.5–1.5`; repeated hits are not clamped and can push a source above `1.5`.
- Rule and history candidates are tagged with `source: 'rule'` and `source: 'history'`; sequence predictions and streamed calls are tagged `source: 'sequence'` and `source: 'stream'` in `index.js`. Only file-prefetch candidates from draft, sequence, and stream are weighted; git prefetch remains one fixed, unweighted task.
- `createReuseService` accepts `onHit(source)` and `onStore(source)`: successful prefetch writes report their source through `recordResult`, non-speculative real exact/range cache hits report `entry.source`, and speculative hits do not update feedback. Ordinary real read writes have no prediction source and do not call `onStore`.
- `createGitReuseService` reports `onHit('git')` only for non-speculative command-cache hits and `onStore('git')` after successful command-cache stores, including a store written by the fixed git prefetcher while running inside speculation. Feedback callback errors are swallowed and never change a tool result.
- Draft, sequence, and stream prefetchers compute weighted confidence as `confidence * feedback.weight(candidate.source ?? default)` (`default` is `rule`, `sequence`, or `stream`) and set `minWeightedConfidence: 0.35`. `createPrefetcher.schedule` filters by the threshold, sorts descending by weighted confidence, then slices to `maxPerDraft`/`maxPrefetch`. Candidate `confidence` values, stored draft candidates, and draft HTTP responses are unchanged.
- `GET /api/speculative/stats` adds top-level `feedback` mapping each tracked source to `{ stored, hits, score, weight }` with `score` and `weight` rounded to three decimals. The object contains no paths, draft text, commands, or session identifiers.
- Adds `test/feedback.test.mjs` covering neutral weights, smoothed scores, source caps, threshold filtering, weighted candidate ordering, and the non-speculative feedback boundary. No configuration key is added; `readConfig` still has 25 keys and the package version remains `0.2.0`.

**Diagnostics, audit, and configuration**

- `GET /api/speculative/stats` returns `version`, feature switches including `gitPrefetchEnabled`, reuse counters, `gitReuse`, `draft`/`history`/`sequence` session counts, top-level `feedback`, and the four prefetcher counter snapshots (`prefetch`, `sequencePrefetch`, `streamPrefetch`, `gitPrefetch`) or `null`. `gitReuse`/`gitPrefetch` are `null` whenever either `prefetchEnabled` or `gitPrefetchEnabled` is false. No paths, raw commands, draft text, or session ids.
- The command store is exposed as `gitReuse`: `entries`, `lookups`, `exactHits`, `rangeHits`, `misses`, `stores`, `staleDrops`. The git prefetcher exposes `scheduled`, `ok`, `failed`, `skipped`, `cancelled`, `stale`, `error`, `active`.
- Adds audit events `command-hit`, `command-stale`, and `command-store` with canonical `plan` and 12-hex SHA-256 `target` of the resolved workdir (never raw command/workdir), and `git-prefetch` with outcome, hashed target where available, timing, optional reason, and `source: "git"`.
- Full 0.2.0 config surface in `readConfig` (25 keys): `enabled`, `maxEntries`, `ttlMs`, `maxFileBytes`, `maxValueChars`, `draftEnabled`, `maxCandidates`, `maxDraftChars`, `maxDraftSessions`, `prefetchEnabled`, `maxPrefetch`, `prefetchTimeoutMs`, `historyEnabled`, `historyLimit`, `historyPerSession`, `sequenceEnabled`, `sequenceMinCount`, `sequenceMinConfidence`, `ngramOrder`, `streamPrefetchEnabled`, `gitPrefetchEnabled`, `maxCommandEntries`, `commandTtlMs`, `graphEnabled`, `auditFile`.
- The bundle preset includes `gitPrefetchEnabled: true`, `maxCommandEntries: 256`, and `commandTtlMs: 300000`.
- Optional local JSONL diagnostic audit; relative `auditFile` paths must resolve inside the plugin directory's `.state/`. A relative path escaping via `..` silently disables audit output; an absolute path is used as given. The shipped bundle preset uses `reuse-audit.jsonl`; `readConfig` falls back to `""` (disabled).

**Project and licensing**

- Added standard MIT `LICENSE` with copyright `2026 dsh-speculative contributors`.
- Rewrote `README.md` for open-source users and added `CONTRIBUTING.md`, `docs/ARCHITECTURE.md`, `docs/ROADMAP.md`, and updated `docs/DETAIL.md`.
- Documented installation through DSH Plugins as a local directory/local bundle (no npm install or registry step is required).

### Known boundaries in 0.2.0

- **Memory-only:** read and command cache entries, draft records, read history, n-gram state, stream buffers, active jobs, feedback counters, and other counters are lost on restart. Only the optional audit file persists. No cache or feedback state is reloaded from the audit file.
- **Read-only with a narrow allow-list:** no write tools or write prewarming. Speculation permits only `read` and the fixed local `pwsh` git-log plan scoped by `allows`; approval is denied, never prompted. No arbitrary shell caching, MCP/Skills prewarming, or network prefetch.
- **Git command syntax is whitelist-only:** only `git log --oneline` with one explicit limit 1–50 and optional `HEAD`; other commands, revisions, extra flags, duplicate flags, shell constructs, background mode, explicit timeout, sandbox override, or justification are not cached or prefetched. Those real `pwsh` calls simply pass through.
- **Git version boundary is HEAD:** command entries are keyed by git HEAD, not a file digest or repository snapshot. Non-git directories, unavailable git, or unborn HEAD get no command caching. HEAD changes drop the old entry and force a real run. Worktree content and output changes that do not move HEAD are outside the guarantee.
- **Hints and planned tasks:** `workspace.resolve`, `files.list`, and `files.search` are never executed; graph tasks are `planned` data only. `git.log` is no longer only a hint: its candidate triggers only the fixed `git log -20 --oneline` prefetch, never a command assembled from draft text or graph tasks. No file-list or file-search prefetch exists.
- **Git features share both gates:** the command cache and `git.log` prefetch exist only when `prefetchEnabled && gitPrefetchEnabled`; `gitReuse` and `gitPrefetch` are otherwise `null`, and ordinary git-log `pwsh` calls pass through uncached when the master gate is off. Prefetch additionally needs a plain draft with `git.log`, a session cwd, a readable git worktree, and a `pwsh` definition; missing prerequisites produce a skip (or no schedule), not a real git run. Command cache also requires working-directory resolution, a valid local `pwsh` definition, a whitelisted plan, and realpath checks.
- **Local host and path boundaries:** read and git reuse ignore calls with `exec.host !== undefined`. Relative reads and git command caching require the working-directory service; prefetch requires a cwd. Read reuse matches normalized paths without symlink unification. File prefetch does lexical containment plus `fs.realpath` of cwd and each target with real containment required; nonexistent/unreadable targets are skipped. The git command cache also realpaths cwd and workdir, requiring real containment and a real workdir path key matching the planned key, so symlink or alternate-spelling aliases are rejected. Git prefetch uses the lexical fixed-plan scope; any cache hit/store still passes the command wrapper's realpath gate. The git version boundary remains HEAD, not worktree bytes.
- **Verification windows:** a read hit with a usable DSH fs service and a stored, non-empty `fsVersion` compares the current provider version; a non-null mismatch is conservatively stale and is dropped without SHA-256 fallback, even if content is unchanged. FsVersion is DSH's filesystem stale-guard contract, not proof of content identity; an erroneous or stale version from the provider is a DSH fs contract issue. Without a usable provider version, a read hit recomputes SHA-256 with a bounded streaming hash (64 KiB buffer; file size checked from `stat` and cumulative bytes) and compares it with `version`. For store population, an ordinary real `read` miss samples a pre-read guard before `next()`: provider version first, otherwise a regular-file stat `{ size, mtimeMs, ctimeMs }`. `remember` samples `beforeProvider` after read. When it is non-null, a present non-null pre-read `guard.beforeVersion` must match it, a pre-read stat guard in the cross-mode case must match current stat, digest must be non-null, and post-digest `afterProvider` must equal `beforeProvider`; only then is `fsVersion` stored. When `beforeProvider` is null, the pre-read stat or after-read stat baseline must remain unchanged through digest when non-null, and a successful record stores `fsVersion: null` with its SHA-256 fallback. Any detected mismatch therefore only skips caching; the original result is returned and no `store` audit event is emitted. Prefetch writes through `recordResult` have no pre-read guard: they compare a non-null after-read provider/stat baseline with the post-digest sample, so changes during the prefetched read itself remain outside the guarantee. Stat guards detect only `size`, `mtimeMs`, and `ctimeMs` changes and are not content proof. These guards narrow the window but do not eliminate all filesystem TOCTOU, and changes after hit verification remain outside the guarantee. Files above `maxFileBytes`, read values above `maxValueChars`, and command values above `maxValueChars` serialized UTF-8 bytes are not cached. Git stores only foreground, exit-zero, non-timed-out, non-aborted successes after confirming HEAD is unchanged.
- **Read-only dashboard tab, no operator controls:** the stats endpoint remains raw JSON, and the Client shows the compact `Speculative · reuse N · prefetched M` status indicator plus a read-only `Speculative` tab in the Plugins page that renders the same snapshot's aggregate counters. There is no independent main dashboard panel, charting, history browser, persistent metrics store, or configuration/control UI. The counters are not performance measurements; no speedup is promised.
- **Draft limitations:** cursor position and input-method composition state are not read; rules are keyword/path heuristics; the Client draft cap is a fixed 8192 characters independent of Host `maxDraftChars`. A successful stats snapshot with no positive displayed count hides the indicator; a failed poll leaves the previous valid data visible. The dashboard renders any valid snapshot (zero counts included) and keeps the last valid snapshot on a failed poll.
- **History recording:** real reads enter the in-memory recent list while the plugin is enabled; `historyEnabled` gates only whether those entries are proposed as candidates.
- **Best-effort prediction:** n-gram prediction needs repeated real observations and may be wrong; stream prefetch fires on the first closed `file_path` string and may prefetch a file the call never uses; git prefetch may run for a draft that is never sent as a tool call; prefetched data may expire or be discarded unused.
- **Adaptive feedback limits:** the score is a smoothed heuristic ratio, not a validated probability model or an online-learning guarantee. Low sample counts stay near the neutral weight; frequent hits raise a source's weight, while repeated stores without hits lower it until the fixed `0.35` weighted-confidence threshold can filter its candidates. There is no hard upper clamp on weight. Feedback counters are held only in memory, reset on restart or reload, and are shared across sessions and agents in one Host plugin instance rather than isolated per user or session; they are not cleared by individual agent disposal. Only successful stores (including git command stores written by the fixed git prefetcher), non-speculative real read cache hits, and non-speculative git command hits update feedback; speculative hits and ordinary real read writes do not. No performance improvement is claimed or guaranteed.
- **Bounds and cleanup:** n-gram learned edges are capped at 512 per session and pruning subtracts from and deletes matching context totals; stream state is capped at 128 attempt buffers, 64 call slots per attempt, and 32768 characters per call. The per-session stream job-key registry has no separate numeric cap; a buffered attempt's `end` removes its keys, disposal removes the rest, and keys for an evicted buffer remain until disposal. Active file/git prefetch entries are removed on completion, cancellation, replacement, or composite timeout. Agent disposal clears its DraftStore record, history, n-gram state, read/command cache entries, active jobs, and stream buffers/registries; cache drops do not count as stale drops. Git prefetch stays at one active job per session, while counters are cumulative. The optional audit file grows by append.
- **Input and cache scope:** read reuse applies only to local `read` with no extra argument keys, in the same session, exact or covered line windows, and does not share across sessions. With a usable provider version, a hit resolves the path and calls `fs.stat`, comparing FsVersion; without an available provider version it streams file bytes to compute SHA-256, and store always streams them once for `version`. Neither path re-emits a filesystem observation event. Cached read/command values are deep-frozen clones where `structuredClone` succeeds. Command reuse applies only to local whitelisted `pwsh`, same session, definition, canonical plan/workdir, valid realpath, and HEAD, with serialized value within `maxValueChars`; it does not use `fsVersion`.
- **No performance claims:** this preview states no benchmark, hit-rate, latency, token-savings, or user figures. Per-source feedback weighting is heuristic and does not tune configured thresholds; no contextual bandit, graph execution, or performance guarantee is implemented.
- **Roadmap status:** many later areas are still partial or planned; see [docs/ROADMAP.md](docs/ROADMAP.md). In particular, per-source feedback now weights file-prefetch candidates, but the fixed git command layer is not candidate-weighted adaptive prediction, the status indicator and read-only dashboard tab are not the full operator surface, and extra tests do not complete V0.9 hardening.

### Validation

The repository contains the following command and suite size:

```bash
node --test "test/*.test.mjs"
```

The 0.2.0 suite contains 67 tests, including the `fs-version` provider-version and stat read-window race tests, feedback, git-log/git-reuse/git-prefetch tests, Client stub-React rendering tests for the status indicator and dashboard, and hardening coverage for realpath containment, graph redaction, store freezing, n-gram total pruning, bounded file digests, and stream/reuse limits. Validation on Node v24.19.0: **67 tests, 67 passed, 0 failed**. Tests use temporary directories and synthetic inputs only; CI runs the same command on `ubuntu-latest` and `windows-latest` with Node 24. This is a test-suite result, not a performance benchmark.
