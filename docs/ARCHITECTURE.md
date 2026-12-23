# Architecture — dsh-speculative 0.2.0

This document describes the structure of the 0.2.0 preview as implemented. It covers the Host and Client halves, module responsibilities, DSH integration points, data flow, bounded state, and the invariants that keep speculative work local and read-only. Wire-level details such as field normalization and audit event shapes are in [DETAIL.md](DETAIL.md).

## 1. Design scope and trust model

`dsh-speculative` is one DSH bundle with two cooperating halves:

- a **Host plugin** (`index.js`, exported as `@local/dsh-speculative`) that wraps local `read` execution, stores verified results, ingests drafts, derives candidates and a planned intent graph, observes real tool results and assistant streams, and runs guarded read-only prefetch;
- a **Client module** (`client.js`, exported as `@local/dsh-speculative/client`) that registers a headless composer-dock probe and reports debounced draft snapshots to the Host over the same-origin draft route.

The Host plugin declares `inject = ['tools']` and treats DSH services as optional capabilities obtained through `ctx.get(...)`: `workingDirectory`, `agents`, and `connection`. If a service is absent, the dependent feature is skipped rather than emulated. The Client has no direct access to the file system, the reuse cache, or prediction state; its only output is the draft HTTP request.

Trust boundaries:

- DSH remains the source of truth and the owner of the session log. The plugin returns values through existing tool hooks and does not append session events itself.
- Draft text is untrusted hint material. It is parsed with fixed regular expressions and path patterns, bounded, held in memory only, and never dispatched as a tool call except that `file.read` candidates may enter the guarded read-only prefetcher.
- Streamed tool arguments are untrusted until the real tool call exists. A closed `file_path` string can schedule a read-only prefetch, but execution still passes the cwd filter and speculation guard.
- File contents are returned only to the same session that performed a verified read or a prefetch for that session. Cache records are not shared across sessions.
- The optional audit file is local diagnostic output, not a session log or a second source of truth.

## 2. Component topology

```text
                         DSH web composer
                  draft / draftRev / phase via useInput
                                │
                                ▼
                   client.js: DraftProbe (headless)
                   debounce 350 ms, ≥4 trimmed chars,
                   clear immediately outside plain, 8192 cap
                                │
                 same-origin POST /api/speculative/draft
                                │
┌───────────────────────────────▼──────────────────────────────────┐
│ Host plugin: index.js apply(ctx, rawConfig)                      │
│                                                                  │
│  readConfig → bounded configuration; enabled=false returns early  │
│                                                                  │
│  ┌───────────────────────────┐   ┌─────────────────────────────┐ │
│  │ Draft ingress             │   │ Reuse service               │ │
│  │ createDraftIngress        │   │ createReuseService          │ │
│  │  → DraftStore             │   │  → ReuseStore               │ │
│  │  → intent-rules           │   │  → derive.js / version.js   │ │
│  │  → intent-graph           │   │  → ReadHistory onRead       │ │
│  │  → onSnapshot             │   │ on tools/execute            │ │
│  └─────────────┬─────────────┘   └──────────────▲──────────────┘ │
│                │ schedule/cancel               │ recordResult     │
│                ▼                                │                  │
│  ┌───────────────────────────┐                 │                  │
│  │ Read-only prefetchers     │─────────────────┘                  │
│  │ draft · sequence · stream │                                    │
│  │ createPrefetcher          │◀── tools/result (sequence tokens)  │
│  │ + speculation guard       │◀── agent/assistant-stream (deltas) │
│  └─────────────┬─────────────┘                                    │
│                │ tools.execute, no log/toolStep, in speculation   │
│                ▼                                                   │
│        DSH local read tool                                         │
│                                                                   │
│  connection.fetch.register: POST /api/speculative/draft           │
│                             GET  /api/speculative/stats            │
└──────────────────────────────────────────────────────────────────┘
```

## 3. Module responsibilities

| File | Responsibility | Key exports / interfaces |
|---|---|---|
| `index.js` | Host entry. Reads package version, validates config, builds stores/prefetchers, wires DSH events and routes, aggregates stats. | `name`, `inject`, `readConfig(raw)`, `apply(ctx, rawConfig)` |
| `client.js` | Loader-registered Client module. Reads composer input state and posts debounced snapshots. | Loader id `@local/dsh-speculative`; slot `conversation.composer.dock`, id `dsh-speculative-draft` |
| `src/store.js` | In-memory session-scoped reuse cache with capacity, TTL, recency ordering, and counters. | `ReuseStore`: `add`, `candidates`, `hit`, `drop`, `stats`, `clear` |
| `src/reuse.js` | Validates `read` calls/results, resolves paths, checks file version and definition fingerprint, serves exact/range hits, writes cache entries, exposes `recordResult` for prefetch. | `createReuseService`, `definitionFingerprint` |
| `src/derive.js` | Canonical stable argument serialization; validators for read arguments and read value; line-window projection. | `canonicalArgs`, `isReadArgs`, `isReadValue`, `projectReadValue` |
| `src/version.js` | File version digest: regular-file check, size cap, SHA-256 over bytes. | `fileDigest(filePath, { maxBytes, signal })` |
| `src/hash.js` | Stable text hash used for definition fingerprints and audit target prefixes. | `sha256Text(text)` |
| `src/draft-store.js` | Bounded per-session draft records; revision ordering; phase clearing; bounded text. | `DraftStore`: `update`, `setCandidates`, `setGraph`, `get`, `clear`, `size` |
| `src/draft-ingress.js` | Validates request presence, updates the draft store, derives and merges candidates, builds graph, audits, notifies prefetch callback, formats HTTP response. | `createDraftIngress(...) → ingest(body)` |
| `src/intent-rules.js` | Keyword/path candidate rules, follow-up history candidates, merge/dedupe/sort. | `intentSignals`, `deriveCandidates`, `deriveHistoryCandidates`, `mergeCandidates` |
| `src/intent-graph.js` | Branch/task graph over candidates with fixed branch probabilities, joint task probability, and planned status. | `buildIntentGraph({ text, candidates })` |
| `src/read-history.js` | Bounded per-session recency list of files from real reads. | `ReadHistory`: `record`, `recent`, `size` |
| `src/sequence-predictor.js` | Per-session tool-token n-gram learner/predictor and tool-result tokenization. | `ToolNgramPredictor`, `tokenFromToolResult` |
| `src/prefetch.js` | Speculation scope, pre-execute/approval guard, per-source guarded read-only prefetcher, counters, cancellation. | `speculation`, `createSpeculationGuard`, `createPrefetcher` |
| `src/stream-args.js` | Partial JSON string-field extraction for streamed `file_path` arguments. | `extractJsonStringField`, `filePathFromArguments` |
| `cordis.patch.yml` | Bundle patch inserting the Host plugin row with the preview's default config. | Row id `dsh-speculative`; name `@local/dsh-speculative` |
| `package.json` | Package identity, version, exports, files, engine target, DSH bundle/client metadata. | `version: "0.2.0"`, `engines.dsh: "^0.3.0-rc.2"`, `license: "MIT"` |

`icon.svg` and `locale/*.json` are bundle presentation assets and are not part of runtime prediction logic. Tests under `test/*.test.mjs` exercise the modules with synthetic fixtures.

## 4. DSH integration points

### 4.1 Package and bundle metadata

- `package.json` sets `"type": "module"`, exports `./index.js` as the package root, `./client.js` as `./client`, locale JSON templates, and the icon.
- `dsh.bundle.patch` points to `./cordis.patch.yml`. The patch performs an `insert` of one Host plugin row with id `dsh-speculative`, package name `@local/dsh-speculative`, and the config preset.
- `dsh.client` declares platform `web`, `immediately: true`, and injects `@deepseek-ai/dsh-client-ui-conversation`. This lets the Client module participate in the conversation composer surface.
- The Host's `apply` reads the plugin version from `package.json` at module load for `stats.version`.

### 4.2 Host services and events

| Integration point | Registered when | Behavior |
|---|---|---|
| `ctx.get('workingDirectory')` | At `apply` | Provides `ensure(agent, signal)` to turn relative `read` paths and prefetch targets into absolute paths. Absent service disables relative reuse and all prefetch. |
| `ctx.get('agents')` | At `apply` | `agents.get(sessionId)` supplies the agent object for prefetch scheduling. Missing agent prevents scheduling. History uses the execution's own `agent.id`, not this lookup. |
| `ctx.get('connection')` | At `apply` | If `connection.fetch.register` exists, routes are registered through `ctx.effect`. |
| `ctx.tools` | Injected via `inject = ['tools']` | Prefetchers call `ctx.tools.get('read', agent)` and `ctx.tools.execute(...)`. |
| `ctx.on('tools/execute', handler)` | Always when `enabled` | The reuse service wraps real `read` calls (`service.handle`). Registered without `prepend`. |
| `ctx.on('tools/pre-execute', handler, { prepend: true })` | Only when `prefetchEnabled` | Speculation guard: speculative non-`read` denied; speculative `read` with `ask` denied. |
| `ctx.on('approval/request', handler, { prepend: true })` | Only when `prefetchEnabled` | Speculation guard: speculative approval requests receive `"rejected"`. |
| `ctx.on('tools/result', handler)` | Only when `prefetchEnabled && sequenceEnabled` | Real tool results with `toolStep` and not in speculation are turned into tokens, observed, predicted, and may schedule one sequence prefetch. |
| `ctx.on('agent/assistant-stream', handler)` | Only when `prefetchEnabled && streamPrefetchEnabled` | Stream frames are buffered per attempt/block; closed `file_path` values may schedule stream prefetch; `abandoned` cancels. |
| `ctx.on('agent/disposed', handler)` | Only when `prefetchEnabled` | Cancels draft, sequence, and stream jobs for the agent; removes stream jobs/buffers for that session. |
| `connection.fetch.register` draft route | `draftEnabled` and registration available | `POST /api/speculative/draft`, `requestBody: 'buffered'`, JSON response with `cache-control: no-store`. |
| `connection.fetch.register` stats route | Registration available (independent of `draftEnabled`) | `GET /api/speculative/stats`, JSON response with `cache-control: no-store`. |

Route registrations are wrapped in `ctx.effect` with ids `dsh-speculative:draft-route` and `dsh-speculative:stats-route`, so they follow the plugin context lifecycle when the Host supports effects.

### 4.3 Client integration

- `client.js` calls `window.__ModuleLoader__.load({ id, factory(require) { ... } })`. The factory obtains the loader-provided `react` module and returns `{ inject: ['slots'], apply(ctx) }`.
- `apply` uses `ctx.slots.inject('conversation.composer.dock', callback)` and registers the `DraftProbe` component with slot name `conversation.composer.dock`, registration id `dsh-speculative-draft`, and order `100`.
- `DraftProbe` uses `useInput` selectors for `state.draft`, `state.draftRev`, and `state.phase`; `sessionId` comes from slot props. The component returns `null`.
- It uses an effect keyed on `sessionId`, `draft`, `revision`, and `phase`. A `lastSent` ref stores the last signature sent; the effect dedupes identical payloads, sets a timeout (`350 ms` for eligible plain drafts, `0 ms` to clear otherwise), and clears the timer on cleanup.
- The fetch uses `credentials: 'same-origin'` and JSON headers. A non-OK response or rejection resets `lastSent.current` to `null`; no retry loop is started inside the probe.

## 5. Data flow

### 5.1 Real `read`: lookup, verification, serve or execute

1. DSH dispatches a tool execution. The `tools/execute` wrapper receives `(exec, next)`.
2. `service.handle` immediately passes through unless `exec.name === 'read'`, `exec.host === undefined`, `exec.agent.id` is a non-empty string, `exec.definition.name === 'read'`, and `isReadArgs(exec.arguments)` accepts the arguments. `isReadArgs` requires a non-empty string `file_path`; optional `offset` and `limit` must be positive integers.
3. The path is normalized: an absolute `file_path` uses `path.normalize`; a relative path calls `resolvePath(exec.agent, exec.signal, file_path)`, which uses `workingDirectory.ensure`. Failure or absence yields a pass-through. If normalization changed the string, a copy of the arguments with the absolute `file_path` is used for the rest of the call.
4. For non-speculative calls (`!speculation.getStore()`), `onRead(agentId, normalizedPath)` records the file in `ReadHistory`. A throw here is swallowed. Speculative calls never update history.
5. `definitionFingerprint` hashes canonical JSON of `{ name, description, parameters ?? null, output?.schema ?? null, host ?? null }` from `exec.definition`.
6. `tryServe` notes a lookup and asks `ReuseStore` for candidates matching tool `read`, session id, requested path key (normalized, lowercased on Windows), and definition fingerprint. Candidates are ordered by `lastUsedAt` descending. Expired entries are pruned when candidates are collected.
7. For each candidate in order:
   - Both requested and recorded canonical paths must be absolute and normalized-equal (case-insensitive on Windows). A mismatch drops the entry.
   - The file is digested: `stat` must report a regular file within `maxFileBytes`; bytes are read with the execution signal and SHA-256 hashed. A digest failure, `null`, or version mismatch drops the entry, notes a `stale` audit event, and continues.
   - If canonical incoming arguments equal the stored canonical arguments, the entry is touched and an `exact` hit returns `{ isError: false, value }`.
   - Otherwise `projectReadValue` is attempted. It requires an explicit positive integer `limit`, defaults `offset` to 1, and requires the requested clipped interval `[start, min(start + limit - 1, totalLines)]` to lie entirely inside the recorded line window with no gaps. On success the entry is touched and a `range` hit returns a newly projected value with the same fields. On failure the loop continues.
8. If no candidate was served, the store notes a miss and `next()` executes the real tool.
9. After `next()` returns, `remember` considers caching. It refuses unless `isError === false`, `concludesTurn !== true`, and `additionalContexts` is absent or empty. The result `value` must satisfy `isReadValue`: a non-empty `path`, integer `offset >= 1`, integer `totalLines >= 0`, and strictly increasing, in-bounds line entries with string `text`. Requested and returned paths must normalize-equal. `JSON.stringify(value)` is measured in UTF-8 bytes and must not exceed `maxValueChars`. A fresh SHA-256 is computed; failure prevents caching.
10. `ReuseStore.add` removes any prior entry with the same tool, session, requested path, definition fingerprint, and canonical arguments, inserts the new entry at the newest position, and evicts the oldest entries over `maxEntries`. It increments `stores`. For real calls, a `store` audit event is emitted; for `recordResult` from prefetch, the audit event is suppressed.
11. `service.handle` returns the original `result` regardless of cache-write success. A lookup exception falls back to `next()` unless the execution was aborted, in which case it also passes through. A cache-write exception is swallowed.

### 5.2 Draft: capture, normalize, derive, graph, schedule

1. The composer publishes state changes; `DraftProbe` selects `draft`, `draftRev`, `phase`, builds the signature payload, and schedules a timeout as described above.
2. The timeout posts JSON if the signature still stands. The Host route parses the body; malformed JSON becomes `null` and yields HTTP 400 `bad-request`.
3. `createDraftIngress` passes valid object bodies to `DraftStore.update`. Normalization: `sessionId` non-empty string ≤128; `instanceId` string truncated to 64; non-negative integer `revision` else 0; `phase === 'plain'` else `'busy'`; `text` string else empty; text kept only in plain and truncated to `maxChars`; `charCount` records the raw input length before truncation.
4. Store update logic: lower revision from the same instance is rejected (`stale-revision`, record untouched); exact repeat (same instance, revision, phase, text) returns `unchanged: true` with the previous record; otherwise a new record is inserted at the newest position and oldest sessions are evicted above `maxSessions`. New records start with `candidates: []` and `graph: null`; the ingress then populates them.
5. For a plain snapshot, `deriveCandidates(snapshot.text)` runs keyword and path rules. If history is enabled, `historicalCandidates` calls `deriveHistoryCandidates(text, history.recent(sessionId, historyLimit))`. Non-empty history hints are merged with rule hints through `mergeCandidates` (dedupe by id and JSON arguments, descending confidence, cap `maxCandidates`); without history hints, base candidates are simply sliced to `maxCandidates`.
6. Candidates and graph are written back to the record for that revision. `buildIntentGraph` runs only when `graphEnabled`, phase is plain, and candidates exist. Otherwise graph is `null`.
7. If the update was not `unchanged`, the ingress emits a text-free `draft` audit event and calls `onSnapshot(snapshot, candidates)`.
8. `onSnapshot` schedules the draft prefetcher when phase is plain and at least one candidate exists; in every other case it cancels the session's draft prefetch job.
9. The response returns acceptance metadata, compact candidate summaries (no arguments/source), and a compact graph summary (no arguments/title/status) or `null`.

### 5.3 Guarded prefetch execution

1. `createPrefetcher` holds an `active` map from job key to `{ controller, revision, instanceId }`, a sequence counter for generated call ids, and outcome counters.
2. `schedule(snapshot, candidates)`:
   - derives the job key from `snapshot.jobKey` when present, otherwise `snapshot.sessionId`;
   - calls `cancel(jobKey)` first, aborting any active job with that key;
   - filters candidates to capability `file.read` with a non-empty string `arguments.path`, then takes at most `maxPerDraft` (draft prefetcher: `maxPrefetch`; sequence/stream: 1);
   - returns if there are no targets, if `tools` or `workingDirectory.ensure` is unavailable, or if `getAgent(sessionId)` yields no agent;
   - creates an `AbortController`, stores the job, increments `scheduled`, builds `AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)])`, and starts `run` without awaiting it.
3. `run` obtains `cwd = await workingDirectory.ensure(agent, signal)`. If aborted or no non-empty cwd, it reports `cancelled` (aborted) or `skipped` (`no-cwd`).
4. Each target is normalized/resolved against cwd and kept only if `isInside(cwd, absolute)` passes: `path.relative(cwd, target)` must be empty, or neither `..` nor a parent-traversing prefix nor absolute. This is a lexical check; no realpath lookup is performed. If none survive, it reports `filtered` (`outside-workspace`).
5. The prefetcher requires `tools.get('read', agent)` to return a definition named `read`; otherwise it reports `skipped` (`no-read-definition`).
6. It builds one DSH tool-call record per surviving target: `{ type: 'tool-call', id: 'spec_read_<n>_<timestamp>', name: 'read', arguments: JSON.stringify({ file_path: absolute }) }`.
7. Inside `speculation.run({ agentId: agent.id }, ...)`, it calls `tools.execute({ calls, signal, maxParallelToolCalls: 1, agent })`. Neither `log` nor `toolStep` is passed.
8. If execution throws, the outcome is `cancelled` when the composite signal is aborted, otherwise `error`, with the error name as reason and elapsed milliseconds.
9. If the manual controller was aborted after execution returned, the outcome is `stale`; results are discarded. (The timeout is carried by the composite signal; if the execution path returns after a manual cancellation, this check is what prevents recording.)
10. For each result in order: a missing item or `result.isError !== false` reports `failed` with a hashed target and elapsed time. Otherwise `recordResult` is called with the original agent and read definition, absolute `file_path` arguments, result, and signal. It validates an absolute `file_path`, read definition, and the usual `remember` conditions, then adds to the reuse store without a store audit event. Outcome `stored` is reported on success; `skipped` otherwise.
11. `finish` removes the active job only if the stored controller is still the same object, so a cancelled job cannot delete a newer job under the same key. `cancel(key)` deletes and aborts only if an active job exists. `stats()` returns a copy of counters plus `active`.

### 5.4 Speculation guard

`speculation` is an `AsyncLocalStorage` instance shared by the Host entry and reuse/prefetch modules. Prefetch wraps `tools.execute` in `speculation.run({ agentId }, ...)`, so downstream hooks can read the scope.

`createSpeculationGuard` returns two prepended hooks:

- `preExecute(exec, next)`: reads the active store. If absent or `active.agentId !== exec.agent?.id`, it simply calls `next()`. Otherwise:
  - if `exec.name !== 'read'`, returns `{ kind: 'deny', reason: 'speculative execution permits read only', info: { name: 'SpeculativePrefetch', code: 'SPEC_NOT_ALLOWED' } }`;
  - for `read`, awaits `next()`; if the returned decision has `kind === 'ask'`, returns `{ kind: 'deny', reason: 'speculative execution does not request approval', info: { name: 'SpeculativePrefetch', code: 'SPEC_APPROVAL_REQUIRED' } }`; otherwise passes the decision through.
- `approval(request, next)`: if an active scope exists for the same `request.agent?.id`, returns the string `'rejected'`; otherwise calls `next()`.

The guard is scoped by agent id and only distinguishes calls made inside the speculation scope; ordinary user/model calls are untouched.

### 5.5 Tool n-gram prediction

1. The `tools/result` listener is active only when `prefetchEnabled` and `sequenceEnabled`. It ignores results inside speculation, results without a defined `exec.toolStep`, and results without a non-empty string `exec.agent.id`.
2. `tokenFromToolResult(exec, result)` returns a read token `{ key: 'read\0' + pathKey(value.path), kind: 'read', name: 'read', path: value.path }` only when the tool name is `read`, `result.isError === false`, and `result.value.path` is a non-empty string. Every other result becomes `{ key: 'tool\0' + name, kind: 'tool', name }`, where `name` falls back to `'unknown'`. A failed `read` is therefore a tool token named `read`, not a path-bearing read token.
3. `ToolNgramPredictor.observe(sessionId, token)` touches/creates the session's state, then for each order from 1 up to `maxOrder` with enough prior tokens, uses the last `order` tokens as a context, increments the count for the next token in that context, increments that context's total, and increments the edge count for a new token key. Counts store the most recent token object for that key.
4. If the number of learned edges exceeds the fixed per-session budget `maxEdgesPerSession = 512`, the predictor removes the lowest-count edge (ties: first encountered through the order/table iteration) until within budget. It then appends the new token and keeps only the last `maxOrder` tokens as prediction context. Sessions are moved to newest on activity; beyond `maxSessions` (`maxDraftSessions`) the oldest is evicted.
5. `predict(sessionId)` tries orders from `min(maxOrder, current token count)` down to 1. For each context it chooses the highest-count next token. It accepts only if `best.count >= minCount` and `best.count / total >= minConfidence`; the returned confidence is rounded to three decimals. Otherwise it backs off. If none qualifies, it returns `null`.
6. The listener accepts only predictions whose token kind is `read` with a string path different from the token just observed. It increments a Host-wide `sequenceRevision` counter and calls the dedicated sequence prefetcher with a synthetic snapshot `{ sessionId, revision, instanceId: 'sequence' }` and one `file.read` candidate carrying `{ path }` and the predicted confidence. Sequence prefetcher jobs use the default job key (the session id), `maxPerDraft: 1`, the shared `prefetchTimeoutMs`, and prefetch outcome audit events tagged `source: 'sequence'`.
7. An `ngram` audit event records order, count, confidence, and a 12-hex-character hash prefix of the predicted path, not the path itself. No speculative reads feed the predictor.

### 5.6 Streaming tool-call prefetch

1. The `agent/assistant-stream` listener is active only when `prefetchEnabled` and `streamPrefetchEnabled`. Each event carries `{ agent, frame }`.
2. State is keyed by `attemptKey = agent.id + '\0' + (frame.attemptId ?? '')` and stores `{ sessionId, calls: Map<index, { name, args, scheduledPath }>, jobs: Set<jobKey> }`.
3. For `frame.type === 'chunk'`, only `frame.chunk` is inspected:
   - `tool-call-delta`: appends a non-empty string `chunk.name` if present, appends string `chunk.argumentsDelta` if present, updates the slot for `chunk.index`. If the accumulated `name` is exactly `read`, calls `filePathFromArguments(args)`.
   - `block-end`: if `chunk.block` is a tool-call with `name === 'read'` and string `arguments`, stores those as the final name/arguments for that index and calls `filePathFromArguments` as the fallback path source.
4. `filePathFromArguments(raw)` first tries `JSON.parse(raw)` and accepts an object with a non-empty string `file_path`. If the full parse fails, `extractJsonStringField(raw, 'file_path')` finds the first occurrence of the JSON-encoded key name, skips whitespace, requires `:` and an opening quote, then scans for the closing quote while honoring backslash escapes. A closed string is parsed with `JSON.parse`; non-string, empty, malformed, or unterminated values yield `null`.
5. For a non-empty extracted path, the scheduler slot records `scheduledPath`. If it equals the new path, nothing is scheduled. Otherwise it updates `scheduledPath`, builds `jobKey = 'stream:' + agent.id + ':' + frame.attemptId + ':' + index`, adds it to the attempt and per-session job sets, increments the Host-wide `streamRevision`, and schedules the dedicated stream prefetcher with a synthetic snapshot `{ sessionId, jobKey, revision, instanceId: 'stream' }` and one `file.read` candidate with confidence `0.75`. The stream prefetcher uses `maxPerDraft: 1`, the shared timeout, and prefetch outcome audit events tagged `source: 'stream'`. Scheduling the same job key again cancels its previous active job.
6. For `frame.type === 'end'`: if `frame.outcome?.kind === 'abandoned'`, every job key in the attempt state is cancelled. The attempt state is then deleted regardless of outcome. Non-abandoned outcomes therefore leave already scheduled jobs alive to finish and populate the cache.
7. `agent/disposed` cancels all draft and sequence jobs for the agent, cancels all recorded stream jobs for the session, removes the session's job set, and deletes stream buffers whose `sessionId` matches.

### 5.7 Stats aggregation

`GET /api/speculative/stats` builds a fresh object per request:

- `version` from `package.json`;
- `features` from the effective normalized config switches;
- `reuse` from `ReuseStore.stats()` (`entries` plus lookup/hit/miss/store/stale-drop counters);
- `draft.sessions` from `DraftStore.size()` or 0 when the draft feature is off;
- `history.sessions` and `sequence.sessions` from their bounded session maps;
- `prefetch`, `sequencePrefetch`, `streamPrefetch` from the respective prefetcher counter snapshots, or `null` when that prefetcher was not created.

No route reads draft text, file paths, or session ids into the response. The route is registered whenever `connection.fetch.register` exists, even if `draftEnabled` is false; in that case `draft.sessions` is 0 and the draft route is absent.

## 6. State, lifetime, and bounds

| State | Owner | Scope / key | Bound | Lifetime / eviction |
|---|---|---|---|---|
| Reuse entries | `ReuseStore` | id sequence; lookup matches tool, session, requested path, definition fingerprint, then arguments/window | `maxEntries` (default 512); payload ≤ `maxValueChars` bytes; file ≤ `maxFileBytes` | In memory; TTL from `createdAt` checked during candidate collection; oldest insertion-order entry evicted on add; hits move entry to newest recency. |
| Reuse counters | `ReuseStore` | single process instance | plain counters | Until Host restart / plugin reload. |
| Draft records | `DraftStore` | session id | `maxDraftSessions` (default 64); text ≤ `maxDraftChars` (Host default 8192) | In memory; sessions moved to newest on update; oldest evicted; text/candidates/graph cleared outside plain phase. |
| Read history | `ReadHistory` | session id → ordered path entries | `maxDraftSessions` sessions; `historyPerSession` per session (default 16) | In memory; repeated path moved to newest; oldest entries and oldest sessions evicted. |
| N-gram predictor | `ToolNgramPredictor` | session id → token tail, per-order context tables, totals | `maxDraftSessions` sessions; `ngramOrder` max order (clamped 1–3); last `maxOrder` tokens; 512 learned edges per session fixed; context-total keys not separately capped | In memory; sessions moved to newest on observe; lowest-count edge pruned; oldest session evicted. Accumulated `totals` keys persist until session eviction or restart. |
| Stream buffers | `streamStates` Map in `index.js` | `agent.id + '\0' + attemptId` → call slots and job keys | One slot per observed block index per active attempt; no explicit cap beyond attempt lifetime | Deleted on attempt `end` or `agent/disposed`; abandoned attempts cancel their jobs first. |
| Stream job registry | `streamJobsBySession` Map | session id → Set of job keys | One key per scheduled stream call; no fixed numeric cap | Deleted on `agent/disposed`; keys otherwise accumulate for the session duration. |
| Active prefetch jobs | Each `createPrefetcher` instance | draft: session id; sequence: session id; stream: per-call job key | At most one active job per key; draft batch up to `maxPrefetch`, other sources 1 | Removed on completion, error, cancellation, or replacement; timers via abort signal. |
| Prefetch counters | Each prefetcher | single instance | monotonic counters + current `active` size | Lifetime of Host plugin. |
| Audit write chain | Closure in `apply` | optional local file | unbounded append; writes serialized in order | Persists across restarts if `auditFile` points to a surviving path; write errors are swallowed. |
| Client dedupe ref | `DraftProbe` component instance | one component mount | one signature string | Component lifetime; reset on non-OK/failed fetch. |

`maxDraftSessions` is reused as the session bound for draft records, read history, and sequence predictor. The n-gram edge budget of 512 and the stream confidence value 0.75 are fixed code constants, not configuration keys in 0.2.0.

Bound caveat: the 512-edge budget covers learned n-gram edges only. The predictor's per-context `totals` keys are not pruned with edges, and `streamJobsBySession` retains one key per scheduled stream call for the session duration. Those session-scoped metadata entries have no separate numeric cap and persist until session eviction/disposal or Host restart; they are not covered by the reuse LRU/TTL or draft/history caps.

## 7. Safety invariants

1. **Speculative execution permits `read` only.** The prepended `tools/pre-execute` guard denies any non-`read` call in a matching speculation scope with `SPEC_NOT_ALLOWED`.
2. **No speculative approval prompts.** An `ask` decision for a speculative `read` is converted to denial `SPEC_APPROVAL_REQUIRED`; `approval/request` in scope returns `"rejected"`.
3. **Only `file.read` hints execute.** Draft and graph candidates for `workspace.resolve`, `files.list`, `git.log`, and `files.search` are metadata only. The draft prefetcher filters to `file.read`; sequence and stream sources only schedule paths from read predictions or a `read` tool call's closed `file_path`.
4. **Prefetch is cwd-scoped by lexical path containment.** No cwd, no agent, no working-directory service, or no targets inside cwd means no read. This check does not resolve symlinks; path aliases are not normalized through the file system.
5. **No speculative session-event writes.** Prefetch invokes `tools.execute` without `log` or `toolStep` inside `speculation.run`. History and n-gram observations explicitly exclude speculative calls. The plugin never calls a session append API.
6. **Drafts are memory-only, bounded, and text-free in outputs.** Text is truncated, cleared outside plain phase or eviction, excluded from audit records, route responses, and stats, and never transmitted to any remote model. Only the same-origin Host route receives it.
7. **Reuse requires fresh verification.** A hit requires a local-host, valid, non-empty-session `read`; matching session, path, tool fingerprint, and arguments; a current SHA-256 equal to the stored version; and valid projected value shape. Records do not cross sessions.
8. **Only successful, self-contained read values are cached.** Errors, `concludesTurn`, results with additional contexts, invalid value shapes, oversized files/values, and path mismatches are rejected. Lookup/population errors fall back to the real call.
9. **Cancellation prevents stale recordings.** A newer schedule on the same key aborts the previous controller. After manual abort, late execution results are counted `stale` and discarded. Attempt abandonment cancels buffered stream jobs; disposal cancels all associated jobs.
10. **Diagnostics minimize content.** Draft audit events carry no text; target paths in prefetch/stream/n-gram audit are hashed to 12 hex characters; file contents never enter audit or stats. Reuse audit events intentionally carry tool path/offset metadata when enabled; setting `auditFile` to empty disables all audit output.

## 8. Failure and fallback behavior

| Condition | Observed behavior |
|---|---|
| `enabled: false` | `apply` returns; no store, route, listener, guard, or prefetcher is created. |
| `prefetchEnabled: false` | No guard, prefetcher, `agent/disposed`, `tools/result`, or assistant-stream wiring. Reuse and draft candidates still operate. Stats prefetch fields are `null`. |
| `draftEnabled: false` | No `DraftStore`, draft ingress, or draft route. Reuse, history recording, sequence, stream, and stats remain available. |
| `connection.fetch.register` absent | No HTTP routes are registered; all other hooks still wire. |
| `workingDirectory` absent | Relative reuse passes through; prefetch cannot establish cwd and does not execute. Absolute reuse still works. |
| `agents.get` returns nothing or no session id | Prefetch scheduling does not start; reuse passes through without history/cache for invalid agent ids. |
| Draft body malformed or not an object | HTTP 400 `{ ok: false, error: 'bad-request' }`; store untouched. |
| Draft session invalid | HTTP 200 `{ ok: false, reason: 'bad-session' }`; store untouched. |
| Draft revision older than stored for same instance | HTTP 200 `{ ok: false, reason: 'stale-revision' }`; stored snapshot untouched; no audit or prefetch change. |
| Identical draft resubmitted | HTTP 200 with `unchanged: true`; no new audit event, no reschedule/cancel call. |
| Draft leaves `plain` or has no candidates | Outside plain, text/candidates/graph are cleared; in plain with no candidates, candidates/graph are empty. In either case the draft prefetch job for the session is cancelled. |
| Reuse lookup throws | `service.handle` ignores the failure and calls `next()` (unless aborted, where it also passes through). |
| File changed or missing during verification | Candidate dropped, `staleDrops` and stale audit noted, then real tool runs. |
| Requested window not covered or `limit` missing | `projectReadValue` returns `null`; lookup continues, then misses and executes the real tool. |
| Cache population fails | Swallowed; the original real result is returned unchanged. |
| History callback throws | Swallowed; tool outcome unchanged. |
| Audit file cannot be created/appended | The serialized audit chain catches the error; tool and route behavior continue. |
| Draft prefetch has no cwd | Reported `skipped` (`no-cwd`); no tool call. |
| All prefetch targets outside cwd | Reported `filtered` (`outside-workspace`); no tool call. |
| No read definition from `tools.get` | Reported `skipped` (`no-read-definition`); no tool call. |
| `tools.execute` throws | `cancelled` if signal aborted, else `error`; prefetcher finishes the job; real calls unaffected. |
| Prefetched item is missing or error result | Reported `failed`; no cache write. |
| Prefetch result fails cache eligibility or size/shape checks | Reported `skipped`; no cache write. |
| Previous draft, sequence, or stream job replaced on same key | Previous controller aborted; its late return is `stale` and not recorded; newer job remains active because `finish` checks controller identity. |
| Stream attempt ends `abandoned` | All its jobs cancelled and attempt buffer deleted. A non-abandoned end only deletes the buffer. |
| Session disposed | Draft/sequence/stream jobs cancelled; stream buffers and job registry entries for the session removed. |
| Client fetch non-OK or network rejection | `lastSent` reset to `null`; next qualifying state change may retry. |

## 9. Non-goals and extension boundaries

The 0.2.0 architecture deliberately excludes a dashboard UI, write tools, MCP/Skills/network prewarming, execution of non-`read` candidates, cross-session caches, persistent draft or history storage, and online learning of thresholds. The intent graph is a planned-task summary, not a scheduler. Future extension points and their status are tracked in [ROADMAP.md](ROADMAP.md); any future capability must preserve the read-only guard, locality, cancellation, and content-minimization invariants above.
