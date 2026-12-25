# Security

## Reporting a vulnerability

Use the repository's private security advisory channel for private reports (on GitHub:
Security → Advisories). If that is unavailable, open an issue that describes the impact
and reproduction at a high level; do not include credentials, private file contents, or
draft text.

## Security model in brief

- The plugin runs inside the local DeepSeek Harness Host and ships one Client module. The Client registers a headless draft probe, a small status indicator, and a read-only `Speculative` dashboard tab in the Plugins page; the status indicator and dashboard share one stats polling hook over the aggregate stats route.
- The draft route `POST /api/speculative/draft` and the stats route
  `GET /api/speculative/stats` are registered through the Host connection and inherit its
  authentication. The Client uses same-origin requests for both.
- Draft snapshots include a Client-generated `instanceStartedAt = Date.now()` captured when
  the page module loads, alongside the existing `sessionId`, `instanceId`, `revision`,
  `phase`, and `text`. `DraftStore.update` accepts only a finite non-negative number and
  stores `Math.floor(value)`, otherwise `null`. The new guard rejects a different
  `instanceId` with a strictly earlier normalized timestamp than the stored numeric
  timestamp, returning HTTP 200 `{ "ok": false, "reason": "stale-instance" }` and leaving
  the record untouched with no audit or prefetch scheduling. This prevents a delayed
  snapshot from an old page instance from overwriting a newer page's draft under normal
  wall-clock ordering; a new page may replace the previous instance even at revision 0.
  Equal or later timestamps may replace, and a missing/`null` timestamp on either side
  keeps the legacy rule that a different instance may replace. Same-instance
  `stale-revision` and identical `unchanged` behavior are unchanged. Timestamps are
  Client-supplied relative ordering hints, not authentication, a nonce, or proof of page
  freshness. Clock skew, a backwards clock adjustment, or both pages starting in the
  same millisecond can still let an older instance replace a newer one, and a same-origin
  client able to claim a later timestamp is not stopped. The normalized timestamp is
  stored in memory only and is not echoed in HTTP responses, stats, or audit.
- Speculation is allow-listed, not generally read-only or shell-capable. The guard reads
  `speculation.getStore().allows`, defaulting to `read` when no predicate is supplied.
  The three file prefetchers use that default. The dedicated git prefetcher admits only a
  `pwsh` call whose arguments pass the git-log whitelist when planned against the captured
  session cwd and whose parsed plan key equals that job's `allowedPlan.plan.key`
  (`git-log:oneline:<limit>`, for example `git-log:oneline:20` or `git-log:oneline:5`).
  `tools/pre-execute` denies calls outside the active predicate, converts an `ask`
  decision into a denial inside speculation, and `approval/request` rejects approval
  requests from the matching speculative agent scope. Prefetch never opens an approval
  prompt.
- The git-prefetch limit is bounded numeric data, not draft command text.
  `gitLimitFromText(input)` in `src/intent-rules.js` tries three fixed case-insensitive
  patterns in order, adopts only a captured integer 1–50, and otherwise defaults to 20;
  `deriveCandidates` emits it as the `git.log` candidate's `arguments.limit`. The
  prefetcher reads the first `git.log` candidate and uses its limit only when it is an
  integer 1–50, otherwise falling back to 20. It builds the command solely from the fixed
  template `git log -${limit} --oneline` with description `Show recent git commits`;
  draft text is never concatenated into or executed as a command. Only the whitelisted
  `--oneline` plus one-limit shape can be prefetched or cached, and a model call with a
  different limit does not hit the prefetch entry.
- Speculative calls omit `log` and `toolStep`, so they never add events to a Session.
- Cached read entries are scoped by session, tool definition fingerprint, normalized
  path, and canonical arguments, and hold a deep-frozen structured value where cloning
  succeeds. Each entry records both `version` (a streaming SHA-256 of the file) and
  `fsVersion` (a provider FsVersion string or `null`). Read reuse accepts only local
  calls whose arguments contain no keys beyond `file_path`/`offset`/`limit`, and never
  caches errors, turn-concluding results, or results with additional contexts.
- `createReuseService` accepts an optional `fsVersion(agent, filePath, signal)`
  callback. When the Host exposes `ctx.get('fs')`, `index.js` wires it to
  `fs.resolve(filePath, { signal })` and `fs.stat(target, signal)`, returning
  `String(info.version)` only when `info.type === 'file'` and `info.version` is a
  non-empty string. A missing service or callback, invalid info, or ordinary provider
  error supplies no provider version (`null`/`undefined`); errors propagate when
  the execution signal is aborted. The git-log command cache does not use this
  callback.
- `createReuseService` also accepts an optional `fsIdentity(agent, filePath, signal)`
  callback. With `ctx.get('fs')`, `index.js` wires it to call
  `fs.resolve(filePath, { signal })` (options omitted without a signal) and returns
  `target.targetKey` only for a non-empty string; absent service/callback, invalid
  targets, and ordinary errors yield `null`, while abort propagates. `remember` records
  that target-key string or `null` as `identity` in the in-memory read entry; older
  entries or entries without a provider result have `null` or no identity. The
  git-log cache does not use this callback.
- After `sameCanonicalPath` passes, lookup can guard against a cross-case file mismatch.
  If an entry carries a non-empty `identity`, the optional callback exists, and the
  requested path has not yet been looked up in this call, `providerIdentity` resolves it
  once and caches the result in a call-local `identities` `Map` keyed by the requested
  path. A non-null current identity that differs from `entry.identity` skips the
  candidate with `continue`: it is not dropped, `staleDrops` does not increase, and no
  audit event is emitted. Other candidates are still checked. A null current identity
  (callback absent, invalid result, or ordinary error), a missing/null entry identity,
  or no callback falls back to the original lexical path and FsVersion/SHA-256 checks.
  A matching identity must still pass those checks; identity equality alone never serves
  a hit. This guards the case where Windows lowercasing of `pathKey` places `A.txt` and
  `a.txt` in the same lookup bucket in a per-directory case-sensitive directory and the
  provider reports distinct target identities. It does not unify symlink aliases, prove
  unchanged bytes, authorize access, or guarantee separation when the provider supplies
  no identity. `identity` is metadata only: it adds no stats, audit fields, HTTP output,
  or configuration keys.
- On a read hit with a non-empty stored `fsVersion`, the current provider version is
  checked first. A non-null equal value verifies the hit; a non-null unequal value
  drops the candidate as stale without a SHA-256 fallback, even when the bytes are
  unchanged. Only when the entry has no provider version, the callback is unavailable,
  or the current provider value is `null` does lookup fall back to the bounded
  streaming digest (64 KiB chunks; `stat` and cumulative byte checks against
  `maxFileBytes`) compared with `version`. `remember` always computes SHA-256 before a
  store and writes it as `version`. Freshness checks for store population work as
  follows:
  - On an ordinary real `read` miss, `handle` samples a pre-read guard after lookup
    misses and before `next()`: `beforeVersion = await providerVersion(exec, normalizedArgs.file_path)`;
    if that is `null`, it sets
    `beforeStat = await fileStatGuard(exec, normalizedArgs.file_path)`. The stat guard
    accepts only regular files and captures `{ size, mtimeMs, ctimeMs }`; ordinary
    stat errors yield `null`, and abort is propagated by the helper, making `handle`
    bypass caching and call `next()`. `handle` passes `{ beforeVersion, beforeStat }`
    to `remember`.
  - `remember` first samples `beforeProvider = await providerVersion(exec, value.path)`.
    If non-null, a pre-read `guard.beforeVersion` that is present and non-null must
    equal it; in the rare
    case where the pre-read provider sample was `null` but `guard.beforeStat` was
    captured, `remember` stats `value.path` now and requires `sameStat`. It then
    computes a mandatory non-null digest. After digest it samples `afterProvider`
    and requires `afterProvider === beforeProvider`; any mismatch returns `false`
    before caching. Only then is `fsVersion` stored as `beforeProvider`.
  - If `beforeProvider` is `null`, it sets
    `baseline = guard?.beforeStat ?? await fileStatGuard(exec, value.path)`. A present
    `guard.beforeStat` must satisfy `sameStat` against `baseline`; otherwise reject.
    It computes a mandatory non-null digest. When `baseline` is non-null, it stats
    `value.path` again after digest and rejects unless
    `sameStat(baseline, afterStat)`; on success the record stores `fsVersion: null`
    and its SHA-256 `version` for fallback lookup. `sameStat` compares `size`,
    `mtimeMs`, and `ctimeMs` for exact equality.
  - A guard mismatch or failed digest returns `false` before `ReuseStore.add`. The
    guard adds no audit event, statistics field, or configuration key, leaves the
    audit/stats shapes unchanged, and never alters the tool result. A rejected store
    increments neither `reuse.stores` nor `reuse.entries`; ordinary lookup/miss
    accounting still applies.
- File-prefetch jobs also sample a pre-read guard before `tools.execute`: the
  prefetcher probes `versionProbe(agent, absolute, signal)` first, or falls back to a
  regular-file `{ size, mtimeMs, ctimeMs }` stat for each readable target, then passes
  `{ beforeVersion, beforeStat }` to `recordResult`, which forwards them to `remember`.
  A detected provider-version or stat change during the prefetched read or digest
  rejects the cache store (prefetcher outcome `skipped`) without altering the read
  result. When provider versions are unavailable, the stat guard detects only `size`,
  `mtimeMs`, and `ctimeMs` changes; it is not a content proof. These guards narrow the
  race window but do not claim to eliminate all filesystem TOCTOU; changes after hit
  verification remain outside the guarantee. Provider FsVersion is DSH's filesystem
  stale-guard contract, not a content-hash proof; a provider returning an erroneous or
  stale version is a DSH fs contract issue. Multiple candidates for one canonical path
  share one provider-version read and one fallback digest per lookup via local `Map`s.
- Cached git-log command results are separate and local-only (`exec.host === undefined`).
  The cache wrapper is created and registered only when both `prefetchEnabled` and
  `gitPrefetchEnabled` are true. Entries are keyed by session `agentId`, `pwsh`
  definition fingerprint, canonical plan plus normalized workdir key
  (`git-log:oneline:<n>|<pathKey(workdir)>`), and git `HEAD` from
  `git rev-parse --verify HEAD`. Only the whitelisted `git log --oneline` shape with an
  explicit limit 1–50 and optional `HEAD` is eligible. Workdir first passes lexical
  containment, then both cwd and workdir are realpath'd; the real workdir must be inside
  the real cwd and its path key must match the planned workdir, rejecting symlink or
  alternate-spelling aliases. Background, explicit-timeout, sandbox-override, and
  justification variants are not cached. Only successful foreground results within
  `maxValueChars` serialized UTF-8 bytes are stored, and `HEAD` must be unchanged after
  execution before caching. This `HEAD` version boundary does not attest to worktree
  bytes or output changes that leave `HEAD` unchanged.
- Adaptive feedback is observational and isolated per session internally; public stats aggregate
  only per-source score/weight, never the per-session learned threshold or session ids. `FeedbackStore` keeps in-memory
  `stored`/`hits` counters for `rule`, `history`, `sequence`, `stream`, and `git` in a
  nested Map `sessionId → source → { stored, hits }`. Code defaults are at most 64
  sessions (`maxSessions = 64`) and 32 distinct source strings per session
  (`maxSources = 32`); neither is a configuration key. Creating a new session bucket at
  the session cap evicts the oldest session in Map insertion order. Within a session,
  invalid or over-64-character source labels are ignored and a new valid source beyond
  32 is ignored; existing sources continue accumulating. Missing, empty, or non-string
  session ids use the compatibility bucket `'*'`, while production wiring always passes
  the non-empty `agentId`. `noteStore(source, sessionId)` and
  `noteHit(source, sessionId)` update one session bucket; `score(source, sessionId)` and
  `weight(source, sessionId)` read it, defaulting to `0.5`/`1.0` without data;
  `threshold(sessionId)` reads the same bucket across all its sources and defaults to
  `0.35` without data. `delete(sessionId)` removes the entire session bucket, including
  its derived threshold state. `agent/disposed` calls
  `feedback.delete(agent.id)`, so disposed sessions no longer contribute to memory or
  stats. Only successful stores (including git command stores written by the template-built git
  prefetcher), non-speculative real read cache hits, and non-speculative git command
  hits update counters in that session; hits inside `speculation.run` and ordinary real
  read cache writes do not. Feedback callback errors are swallowed and cannot change a
  served value or real tool result. For one session and source, `score = (hits + 1) / (stored + 2)`,
  `weight = 0.5 + score`, and the weight is neutral `1.0` without data. For the
  per-session learned threshold, `threshold(sessionId)` sums `stored` and `hits` over
  every source entry in that session's bucket (including `git`) and returns
  `round3(clamp(0.35 + (0.5 - precision) * 0.3, 0.2, 0.5))` with
  `precision = (hits + 1) / (stored + 2)` and `round3(x) = Math.round(x * 1000) / 1000`.
  No data gives `precision = 0.5` and threshold `0.35`; sustained hits lower the cutoff
  toward `0.2` (looser), while persistent stores without hits raise it toward `0.5`
  (tighter). This is a heuristic admission threshold, not a validated policy
  or security control. `createPrefetcher` accepts `minWeightedConfidence` as a number
  or `(snapshot) => number`, defaults it to `0`, resolves it on each `schedule`, and
  treats a non-finite/non-number resolved value as `0`. `index.js` passes
  `(snapshot) => feedback.threshold(snapshot?.sessionId)` to the draft, sequence, and
  stream file prefetchers. After computing weighted confidence
  `(numeric confidence or 0) * feedback.weight(source, snapshot?.sessionId)`, those
  prefetchers filter `weight >= threshold` before descending sort and `maxPerDraft`
  truncation. Candidate weights and the learned threshold affect only which
  `file.read` candidates are prefetched and their order. They do not alter candidate
  `confidence`, draft responses, cached values, real tool results, cache/HEAD
  verification, the speculation allow-list, audit, or the template-built git
  prefetcher (which receives neither `candidateWeight` nor `minWeightedConfidence`).
  The threshold adds no configuration key, stats field, or audit field. Evicting a
  session bucket at the `maxSessions` cap, calling `delete(sessionId)`, or disposal
  removes its derived threshold state; a later threshold lookup for that id returns
  `0.35`. The stats `feedback` object
  aggregates `stored` and `hits` across active sessions, recomputes score/weight from
  those totals, and contains only source labels and counts/derived values. It exposes no
  session/user identifiers, paths, draft text, commands, or payloads. Its aggregate
  values can differ from any single session's weight. Feedback emits no audit event,
  writes no file, and is lost on restart or reload. The 25 configuration keys, stats and
  audit field shapes, and version `0.8.0-dev` are unchanged.
- The Client's read-only dashboard tab (`SpeculativeDashboard`, registered in `plugins.tab`
  as `dsh-speculative-dashboard`, order 100, label `Speculative`) and the status indicator
  share `useStatsPoll()`: same-origin `GET /api/speculative/stats`, an immediate request on
  mount, 5000 ms polling, refresh on visible `visibilitychange` with a timer reset, abort of
  the previous request on each refresh, cleanup on unmount, and silent retention of the
  last valid snapshot on failure. The dashboard is non-interactive: it renders only
  aggregate fields already in the stats payload (version, enabled-feature labels, session
  counts, reuse/prefetch counters, and source-only aggregated feedback `stored`/`hits`/`score`/`weight`)
  as four summary cards and three tables, with a placeholder row when there is no feedback.
  It exposes no file paths, draft text, session identifiers, raw commands, stdout/stderr, or
  cached content; adds no stats fields, routes, configuration keys, feedback attribution,
  third-party dependencies, or CSS files; and cannot mutate state or edit configuration.
  Missing or non-numeric counters render as zero; styling uses `dsw-alias` CSS variables
  with `inherit`/`rgba` fallbacks. Stats shape, the 25 configuration keys, and feedback
  attribution are unchanged.
- Draft graph responses map internal task ids to opaque `t1`, `t2`, … ids in all
  `tasks`, branch task lists, and dependencies; the response never contains draft
  queries, raw file paths, or task arguments. Stream buffers are capped at 128 attempts,
  64 call slots per attempt, and 32768 characters per call; partial JSON extraction only
  accepts a top-level `file_path` as the first key, and attempt end removes its
  per-session job keys. Agent disposal clears the agent's draft, history, n-gram, read
  cache, command cache, active jobs, stream state, and feedback session bucket.
- Draft text, raw git commands, stdout/stderr, and file contents never appear in the
  audit file or stats. Non-speculative read `store`/`hit`/`stale` events keep the raw
  requested file path; speculative read `hit`/`stale` events replace it with a 12-hex
  SHA-256 `target` prefix, and speculative reads never emit `store`. Command
  hit/stale/store audit records contain the canonical plan and a 12-hex SHA-256 prefix
  of the resolved workdir target; git-prefetch records use hashed targets where
  available. A relative `auditFile` that lexically resolves outside the plugin's `.state`
  directory (for example through `..`) is rejected and audit stays disabled. Draft
  records, all caches, per-session feedback buckets, and other runtime counters
  are in memory only.

## Out of scope for V0.2

Writing tools, arbitrary shell or `pwsh` execution/caching, network prefetch,
MCP/Skills warmup, transaction/rollback execution, an interactive dashboard, an
independent main dashboard panel, persistent metrics storage, and dashboard configuration
controls are not implemented; the shipped dashboard surface is limited to the read-only
`Speculative` tab in the Plugins page. Process sandboxing is also not implemented.
Persistent feedback models and cross-session learned policies are out of scope;
the in-memory per-session feedback weighting and threshold are heuristic and reset with
session state. The only speculative actions
are `read` and the template-built whitelisted git-log plan for its job's validated limit.
See [README.md](README.md) and
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the exact boundaries.
