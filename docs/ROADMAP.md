# Roadmap — dsh-speculative

This roadmap covers V0.0 through V1.0 for local, read-only speculative acceleration in DeepSeek Harness. It is a planning document, not a commitment to dates, performance targets, or release contents. The only public preview described here is package version **0.2.0**. Some code for later milestone labels (V0.3, V0.4, and the V0.6 prerequisite) already ships inside that 0.2.0 preview; those labels describe work areas, not separate public releases.

Status labels used below:

- **Complete** — implemented and covered in the 0.2.0 preview.
- **Layer complete** — the named layer is implemented; it does not imply the whole future programme around it.
- **Partial** — only the listed subset exists.
- **Prerequisite complete** — enabling work exists, but the milestone itself is not finished.
- **Planned** — not implemented; direction only.
- **Historical baseline** — earlier internal baseline, not a public release.

## Progress at a glance

| Version | Theme | Current progress |
|---|---|---|
| V0.0 | Concept and contract baseline | Historical baseline; no public artifact |
| V0.1 | Verified reuse and draft signal | Historical internal baseline; carried into 0.2.0 |
| V0.2 | First public preview | **Complete** for the 0.2.0 preview |
| V0.3 | Intent-graph layer | **Layer complete** |
| V0.4 | Adaptive prediction and candidate quality | **Partial** |
| V0.5 | Operator surface and observability | **Planned** |
| V0.6 | Streaming-aware prefetch | **Prerequisite complete**; remainder planned |
| V0.7 | Broader read-only planning | **Planned** |
| V0.8 | Extensibility | **Planned** |
| V0.9 | Release-candidate hardening | **Planned** |
| V1.0 | Stable local read acceleration | **Planned** |

Only V0.2 is released as a public preview. Items not explicitly marked complete, layer complete, partial, prerequisite complete, or historical are planned and are not present in the code.

## V0.0 — Concept and contract baseline

**Status:** Historical baseline (pre-release framing; no public artifact).

Scope that later work inherited:

- Optimize only local `read` execution, using the tool's structured value as the reusable unit.
- Treat drafts and predicted tool sequences as hints, never as authority to run arbitrary tools.
- Keep state bounded and in memory.
- Fail open to the real tool call whenever verification or bookkeeping fails.
- State security and privacy boundaries explicitly rather than implying general acceleration.

No compatibility promise is attached to this baseline.

## V0.1 — Verified reuse and draft signal (internal baseline)

**Status:** Historical internal baseline; functionality carried into the 0.2.0 preview.

- Verified `read` reuse: same-session cache, SHA-256 file-version check, tool-definition fingerprint, exact and covered-range hits, LRU/TTL.
- Client draft probe: `conversation.composer.dock`, `useInput`, 350 ms debounce, ≥4 trimmed characters, immediate clear outside `plain`, 8192-character Client cap.
- Host draft ingress with session-level revision validation and memory-only draft storage.
- The old internal README called this stage V0.1. It was not a public release; the package now identifies itself as 0.2.0.

## V0.2 — First public preview (complete)

**Status:** Complete for the 0.2.0 preview.

Delivered in this preview:

- Open-source release materials: MIT `LICENSE`, rewritten `README.md`, `CONTRIBUTING.md`, `CHANGELOG.md`, `docs/ARCHITECTURE.md`, `docs/ROADMAP.md`, and updated `docs/DETAIL.md`.
- Verified local `read` reuse with absolute paths or cwd-resolved relative paths, session isolation, SHA-256 version verification, definition fingerprinting, exact/covered-range projection, bounded LRU with TTL, and real-path failure fallback.
- Client draft probe and Host `POST /api/speculative/draft` route with session-scoped in-memory `DraftStore`, package-instance revision checks, idempotent repeats, phase clearing, and text-free audit.
- Rule candidates for project/Git/file/search signals and history follow-up candidates from real reads.
- Planned intent graph with project/git/file/followup/search branches, joint task probability, and `workspace.resolve` dependencies for `files.list`/`git.log`.
- Guarded read-only prefetch for draft, tool-sequence, and streamed-call hints: `read`-only speculation, `ask → deny`, approval rejection, local cwd containment, timeout/cancellation, no `log`/`toolStep`, and cache handoff.
- Per-session tool n-gram prediction with orders 1–3 and backoff, count/confidence thresholds, bounded edges, and hashed audit targets.
- Streaming tool-call `file_path` extraction with block-end fallback and abandoned-attempt cancellation.
- Aggregate `GET /api/speculative/stats` endpoint with no paths, drafts, or session ids.
- Full configuration surface in `readConfig` and the bundle preset.
- Validation in the release-preparation environment: Node v24.19.0, `node --test "test/*.test.mjs"` → 49 tests, 49 passed, 0 failed.

The preview intentionally does **not** include a dashboard UI, write tools, MCP/Skills prewarming, or execution of `workspace.resolve`/`files.list`/`git.log`/`files.search`. These remain outside the shipped scope; later roadmap entries are direction only.

## V0.3 — Intent-graph layer (layer complete)

**Status:** Layer complete in the current 0.2.0 codebase.

Implemented:

- Per-draft branch/task graph for plain drafts with candidates.
- Branches `project`, `git`, `file`, `followup`, and `search` (and `rule` for unmapped candidates).
- Fixed branch probabilities and joint task probability `1 - Π(1 - p_branch)`, rounded to three decimals.
- Task identity by capability plus canonical arguments; shared tasks merge branch probabilities.
- `files.list` and `git.log` tasks depend on `workspace.resolve`.
- Graph stored in the draft record and returned as a compact summary; every task status is `planned`.
- No graph-driven execution: prefetch still consumes only `file.read` candidates.

Not part of the completed layer: graph scheduling, execution of planned tasks, learned branch probabilities, or a graph UI. Any such work is planned for later exploration, not promised here.

## V0.4 — Adaptive prediction and candidate quality (partial)

**Status:** Partial.

Implemented subset in 0.2.0:

- Per-session tool-token n-gram learning over orders 1 through `ngramOrder` (maximum 3), longest-to-shortest backoff.
- Static support threshold `sequenceMinCount` and confidence threshold `sequenceMinConfidence`.
- Successful `read` paths as tokens, all other tools by name; failed reads do not become path tokens.
- Partial bounding: session cap, fixed 512 learned edges per session with lowest-count edge pruning, last `maxOrder` tokens. Context-total keys are not separately pruned and can accumulate until session eviction or restart; see the V0.4 planned remainder below.
- Sequence-predicted reads feed the guarded, cwd-scoped read-only prefetcher; speculative calls do not update counts.
- Follow-up history candidates from real reads with fixed confidence `0.55`.

Planned remainder (not implemented):

- Use observed acceptance/hit outcomes as feedback to score candidate sources or adjust thresholds; 0.2.0 has only static thresholds and aggregate counters.
- Adaptive ordering or weighting across rule, history, and n-gram candidates beyond their fixed confidences and the graph probabilities.
- Richer context features beyond tool-name/read-path tokens.
- Tighter metadata bounds: pruning accumulated n-gram context-total keys and capping per-session stream job-key registries; 0.2.0 does neither.
- Reproducible quality evaluation tooling for prediction precision and wasted-prefetch rates; no such evaluation or performance claims are included in 0.2.0.

## V0.5 — Operator surface and observability (planned)

**Status:** Planned; not implemented beyond the raw stats endpoint and optional JSONL audit.

Direction:

- A dashboard UI over the stats snapshot (the 0.2.0 `/api/speculative/stats` endpoint exists only as JSON for a future consumer).
- Operator-facing controls for feature switches, bounded budgets, and visibility into cache/prefetch counters.
- Richer local diagnostics and audit inspection without exposing draft text, file contents, or session identifiers.
- Health and configuration-check views.

The current preview has no UI and no persistent metrics database. Any future operator surface must preserve the content-minimization rules: stats contain no paths/drafts/session ids, and draft text never enters the audit file.

## V0.6 — Streaming-aware prefetch (prerequisite complete)

**Status:** Prerequisite complete; the milestone as a whole remains planned and is not claimed finished.

Implemented prerequisite in 0.2.0:

- Per-session, per-attempt, per-block buffering of `tool-call-delta` name and argument fragments.
- Recognition of `read` and extraction of a closed `file_path` JSON string from partial arguments, including escapes.
- Immediate guarded read-only prefetch once the path string closes; `block-end` tool-call block as fallback.
- Per-stream-call job key with one active job; replacing the path for the same call cancels its prior active job.
- `abandoned` attempt outcome cancels that attempt's stream jobs and drops its buffers; committed attempts leave jobs to finish.
- Session disposal cleans stream jobs and buffers; during prefetch, `log` and `toolStep` remain omitted.

Planned remainder (not implemented):

- Broader streamed-call support and validation beyond the current `read`/`file_path` heuristic.
- Stronger admission or confidence gating before early prefetch; currently any closed non-empty `file_path` after `name === 'read'` schedules through the common guard without waiting for the rest of the call arguments to validate.
- Coordinated lifecycle handling beyond the observed `end`/`abandoned` frame and session disposal signals, to the extent future Host APIs expose them.
- Reproducible evaluation of wasted prefetch from abandoned, invalid, or unexecuted calls.

## V0.7 — Broader read-only planning and prewarm breadth (planned)

**Status:** Planned.

Direction only:

- Evaluate whether any additional read-only capability could meet the same invariants; today the only executable speculative action is `read`.
- `workspace.resolve`, `files.list`, `git.log`, and `files.search` remain candidates/planned tasks only. No actual execution of them exists in 0.2.0.
- Investigate budgeted planning that coordinates candidate graph tasks, without weakening the read-only guard, cwd filter, cancellation, and no-session-write rules.
- Any expansion requires an explicit design covering capability allow-listing, path scope, approval semantics, logging, and privacy.

No write operations, MCP/Skills prewarming, or network prefetch are in scope for this milestone as currently framed.

## V0.8 — Extensibility (planned)

**Status:** Planned.

Direction:

- Pluggable candidate sources, predictors, or admission policies behind stable Host interfaces.
- Named configuration profiles for different workspaces or risk settings.
- Documentation and tests for extension authors, including the requirement that every extension preserves the speculation guard and content-minimization invariants.

The 0.2.0 codebase exposes configuration keys and DSH bundle hooks only; there is no public third-party predictor or candidate-source plugin API.

## V0.9 — Release-candidate hardening (planned)

**Status:** Planned.

Direction:

- Compatibility validation across supported DSH versions near the declared `^0.3.0-rc.2` target, with upgrade notes.
- Expanded unit and integration coverage for failure paths, cancellation races, Windows/POSIX path behavior, and large or unusual inputs.
- Public packaging and distribution coordinates, with the repository URL documented once available alongside the local directory/bundle installation instructions.
- Reproducible, clearly documented evaluation methodology for any future performance claims; metrics must not be invented or generalized from synthetic fixtures.
- Final privacy/security review of audit fields, routes, and speculative execution.

No performance numbers or release dates are promised.

## V1.0 — Stable local read acceleration (planned)

**Status:** Planned.

Vision for a stable release:

- A stable, documented configuration, HTTP summary, and audit-event contract with migration guidance across releases.
- Complete operating documentation, troubleshooting, and a maintained compatibility statement.
- Production-quality test coverage for verified reuse, bounded memory behavior, draft ingress, planned graphs, all prefetch sources, and failure fallback.
- Optional operator-facing observability only if it ships without compromising the privacy invariants.
- A clear scope boundary: local, memory-only, read-only acceleration with explicit non-goals. Persistent cache, write actions, and general tool execution are not implied by reaching V1.0; changing them would require a separate design and roadmap revision.

## Out of scope for the 0.2.0 preview

- No dashboard UI.
- No write operations or write prewarming.
- No MCP or Skills prewarming.
- No execution of `git.log`, `files.list`, `files.search`, or `workspace.resolve`.
- No cross-session or persistent reuse cache.
- No draft/history persistence to disk.
- No remote-model transmission of draft text.
- No benchmark, hit-rate, latency, or speedup promise.
