# Changelog

This is the first public changelog entry for `dsh-speculative`. Versions before 0.2.0 were internal and are not released.

## 0.2.0 — First public preview

`dsh-speculative` 0.2.0 is the first open-source preview of a Host + Client DeepSeek Harness bundle for local, read-only speculative acceleration. It targets DSH `^0.3.0-rc.2` and is released under the MIT License.

### Included in this preview

**Verified read result reuse**

- Wraps local `read` execution on `tools/execute` and serves a verified prior result without re-executing the read tool.
- Accepts same-session calls with identical canonical arguments or a line interval fully covered by the cached window when `limit` is explicit.
- Verifies the file's current SHA-256 against the recorded version on every hit attempt; checks a tool-definition fingerprint over name, description, parameters, output schema, and host fields.
- Resolves absolute paths directly and relative paths through `workingDirectory.ensure`; passes remote-host calls through.
- Stores only validated structured read values, within `maxFileBytes` and `maxValueChars`; skips errors, turn-concluding results, and results with additional contexts.
- Uses bounded in-memory LRU storage (`maxEntries`) with fixed-from-insertion TTL (`ttlMs`), session isolation, stale-entry dropping, and fail-open lookup/population behavior.
- Tracks lookups, exact/range hits, misses, stores, stale drops, and entries for the stats endpoint.

**Client draft probe**

- Registers a headless component in `conversation.composer.dock` (`id: dsh-speculative-draft`, `order: 100`).
- Reads `draft`, `draftRev`, and `phase` through `useInput`.
- Debounces eligible plain drafts by 350 ms after the last change, requires at least 4 trimmed characters, hard-caps sent raw text at 8192 characters, and clears immediately outside the plain phase.
- Posts only to same-origin `POST /api/speculative/draft`; renders nothing; does not send draft text to a remote model or write it to disk.

**Host draft ingress and memory store**

- Registers `POST /api/speculative/draft` through the Host connection when `draftEnabled` and `connection.fetch.register` are available.
- Normalizes and bounds payloads in `DraftStore`: `sessionId` ≤128 characters, `instanceId` ≤64 characters, normalized revision and phase, text truncated to `maxDraftChars` only in plain phase.
- Rejects lower revisions from the same page instance as `stale-revision`; accepts replacement from a different instance; de-duplicates identical repeats as `unchanged`.
- Clears text, candidates, and graph when leaving plain phase; bounds concurrent session records by `maxDraftSessions`.
- Emits draft audit events with no draft text (phase, revision, character count, candidate ids only).

**Candidate hints**

- Rule candidates for project, Git, explicit file paths, and search language: `workspace.resolve`, `files.list`, `git.log`, `file.read`, `files.search`, with fixed confidences and at most three rule candidates per draft.
- Per-session recent-read history from real, non-speculative reads (including cache hits and failed reads); speculative prefetch reads are excluded.
- Follow-up cues or project-review cues propose recent files as low-confidence `file.read` candidates when the draft contains no explicit path; merged, deduplicated, and capped by `maxCandidates`.
- Hints are data only; no draft text is ever executed as a command.

**Intent graph**

- Builds a per-draft branch/task graph when `graphEnabled` and plain-phase candidates exist.
- Branches `project`, `git`, `file`, `followup`, and `search` (plus `rule` for unmapped candidates).
- Computes joint task probability `1 - Π(1 - p_branch)`, rounded to three decimals, and gives `files.list`/`git.log` tasks a dependency on the shared `workspace.resolve` task when present.
- Stores tasks with `status: "planned"` and returns a compact graph summary in the draft response; the graph executes nothing.

**Guarded read-only prefetch**

- Runs draft `file.read` candidates (up to `maxPrefetch`), n-gram predicted read paths (one), and streamed `read` tool-call paths (one) through a dedicated prefetcher per source.
- Resolves targets against the session working directory and keeps only lexically contained paths; skips jobs without cwd, agent, tools, targets, or a `read` definition.
- Invokes `tools.execute` with `maxParallelToolCalls: 1`, `agent`, and abort signal, with `log` and `toolStep` omitted, inside a speculation scope.
- Prepended `tools/pre-execute` guard: only `read` is allowed in speculation; an `ask` decision becomes a denial (`SPEC_APPROVAL_REQUIRED`); non-read is denied (`SPEC_NOT_ALLOWED`).
- Prepended `approval/request` guard: speculative requests return `"rejected"`; no approval prompt is opened.
- New draft snapshots reschedule/cancel; leaving plain phase cancels; timeout and session disposal abort; late results after manual cancellation are discarded as `stale`; a replaced job cannot remove a newer job's active entry.
- Successful read results are recorded into the same session-scoped reuse cache for a later real read; prefetch writes suppress the ordinary `store` audit event while still counting toward `reuse.stores` and affecting `reuse.entries`.
- Prefetch audit uses hashed targets and outcome metadata, never raw paths, draft text, or file contents.

**Tool n-gram prediction**

- Observes real `tools/result` events with a defined `toolStep` outside speculation.
- Successful reads become path-bearing read tokens; every other result, including failed reads, becomes a tool-name token.
- Learns contexts of orders 1 through `ngramOrder` (max 3) and predicts with backoff to shorter contexts when count and share meet `sequenceMinCount` and `sequenceMinConfidence`.
- Schedules a single read-only prefetch when the predicted next token is a read with a path different from the just-observed read.
- Bounds predictor sessions by `maxDraftSessions` and learned edges by a fixed 512 per session; context-total keys are not separately pruned and can accumulate until session eviction or restart. Speculative calls do not train the model.

**Streaming tool-call prefetch**

- Buffers `agent/assistant-stream` `tool-call-delta` name/argument fragments per session, attempt, and block index.
- When the accumulated name is `read` and a closed non-empty `file_path` JSON string appears, schedules a read-only prefetch for that path under a per-call job key; handles escaped strings and full-JSON parses.
- Uses `block-end` `tool-call` arguments as fallback.
- Cancels attempt jobs on `outcome.kind === "abandoned"`; cleared buffers on other ends; committed attempts may let jobs finish and feed the cache.
- Session disposal cancels stream jobs and removes associated buffers.

**Diagnostics and configuration**

- `GET /api/speculative/stats` returns `version`, feature switches, reuse counters, `draft`/`history`/`sequence` session counts, and per-prefetcher counters or `null`; no paths, draft text, or session ids.
- Full 0.2.0 config surface in `readConfig`: `enabled`, `maxEntries`, `ttlMs`, `maxFileBytes`, `maxValueChars`, `draftEnabled`, `maxCandidates`, `maxDraftChars`, `maxDraftSessions`, `prefetchEnabled`, `maxPrefetch`, `prefetchTimeoutMs`, `historyEnabled`, `historyLimit`, `historyPerSession`, `sequenceEnabled`, `sequenceMinCount`, `sequenceMinConfidence`, `ngramOrder`, `streamPrefetchEnabled`, `graphEnabled`, `auditFile`.
- Optional local JSONL diagnostic audit; relative `auditFile` paths resolve under the plugin directory's `.state/`. The shipped bundle preset uses `reuse-audit.jsonl`; `readConfig` falls back to `""` (disabled).

**Project and licensing**

- Added standard MIT `LICENSE` with copyright `2026 dsh-speculative contributors`.
- Rewrote `README.md` for open-source users and added `CONTRIBUTING.md`, `docs/ARCHITECTURE.md`, `docs/ROADMAP.md`, and updated `docs/DETAIL.md`.
- Documented installation through DSH Plugins as a local directory/local bundle (no npm install or registry step is required).

### Known boundaries in 0.2.0

- **Memory-only:** cache entries, draft records, read history, n-gram state, stream buffers, active jobs, and counters are lost on restart. Only the optional audit file persists.
- **Read-only:** no write tools or write prewarming; only `read` is executed speculatively. No MCP or Skills prewarming and no network prefetch.
- **Hints only:** `workspace.resolve`, `files.list`, `git.log`, and `files.search` are never actually executed; graph tasks are `planned` data only. No actual Git log or file-list prefetch exists.
- **Local host:** reuse ignores remote execution hosts. Relative reads require the working-directory service; prefetch requires a cwd. No realpath/symlink resolution is used for containment or cache identity; path checks are lexical/normalized.
- **Verification window:** a file changing during the original read or after the SHA-256 verification read is outside the guarantee. Files above `maxFileBytes` or values above `maxValueChars` serialized bytes are not cached.
- **No Dashboard UI:** stats are raw JSON only.
- **Draft limitations:** cursor position and input-method composition state are not read; rules are keyword/path heuristics; Client cap is a fixed 8192 characters independent of Host `maxDraftChars`.
- **History recording:** real reads enter the in-memory recent list while the plugin is enabled; `historyEnabled` gates only whether those entries are proposed as candidates.
- **Best-effort prediction:** n-gram prediction needs repeated real observations and may be wrong; stream prefetch fires on the first closed `file_path` string and may prefetch a file the call never uses; prefetched data may expire or be discarded unused.
- **Metadata bounds are not uniform:** the fixed 512-edge cap covers n-gram learned edges; n-gram context-total keys and per-session stream job keys have no separate numeric cap and accumulate until session eviction/disposal or restart. The optional audit file grows by append.
- **Input scope:** reuse applies only to local `read`, only in the same session, only exact or covered line windows with the required arguments, and does not share across sessions. A hit still reads file bytes to compute SHA-256 and does not re-emit a filesystem observation event.
- **No performance claims:** this preview states no benchmark, hit-rate, latency, token-savings, or user figures. No online threshold tuning or graph execution is implemented.
- **Roadmap status:** framework only for many later areas; see [docs/ROADMAP.md](docs/ROADMAP.md) for which layers are present (intent-graph layer, partial prediction work, streaming prerequisite) versus planned.

### Validation

Release-preparation validation on Node v24.19.0:

```bash
node --test "test/*.test.mjs"
```

Result: 49 tests, 49 passed, 0 failed. Tests use temporary directories and synthetic inputs only. This is a test-suite result, not a performance benchmark.
