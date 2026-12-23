# Contributing to dsh-speculative

Thanks for helping improve `dsh-speculative`. The project is a small, local-first DSH Host + Client bundle. Contributions are expected to keep speculative execution allow-listed, bounded, privacy-preserving, and easy to audit.

This guide applies to the 0.2.0 preview and later versions unless a release note says otherwise. The 0.2.0 preview is not yet published.

## Before changing code

Read these first:

- [README.md](README.md) — user-facing capabilities, configuration, and known limits.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — Host/Client split, hooks, state, and invariants.
- [docs/DETAIL.md](docs/DETAIL.md) — wire contracts, validation rules, counters, and audit events.
- [docs/ROADMAP.md](docs/ROADMAP.md) — current progress and planned direction.

If a change would alter behavior, a route body, an audit field, a configured default/range, or a boundary listed in the README, update those documents in the same contribution. If it is a new capability rather than a bug fix, explain which roadmap item or invariant it serves.

## Development environment

- Node 24 is required for local development and tests. The repository uses ES modules and built-in Node APIs; there is no build step and no package-manager install step is needed for the plugin. Git-related tests and helpers use the local `git` executable and temporary repositories.
- The Host plugin declares compatibility with DSH `^0.3.0-rc.2` in `package.json` → `engines.dsh`.
- Do not add a runtime dependency without prior maintainer agreement. The current bundle has no third-party runtime dependency declared in `package.json`; the Client obtains the loader-provided `react` module.
- Open an issue or discussion in this repository for questions and proposals. Report security or privacy issues privately as described in [SECURITY.md](SECURITY.md); do not put secrets, real paths, or personal data in public issues.

## Running tests

Run the whole suite from the repository root with Node directly:

```bash
node --version
node --test "test/*.test.mjs"
```

Run one file while iterating:

```bash
node --test test/reuse.test.mjs
```

The 0.2.0 preview suite has 70 tests, including dedicated `fs-version` hit verification and provider-version/stat read-window race tests, `fs-identity` candidate-skip coverage, draft `stale-instance` ordering coverage, `feedback` coverage for per-session isolation / `maxSessions` eviction / `delete`, `git-log`, `git-reuse`, `git-prefetch`, `client` registration and stub-React rendering tests for the status indicator and dashboard, realpath containment, graph-redaction, store-freezing, bounded-digest, n-gram pruning, and hardening tests. It uses synthetic fixtures and temporary directories only. Tests must not require network access, real DSH user sessions, real user files, credentials, or external services. Clean up temporary directories with `t.after(...)` as the existing tests do. CI runs the same test command on `ubuntu-latest` and `windows-latest` with Node 24. Validation on Node v24.19.0 ran it with 70 tests, 70 passed, 0 failed.

Every behavior change needs tests. Bug fixes should include a regression test that fails before the fix. Safety-related changes should include negative-path tests showing what is denied, filtered, cancelled, or omitted.

## Code guidelines

### Host (`index.js`, `src/`)

- Use ESM imports and built-in `node:` modules. Keep modules small and purpose-specific.
- Keep configuration defaults and validation ranges in `readConfig` (`index.js`). When adding or changing a key:
  1. implement the default and range in `readConfig`;
  2. update the preview preset in `cordis.patch.yml` when the key should ship enabled;
  3. update the configuration table in `README.md` and any relevant docs;
  4. add tests for defaults, invalid values, and boundary values.
- Keep state bounded. New Maps/sets/queues need an explicit cap, eviction rule, and lifecycle cleanup. Prefer wiring session cleanup through the existing `agent/disposed` handling when appropriate.
- Fail open for real tool calls: lookup, cache-write, history, feedback-callback, and audit errors must not change a real tool result. Prefetch failures stay confined to prefetch counters/audit.
- Never append session events from speculative paths. Prefetch calls to `tools.execute` omit `log` and `toolStep` and run inside `speculation.run`; preserve these properties.
- Keep speculation allow-listed. The guard must consult `speculation.getStore().allows`, default to `read` when no predicate is supplied, deny an `ask` decision, and reject approvals in scope. The only command predicate is the git prefetcher's local `pwsh` plan matched to the same session cwd and `git-log:oneline:20`; it is not a general shell allow-list. `workspace.resolve`, `files.list`, `files.search`, and arbitrary `git.log` tasks remain candidates/planned graph data only. Any proposal to broaden execution needs a design discussion, negative-path tests, and docs updates before code.
- Keep git command eligibility exact. `src/git-log.js` accepts only `git log --oneline` with one explicit limit 1–50 and optional `HEAD`, rejects duplicate/extra tokens, resolves `workdir` inside the session cwd, and rejects background, timeout, sandbox-permission, and justification variants. The command cache must stay local, use git `HEAD` as its version, drop mismatched candidates, and store only successful foreground results after rechecking `HEAD`. Do not widen the parser or cache without new limits, audit semantics, and tests.
- Keep the git cache behind both `prefetchEnabled` and `gitPrefetchEnabled`, enforce `maxValueChars` on serialized command values, and preserve the cwd/workdir realpath containment plus planned-path-key equality check. A realpath failure or alias mismatch passes the real call through uncached.
- Keep read reuse contract strict: only `file_path`/`offset`/`limit` argument keys are accepted. Do not silently drop extra keys, and preserve `ReuseStore.add` deep-frozen `structuredClone` storage and fail-open behavior on clone errors.
- Keep read freshness verification provider-first and conservative. `createReuseService` accepts optional `fsVersion(agent, filePath, signal)`; Host wiring uses `ctx.get('fs')` → `fs.resolve(filePath, { signal })` → `fs.stat(target, signal)`, accepts only `info.type === 'file'` with a non-empty string `info.version`, and returns `String(info.version)`. Missing service/invalid info/ordinary errors yield `null`/`undefined`, while errors propagate when the execution signal is aborted. Entries retain both `version` (streaming SHA-256) and `fsVersion` (provider string or `null`). A non-empty stored `fsVersion` is checked first; a non-null current value passes only on equality, and a non-null mismatch drops the entry as stale without hash fallback. No usable provider version falls back to bounded streaming SHA-256 against `version`. Preserve the read-window guard. On a real `read` miss, `handle` samples before `next()`: `beforeVersion = await providerVersion(exec, normalizedArgs.file_path)` first, then, only when it is `null`, `beforeStat = await fileStatGuard(...)` for a regular file as `{ size, mtimeMs, ctimeMs }`; ordinary stat errors yield `null`, abort propagates, and `handle` bypasses caching on abort. `handle` passes `{ beforeVersion, beforeStat }` to `remember`. `remember` first takes `beforeProvider`. If non-null, `guard?.beforeVersion`, when present and non-null, must equal it; in the rare pre-read-provider-unavailable case with `guard.beforeStat`, current stat must match it. A non-null digest is mandatory, then `afterProvider` must equal `beforeProvider`; any mismatch rejects the store, and only a matching pair stores `fsVersion = beforeProvider`. If `beforeProvider` is null, `baseline = guard?.beforeStat ?? await fileStatGuard(...)`; a present pre-read stat must `sameStat` with `baseline`, digest must be non-null, and a non-null baseline must match the post-digest stat before storing `fsVersion: null` with its SHA-256 fallback. `recordResult` has no pre-read guard: it still checks an available after-read provider/stat baseline against the post-digest sample but does not cover changes during the prefetched read. Guard rejection only skips caching and never changes the real result, audit shape, stats shape, configuration, or version; stat guards are not content proof and no full TOCTOU elimination should be claimed. Reuse per-path provider/digest reads within one lookup, leave the git-log cache on its own HEAD logic, and add no stats fields or configuration keys.
- Preserve the optional `fsIdentity(agent, filePath, signal)` guard exactly as a skip, not a drop. Host wiring uses `fs.resolve(filePath, { signal })` (options omitted without a signal) and accepts only a non-empty string `target.targetKey`; invalid results and ordinary errors yield `null`, abort propagates. `remember` stores a non-empty identity string or `null` as `identity`; old entries may lack it. After `sameCanonicalPath`, only an entry with a non-empty identity and an available callback reaches the guard. Cache the requested path's identity once per lookup in a call-local `identities` `Map`. A non-null mismatch must `continue` without `store.drop`, without incrementing `staleDrops`, and without audit; later candidates still run. A null current identity, missing/null legacy identity, or absent callback must fall back to the original lexical and provider-version/SHA-256 verification; a matching identity must still pass those checks. Keep `identity` memory-only and absent from stats, audit, HTTP responses, and configuration. Do not present it as symlink canonicalization, authentication, or content proof.
- Keep draft instance ordering separate from same-instance revision ordering. `DraftStore.update` normalizes `instanceStartedAt` to `Math.floor(value)` only for a finite non-negative number and to `null` otherwise, and stores it on changed accepted records only. After the same-instance lower-revision rejection, reject with `{ accepted: false, reason: 'stale-instance' }` only when `previous` exists, the `instanceId` differs, both timestamps are numbers, and incoming is strictly earlier; leave the record, audit, and prefetch state untouched. Preserve exact same-instance `stale-revision`/`unchanged` behavior. Equal or later timestamps may replace a different instance, and missing/`null` on either side must keep the legacy different-instance replacement. Both `stale-revision` and `stale-instance` map to HTTP 200 `{ ok: false, reason }`; accepted responses do not echo the timestamp. Do not describe this Client-supplied field as authentication: clock skew, backwards adjustments, and same-millisecond ties can allow an older instance to replace a newer one.
- Keep path filters and guards conservative. Read reuse uses normalized paths without symlink unification. File prefetch requires lexical cwd containment and then `fs.realpath` on cwd and each target with real containment; nonexistent/unreadable targets are skipped and cwd realpath failure is `filtered`/`realpath-failed`. The git command cache requires the realpath checks above. If you change path handling, add tests for `..`, absolute targets, sibling-prefix directories, Windows case behavior, junctions/symlinks, and missing targets; do not silently weaken either layer.
- Keep stream and n-gram bounds intact: 128 attempt buffers, 64 call slots per attempt, 32768 argument characters per call; a buffered attempt's `end` clears its per-session job keys (keys from a buffer evicted at 128 remain until disposal). N-gram edge pruning must subtract the removed count from the matching context total and delete zero totals/empty contexts. Partial streamed JSON only accepts top-level `file_path` as the first key; full JSON still parses top-level `file_path` in any order.
- Keep adaptive feedback per-session, bounded, and observational. `FeedbackStore` owns `Map<sessionId, Map<source, { stored, hits }>>`, with fixed code defaults `maxSessions = 64` and `maxSources = 32` per session; neither is a configuration key. Production callbacks pass `agentId` as the second argument: read non-speculative hits call `onHit(entry.source, agentId)`, prefetched writes call `onStore(source, agentId)` from `recordResult` using `agent.id`, git calls `onHit('git', agentId)` / `onStore('git', agentId)`, and `index.js` forwards `(source, sessionId)`. `agent/disposed` must call `feedback.delete(agent.id)`. Missing, empty, or non-string `sessionId` values map to the `'*'` compatibility bucket for tests and legacy callers; do not route production through it. Source labels must be non-empty strings of at most 64 characters; invalid labels and new sources beyond 32 in a session are ignored, while existing sources keep accumulating. Creating a new session bucket at 64 evicts the oldest session in Map insertion order; do not turn this into LRU reordering without docs/tests. Methods are `noteStore(source, sessionId)`, `noteHit(source, sessionId)`, `score(source, sessionId)`, `weight(source, sessionId)`, `delete(sessionId)`; `score`/`weight` are read-only and never create state. Use `score = (hits + 1) / (stored + 2)` and `weight = 0.5 + score` for one session's counters; neutral is `0.5`/`1.0` when that session has no data. Do not clamp or persist the weight without updating docs and tests. Production sources stay `rule`, `history`, `sequence`, `stream`, and `git`. Feed it only from successful prefetch stores and non-speculative real cache hits/git command hits; speculative hits and ordinary real read writes must not increment it. Preserve try/catch around `onHit`/`onStore`, keep weighted selection (`confidence * weight(source, snapshot?.sessionId)` with `createPrefetcher.schedule` calling `candidateWeight(candidate, snapshot)`, fixed `0.35` filter, descending sort, then `maxPerDraft` slice) confined to draft/sequence/stream file prefetch, and leave candidate `confidence`, draft responses, verification, guards, and the fixed git prefetcher unchanged. Keep `feedback.stats()` aggregate-only: sum active sessions' `stored`/`hits` by source, recompute rounded score/weight, expose no session ids, and exclude evicted/deleted/disposed sessions.
- Treat drafts, streamed arguments, and tool results as untrusted input. Bound strings, validate shapes, and avoid unbounded buffering.
- Keep helper callbacks defensive where they can influence a real call's outcome (see `onRead`, cache population, and git command cache population).
- On `agent/disposed`, clear the session's draft, read history, n-gram state, read cache entries, command cache entries, and feedback bucket (`feedback.delete(agent.id)`); when prefetch is wired, also cancel active file/git/stream jobs and remove stream buffers/registries. Cache cleanup must not increment stale-drop counters; feedback removal must also stop that session contributing to aggregate stats.

### Client (`client.js`)

- Keep the module in the loader format (`window.__ModuleLoader__.load(...)`) expected by DSH.
- Keep the draft probe headless. Its network responsibility is posting the debounced snapshot to `/api/speculative/draft` with `credentials: 'same-origin'`.
- At page/module load, capture `instanceId` and `const instanceStartedAt = Date.now()` once; include both, along with `sessionId`, normalized `revision`, `phase`, and bounded `text`, in every draft payload. `instanceStartedAt` is generated by the Client, does not come from `InputState`, and must remain a numeric non-negative timestamp. Keep the Host tolerant of legacy payloads without it.
- Clean up timers and abort pending draft fetches when the probe effect changes or unmounts; a late non-OK/failure may clear `lastSent` only if it still matches that request's signature.
- `dsh-speculative-status` (composer dock) and `dsh-speculative-dashboard` (Plugins page `plugins.tab`, label `Speculative`, order `100`) are the only visible UI. Both consume stats only through the shared `useStatsPoll()` hook: same-origin `GET /api/speculative/stats` on mount, 5000 ms polling, immediate refresh on visible `visibilitychange` with a timer reset, abort of the prior request on each refresh, cleanup of timer/listener/request on unmount, and silent retention of the last valid snapshot on failure or malformed responses.
- `SpeculativeStatus` renders the documented `Speculative · reuse N · prefetched M` text with the documented accessible role/styles and returns `null` when there is no valid or positive summary. `SpeculativeDashboard` is read-only and non-interactive: it renders only the documented header, four summary cards, Reuse caches, Prefetch jobs, and Adaptive feedback tables, the `No feedback samples yet` placeholder, session counts, and enabled-feature labels from the existing stats payload. Do not add buttons, inputs, configuration controls, new routes, third-party dependencies, or persistent metrics to either surface, and do not turn either into an interactive operator console without a roadmap/security update.
- Do not read or transmit cursor position, input-method state, or anything beyond the documented `draft`, `draftRev`, and `phase` selectors without an explicit privacy and contract update.
- Keep the draft Client cap (currently 8192 characters) and Host `maxDraftChars` clearly distinguished in docs and tests. If the Client cap becomes configurable, document the delivery mechanism rather than assuming it follows Host config.
- Preserve clear-on-non-plain behavior and the dedupe/retry reset semantics unless a change is intentional and documented.

### Privacy and diagnostics

- Draft text must never appear in the session log, audit file, stats response, or draft route response, and must never be sent to a remote model.
- Draft responses must keep graph task ids opaque (`t1`, `t2`, …) with branch task lists and dependencies remapped; no internal task ids, canonical task arguments, draft queries, or raw file paths may appear. An unchanged snapshot must return stored candidates/graph without recomputing or rescheduling.
- Do not add file contents, raw git commands, workdir paths, or stdout/stderr to audit, metrics, errors, or counters.
- Draft audit events stay limited to phase, revision, character count, candidate ids, and the existing JSONL event timestamp (`ts`). Do not add `instanceId` or `instanceStartedAt` to audit, stats, or accepted responses; `instanceStartedAt` is memory-only record state.
- File-prefetch, stream, n-gram, command-cache, and git-prefetch audit targets stay hashed (12-hex-character SHA-256 prefix) or omitted. Command-cache events carry only the canonical plan key (`git-log:oneline:<n>`) and workdir target hash; git-prefetch events may add outcome, reason, and milliseconds. Non-speculative read reuse store/hit/stale events intentionally carry the requested path and line metadata; speculative read hit/stale events must use `target` instead of raw `file`, and speculative reads never emit `store`. Document any change to that disclosure.
- Relative `auditFile` paths must resolve inside the plugin directory's `.state/`; do not add an escape or fallback that writes outside it. Absolute audit paths remain an explicit operator choice.
- Stats stay aggregate-only: no paths, raw commands, draft text, or session identifiers. The `feedback` object contains only source labels and `stored`/`hits`/`score`/`weight`. Internally feedback is isolated per session in memory; `stats()` sums `stored`/`hits` across active session buckets and recomputes score/weight from those totals, so the aggregate can differ from any single session's scheduling weight. Evicted and disposed sessions no longer contribute. Feedback emits no audit event and writes no file; its buckets reset on restart/reload; do not describe the heuristic ratio as a validated model, cross-session personalization, or performance guarantee. The status indicator and dashboard tab may read only aggregate counters and must not expose them as performance claims; the dashboard renders only fields already present in the stats snapshot, adds no data exposure, and keeps the stats shape, source labels, and 25 configuration keys unchanged.

### Documentation and changelog

- Write in English for README, CONTRIBUTING, CHANGELOG, and roadmap/architecture docs. Keep necessary Chinese terms where they describe actual UI or pattern keywords.
- Describe implemented behavior and observable contracts, not aspirations, measured speedups, or benchmark claims. Do not invent user counts, hit rates, latency improvements, or citations.
- Installation docs must reflect the real route: add the local directory/bundle through DSH Plugins. Until public hosting exists, say "this repository (to be published)" rather than fabricating a remote address or package-registry entry.
- Keep README, `docs/DETAIL.md`, `docs/ARCHITECTURE.md`, defaults in `readConfig`, and the `cordis.patch.yml` preset consistent. The current threshold is 25 configuration keys, including `gitPrefetchEnabled`, `maxCommandEntries`, and `commandTtlMs`.
- Add notable changes to [CHANGELOG.md](CHANGELOG.md) under the appropriate version. Update [docs/ROADMAP.md](docs/ROADMAP.md) status only when the implementation actually supports that status.
- Tests and docs should stay free of real user data, secrets, and real session identifiers.

## Suggested workflow

1. Open an issue/proposal through the maintainer channel if one is available, or describe the problem and intended change in your contribution message. For small fixes, proceed directly.
2. Keep the change scoped. Do not mix unrelated refactors into a behavior or safety fix.
3. Add or update tests alongside code and docs.
4. Run the full test suite and review the output for skips or unexpected failures.
5. Re-read any documentation you changed against the diff, checking defaults, limits, route shapes, and non-goals.

## Security reports

Report suspected security or privacy issues privately to the maintainers through the channel you received the project from. Do not open a public issue containing real paths, draft text, session ids, or file contents. Include:

- affected version (`package.json` version) and DSH version;
- relevant configuration switches and non-secret values;
- a minimal reproduction using synthetic files/text where possible;
- observed vs. expected behavior and the invariant or documented boundary at risk.

No bug bounty or response-time commitment is stated here.

## Review checklist

A contribution is ready when:

- [ ] The behavior change, tests, and docs are included together and scoped to the problem.
- [ ] `node --test "test/*.test.mjs"` passes locally under Node 24 without network or real user data.
- [ ] New or changed configuration keys are validated in `readConfig`, reflected in `cordis.patch.yml` when appropriate, and documented in the README table.
- [ ] State remains bounded and cleaned up; no unbounded draft text, paths, stream buffers, or sessions are introduced.
- [ ] Real tool calls still fail open to the original tool path on bookkeeping errors.
- [ ] Feedback stays per-session, bounded, and observational: read prefetch hits/stores and git callbacks carry `agentId`; the store uses `maxSessions = 64` and per-session `maxSources = 32` as fixed defaults; `agent/disposed` deletes the bucket; invalid sources and new sources beyond a session's cap are ignored; new-session eviction is oldest Map insertion order; `agentId`-less calls use `'*'` only in tests/legacy paths; speculative hits are excluded; non-speculative real hits and successful stores are counted under the five known sources in the same session; callbacks fail open; weights use `feedback.weight(source, snapshot?.sessionId)` and affect only file-prefetch selection/order; aggregate stats sum active sessions without ids; and draft response confidence is unchanged.
- [ ] Speculative execution remains allow-listed and cwd-scoped: only `read` or the documented local `pwsh` git-log plan, never approval prompts, never session-event writes. Any wider git syntax or tool needs explicit design and negative tests.
- [ ] Git command reuse remains HEAD-versioned and local-only; extra commands, background/timeout/sandbox/justification variants, failed/aborted calls, and non-worktree directories are not cached.
- [ ] Git cache/prefetch remain behind both `prefetchEnabled` and `gitPrefetchEnabled`; workdir/cwd realpath containment and path-key equality are tested, as are oversized command values.
- [ ] Read/git values remain deep-frozen clones, read extra argument keys are rejected, provider-first `fsVersion` verification falls back only when no provider value is usable (never after a non-null mismatch), and the read-window guard is intact: a live miss samples before `next()`, `remember` hashes and rejects on any detected provider/stat mismatch across read or digest, `fsVersion` is stored only as a matching non-null `beforeProvider`, the no-provider baseline checks survive, and `recordResult` still documents/rests on after-read-to-digest checks without a pre-read guarantee. Stat guards remain size/mtime/ctime detectors rather than content proofs, stream/ngram hard caps and pruning invariants hold, and agent disposal clears all session state including that agent's feedback bucket.
- [ ] `fsIdentity` remains optional and conditional: `remember` records provider target identity (string or `null`), the lookup fetches the requested path's identity at most once per call, a non-null mismatch skips without drop/`staleDrops`/audit, null or legacy/missing identity falls back to the original lexical/version checks, other candidates still run, and identity stays out of stats/audit/HTTP/config. Tests cover both the mismatch skip and later matching hit, without asserting that missing provider identity separates aliases.
- [ ] Draft `instanceStartedAt` is a finite non-negative number captured at Client page load and normalized with `Math.floor` else `null`; the order is same-instance `stale-revision`, then cross-instance strictly-earlier `stale-instance`, then same-instance unchanged, then replacement. Older rejection leaves the stored record untouched and returns HTTP 200 `{ ok: false, reason: 'stale-instance' }`; equal/later timestamps and missing/`null` legacy cases behave as documented. Current tests cover delayed old-page rejection, newer-page acceptance, and continued same-instance revisions; timestamp-normalization or legacy-fallback changes need added boundary tests. Docs state the clock-skew and same-millisecond limits and do not call the timestamp authentication.
- [ ] Draft text/file contents/raw commands remain out of audit and stats; graph responses/unchanged snapshots preserve opaque ids without recomputation; speculative read hit/stale audit fields are hashed and relative audit paths cannot escape `.state`.
- [ ] Client stats surfaces stay read-only and aggregate-only: status and dashboard share `useStatsPoll()` (immediate + 5000 ms poll, visible refresh, abort of prior request, cleanup, silent failure retention), the dashboard shows only the documented cards/tables/sessions/feature labels from existing stats with no interactive controls or new routes, and the stats shape, five feedback source labels, and 25 configuration keys are unchanged. The `feedback` table displays source-only values aggregated across active sessions, never per-session weights or ids.
- [ ] No fabricated links, external citations, performance numbers, or claims for unimplemented capabilities are added.
- [ ] CHANGELOG/ROADMAP/README/DETAIL/ARCHITECTURE are updated when behavior or status changes.

## License

By contributing, you agree that your contributions are licensed under the MIT License in [LICENSE](LICENSE). No separate contributor license agreement is required. You retain copyright in your contributions.
