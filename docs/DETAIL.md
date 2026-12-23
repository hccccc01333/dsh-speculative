# Runtime detail — dsh-speculative 0.2.0

This is the behavioral and wire-level companion to [ARCHITECTURE.md](ARCHITECTURE.md) and [README.md](../README.md). It records what the 0.2.0 code accepts, rejects, stores, logs, and returns. All state is in memory unless an explicit audit path is configured.

## 1. Reuse decision reference

### 1.1 Eligibility of an incoming call

`createReuseService.handle(exec, next)` wraps `tools/execute`. It only considers a call when all of the following are true; otherwise it immediately calls `next()` with no lookup, history entry, or cache write.

| Check | Accepted |
|---|---|
| Tool name | `exec.name === 'read'` |
| Execution host | `exec.host === undefined` (local); any remote host object passes through |
| Session | `exec.agent?.id` is a non-empty string |
| Definition | `exec.definition?.name === 'read'` |
| Arguments | Plain object with non-empty string `file_path`; optional `offset` and `limit` are integers ≥ 1 |
| Path resolution | Absolute `file_path` normalizes directly; relative resolves through `workingDirectory.ensure(agent, signal)` to an absolute path. If resolution is absent or fails, pass through. |

When accepted, the path is normalized to an absolute path for cache operations. The original `args.file_path` is replaced with that absolute path in a copied arguments object whenever normalization changed it, so relative and absolute requests for the same file use the same canonical argument key.

History is updated for a non-speculative call immediately after this eligibility step, before any lookup or execution. A read that later errors still enters history; a read served from cache also enters history (the history entry records the real request; SHA-256 verification still reads the file). Speculative calls never enter history.

### 1.2 Lookup and verification order

1. Note one lookup (`reuse.lookups += 1`).
2. Select records matching `{ tool: 'read', agentId: session, requestedPath: pathKey(normalized file_path), schemaId: definitionFingerprint }`. `pathKey` normalizes and lowercases on Windows. Collection prunes expired records (`now - createdAt > ttlMs`) across the store, then returns matching records sorted by `lastUsedAt` descending.
3. With no candidates, note a miss and return `null`.
4. For each candidate:
   - Both requested and stored `canonicalPath` must be absolute and normalize-equal (case-insensitive on Windows). A mismatch calls `store.drop`, which increments `staleDrops` and removes the entry; no separate audit event is emitted for this mismatch case.
   - Digest the stored canonical path with `fileDigest`. A digest is `null` for a non-file, a file over `maxFileBytes` (checked both from `stat` and actual byte length), an unreadable file, or an ordinary digest error. If the digest is `null` or differs from `entry.version`, the entry is dropped (`staleDrops += 1`), a `stale` audit event is emitted, and verification continues with the next candidate. An abort error during lookup propagates to `handle`, which passes through to `next()`.
   - Build a stable canonical representation of the incoming arguments (object keys sorted, `undefined` object properties omitted, `undefined` array entries as `null`). If it equals the stored `argsCanonical`, touch the entry (move to newest, update `lastUsedAt`), increment `exactHits`, audit `hit` with `kind: 'exact'`, and return `{ isError: false, value: entry.value }`.
   - Otherwise attempt range projection. On success, touch, increment `rangeHits`, audit `hit` with `kind: 'range'`, and return `{ isError: false, value: projected }`.
5. If candidates existed but none was served, note a miss and return `null`; `handle` then calls `next()`.

### 1.3 Definition fingerprint

`definitionFingerprint(definition)` is SHA-256 over canonical JSON of exactly:

- `name`
- `description`
- `parameters ?? null`
- `output?.schema ?? null`
- `host ?? null`

A change to any of those changes `schemaId`, so earlier entries for the same file/session no longer match candidates even though they remain in memory until evicted or expired. Fields outside this set are not part of the fingerprint.

### 1.4 Range projection rules

`projectReadValue(cached, incoming)` returns a new structured value or `null`:

| Condition | Result |
|---|---|
| `cached` fails `isReadValue`, `incoming` fails `isReadArgs`, or `incoming.limit` is missing/non-integer/<1 | `null` |
| `incoming.offset` omitted | Treated as `1`; otherwise must be a positive integer from `isReadArgs` |
| Cached `totalLines === 0` and start is `1` | Returns `{ path, offset: 1, lines: [], totalLines: 0 }` |
| Cached `totalLines === 0` and start is greater than `1` | `null` |
| Start exceeds `cached.totalLines` | `null` |
| Otherwise | `requestedEnd = start + limit - 1`; `wantedEnd = min(requestedEnd, totalLines)` |
| Cached lines empty while totalLines > 0, or start is before the first cached line, or `wantedEnd` is after the last cached line | `null` (the window is not covered) |
| All line numbers from start through `wantedEnd` are present in the cached window | Returns `{ path: cached.path, offset: start, lines: selected, totalLines: cached.totalLines }` |
| The count of selected lines does not equal `wantedEnd - start + 1` | `null` |

A request whose `start + limit - 1` extends past `totalLines` is valid if the clipped interval is fully covered by the cached window. For example, a cached full window 1–10 can project `{ offset: 9, limit: 50 }` to lines 9–10. A partial cached window 1–4 cannot serve `{ offset: 2, limit: 8 }` because the clipped interval ends at 10, beyond the cached window. A request without an explicit `limit` never projects; it can only hit if its canonical arguments are exactly equal to the stored exact call.

### 1.5 What is stored

`remember(exec, args, schemaId, agentId, result, auditStore)` accepts a result only when:

- `result` is an object with `isError === false`;
- `result.concludesTurn !== true`;
- `result.additionalContexts` is absent or has length 0;
- `result.value` passes `isReadValue` (object with non-empty string `path`; integer `offset >= 1`; integer `totalLines >= 0`; `lines` array whose first entry, if any, has `number === offset`, then strictly increasing integer numbers within `1..totalLines`, each with string `text`);
- `args.file_path` and `value.path` are both absolute and normalize-equal (case-insensitive on Windows);
- `Buffer.byteLength(JSON.stringify(value), 'utf8') <= maxValueChars`. Despite the key name, this check is on serialized UTF-8 bytes, not code points or UTF-16 units;
- a fresh `fileDigest` of `value.path` succeeds within `maxFileBytes`.

The record fields are `{ tool: 'read', agentId, requestedPath, schemaId, argsCanonical, canonicalPath: value.path, version, value }`, plus store-managed `id`, `createdAt`, `lastUsedAt`.

`ReuseStore.add`:

- deletes any existing record with the same tool, `agentId`, `requestedPath`, `schemaId`, and `argsCanonical`;
- inserts at the newest Map position with fresh timestamps;
- evicts the oldest insertion-order record while size exceeds `maxEntries`;
- increments `reuse.stores` for every accepted write, including prefetch writes.

`recordResult` is the prefetch-facing path. It requires a `read` definition, valid read arguments with an **absolute** `file_path`, and a non-empty agent id. It calls the same `remember` logic with `auditStore = false`, so it never emits the ordinary `store` audit event. On success it still increments `reuse.stores` and updates the `reuse.entries` count (which may replace an existing record or trigger eviction). It returns a boolean and swallows its own errors.

### 1.6 Reuse counters

`GET /api/speculative/stats` → `reuse` contains:

| Counter | Increment point |
|---|---|
| `entries` | Current record count at snapshot time. |
| `lookups` | Each `tryServe` attempt made from `service.handle` for an eligible `read` with a resolvable path. |
| `exactHits` | Exact canonical-argument hit served. |
| `rangeHits` | Projected interval hit served. |
| `misses` | No matching candidate, or candidates existed but none was served. |
| `stores` | Each accepted `ReuseStore.add`, including prefetch `recordResult` calls. |
| `staleDrops` | A candidate removed by path mismatch, digest failure, or version mismatch. |

Lookup and storage exceptions are contained: lookup falls back to the real tool; post-result caching exceptions are swallowed and the original result is returned.

## 2. Draft wire reference

### 2.1 Client snapshot rules

| Rule | Value |
|---|---|
| Route | `POST /api/speculative/draft` only |
| Fetch mode | `credentials: 'same-origin'`, JSON content type |
| Debounce for eligible plain draft | 350 ms after the effect's last state change; timer cleared if state changes sooner |
| Eligible | `phase === 'plain'` and `draft.trim().length >= 4` |
| Text sent | Raw draft `slice(0, 8192)` when eligible; otherwise empty string |
| Phase sent | `'plain'` when Host input phase is exactly `'plain'`; otherwise `'busy'` |
| Revision sent | `state.draftRev` when it is an integer; otherwise `0` |
| Instance id | Random base-36 string plus base-36 timestamp, created once when the module factory runs |
| Clear behavior | Ineligible or non-plain state uses a 0 ms timeout and sends `text: ''` |
| Dedupe | The JSON payload signature is compared with the last signature sent; identical signatures schedule nothing. The ref is updated when the timer fires. A non-OK response or fetch rejection clears the ref. |

The Client does not read cursor position or input-method composition state; only `draft`, `draftRev`, and `phase` are selected from `InputState`.

### 2.2 Request normalization and responses

Body must be a non-null, non-array object after JSON parsing; otherwise HTTP 400 with JSON `{ "ok": false, "error": "bad-request" }`. Responses use `content-type: application/json; charset=utf-8` and `cache-control: no-store`.

`DraftStore.update(body)` normalizes and validates:

| Field | Rule |
|---|---|
| `sessionId` | Non-empty string, length ≤ 128. Otherwise update returns `bad-session`; route returns HTTP 200 `{ "ok": false, "reason": "bad-session" }`. |
| `instanceId` | String truncated to 64 characters; non-string becomes `''`. |
| `revision` | Non-negative integer as given; anything else becomes `0`. |
| `phase` | `'plain'` only for exact `'plain'`, otherwise `'busy'`. |
| `text` | String as given; non-string becomes `''`. Stored text is raw text truncated to `maxDraftChars` in plain phase, and forced to `''` in busy phase. |
| `charCount` | `rawText.length` before truncation, used only in the draft audit event. |

Revision/idempotency rules:

- Same `instanceId` as the stored record and lower `revision` → `{ accepted: false, reason: 'stale-revision' }`, existing record untouched.
- Same `instanceId`, same `revision`, same normalized `phase`, same stored `text` → `{ accepted: true, unchanged: true, snapshot: previous }`.
- Otherwise a new record replaces the session entry, is moved to newest, and evicts the oldest session while over `maxDraftSessions`.

New records start with `candidates: []`, `graph: null`. The ingress then recomputes candidates and graph for the snapshot even on an `unchanged` repeat, but an unchanged repeat does not emit an audit event and does not call `onSnapshot`.

Accepted response shape:

```json
{
  "ok": true,
  "accepted": true,
  "unchanged": false,
  "revision": 7,
  "phase": "plain",
  "graph": {
    "branches": [{ "id": "git", "probability": 0.65, "tasks": ["git.log|{\"limit\":20}", "workspace.resolve|{}"] }],
    "tasks": [{
      "id": "workspace.resolve|{}",
      "capability": "workspace.resolve",
      "probability": 0.825,
      "branches": ["project", "git"],
      "dependencies": []
    }]
  },
  "candidates": [
    { "id": "git.log", "capability": "git.log", "title": "读取 Git 历史", "confidence": 0.65 }
  ]
}
```

The example is illustrative; exact branch/task ordering follows candidate confidence and insertion order. In the real response, `graph` is `null` when graph building is disabled, phase is not plain, or there are no candidates. Each task summary omits stored `title`, `arguments`, and `status`; each candidate summary omits `arguments` and `source`. Stored records retain the full candidate objects and graph.

## 3. Candidate derivation reference

### 3.1 Signals

`intentSignals(text)` trims the input and evaluates case-insensitive patterns:

| Flag | Pattern matches |
|---|---|
| `project` | 项目, 仓库, 工程, 代码库, `repo`, `repository` |
| `git` | 提交, 历史, `commit`, `git log` (optional whitespace), `revision` |
| `recent` | 最近, 近期, `recent`, `latest` |
| `review` | 检查, 分析, 审查, 看看, 问题, `review`, `check`, `bug` |
| `search` | 搜索, 查找, `grep`, `find` (word boundary after `find`) |
| `tests` | 测试, `test`/`tests`, `spec` — computed by `intentSignals` but not used by any 0.2.0 candidate rule |

A path scanner recognizes Windows drive paths beginning `[A-Za-z]:\`, Unix-style absolute paths with at least one directory segment before a filename with an extension, and relative paths ending in a recognized extension (`js`, `mjs`, `cjs`, `ts`, `tsx`, `jsx`, `json`, `md`, `py`, `go`, `rs`, `java`, `kt`, `kts`, `toml`, `yml`, `yaml`, `txt`, `sh`, `ps1`, `css`, `html`, `vue`, `svelte`). Matches are deduplicated and at most two paths are used per draft.

### 3.2 Rule candidates

`deriveCandidates(text)` returns `[]` when trimmed input is shorter than 4 characters. Otherwise, in order:

1. If `project` or `git`: add `workspace.resolve` with `{}` and confidence `0.5`.
2. If `project`: add `files.list` with `{ path: '.' }` and confidence `0.5`.
3. If `git`: add `git.log` with `{ limit: 20 }` and confidence `0.65` when `recent` is true, else `0.55`.
4. For each detected path (up to two): add `file.read` with `{ path }` and confidence `0.7`.
5. If `search` is true and no path was detected and `git` is false: add `files.search` with `{ query: input.slice(0, 80) }` and confidence `0.4`.

The list is deduplicated by `id` plus serialized arguments, sorted by descending confidence, and sliced to 3. Candidate `id` equals the capability name for every rule; multiple `file.read` candidates are distinguished by their arguments.

### 3.3 Historical candidates

`history.recent(sessionId, historyLimit)` returns the newest files first, up to the requested limit. `deriveHistoryCandidates(text, paths)` then requires:

- trimmed text length ≥ 4;
- at least one supplied path;
- no path detected by the explicit-path scanner;
- either a follow-up cue or both `project` and `review` cues.

The follow-up pattern is 继续, 接着, 下一步, 然后, 再看, 再检查, 刚才, 之前, 同样, 还是, or 又来. When accepted, it emits up to two `file.read` candidates in supplied order with `title: '读取最近文件'`, confidence `0.55`, and `source: 'history'`. Because both the history call limit and this function's slice cap apply, no more than `min(historyLimit, 2)` recent files are proposed.

`mergeCandidates(base, extra, maxCandidates)` deduplicates by `id` plus JSON-stringified arguments, sorts by descending confidence with stable order, and slices to `maxCandidates`. `maxCandidates` may be set above 3; rule-only drafts remain capped at 3 by `deriveCandidates`, while merged rule-plus-history drafts can contain up to their combined count under the overall cap.

## 4. Intent-graph reference

`buildIntentGraph({ text, candidates })` returns `{ branches, tasks }`.

| Candidate capability | Branch(es) | Branch probability |
|---|---|---|
| `workspace.resolve` | `project` if project flag; `git` if git flag; both when both; `rule` only when neither flag is set | project `0.5`; git `0.65` with recent cue else `0.55`; rule uses candidate confidence fallback `0.5` |
| `files.list` | `project` | `0.5` |
| `git.log` | `git` | `0.65` with recent cue else `0.55` |
| `file.read` | `followup` when `source === 'history'`, otherwise `file` | followup `0.55`; file `0.7` |
| `files.search` | `search` | `0.4` |
| anything else | `rule` | candidate confidence fallback `0.5` |

Task id is `capability + '|' + canonicalArgs(arguments ?? {})`. For every task reached by multiple candidate/branch associations, per-branch probability is the maximum seen for that branch; branch-level probability is the maximum across its tasks. Task probability is `round((1 - Π(1 - p_branch)) * 1000) / 1000`. Stored tasks are sorted by descending probability and carry `id`, `capability`, `title`, `arguments`, `branches`, `probability`, `dependencies`, and `status: 'planned'`.

If any task has capability `workspace.resolve`, every `files.list` and `git.log` task receives `dependencies: [workspaceTaskId]`. No other dependencies are synthesized. The response summary includes branch ids/probabilities/tasks and task `id`, `capability`, `probability`, `branches`, `dependencies`.

The graph is descriptive only. Neither `status: 'planned'` nor any branch/task is consumed by an executor; only `file.read` candidates flow to the prefetcher.

## 5. Prefetch outcome reference

Each `createPrefetcher` instance has independent counters and an independent active-job map. Outcome names map to `report`.

| Outcome | When reported | Additional audit fields (besides `event: 'prefetch'`, `outcome`, `ts`, and optional `source`) |
|---|---|---|
| `scheduled` (counter only) | A job is created after target filtering, with tools, `workingDirectory.ensure`, and an agent available | No audit event at schedule time; counter increments. |
| `skipped` | No cwd (`reason: 'no-cwd'`); no read definition (`reason: 'no-read-definition'`); or a successful execution result exists but `recordResult` returns false | `no-cwd`/`no-read-definition`: reason, no target. Result ineligible: `target` (hash prefix), `ms`. |
| `filtered` | No target survives the cwd containment filter | `reason: 'outside-workspace'` |
| `cancelled` | Aborted at cwd check (`reason: 'aborted'`) or `tools.execute` throws while the composite signal is aborted | `reason`; for throw also `ms` |
| `error` | `tools.execute` throws without an aborted signal | `reason` (error name or `'error'`), `ms` |
| `stale` | Execution returned but the manual controller is aborted | `ms` only; result is discarded |
| `failed` | Batch item missing or `item.result.isError !== false` | `target` (hash prefix), `ms` |
| `stored` | `recordResult` returns true | `target` (hash prefix), `ms` |
| `active` (stats only) | Current number of active jobs | Not an outcome. |

`skipped` and `filtered` are distinct counters. Targets outside cwd in a mixed batch are simply omitted; the job reports `filtered` only when no target remains. `cancelled` for session disposal comes from `controller.abort()` on an active job; whether the running path reports `cancelled` or finishes depends on where it observes the aborted signal. Manual cancellation is checked after `tools.execute` returns and forces `stale`; a replacement job's `finish` is unaffected because controller identity differs.

Per-source differences:

| Source | Prefetcher instance | Job key | Targets per job | Additional audit tag |
|---|---|---|---:|---|
| Draft | `prefetcher` → stats `prefetch` | session id | `maxPrefetch` | none |
| Tool n-gram | `sequencePrefetcher` → stats `sequencePrefetch` | session id (default key) | 1 | `source: 'sequence'` on prefetch events |
| Assistant stream | `streamPrefetcher` → stats `streamPrefetch` | `stream:<sessionId>:<attemptId>:<index>` | 1 | `source: 'stream'` on prefetch events |

All three share `prefetchTimeoutMs` and receive `recordResult` and `audit` from `index.js`. Draft prefetch uses the live snapshot `{ sessionId, instanceId, revision }`. Sequence prefetch uses `{ sessionId, revision: sequenceRevision, instanceId: 'sequence' }`. Stream prefetch uses `{ sessionId, jobKey, revision: streamRevision, instanceId: 'stream' }`. Prefetcher active records store revision and instance for lifecycle, but do not compare them during result recording; cancellation by key and controller identity are the mechanisms that reject old work.

Audit target prefixes are `sha256Text(absolutePath).slice(0, 12)` — 12 hexadecimal characters. Raw target paths, draft text, and file contents are never placed in prefetch audit events.

## 6. Tool n-gram reference

`ToolNgramPredictor` constructor defaults: `maxSessions = 64`, `maxOrder = 2` clamped to 1–3, fixed `maxEdgesPerSession = 512`, `minCount = 2`, `minConfidence = 0.5`. `index.js` passes `maxSessions: maxDraftSessions`, `maxOrder: ngramOrder`, `minCount: sequenceMinCount`, `minConfidence: sequenceMinConfidence`.

Token forms:

- Successful read (tool name `read`, `isError === false`, non-empty string `value.path`): `{ key: 'read\0' + pathKey(value.path), kind: 'read', name: 'read', path: value.path }`.
- Everything else: `{ key: 'tool\0' + name, kind: 'tool', name }`, with `name` equal to the non-empty `exec.name`, or `'unknown'` when unavailable. A failed read therefore contributes a tool token keyed by the name `read`, without a path and without read kind.

Observation updates contexts built from the tokens preceding the new token, for every order `1..maxOrder` supported by current token history. Counts and totals are per context. Edge pruning removes the single lowest `count` edge (first encountered in nested Map iteration order) until `edgeCount <= 512`; it does not prune zero-use context totals or delete accumulated `totals` entries. The number of learned edges per session is capped at 512, but the number of distinct context-total keys can continue to grow in a long-lived session until the session is evicted or the Host restarts. The new token is then appended and the token tail truncated to `maxOrder`.

Prediction iterates order from `min(maxOrder, tokens.length)` down to 1. For each context with a non-empty next-token table and positive total, the highest-count entry is chosen (ties keep the first encountered). It qualifies when `count >= minCount` and `count / total >= minConfidence`; the first qualifying (longest-order) result is returned with confidence rounded to three decimals. If none qualifies, `null` is returned.

The Host's `tools/result` listener only runs for real results outside speculation with `exec.toolStep !== undefined`. It ignores predictions that are not read tokens with a string path, and ignores a predicted path identical to the read token just observed. Each accepted prediction schedules one candidate with `{ path: predictedPath }`, confidence from the predictor. The predictor returns counts/confidence only for the current model instance; they are not persisted or exported except aggregate `sessions` and optional n-gram audit entries.

## 7. Streaming argument extraction reference

`filePathFromArguments(raw)`:

1. If `raw` is not a non-empty string, return `null`.
2. Try `JSON.parse(raw)`. If it yields an object with non-empty string `file_path`, return that value. This accepts both absolute and relative paths and handles all JSON escapes.
3. On parse failure (expected for partial arguments), call `extractJsonStringField(raw, 'file_path')`.
   - Search for the literal JSON-encoded key `"` + `file_path` + `"`, i.e. `raw.indexOf('"file_path"')`. Only the first occurrence is considered.
   - Skip whitespace, require `:`, skip whitespace, require `"`.
   - Scan for the closing quote, treating backslash as an escape for the following character.
   - When a closing quote is found, parse the quoted slice with `JSON.parse`; return it only if it is a non-empty string. On parse error or end of input without a closing quote, return `null`.

Consequences: a closed empty string is rejected; a path still streaming or ending with an incomplete escape is rejected; whitespace around colon and value is accepted; the scanner is not a general JSON parser and examines only the first literal key occurrence, without searching later occurrences or skipping same-named text inside earlier values. Only `file_path` is recognized for prefetch; streamed `path` or other argument names are not used.

The stream listener only tries extraction when accumulated `name === 'read'`. It reschedules the same per-call job key when the extracted path changes, which aborts the prior active job. `block-end` replaces the accumulated name/arguments with the final block only for a `tool-call` block named `read` with a string `arguments` value. A malformed or different block leaves buffered state unchanged until attempt end/disposal.

## 8. Audit event catalog

Audit is disabled when `auditFile` is empty. When enabled, every event is written as one JSON line: `{ ts: <ISO timestamp>, ...event }`. Paths:

- relative `auditFile`: `<directory containing index.js>/.state/<auditFile>`;
- absolute `auditFile`: used as-is;
- parent directories are created recursively;
- appends are chained in call order; a failed mkdir/append is caught and does not reject callers.

| Event | Emitted by | Fields (besides `ts`) | Contains raw file path? | Contains draft text/file contents? |
|---|---|---|---|---|
| `store` | Real `remember` with `auditStore: true` | `event`, `tool: 'read'`, `file` (normalized/requested path), `offset`, `lines` (number of lines stored) | Yes | No |
| `hit` (`exact`) | `tryServe` exact hit | `event`, `kind: 'exact'`, `tool: 'read'`, `file` (normalized requested path) | Yes | No |
| `hit` (`range`) | `tryServe` range hit | `event`, `kind: 'range'`, `tool: 'read'`, `file`, `offset` (projected offset), `limit` (raw incoming limit) | Yes | No |
| `stale` | `tryServe` on digest `null`/mismatch | `event`, `tool: 'read'`, `file` (normalized requested path) | Yes | No |
| `draft` | Ingress on changed accepted update | `event`, `phase`, `revision`, `chars` (`rawText.length`), `candidates` (array of candidate ids) | No | No |
| `ngram` | Accepted read prediction that differs from last token | `event` (ngram), `order`, `count`, `confidence`, `to` (12-hex SHA-256 prefix of predicted path) | No | No |
| `stream` | Scheduling a stream path | `event` (stream), `tool: 'read'`, `to` (12-hex SHA-256 prefix of extracted path) | No | No |
| `prefetch` | Prefetcher `report` | `event` (prefetch), `outcome`, optional `reason`, optional `target` (12-hex SHA-256 prefix), optional `ms`, plus `source: 'sequence'` or `source: 'stream'` for those prefetcher instances | No raw path; hashed prefix only when present | No |

Store/hit/stale audit events from an ordinary real call are distinct from prefetcher events. Prefetch-internal reads that reach the reuse wrapper while already cached may still pass through `tryServe`; any hit/stale audit they generate follows the reuse event shapes above, because those are reuse-layer events. Prefetch writes via `recordResult` suppress the `store` event. Draft text, route bodies, session identifiers, and stats payloads are not written to audit.

## 9. Limits summary

- Reuse: local execution host only; `read` only; session-private; in-memory only; verified by SHA-256 before hit; no realpath/symlink unification; TTL fixed from insertion; entries above size/value caps rejected; a hit is served to the same session and must match requested path/definition/args/window.
- Draft: memory-only, bounded session/text; revision ordering only within the same page-instance id; text-free outputs; no cursor or IME state; rule keywords and path patterns only.
- Graph: fixed probabilities, planned tasks, no execution, no scheduler, no learning.
- Prefetch: `file.read` only; cwd lexical containment; no writes, git, list, search, MCP, Skills, or network; best-effort; can waste work on hints the model never uses; timeout and cancellation may leave a job reported without a stored result.
- N-gram: per-session static thresholds; needs repeated observations; order ≤3; fixed 512-edge budget applies to learned edges, while context-total keys are not separately pruned and can accumulate in a long-lived session; no cross-session or persistent learning; only read-next predictions prefetch.
- Stream: per-attempt/block buffering; `read` tool name and closed `file_path` JSON string only; early path can be from arguments that are later abandoned, invalid, or never executed; non-abandoned frames do not cancel already scheduled jobs; per-session stream job keys accumulate until session disposal (no fixed cap in 0.2.0).
- Observability: `/api/speculative/stats` is raw JSON, no UI, no paths/drafts/session ids; optional local JSONL audit as catalogued above.
- No benchmark, hit-rate, latency, or speedup figures are guaranteed by this document or the code.
