# Runtime detail — dsh-speculative 0.7.0-dev

This is the behavioral and wire-level companion to [ARCHITECTURE.md](ARCHITECTURE.md) and [README.md](../README.md). It records what the 0.7.0-dev release accepts, rejects, stores, logs, and returns. All state is in memory unless an explicit audit path is configured.

## 1. Read reuse decision reference

### 1.1 Eligibility of an incoming call

`createReuseService.handle(exec, next)` wraps `tools/execute`. It only considers a call when all of the following are true; otherwise it immediately calls `next()` with no lookup, history entry, or cache write.

| Check | Accepted |
|---|---|
| Tool name | `exec.name === 'read'` |
| Execution host | `exec.host === undefined` (local); any remote host object passes through |
| Session | `exec.agent?.id` is a non-empty string |
| Definition | `exec.definition?.name === 'read'` |
| Arguments | Plain object with non-empty string `file_path`; optional `offset` and `limit` are integers ≥ 1; no own keys other than `file_path`, `offset`, and `limit` |
| Path resolution | Absolute `file_path` normalizes directly; relative resolves through `workingDirectory.ensure(agent, signal)` to an absolute path. If resolution is absent or fails, pass through. |

When accepted, the path is normalized to an absolute path for cache operations. The original `args.file_path` is replaced with that absolute path in a copied arguments object whenever normalization changed it, so relative and absolute requests for the same file use the same canonical argument key.

An extra argument key fails `isReadArgs`, so the call passes through before history, lookup, or caching. History is updated for an eligible non-speculative call immediately after this eligibility step, before any lookup or execution. A read that later errors still enters history; a read served from cache also enters history (the history entry records the real request; freshness verification is described in section 1.2). Speculative calls never enter history. On `agent/disposed`, `history.delete(agentId)` removes the session's recent-read list.

### 1.2 Lookup and verification order

1. Note one lookup (`reuse.lookups += 1`).
2. Select records matching `{ tool: 'read', agentId: session, requestedPath: pathKey(normalized file_path), schemaId: definitionFingerprint }`. `pathKey` normalizes and lowercases on Windows. Collection prunes expired records (`now - createdAt > ttlMs`) across the store, then returns matching records sorted by `lastUsedAt` descending.
3. With no candidates, note a miss and return `null`.
4. For each candidate:
   - Both requested and stored `canonicalPath` must be absolute and normalize-equal (case-insensitive on Windows). A mismatch calls `store.drop`, which increments `staleDrops` and removes the entry; no separate audit event is emitted for this mismatch case.
   - Before the loop, `tryServe` creates call-local `providerVersions`, `digests`, and `identities` `Map`s. `providerVersions` and `digests` are keyed by `canonicalPath`; `identities` is keyed by the requested path. Each caches at most one provider-version lookup, fallback SHA-256 digest, or provider identity lookup respectively within this lookup, even when several candidates share a path.
   - After `sameCanonicalPath` passes, the optional identity guard runs before version verification. It applies only when `entry.identity` is a non-empty string and `fsIdentity` is a function. If `identities` does not yet contain `requested`, `tryServe` stores `await providerIdentity(exec, requested)` there. `providerIdentity` calls `fsIdentity(exec.agent, filePath, exec.signal)`, accepts only a non-empty string, and maps an invalid result or ordinary callback error to `null`; an error while the execution signal is aborted propagates. If the cached current identity is non-null and not equal to `entry.identity`, skip this candidate with `continue`: do not drop it, do not increment `staleDrops`, and do not emit audit. Continue checking later candidates. If the current identity is `null` (callback absent or failed/invalid), or the entry has no usable stored identity, do not skip on identity; proceed to the original lexical and version/fallback verification below. A matching non-null identity also proceeds to those checks and does not by itself verify content.
   - Verification is provider-first. If the candidate has a non-empty string `entry.fsVersion`, load `providerVersions.get(entry.canonicalPath)` or call the optional `fsVersion(exec.agent, entry.canonicalPath, exec.signal)`. Only a non-empty returned string counts as a provider version; a missing callback, invalid result, or ordinary callback error yields `null`. If the execution signal is aborted, the error propagates to `handle`, which passes through to `next()`. When `currentProvider !== null`, set `verified = currentProvider === entry.fsVersion`. A non-null mismatch is false and proceeds to the stale/drop path without calling `fileDigest`, even when the file bytes are unchanged.
   - If `currentProvider === null` (the record has no non-empty `fsVersion`, the callback is absent, or the returned value is unavailable/invalid), load `digests.get(entry.canonicalPath)` or compute it with `fileDigest`. `fileDigest` opens a handle, requires `stat.isFile()`, checks `size <= maxFileBytes`, then streams 64 KiB buffers from position 0 through SHA-256; before each read it throws if the signal is aborted, and after each chunk it returns `null` if cumulative bytes exceed `maxFileBytes`. A digest is `null` for a non-file, an oversized (by stat or cumulative bytes) or unreadable file, or an ordinary error. Set `verified = current !== null && current === entry.version`. If an error occurs while the execution signal is aborted, it propagates to `handle`, which passes through to `next()`.
   - The audit field is `{ file: requested }` outside speculation and `{ target: sha256Text(requested).slice(0, 12) }` inside any speculation scope. A false `verified` from a null/mismatched digest or a non-null provider-version mismatch drops the entry (`staleDrops += 1`), emits `stale` with `event`, `tool: 'read'`, and that field, and continues with the next candidate. Provider-version mismatch never falls back to SHA-256.
   - Build a stable canonical representation of the incoming arguments (object keys sorted, `undefined` object properties omitted, `undefined` array entries as `null`). If it equals the stored `argsCanonical`, touch the entry (move to newest, update `lastUsedAt`), increment `exactHits`, audit `hit` with `kind: 'exact'`, `tool: 'read'`, the contextual `file`/`target` field, and `verifiedBy` (`fs` when the provider version matched, `sha256` when the fallback digest matched), and return `{ isError: false, value: entry.value }`. On a non-speculative hit where `entry.source` is truthy, the service also calls `onHit(entry.source, agentId)` inside a `try/catch`; a speculative hit does not report feedback.
   - Otherwise attempt range projection. On success, touch, increment `rangeHits`, audit `hit` with `kind: 'range'`, `tool: 'read'`, the contextual `file`/`target` field, `verifiedBy`, projected offset, and incoming limit, and return `{ isError: false, value: projected }`. The same non-speculative `onHit(entry.source, agentId)` rule applies; a speculative range hit reports no feedback.
5. If no candidate is served (no candidates, or candidates existed but none matched), `tryServe` notes a miss and returns `null`. Before calling `next()`, `handle` samples a pre-read guard: first `beforeVersion = await providerVersion(exec, normalizedArgs.file_path)`; only if that is `null`, `beforeStat = await fileStatGuard(exec, normalizedArgs.file_path)`. `fileStatGuard` calls `stat(filePath)` and returns `{ size, mtimeMs, ctimeMs }` only when `info.isFile()`; an ordinary stat error returns `null`, while errors propagate when the execution signal is aborted. `providerVersion` likewise returns `null` for ordinary errors and propagates errors when the execution signal is aborted. If sampling throws because the signal is aborted, `handle` calls `next()` directly without passing a guard or attempting cache population; otherwise it calls `result = await next()` and then `remember(..., guard = { beforeVersion, beforeStat })` as described in section 1.5. The returned result is unaffected by guard success or failure.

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

`remember(exec, args, schemaId, agentId, result, auditStore = true, source = null, guard = null)` accepts a result only when:

- call arguments satisfy the strict `isReadArgs` (only `file_path`, optional `offset`/`limit`); `result` is an object with `isError === false`;
- `result.concludesTurn !== true`;
- `result.additionalContexts` is absent or has length 0;
- `result.value` passes `isReadValue` (object with non-empty string `path`; integer `offset >= 1`; integer `totalLines >= 0`; `lines` array whose first entry, if any, has `number === offset`, then strictly increasing integer numbers within `1..totalLines`, each with string `text`);
- `args.file_path` and `value.path` are both absolute and normalize-equal (case-insensitive on Windows);
- `Buffer.byteLength(JSON.stringify(value), 'utf8') <= maxValueChars`. Despite the key name, this check is on serialized UTF-8 bytes, not code points or UTF-16 units;
- `remember` checks the read-window guard before storing. It first samples `beforeProvider = await providerVersion(exec, value.path)`; on each guard-passing branch it computes a fresh streaming `fileDigest` (SHA-256) which must succeed within `maxFileBytes`. The digest is stored as `version`, and a `null` digest rejects caching.
  - Before the version checks, `remember` also calls `providerIdentity(exec, value.path)` and keeps a non-empty string result or `null` as `identity`. The callback sees `exec.agent`, `value.path`, and `exec.signal`; an ordinary error, invalid result, or absent callback yields `null`, while abort propagates. This call adds stored metadata only; it does not replace `fsVersion`, add a content check, or change which `remember` branches accept a store.
  - If `beforeProvider !== null`: when `guard?.beforeVersion` is present and non-null it must equal `beforeProvider`, otherwise return `false`. In the rare case where the pre-read provider sample was `null` but `guard.beforeStat` exists, `remember` stats `value.path` now and requires `sameStat(guard.beforeStat, nowStat)`, otherwise return `false`. After digest it samples `afterProvider = await providerVersion(exec, value.path)` and requires `afterProvider === beforeProvider`; any difference, including `afterProvider === null`, returns `false` before caching. Only then is `fsVersion` stored as `beforeProvider`.
  - If `beforeProvider === null`: it sets `baseline = guard?.beforeStat ?? await fileStatGuard(exec, value.path)`. If `guard.beforeStat` exists and fails `sameStat(guard.beforeStat, baseline)`, it returns `false`; in the ordinary path where `baseline` came from the guard, this compares the guard with itself. After the mandatory non-null digest, if `baseline` is non-null it stats `value.path` again and returns `false` unless `sameStat(baseline, afterStat)`. On success `fsVersion` stays `null`, with SHA-256 retained for later fallback verification.
  - `sameStat` requires exact equality of `size`, `mtimeMs`, and `ctimeMs`. `fileStatGuard` accepts only regular files; an ordinary stat error or non-file yields `null`, while abort propagates. `providerVersion` maps invalid/ordinary errors to `null` and propagates abort. A guard or digest rejection returns `false` before `ReuseStore.add`, so it emits no `store` audit event and does not increment `stores` or `entries`; the original tool result is still returned by `handle`.
  - `recordResult` accepts optional `beforeVersion` and `beforeStat` values from a file prefetcher and passes them as `guard` to this same `remember`; the prefetcher samples them before `tools.execute` via `versionProbe` first, otherwise a regular-file stat. The same provider/stat comparisons therefore cover both the prefetched read and the digest window; a detected mismatch returns `false` (prefetcher outcome `skipped`) without changing the read result. The no-provider stat guard is a size/mtime/ctime change detector, not proof of content identity; these checks do not eliminate all filesystem TOCTOU.

The record fields are `{ tool: 'read', agentId, requestedPath, schemaId, argsCanonical, canonicalPath: value.path, version, fsVersion, identity, value, source }`, where `version` is the streaming SHA-256, `fsVersion` is the provider FsVersion string or `null`, `identity` is a non-empty provider target-key string or `null` (legacy records or records from an edition without this field may have `null` or no value), `source` is the candidate source string for a prefetched write or `null` for an ordinary real write, plus store-managed `id`, `createdAt`, `lastUsedAt`. `identity` resides in memory with the entry, is not part of the lookup key, and is not exposed in stats, audit, or HTTP responses. Before insertion, `ReuseStore.add` attempts `structuredClone(value)` and recursively `Object.freeze`s the clone; if cloning throws, it keeps the original value. The stored `value` is therefore a deep-frozen copy where cloning succeeds, isolated from mutation of the original result or a projected range object's inputs.

`ReuseStore.add`:

- deletes any existing record with the same tool, `agentId`, `requestedPath`, `schemaId`, and `argsCanonical`;
- inserts at the newest Map position with fresh timestamps;
- evicts the oldest insertion-order record while size exceeds `maxEntries`;
- increments `reuse.stores` for every accepted write, including prefetch writes.

`recordResult` is the prefetch-facing path. It requires a `read` definition, valid read arguments with an **absolute** `file_path`, and a non-empty agent id. It accepts optional `source = null`, `beforeVersion = null`, and `beforeStat = null`; it calls the same `remember` logic with `auditStore = false` and `guard = { beforeVersion, beforeStat }`. The file prefetchers supply those guard values from their pre-read probe before `tools.execute`, so changes detected during the prefetched read or digest reject the store (`false`, prefetcher outcome `skipped`) without altering the read result. It never emits the ordinary `store` audit event. On success it still increments `reuse.stores` and updates the `reuse.entries` count (which may replace an existing record or trigger eviction). When a non-null `source` was supplied and the add succeeds, it calls `onStore(source, agentId)` inside a `try/catch`, with `agentId` taken from `agent.id`; callback errors are ignored. It returns a boolean and swallows its own errors.

### 1.6 Read reuse counters

`GET /api/speculative/stats` → `reuse` contains:

| Counter | Increment point |
|---|---|
| `entries` | Current record count at snapshot time. |
| `lookups` | Each `tryServe` attempt made from `service.handle` for an eligible `read` with a resolvable path. |
| `exactHits` | Exact canonical-argument hit served. |
| `rangeHits` | Projected interval hit served. |
| `misses` | No matching candidate, or candidates existed but none was served. |
| `stores` | Each accepted `ReuseStore.add`, including prefetch `recordResult` calls. |
| `staleDrops` | A candidate removed by path mismatch, fallback digest failure, SHA-256 mismatch, or non-null provider FsVersion mismatch. Skipping a candidate through a non-null identity mismatch does **not** increment this counter, drop the entry, or emit audit. |

Lookup and storage exceptions are contained: lookup falls back to the real tool; post-result caching exceptions are swallowed and the original result is returned. On `agent/disposed`, `ReuseStore.dropAgent(agentId)` directly deletes that agent's entries without incrementing `staleDrops` or any other counter; the `entries` count decreases. The provider FsVersion fast path adds no counters and no stats fields; the shape of `reuse` is unchanged.

Source feedback for read reuse is tracked separately from these store counters (section 6). A prefetched write that adds an entry calls `onStore(source, agentId)`; a real non-speculative exact or range hit on an entry carrying a source calls `onHit(source, agentId)`; a hit inside speculation is served and counted in `reuse`/`exactHits`/`rangeHits` but is not reported to feedback. An ordinary real `read` writes with `source = null`, so its cache write does not increment any feedback source. The `agentId` is the session id of the same real call or prefetched result.

### 1.7 `fsIdentity` lookup and boundaries

`createReuseService` accepts an optional `fsIdentity(agent, filePath, signal)` callback. When the Host provides `ctx.get('fs')`, `index.js` wires it to `fs.resolve(filePath, signal ? { signal } : undefined)` and returns `target?.targetKey` only when that value is a non-empty string; otherwise it returns `null`. Missing service/callback, invalid target keys, and ordinary provider exceptions produce no usable identity (`null`/`undefined`). An exception propagates when the execution signal is aborted. The git-log command cache does not use this callback.

| Lookup condition | Result |
|---|---|
| `sameCanonicalPath` fails | Existing behavior: drop the candidate (`staleDrops`, no separate audit), continue. Identity is not consulted. |
| Entry `identity` is a non-empty string, callback exists, first need for `requested` in this lookup | Call `providerIdentity(exec, requested)` once and cache its non-empty string or `null` in the call-local `identities` `Map`. |
| Cached current identity is non-null and equals `entry.identity` | Continue to the existing provider-version/SHA-256 verification and argument/projection checks. Identity equality alone never serves a hit. |
| Cached current identity is non-null and differs from `entry.identity` | `continue` to the next candidate. No `store.drop`, no `staleDrops`, no audit, and no `hit`/`store`. This candidate is not counted as stale; ordinary lookup/miss accounting still applies if no candidate is served. |
| Current identity is unavailable (`null`; callback missing, invalid result, or ordinary error) | Fall back to the original lexical path check and provider-version/SHA-256 verification. Do not skip merely because identity is unavailable. |
| Entry has no `identity` or `identity` is not a non-empty string | Skip the identity guard and run the original checks. |
| `providerIdentity` throws while the execution signal is aborted | Propagate out of lookup as with other provider callbacks; `handle` passes through to `next()`. If the signal is not aborted, the callback error is mapped to `null` and follows the fallback row. |

State and limits:

- `identities` is call-local and bounded to at most one lookup per distinct requested path; `providerVersions` and `digests` remain keyed separately by `canonicalPath`.
- `remember` stores a provider target-key string or `null` as `identity`. It does not make identity a lookup key, persistence field, authentication credential, or content digest.
- On Windows, `pathKey` lowercases and may map `A.txt` and `a.txt` to one lookup bucket in a per-directory case-sensitive directory. When a candidate was stored with a non-empty identity and the requested path's provider identity is a different non-null string, the skip prevents that entry from being verified or served for the other file. When identity is unavailable, the existing checks still apply.
- Symlink aliases are not unified by normalized path matching. Identity skipping is conditional on a stored nonempty identity and usable provider result; it is not a general realpath policy, authorization check, or proof that file bytes are unchanged. `sameCanonicalPath`, provider-first `fsVersion`, SHA-256 fallback, store guards, and TOCTOU limits above still apply.
- `identity` exists only in the in-memory read entry. It is not added to stats, audit event fields, draft data, configuration, or HTTP responses; no configuration key or counter is added.

## 2. Whitelisted git-log command cache and prefetch reference

### 2.1 Command grammar

`parseGitLogCommand(command)` accepts a string that trims and splits on ASCII whitespace into at least four tokens. The first two tokens must be exactly `git` and `log`. After that, every token must be one of:

| Accepted token | Constraint |
|---|---|
| `--oneline` | Exactly once. |
| `-<n>` (for example `-20`) | Digits only; `Number(part.slice(1))` must be an integer from 1 through 50. Exactly one limit token in total. |
| `-n <n>` | The two-token pair; value is converted with `Number(...)` and must be an integer from 1 through 50. Exactly one limit in total. |
| `--max-count=<n>` | Same numeric check; exactly one limit in total. |
| `HEAD` | At most once; optional. Must be the literal uppercase `HEAD`. |

Limit tokens, `--oneline`, and `HEAD` may appear in any order after `git log`. Duplicate `--oneline`, duplicate `HEAD`, or more than one limit form returns `null`. Any other token returns `null`, including `--graph`, `-C`, another revision, pipe/redirect/shell fragments, extra paths, or a second command. Matching is case-sensitive, and an empty/non-string command, fewer than four tokens, a missing `--oneline`, or a missing limit returns `null`. Limit `0`, non-integer values, and values above 50 return `null`.

A successful parse returns exactly:

```json
{ "kind": "git.log", "limit": 20, "oneline": true, "key": "git-log:oneline:20" }
```

The key normalizes token order and limit spelling (`-20`, `-n 20`, `--max-count=20`) and ignores whether the optional `HEAD` was written. `description` and any other non-semantic `pwsh` argument fields are not read by the parser. Changing the limit produces a different key and therefore a different cache plan. These parser examples describe the command cache and `planPwshGitLog`; draft `git.log` limit extraction and its prefetch template are separate and documented in section 2.4.

Examples that parse: `git log -20 --oneline`, `git log --oneline -n 20`, `git log --oneline --max-count=5`, `git log --oneline -5 HEAD`, `git log HEAD --oneline -n 5`.
Examples that return `null`: `git log --oneline` (no limit), `git log -20` (no `--oneline`), `git log --oneline --graph -20`, `git log --oneline -0`, `git log --oneline -51`, `git log --oneline -20 -n 10`, `git -C repo log --oneline -20`, `git status --oneline -20`, `git log --oneline -20; rm -rf .`.

### 2.2 Workdir resolution and pwsh plan

`resolveGitWorkdir(workdir, cwd)`:

- returns `null` if `cwd` is not a non-empty string;
- returns `path.normalize(cwd)` when `workdir === undefined`;
- returns `null` when `workdir` is present but not a string;
- resolves an absolute `workdir` with `path.normalize`, or a relative one with `path.resolve(cwd, workdir)`;
- returns the resolved path only if `isInside(cwd, resolved)` is true, otherwise `null`.

`isInside(root, target)` uses `path.relative(root, target)` and accepts only the same directory, a descendant whose relative path does not start with `..` plus a separator, or a non-absolute relative result. In `git-log.js`, planning and `planPwshGitLog` use this lexical check only; the command cache `src/git-reuse.js` adds the realpath gate documented below before trusting a plan for lookup or storage.

`planPwshGitLog(args, cwd)` returns `null` when `args` is null, non-object, or an array; when `args.run_in_background === true`; when `args.sandbox_permissions !== undefined`, `args.justification !== undefined`, or `args.timeoutMs !== undefined`; when `parseGitLogCommand(args.command)` fails; or when `resolveGitWorkdir(args.workdir, cwd)` fails. Otherwise it returns:

```json
{
  "plan": { "kind": "git.log", "limit": 20, "oneline": true, "key": "git-log:oneline:20" },
  "workdir": "<resolved absolute workdir>",
  "key": "git-log:oneline:20|<pathKey(workdir)>"
}
```

`pathKey` normalizes and lowercases on Windows, otherwise normalizes. `run_in_background: false` is not rejected by that check; only the defined semantic-changing fields listed above are excluded. A different `description` does not change the plan or workdir key.

`gitHead(cwd, signal)` invokes `git -C <cwd> rev-parse --verify HEAD` with the local git executable, a 2500 ms timeout, 1 MiB max buffer, `windowsHide`, and an optional abort signal. It trims stdout, accepts only `/^[0-9a-f]{40,64}$/i`, and returns the value lowercased; any error or invalid output returns `null`. The pre-check and post-execution check use this same helper.

### 2.3 Command cache eligibility and hit/stale/store rules

`createGitReuseService.handle(exec, next)` is created and registered on `tools/execute` only when `prefetchEnabled` and `gitPrefetchEnabled` are both true. It receives `maxValueChars` from config. It considers only a call where:

- `exec` is truthy and `exec.name === 'pwsh'`;
- `exec.host === undefined` (local host only);
- `exec.agent?.id` is a non-empty string;
- `exec.definition?.name === 'pwsh'`;
- `workingDirectory` exists and its `ensure` is a function.

The git-log command cache does not receive or call `fsVersion`; its version checks remain git `HEAD` only.

It obtains the session cwd with `workingDirectory.ensure(exec.agent, exec.signal)`. Resolution failure passes through. `planPwshGitLog(exec.arguments, cwd)` must succeed. It then runs `await Promise.all([realpath(cwd), realpath(planned.workdir)])`; any exception, `!isInside(realCwd, realWorkdir)`, or `pathKey(realWorkdir) !== pathKey(planned.workdir)` passes through to `next()` without lookup or storage. This rejects symlink and alternate-spelling aliases; on Windows the comparison is lowercased via `pathKey`, as is `planned.workdir` in the cache key. Only after this gate does it compute `head = await gitHead(planned.workdir, exec.signal)`; any exception or falsy result passes through.

The lookup key components are:

| Component | Value |
|---|---|
| Session | `agentId` |
| Tool definition | `definitionFingerprint(definition)` over `name`, `description`, `parameters ?? null`, `output?.schema ?? null`, `host ?? null` |
| Plan and workdir | `planned.key` is `git-log:oneline:<n>|<pathKey(resolved workdir)>`; it is both the candidate `requestedPath` and the canonical arguments key. The resolved workdir is also stored as `canonicalPath`. |
| Version | git `HEAD` (`40–64` lowercase hex) |
| Audit target | `sha256Text(planned.workdir).slice(0, 12)` |

The service asks `store.candidates('pwsh.gitlog', planned.key, schemaId, agentId)`. For each returned candidate in recency order:

- if `entry.version === head` and `entry.argsCanonical === planned.key`, call `store.hit(entry.id, 'exact')` (`exactHits += 1`), emit `{ event: 'command-hit', plan: planned.plan.key, target }`, and return `{ isError: false, value: entry.value }` without calling `next()`; when `speculation.getStore()` is falsy, the service also calls `onHit('git', agentId)` inside a `try/catch`, while a speculative command hit does not report feedback;
- otherwise call `store.drop(entry.id)` (`staleDrops += 1` when the entry existed), emit `{ event: 'command-stale', plan: planned.plan.key, target }`, and continue the lookup. In practice a changed `HEAD` is the version mismatch that takes this path.

Lookup and hit-return errors are caught, never change the outcome of the real call, and fall through to `next()`. After `next()` returns, caching is attempted only when all of these hold:

| Condition | Accepted |
|---|---|
| Outer result | Object with `isError === false`; `concludesTurn !== true`; `additionalContexts` absent or length 0 |
| Value | Object with `kind === 'foreground'`, `exitCode === 0`, `timedOut !== true`, `aborted !== true` |
| Size | `Buffer.byteLength(JSON.stringify(value), 'utf8') <= maxValueChars`; JSON stringify or byte-check failure is not cacheable |
| HEAD recheck | `after = await gitHead(planned.workdir, exec.signal)` succeeds and `after === head` |

The record added to the store is:

```json
{
  "tool": "pwsh.gitlog",
  "agentId": "<session>",
  "requestedPath": "git-log:oneline:20|<normalized workdir key>",
  "schemaId": "<pwsh definition fingerprint>",
  "argsCanonical": "git-log:oneline:20|<normalized workdir key>",
  "canonicalPath": "<resolved workdir>",
  "version": "<HEAD sha>",
  "value": { "kind": "foreground", "exitCode": 0, "stdout": {}, "stderr": {} }
}
```

The example shows only identifying fields; the actual `value` is the whole structured tool result value, which may include `cwd`, `signal`, `timeoutMs`, stdout/stderr, and truncation fields. `ReuseStore.add` first attempts `structuredClone(value)` and deep-freezes the clone (keeping the original if cloning throws), replaces an entry with the same tool/session/requestedPath/schemaId/argsCanonical, increments `stores`, and evicts the oldest entry above `maxCommandEntries`. After a successful add the service emits `{ event: 'command-store', plan: planned.plan.key, target }` and calls `onStore('git', agentId)` inside a `try/catch`. Any population or feedback-callback error is swallowed. The original result of `next()` is always returned.

`gitService.stats()` returns the command store's `entries`, `lookups`, `exactHits`, `rangeHits`, `misses`, `stores`, `staleDrops`. The git wrapper does not call `noteLookup`, `noteMiss`, or range `hit`; therefore `lookups`, `rangeHits`, and `misses` stay at their initial zero for this store while `entries`, `exactHits`, `stores`, and `staleDrops` track the cache. TTL expiry during `candidates` removes entries without incrementing `staleDrops`. A HEAD mismatch removes the candidate on lookup and increments `staleDrops`. Agent disposal calls `dropAgent` on both stores and removes entries without incrementing `staleDrops`. The wrapper, store, and handler do not exist unless both `prefetchEnabled` and `gitPrefetchEnabled` are true.

### 2.4 Git draft prefetch eligibility and execution

`createGitPrefetcher` is created only when `prefetchEnabled` and `gitPrefetchEnabled` are both true. Its constructor receives `tools`, `getAgent`, `workingDirectory`, `audit`, `timeoutMs` (from `prefetchTimeoutMs`), `now`, and `gitHeadFn` (defaults to `gitHead`). Internally it has `active: Map<sessionId, { controller }>`, a sequence number for call ids, and counters `scheduled`, `ok`, `failed`, `skipped`, `cancelled`, `stale`, `error`. It does not parse draft text: section 4.2 documents `gitLimitFromText(input)` and the numeric `arguments.limit` already present on the derived `git.log` candidate. `schedule` consumes only that candidate argument, accepting an integer 1–50 or falling back to 20.

`schedule(snapshot, candidates)`:

1. Requires non-empty string `snapshot.sessionId`. Otherwise returns without changing counters.
2. Calls `cancel(sessionId)` first. If an active job exists for that session, it is deleted from `active` and its controller is aborted.
3. Finds the first candidate with `candidate?.capability === 'git.log'`. If none exists, returns.
4. For that found target, computes `requestedLimit = (Number.isInteger(target.arguments?.limit) && target.arguments.limit >= 1 && target.arguments.limit <= 50) ? target.arguments.limit : 20`. A missing, `undefined`, non-integer, string, or out-of-range value falls back to 20.
5. Gets `agent = getAgent(sessionId)`. If `agent`, `tools`, or `workingDirectory` is absent, returns without scheduling.
6. Creates an `AbortController`; stores `{ controller }` under `sessionId`; increments `scheduled`; builds `AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)])`; registers a one-shot `abort` listener that deletes the active entry if it is still this controller; starts `run(sessionId, agent, signal, controller, requestedLimit)` without awaiting. The listener removes the entry immediately on manual cancellation or composite timeout, even if `run` has not unwound. No audit event is emitted at scheduling time.
7. `run` catches its own outer error only to remove the active entry if it is still current.

`run(sessionId, agent, signal, controller, limit)` builds the tool call from this fixed template, with `limit` bound to the job's validated integer:

```js
const args = {
  description: 'Show recent git commits',
  command: `git log -${limit} --oneline`,
};
const call = {
  type: 'tool-call',
  id: `spec_git_${sequence}_${Date.now()}`,
  name: 'pwsh',
  arguments: JSON.stringify(args),
};
```

The decoded arguments have exactly `description: 'Show recent git commits'` and `command` from `git log -${limit} --oneline`. The template always includes `--oneline` and one limit; `limit` is an integer 1–50 or the fallback 20 and is never draft text. For example, `limit = 20` produces `git log -20 --oneline`, and `limit = 5` produces `git log -5 --oneline`. `run` first obtains `cwd = await workingDirectory.ensure(agent, signal)` (a failure sets cwd `null`). If the composite signal is aborted, it reports `cancelled` with elapsed `ms` and no target and finishes. If cwd is not a non-empty string, it reports `skipped` with `reason: 'no-cwd'` and finishes.

It then reads `head = await gitHeadFn(cwd, signal)`. An abort reported after that call becomes `cancelled` with `target` (12-hex SHA-256 of cwd) and `ms`. A falsy head reports `skipped` with `reason: 'not-a-git-worktree'` and `target`. It requires `tools.get('pwsh', agent)` to exist with `name === 'pwsh'`; otherwise it reports `skipped` with `reason: 'no-pwsh-tool'` and `target`. It computes `allowedPlan = planPwshGitLog(args, cwd)` for the template-built arguments; failure reports `skipped` with `reason: 'plan-rejected'` and `target`. The job's plan key is then the dynamic `git-log:oneline:${limit}` (20 for a default job, 5 for a limit-5 job).

Execution is wrapped as:

```js
speculation.run(
  {
    agentId: agent.id,
    allows: (exec) =>
      exec.name === 'pwsh' &&
      planPwshGitLog(exec.arguments, cwd)?.plan.key === allowedPlan.plan.key,
  },
  () => tools.execute({ calls: [call], signal, agent }),
);
```

There is no `log`, `toolStep`, or `maxParallelToolCalls` option on this git `tools.execute` call. The `allows` closure uses the same `cwd` captured for the job and compares the parsed plan key with the job's `allowedPlan.plan.key`, namely `git-log:oneline:${limit}` (`git-log:oneline:20` for a default job or `git-log:oneline:5` for a limit-5 job). This is not a hard-coded 20: the expected key follows the job's validated limit. `planPwshGitLog` still applies argument rejection, the whitelist, and lexical workdir containment. A `read` call or any other tool is not allowed in this scope. A model call with a different limit parses to a different plan key and therefore does not hit the prefetched entry in the command cache; the prefetch scope's `allows` admits only the job's key.

Outcome reporting after `tools.execute`:

- throw with composite signal aborted → `cancelled` (reason is the error name or `'error'`, with target and `ms`);
- throw without abort → `error` (same fields);
- normal return with `controller.signal.aborted || signal.aborted` → `stale` (target and `ms`); result ignored. This covers manual replacement/cancellation and a composite timeout observed on a normal return;
- normal return, not manually aborted → `ok` when `batch.results[0].result?.isError === false`, else `failed` (target and `ms`).

Every outcome passed through `report` increments the same-named counter if it exists and calls `audit`. The `index.js` audit wrapper adds `source: 'git'`. The finish step removes the active entry only when its controller is still the current controller; the abort listener already removed it on any composite-signal abort (manual cancellation or timeout). A late run may still report `cancelled`/`stale` after that removal. `stats()` returns a fresh copy `{ scheduled, ok, failed, skipped, cancelled, stale, error, active }`.

### 2.5 Allow-list totality

The two executable speculative paths are:

| Source | Scope `allows` | `tools.execute` options |
|---|---|---|
| Draft/sequence/stream file prefetch | Default: `exec.name === 'read'` | `{ calls, signal, maxParallelToolCalls: 1, agent }`; no `log`/`toolStep` |
| Git draft prefetch | `exec.name === 'pwsh'` and `planPwshGitLog(exec.arguments, cwd)?.plan.key === allowedPlan.plan.key` (the job's dynamic `git-log:oneline:<limit>`) | `{ calls, signal, agent }`; no `log`/`toolStep` |

When the guard sees no `allows` function it falls back to `exec.name === 'read'`. Allowed calls still go through `next()`; an `ask` result is converted to a denial. Nothing in either scope can request approval. The git command cache wrapper is separate: it is registered only when both `prefetchEnabled` and `gitPrefetchEnabled` are true, and real local `pwsh` calls reach it on the ordinary `tools/execute` path, where its own whitelist/both-gates/realpath/HEAD/size/foreground checks decide whether to serve or store.

## 3. Draft wire reference

### 3.1 Client draft snapshot rules

| Rule | Value |
|---|---|
| Route | `POST /api/speculative/draft` only for the draft probe |
| Fetch mode | `credentials: 'same-origin'`, JSON content type |
| Debounce for eligible plain draft | 350 ms after the effect's last state change; timer cleared if state changes sooner |
| Eligible | `phase === 'plain'` and `draft.trim().length >= 4` |
| Text sent | Raw draft `slice(0, 8192)` when eligible; otherwise empty string |
| Phase sent | `'plain'` when Host input phase is exactly `'plain'`; otherwise `'busy'` |
| Revision sent | `state.draftRev` when it is an integer; otherwise `0` |
| Instance id | Random base-36 string plus base-36 timestamp, created once when the module factory runs for the loaded page instance |
| Instance started at | `const instanceStartedAt = Date.now()` captured once alongside `instanceId` when the module factory runs; the non-negative numeric value is included in every draft payload |
| Clear behavior | Ineligible or non-plain state uses a 0 ms timeout and sends `text: ''` |
| Dedupe | The JSON payload signature is compared with the last signature sent; identical signatures schedule nothing. The ref is updated when the timer fires. A non-OK response or fetch rejection clears the ref only if it still equals that request's signature. |
| Cleanup | Each effect creates an `AbortController`; cleanup clears its timer and aborts its pending fetch. A superseded response/failure cannot clear a newer signature. |

The draft probe does not read cursor position or input-method composition state; only `draft`, `draftRev`, and `phase` are selected from `InputState`. The separate status indicator and Plugins dashboard tab are documented in section 10.

### 3.2 Request normalization and responses

Body must be a non-null, non-array object after JSON parsing; otherwise HTTP 400 with JSON `{ "ok": false, "error": "bad-request" }`. Responses use `content-type: application/json; charset=utf-8` and `cache-control: no-store`.

`DraftStore.update(body)` normalizes and validates:

| Field | Rule |
|---|---|
| `sessionId` | Non-empty string, length ≤ 128. Otherwise update returns `bad-session`; route returns HTTP 200 `{ "ok": false, "reason": "bad-session" }`. |
| `instanceId` | String truncated to 64 characters; non-string becomes `''`. |
| `instanceStartedAt` | A finite `number` with value `>= 0` is stored as `Math.floor(value)`; every other value (missing, `null`, string, `NaN`, `Infinity`, or negative) becomes `null`. Stored on the draft record; not echoed in HTTP responses or audit. |
| `revision` | Non-negative integer as given; anything else becomes `0`. |
| `phase` | `'plain'` only for exact `'plain'`, otherwise `'busy'`. |
| `text` | String as given; non-string becomes `''`. Stored text is raw text truncated to `maxDraftChars` in plain phase, and forced to `''` in busy phase. |
| `charCount` | `rawText.length` before truncation, used only in the draft audit event. |

Revision/idempotency rules:

- These checks run in order: same-instance lower revision, cross-instance older start time, same-instance idempotent repeat, then replacement.

| Condition (evaluated in order) | DraftStore result | HTTP route status and body | Record effect |
|---|---|---|---|
| `previous` exists, same `instanceId`, incoming `revision < previous.revision` | `{ accepted: false, reason: 'stale-revision' }` | `200 { "ok": false, "reason": "stale-revision" }` | Existing record untouched. |
| `previous` exists, different `instanceId`, incoming normalized `instanceStartedAt` is a number, `previous.instanceStartedAt` is a number, and incoming `<` previous | `{ accepted: false, reason: 'stale-instance' }` | `200 { "ok": false, "reason": "stale-instance" }` | Existing record untouched; no mutation, audit, or snapshot callback. |
| `previous` exists, same `instanceId`, same `revision`, same normalized `phase`, same stored `text` | `{ accepted: true, unchanged: true, snapshot: previous }` | Normal accepted/unchanged response from the stored snapshot | Existing record and its stored timestamp untouched; no recomputation, audit, or callback. Timestamp equality is not part of this check. |
| Otherwise (including a different instance with equal/later timestamp or either timestamp missing/`null`) | `{ accepted: true, unchanged: false, snapshot: record }` | Normal accepted response for the new snapshot | A new record replaces the session entry, is moved to newest, and evicts the oldest session while over `maxDraftSessions`. |

The cross-instance check applies only when both timestamps are numbers and the incoming value is strictly earlier. Equal timestamps permit replacement, a later timestamp may replace the previous instance even when its revision is 0, and a missing/`null` timestamp on either side preserves the prior behavior that a different instance may replace. The same-instance revision and unchanged rules are unchanged; a timestamp value does not override `stale-revision` for the same instance. Each normalized new record includes `instanceStartedAt` in `{ sessionId, instanceId, instanceStartedAt, revision, phase, text, charCount, candidates, graph, updatedAt }`.

New records start with `candidates: []`, `graph: null`. For a changed snapshot only, the ingress recomputes candidates and graph (and may audit/call `onSnapshot`). On an `unchanged` repeat it returns the stored snapshot's existing candidates and graph; it does not recompute candidate derivation, rebuild graph, audit, or call `onSnapshot`.

Rejected `stale-revision` and `stale-instance` responses both have status 200 and the same `{ "ok": false, "reason": "…" }` shape. An accepted response contains `ok`, `accepted`, `unchanged`, `revision`, `phase`, candidates, and graph; it does not return `instanceStartedAt`. The timestamp is held only in the in-memory draft record and is not an authentication signal.

Accepted response shape:

```json
{
  "ok": true,
  "accepted": true,
  "unchanged": false,
  "revision": 7,
  "phase": "plain",
  "graph": {
    "branches": [{ "id": "git", "probability": 0.65, "tasks": ["t2", "t1"] }],
    "tasks": [{
      "id": "t1",
      "capability": "workspace.resolve",
      "probability": 0.825,
      "branches": ["project", "git"],
      "dependencies": []
    }, {
      "id": "t2",
      "capability": "git.log",
      "probability": 0.65,
      "branches": ["git"],
      "dependencies": ["t1"]
    }]
  },
  "candidates": [
    { "id": "git.log", "capability": "git.log", "title": "读取 Git 历史", "confidence": 0.65 }
  ]
}
```

The example is illustrative; exact branch/task ordering follows candidate confidence and insertion order. In the real response, `graph` is `null` when graph building is disabled, phase is not plain, or there are no candidates. `summarizeGraph` maps every stored task id (in stored order) to an opaque `t1`, `t2`, … id, and remaps each branch's `tasks` and each task's `dependencies` through the same map. Task summaries contain only opaque `id`, `capability`, `probability`, `branches`, and opaque `dependencies`; stored `title`, `arguments`, and `status` are omitted. Candidate summaries omit `arguments` and `source`; their `title` is the fixed candidate label. Adaptive feedback never rewrites these candidate `confidence` values; weighted selection happens only inside prefetch scheduling (section 6.4). The response therefore never contains internal `capability|canonicalArgs` ids, canonical arguments, draft query text, or raw file paths. Stored records retain the full candidate objects and the full internal graph.

## 4. Candidate derivation reference

### 4.1 Signals

`intentSignals(text)` trims the input and evaluates case-insensitive patterns:

| Flag | Pattern matches |
|---|---|
| `project` | 项目, 仓库, 工程, 代码库, `repo`, `repository` |
| `git` | 提交, 历史, `commit`, `git log` (optional whitespace), `revision` |
| `recent` | 最近, 近期, `recent`, `latest` |
| `review` | 检查, 分析, 审查, 看看, 问题, `review`, `check`, `bug` |
| `search` | 搜索, 查找, `grep`, `find` (word boundary after `find`) |
| `tests` | 测试, `test`/`tests`, `spec` — computed by `intentSignals` but not used by any 0.7.0-dev candidate rule |

A path scanner recognizes Windows drive paths beginning `[A-Za-z]:\`, Unix-style absolute paths with at least one directory segment before a filename with an extension, and relative paths ending in a recognized extension (`js`, `mjs`, `cjs`, `ts`, `tsx`, `jsx`, `json`, `md`, `py`, `go`, `rs`, `java`, `kt`, `kts`, `toml`, `yml`, `yaml`, `txt`, `sh`, `ps1`, `css`, `html`, `vue`, `svelte`). Matches are deduplicated and at most two paths are used per draft.

### 4.2 Rule candidates

`deriveCandidates(text)` returns `[]` when trimmed input is shorter than 4 characters. Otherwise, in order:

1. If `project` or `git`: add `workspace.resolve` with `{}` and confidence `0.5`.
2. If `project`: add `files.list` with `{ path: '.' }` and confidence `0.5`.
3. If `git`: add `git.log` with `{ limit: gitLimitFromText(input) }` and confidence `0.65` when `recent` is true, else `0.55`.
4. For each detected path (up to two): add `file.read` with `{ path }` and confidence `0.7`.
5. If `search` is true and no path was detected and `git` is false: add `files.search` with `{ query: input.slice(0, 80) }` and confidence `0.4`.

Every candidate in this list carries `source: 'rule'`. The list is deduplicated by `id` plus serialized arguments, sorted by descending confidence, and sliced to 3. Candidate `id` equals the capability name for every rule; multiple `file.read` candidates are distinguished by their arguments. `deriveCandidates` only produces metadata: the `git.log` arguments `{ limit: <parsed 1..50, default 20> }` are a numeric hint, not command text or an arbitrary task. The dedicated prefetcher reads that bounded integer and issues only the fixed template from section 2.4. All other candidate rules and confidences are unchanged.

#### 4.2.1 `gitLimitFromText(input)` bound extraction

`gitLimitFromText` is an internal, non-exported helper called by `deriveCandidates` after `intentSignals` has produced the trimmed input string. It holds `GIT_LIMIT_PATTERNS` as three fixed, case-insensitive regular expressions, tried in this order:

```regex
(?:最近|近期|recent|latest|last)\s*(\d{1,2})\s*(?:条|次|个)?\s*(?:提交|commits?|revisions?)
(?:前|first|top|last)\s*(\d{1,2})\s*(?:条|个)?\s*(?:提交|commits?)
\bgit\s+log\b[^\r\n]*?(?:-n\s*|-)(\d{1,2})\b
```

For each pattern, `pattern.exec(input)` is called once. If it matches, `value = Number(match[1])`; the value is returned only when `Number.isInteger(value) && value >= 1 && value <= 50`. A pattern that does not match or captures an out-of-range value does not stop extraction; the next pattern is tried, and the helper returns `20` after the loop if no valid value was found. The third pattern recognizes `git log` followed on the same line by `-n <n>` or `-<n>` (its `[^\r\n]*?` tail cannot cross a line break), not `--max-count=<n>`. No draft substring is passed to a shell or command planner.

Examples:

| Draft text | Extracted `arguments.limit` | Reason |
|---|---:|---|
| `最近 5 条提交有什么问题` | 5 | First pattern captures 5. |
| `last 10 commits` | 10 | First pattern captures 10. |
| `git log -n 7` | 7 | Third pattern captures 7. |
| `最近的提交` | 20 | No numeric match. |
| `最近 99 条提交` | 20 | Captured 99 is above 50. |
| `git log -0` | 20 | Captured 0 is below 1. |

### 4.3 Historical candidates

`history.recent(sessionId, historyLimit)` returns the newest files first, up to the requested limit. `deriveHistoryCandidates(text, paths)` then requires:

- trimmed text length ≥ 4;
- at least one supplied path;
- no path detected by the explicit-path scanner;
- either a follow-up cue or both `project` and `review` cues.

The follow-up pattern is 继续, 接着, 下一步, 然后, 再看, 再检查, 刚才, 之前, 同样, 还是, or 又来. When accepted, it emits up to two `file.read` candidates in supplied order with `title: '读取最近文件'`, confidence `0.55`, and `source: 'history'`. Because both the history call limit and this function's slice cap apply, no more than `min(historyLimit, 2)` recent files are proposed.

`mergeCandidates(base, extra, maxCandidates)` deduplicates by `id` plus JSON-stringified arguments, sorts by descending confidence with stable order, and slices to `maxCandidates`. `maxCandidates` may be set above 3; rule-only drafts remain capped at 3 by `deriveCandidates`, while merged rule-plus-history drafts can contain up to their combined count under the overall cap.

## 5. Intent-graph reference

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

If any task has capability `workspace.resolve`, every `files.list` and `git.log` task receives `dependencies: [workspaceTaskId]`. No other dependencies are synthesized. `summarizeGraph` then maps each stored task id, in stored order, to `t1`, `t2`, …; branch `tasks` and task `dependencies` are remapped to the same opaque ids. The response contains only those opaque ids, branch ids/probabilities, and task `capability`, `probability`, `branches`, `dependencies`; it never contains internal `capability|canonicalArgs` ids, task arguments, draft queries, or raw paths.

The graph is descriptive only. Neither `status: 'planned'` nor any branch/task is consumed by an executor. `file.read` candidates can enter file prefetch; a `git.log` candidate separately triggers the template-built git prefetch with its validated numeric limit. `workspace.resolve`, `files.list`, and `files.search` never execute.

## 6. Adaptive feedback reference

### 6.1 `FeedbackStore` state, bounds, and methods

`src/feedback.js` exports `FeedbackStore`. Its constructor accepts `{ maxSources = 32, maxSessions = 64 } = {}`. `index.js` constructs one store with the defaults per Host `apply`; neither bound is a `readConfig` key. The feedback session bound is independent of `maxDraftSessions`. State is a private Map `sessionId` → Map `source` → `{ stored, hits }`, with both counters initialized to `0`. The in-memory outer Map is keyed by a real session id or the compatibility key `'*'`; it holds no files, paths, draft text, payloads, timestamps, or user ids, and its keys are never emitted by stats or audit. The learned threshold is computed on demand from one session's summed counters and stores no separate field.

`sessionKey(sessionId)` returns `sessionId` only when it is a non-empty string. A missing, `undefined`, `null`, empty-string, or non-string value maps to the global compatibility bucket `'*'`. A literal `'*'` uses the same bucket. Production wiring always passes the non-empty `agentId`; the fallback exists for tests and legacy callers.

| Method | Behavior |
|---|---|
| `noteStore(source, sessionId)` | Admits or resolves that session's source bucket and increments `stored` by 1. Returns `undefined`. |
| `noteHit(source, sessionId)` | Admits or resolves that session's source bucket and increments `hits` by 1. Returns `undefined`. |
| `score(source, sessionId)` | Reads that session's source bucket. Returns `0.5` when no entry exists; otherwise returns `(hits + 1) / (stored + 2)`. This lookup never creates a session or source entry. |
| `weight(source, sessionId)` | Returns `0.5 + score(source, sessionId)`, therefore exactly `1.0` when no entry exists. This lookup never creates a session or source entry. |
| `threshold(sessionId)` | Resolves the session bucket, sums `stored` and `hits` across every source entry in it (including `git`), computes `precision = (hits + 1) / (stored + 2)`, and returns `round3(clamp(0.35 + (0.5 - precision) * 0.3, 0.2, 0.5))`. Returns `0.35` for a missing or deleted bucket. This lookup never creates or evicts state. |
| `delete(sessionId)` | Deletes the whole session bucket, including every source in it and its derived threshold state. A missing, empty, or non-string `sessionId` resolves to `'*'`; deleting a missing bucket is a no-op, so deletion is idempotent. |
| `stats()` | Aggregates across all active session buckets: sums `stored` and `hits` for each source, recomputes `score` and `weight` from those totals, and returns the aggregate object. It never emits a session key. |

Entry admission in `noteStore` and `noteHit` enforces both bounds:

- A source must be a string with length at least 1 and at most 64. Non-string, empty, or over-64-character values are ignored before any session is created.
- Resolve the session key. If that session does not exist and the outer Map is already at `maxSessions` (default 64), delete its oldest key in Map insertion order (`keys().next().value`), then insert a new empty session Map. Access to an existing session neither moves it in insertion order nor evicts another session.
- In an existing session, an already-tracked source keeps accumulating even when the session is at `maxSources`. A new source is admitted only while `session.size < maxSources` (default 32); once full, new source strings are ignored for that session. Evicting or deleting a session discards all of its source counters; if the same id appears later, it starts empty.
- `score`, `weight`, `threshold`, and `stats` are read-only and never add or evict a session or source.

The arithmetic is unchanged:

```text
score(source, sessionId)  = (hits + 1) / (stored + 2)     # in that session
weight(source, sessionId) = 0.5 + score(source, sessionId)
precision(sessionId)      = (SUM(hits) + 1) / (SUM(stored) + 2)   # all sources in the session
threshold(sessionId)      = round3(clamp(0.35 + (0.5 - precision(sessionId)) * 0.3, 0.2, 0.5))
```

With no data for that session's source, the prior `score` is `0.5` and the neutral `weight` is `1.0`. A source's weight rises with hits relative to stores and falls toward `0.5` when stores accumulate without hits. For example, `stored = 2, hits = 2` in one session gives `score = 3/4 = 0.75` and `weight = 1.25`; `stored = 2, hits = 0` gives `score = 1/4 = 0.25` and `weight = 0.75`. The nominal practical range is about `0.5–1.5`: when hits are a large fraction of stores, weight trends upward toward `1.5`. However, `stored` and `hits` are independent monotonic counters, and one stored cache entry can produce multiple real hits. There is no clamp in `weight`, so repeated hits can push a source above `1.5`. Scheduling uses the unrounded values returned by `score` and `weight`; `stats()` rounds only its displayed score and weight.

The threshold is a session-level value, separate from per-source weights. `precision` is computed from the sums over all entries in one session bucket, including `git` stores/hits, so one source's outcomes also influence the cutoff applied to another source's candidates in that session. `round3(x)` is `Math.round(x * 1000) / 1000`; the inner clamp limits the raw value to `[0.2, 0.5]` before rounding. With no entries, `SUM(hits) = 0` and `SUM(stored) = 0`, so `precision = 0.5` and `threshold = 0.35`. Using only `rule` in one session, the test fixture shows 4 stores and 0 hits → `precision = 1/6 = 0.166666…` → raw threshold `0.35 + (1/3) * 0.3 = 0.45`; 4 hits → `precision = 5/6 = 0.833333…` → `0.25`; a fifth hit → `precision = 6/6 = 1` → `0.2`. Repeated stores without hits drive smoothed precision toward `0` and raise the cutoff toward `0.5` (tighter); sustained hits drive precision toward `1` and lower it toward `0.2` (looser). The smoothing keeps small samples near the no-data value, and the output is clamped to `0.2–0.5` and rounded to three decimals. This is a heuristic learned admission cutoff, not a validated probability, a guaranteed optimal policy, or an online-learning guarantee. Session eviction at `maxSessions`, `delete(sessionId)`, and `agent/disposed` remove the bucket, so a later `threshold` lookup for that id uses the empty-session formula and returns `0.35`.

### 6.2 Source and session attribution

Production wiring emits only these five source labels. Each callback carries the session id as its second argument, and `index.js` forwards that pair to the feedback store:

| Source | Origin | `stored` increments on | `hits` increments on |
|---|---|---|---|
| `rule` | Every candidate from `deriveCandidates` in `src/intent-rules.js` carries `source: "rule"` | Successful prefetched write whose draft candidate source is `rule`, under the prefetching agent's session | Non-speculative real exact/range hit on a cached read entry carrying `rule` in that same session |
| `history` | `deriveHistoryCandidates` in `src/intent-rules.js` emits `source: "history"` | Successful prefetched write whose draft candidate source is `history`, under the prefetching agent's session | Non-speculative real exact/range hit on a cached read entry carrying `history` in that same session |
| `sequence` | `index.js` tags the n-gram prediction's synthetic `file.read` candidate with `source: "sequence"` | Successful prefetched write from that candidate, under that agent's session | Non-speculative real exact/range hit on a cached read entry carrying `sequence` in that same session |
| `stream` | `index.js` tags the streamed-call synthetic `file.read` candidate with `source: "stream"` | Successful prefetched write from that candidate, under that agent's session | Non-speculative real exact/range hit on a cached read entry carrying `stream` in that same session |
| `git` | `createGitReuseService` invokes `onHit('git', agentId)` for non-speculative hits and `onStore('git', agentId)` after successful stores | Successful git command-cache `command-store`, under that agent's session | Non-speculative git command-cache `command-hit` in that session |

Read attribution paths are explicit:

- `createReuseService` accepts `onHit(source, sessionId)` and `onStore(source, sessionId)`.
- A non-speculative real exact or range hit on an entry with a source calls `onHit(entry.source, agentId)`.
- Prefetch writes through `recordResult({ agent, ..., source })` derive `agentId = agent?.id` and call `onStore(source, agentId)` after a successful add. A missing or empty id is rejected before caching, so production never uses `'*'` here.
- `createGitReuseService` uses the handler's non-empty `agentId` for both callbacks.
- `index.js` wires `onHit: (source, sessionId) => feedback.noteHit(source, sessionId)` and `onStore: (source, sessionId) => feedback.noteStore(source, sessionId)` for both services.

The candidate `source` tag is internal metadata. Draft candidate summaries and draft records still omit `source` from the HTTP response. `FeedbackStore` itself is not an allow-list for those five names: if called directly with another valid non-empty string up to 64 characters, it tracks that string in the addressed session while capacity remains. No production callback supplies such a label, so only the five listed names appear in a normal stats snapshot.

### 6.3 Recording boundaries and fail-open behavior

| Event | Feedback effect |
|---|---|
| Draft/sequence/stream prefetch result accepted by `recordResult` and written by `remember` | `onStore(source, agentId)` is called after the successful `ReuseStore.add`. `source` comes from the scheduled candidate (`readable[index].target.source ?? null`); `agentId` comes from the original scheduled `agent.id`. `stored += 1` in that agent session's source bucket. Prefetch writes still suppress the ordinary `store` audit event, but increment `reuse.stores` and affect `reuse.entries`. |
| Prefetched result rejected by cache eligibility, size/shape checks, or the after-read-to-post-digest provider/stat guard | No add and no `onStore`; the prefetcher reports `skipped`. |
| Real `read` served an exact or covered-range cache hit | When `!speculation.getStore()` and `entry.source` is truthy, `onHit(entry.source, agentId)` runs after `store.hit` and audit. `hits += 1` in that session's source bucket. |
| Any cache hit inside `speculation.run` | Served and counted in `reuse.exactHits`/`rangeHits` normally, but `onHit` is not called. Speculative prefetch reads do not train feedback. |
| Ordinary real `read` miss or non-speculative real read writing its own result | `remember` is called with `source = null`; the cache may be populated, but there is no prediction source and no `onStore`. A later hit on such an entry also finds no `entry.source` and reports no feedback. |
| Git command-cache `command-hit` | Outside speculation, `onHit('git', agentId)` runs after `store.hit` and audit. Inside speculation, the command can hit but feedback is not called. |
| Git command-cache `command-store` | After a successful add and `command-store` audit, `onStore('git', agentId)` runs. This callback has no speculation guard, so a command store produced by the template-built git prefetcher running inside speculation is counted under `git` in that agent's session. |
| Any successful feedback increment (`noteStore` or `noteHit`) | Changes that session's `stored` or `hits` totals, source score/weight, and cross-source precision; the next `schedule` calls `threshold(sessionId)` and applies the new cutoff. Already active or scheduled jobs are not cancelled or re-filtered retroactively. Feedback and threshold changes emit no audit event. |
| Stale drops, misses, failed prefetches, errors, command stale drops | No feedback increment. |
| `onHit`/`onStore` callback throws | `src/reuse.js` and `src/git-reuse.js` catch the callback error at the call site. The served value or real tool result, cache operation, and audit behavior are unchanged. |

Feedback recording emits no audit event and writes no file. Only the addressed session bucket changes: another session's counters and weights are untouched. One stored prefetched entry can be hit multiple times by later non-speculative real reads in its session, so `hits` can exceed `stored` for that session's source. The unconditional `agent/disposed` listener calls `feedback.delete(agent.id)`; `stats()` then omits that session's contributions. The direct method `delete(sessionId)` has the same effect.

### 6.4 Weighted prefetch scheduling

`index.js` applies feedback only to the three file schedulers. Each `candidateWeight` now receives both the candidate and the scheduling snapshot:

| Prefetcher | `candidateWeight(candidate, snapshot)` | Default source when `candidate.source` is nullish | `minWeightedConfidence` | `maxPerDraft` |
|---|---|---|---|---:|
| Draft file prefetcher (`prefetch`) | `(numeric candidate.confidence or 0) * feedback.weight(candidate.source ?? 'rule', snapshot?.sessionId)` | `rule` | `(snapshot) => feedback.threshold(snapshot?.sessionId)` | `maxPrefetch` (default 2) |
| Sequence file prefetcher (`sequencePrefetch`) | `(numeric candidate.confidence or 0) * feedback.weight(candidate.source ?? 'sequence', snapshot?.sessionId)` | `sequence` | `(snapshot) => feedback.threshold(snapshot?.sessionId)` | `1` |
| Stream file prefetcher (`streamPrefetch`) | `(numeric candidate.confidence or 0) * feedback.weight(candidate.source ?? 'stream', snapshot?.sessionId)` | `stream` | `(snapshot) => feedback.threshold(snapshot?.sessionId)` | `1` |

The threshold is dynamic, not a fixed `0.35` constant and not a configuration key. `createPrefetcher({ minWeightedConfidence })` accepts either a number or a function `(snapshot) => number`; the constructor default remains `0`. On each `schedule(snapshot, candidates)` it first resolves `configuredThreshold` by calling the function with `snapshot` when one is configured, otherwise using the number directly. It then sets `threshold` to `configuredThreshold` only when it is a number and `Number.isFinite(configuredThreshold)` is true; any other value (for example `undefined`, `NaN`, `Infinity`, `-Infinity`, a string, or `null`) becomes `0`. `index.js` passes the function `(snapshot) => feedback.threshold(snapshot?.sessionId)` to all three file prefetchers. `createPrefetcher.schedule(snapshot, candidates)` then runs these stages in order:

1. Require a non-empty string `snapshot.sessionId`; otherwise return before cancelling a job, evaluating weights, or scheduling.
2. Derive `jobKey` from a non-empty `snapshot.jobKey` or `snapshot.sessionId`, then cancel any active job for that key.
3. Resolve `configuredThreshold` and `threshold` as described above. This happens on every `schedule`, so the same prefetcher instance can apply different thresholds for different snapshots/sessions and as counters change between schedules.
4. Keep candidates with `capability === 'file.read'` and a non-empty string `arguments.path`. Non-file candidates cannot be promoted by any weight.
5. Map each survivor to `{ candidate, weight: candidateWeight(candidate, snapshot) }`. A missing or non-numeric confidence yields weighted confidence `0`.
6. Discard items whose weight is strictly less than `threshold` (`weight >= threshold` survives, including equality). A higher threshold raises the bar and excludes more candidates; a lower threshold admits more.
7. Sort survivors by descending weight (`b.weight - a.weight`), then slice to `maxPerDraft` targets.
8. Continue with the existing agent, cwd, lexical containment, realpath, read-definition, speculation-scope, and tool-execution checks. If no weighted target survives the threshold, no job starts and the prefetcher's `scheduled` counter is not incremented.

The snapshot carrying `sessionId` is the draft's own session for draft prefetch, the observed `exec.agent.id` for sequence snapshots, and the streaming `agent.id` for stream snapshots. In production, a weight lookup therefore runs against the scheduling agent's session. `FeedbackStore` still maps a missing, empty, or non-string id passed directly to `score` or `weight` to `'*'`; the prefetcher itself rejects such a snapshot before weighting.

Example (assuming the cited session has no other source counters): in session `s1`, `history` has `stored = 10, hits = 0`, so `score = 1/12 = 0.083333…` and `weight = 0.583333…`; the session's smoothed precision is also `1/12`, so `threshold = round3(0.35 + (0.5 - 1/12) * 0.3) = 0.475`. A history candidate with fixed confidence `0.55` has weighted confidence `0.55 × 0.583333… = 0.320833…`, below `0.475`, and is filtered for `s1`. In session `s2`, the same source has no data, so weight `1.0` and threshold `0.35` apply, and a `0.55` history candidate survives there. A rule candidate with `confidence = 0.6` and no data in its session has weight `1.0`, weighted confidence `0.6`, and survives the `0.35` threshold. If `s1` also has counters for other sources, including `git`, their `stored` and `hits` are added before computing its threshold. Weighting and thresholding change selection and order only: they do not rewrite `candidate.confidence`, stored draft candidates, draft HTTP `candidates[].confidence`, intent-graph probabilities, cached values, cache verification, or real tool results. Sequence predictions still have to pass the static n-gram `sequenceMinCount`/`sequenceMinConfidence` gates before their fixed predicted confidence is weighted and tested against the learned threshold; stream candidates start at fixed `0.75` and are likewise tested against it.

The dedicated git prefetcher does not receive `candidateWeight` or `minWeightedConfidence`. It cancels the prior session job, takes the first `git.log` candidate, reads its integer `arguments.limit` in 1–50 or falls back to 20, and runs the single fixed-template `git log -${limit} --oneline` plan. Neither `feedback.weight('git', sessionId)` nor `feedback.threshold(sessionId)` is consulted for git selection; `git` stores and hits are recorded in the corresponding session bucket, so they contribute to that session's cross-source precision and therefore to the learned threshold later used by its file prefetchers.

### 6.5 Stats aggregation and limits

`GET /api/speculative/stats` always includes an object-valued top-level `feedback`, built from `feedback.stats()`. Since 0.7.0-dev aggregates across active sessions, the shape stays `{ [source]: { stored, hits, score, weight } }`, but `stored` and `hits` are sums over session buckets and the formulas are applied to those sums:

```json
{
  "feedback": {
    "rule": { "stored": 2, "hits": 1, "score": 0.5, "weight": 1 },
    "history": { "stored": 10, "hits": 0, "score": 0.083, "weight": 0.583 }
  }
}
```

The example is illustrative. For instance, if session `s1` has `rule` with `stored = 1, hits = 1` and session `s2` has `rule` with `stored = 1, hits = 0`, then `s1` reads `score = 2/3` and `weight = 1.166666…`, `s2` reads `score = 1/3` and `weight = 0.833333…`, while aggregate stats report `stored = 2, hits = 1, score = 0.5, weight = 1` after three-decimal rounding. An aggregate value can therefore differ from the weight actually used by any one session. Unrounded per-session weights drive scheduling; rounded aggregate values are for observability only.

The object is `{}` until a source's first admitted `noteStore`/`noteHit`. Keys are tracked source strings only; values contain `stored`, `hits`, `score`, and `weight`; `score` and `weight` use `Math.round(value * 1000) / 1000`. There are no paths, raw commands, draft text, file contents, session ids, or user ids. Active sessions that still exist in the Map contribute; evicted sessions and sessions removed by `delete` or `agent/disposed` do not. A session with no matching source contributes nothing, and a lookup for an unknown or deleted session returns the neutral score/weight without creating state.

Each Host `apply` creates a store with fixed code defaults of `maxSessions = 64` and `maxSources = 32` per session. There is no configuration key for either, no change to the 25 configuration keys, no change to the stats/audit field shapes, and the package version remains `0.7.0-dev`. State is in memory only: feedback buckets and derived thresholds reset on Host restart or plugin reload, and neither is written to the audit file. The per-source weights and per-session threshold are smoothed heuristics, not a validated probabilistic model, a guaranteed optimal policy, or an online-learning guarantee. Low sample counts stay near the neutral weight `1.0` and no-data threshold `0.35`; repeated hits raise a source's weight and lower that session's threshold toward `0.2` (looser), while repeated stores without hits lower source weights and raise the threshold toward `0.5` (tighter). The threshold is computed across all sources in the session, including `git`, and is not included in `feedback.stats()` or any stats/audit field. Only draft/sequence/stream file prefetch applies it; git prefetch does not. No performance improvement is promised.

## 7. Prefetch outcome reference

### 7.1 File prefetch

Each `createPrefetcher` instance has independent counters and an independent active-job map. Its default `allows` is `read`. Outcome names map to `report`.

| Outcome | When reported | Additional audit fields (besides `event: 'prefetch'`, `outcome`, `ts`, and optional `source`) |
|---|---|---|---|
| `scheduled` (counter only) | A job is created after target filtering, with tools, `workingDirectory.ensure`, and an agent available | No audit event at schedule time; counter increments. |
| `skipped` | No cwd (`reason: 'no-cwd'`); no read definition (`reason: 'no-read-definition'`); or a successful execution result exists but `recordResult` returns false, including a detected pre-read guard or after-read-to-post-digest provider/stat mismatch | `no-cwd`/`no-read-definition`: reason, no target. Result ineligible or guard-rejected: `target` (hash prefix), `ms`. |
| `filtered` | No target survives lexical cwd containment, or none survives realpath target containment (nonexistent/unreadable targets are skipped); or cwd realpath failed | `reason: 'outside-workspace'`, or `reason: 'realpath-failed'` for cwd realpath |
| `cancelled` | Aborted at cwd check (`reason: 'aborted'`), aborted while awaiting cwd realpath (`reason: 'aborted'`), or `tools.execute` throws while the composite signal is aborted | `reason`; for throw also `ms` |
| `error` | `tools.execute` throws without an aborted signal | `reason` (error name or `'error'`), `ms` |
| `stale` | Normal execution return but the manual controller or composite signal (including timeout) is aborted | `ms` only; result is discarded |
| `failed` | Batch item missing or `item.result.isError !== false` | `target` (hash prefix), `ms` |
| `stored` | `recordResult` returns true | `target` (hash prefix), `ms` |
| `active` (stats only) | Current number of active jobs; an abort listener removes the job from `active` on manual cancellation/replacement or composite timeout | Not an outcome. |

`skipped` and `filtered` are distinct counters. File-prefetch containment is two-stage: normalized lexical `path.resolve`/`path.relative` containment first, then `fs.realpath(cwd)` and `fs.realpath(target)` with the real target required inside the real cwd. Nonexistent/unreadable targets are skipped; an empty survivor set after either stage reports `filtered` (`outside-workspace`), while failure to realpath cwd reports `filtered` (`realpath-failed`). Calls use the surviving normalized lexical path. In a mixed batch, lexical or realpath-rejected targets are omitted; the job reports `filtered` only when no target remains. `cancelled` for session disposal comes from `controller.abort()` on an active job; whether the running path reports `cancelled` or finishes depends on where it observes the aborted signal. On a normal return, a manual abort or composite timeout produces `stale` and discards results. The composite signal's abort listener removes the active entry immediately even before the run unwinds; a replacement job's `finish` is also guarded by controller identity.

Before executing the read calls, each surviving target is probed for a pre-read guard: `versionProbe(agent, absolute, signal)` when configured (a non-empty string is kept; errors become `null`), otherwise a regular-file `fs.stat` returning `{ size, mtimeMs, ctimeMs }` (errors/non-files become `null`). If the controller or composite signal is aborted after probing, the job reports `stale` and stops. The guard values are passed to `recordResult` as `beforeVersion`/`beforeStat` and then to `remember`, so detected changes during the prefetched read or digest produce `skipped` without a cache write.

Per-source differences for file prefetch:

| Source | Prefetcher instance | Job key | Targets per job | Additional audit tag |
|---|---|---|---:|---|
| Draft | `prefetcher` → stats `prefetch` | session id | `maxPrefetch` | none |
| Tool n-gram | `sequencePrefetcher` → stats `sequencePrefetch` | session id (default key) | 1 | `source: 'sequence'` on prefetch events |
| Assistant stream | `streamPrefetcher` → stats `streamPrefetch` | `stream:<sessionId>:<attemptId>:<index>` | 1 | `source: 'stream'` on prefetch events |

All three share `prefetchTimeoutMs`, receive `versionProbe: fsVersion` (when the Host exposes `fs`), `recordResult`, and `audit` from `index.js`. Draft prefetch uses the live snapshot `{ sessionId, instanceId, revision }`. Sequence prefetch uses `{ sessionId, revision: sequenceRevision, instanceId: 'sequence' }`. Stream prefetch uses `{ sessionId, jobKey, revision: streamRevision, instanceId: 'stream' }`. Prefetcher active records store revision and instance for lifecycle, but do not compare them during result recording; cancellation by key and controller identity are the mechanisms that reject old work.

Audit target prefixes for file prefetch are `sha256Text(absolutePath).slice(0, 12)` — 12 hexadecimal characters. Raw target paths, draft text, and file contents are never placed in file-prefetch audit events.

### 7.2 Git-log prefetch

The dedicated `createGitPrefetcher` has counters exposed as `stats.gitPrefetch`: `scheduled`, `ok`, `failed`, `skipped`, `cancelled`, `stale`, `error`, `active`. Its report calls `audit({ event: 'git-prefetch', ... })`; the Host wrapper adds `source: 'git'`. Fields other than `event`, `outcome`, `ts`, and `source` are:

| Outcome | When | Extra fields |
|---|---|---|
| `scheduled` (counter only) | Non-empty session, first `git.log` candidate, and agent/tools/workingDirectory present; prior job for the session cancelled first | No audit event. Increments `scheduled`; `active` increases. A one-shot abort listener removes the active entry on manual cancellation or composite timeout. |
| `skipped` | No cwd string after `workingDirectory.ensure` | `reason: 'no-cwd'` |
| `skipped` | `gitHeadFn(cwd, signal)` returns falsy | `reason: 'not-a-git-worktree'`, `target` (12-hex SHA-256 of cwd) |
| `skipped` | No `pwsh` tool definition with `name === 'pwsh'` | `reason: 'no-pwsh-tool'`, `target` |
| `skipped` | `planPwshGitLog(fixedArgs, cwd)` unexpectedly returns null | `reason: 'plan-rejected'`, `target` |
| `cancelled` | Composite signal aborted after cwd resolution (including timeout or disposal) | `ms`; if target was computed (`cwd` resolved), `target`; no `reason` |
| `error` | `tools.execute` throws without aborted signal | `reason` (error name or `'error'`), `target`, `ms` |
| `stale` | `tools.execute` returned normally but the manual controller or composite signal (including timeout) was aborted | `target`, `ms`; result not accepted |
| `ok` | Normal return and first batch result has `isError === false` | `target`, `ms` |
| `failed` | Normal return and first batch result is missing or `isError !== false` | `target`, `ms` |
| `active` (stats only) | Current number of active git-prefetch jobs | Not an outcome; at most one per session. |

A throw from `tools.execute` reports `cancelled` when the composite signal is aborted, otherwise `error`; in both cases the reason is the thrown error's `name` when available, else `'error'`. Target is computed from the current `cwd`, or from `''` if no cwd was resolved yet; outcomes that provide no target omit the field. Only `scheduled` and one terminal outcome are counted for a started job; scheduling that returns early due to missing session/target/agent/tools/workingDirectory does not increment `scheduled`.

The job limit is resolved before these outcomes are possible: the first `git.log` candidate's `arguments.limit` selects it only when it is an integer 1–50; a missing, non-integer, or out-of-range value silently falls back to 20 and does not cause `skipped` or `plan-rejected`. The template always uses `--oneline` with that one limit. A later model call with a different limit does not hit the prefetched cache entry.

`ms` is elapsed wall time from just before `workingDirectory.ensure` at the start of `run`. The timeout uses `prefetchTimeoutMs` via `AbortSignal.timeout`. A timeout aborts the composite signal, not the manual controller. The abort listener removes the active entry immediately (if the controller is still current), even if `run` has not unwound. A throw while the composite signal is aborted reports `cancelled`; a normal return while either the manual controller or composite signal is aborted reports `stale` (not `ok`). Thus a timeout can end as `cancelled` (throw path), `stale` (normal return path), or `error`/`failed` depending on where execution stops before observing abort. The finish step and abort listener both check controller identity so an old job cannot delete a newer active entry.

## 8. Tool n-gram reference

`ToolNgramPredictor` constructor defaults: `maxSessions = 64`, `maxOrder = 2` clamped to 1–3, fixed `maxEdgesPerSession = 512`, `minCount = 2`, `minConfidence = 0.5`. `index.js` passes `maxSessions: maxDraftSessions`, `maxOrder: ngramOrder`, `minCount: sequenceMinCount`, `minConfidence: sequenceMinConfidence`.

Token forms:

- Successful read (tool name `read`, `isError === false`, non-empty string `value.path`): `{ key: 'read\0' + pathKey(value.path), kind: 'read', name: 'read', path: value.path }`.
- Everything else: `{ key: 'tool\0' + name, kind: 'tool', name }`, with `name` equal to the non-empty `exec.name`, or `'unknown'` when unavailable. A failed read therefore contributes a tool token keyed by the name `read`, without a path and without read kind.

Observation updates contexts built from the tokens preceding the new token, for every order `1..maxOrder` supported by current token history. Counts and totals are per context. Edge pruning removes the single lowest `count` edge (first encountered in nested Map iteration order) until `edgeCount <= 512`. For each pruned edge it subtracts `entry.count` from the matching per-order context total; if the remainder is zero it deletes that total entry, and if the context's next-token map becomes empty it deletes the context table entry. Edge and context-total keys therefore stay synchronized under the 512-edge budget. The new token is then appended and the token tail truncated to `maxOrder`. `index.js` calls `sequence.delete(agent.id)` on disposal.

Prediction iterates order from `min(maxOrder, tokens.length)` down to 1. For each context with a non-empty next-token table and positive total, the highest-count entry is chosen (ties keep the first encountered). It qualifies when `count >= minCount` and `count / total >= minConfidence`; the first qualifying (longest-order) result is returned with confidence rounded to three decimals. If none qualifies, `null` is returned.

The Host's `tools/result` listener only runs for real results outside speculation with a defined, non-null `exec.toolStep`. It ignores predictions that are not read tokens with a string path, and ignores a predicted path identical to the read token just observed. Each accepted prediction schedules one candidate with `{ path: predictedPath }`, confidence from the predictor. The predictor returns counts/confidence only for the current model instance; they are not persisted or exported except aggregate `sessions` and optional n-gram audit entries.

## 9. Streaming argument extraction reference

`filePathFromArguments(raw)`:

1. If `raw` is not a non-empty string, return `null`.
2. Try `JSON.parse(raw)`. If it yields an object with a top-level non-empty string `file_path` (regardless of key order), return that value. This accepts both absolute and relative paths and handles all JSON escapes.
3. On parse failure (expected for partial arguments), first require the raw text to match `/^\s*\{\s*"file_path"\s*:/`: after optional whitespace it must start with `{` and have `"file_path"` as the first top-level key (whitespace allowed around the colon). Text that began with another key or does not begin with `{` returns `null` without scanning. Then call `extractJsonStringField(raw, 'file_path')`.
   - Search for the literal JSON-encoded key `"` + `file_path` + `"`, i.e. `raw.indexOf('"file_path"')`. Only the first occurrence is considered.
   - Skip whitespace, require `:`, skip whitespace, require `"`.
   - Scan for the closing quote, treating backslash as an escape for the following character.
   - When a closing quote is found, parse the quoted slice with `JSON.parse`; return it only if it is a non-empty string. On parse error or end of input without a closing quote, return `null`.

Consequences: a closed empty string is rejected; a path still streaming or ending with an incomplete escape is rejected; whitespace around colon and value is accepted; the partial scanner is not a general JSON parser and is only reached for a top-level `file_path` first key, so it never scans a later property. A complete JSON document with another key before `file_path` is still accepted by step 2 once fully parseable. Only `file_path` is recognized for prefetch; streamed `path` or other argument names are not used.

The stream listener only tries extraction when accumulated `name === 'read'`. It reschedules the same per-call job key when the extracted path changes, which aborts the prior active file prefetch. Hard bounds in `index.js`: `MAX_STREAM_ARGS = 32768` UTF-16 characters per call's accumulated arguments, `MAX_STREAM_CALLS = 64` call slots per attempt, and `MAX_STREAM_ATTEMPTS = 128` buffered attempt keys (inserting a new attempt when full evicts the oldest Map key without cancelling its jobs or removing its already registered job keys). A delta is appended only if `args.length + delta.length <= 32768`; otherwise it is dropped and `overflow` is set, stopping partial extraction for that slot. Existing call slots can still accept later name updates, while new indices beyond 64 are ignored. A `block-end` `tool-call` named `read` with string arguments replaces the slot's arguments when their length is ≤32768 and clears `overflow`; an oversized block sets `overflow` without parsing. A malformed/different block leaves buffered state unchanged. On the `end` of a currently buffered attempt, its job keys are deleted from `streamJobsBySession` (deleting the session Set when empty) and its buffer is deleted; an `abandoned` outcome cancels those jobs first, while other outcomes leave them running to completion. Keys belonging to an attempt whose buffer was evicted at the 128 cap are no longer tracked by that buffer and remain in the registry until `agent/disposed`. Disposal cancels all recorded jobs for the session and removes its registry set and all matching buffers.

## 10. Stats endpoint, Client stats polling, and dashboard

### 10.1 Route and payload

When `connection.fetch.register` exists, `GET /api/speculative/stats` responds with JSON (`content-type: application/json; charset=utf-8`, `cache-control: no-store`). The Host builds:

| Field | Shape |
|---|---|
| `version` | package version string, currently `0.7.0-dev` |
| `features` | Boolean effective config: `draftEnabled`, `prefetchEnabled`, `sequenceEnabled`, `streamPrefetchEnabled`, `gitPrefetchEnabled`, `historyEnabled`, `graphEnabled` |
| `reuse` | Read store `{ entries, lookups, exactHits, rangeHits, misses, stores, staleDrops }` |
| `draft` | `{ sessions }` (0 if draft disabled) |
| `history` | `{ sessions }` |
| `sequence` | `{ sessions }` |
| `feedback` | Object keyed by tracked source label, each value `{ stored, hits, score, weight }` with `score`/`weight` rounded to three decimals; `{}` when no source has been recorded |
| `prefetch` | File draft prefetcher `{ scheduled, stored, skipped, filtered, stale, failed, cancelled, error, active }` or `null` |
| `sequencePrefetch` | Sequence file prefetcher same shape or `null` |
| `streamPrefetch` | Stream file prefetcher same shape or `null` |
| `gitReuse` | Command store `{ entries, lookups, exactHits, rangeHits, misses, stores, staleDrops }` or `null` unless both `prefetchEnabled` and `gitPrefetchEnabled` are true |
| `gitPrefetch` | `{ scheduled, ok, failed, skipped, cancelled, stale, error, active }` or `null` unless both `prefetchEnabled` and `gitPrefetchEnabled` are true |

`prefetch` is `null` when `prefetchEnabled` is false. `sequencePrefetch` additionally requires `sequenceEnabled`; `streamPrefetch` additionally requires `streamPrefetchEnabled`; `gitReuse` and `gitPrefetch` both require `prefetchEnabled && gitPrefetchEnabled`. `feedback` is always a plain object, is not a feature switch, and has the same shape regardless of those gates; production keys are only `rule`, `history`, `sequence`, `stream`, and `git`. Internally `feedback.stats()` sums `stored` and `hits` across all active session buckets and recomputes `score` and `weight`, without exposing a session key. No field contains file paths, raw commands, draft text, stdout/stderr, session identifiers, or per-session thresholds; the learned threshold is internal scheduling state and adds no stats field. Disposal clears the corresponding per-session state, so `draft.sessions`, `history.sessions`, `sequence.sessions`, and cache `entries` decrease; `feedback.delete(agent.id)` also removes that session's feedback bucket, derived threshold state, and contribution to the aggregate. Counters for other active sessions remain.

### 10.2 Shared stats polling hook and status component

`client.js` defines `useStatsPoll()` and uses it in both `SpeculativeStatus` (`dsh-speculative-status`, `order: 101`, slot `conversation.composer.dock`) and `SpeculativeDashboard` (`dsh-speculative-dashboard`, `order: 100`, `label: 'Speculative'`, slot `plugins.tab`). Each mounted component gets its own hook instance.

- The hook holds one `stats` state initialised to `null` and one effect with `disposed`, `timer`, and `controller` closure state. On mount it calls `tick()` immediately: `refresh()` starts and `schedule()` sets the next poll. `schedule()` clears any existing timeout and sets a new one for `STATS_POLL_MS = 5000` ms; when it fires, the handle is cleared and `tick()` runs again. Every timer tick therefore refreshes first and then schedules the next timeout.
- `refresh()` aborts the previous in-flight controller if present, creates a new `AbortController` when available, and calls `fetch('/api/speculative/stats', { credentials: 'same-origin', headers: { accept: 'application/json' }, signal })`. A synchronous fetch throw returns silently. The promise chain maps a null/non-OK response to `undefined`; otherwise it calls `response.json()`. Only a payload that is not `undefined` and arrives from the current, non-disposed controller is passed to `setStats`. `.catch(() => {})` swallows fetch and JSON-parse failures. A failed request, non-2xx response, or malformed JSON therefore leaves the previous `stats` value in place, or `null` before any successful response.
- A `visibilitychange` listener calls `tick()` when `document.visibilityState === 'visible'`: it refreshes immediately and resets the 5000 ms timer.
- Cleanup sets `disposed`, clears the timeout, removes the `visibilitychange` listener, and aborts the current controller; late responses from superseded or disposed requests are ignored.
- Summary formula: `hits = countOf(reuse.exactHits) + countOf(reuse.rangeHits) + countOf(gitReuse.exactHits)`, and `prefetched = countOf(prefetch.stored) + countOf(sequencePrefetch.stored) + countOf(streamPrefetch.stored) + countOf(gitPrefetch.ok)`. `countOf(v)` returns `v` only when it is a finite number greater than 0, else 0. Each bucket defaults to an empty object when missing or `null`.
- `summarizeStats(data)` returns `null` for non-object data or when `hits + prefetched === 0`; otherwise it returns `{ hits, prefetched }`. `SpeculativeStatus` returns `null` without a summary, so a successful snapshot with no positive displayed count hides it.
- When rendered, the status component is a `span` containing exactly `` `Speculative · reuse ${summary.hits} · prefetched ${summary.prefetched}` ``. It has `role: 'status'`, `aria-live: 'polite'`, `aria-atomic: 'true'`, and styles `{ color: 'inherit', opacity: 0.65, fontSize: '12px', lineHeight: 1.4, pointerEvents: 'none', userSelect: 'none', whiteSpace: 'nowrap' }`.
- It does not display rates or performance; counts are cumulative for the current Host process and reset on restart. No other DOM or route interaction is implemented.

### 10.3 Dashboard component

`SpeculativeDashboard` is registered through `ctx.slots.inject('plugins.tab', ...)` with `{ name: 'plugins.tab', id: 'dsh-speculative-dashboard', order: 100, label: 'Speculative' }`. Selecting the `Speculative` tab in the Plugins page renders it. It calls `useStatsPoll()` directly and does not use `summarizeStats`; it holds no state of its own and is read-only and non-interactive. It wires no click handlers, buttons, inputs, links, forms, or routes and never POSTs or writes anything. Stats shape, configuration keys, and feedback attribution are unchanged.

- **Empty state.** While `stats` is `null`, it renders a `section` with `aria-label: 'Speculative acceleration dashboard'` containing the header and a muted `div` with exactly `Waiting for Host statistics…`; the version span is empty.
- **Header.** The header shows `Speculative acceleration` as an `h2`, plus `v{stats.version}` in a muted span only when `stats.version` is a string (otherwise the span is empty).
- **Summary cards.** Four cards, each rendered as a label span and a value span via `numberText`:
  - `Reuse hits` = `countOf(reuse.exactHits) + countOf(reuse.rangeHits) + countOf(objectOf(gitReuse).exactHits)`;
  - `Prefetched results` = `countOf(prefetch.stored) + countOf(sequencePrefetch.stored) + countOf(streamPrefetch.stored) + countOf(gitPrefetch.ok)`;
  - `Stale drops` = `countOf(reuse.staleDrops) + countOf(gitReuse.staleDrops)`;
  - `Active jobs` = `countOf(prefetch.active) + countOf(sequencePrefetch.active) + countOf(streamPrefetch.active) + countOf(gitPrefetch.active)`.
- **Reuse caches table.** `tableBlock('Reuse caches', ...)` with columns `Cache`, `Entries`, `Lookups`, `Exact hits`, `Range hits`, `Misses`, `Stores`, `Stale drops`. The `read` row always renders from `stats.reuse`; a `git-log` row is appended only when `stats.gitReuse` is a non-null object. Every numeric cell is passed through `countOf`.
- **Prefetch jobs table.** `tableBlock('Prefetch jobs', ...)` with columns `Source`, `Scheduled`, `Stored / ok`, `Skipped`, `Filtered`, `Stale`, `Failed`, `Cancelled`, `Error`, `Active`. Rows `Draft file`, `Sequence`, and `Stream` are read from `stats.prefetch`, `stats.sequencePrefetch`, and `stats.streamPrefetch` and are always present (`null` or missing buckets render as zeros). A `Git log` row from `stats.gitPrefetch` is appended only when `stats.gitPrefetch` is a non-null object. For `Git log`, the `Stored / ok` cell reads `countOf(ok)`; for the three file sources it reads `countOf(stored)`. The other cells read `scheduled`, `skipped`, `filtered`, `stale`, `failed`, `cancelled`, `error`, and `active`, each through `countOf`.
- **Adaptive feedback table.** `tableBlock('Adaptive feedback', ...)` with columns `Source`, `Stored`, `Hits`, `Score`, `Weight`. Rows come from `Object.entries(objectOf(stats.feedback))` sorted by source label with `localeCompare`; each row is `[source, countOf(stored), countOf(hits), numberText(score), numberText(weight)]`. When there are no entries, a single placeholder row `['No feedback samples yet', 0, 0, '0.500', '1.000']` is rendered.
- **Footer.** A muted line reads `` `Draft sessions ${countOf(draft.sessions)} · history sessions ${countOf(history.sessions)} · sequence sessions ${countOf(sequence.sessions)}` ``, using `objectOf` on each bucket. Below it, each entry of `objectOf(stats.features)` whose value is strictly `true` renders as a small pill carrying the feature name; no container is rendered when none are true.
- **Coercion and number formatting.** `objectOf(v)` returns `{}` for `null`, non-objects, and arrays. `countOf(v)` returns `v` only when it is a finite number greater than 0, otherwise `0`: missing, non-numeric, non-finite, zero, and negative values all become `0`. `numberText(v)` returns `'0'` for a non-number or non-finite number, `String(v)` for an integer, and `v.toFixed(3)` for other numbers. Table cells pass numeric cells through `numberText` and other cells through `String`.
- **Styling and dependencies.** Inline style colors are `text: var(--dsw-alias-label-primary, inherit)`, `muted: var(--dsw-alias-label-secondary, inherit)`, `border: var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.25))`, `surface: var(--dsw-alias-bg-layer-1, transparent)`, and `accent: var(--dsw-alias-brand-primary, inherit)`. No stylesheet file, stylesheet import, or third-party runtime dependency is added.
- **Data boundary.** It renders only the aggregate stats fields above. It shows no file paths, draft text, session identifiers, raw commands, or cached content, and it adds no route, endpoint, configuration control, or persistent metrics store. A failed poll keeps the previous snapshot on screen.

## 11. Audit event catalog

Audit is disabled when `auditFile` is empty. When enabled, every event is written as one JSON line: `{ ts: <ISO timestamp>, ...event }`. Paths:

- relative `auditFile`: resolved as `<directory containing index.js>/.state/<auditFile>` only if the resulting path stays inside `.state` (`path.relative(stateDir, candidate)` is empty or does not start with `..` plus a separator, is not `..`, and is not absolute); otherwise audit stays disabled silently;
- absolute `auditFile`: used as-is;
- parent directories are created recursively;
- appends are chained in call order; a failed mkdir/append is caught and does not reject callers.

| Event | Emitted by | Fields (besides `ts`) | Contains raw file/workdir path or command? | Contains draft text/file contents/stdout? |
|---|---|---|---|---|
| `store` | Real non-speculative read `remember` with `auditStore: true` (prefetch/speculative store never emitted) | `event`, `tool: 'read'`, `file` (normalized/requested path), `offset`, `lines` (number of lines stored) | Raw file path: yes | No |
| `hit` (`exact`) | Read `tryServe` exact hit, ordinary or speculative | `event`, `kind: 'exact'`, `tool: 'read'`, then `file` (normalized requested path) outside speculation or `target` (12-hex SHA-256 prefix) inside speculation, `verifiedBy` (`fs` or `sha256`) | Ordinary: raw file path; speculative: no raw path | No |
| `hit` (`range`) | Read `tryServe` range hit, ordinary or speculative | `event`, `kind: 'range'`, `tool: 'read'`, then `file` or `target`, `verifiedBy` (`fs` or `sha256`), `offset` (projected offset), `limit` (raw incoming limit) | Ordinary: raw file path; speculative: no raw path | No |
| `stale` | Read `tryServe` on fallback digest `null`/mismatch or non-null provider FsVersion mismatch, ordinary or speculative | `event`, `tool: 'read'`, then `file` outside speculation or `target` inside speculation | Ordinary: raw file path; speculative: no raw path | No |
| `draft` | Ingress on changed accepted update | `event`, `phase`, `revision`, `chars` (`rawText.length`), `candidates` (array of candidate ids) | No | No |
| `ngram` | Accepted read prediction that differs from last token | `event` (ngram), `order`, `count`, `confidence`, `to` (12-hex SHA-256 prefix of predicted path) | No raw path; hashed prefix only | No |
| `stream` | Scheduling a stream path | `event` (stream), `tool: 'read'`, `to` (12-hex SHA-256 prefix of extracted path) | No raw path; hashed prefix only | No |
| `prefetch` | File prefetcher `report` | `event` (prefetch), `outcome`, optional `reason`, optional `target` (12-hex SHA-256 prefix), optional `ms`, plus `source: 'sequence'` or `source: 'stream'` for those prefetcher instances | No raw path; hashed prefix only when present | No |
| `command-hit` | Git cache exact HEAD/plan hit | `event`, `plan` (for example `git-log:oneline:20`), `target` (12-hex SHA-256 of resolved workdir) | No raw workdir/command; canonical plan + hash | No |
| `command-stale` | Git cache candidate with mismatched HEAD/plan dropped | `event`, `plan`, `target` (12-hex workdir hash) | No raw workdir/command | No |
| `command-store` | Git cache entry added after real foreground success and unchanged HEAD | `event`, `plan`, `target` (12-hex workdir hash) | No raw workdir/command | No stdout/stderr |
| `git-prefetch` | Git prefetcher `report` (tagged `source: 'git'` by `index.js`) | `event` (git-prefetch), `outcome`, optional `reason`, optional `target` (12-hex SHA-256 of session cwd), optional `ms`, `source: 'git'` | No raw cwd/command; hashed target when present | No |

The plan key in command events is the normalized `git-log:oneline:<n>`, not the command string; limit spelling, token order, `HEAD`, workdir, and `description` are not recorded in `plan`. `target` is the 12-character lowercase hex prefix from `sha256Text(planned.workdir)` (or cwd for git-prefetch). Raw `workdir`, command text, stdout, stderr, and document contents are never audit fields. For read reuse, `tryServe` checks `speculation.getStore()`: an active scope selects `{ target: sha256Text(requested).slice(0, 12) }` for its `hit`/`stale` records, while non-speculative calls keep `{ file: requested }`. Speculative reads never emit `store` because `remember` receives `auditStore = false` and `recordResult` always suppresses it. A relative audit path escaping `.state` disables audit entirely rather than writing outside it.

Store/hit/stale audit events from an ordinary real `read` call are distinct from prefetcher events. Prefetch-internal reads that reach the reuse wrapper while already cached may still pass through `tryServe`; any hit/stale audit they generate follows the read reuse event shapes above, because those are read reuse-layer events. Read prefetch writes via `recordResult` suppress the `store` event. Draft text, route bodies, session identifiers, and stats payloads are not written to audit. `command-*` events are emitted by the git command cache wrapper when a local `pwsh` call passes through `tools/execute`, not by `git-prefetch` directly; git prefetch emits its own `git-prefetch` event. Provider FsVersion verification adds no new event name: a non-null mismatch uses the existing `stale` event and the same `file`/`target` selection as a fallback mismatch; successful read `hit` events include `verifiedBy: 'fs'` or `'sha256'`. Stored read `identity` and draft `instanceStartedAt` are not audit fields, and a non-null identity mismatch emits no read-reuse event at all; the audit catalog and statistic bucket shapes remain unchanged.

`FeedbackStore` emits no audit events and writes no files. Its only observable output is the aggregate `feedback` object in the stats response (section 6.5), which contains per-source counts and derived values across active sessions but no session identifiers. The per-session learned threshold is derived from feedback counters used only during file-prefetch scheduling; it adds no audit event or field.

## 12. Limits and configuration summary

- Reuse (read): local execution host only; `read` only; strict argument keys `file_path`/`offset`/`limit` (extra keys pass through ineligible); session-private; in-memory only; entries store streaming SHA-256 `version`, provider `fsVersion` (string or `null`), and provider `identity` (non-empty target-key string or `null`; absent on legacy entries). After `sameCanonicalPath`, a candidate with a non-empty stored `identity` is compared against the requested path's provider identity, resolved once per lookup through call-local `identities`; a non-null mismatch skips the candidate without drop, `staleDrops`, or audit, while `null`/callback absence/legacy identity falls back to the original checks. Identity is not content proof, symlink canonicalization, or authorization; it guards the Windows lowercased lookup-bucket collision under the stated conditions and adds no stats/audit/config/response fields. Hit verification is provider-first when `fsVersion` is non-empty and the optional Host callback yields a non-null current version: equality passes, non-null mismatch is stale/dropped without hash fallback; no usable provider version falls back to bounded streaming SHA-256 against `version`. For store population, an ordinary real `read` miss samples a pre-read guard after lookup misses and before `next()`: provider version first, otherwise a regular-file `{ size, mtimeMs, ctimeMs }` stat; ordinary errors yield `null`, and abort propagates and bypasses caching. File-prefetch jobs sample the same pre-read guard before `tools.execute` (via `versionProbe` first, otherwise a regular-file stat) and pass `beforeVersion`/`beforeStat` through `recordResult` to `remember`. `remember` always computes SHA-256 and rejects before adding on a null digest. When post-read `beforeProvider` is non-null, it rejects on a mismatch with a present non-null pre-read `guard.beforeVersion`, on a pre-read stat guard mismatch with current stat in the cross-mode case, or when post-digest `afterProvider` differs from `beforeProvider`; only a matching non-null pair stores `fsVersion: beforeProvider`. When `beforeProvider` is null, it uses a present pre-read stat or an after-read stat as `baseline`, rejects a baseline mismatch when non-null after digest, and stores `fsVersion: null` with SHA-256 fallback on success. Detected prefetch mismatches produce prefetcher outcome `skipped` and no store; the read result is unaffected. Stat guards detect only `size`/`mtimeMs`/`ctimeMs` changes and are not content proof; the guard narrows the race window but does not eliminate all filesystem TOCTOU. Guard rejection only skips caching; it does not alter the tool result, audit shape, stats fields, configuration, or version. One provider lookup and one fallback digest at most per canonical path per lookup through local `Map`s. Provider FsVersion is DSH's stale-guard contract, not content-hash proof; erroneous/stale provider versions are a DSH fs contract issue. Normalized path matching without realpath/symlink unification; TTL fixed from insertion; entries above size/value caps rejected; stored value is a deep-frozen `structuredClone` when cloning succeeds; speculative `hit`/`stale` audit uses hashed `target`; agent disposal drops entries without staleDrops; no new stats fields or config keys.
- Git command cache: local `pwsh` only; created/registered only when both `prefetchEnabled` and `gitPrefetchEnabled`; one explicit `git log --oneline` whitelist with limit 1–50 and optional `HEAD`; workdir lexical containment then cwd/workdir realpath containment and planned-path-key match (rejects symlink/alias workdirs); rejects background, explicit timeout, sandbox permissions, and justification; session + pwsh definition fingerprint + canonical plan/workdir key + HEAD identity; HEAD checked after realpath gate before lookup and again after execution; only foreground exit-zero self-contained results within `maxValueChars` serialized UTF-8 bytes; stored value is a deep-frozen clone where cloning succeeds; bounded by `maxCommandEntries` and `commandTtlMs`; no raw command/output audit; version is HEAD only; does not use the read `fsVersion` callback; disposal drops entries without staleDrops.
- Git prefetch: requires both `prefetchEnabled` and `gitPrefetchEnabled`, a plain draft with `git.log`, a session cwd that is a readable git worktree, and a `pwsh` definition. `schedule` takes the first `git.log` candidate's `arguments.limit` when it is an integer 1–50, otherwise 20; `run(..., limit)` builds the only command from the fixed template `git log -${limit} --oneline`, never from draft text. The command still contains `--oneline` plus one validated limit; a model call with a different limit does not hit the prefetch. `allows` requires `exec.name === 'pwsh'` and `planPwshGitLog(exec.arguments, cwd)?.plan.key === allowedPlan.plan.key`, the job's dynamic `git-log:oneline:<limit>` planned against captured cwd, and no other tool is allowed in the scope. One active job per session; timeout/cancellation/disposal apply; local only; no session events.
- Draft: memory-only, bounded session/text; same-instance `revision` ordering and idempotency unchanged; cross-instance ordering uses Client `instanceStartedAt = Date.now()` captured when the page module loads. The Host accepts only finite non-negative numbers and floors them, otherwise stores `null`. A different instance with both timestamps numeric and a strictly earlier incoming value is rejected as `stale-instance` with HTTP 200 `{ "ok": false, "reason": "stale-instance" }`, record untouched; equality or later may replace, and missing/`null` on either side permits the old different-instance replacement. Timestamps are client-generated, same-origin ordering heuristics, not authentication; clock skew, backwards clock adjustments, or same-millisecond ties can let an older actual page replace a newer one. `instanceStartedAt` is stored in memory only and is not echoed in responses, audit, or stats. Text-free outputs; no cursor or IME state; rule keywords and path patterns only; identical repeat returns stored candidates/graph without recomputation, audit, or callback. Graph response tasks/branches/dependencies use opaque `t1…` ids and never expose draft query/path text or internal task keys. Disposal clears the session record.
- Graph: fixed probabilities, planned tasks, no execution, no scheduler, no learning. `git.log` prefetch is candidate-driven, not graph-driven.
- File prefetch: `file.read` only from draft, n-gram, and stream sources; lexical cwd containment plus `fs.realpath` containment of cwd/target (nonexistent/unreadable targets skipped; cwd realpath failure `realpath-failed`); no writes, git, list, search, MCP, Skills, or network; best-effort; can waste work on hints the model never uses; abort listener removes active entries on timeout/cancellation; thrown while aborted → `cancelled`, normal returned after abort → `stale`.
- N-gram: per-session static thresholds; needs repeated observations; order ≤3; fixed 512-edge budget applies to learned edges; pruning subtracts from matching context totals and deletes zero totals/empty contexts; no cross-session or persistent learning; only read-next predictions prefetch; disposal deletes session state.
- Stream: per-attempt/block buffering; `read` tool name and top-level closed `file_path` JSON string only (partial extraction requires `file_path` as first top key; full JSON accepts any key order); capped at 128 attempt buffers (oldest evicted without cancelling jobs), 64 call slots per attempt, and 32768 UTF-16 chars per call (overflow stops partial extraction until in-bounds `block-end` replaces); early path can be from arguments later abandoned, invalid, or never executed; non-abandoned frames do not cancel already scheduled jobs; every attempt end clears its per-session job keys; disposal removes buffers/registry and cancels jobs.
- Adaptive feedback and learned threshold: per-session in-memory feedback counters and a derived threshold. State is `Map<sessionId, Map<source, { stored, hits }>>`, with code defaults `maxSessions = 64` and `maxSources = 32` per session and no configuration key for either. Creating a new session while 64 exist evicts the oldest session in Map insertion order; a new source beyond 32 in a session is ignored; existing sources keep accumulating. Missing, empty, or non-string `sessionId` values use the compatibility bucket `'*'`, while production passes `agentId`. `noteStore(source, sessionId)`, `noteHit(source, sessionId)`, `score(source, sessionId)`, `weight(source, sessionId)`, and `threshold(sessionId)` act on one bucket; `delete(sessionId)` removes it; `stats()` sums across active sessions and recomputes score/weight, never exposing ids or thresholds. Production sources are `rule`/`history`/`sequence`/`stream`/`git`. Per-source formulas: `score = (hits + 1) / (stored + 2)`, `weight = 0.5 + score`, neutral `1.0` without data; nominal weight range about `0.5–1.5` with no hard upper clamp when repeated hits outpace stores. Learned threshold formula: sum `stored` and `hits` over all sources in one session bucket (including `git`), compute `precision = (hits + 1) / (stored + 2)`, and return `round3(clamp(0.35 + (0.5 - precision) * 0.3, 0.2, 0.5))` with `round3(x) = Math.round(x * 1000) / 1000`. No data gives `precision = 0.5` and threshold `0.35`; sustained hits loosen it toward `0.2`; persistent stores without hits tighten it toward `0.5`. Evicting, deleting, or disposing the bucket removes threshold state, so a later lookup for that session id returns `0.35`. `createPrefetcher({ minWeightedConfidence })` defaults to `0`, accepts a number or `(snapshot) => number`, resolves the threshold on every `schedule`, and treats a non-number/non-finite result as `0`. `index.js` supplies `(snapshot) => feedback.threshold(snapshot?.sessionId)` to the draft, sequence, and stream file prefetchers; each computes `confidence * feedback.weight(source, snapshot?.sessionId)`, keeps only `weight >= threshold`, sorts descending, then slices. This weighting and threshold filter affect only file-prefetch candidate selection and ordering; candidate confidence in draft responses, cached values, real tool results, the allow-list, audit, and configuration are unchanged. Git prefetch does not receive or apply candidateWeight/minWeightedConfidence or the threshold, although git stores/hits still contribute to the session's threshold aggregate. Only successful prefetch stores and non-speculative real cache hits/git command hits update counters; callbacks carry the session id; callback errors are swallowed. `agent/disposed` calls `feedback.delete(agent.id)`; evicted, deleted, and disposed sessions are excluded from stats. Aggregated stats can differ from any single session's weight and expose no threshold. State is memory-only and resets on restart or reload; feedback emits no audit event and writes no file. This is a heuristic, not a validated probability model, a guaranteed optimal policy, or a performance guarantee. The 25 configuration keys, stats/audit field shapes, and version `0.7.0-dev` are unchanged.
- Status endpoint/UI: `/api/speculative/stats` is raw JSON with no paths/raw commands/drafts/session ids; the Client shows the compact status indicator and a read-only, non-interactive `Speculative` tab in the Plugins page over the same payload (no independent main dashboard panel, persistent metrics store, or configuration controls); optional local JSONL audit as catalogued above, with relative paths confined inside `.state`. Poll failures retain prior valid data; a successful zero/no-positive snapshot hides the indicator while the dashboard still renders its tables with zero counts.
- Configuration (25 keys in `readConfig`): `enabled`, `maxEntries`, `ttlMs`, `maxFileBytes`, `maxValueChars`, `draftEnabled`, `maxCandidates`, `maxDraftChars`, `maxDraftSessions`, `prefetchEnabled`, `maxPrefetch`, `prefetchTimeoutMs`, `historyEnabled`, `historyLimit`, `historyPerSession`, `sequenceEnabled`, `sequenceMinCount`, `sequenceMinConfidence`, `ngramOrder`, `streamPrefetchEnabled`, `gitPrefetchEnabled`, `maxCommandEntries`, `commandTtlMs`, `graphEnabled`, `auditFile`. See the README configuration table for defaults and accepted ranges. `gitPrefetchEnabled` defaults to `true`, `maxCommandEntries` to `256`, and `commandTtlMs` to `300000`. Both `prefetchEnabled` and `gitPrefetchEnabled` must be true for git cache/prefetch features.
- No benchmark, hit-rate, latency, or speedup figures are guaranteed by this document or the code.
