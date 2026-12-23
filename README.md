# dsh-speculative

Local, read-only speculative acceleration for DeepSeek Harness (DSH).

**Status:** 0.2.0 — first public preview. Open source under the MIT License. The bundle targets DSH `^0.3.0-rc.2` (`package.json` → `engines.dsh`).

`dsh-speculative` is a DSH Host + Client bundle. It serves a verified, already-read file result when a qualifying local `read` repeats, and it may prefetch files that the current draft, a session's tool history, or an in-progress tool call makes likely to be read next. Prediction, storage, and execution stay local and bounded. Every optimization is best-effort: cache errors and failed prefetches fall back to the real tool call or disappear without affecting it.

This preview makes no benchmark or speedup claims. It is not a model, agent, write path, MCP/Skills prewarmer, or dashboard.

## Capabilities in 0.2.0

### Verified `read` result reuse

A successful real `read` can be stored for the session that performed it. The record contains the structured tool result `value`, the file's SHA-256, the canonical call arguments, and a fingerprint of the tool definition (name, description, parameters, output schema, and host fields). A later `read` uses the record without executing the tool when all of these hold:

- the call is `read`, targets the local execution host (`exec.host === undefined`), and belongs to a non-empty session id;
- the requested path is absolute, or a relative path is resolved through the session working directory, and the normalized request matches the recorded path (case-insensitive on Windows);
- the file's current bytes are a regular file no larger than `maxFileBytes`, and their SHA-256 still equals the recorded version;
- the tool definition fingerprint and canonical arguments are identical, **or** the requested line interval is fully covered by the recorded window, `limit` is explicit, and the projected `value` can be formed with the same shape (`path`, `offset`, `lines`, `totalLines`).

A hit still reads the file's bytes to recompute the SHA-256; it avoids re-executing the `read` tool. The wrapper returns only `{ isError: false, value }`; the Host's tool pipeline renders content and presentation metadata and logs the call like any other ordinary tool result. No filesystem observation event is re-emitted.

The cache is an in-memory LRU keyed by session, tool, requested path, definition fingerprint, and canonical arguments. Entries expire `ttlMs` after insertion. Failures, `concludesTurn: true` results, and results with a non-empty `additionalContexts` are never cached. Serialized `value` payloads above `maxValueChars` UTF-8 bytes are rejected. A cache lookup or population error never changes the result of the real call.

### Client draft probe

`client.js` registers a headless component in the `conversation.composer.dock` slot (`id: "dsh-speculative-draft"`, `order: 100`). It reads `draft`, `draftRev`, and `phase` from the composer's published input state through the slot's `useInput` hook and sends a same-origin `POST /api/speculative/draft` with:

```json
{ "sessionId": "…", "instanceId": "…", "revision": 0, "phase": "plain", "text": "…" }
```

- After a change, an eligible `plain` draft waits 350 ms before sending. Eligibility means `draft.trim().length >= 4`.
- The Client hard-caps the raw draft at 8192 characters. It does not know the Host's `maxDraftChars`; the Host applies its own cap independently.
- A draft that is ineligible, or any phase other than `plain` (sent as `phase: "busy"`), produces an empty `text` clear immediately (0 ms delay).
- Identical consecutive payloads are not re-sent. A non-OK response or failed fetch resets the dedupe state so a later state change can retry.
- The probe renders nothing and never posts to any route other than the Host draft route. Draft text is not written to disk, the session log, the audit file, or a remote model.

### Host draft route and memory store

`POST /api/speculative/draft` exists only when `draftEnabled` is true and the Host connection exposes `connection.fetch.register`. The route runs through the Host connection; the Client calls it with `credentials: "same-origin"`. The plugin adds no separate authentication layer.

`DraftStore` keeps one latest record per session in memory, bounded by `maxDraftSessions`:

- `sessionId` must be a non-empty string of at most 128 characters. A non-object request body returns HTTP 400 `{ "ok": false, "error": "bad-request" }`; invalid session input returns HTTP 200 `{ "ok": false, "reason": "bad-session" }`.
- `phase` is `"plain"` only when explicitly `"plain"`; every other value is normalized to `"busy"`. Text is retained only in the plain phase and is truncated to `maxDraftChars`. Leaving the plain phase clears stored text, candidates, and graph.
- A lower `revision` from the same `instanceId` is rejected with HTTP 200 `{ "ok": false, "reason": "stale-revision" }` and does not modify the record. A different page instance may replace the record. A repeat with the same instance, revision, phase, and text returns `unchanged: true` without re-auditing or rescheduling work.
- The route returns `ok`, `accepted`, `unchanged`, `revision`, `phase`, candidate summaries (`id`, `capability`, `title`, `confidence`), and a compact graph summary when one was built. Candidate arguments and the full stored graph are not included in the response.

### Rule candidates

For plain drafts of at least 4 trimmed characters, keyword and path rules derive up to three read-only hints. These are data, not executed work.

| Candidate | Signal | Arguments | Confidence |
|---|---|---|---:|
| `workspace.resolve` | project or Git language | `{}` | `0.5` |
| `files.list` | project language | `{ "path": "." }` | `0.5` |
| `git.log` | Git language | `{ "limit": 20 }` | `0.65` with a recent/latest cue, otherwise `0.55` |
| `file.read` | explicit path in the draft (at most two unique paths) | `{ "path": "<detected path>" }` | `0.7` |
| `files.search` | search language, no explicit path, and no Git language | `{ "query": "<first 80 characters>" }` | `0.4` |

Project cues include 项目, 仓库, 工程, 代码库, repo, repository. Git cues include 提交, 历史, commit, git log, revision. Search cues include 搜索, 查找, grep, find. Explicit paths may be Windows drive paths, Unix-style paths with an extension, or relative paths with a recognized extension. Candidates are deduplicated, sorted by descending confidence, and capped. Rule-based derivation itself never returns more than three candidates.

### Recent-read (follow-up) candidates

A bounded per-session list records files touched by real, non-speculative `read` calls that reached path resolution. Cache hits and failed reads count as real calls; speculative prefetch reads are excluded. The list is recency-ordered, deduplicated, and bounded by `historyPerSession`; the number of session lists is bounded by `maxDraftSessions`.

When `historyEnabled` is true and a plain draft has no explicit recognized file path, a follow-up cue (继续, 接着, 下一步, 然后, 再看, 再检查, 刚才, 之前, 同样, 还是, 又来) or a project-review cue (project language plus 检查/分析/审查/看看/问题/review/check/bug) turns recent files into low-confidence `file.read` candidates (`confidence: 0.55`, `source: "history"`). At most `min(historyLimit, 2)` files are proposed. They merge with rule candidates by `id` and arguments, sort by confidence, and obey `maxCandidates`.

History recording is wired to the reuse wrapper whenever the Host plugin is enabled. `historyEnabled: false` stops historical files from being proposed as candidates; it does not erase already-recorded in-memory history.

### Intent graph

When `graphEnabled` is true and a plain draft has candidates, the Host builds and stores a branch/task graph on the draft record and returns its summary. It does not execute anything.

- Branches are `project`, `git`, `file`, `followup`, and `search` (plus `rule` for unmapped candidates).
- Branch probabilities are fixed: `project: 0.5`, `git: 0.65` with a recent/latest cue or `0.55` otherwise, `file: 0.7`, `followup: 0.55`, `search: 0.4`.
- A task is keyed by capability plus canonical arguments. If several branches reach the same task, its probability is the joint probability `1 - Π(1 - p_branch)`, rounded to three decimals. With a recent/latest Git cue, a `workspace.resolve` task shared by project and Git branches therefore has probability `1 - (1 - 0.5)(1 - 0.65) = 0.825`.
- `files.list` and `git.log` tasks receive a dependency on the `workspace.resolve` task when that task exists. Every task is stored with status `planned`.
- The draft response includes only branch ids/probabilities and, for each task, `id`, `capability`, `probability`, `branches`, and `dependencies`.

### Guarded read-only prefetch

`prefetchEnabled` is the master gate for all prefetch activity. When true, the Host can schedule prefetch from three sources: draft `file.read` candidates, predicted next reads from the tool n-gram model, and closed `file_path` arguments seen in the assistant stream. Each source uses its own prefetcher instance so counters and cancellation keys stay separate.

Common execution rules:

- Only candidates with capability `file.read` and a non-empty path string are considered. `workspace.resolve`, `files.list`, `git.log`, `files.search`, graph tasks, writes, network access, MCP, and Skills are never executed by this plugin.
- A new schedule on the same job key aborts the previous active job for that key. Jobs run with an `AbortController` combined with a `prefetchTimeoutMs` timeout.
- The session's working directory is obtained with `workingDirectory.ensure(agent, signal)`. Without a valid cwd, agent, tools registry, or `read` definition, no read is executed. A raw absolute path is normalized; a relative path is resolved with `path.resolve(cwd, raw)`. Paths failing a lexical containment check are skipped; when no target survives, the job is counted as `filtered`.
- Reads are invoked as `tools.execute({ calls, signal, maxParallelToolCalls: 1, agent })` inside `speculation.run({ agentId: agent.id })`, with `log` and `toolStep` omitted. They therefore do not become session call/result events, and the plugin itself never appends session events.
- A successful prefetched result is written to the same in-memory, session-scoped reuse cache through `recordResult`. It can serve a later real read by that session. Prefetch writes do not emit the ordinary `store` audit event, but they do increment `reuse.stores` and affect the `reuse.entries` count; prefetcher outcomes are tracked separately.
- New draft work, leaving the plain phase, a timeout, or session disposal aborts the affected job. Results that return after manual cancellation are reported as `stale` and are not recorded.

The speculation guard is installed with prepend priority only when `prefetchEnabled` is true:

- On `tools/pre-execute`, for calls inside a speculation scope matching the same agent id: any name other than `read` is denied (`SPEC_NOT_ALLOWED`); for `read`, an `ask` decision is converted to a denial (`SPEC_APPROVAL_REQUIRED`). Prefetch never opens an approval prompt.
- On `approval/request`, a request from the same speculative agent scope receives `"rejected"`.

### Tool n-gram prediction

With `prefetchEnabled` and `sequenceEnabled` true, the Host observes real `tools/result` events that carry a defined `toolStep` and are not inside a speculation scope.

- A successful `read` (with `isError === false` and a non-empty `value.path`) becomes a read token carrying that path. Every other result, including a failed read, becomes a tool-name token.
- The predictor learns contexts of order 1 through `ngramOrder` (maximum 3) over the last tokens in that session. It predicts by trying the longest context first and backing off to shorter contexts. The best next token must have count at least `sequenceMinCount` and share `count / total` at least `sequenceMinConfidence`.
- A prediction schedules one read-only prefetch only when the next token is a read with a path, and only when that path differs from the read just observed. Only `tools/result` observations update counts; speculative reads and calls without `toolStep` do not.
- Sessions and learned edges are bounded. Sessions are evicted oldest-first beyond `maxDraftSessions`; each session keeps at most 512 learned edges by dropping the lowest-count edge when over budget, and keeps only the last `ngramOrder` tokens. The 512 cap applies to learned edges; context-total keys are not separately pruned and can accumulate in a long-lived session until eviction or restart. Settings are static thresholds; no online tuning is implemented.

### Streaming tool-call prefetch

With `prefetchEnabled` and `streamPrefetchEnabled` true, the Host listens to `agent/assistant-stream`.

- Deltas accumulate per session, attempt, and block index. A `tool-call-delta` contributes its name and `argumentsDelta` to that call slot. Once the accumulated name is exactly `read`, the parser looks for a complete, closed JSON string value for the `file_path` field. A full parse is tried first; if the arguments are still partial, a scanner extracts a closed `file_path` string, including escaped characters.
- The first closed `file_path` seen for a call schedules one read-only prefetch under a per-call job key (`stream:<sessionId>:<attemptId>:<index>`). Rescheduling the same call key cancels its prior active job. A `block-end` tool-call block named `read` with string arguments is the fallback and replaces the accumulated arguments for that slot.
- An `end` frame with `outcome.kind === "abandoned"` cancels all jobs buffered for that attempt and discards its state. Committed or otherwise non-abandoned attempts discard their buffers but leave jobs running so a prefetched file can serve the real call. Session disposal cancels outstanding stream jobs and removes related buffers.
- Early extraction is a heuristic: a path may be prefetched from arguments that later fail validation or belong to a call the model does not execute. It still passes through the same cwd filter and guard.

### Stats endpoint

When the Host connection exposes `connection.fetch.register`, `GET /api/speculative/stats` returns a same-origin JSON snapshot with `Cache-Control: no-store`. It contains aggregate data only:

- `version`: package version string;
- `features`: `draftEnabled`, `prefetchEnabled`, `sequenceEnabled`, `streamPrefetchEnabled`, `historyEnabled`, `graphEnabled`;
- `reuse`: `entries`, `lookups`, `exactHits`, `rangeHits`, `misses`, `stores`, `staleDrops`;
- `draft`, `history`, `sequence`: each with `sessions`;
- `prefetch`, `sequencePrefetch`, `streamPrefetch`: each either `null` (disabled) or counters `scheduled`, `stored`, `skipped`, `filtered`, `stale`, `failed`, `cancelled`, `error`, plus `active`.

There are no file paths, draft texts, or session identifiers in the response. This is a JSON endpoint for a future dashboard, not a UI.

## Install

1. Verify that the DSH installation satisfies `engines.dsh: "^0.3.0-rc.2"`.
2. Clone or download this repository and keep the local directory intact.
3. In DSH, open **Plugins** and add the checkout directory as a **local directory / local bundle**. Choose the repository root, which contains `package.json` and `cordis.patch.yml`.
4. The bundle's actual local package name is `@local/dsh-speculative`. Its patch inserts one Host plugin row: id `dsh-speculative`, name `@local/dsh-speculative`, with the configuration preset from `cordis.patch.yml`. The package's `dsh.client` metadata loads the Client module for the web platform.
5. Adjust configuration on that Host plugin row. Setting `enabled: false` makes the Host `apply` return before creating any cache, routes, guards, listeners, or prefetchers. Removing the bundle removes both the Host and Client halves.

There is no separate build step for the plugin and no third-party runtime dependency declared in `package.json`. Local development and tests use Node 24's built-in modules.

To disable only the diagnostic audit file, set `auditFile: ""`. The shipped bundle preset sets `auditFile: "reuse-audit.jsonl"`, which resolves under the plugin directory's `.state/` folder.

## Configuration

Defaults and acceptance ranges come from `readConfig` in `index.js`. Invalid, non-integer, or out-of-range numeric values fall back to the listed default. Boolean switches are disabled only by an explicit `false`.

| Key | Default | Accepted values | Effect |
|---|---:|---|---|
| `enabled` | `true` | boolean; `false` disables | Master Host switch. `false` returns immediately from `apply`. |
| `maxEntries` | `512` | integer 1–100000 | Reuse cache capacity. |
| `ttlMs` | `600000` | integer 1000–86400000 | Entry lifetime measured from insertion. |
| `maxFileBytes` | `4194304` | integer 1–2147483647 | Files above this size are not versioned or cached. |
| `maxValueChars` | `524288` | integer 1–2147483647 | Cap on the UTF-8 byte length of the serialized read `value`. |
| `draftEnabled` | `true` | boolean; `false` disables | Create `DraftStore`, process draft inputs, and register the draft route. |
| `maxCandidates` | `3` | integer 1–20 | Overall cap on merged candidates stored and returned per draft. Rule derivation alone still yields at most three. |
| `maxDraftChars` | `8192` | integer 1–65536 | Host-side truncation of plain-phase draft text kept in memory. The Client's 8192 cap is separate and fixed. |
| `maxDraftSessions` | `64` | integer 1–1024 | Maximum sessions in `DraftStore`, `ReadHistory`, and the n-gram predictor. |
| `prefetchEnabled` | `true` | boolean; `false` disables | Master gate for draft, sequence, and stream prefetchers, the speculation guard, and their event wiring. |
| `maxPrefetch` | `2` | integer 1–8 | Maximum `file.read` targets per draft prefetch job. Sequence and stream prefetchers each use one target. |
| `prefetchTimeoutMs` | `3000` | integer 200–60000 | Timeout for each prefetch job. |
| `historyEnabled` | `true` | boolean; `false` disables | Offer recent files as follow-up candidates. Recording still occurs while reuse is active. |
| `historyLimit` | `2` | integer 1–8 | Recent files requested per follow-up draft; historical candidate derivation caps the list at two. |
| `historyPerSession` | `16` | integer 1–256 | Maximum files kept in one session's recent-read list. |
| `sequenceEnabled` | `true` | boolean; `false` disables | Learn per-session tool n-grams and prefetch predicted reads. Effective only with `prefetchEnabled`. |
| `sequenceMinCount` | `2` | integer 1–100 | Minimum count of the best next token for a prediction. |
| `sequenceMinConfidence` | `0.5` | finite number 0–1 | Minimum `best.count / total` for a prediction. |
| `ngramOrder` | `2` | integer 1–3 | Longest learned/predicted context order, with backoff to shorter orders. |
| `streamPrefetchEnabled` | `true` | boolean; `false` disables | Buffer streamed tool-call arguments and prefetch closed `read` `file_path` values. Effective only with `prefetchEnabled`. |
| `graphEnabled` | `true` | boolean; `false` disables | Build and store the intent graph for plain drafts with candidates. |
| `auditFile` | `""` (`readConfig`); bundle preset `"reuse-audit.jsonl"` | string | Empty disables audit output. A non-empty relative path resolves under the plugin directory's `.state/`; an absolute path is used as given. |

## Privacy, locality, and safety boundaries

- **Memory-only runtime state.** Reuse entries, draft records, read history, n-gram tables, stream buffers, active jobs, and counters are held in process memory. Restarting the Host loses them; the cache starts cold. The only optional persistent output is the diagnostic audit file.
- **Read-only.** The plugin implements no writes. Only `read` can be prefetched. Prefetch calls omit `log` and `toolStep`; speculative work does not write session events or session logs. A real call served from cache is returned through the ordinary `tools/execute` path and is logged by the Host like any other tool result.
- **Draft handling.** Draft text lives only in `DraftStore` in Host memory, is sliced to `maxDraftChars`, and is cleared when the phase leaves `plain` or the session record is evicted. It is never stored in the session log, the audit file, or sent to a remote model. The draft HTTP response and stats endpoint contain no draft text. Draft hints are not executed; only `file.read` candidates may enter read-only prefetch.
- **Diagnostic audit disclosure.** When `auditFile` is non-empty, the plugin appends JSONL locally with a serialized write chain; write errors are ignored. `store`, `hit`, and `stale` events include the requested file path plus offsets/line counts, but never file contents. Draft events record only phase, revision, character count, candidate ids, and timestamp. N-gram, stream, and prefetch events record only a 12-hex-character SHA-256 target prefix (not the raw path), counts, confidence, outcome, reason, and timing where applicable. The audit file is local; treat it as diagnostic metadata.
- **Local execution only for reuse.** Calls targeting a remote host (`exec.host !== undefined`) are passed through to the original tool with no hit, history entry, or cache write. The prefetcher runs only through the Host's local `tools.execute` path.
- **Path resolution.** Real reads accept absolute paths directly or resolve relative paths through `workingDirectory.ensure`; if resolution is unavailable, the call passes through. Prefetch always resolves against the session cwd. Prefetch containment is a lexical `path.resolve`/`path.relative` check and does not resolve symlinks or call a realpath function; a symlinked component is not treated as a separate boundary. Reuse path matching compares normalized requested and returned paths (case-insensitive on Windows) and does not unify symlink aliases.
- **Verification window.** SHA-256 is computed from the file's current bytes before a hit. A file that changes during the original read call or after the verification read is outside the guarantee. Files larger than `maxFileBytes` or values above `maxValueChars` bytes are not cached.
- **Fail-open behavior.** Lookup errors, cache population errors, history-record errors, and audit errors never alter a real tool call's outcome. Prefetch failure is confined to its own counters/audit and never blocks the real call. The speculation guard denies rather than escalating to a prompt when a speculative read would need approval.

## Known limits and non-goals

- **No Dashboard UI.** `/api/speculative/stats` returns raw JSON for a future dashboard; no visual interface is included.
- **No write operations.** There is no write, edit, delete, shell, or arbitrary tool prewarming.
- **No MCP or Skills prewarming.** The plugin does not warm MCP resources or Skills. Prefetch executes only `read`.
- **No actual `git.log`, `files.list`, `files.search`, or `workspace.resolve` execution.** They exist only as rule candidates or planned graph tasks. In particular, `git.log` and `files.list` are never run to satisfy a hint.
- **No cache sharing across sessions or restarts.** Records are scoped to the session that performed the original read. Sessions do not share hits; an audit file is not reloaded.
- **Reuse is `read`-only and structured-value-only.** The incoming arguments and returned `value` must pass shape checks. The plugin does not cache rendered content, presentation metadata, errors, turn-concluding results, or results with additional contexts.
- **Relative reuse depends on the working-directory service.** Without `workingDirectory.ensure`, relative reads are not eligible (the absolute-only path still works). Prefetch without cwd is skipped.
- **Input state is limited.** Cursor position and input-method composition state are not part of the published `InputState` read by the Client probe; candidates rely only on draft text, phase, revision, and session history. Candidate generation is keyword/path heuristics, not semantic understanding.
- **Prediction is heuristic and best-effort.** N-gram predictions need enough repeated real results and can be wrong. Stream prefetch triggers on the first closed `file_path` string and may read a file the call never uses. Prefetched data expires or is discarded if the draft is not sent or the model does not read a covered window; it can have no user-visible effect.
- **Path filtering is lexical.** Symlinks are not resolved for containment; `isInside` operates on normalized absolute paths. `maxFileBytes` governs cache versioning, not whether the original tool may read a large file.
- **TTL is fixed from insertion.** Hits move an entry in recency order but do not extend its TTL. Expired entries are removed lazily during candidate lookup or by capacity eviction on insertion.
- **Per-session metadata is not uniformly capped.** N-gram learned edges are capped at 512 per session, but distinct context-total keys and the per-session stream job-key registry can grow with activity in a long-lived session until session eviction/disposal or Host restart. The optional audit file also grows by append while enabled.
- **No performance guarantees.** No benchmark, hit-rate, latency, token-savings, or user-count figures are claimed. Benefits depend on whether a later request reads a covered window of the same unchanged file in the same session.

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

The 0.2.0 suite contains 49 tests. During release preparation it was verified on Node v24.19.0 with 49 passed, 0 failed. Tests use temporary directories and synthetic fixtures only. See [CONTRIBUTING.md](CONTRIBUTING.md) for change guidelines.

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — Host/Client structure, DSH integration points, data flow, state bounds, and invariants.
- [docs/DETAIL.md](docs/DETAIL.md) — behavioral and wire-level reference for reuse decisions, draft payloads, prefetch outcomes, prediction, streaming extraction, and audit events.
- [docs/ROADMAP.md](docs/ROADMAP.md) — V0.0–V1.0 milestones with current progress.
- [CHANGELOG.md](CHANGELOG.md) — 0.2.0 preview contents and known boundaries.
- [CONTRIBUTING.md](CONTRIBUTING.md) — development, tests, documentation, and review expectations.
- [SECURITY.md](SECURITY.md) — private vulnerability reporting and the security model in brief.

## License

MIT. See [LICENSE](LICENSE). Copyright (c) 2026 dsh-speculative contributors.
