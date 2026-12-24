# Roadmap — dsh-speculative

This roadmap covers V0.0 through V1.0 for local, read-only speculative acceleration in DeepSeek Harness. It is a planning and progress document, not a commitment to dates, performance targets, or release contents. The package version described here is **1.0.0**, the stable local release. Some later-labelled tracks (V0.3, V0.4, the V0.5 read-only status/dashboard subset, the V0.6 prerequisite, and selected V0.9 hardening) ship inside 1.0.0 as work areas; remaining optional items are listed below as post-1.0 direction.

Status labels used below:

- **Complete** — implemented and covered in the 1.0.0 release.
- **Layer complete** — the named layer is implemented; it does not imply the whole future programme around it.
- **Partial** — only the listed subset exists.
- **Prerequisite complete** — enabling work exists, but the milestone itself is not finished.
- **Planned** — not implemented; direction only.
- **Historical baseline** — earlier internal baseline, not a published release.

## Progress at a glance

| Version | Theme | Current progress |
|---|---|---|
| V0.0 | Concept and contract baseline | Historical baseline; no public artifact |
| V0.1 | Verified reuse and draft signal | Historical internal baseline; carried into 1.0.0 |
| V0.2 | Initial 0.2.0 preview | Historical preview milestone; fully carried into 1.0.0 |
| V0.3 | Intent-graph layer | **Layer complete** |
| V0.4 | Adaptive prediction and candidate quality | **Partial**; per-session, per-source adaptive feedback weights, a per-session learned file-prefetch threshold (heuristics), and a deterministic synthetic policy-evaluation harness are delivered; contextual bandit and real-world quality evaluation remain planned |
| V0.5 | Operator surface and observability | **Partial**; raw stats, compact status indicator, and read-only Plugins dashboard tab; charts/history, persistent metrics, and controls planned |
| V0.6 | Streaming-aware prefetch | **Prerequisite complete**; remainder planned |
| V0.7 | Broader read-only planning | **Planned**; whitelisted git-log prefetch is a separate shipped precursor, not completion |
| V0.8 | Extensibility | **Planned** |
| V0.9 | Release-candidate hardening | **Partial**; the read-window provider-version/stat guard (including file-prefetch writes), `fsIdentity` identity skip, draft instance ordering, feedback session isolation, the per-session learned file-prefetch threshold, and bounded `git.log` draft-limit scheduling are delivered in 1.0.0; broader compatibility/edge-case hardening remains post-1.0 (74 tests) |
| V1.0 | Stable local read acceleration | **Complete for the 1.0.0 stable core**; optional post-1.0 tracks remain partial or planned |

1.0.0 is the stable release in this source tree (local git tag `v1.0.0`) and is prepared for a public repository push. Items marked partial, prerequisite complete, or planned beyond the stable core are post-1.0 direction and are not present unless explicitly described as delivered.

## V0.0 — Concept and contract baseline

**Status:** Historical baseline (pre-release framing; no public artifact).

Scope that later work inherited:

- Optimize local `read` execution using the tool's structured value as the reusable unit, then extend the same allow-list discipline to a separately whitelisted read-only command.
- Treat drafts and predicted tool sequences as hints, never as authority to run arbitrary tools.
- Keep state bounded and in memory.
- Fail open to the real tool call whenever verification or bookkeeping fails.
- State security and privacy boundaries explicitly rather than implying general acceleration.

No compatibility promise is attached to this baseline.

## V0.1 — Verified reuse and draft signal (internal baseline)

**Status:** Historical internal baseline; functionality carried into 1.0.0.

- Verified `read` reuse: same-session cache, SHA-256 file-version check, tool-definition fingerprint, exact and covered-range hits, LRU/TTL.
- Client draft probe: `conversation.composer.dock`, `useInput`, 350 ms debounce, ≥4 trimmed characters, immediate clear outside `plain`, 8192-character Client cap.
- Host draft ingress with session-level revision validation and memory-only draft storage.
- The old internal README called this stage V0.1. It was not a published release; the package now identifies itself as 1.0.0.

## V0.2 — Initial 0.2.0 preview (historical preview milestone)

**Status:** Historical preview scope; fully carried into the 1.0.0 stable release.

Delivered in this preview:

- Open-source release materials: MIT `LICENSE`, rewritten `README.md`, `CONTRIBUTING.md`, `CHANGELOG.md`, `docs/ARCHITECTURE.md`, `docs/ROADMAP.md`, and updated `docs/DETAIL.md`.
- Verified local `read` reuse with strict `file_path`/`offset`/`limit` arguments (extra keys ineligible), absolute paths or cwd-resolved relative paths, session isolation, optional provider-first FsVersion verification with bounded streaming SHA-256 fallback, definition fingerprinting, exact/covered-range projection, deep-frozen clone storage, bounded LRU with TTL, and real-path failure fallback. Entries store both streaming SHA-256 `version` and provider `fsVersion` (string or `null`). With a usable provider version, a hit resolves the path and calls `fs.stat`, then compares versions; a non-null mismatch is stale/dropped without hash comparison. Without one, it falls back to SHA-256. `remember` always computes SHA-256 and records `fsVersion` only from a matching non-null provider pair; it rejects caching on a detected mismatch. The callback is optional and not used by the git-log command cache; the cache's version remains git `HEAD`. The 1.0.0 read-window guard samples a provider version, or a regular-file `{ size, mtimeMs, ctimeMs }` stat when that is unavailable, after a lookup miss and before `next()`. File-prefetch jobs sample the same kind of pre-read guard before `tools.execute` (via `versionProbe` first, otherwise a regular-file stat) and pass `beforeVersion`/`beforeStat` through `recordResult`. `remember` rechecks the applicable guard after read and across digest, rejects the store on a detected mismatch while returning the real result unchanged, and adds no audit/stats/config changes; a rejected prefetch store is reported as prefetcher outcome `skipped`. Stat checks are size/mtime/ctime detectors, not content proof, and full TOCTOU elimination is not claimed.
- Optional `fsIdentity(agent, filePath, signal)` callback wired from `ctx.get('fs')` as `fs.resolve(filePath, { signal })` → non-empty `target.targetKey` or `null` (ordinary errors `null`, abort propagates). `remember` saves the non-empty target-key string or `null` as in-memory `identity`. After `sameCanonicalPath`, a non-empty stored identity plus available callback triggers a requested-path identity lookup cached once per call in a call-local `identities` `Map`; a non-null mismatch skips with `continue` and no drop, `staleDrops`, or audit, while null/unavailable/missing identity falls back to existing lexical/version checks and matching identity still requires verification. This narrows the Windows per-directory case-sensitive lookup-bucket collision (`A.txt`/`a.txt`); it is not universal symlink canonicalization, authorization, content proof, or new stats/audit/config.
- Whitelisted local git-log command cache: only `git log --oneline` with one explicit limit 1–50 and optional `HEAD`; `workdir` lexically inside session cwd, then cwd/workdir `fs.realpath` containment plus planned path-key equality rejecting symlink/alias workdirs; background, explicit timeout, sandbox permission, and justification variants rejected; `HEAD`-versioned cache; `maxValueChars` size gate; deep-frozen clone storage; stale drops and fail-open execution. Created/registered only when both `prefetchEnabled` and `gitPrefetchEnabled` are true, with its own bounded store (`maxCommandEntries`, `commandTtlMs`).
- Dedicated `git.log` draft prefetch: the first candidate's `arguments.limit` is accepted only when an integer 1–50, otherwise it falls back to 20; `run(..., limit)` builds `pwsh` arguments with fixed description `'Show recent git commits'` and command `git log -${limit} --oneline`, with no `log`/`toolStep`. `allows` requires `exec.name === 'pwsh'` and `planPwshGitLog(exec.arguments, cwd)?.plan.key === allowedPlan.plan.key` for the job's dynamic `git-log:oneline:<limit>` plan. Draft text never becomes command syntax; only the validated numeric limit enters the template, and a model call with a different limit does not hit the prefetch. Also covers skipped preconditions, cancellation, and outcome counters.
- Client draft probe (with per-effect abort cleanup) and Host `POST /api/speculative/draft` route with session-scoped in-memory `DraftStore`, package-instance revision checks, idempotent repeats that return stored candidates/graph without recomputation, phase clearing, and text-free audit.
- Draft page-instance ordering: the Client captures `const instanceStartedAt = Date.now()` when the page module loads and includes it in every payload. `DraftStore.update` stores `Math.floor(value)` only for finite non-negative numbers, else `null`. Same-instance `stale-revision` and `unchanged` rules are unchanged. A different instance with both timestamps numeric and incoming strictly earlier returns `{ accepted: false, reason: 'stale-instance' }`, record untouched; HTTP maps it to status 200 `{ ok: false, reason: 'stale-instance' }`. Equal/later timestamps may replace, and missing/`null` preserves legacy replacement. Timestamps are same-origin ordering hints, not authentication; clock skew, backwards adjustments, and same-millisecond ties remain a boundary. Accepted responses, stats, and audit do not expose the timestamp.
- Rule candidates for project/Git/file/search signals and history follow-up candidates from real reads.
- Per-session, per-source adaptive feedback: `FeedbackStore` stores `Map<sessionId, Map<source, { stored, hits }>>` with code defaults `maxSessions = 64` and `maxSources = 32` per session (neither is a configuration key). Creating a new session bucket at 64 evicts the oldest session in Map insertion order; a new source beyond 32 in a session is ignored while existing sources continue accumulating; invalid labels are ignored. Missing, empty, or non-string session ids map to the compatibility bucket `'*'`, while production always passes `agentId`. Methods are `noteStore(source, sessionId)`, `noteHit(source, sessionId)`, `score(source, sessionId)`, `weight(source, sessionId)`, `threshold(sessionId)`, `delete(sessionId)`, and `stats()`. Per-session formulas remain `score = (hits + 1) / (stored + 2)` and `weight = 0.5 + score`, neutral `1.0` without data and with no hard upper clamp. Production sources remain `rule`, `history`, `sequence`, `stream`, and `git`. Read callbacks `onHit(source, agentId)` / `onStore(source, agentId)` and git callbacks `onHit('git', agentId)` / `onStore('git', agentId)` update the matching session bucket; `agent/disposed` calls `feedback.delete(agent.id)`. Only successful prefetch stores (including git command stores from the template-built git prefetcher) and non-speculative real cache hits (including git command hits) update counters.
- Per-session learned file-prefetch threshold: `FeedbackStore.threshold(sessionId)` sums `stored` and `hits` across every source entry in the session bucket (including `git`), computes `precision = (hits + 1) / (stored + 2)`, and returns `round3(clamp(0.35 + (0.5 - precision) * 0.3, 0.2, 0.5))` with `round3(x) = Math.round(x * 1000) / 1000`. No data gives `precision = 0.5` and threshold `0.35`; sustained hits lower it toward `0.2` (looser), and persistent stores without hits raise it toward `0.5` (tighter). The test fixture with only `rule` shows 4 stores/0 hits → `0.45`, plus 4 hits → `0.25`, plus a fifth hit → `0.2`; another session stays at `0.35`. Threshold state is derived in memory from the bucket; session eviction, `delete(sessionId)`, or `agent/disposed` removes it, and a later lookup for that id returns `0.35`. `createPrefetcher({ minWeightedConfidence })` accepts a number or `(snapshot) => number`, keeps constructor default `0`, resolves the configured threshold on every `schedule`, and treats any non-number/non-finite value as `0`. `index.js` passes `(snapshot) => feedback.threshold(snapshot?.sessionId)` to draft/sequence/stream file prefetchers; candidates filter `weight >= threshold` before descending sort and truncation. The threshold affects only those file-prefetch selections/order, not candidate confidence, cached values, real results, allow-list, audit, or config; git prefetch does not apply it. This is a heuristic, not a validated probability or optimal-policy guarantee.
- Planned intent graph with project/git/file/followup/search branches, joint task probability, and `workspace.resolve` dependencies for `files.list`/`git.log`.
- Guarded file prefetch for draft, tool-sequence, and streamed-call hints, plus the dedicated git prefetch. The speculation guard uses the active scope's `allows` predicate with default `read`; `ask` becomes a denial, approval requests are rejected in scope, file targets require lexical plus `fs.realpath` cwd containment, abort/timeouts clean active entries, and no speculative call passes `log`/`toolStep`.
- Per-session tool n-gram prediction with orders 1–3 and backoff, count/confidence thresholds, bounded edges, context-total pruning kept in sync (subtract removed count, delete zero totals/empty contexts), and hashed audit targets.
- Streaming tool-call `file_path` extraction with top-level partial-JSON restriction, explicit buffer/call/attempt caps (32768 chars per call, 64 calls per attempt, 128 attempts), block-end fallback, abandoned-attempt cancellation, and per-session job-key cleanup on attempt end.
- Compact Client status indicator in `conversation.composer.dock` (`dsh-speculative-status`, order 101): immediate and 5-second same-origin stats polls, visibility refresh, failure retention, and the `Speculative · reuse N · prefetched M` display formula.
- Read-only `SpeculativeDashboard` tab registered in `plugins.tab` (`dsh-speculative-dashboard`, order 100, label `Speculative`, opened as Plugins → Speculative): shares the `useStatsPoll()` hook with the status indicator and renders the versioned header, four summary cards (Reuse hits, Prefetched results, Stale drops, Active jobs), Reuse caches, Prefetch jobs, and Adaptive feedback tables, session counts, and enabled-feature labels from the existing stats payload. It is aggregate-only and non-interactive, with no new routes, configuration keys, or persistent state.
- Aggregate `GET /api/speculative/stats` endpoint with `features.gitPrefetchEnabled`, `gitReuse`, `gitPrefetch`, and the existing read/prefetch counters; git buckets are `null` unless both git/prefetch gates are true; no paths, raw commands, drafts, or session ids.
- `GET /api/speculative/stats` also exposes top-level `feedback` as `{ [source]: { stored, hits, score, weight } }` with three-decimal score/weight. It sums `stored`/`hits` across all active session buckets and recomputes score/weight from those totals; an aggregate value may differ from a single session's scheduling weight. It adds no feature switch and no path, draft, command, or session identifier, and evicted or disposed sessions are excluded.
- Graph responses map task ids to opaque `t1…` ids in task lists/dependencies, so responses never expose draft queries, raw paths, or internal task ids. Audit additions `command-hit`, `command-stale`, `command-store`, and `git-prefetch` use canonical plan/hashed targets and no raw command/output; speculative read hit/stale uses hashed `target`, while ordinary read audit keeps raw `file`; relative audit paths escaping `.state` disable audit.
- Full 25-key configuration surface in `readConfig` and the bundle preset, including `gitPrefetchEnabled: true`, `maxCommandEntries: 256`, and `commandTtlMs: 300000`.
- Validation on Node v24.19.0: 74 tests, 74 passed, 0 failed, including dedicated `fs-version` hit verification and `prefetch-race` provider-version/stat read-window race tests, `fs-identity` candidate-skip/matching-hit coverage, draft delayed-old-page `stale-instance` ordering, feedback per-session isolation / `maxSessions` eviction / `delete`, the learned-threshold neutral/tighten/loosen and session-isolation formula test, the snapshot-dependent `minWeightedConfidence` prefetcher test, bounded `git.log` draft limit extraction and per-limit prefetch scheduling/allow-list assertions, git-log/git-reuse/git-prefetch, Client stub-React rendering for the status indicator and dashboard, realpath containment, graph redaction, store-freezing, bounded-digest, n-gram total pruning, and hard-cap tests. CI runs `node --test "test/*.test.mjs"` on `ubuntu-latest` and `windows-latest` with Node 24; CI configuration is unchanged.

The preview intentionally does **not** include an interactive dashboard, independent main dashboard panel, persistent metrics store, or operator controls (only the read-only Plugins `Speculative` tab over the existing stats snapshot), write tools, arbitrary shell/pwsh execution or caching, MCP/Skills prewarming, execution of `workspace.resolve`/`files.list`/`files.search`, or arbitrary git syntax. A `git.log` candidate does trigger the one template-built whitelisted prefetch described above, with a validated numeric limit only; that narrow layer does not make the graph an executor or complete the broader V0.7 programme. These remain outside the shipped scope; later roadmap entries are direction only.

## V0.3 — Intent-graph layer (layer complete)

**Status:** Layer complete in the current 1.0.0 codebase.

Implemented:

- Per-draft branch/task graph for plain drafts with candidates.
- Branches `project`, `git`, `file`, `followup`, and `search` (and `rule` for unmapped candidates).
- Fixed branch probabilities and joint task probability `1 - Π(1 - p_branch)`, rounded to three decimals.
- Task identity by capability plus canonical arguments; shared tasks merge branch probabilities.
- `files.list` and `git.log` tasks depend on `workspace.resolve`.
- Graph stored in the draft record and returned as a compact summary; every task status is `planned`.
- No graph-driven execution: the graph itself executes nothing; file prefetch consumes `file.read` candidates, and the dedicated git prefetcher reacts to a `git.log` candidate with one fixed-template command built from its validated integer limit.

Not part of the completed layer: graph scheduling, execution of planned tasks, learned branch probabilities, or a graph UI. Any such work is planned for later exploration, not promised here.

## V0.4 — Adaptive prediction and candidate quality (partial)

**Status:** Partial; per-session, per-source adaptive feedback weights, the per-session learned file-prefetch threshold (heuristics), and a synthetic policy-evaluation harness (`bench/policy.mjs`, `docs/POLICY_EVAL.md`) are implemented, while contextual bandit and real-world candidate-quality evaluation remain planned.

Implemented subset in 1.0.0:

- Per-session tool-token n-gram learning over orders 1 through `ngramOrder` (maximum 3), longest-to-shortest backoff.
- Static support threshold `sequenceMinCount` and confidence threshold `sequenceMinConfidence`.
- Successful `read` paths as tokens, all other tools by name; failed reads do not become path tokens.
- Bounded state: session cap, fixed 512 learned edges per session with lowest-count edge pruning, last `maxOrder` tokens. Pruning subtracts the removed count from the matching context total and deletes zero totals/empty contexts, so totals no longer accumulate independently.
- Sequence-predicted reads feed the guarded, cwd-scoped read-only file prefetcher; successful prefetch stores and later read hits use the same provider-first read verification with SHA-256 fallback, and speculative calls do not update counts.
- Follow-up history candidates from real reads with fixed confidence `0.55`.
- Per-session, per-source `FeedbackStore` for `rule`, `history`, `sequence`, `stream`, and `git`: in-memory `Map<sessionId, Map<source, { stored, hits }>>` with code defaults `maxSessions = 64` and `maxSources = 32` per session; neither is configurable. Creating a new session bucket at 64 evicts the oldest session in Map insertion order; existing sessions are not reordered by notes. Invalid or over-64-character source labels are ignored, existing sources may accumulate at the 32-source cap, and new sources beyond the cap are ignored. Missing, empty, or non-string session ids use `'*'`; production passes `agentId`. Methods `noteStore(source, sessionId)`, `noteHit(source, sessionId)`, `score(source, sessionId)`, `weight(source, sessionId)`, `threshold(sessionId)`, and `delete(sessionId)` operate on one bucket; `stats()` sums active sessions by source. Per-session `score = (hits + 1) / (stored + 2)` with a `0.5` prior and `weight = 0.5 + score` with neutral `1.0` before data in that session. The nominal practical range is about `0.5–1.5`; counters are independent and the weight has no hard upper clamp when repeated hits exceed stores.
- `createReuseService` callbacks `onHit(source, sessionId)`/`onStore(source, sessionId)` and `createGitReuseService` callbacks `onHit('git', agentId)`/`onStore('git', agentId)`: prefetched successful writes (including git command stores from the template-built git prefetcher) and non-speculative real exact/range or git command-cache hits update the addressed session's feedback bucket. Speculative hits do not, ordinary real read writes have no source, callback errors are swallowed, and `agent/disposed` calls `feedback.delete(agent.id)`.
- Weighted file-prefetch selection and per-session learned threshold: draft, sequence, and stream prefetchers compute `confidence * feedback.weight(candidate.source ?? default, snapshot?.sessionId)` and use `minWeightedConfidence: (snapshot) => feedback.threshold(snapshot?.sessionId)`. `createPrefetcher` accepts a number or `(snapshot) => number`, defaults `minWeightedConfidence` to `0`, resolves the configured value on every `schedule`, and treats any non-number/non-finite result as `0`. `schedule` validates a non-empty snapshot session, cancels the prior job for its key, invokes `candidateWeight(candidate, snapshot)`, filters `weight >= threshold`, sorts descending by weighted confidence, and then slices to `maxPerDraft`/`maxPrefetch`. For each session, `threshold` sums `stored` and `hits` across all sources in its bucket, computes `precision = (hits + 1) / (stored + 2)`, and applies `round3(clamp(0.35 + (0.5 - precision) * 0.3, 0.2, 0.5))`: no data is `0.35`, sustained hits loosen toward `0.2`, and persistent misses tighten toward `0.5`. Evicting/deleting/disposing the bucket resets the next threshold lookup to `0.35`. Candidate confidence values and draft responses are unchanged; weighting and thresholding affect only which file-prefetch candidates are selected and their order within the scheduling session. Git prefetch does not receive or apply them, though git stores/hits contribute to the session precision aggregate.
- `GET /api/speculative/stats` reports top-level `feedback` with `stored`, `hits`, `score`, and `weight` aggregated across active session buckets by source, rounded to three decimals for the latter two, without paths, draft text, commands, session identifiers, or thresholds. Recomputing from summed counts means aggregate score/weight can differ from any single session's values; evicted and disposed sessions are excluded.
- `bench/policy.mjs` runs a seeded synthetic candidate stream through the real `FeedbackStore` adaptive policy and a fixed-threshold static baseline; `docs/POLICY_EVAL.md` records the scenario, one 4000-round output, and interpretation limits. It is a policy-evaluation tool, not a DSH or end-to-end performance measurement; its numbers depend on the deliberately constructed scenario.

Prerequisite note: the whitelisted git-log cache/prefetch, the status indicator, and the read-only dashboard tab are deterministic 1.0.0 additions, not evidence of a contextual bandit, candidate-quality model, or guaranteed policy. Git prefetch is selected by candidate capability and its command is built from a fixed template with a parsed integer limit (1–50, default 20); it is not candidate-weighted and does not receive `candidateWeight` or `minWeightedConfidence`, does not consult `feedback.weight('git', sessionId)` or `feedback.threshold(sessionId)`, and does not score candidate quality. Git command hits/stores are recorded under source `git` in the session bucket and therefore contribute to its cross-source threshold precision used later by file prefetchers, but `gitReuse` and `gitPrefetch` counters are not predictors. The per-session weighting and learned file-prefetch threshold are smoothed heuristics, not a validated probability model or an optimal policy; n-gram admission settings (`sequenceMinCount`, `sequenceMinConfidence`, `ngramOrder`) and graph probabilities remain static.

Planned remainder (not implemented):

- Contextual bandit or other outcome-driven online policies beyond the current per-session smoothed source weights and learned threshold, including richer cross-session or per-user modeling. 1.0.0 feedback is session-isolated and memory-only; its stats aggregate active sessions but do not constitute a learned cross-session policy.
- Learn or tune the remaining admission settings from observed outcomes, such as `sequenceMinCount`, `sequenceMinConfidence`, `ngramOrder`, and graph branch probabilities. The file-prefetch weighted-confidence cutoff is now a delivered per-session learned heuristic; richer outcome-driven threshold policies remain planned.
- Candidate-quality learning across rule, history, n-gram, and stream features beyond source-level weights, and any adaptive adjustment to intent-graph branch/task probabilities.
- Richer context features beyond tool-name/read-path tokens.
- Further metadata bounds: adding a separate numeric cap to per-session stream job-key registries. Attempt-end cleanup, per-attempt call caps, disposal, and n-gram context-total pruning are implemented in 1.0.0; no fixed per-session stream job-key cap exists yet.
- Real-world candidate-quality evaluation for prediction precision and wasted-prefetch rates beyond the deterministic synthetic policy harness (`bench/policy.mjs`) and local microbenchmarks; no user-level or performance claims are made.

## V0.5 — Operator surface and observability (partial)

**Status:** Partial; raw stats, the compact Client status indicator, and the read-only Plugins `Speculative` dashboard tab ship in 1.0.0. No independent main dashboard panel, interactive controls, charts/history, or persistent metrics store exists.

Implemented subset in 1.0.0:

- Raw aggregate `GET /api/speculative/stats` JSON endpoint with no paths, raw commands, drafts, or session ids.
- `dsh-speculative-status` in the composer dock: polls immediately and every 5 seconds, refreshes on visible `visibilitychange`, retains the last valid summary on failure, returns `null` without valid/positive data, and shows `Speculative · reuse N · prefetched M` using the documented hit and prefetched formulas.
- Read-only `Speculative` dashboard tab registered as `SpeculativeDashboard` in `plugins.tab` (`dsh-speculative-dashboard`, order 100, label `Speculative`): shares the `useStatsPoll()` hook with the status indicator (immediate and 5-second same-origin polls, visibility refresh, abort-on-refresh, silent failure retention, cleanup on unmount) and renders the versioned header, four summary cards (Reuse hits, Prefetched results, Stale drops, Active jobs), Reuse caches, Prefetch jobs, and Adaptive feedback tables, the placeholder row `No feedback samples yet`, session counts, and labels for enabled features. It is aggregate-only and non-interactive — no paths, draft text, session ids, configuration editing, buttons, new routes, or persistent state.
- Optional local JSONL audit with read, draft, graph-adjacent candidate, n-gram, stream, file-prefetch, command-cache, and git-prefetch events.

Planned remainder (not implemented):

- An independent main dashboard panel or expanded operator views over the stats snapshot, including charts and history browsing.
- Persistent metrics storage or history beyond the component's in-memory polled snapshot.
- Operator-facing controls for feature switches, bounded budgets, and cache/prefetch configuration.
- Richer local diagnostics and audit inspection without exposing draft text, file contents, raw commands, or session identifiers.
- Health and configuration-check views.

Any future operator surface must preserve the content-minimization rules: stats contain no paths/drafts/session ids or raw commands, and draft text never enters the audit file. The 1.0.0 status indicator is a counter line and the Plugins `Speculative` tab is a read-only view over the same snapshot; neither is an interactive or persistent operator surface.

## V0.6 — Streaming-aware prefetch (prerequisite complete)

**Status:** Prerequisite complete; the milestone as a whole remains planned and is not claimed finished.

Implemented prerequisite in 1.0.0:

- Per-session, per-attempt, per-block buffering of `tool-call-delta` name and argument fragments.
- Recognition of `read` and extraction of a closed `file_path` JSON string from partial arguments, including escapes.
- Immediate guarded read-only prefetch once the path string closes; `block-end` tool-call block as fallback.
- Per-stream-call job key with one active job; replacing the path for the same call cancels its prior active job.
- Explicit hard caps: 128 buffered attempts (oldest evicted without cancelling its jobs), 64 call slots per attempt, 32768 UTF-16 argument characters per call with overflow stopping partial parsing; partial JSON must start with top-level `"file_path"` as first key, while full JSON accepts any top-level key order.
- `abandoned` attempt outcome cancels that attempt's stream jobs; for each buffered attempt, `end` removes its per-session job keys and buffer, while committed attempts leave already scheduled jobs to finish. A buffer evicted at the 128 cap loses tracking of its keys, which remain until disposal.
- Agent disposal cleans stream jobs, buffers, registry entries, and all other session state; during prefetch, `log` and `toolStep` remain omitted.

Planned remainder (not implemented):

- Broader streamed-call support and validation beyond the current `read`/`file_path` heuristic.
- Stronger admission or confidence gating before early prefetch; currently any closed non-empty `file_path` after `name === 'read'` schedules through the common guard without waiting for the rest of the call arguments to validate.
- Coordinated lifecycle handling beyond the observed `end`/`abandoned` frame and session disposal signals, to the extent future Host APIs expose them.
- Reproducible evaluation of wasted prefetch from abandoned, invalid, or unexecuted calls.

## V0.7 — Broader read-only planning and prewarm breadth (planned)

**Status:** Planned; one narrow git precursor ships in 1.0.0 but does not complete this milestone.

Shipped precursor (not milestone completion):

- A `git.log` draft candidate can schedule one template-built local `pwsh` call through the dedicated git prefetcher: `schedule` accepts only an integer `arguments.limit` in 1–50, otherwise 20, and `run` builds arguments with fixed description `'Show recent git commits'` and command `git log -${limit} --oneline`. Its narrow `allows` predicate matches `planPwshGitLog(exec.arguments, cwd)?.plan.key === allowedPlan.plan.key` (`git-log:oneline:<limit>`), and it runs with no `log`/`toolStep`. Only the validated number enters the command template; draft text never does, and a different model limit does not hit the prefetch.
- A whitelisted local `pwsh` git-log command cache handles a bounded set of explicit command forms, versioned by git `HEAD` with separate LRU/TTL and hashed audit.
- `workspace.resolve`, `files.list`, and `files.search` remain candidates/planned tasks only; no actual execution exists in 1.0.0.
- The intent graph is still not a scheduler, and no general planning/execution budget coordinates graph tasks.

Planned remainder (not implemented):

- Evaluate whether any additional read-only capability could meet the same invariants. Today the executable speculative actions are `read` and the template-built git-log `pwsh` plan with a validated limit only.
- Investigate budgeted planning that coordinates candidate graph tasks, without weakening the allow-list guard, cwd filter, HEAD/version verification, cancellation, and no-session-write rules.
- Any expansion requires an explicit design covering capability allow-listing, path scope, approval semantics, logging, and privacy. In particular, arbitrary git flags, revisions, shell constructs, and commands remain out of scope.

No write operations, arbitrary shell execution, MCP/Skills prewarming, or network prefetch are in scope for this milestone as currently framed.

## V0.8 — Extensibility (planned)

**Status:** Planned.

Direction:

- Pluggable candidate sources, predictors, or admission policies behind stable Host interfaces.
- Named configuration profiles for different workspaces or risk settings.
- Documentation and tests for extension authors, including the requirement that every extension preserves the allow-list speculation guard and content-minimization invariants.

The 1.0.0 codebase exposes configuration keys and DSH bundle hooks only; there is no public third-party predictor or candidate-source plugin API.

## V0.9 — Release-candidate hardening (partial)

**Status:** Partial. The read-window provider-version/stat guard, optional `fsIdentity` identity skip, draft page-instance ordering, feedback session isolation, and the per-session learned file-prefetch threshold are delivered in 1.0.0. The milestone is not complete: compatibility, broader edge-case coverage, distribution, evaluation methodology, and final review remain outstanding.

Delivered hardening in 1.0.0:

- Deterministic git-log command parser/workdir planner, local-only checks, HEAD-versioned cache with bounded LRU/TTL, fail-open behavior, foreground-success-only storage, and narrow speculation allow-list.
- Optional provider FsVersion fast path for verified read reuse, with conservative stale/drop on a non-null mismatch, bounded streaming SHA-256 fallback when no provider version is usable, and the delivered read-window version/stat guard for ordinary live `read` misses and file-prefetch writes. The guard samples before `next()` or `tools.execute`, rechecks after read and across digest, rejects the store on detected mismatch without changing the returned result, and prefetch writes pass their pre-read `beforeVersion`/`beforeStat` through `recordResult` (`skipped` on mismatch). Stat guards detect `size`/`mtimeMs`/`ctimeMs` only and are not content proofs or full TOCTOU elimination.
- Optional `fsIdentity(agent, filePath, signal)` callback wired when `ctx.get('fs')` exists: `fs.resolve(filePath, { signal })` supplies a non-empty `target.targetKey` or `null`; ordinary errors yield `null`, abort propagates. `remember` records string-or-`null` `identity` in the in-memory read entry. `tryServe` checks it only after `sameCanonicalPath`, caches requested-path identity once per call in `identities`, and on a non-null mismatch skips (`continue`) without drop, `staleDrops`, or audit; null/unavailable/legacy identity falls back to existing lexical/version checks, and other candidates remain eligible. This addresses Windows per-directory case-sensitive `A.txt`/`a.txt` collisions under the stated conditions. Boundaries: memory-only metadata, no stats/audit/config/HTTP exposure, no universal symlink separation, no authorization or content proof.
- Draft page-instance ordering hardening: Client captures `const instanceStartedAt = Date.now()` at page load and adds it to every draft payload. Host normalizes finite non-negative numbers with `Math.floor`, else `null`, and stores the value in memory. Existing same-instance `stale-revision` and `unchanged` rules remain intact. A different instance with both timestamps numeric and incoming strictly earlier is rejected as `stale-instance`, record untouched; HTTP returns status 200 `{ ok: false, reason: 'stale-instance' }`. Equal/later values may replace, new pages may replace older ones at revision 0, and missing/`null` on either side preserves legacy different-instance replacement. Boundaries: Client-controlled relative ordering, not authentication; clock skew, backwards clocks, and same-millisecond ties can still let an older page replace a newer one; no timestamp echo in accepted responses and no new audit/stats/config fields.
- Feedback state isolation hardening: `FeedbackStore` moved from shared process-wide counters to bounded `sessionId → source → { stored, hits }` buckets with default `maxSessions = 64` and `maxSources = 32` per session. New sessions at 64 evict the oldest insertion-order bucket; invalid labels and new sources over 32 are ignored; missing/empty/non-string session ids use `'*'` only as a compatibility fallback. Callbacks carry `agentId`; `agent/disposed` deletes the session bucket and its derived threshold state. `stats()` aggregates active sessions without session ids or thresholds, so aggregate values can differ from per-session scheduling weights. Both bounds and the fallback are code defaults/behavior, not new configuration keys. The per-session learned file-prefetch threshold is derived from all source counters in the session; `createPrefetcher` accepts a number or snapshot function, defaults to `0`, and falls back to `0` for non-finite resolved values; only draft/sequence/stream file prefetch applies the learned threshold, and git prefetch does not.
- 74-test suite, including dedicated `fs-identity` mismatch-skip/matching-hit coverage, draft delayed-old-page `stale-instance` ordering coverage, per-session feedback isolation / `maxSessions` eviction / `delete` coverage, the learned-threshold neutral/tighten/loosen and session-isolation formula test, the snapshot-dependent `minWeightedConfidence` prefetcher test, bounded `git.log` draft limit extraction plus per-limit prefetch scheduling/allow-list assertions, `fs-version` hit verification, `prefetch-race` provider-version/stat prefetch-write race tests, feedback weighting, git-log/reuse/prefetch, Client stub-React rendering, and hardening tests, with unchanged CI on Ubuntu/Windows with Node 24.
- Status indicator and dashboard failure retention, read-only dashboard rendering, and no-content stats/audit contracts.
- README/CONTRIBUTING/SECURITY/architecture/detail/changelog updates for these boundaries.

Remaining hardening (not implemented or not yet established):

- Compatibility validation across supported DSH versions near the declared `^0.3.0-rc.2` target, with upgrade notes.
- Expanded unit and integration coverage for failure paths, cancellation races, Windows/POSIX path behavior, git worktree/HEAD edge cases, and large or unusual inputs. The current git tests are not an exhaustive hardening matrix; `fs-identity` currently exercises the callback with one mismatch and a later matching hit, and draft ordering has one delayed-old-page scenario. Broader provider-backed Windows case-sensitive directory coverage, timestamp normalization/legacy fixtures, clock regressions, and same-millisecond ties are still needed.
- Public packaging and distribution coordinates, with the repository URL documented once available alongside the local directory/bundle installation instructions.
- Reproducible, clearly documented evaluation methodology for any future performance claims; metrics must not be invented or generalized from synthetic fixtures.
- Final privacy/security review of audit fields, routes, status polling, draft timestamp handling, and speculative execution.

No performance numbers or release dates are promised.

## V1.0 — Stable local read acceleration (complete for 1.0.0)

**Status:** Complete for the 1.0.0 stable core. Released as package version 1.0.0; optional post-1.0 tracks (contextual bandit, broader read-only tools, interactive controls, compatibility hardening) remain direction only.

Delivered in the stable release:

- A stable, documented configuration (25 keys), same-origin HTTP stats summary, and audit-event contract, documented in README/DETAIL/ARCHITECTURE with CHANGELOG release notes.
- Operating documentation, privacy/security model, contributing guide, local install steps, benchmark limits, and a maintained compatibility target (`engines.dsh: "^0.3.0-rc.2"`).
- A 74-test suite covering verified reuse, bounded memory behavior, draft ingress, intent graphs, file/sequence/stream/git prefetch sources, failure fallback, the compact status indicator, and the read-only Plugins dashboard tab.
- Optional operator-facing observability (status indicator and read-only dashboard tab) shipped without changing stats privacy invariants.
- A clear scope boundary: local, memory-only, allow-listed read acceleration with explicit non-goals. Persistent cache, write actions, arbitrary shell access, and general tool execution are not implied by reaching V1.0.

## Out of scope for 1.0.0

- No interactive dashboard, independent main panel, persistent metrics store, or operator controls (only raw stats, the compact status indicator, and the read-only Plugins `Speculative` tab).
- No write operations or write prewarming.
- No arbitrary shell/pwsh caching or speculation; only the documented whitelisted local git-log plan.
- No MCP or Skills prewarming.
- No execution of `workspace.resolve`, `files.list`, or `files.search`; `git.log` executes only through its template-built whitelisted prefetch with a validated 1–50/default-20 limit. Graph tasks stay `planned`.
- No other git syntax: no other subcommands, revisions, extra flags, pipes, background mode, explicit timeout, sandbox override, or justification in the cache/prefetch path.
- No cross-session or persistent reuse cache.
- No persistent or learned cross-session/per-user adaptive model. Per-session feedback weighting and the per-session learned file-prefetch threshold are heuristic, held or derived in memory with bounded session/source maps, only weights are aggregated in stats (no thresholds or session ids), and all reset on restart. No contextual bandit is implemented; only a deterministic synthetic policy-evaluation harness (`bench/policy.mjs`) exists.
- No draft/history persistence to disk.
- No remote-model transmission of draft text.
- No benchmark, hit-rate, latency, or speedup promise.
