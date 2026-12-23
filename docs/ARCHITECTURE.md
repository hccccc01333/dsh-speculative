# Architecture — dsh-speculative 0.2.0

This document describes the structure of the 0.2.0 preview (not yet published) as implemented. It covers the Host and Client halves, module responsibilities, DSH integration points, data flow, bounded state, and the invariants that keep speculative work local and allow-listed. Wire-level details such as field normalization, command grammar, and audit event shapes are in [DETAIL.md](DETAIL.md).

## 1. Design scope and trust model

`dsh-speculative` is one DSH bundle with two cooperating halves:

- a **Host plugin** (`index.js`, exported as `@local/dsh-speculative`) that wraps local `read` execution and a whitelisted local `pwsh` git-log cache, stores verified results, ingests drafts, derives candidates and a planned intent graph, observes real tool results and assistant streams, tracks per-source feedback, and runs guarded read-only prefetch for files and the fixed git-log command;
- a **Client module** (`client.js`, exported as `@local/dsh-speculative/client`) that registers two components in the composer dock: a headless draft probe that posts debounced snapshots to the Host and a status indicator that polls aggregate stats.

The Host plugin declares `inject = ['tools']` and treats DSH services as optional capabilities obtained through `ctx.get(...)`: `workingDirectory`, `agents`, and `connection`. If a service is absent, the dependent feature is skipped rather than emulated. The Client has no direct access to the file system, caches, or prediction state. Its same-origin HTTP interactions are the draft `POST` and the stats `GET`.

Trust boundaries:

- DSH remains the source of truth and the owner of the session log. The plugin returns values through existing tool hooks and does not append session events itself.
- Draft text is untrusted hint material. It is parsed with fixed regular expressions and path patterns, bounded, held in memory only, and never copied into a tool command. `file.read` candidates may enter guarded file prefetch; a `git.log` candidate may trigger only the fixed whitelisted `git log -20 --oneline` prefetch.
- The `pwsh` git-log wrapper trusts neither the draft nor a caller-supplied label. It parses the actual command arguments against an exact whitelist, resolves `workdir` inside the session cwd, and validates the `pwsh` definition fingerprint and git `HEAD` before using cached output.
- Streamed tool arguments are untrusted until the real tool call exists. A closed `file_path` string can schedule a read-only prefetch, but execution still passes the cwd filter and speculation guard.
- File contents are returned only to the same session that performed a verified read or a prefetch for that session. Command results are scoped to the same session, tool definition fingerprint, plan, workdir, and git `HEAD`. Cache records are not shared across sessions. `FeedbackStore` is a separate process-wide counter set: its per-source stored/hit totals are shared across sessions and agents, but contain no cached values, paths, or identifiers.
- The optional audit file is local diagnostic output, not a session log or a second source of truth.

## 2. Component topology

```text
                         DSH web composer
       draft / draftRev / phase via useInput       status summary
                         │                            ▲
                         ▼                            │
          client.js: DraftProbe (headless)   SpeculativeStatus
          POST /api/speculative/draft        GET /api/speculative/stats
          debounce 350 ms, ≥4 chars          immediate + 5 s poll
                         │                    visibility refresh
                         │                            ▲
                         ▼ same-origin                │ same-origin
┌────────────────────────────────────────────────────┼─────────────┐
│ Host plugin: index.js apply(ctx, rawConfig)         │             │
│                                                     │             │
│  readConfig → bounded config; enabled=false returns early         │
│                                                                   │
│  ┌──────────────────────┐    ┌───────────────────────────────────┐│
│  │ Draft ingress        │    │ I/O result wrappers               ││
│  │ createDraftIngress   │    │ read: createReuseService          ││
│  │  → DraftStore        │    │   → read ReuseStore               ││
│  │  → intent-rules      │    │ git-log: createGitReuseService    ││
│  │  → intent-graph      │    │   → command ReuseStore + gitHead  ││
│  │  → onSnapshot        │    │ both on tools/execute             ││
│  └───────┬──────────────┘    └───────────────────────────────────┘│
│          │ schedule/cancel                                        │
│          ▼                                                        │
│  ┌───────────────────────────────────────────────┐                │
│  │ Prefetchers + speculation guard               │                │
│  │ file: draft · sequence · stream (allows=read) │                │
│  │ git: fixed git log -20 --oneline (narrow pwsh)│                │
│  │ tools/result, assistant-stream, agent/disposed│                │
│  └───────┬───────────────────────────────────────┘                │
│          │ tools.execute, no log/toolStep, inside speculation     │
│          ▼                                                         │
│   DSH local tools: read, or pwsh limited to the whitelisted plan  │
│                                                                    │
│  connection.fetch.register: POST /api/speculative/draft            │
│                             GET  /api/speculative/stats            │
└────────────────────────────────────────────────────────────────────┘
```

## 3. Module responsibilities

| File | Responsibility | Key exports / interfaces |
|---|---|---|
| `index.js` | Host entry. Reads package version, validates config, builds stores/prefetchers and the feedback store, wires DSH events and routes, aggregates stats. | `name`, `inject`, `readConfig(raw)`, `apply(ctx, rawConfig)` |
| `client.js` | Loader-registered Client module. Registers the headless draft probe (abortable debounced POST) and the visible composer-dock status indicator (5 s stats polling). | Loader id `@local/dsh-speculative`; slot `conversation.composer.dock`, ids `dsh-speculative-draft` (order 100) and `dsh-speculative-status` (order 101) |
| `src/store.js` | Generic in-memory LRU with capacity, TTL, recency ordering, and counters; used for read entries and, separately, git command entries. | `ReuseStore`: `add`, `candidates`, `hit`, `drop`, `noteLookup`, `noteMiss`, `stats`, `clear` |
| `src/reuse.js` | Validates `read` calls/results, resolves paths, checks file version and definition fingerprint, serves exact/range hits, writes cache entries, exposes `recordResult` for prefetch, and reports source feedback for prefetch stores and non-speculative hits. | `createReuseService({ ..., onHit, onStore })`, `definitionFingerprint` |
| `src/git-log.js` | Parses only the whitelisted git-log shape, resolves and checks `workdir`, rejects semantic-changing pwsh arguments, derives the plan key, and reads git `HEAD`. | `parseGitLogCommand`, `resolveGitWorkdir`, `planPwshGitLog`, `gitHead`, `isInside` |
| `src/git-reuse.js` | Wraps local `pwsh` git-log calls: lexical plus realpath cwd/workdir checks, HEAD-checked lookup, exact hit return, stale drop, fail-open real execution, value-size check, post-execution HEAD recheck and cache write, plus fixed `git` feedback callbacks. | `createGitReuseService({ store, audit, workingDirectory, gitHead, maxValueChars, onHit, onStore })` → `{ handle, stats }` |
| `src/git-prefetch.js` | Dedicated git.log draft prefetcher: one fixed `pwsh` call, narrow `allows`, cancellation including composite timeout, outcome counters, hashed audit. | `createGitPrefetcher({ tools, getAgent, workingDirectory, audit, timeoutMs, now, gitHeadFn })` → `{ schedule, cancel, size, stats }` |
| `src/derive.js` | Canonical stable argument serialization; strict read-argument validator (only `file_path`/`offset`/`limit`); read-value validation; line-window projection. | `canonicalArgs`, `isReadArgs`, `isReadValue`, `projectReadValue` |
| `src/version.js` | Bounded streaming file version digest: handle stat for regular-file/size, then SHA-256 in 64 KiB chunks with signal and cumulative-size checks. | `fileDigest(filePath, { maxBytes, signal })` |
| `src/hash.js` | Stable text hash used for definition fingerprints and audit target prefixes. | `sha256Text(text)` |
| `src/draft-store.js` | Bounded per-session draft records; revision ordering; phase clearing; bounded text. | `DraftStore`: `update`, `setCandidates`, `setGraph`, `get`, `clear`, `size` |
| `src/draft-ingress.js` | Validates request presence, updates the draft store, derives and merges candidates, builds graph, audits, notifies prefetch callback, formats HTTP response. | `createDraftIngress(...) → ingest(body)` |
| `src/intent-rules.js` | Keyword/path candidate rules, follow-up history candidates, merge/dedupe/sort; tags rule and history candidates with their source. | `intentSignals`, `deriveCandidates`, `deriveHistoryCandidates`, `mergeCandidates` |
| `src/intent-graph.js` | Branch/task graph over candidates with fixed branch probabilities, joint task probability, and planned status. | `buildIntentGraph({ text, candidates })` |
| `src/read-history.js` | Bounded per-session recency list of files from real reads. | `ReadHistory`: `record`, `recent`, `size` |
| `src/sequence-predictor.js` | Per-session tool-token n-gram learner/predictor and tool-result tokenization. | `ToolNgramPredictor`, `tokenFromToolResult` |
| `src/prefetch.js` | Speculation `AsyncLocalStorage` scope, allows-driven pre-execute/approval guard, guarded file-read prefetcher with lexical plus realpath containment, optional candidate weighting with threshold filter before descending sort and truncation, counters, cancellation. | `speculation`, `createSpeculationGuard`, `createPrefetcher({ ..., candidateWeight, minWeightedConfidence })` |
| `src/feedback.js` | In-memory per-source `stored`/`hits` counters for speculative predictions; computes a smoothed score and adaptive weight used only for file-prefetch candidate selection. Default cap is 32 distinct source strings. | `FeedbackStore`: `noteStore`, `noteHit`, `score`, `weight`, `stats` |
| `src/stream-args.js` | Top-level `file_path` extraction: full JSON parse first, permissive key order; partial scanner only when text begins with `{` and `"file_path"` as first key. | `extractJsonStringField`, `filePathFromArguments` |
| `cordis.patch.yml` | Bundle patch inserting the Host plugin row with the preview's default config, including the three git settings. | Row id `dsh-speculative`; name `@local/dsh-speculative`; 25 configured keys |
| `package.json` | Package identity, version, exports, files, engine target, DSH bundle/client metadata. | `version: "0.2.0"`, `engines.dsh: "^0.3.0-rc.2"`, `license: "MIT"` |

`icon.svg` and `locale/*.json` are bundle presentation assets and are not part of runtime prediction logic. Tests under `test/*.test.mjs` exercise the modules with synthetic fixtures and temporary git repositories.

## 4. DSH integration points

### 4.1 Package and bundle metadata

- `package.json` sets `"type": "module"`, exports `./index.js` as the package root, `./client.js` as `./client`, locale JSON templates, and the icon.
- `dsh.bundle.patch` points to `./cordis.patch.yml`. The patch performs an `insert` of one Host plugin row with id `dsh-speculative`, package name `@local/dsh-speculative`, and the config preset.
- `dsh.client` declares platform `web`, `immediately: true`, and injects `@deepseek-ai/dsh-client-ui-conversation`. This lets the Client module participate in the conversation composer surface.
- The Host's `apply` reads the plugin version from `package.json` at module load for `stats.version`.

### 4.2 Host services and events

| Integration point | Registered when | Behavior |
|---|---|---|
| `ctx.get('workingDirectory')` | At `apply` | Provides `ensure(agent, signal)` for relative `read` paths, git `workdir` planning, and prefetch cwd. Absent service disables relative read reuse, git command reuse, and all prefetch. |
| `ctx.get('agents')` | At `apply` | `agents.get(sessionId)` supplies the agent object for prefetch scheduling. Missing agent prevents scheduling. History uses the execution's own `agent.id`, not this lookup. |
| `ctx.get('connection')` | At `apply` | If `connection.fetch.register` exists, routes are registered through `ctx.effect`. |
| `ctx.tools` | Injected via `inject = ['tools']` | File prefetchers call `ctx.tools.get('read', agent)`; the git prefetcher calls `ctx.tools.get('pwsh', agent)`. Both use `ctx.tools.execute(...)`. |
| `ctx.on('tools/execute', handler)` | Read wrapper always when `enabled`; git wrapper only when `prefetchEnabled && gitPrefetchEnabled` | The read reuse service wraps real `read` calls. A second handler wraps eligible local `pwsh` git-log calls only behind both git/prefetch gates. Registered without `prepend`. |
| `ctx.on('tools/pre-execute', handler, { prepend: true })` | Only when `prefetchEnabled` | Speculation guard: uses the active scope's `allows` predicate, defaulting to `read`; disallowed calls are denied and an allowed call returning `ask` is denied. |
| `ctx.on('approval/request', handler, { prepend: true })` | Only when `prefetchEnabled` | Speculation guard: speculative approval requests from the same agent scope receive `"rejected"`. |
| `ctx.on('tools/result', handler)` | Only when `prefetchEnabled && sequenceEnabled` | Real tool results with `toolStep` and not in speculation are turned into tokens, observed, predicted, and may schedule one sequence file prefetch. |
| `ctx.on('agent/assistant-stream', handler)` | Only when `prefetchEnabled && streamPrefetchEnabled` | Stream frames are buffered per attempt/block; closed `file_path` values may schedule stream file prefetch; `abandoned` cancels. |
| `ctx.on('agent/disposed', handler)` | Cancellation handler only when `prefetchEnabled`; state-cleanup handler always when `enabled` | The prefetch handler cancels draft, sequence, git, and stream jobs for the agent and removes stream buffers/registry entries. The unconditional handler clears its DraftStore record, ReadHistory entries, n-gram state, read reuse entries, and command reuse entries. |
| `connection.fetch.register` draft route | `draftEnabled` and registration available | `POST /api/speculative/draft`, `requestBody: 'buffered'`, JSON response with `cache-control: no-store`. |
| `connection.fetch.register` stats route | Registration available (independent of `draftEnabled`) | `GET /api/speculative/stats`, JSON response with `cache-control: no-store`. |

Route registrations are wrapped in `ctx.effect` with ids `dsh-speculative:draft-route` and `dsh-speculative:stats-route`, so they follow the plugin context lifecycle when the Host supports effects.

### 4.3 Client integration

- `client.js` calls `window.__ModuleLoader__.load({ id, factory(require) { ... } })`. The factory obtains the loader-provided `react` module and returns `{ inject: ['slots'], apply(ctx) }`.
- `apply` uses `ctx.slots.inject('conversation.composer.dock', callback)` twice, registering `DraftProbe` at id `dsh-speculative-draft`, order `100`, and `SpeculativeStatus` at id `dsh-speculative-status`, order `101`.
- `DraftProbe` uses `useInput` selectors for `state.draft`, `state.draftRev`, and `state.phase`; `sessionId` comes from slot props. The component returns `null`.
- The draft probe uses an effect keyed on `sessionId`, `draft`, `revision`, `phase`. A `lastSent` ref stores the last signature sent; the effect dedupes identical payloads, sets a timeout (`350 ms` for eligible plain drafts, `0 ms` to clear otherwise), and creates an `AbortController`. Cleanup clears the timer and aborts the controller. Fetch uses `credentials: 'same-origin'`, JSON headers, the `POST` route, and the signal; a non-OK response or rejection resets `lastSent.current` to `null` only if it still equals that request's signature.
- `SpeculativeStatus` holds one summary state (`{ hits, prefetched }` or `null`), a 5-second timer, an in-flight `AbortController`, and a visibility listener. On mount it calls `tick()` immediately; every `tick()` starts a refresh and schedules the next timeout. A visible `visibilitychange` calls `tick()` again. Refresh aborts the prior request and issues same-origin `GET /api/speculative/stats` with an accept header. Only a valid response from the current controller updates state; all errors are caught silently so the last valid summary stays. The component renders `null` without a summary.

## 5. Data flow

### 5.1 Real `read`: lookup, verification, serve or execute

1. DSH dispatches a tool execution. The `tools/execute` wrapper receives `(exec, next)`. The read service runs before the git service in registration order and passes non-`read` calls through.
2. `service.handle` immediately passes through unless `exec.name === 'read'`, `exec.host === undefined`, `exec.agent.id` is a non-empty string, `exec.definition.name === 'read'`, and `isReadArgs(exec.arguments)` accepts the arguments. `isReadArgs` requires a non-empty string `file_path`, optional positive-integer `offset`/`limit`, and rejects any own key outside `file_path`, `offset`, and `limit`; an extra key therefore passes through with no lookup, cache write, or history entry.
3. The path is normalized: an absolute `file_path` uses `path.normalize`; a relative path calls `resolvePath(exec.agent, exec.signal, file_path)`, which uses `workingDirectory.ensure`. Failure or absence yields a pass-through. If normalization changed the string, a copy of the arguments with the absolute `file_path` is used for the rest of the call.
4. For non-speculative calls (`!speculation.getStore()`), `onRead(agentId, normalizedPath)` records the file in `ReadHistory`. A throw here is swallowed. Speculative calls never update history.
5. `definitionFingerprint` hashes canonical JSON of `{ name, description, parameters ?? null, output?.schema ?? null, host ?? null }` from `exec.definition`.
6. `tryServe` notes a lookup and asks `ReuseStore` for candidates matching tool `read`, session id, requested path key (normalized, lowercased on Windows), and definition fingerprint. Candidates are ordered by `lastUsedAt` descending. Expired entries are pruned when candidates are collected. For audit fields it sets `fileField = { target: sha256Text(requested).slice(0, 12) }` inside a speculation scope, otherwise `{ file: requested }`.
7. For each candidate in order:
   - Both requested and recorded canonical paths must be absolute and normalized-equal (case-insensitive on Windows). A mismatch drops the entry.
   - The file is digested by `fileDigest`: an open handle's `stat` must report a regular file within `maxFileBytes`; the file is streamed in 64 KiB chunks through the signal and SHA-256 updated, with cumulative bytes rechecked against `maxFileBytes`. A digest failure, `null`, or version mismatch drops the entry, notes a `stale` audit event with `fileField` (raw `file` ordinarily, hashed `target` in speculation), and continues.
   - If canonical incoming arguments equal the stored canonical arguments, the entry is touched, an `hit` audit event is emitted with `kind: 'exact'` and `fileField`, and the handler returns `{ isError: false, value }`.
   - Otherwise `projectReadValue` is attempted (again requiring only the three allowed argument keys). It requires an explicit positive integer `limit`, defaults `offset` to 1, and requires the requested clipped interval `[start, min(start + limit - 1, totalLines)]` to lie entirely inside the recorded line window with no gaps. On success the entry is touched, a `hit` audit event with `kind: 'range'`, `fileField`, projected offset, and incoming limit is emitted, and the handler returns a newly projected value with the same fields. On failure the loop continues.
   - After an exact or range hit is returned, the service reports feedback only outside a speculation scope and only when the matched entry has a non-null `source`: it calls `onHit(entry.source)` inside a `try/catch`. A speculative hit is still served and counted in reuse statistics, but it reports no feedback; an ordinary read entry without a prediction source also reports nothing.
8. If no candidate was served, the store notes a miss and `next()` executes the real tool.
9. After `next()` returns, `remember` considers caching. It refuses unless `isError === false`, `concludesTurn !== true`, and `additionalContexts` is absent or empty. The result `value` must satisfy `isReadValue`: a non-empty `path`, integer `offset >= 1`, integer `totalLines >= 0`, and strictly increasing, in-bounds line entries with string `text`. Requested and returned paths must normalize-equal. `JSON.stringify(value)` is measured in UTF-8 bytes and must not exceed `maxValueChars`. A fresh SHA-256 is computed; failure prevents caching.
10. `ReuseStore.add` first attempts `structuredClone(value)` and recursively freezes the clone; if cloning throws it keeps the original value. It removes any prior entry with the same tool, session, requested path, definition fingerprint, and canonical arguments, inserts the new entry at the newest position, and evicts the oldest entries over `maxEntries`. It increments `stores`. For real non-speculative calls, a `store` audit event with the raw file is emitted; for `recordResult` from prefetch and any speculative call, the audit event is suppressed. When `remember` receives a non-null `source` and the add succeeds, it calls `onStore(source)` inside a `try/catch`; an ordinary real `read` passes `source = null`, so its own cache write reports no store feedback.
11. `service.handle` returns the original `result` regardless of cache-write success. A lookup exception falls back to `next()` unless the execution was aborted, in which case it also passes through. A cache-write exception is swallowed. A throw from `onRead`, `onHit`, or `onStore` is also caught at its callback site and never changes a tool result.

### 5.2 Draft: capture, normalize, derive, graph, schedule

1. The composer publishes state changes; `DraftProbe` selects `draft`, `draftRev`, `phase`, builds the signature payload, and schedules a timeout as described above.
2. The timeout posts JSON if the signature still stands. The Host route parses the body; malformed JSON becomes `null` and yields HTTP 400 `bad-request`.
3. `createDraftIngress` passes valid object bodies to `DraftStore.update`. Normalization: `sessionId` non-empty string ≤128; `instanceId` string truncated to 64; non-negative integer `revision` else 0; `phase === 'plain'` else `'busy'`; `text` string else empty; text kept only in plain and truncated to `maxChars`; `charCount` records the raw input length before truncation.
4. Store update logic: lower revision from the same instance is rejected (`stale-revision`, record untouched); exact repeat (same instance, revision, phase, text) returns `unchanged: true` with the previous record; otherwise a new record is inserted at the newest position and oldest sessions are evicted above `maxSessions`. New records start with `candidates: []` and `graph: null`; the ingress then populates them.
5. Only when `result.unchanged` is false and the phase is plain does the ingress run `deriveCandidates(snapshot.text)`. If history is enabled, `historicalCandidates` calls `deriveHistoryCandidates(text, history.recent(sessionId, historyLimit))`. Non-empty history hints are merged with rule hints through `mergeCandidates` (dedupe by id and JSON arguments, descending confidence, cap `maxCandidates`); without history hints, base candidates are simply sliced to `maxCandidates`.
6. For that changed snapshot, candidates and graph are written back to the record for that revision. `buildIntentGraph` runs only when `graphEnabled`, phase is plain, and candidates exist. Otherwise graph is `null`.
7. Only for a changed update does the ingress emit a text-free `draft` audit event and call `onSnapshot(snapshot, candidates)`. An unchanged repeat keeps the stored candidates and graph, with no recomputation, audit, or callback.
8. `onSnapshot` in `index.js`: when phase is `plain` and at least one candidate exists, it calls the draft file prefetcher and the git prefetcher (when created) with the snapshot and candidates. In every other case it cancels the session's draft file job and git prefetch job. Each scheduler applies its own target filter; sequence and stream jobs have separate lifecycles.
9. The response returns acceptance metadata, compact candidate summaries (no arguments/source), and a compact graph summary or `null`. `summarizeGraph` maps each stored task id (in stored order) to `t1`, `t2`, … and remaps `branches[].tasks` and `tasks[].dependencies` to those opaque ids; each task summary has `id`, `capability`, `probability`, `branches`, `dependencies`, with no arguments/title/status, and the response contains no draft queries or raw paths.

### 5.3 Guarded file prefetch execution

1. `createPrefetcher` holds an `active` map from job key to `{ controller, revision, instanceId }`, a sequence counter for generated call ids, and outcome counters. Its default `allows` predicate is `exec => exec.name === 'read'`.
2. `schedule(snapshot, candidates)`:
   - derives the job key from `snapshot.jobKey` when present, otherwise `snapshot.sessionId`;
   - calls `cancel(jobKey)` first, aborting any active job with that key;
   - filters candidates to capability `file.read` with a non-empty string `arguments.path`, maps each to `{ candidate, weight: candidateWeight(candidate) }`, discards items with `weight < minWeightedConfidence`, sorts survivors by descending weight, and only then slices to `maxPerDraft` (draft prefetcher: `maxPrefetch`; sequence/stream: 1). `index.js` supplies weighted confidence `(numeric confidence or 0) * feedback.weight(candidate.source ?? default)`, where `default` is `rule`, `sequence`, or `stream` for the respective prefetcher, and `minWeightedConfidence: 0.35`;
   - returns if there are no targets, if `tools` or `workingDirectory.ensure` is unavailable, or if `getAgent(sessionId)` yields no agent;
   - creates an `AbortController`, stores the job, increments `scheduled`, builds `AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)])`, registers a one-shot `abort` listener that removes this job from `active` only when its controller is still current, and starts `run` without awaiting it.
3. `run` obtains `cwd = await workingDirectory.ensure(agent, signal)`. If aborted or no non-empty cwd, it reports `cancelled` (aborted) or `skipped` (`no-cwd`).
4. Each target is normalized/resolved against cwd and kept only if `isInside(cwd, absolute)` passes: `path.relative(cwd, target)` must be empty, or neither `..` nor a parent-traversing prefix nor absolute. If none survive, it reports `filtered` (`outside-workspace`).
5. The prefetcher calls `await realpathFn(cwd)`. An abort here reports `cancelled` (`reason: 'aborted'`); a missing/empty result or realpath exception reports `filtered` (`reason: 'realpath-failed'`). It then calls `await realpathFn(absolute)` for each lexical survivor; exceptions (nonexistent/unreadable targets) are skipped, and only targets whose real path satisfies `isInside(realRoot, realTarget)` are retained. If none survive, it reports `filtered` (`outside-workspace`). Calls still use the normalized lexical `absolute`.
6. The prefetcher requires `tools.get('read', agent)` to return a definition named `read`; otherwise it reports `skipped` (`no-read-definition`).
7. It builds one DSH tool-call record per surviving target: `{ type: 'tool-call', id: 'spec_read_<n>_<timestamp>', name: 'read', arguments: JSON.stringify({ file_path: absolute }) }`.
8. Inside `speculation.run({ agentId: agent.id, allows }, ...)` — with the default `allows` — it calls `tools.execute({ calls, signal, maxParallelToolCalls: 1, agent })`. Neither `log` nor `toolStep` is passed.
9. If execution throws, the outcome is `cancelled` when the composite signal is aborted, otherwise `error`, with the error name as reason and elapsed milliseconds.
10. After a normal return, `controller.signal.aborted || signal.aborted` means the job was manually replaced/cancelled or its composite signal timed out: the outcome is `stale`; results are discarded.
11. For each result in order: a missing item or `result.isError !== false` reports `failed` with a hashed target and elapsed time. Otherwise `recordResult` is called with the original agent and read definition, absolute `file_path` arguments, result, signal, and `source: readable[index].target.source ?? null` from the selected candidate. It validates an absolute `file_path`, the strict read definition/arguments, and the usual `remember` conditions, then adds to the reuse store without a store audit event. A successful add with a source calls `onStore(source)` (in `index.js`, `feedback.noteStore`) inside a `try/catch`; callback errors are swallowed. Outcome `stored` is reported on success; `skipped` otherwise.
12. `finish` removes the active job only if the stored controller is still the same object, so a cancelled job cannot delete a newer job under the same key. `cancel(key)` deletes and aborts only if an active job exists; the signal's abort listener also removes the entry on timeout. A late run may still report `cancelled` or `stale` after the active entry is gone. `stats()` returns a copy of counters plus `active`.

### 5.4 Whitelisted git-log command cache

1. The separate git wrapper and command store are created only when `config.prefetchEnabled && config.gitPrefetchEnabled` are both true. It is a `tools/execute` handler registered after the read wrapper, using its own `ReuseStore` configured with `maxCommandEntries` and `commandTtlMs`, plus the shared `workingDirectory` service, audit callback, and `maxValueChars`.
2. `handle(exec, next)` passes through unless `exec.name === 'pwsh'`, `exec.host === undefined`, `exec.agent.id` is a non-empty string, `exec.definition.name === 'pwsh'`, and `workingDirectory.ensure` is available.
3. `cwd = await workingDirectory.ensure(exec.agent, exec.signal)` is obtained. Failure passes through. `planPwshGitLog(exec.arguments, cwd)` then rejects non-object arguments, `run_in_background === true`, any defined `timeoutMs`, `sandbox_permissions`, or `justification`, a command outside the whitelist, or a `workdir` resolving outside `cwd`.
4. The parser trims and splits on whitespace. It requires `git log` followed by exactly one `--oneline`, one explicit limit accepted as `-<n>`, `-n <n>`, or `--max-count=<n>` with an integer 1–50, and at most one literal `HEAD`; tokens after `log` can be in any order. The normalized plan is `{ kind: 'git.log', limit: n, oneline: true, key: 'git-log:oneline:' + n }`. The resolved workdir is cwd when omitted, normalized when absolute, or `path.resolve(cwd, workdir)`; it must satisfy lexical `isInside(cwd, workdir)`. The internal cache key is `<plan.key>|<pathKey(workdir)>`, with Windows lowercasing. The service then performs `Promise.all([realpath(cwd), realpath(planned.workdir)])`; any failure, `!isInside(realCwd, realWorkdir)`, or `pathKey(realWorkdir) !== pathKey(planned.workdir)` passes through uncached. This rejects symlink and alternate-spelling aliases while retaining a real path that matches the planned key (case-insensitive on Windows only).
5. Only after the realpath gate does the service read `head = await gitHead(planned.workdir, exec.signal)`. `gitHead` runs `git -C <workdir> rev-parse --verify HEAD` with a 2500 ms timeout and accepts a trimmed 40–64 hex string, lowercased. No head means pass-through, which leaves the real command to execute.
6. `definitionFingerprint(definition)` is reused from `src/reuse.js` (name, description, parameters, output schema, host). `target` is `sha256Text(planned.workdir).slice(0, 12)`. The service asks the command store for candidates `('pwsh.gitlog', planned.key, schemaId, agentId)`.
7. For each candidate: if `entry.version === head` and `entry.argsCanonical === planned.key`, the service calls `store.hit(entry.id, 'exact')`, emits `{ event: 'command-hit', plan: planned.plan.key, target }`, and returns `{ isError: false, value: entry.value }` without `next()`. Outside a speculation scope it also calls `onHit('git')` inside a `try/catch`; a command hit inside speculation does not report feedback. Otherwise it calls `store.drop(entry.id)`, emits `{ event: 'command-stale', plan, target }`, and continues to the real call. Lookup errors are swallowed and lead to `next()`.
8. On a miss or drop path, `result = await next()` executes the real `pwsh`. Caching is considered only if the outer result has `isError === false`, `concludesTurn !== true`, no additional contexts, and `value` is an object with `kind === 'foreground'`, `exitCode === 0`, `timedOut !== true`, and `aborted !== true`. It also requires `Buffer.byteLength(JSON.stringify(value), 'utf8') <= maxValueChars`; a stringify/byte-check failure makes the candidate non-cacheable.
9. Before storing, the service calls `gitHead(planned.workdir, exec.signal)` again and requires a non-empty value equal to the earlier `head`. It adds a record `{ tool: 'pwsh.gitlog', agentId, requestedPath: planned.key, schemaId, argsCanonical: planned.key, canonicalPath: planned.workdir, version: after, value }` through `ReuseStore.add` (which deep-freezes a `structuredClone` when cloning succeeds), emits `{ event: 'command-store', plan: planned.plan.key, target }`, calls `onStore('git')` inside a `try/catch`, and returns the original real result. Population and feedback-callback errors are swallowed and never change that result.
10. `gitService.stats()` returns `store.stats()`: `entries`, `lookups`, `exactHits`, `rangeHits`, `misses`, `stores`, `staleDrops`. This wrapper calls `candidates`, `hit(..., 'exact')`, `drop`, and `add`; it does not call `noteLookup`, `noteMiss`, or range `hit`, so only entries, exactHits, stores, and staleDrops normally change for git commands. `dropAgent` cleanup on disposal removes entries without incrementing `staleDrops`.

### 5.5 Git-log draft prefetch

1. `createGitPrefetcher` exists only when both `prefetchEnabled` and `gitPrefetchEnabled` are true. It is called from the same `onSnapshot` branch as the draft file prefetcher when phase is plain and candidates exist.
2. `schedule(snapshot, candidates)` requires a non-empty `snapshot.sessionId`. It always calls `cancel(sessionId)` first, so a newer draft cancels the prior git job for the session. It takes the first candidate with `capability === 'git.log'`. If none exists, it returns after cancellation. If no agent, tools registry, or `workingDirectory` is available, it also returns without creating a job.
3. Otherwise it creates an `AbortController`, stores `{ controller }` in the per-session `active` map, increments `scheduled`, builds `AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)])`, registers a one-shot `abort` listener that removes this job when its controller is still current, and starts `run` without awaiting it. The shared timeout is `prefetchTimeoutMs`. The abort listener removes the active entry immediately on manual cancellation or timeout, even if `run` has not unwound.
4. `run` obtains `cwd = await workingDirectory.ensure(agent, signal)`. If the signal is aborted it reports `git-prefetch` outcome `cancelled` (elapsed ms, no target). If cwd is not a non-empty string it reports `skipped` with `reason: 'no-cwd'`.
5. It reads `head = await gitHead(cwd, signal)`. After abort it reports `cancelled` with target+ms. If `head` is falsy it reports `skipped` with `reason: 'not-a-git-worktree'` and target hash of cwd. Then it asks `tools.get('pwsh', agent)` for a definition named `pwsh`; absence reports `skipped` with `reason: 'no-pwsh-tool'`.
6. The fixed arguments are `{ description: 'Show recent git commits', command: 'git log -20 --oneline' }`. `planPwshGitLog(args, cwd)` is used both to derive the allowed plan key and, inside the scope, to vet calls. The tool call is `{ type: 'tool-call', id: 'spec_git_<n>_<timestamp>', name: 'pwsh', arguments: JSON.stringify(args) }`.
7. The call runs as `speculation.run({ agentId: agent.id, allows }, () => tools.execute({ calls: [call], signal, agent }))`, with no `log` or `toolStep`. `allows(exec)` requires `exec.name === 'pwsh'` and `planPwshGitLog(exec.arguments, cwd)?.plan.key === 'git-log:oneline:20'`; this also enforces cwd containment and rejects the semantic-changing arguments. It admits no `read` call in this scope.
8. If `tools.execute` throws, the outcome is `cancelled` when the composite signal is aborted, otherwise `error` (reason is the error name or `'error'`), with target and elapsed ms. After a normal return, `controller.signal.aborted || signal.aborted` means the job was manually replaced/cancelled or the composite signal timed out: the outcome is `stale` with target and ms, and the result is not credited. Otherwise `batch.results[0].result` with `isError === false` counts `ok`; a missing result or anything else counts `failed`. Target is the 12-hex SHA-256 of cwd (or of the empty string if cwd was never resolved).
9. `report` increments a matching outcome counter and calls `audit(event)`. `index.js` wraps that audit callback to add `source: 'git'`. `stats()` returns all seven outcome counters plus `active` (the current `active` map size).
10. Cancellation sources: a new schedule for the same session; `onSnapshot` leaving plain/candidate path; `agent/disposed` calls `gitPrefetcher.cancel(agent.id)`; the composite timeout aborts the in-flight signal. A completed job removes its active entry only if its controller is still the current one; the abort listener has already removed it on manual cancellation or timeout.

### 5.6 Speculation guard

`speculation` is an `AsyncLocalStorage` instance shared by the Host entry and reuse/prefetch modules. File prefetch wraps `tools.execute` in `speculation.run({ agentId, allows }, ...)`, where `allows` defaults to `read`. Git prefetch passes its own `allows`.

`createSpeculationGuard` returns two prepended hooks:

- `preExecute(exec, next)`: reads the active store. If absent or `active.agentId !== exec.agent?.id`, it simply calls `next()`. Otherwise it computes `allowed = typeof active.allows === 'function' ? active.allows(exec) : exec.name === 'read'`.
  - If not allowed, it returns `{ kind: 'deny', reason: 'speculative execution permits only allow-listed read-only calls', info: { name: 'SpeculativePrefetch', code: 'SPEC_NOT_ALLOWED' } }`.
  - If allowed, it awaits `next()`; if that decision has `kind === 'ask'`, it returns `{ kind: 'deny', reason: 'speculative execution does not request approval', info: { name: 'SpeculativePrefetch', code: 'SPEC_APPROVAL_REQUIRED' } }`; otherwise it passes the decision through.
- `approval(request, next)`: if an active scope exists for the same `request.agent?.id`, returns the string `'rejected'`; otherwise calls `next()`.

The guard is scoped by agent id and allows only calls made inside a matching speculation scope. Ordinary user/model calls are untouched. The guard itself is installed only when `prefetchEnabled` is true. The git command cache wrapper is created/registered only when both `prefetchEnabled` and `gitPrefetchEnabled` are true; it does not rely on the guard and applies its own whitelist, realpath, HEAD, and size checks.

### 5.7 Tool n-gram prediction

1. The `tools/result` listener is active only when `prefetchEnabled` and `sequenceEnabled`. It ignores results inside speculation, results without a defined `exec.toolStep`, and results without a non-empty string `exec.agent.id`.
2. `tokenFromToolResult(exec, result)` returns a read token `{ key: 'read\0' + pathKey(value.path), kind: 'read', name: 'read', path: value.path }` only when the tool name is `read`, `result.isError === false`, and `result.value.path` is a non-empty string. Every other result becomes `{ key: 'tool\0' + name, kind: 'tool', name }`, where `name` falls back to `'unknown'`. A failed `read` is therefore a tool token named `read`, not a path-bearing read token.
3. `ToolNgramPredictor.observe(sessionId, token)` touches/creates the session's state, then for each order from 1 up to `maxOrder` with enough prior tokens, uses the last `order` tokens as a context, increments the count for the next token in that context, increments that context's total, and increments the edge count for a new token key. Counts store the most recent token object for that key.
4. If the number of learned edges exceeds the fixed per-session budget `maxEdgesPerSession = 512`, the predictor removes the lowest-count edge (ties: first encountered through the order/table iteration) until within budget. For each removed edge it subtracts that edge's count from the matching per-order context total; a zero total is deleted, and an empty next-token map deletes its context table entry. It then appends the new token and keeps only the last `maxOrder` tokens as prediction context. Sessions are moved to newest on activity; beyond `maxSessions` (`maxDraftSessions`) the oldest is evicted. `index.js` also calls `sequence.delete(agent.id)` on `agent/disposed`.
5. `predict(sessionId)` tries orders from `min(maxOrder, current token count)` down to 1. For each context it chooses the highest-count next token. It accepts only if `best.count >= minCount` and `best.count / total >= minConfidence`; the returned confidence is rounded to three decimals. Otherwise it backs off. If none qualifies, it returns `null`.
6. The listener accepts only predictions whose token kind is `read` with a string path different from the token just observed. It increments a Host-wide `sequenceRevision` counter and calls the dedicated sequence prefetcher with a synthetic snapshot `{ sessionId, revision: sequenceRevision, instanceId: 'sequence' }` and one `file.read` candidate carrying `{ path }`, the predicted confidence, and `source: 'sequence'`. Sequence prefetcher jobs use the default job key (the session id), `maxPerDraft: 1`, the shared `prefetchTimeoutMs`, weighted scheduling with `candidateWeight(candidate) = confidence * feedback.weight(candidate.source ?? 'sequence')` and `minWeightedConfidence: 0.35`, and prefetch outcome audit events tagged `source: 'sequence'`.
7. An `ngram` audit event records order, count, confidence, and a 12-hex-character hash prefix of the predicted path, not the path itself. No speculative reads feed the predictor.

### 5.8 Streaming tool-call prefetch

1. The `agent/assistant-stream` listener is active only when `prefetchEnabled` and `streamPrefetchEnabled`. Each event carries `{ agent, frame }`.
2. Constants are `MAX_STREAM_ARGS = 32768`, `MAX_STREAM_CALLS = 64`, and `MAX_STREAM_ATTEMPTS = 128`. State is keyed by `attemptKey = agent.id + '\0' + (frame.attemptId ?? '')` and stores `{ sessionId, calls: Map<index, { name, args, scheduledPath, overflow }>, jobs: Set<jobKey> }`. When inserting a new attempt would exceed 128 buffered attempts, the oldest Map key is deleted; its already scheduled jobs are not cancelled by that eviction.
3. For `frame.type === 'chunk'`, only `frame.chunk` is inspected. A slot is an existing `state.calls` entry or a new index while `state.calls.size < 64`; new indices at the cap are ignored.
   - `tool-call-delta`: updates `name` for a non-empty string, and appends string `chunk.argumentsDelta` unless the slot is already overflowed. If appending would make `args.length > 32768`, the delta is not appended and `overflow` becomes `true`; existing call slots may still update their name. If `name === 'read'` and not overflowed, calls `filePathFromArguments(args)`.
   - `block-end`: for a `tool-call` block named `read` with string arguments, replaces the name and arguments only if the block arguments are ≤32768 characters, clearing `overflow`; an oversized block sets `overflow = true` without parsing. In-bounds arguments go through `filePathFromArguments` as the fallback path source.
4. `filePathFromArguments(raw)` first tries `JSON.parse(raw)` and accepts a top-level non-empty string `file_path` in any key order. On parse failure, it requires `/^\s*\{\s*"file_path"\s*:/` before calling `extractJsonStringField(raw, 'file_path')`: the text must begin with `{` and `"file_path"` as the first top-level key (whitespace allowed), so a partial buffer that started with another key is rejected. The scanner requires `:`, an opening quote, and a closing quote honoring backslash escapes, then parses the closed string with `JSON.parse`; non-string, empty, malformed, or unterminated values yield `null`.
5. For a non-empty extracted path, the scheduler slot records `scheduledPath`. If it equals the new path, nothing is scheduled. Otherwise it updates `scheduledPath`, builds `jobKey = 'stream:' + agent.id + ':' + frame.attemptId + ':' + index`, adds it to the attempt and per-session job sets, increments the Host-wide `streamRevision`, and schedules the dedicated stream prefetcher with a synthetic snapshot `{ sessionId, jobKey, revision: streamRevision, instanceId: 'stream' }` and one `file.read` candidate with confidence `0.75` and `source: 'stream'`. The stream prefetcher uses `maxPerDraft: 1`, the shared timeout, weighted scheduling with `candidateWeight(candidate) = confidence * feedback.weight(candidate.source ?? 'stream')` and `minWeightedConfidence: 0.35`, and prefetch outcome audit events tagged `source: 'stream'`. Scheduling the same job key again cancels its previous active job.
6. For `frame.type === 'end'`: if `frame.outcome?.kind === 'abandoned'`, every job key in the attempt state is cancelled. Regardless of outcome, each of the attempt's job keys is removed from `streamJobsBySession.get(agent.id)` and the session set is deleted when empty; the attempt buffer is then deleted. Non-abandoned outcomes leave already scheduled jobs alive to finish and populate the cache.
7. `agent/disposed` calls `prefetcher?.cancel(agent.id)`, `sequencePrefetcher?.cancel(agent.id)`, and `gitPrefetcher?.cancel(agent.id)`, cancels all recorded stream jobs for the session, removes the session's job set, and deletes stream buffers whose `sessionId` matches. The separate unconditional disposal listener clears the DraftStore record, ReadHistory entries, n-gram state, read reuse entries, and command reuse entries for that session.

### 5.9 Stats aggregation and Client status

`GET /api/speculative/stats` builds a fresh object per request:

- `version` from `package.json`;
- `features` from effective normalized config: `draftEnabled`, `prefetchEnabled`, `sequenceEnabled`, `streamPrefetchEnabled`, `gitPrefetchEnabled`, `historyEnabled`, `graphEnabled`;
- `reuse` from the read `ReuseStore.stats()`;
- `draft.sessions` from `DraftStore.size()` or 0 when off; `history.sessions` and `sequence.sessions` from their bounded maps;
- `feedback` from `feedback.stats()`: `{ [source]: { stored, hits, score, weight } }` for tracked sources, with `score` and `weight` rounded to three decimals; `{}` until a source is first recorded;
- `prefetch`, `sequencePrefetch`, `streamPrefetch` from their counter snapshots, or `null` when not created;
- `gitReuse` from the command store stats, or `null` when either `prefetchEnabled` or `gitPrefetchEnabled` is false;
- `gitPrefetch` from the git prefetcher stats, or `null` when it was not created (either master prefetch or git gate disabled, or no wiring).

No route reads draft text, file paths, raw commands, stdout/stderr, or session ids into the response. `feedback` keys are source labels only, not session ids. The route is registered whenever `connection.fetch.register` exists, even if `draftEnabled` is false; in that case `draft.sessions` is 0 and the draft route is absent.

The Client's `SpeculativeStatus` summarizes a successful payload: hits are positive numeric `reuse.exactHits + reuse.rangeHits + gitReuse.exactHits`; prefetched is positive numeric `prefetch.stored + sequencePrefetch.stored + streamPrefetch.stored + gitPrefetch.ok`. If their sum is zero it stores `null`; otherwise it renders `Speculative · reuse N · prefetched M`. Failed or malformed polls do not overwrite the existing summary. It never reads other stats fields.

## 6. State, lifetime, and bounds

| State | Owner | Scope / key | Bound | Lifetime / eviction |
|---|---|---|---|---|
| Read reuse entries | read `ReuseStore` | id sequence; strict read args; lookup matches tool, session, requested path, definition fingerprint, then arguments/window | `maxEntries` (default 512); read payload ≤ `maxValueChars` bytes; file ≤ `maxFileBytes`; value is a deep-frozen clone when `structuredClone` succeeds | In memory; TTL from `createdAt` checked during candidate collection; oldest insertion-order entry evicted on add; hits move entry to newest recency; agent disposal drops its entries without staleDrops. |
| Git command entries | command `ReuseStore` | created only with both git/prefetch gates; lookup matches tool `pwsh.gitlog`, session, plan+workdir key, definition fingerprint; HEAD checked against entry version; realpath gate before lookup | `maxCommandEntries` (default 256); one command per session/plan/workdir/definition/HEAD; value ≤ `maxValueChars` serialized bytes; deep-frozen clone when cloning succeeds | In memory; `commandTtlMs` (default 300000) from `createdAt` checked on candidate collection; oldest insertion-order entry evicted on add; HEAD mismatch drops the entry during lookup and emits stale; agent disposal drops its entries without staleDrops. |
| Read/git reuse counters | Each `ReuseStore` | single process instance | plain counters | Until Host restart / plugin reload. Git prefetch outcome counters are separate. |
| Draft records | `DraftStore` | session id | `maxDraftSessions` (default 64); text ≤ `maxDraftChars` (Host default 8192) | In memory; sessions moved to newest on update; oldest evicted; text/candidates/graph cleared outside plain phase; `clear(agent.id)` on agent disposal. |
| Read history | `ReadHistory` | session id → ordered path entries | `maxDraftSessions` sessions; `historyPerSession` per session (default 16) | In memory; repeated path moved to newest; oldest entries and oldest sessions evicted; `delete(agent.id)` on disposal. |
| N-gram predictor | `ToolNgramPredictor` | session id → token tail, per-order context tables, totals | `maxDraftSessions` sessions; `ngramOrder` max order (clamped 1–3); last `maxOrder` tokens; 512 learned edges per session fixed; totals kept equal to sums of live edges | In memory; sessions moved to newest on observe; lowest-count edge pruned and its count subtracted from the context total; zero totals and empty contexts deleted; oldest session evicted; `delete(agent.id)` on disposal. |
| Stream buffers | `streamStates` Map in `index.js` | `agent.id + '\0' + attemptId` → call slots and job keys | `MAX_STREAM_ATTEMPTS = 128` buffers (oldest Map key evicted); at most 64 call slots per attempt; arguments ≤32768 UTF-16 characters per call (overflow stops partial parsing until an in-bounds `block-end` replaces them) | Deleted on attempt `end` or `agent/disposed`; abandoned attempts cancel their jobs first. Buffer eviction at 128 does not cancel jobs. |
| Stream job registry | `streamJobsBySession` Map | session id → Set of job keys | One key per scheduled stream call; no separate per-session numeric cap, but each tracked attempt has ≤64 call slots | For a buffered attempt, `end` deletes its keys and removes an empty session set; if its buffer was evicted at the 128 cap, those keys are no longer tracked and remain until `agent/disposed` removes the rest. |
| Source feedback counters | `FeedbackStore` | source string → `{ stored, hits }`; production labels `rule`, `history`, `sequence`, `stream`, `git` | default `maxSources = 32`; source label must be a non-empty string ≤64 characters; no numeric clamp on counts or weight | In memory for the lifetime of the Host plugin; shared across sessions/agents; not cleared by agent disposal; lost on restart or reload. New sources beyond the cap and invalid labels are ignored. |
| Active file prefetch jobs | Each `createPrefetcher` instance | draft: session id; sequence: session id; stream: per-call job key | At most one active job per key; draft batch up to `maxPrefetch`, other sources 1 | Removed on completion, error, manual cancellation/replacement, or composite-signal abort (including timeout) via the abort listener; a late run can still report `cancelled`/`stale`. |
| Active git prefetch job | `createGitPrefetcher` | session id → `{ controller }` | At most one active job per session | Removed on finish/error, new schedule/phase cancellation, or composite-signal abort (including timeout) via the abort listener; late run may still report `cancelled`/`stale`. |
| Prefetch counters | Each prefetcher | single instance | monotonic counters + current `active` size | Lifetime of Host plugin. |
| Audit write chain | Closure in `apply` | optional local file; relative paths must resolve inside `.state` | unbounded append; writes serialized in order; escaping relative path disables audit | Persists across restarts if `auditFile` is an allowed path to a surviving file; write errors are swallowed. |
| Client draft dedupe ref | `DraftProbe` instance | one component mount | one signature string | Component lifetime; reset on non-OK/failed fetch. |
| Client status state | `SpeculativeStatus` instance | one component mount | one summary (`hits`, `prefetched`) or `null`; one timer and current request controller | Reset on component remount; keeps last valid summary on request failure, hides on no positive data. |

`maxDraftSessions` is reused as the session bound for draft records, read history, and sequence predictor. The n-gram edge budget of 512 and the stream confidence value 0.75 are fixed code constants, not configuration keys in 0.2.0.

Bound caveat: the 512-edge budget is kept consistent with n-gram context totals because every edge prune subtracts its count and removes emptied totals/contexts. Stream attempt buffers are capped at 128, each attempt at 64 call slots, and each call's argument string at 32768 characters; `streamJobsBySession` still has no separate per-session numeric cap. A buffered attempt's keys are removed at its `end` and all keys at disposal; buffer eviction at 128 neither cancels an already scheduled job nor removes its keys from the registry, so those keys remain until disposal. The command LRU and prefetch active maps do not bound cumulative counters or the appended audit file.

## 7. Safety invariants

1. **Speculation is allow-listed.** The prepended `tools/pre-execute` guard reads `allows` from the active scope, defaults to `exec.name === 'read'`, and denies a false result with `SPEC_NOT_ALLOWED`. File prefetchers allow only `read`; the git prefetcher allows only local-scope `pwsh` calls that parse to the same-cwd `git-log:oneline:20` plan.
2. **No speculative approval prompts.** An `ask` decision for an allowed speculative call becomes denial `SPEC_APPROVAL_REQUIRED`; `approval/request` in the same agent scope returns `"rejected"`.
3. **Only narrow hints execute.** Draft and graph candidates for `workspace.resolve`, `files.list`, and `files.search` remain metadata only. `file.read` hints flow only to file prefetchers. A `git.log` hint flows only to the dedicated prefetcher, which always issues `{ description: 'Show recent git commits', command: 'git log -20 --oneline' }`; draft text never becomes command syntax.
4. **Prefetch and git cache are cwd-scoped with layered path checks.** No cwd, no agent, no working-directory service, or no eligible target means no execution. Git prefetch also requires a readable git `HEAD` and a `pwsh` definition. File prefetch first requires normalized `path.resolve`/`path.relative` lexical containment, then realpaths cwd and each survivor and requires real containment; missing/unreadable targets are skipped and cwd realpath failure becomes `filtered`/`realpath-failed`. The git command cache additionally realpaths cwd/workdir and requires the real workdir inside the real cwd plus matching planned path key, rejecting symlink/alternate-spelling aliases. Read reuse still compares normalized aliases without symlink unification.
5. **No speculative session-event writes.** Prefetch invokes `tools.execute` without `log` or `toolStep` inside `speculation.run`. History and n-gram observations explicitly exclude speculative calls. The plugin never calls a session append API.
6. **Drafts are memory-only, bounded, and text-free in outputs.** Text is truncated, cleared outside plain phase or eviction, excluded from audit records, route responses, and stats, and never transmitted to any remote model. Only the same-origin Host routes receive draft HTTP payloads or return aggregate stats.
7. **Read reuse requires strict arguments and fresh file verification.** A hit requires a local-host, valid, non-empty-session `read` whose arguments contain only `file_path`/`offset`/`limit`; matching session, path, tool fingerprint, and arguments; a current streaming SHA-256 equal to the stored version; and valid projected value shape. Records do not cross sessions. Cached values are deep-frozen clones when cloning succeeds, and `maxValueChars` is measured in serialized UTF-8 bytes.
8. **Command reuse requires both gates, the whitelist, realpath containment, and a current HEAD.** Only a local `pwsh` with a valid `pwsh` definition, non-empty session, whitelist-parsed arguments, cwd-contained workdir passing realpath containment and planned-key matching, and valid git HEAD is eligible while both `prefetchEnabled` and `gitPrefetchEnabled` are true. A hit requires the stored HEAD to equal current HEAD and the plan+workdir key to match. A HEAD change drops the candidate and allows the real call. Writes happen only for successful foreground results within `maxValueChars` with unchanged HEAD before and after execution, and are deep-frozen clones where cloning succeeds. The service ignores remote hosts and returns fail-open on cache errors or realpath failure.
9. **Only successful, self-contained values are cached.** Read errors, `concludesTurn`, results with additional contexts, invalid shapes, extra arguments, oversized files/values, and path mismatches are rejected. Git errors, background calls, nonzero exits, timeouts, aborts, oversized values, turn-concluding results, and results with additional contexts are rejected. Lookup/population errors fall back to the real call.
10. **Cancellation prevents stale recordings and active-map leaks.** A newer schedule on the same key aborts the previous controller. An abort listener removes the job from its active map immediately on manual cancellation or composite timeout. File prefetch throws while aborted report `cancelled`; normal returns after manual or composite abort are `stale` and discarded. Git prefetch reports `cancelled` on throw while aborted, and `stale` (no `ok`) on normal return after controller or composite-signal abort. Attempt abandonment cancels buffered stream jobs; every attempt end clears its job keys; disposal cancels associated jobs and clears session state.
11. **Diagnostics minimize content.** Draft audit events carry no text; graph responses use opaque task ids and no draft query/raw paths. File-prefetch/stream/n-gram targets are hashed to 12 hex characters. Non-speculative read `store`/`hit`/`stale` audit events carry the raw requested path and line metadata; speculative read `hit`/`stale` records replace `file` with a 12-hex `target` prefix, and speculative reads never emit `store`. Command-cache events carry only canonical plan plus a 12-hex workdir hash; git-prefetch carries outcome/reason/ms and a hashed target where available, tagged `source: 'git'`. Outputs, raw commands, and document contents never enter audit or stats. Empty or disallowed relative `auditFile` disables audit; an absolute path is explicit.
12. **The status indicator is aggregate-only.** Its only network request is same-origin `GET /api/speculative/stats`; it does not read files, mutate state, or display paths, command text, drafts, or session ids.
13. **Agent disposal releases session state.** One listener clears `DraftStore`, `ReadHistory`, n-gram state, read reuse entries, and command reuse entries for the disposed agent; the prefetch listener also cancels its active draft/sequence/git/stream jobs and removes stream buffers and job keys. `dropAgent`/`clear`/`delete` remove entries without counting stale drops.
14. **Feedback is observational and cannot change real results.** `FeedbackStore` counts successful prefetch stores (including git command-cache stores written by the fixed git prefetcher), non-speculative real exact/range read cache hits, and non-speculative git command-cache hits. Speculation-scope read and git hits never increment feedback, ordinary real read writes have no source to report, and feedback callbacks are wrapped so a throw never alters a served value or real tool result. Weights are consulted only by the draft, sequence, and stream file-prefetch schedulers before threshold filtering, descending sort, and `maxPerDraft` truncation; they do not change candidate `confidence`, draft HTTP responses, cache verification, guards, or the fixed git prefetcher. Feedback state is aggregate-only, bounded to 32 sources, non-persistent, and shared across sessions within one Host instance.

## 8. Failure and fallback behavior

| Condition | Observed behavior |
|---|---|
| `enabled: false` | `apply` returns; no store, route, listener, guard, or prefetcher is created. |
| `prefetchEnabled: false` | No guard, file prefetchers, git prefetcher, git command cache wrapper/store, prefetch cancellation listener, `tools/result`, or assistant-stream wiring. File draft candidates still derive. The unconditional disposal listener still clears stored draft/history/ngram/read-cache state. Stats `prefetch`/`sequencePrefetch`/`streamPrefetch`/`gitPrefetch` and `gitReuse` are all `null`; git-log `pwsh` calls pass through uncached. |
| `gitPrefetchEnabled: false` | No command store/service and no git prefetcher; stats `gitReuse` and `gitPrefetch` are `null`. Read reuse and file prefetch remain available; git log calls pass through; git.log remains only a candidate/planned task. |
| `draftEnabled: false` | No `DraftStore`, draft ingress, or draft route; no draft-driven file or git prefetch. Reuse, history recording, sequence, stream, git command cache, and stats remain available. |
| `connection.fetch.register` absent | No HTTP routes are registered; all other hooks still wire. The Client status poll fails silently or is absent. |
| `workingDirectory` absent | Relative read reuse and git command reuse pass through; prefetch cannot establish cwd and does not execute. Absolute read reuse still works. |
| `agents.get` returns nothing or no session id | Prefetch scheduling does not start; read reuse passes through without history/cache for invalid agent ids. |
| Draft body malformed or not an object | HTTP 400 `{ ok: false, error: 'bad-request' }`; store untouched. |
| Draft session invalid | HTTP 200 `{ ok: false, reason: 'bad-session' }`; store untouched. |
| Draft revision older than stored for same instance | HTTP 200 `{ ok: false, reason: 'stale-revision' }`; stored snapshot untouched; no audit or prefetch change. |
| Identical draft resubmitted | HTTP 200 with `unchanged: true`; previous candidates/graph returned; no recomputation, new audit event, reschedule, or cancel call. |
| Draft leaves `plain` or has no candidates | Outside plain, text/candidates/graph are cleared; in plain with no candidates, candidates/graph are empty. In either case draft file and git prefetch jobs for the session are cancelled. |
| Read reuse lookup throws | `service.handle` ignores the failure and calls `next()` (unless aborted, where it also passes through). |
| Read file changed or missing during verification | Candidate dropped, `staleDrops` and stale audit noted, then real tool runs. |
| Requested read window not covered or `limit` missing | `projectReadValue` returns `null`; lookup continues, then misses and executes the real tool. |
| Read cache population fails | Swallowed; the original real result is returned unchanged. |
| History callback throws | Swallowed; tool outcome unchanged. |
| `onHit` or `onStore` feedback callback throws | Swallowed at the callback site in `src/reuse.js` or `src/git-reuse.js`; cache hit/store behavior and the tool result are unchanged. |
| Audit file cannot be created/appended | The serialized audit chain catches the error; tool and route behavior continue. |
| Git command outside whitelist, wrong host, missing definition/session, rejected pwsh argument, or either `prefetchEnabled`/`gitPrefetchEnabled` false | Git wrapper calls `next()` (or is not registered) without lookup/store; real `pwsh` call runs normally. |
| Git workdir/cwd realpath fails or realpath key mismatches planned workdir | Pass-through without lookup/store; real call executes. No cache state changes. |
| Git HEAD unavailable or non-repository | Pass-through for that real call; no lookup/store. Git draft prefetch reports `skipped` with `reason: 'not-a-git-worktree'`. |
| Git candidate HEAD mismatch | Candidate dropped (`staleDrops`, `command-stale`), lookup continues; if none match, real tool executes. |
| Git command lookup or cache-write throws | Swallowed; original real result returned; no hit guarantee. |
| Git command result is error, background, nonzero exit, timed out, aborted, oversized beyond `maxValueChars`, turn-concluding, or has additional contexts | Not cached. An ordinary real call still returns its own result. |
| Git HEAD changes during real execution | Fresh HEAD differs from pre-execution HEAD, so no entry is written. |
| Draft file prefetch has no cwd | Reported `skipped` (`no-cwd`); no tool call. |
| All file-prefetch targets outside cwd lexically, or none survives target realpath containment | Reported `filtered` (`outside-workspace`); no tool call. Nonexistent/unreadable targets are skipped in the realpath pass. |
| Prefetch cwd `fs.realpath` fails | Reported `filtered` (`reason: 'realpath-failed'`); no tool call. |
| No read definition from `tools.get` | Reported `skipped` (`no-read-definition`); no tool call. |
| Git prefetch has no cwd / no git worktree / no pwsh tool | Reported as `git-prefetch` `skipped` with `no-cwd` / `not-a-git-worktree` / `no-pwsh-tool`; no call. |
| Git prefetch `tools.execute` throws | `cancelled` if the composite signal is aborted, else `error`; job finishes; real calls unaffected. |
| Git prefetch result is missing or error | `gitPrefetch.failed` increments; no `ok`; audit records failure outcome. |
| Git prefetch replaced/cancelled, or composite timeout fires, before result handling | Active entry is removed by abort listener; normal return records `stale` with hashed target and ms, not `ok`; a throw while aborted records `cancelled`. |
| File prefetch `tools.execute` throws | `cancelled` if signal aborted, else `error`; prefetcher finishes the job; real calls unaffected. |
| Prefetched read item is missing or error result | Reported `failed`; no cache write. |
| Prefetched read result fails cache eligibility or size/shape checks | Reported `skipped`; no cache write. |
| Previous draft, sequence, stream, or git job replaced on same key | Previous controller aborted; its late return is `stale`/discarded as applicable; newer job remains active because identity checks guard removal. |
| Stream buffer reaches 128 attempts | Oldest attempt buffer is evicted; its already scheduled jobs are not cancelled, and its job keys are no longer tracked by a buffer and remain until agent disposal. |
| Stream call exceeds 64 slots or 32768 argument characters | New indices beyond 64 ignored; oversized call stops partial extraction until an in-bounds `block-end` may replace arguments. |
| Stream attempt ends | Its per-session job keys are removed; if abandoned, all its jobs are also cancelled. Attempt buffer is deleted in either case; non-abandoned jobs may finish. |
| Session/agent disposed | Prefetch listener cancels draft/sequence/stream/git jobs and removes stream buffers/registry keys; unconditional listener clears DraftStore, ReadHistory, n-gram state, read reuse entries, and command reuse entries for that agent. Cache cleanup does not count stale drops. |
| Client draft fetch non-OK or network rejection | `lastSent` reset to `null` only when it still equals that request's signature; next qualifying state change may retry. Pending fetch aborted and timer cleared when the effect changes/unmounts. |
| Client stats poll non-OK, malformed, or network rejection | Silent catch; last valid summary remains displayed. A later successful all-zero snapshot clears it to `null`. |

## 9. Non-goals and extension boundaries

The 0.2.0 architecture deliberately excludes a dashboard page or operator controls, write tools, arbitrary shell execution or caching, MCP/Skills/network prewarming, execution of `workspace.resolve`, `files.list`, or `files.search`, arbitrary git syntax, cross-session caches, persistent draft/history storage, and online learning of thresholds. Per-source feedback weighting is a bounded heuristic over in-memory counters, not a contextual bandit, learned threshold tuner, or persistent model. The intent graph is a planned-task summary, not a scheduler. The Client's visible status indicator and the fixed git-log prefetch/cache are the specific new 0.2.0 layers; they do not imply broader execution. Future extension points and their status are tracked in [ROADMAP.md](ROADMAP.md); any future capability must preserve the allow-list guard, locality, cancellation, and content-minimization invariants above.
