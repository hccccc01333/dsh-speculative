# Contributing to dsh-speculative

Thanks for helping improve `dsh-speculative`. The project is a small, local-first DSH Host + Client bundle. Contributions are expected to keep it read-only, bounded, privacy-preserving, and easy to audit.

This guide applies to the 0.2.0 preview and later versions unless a release note says otherwise.

## Before changing code

Read these first:

- [README.md](README.md) — user-facing capabilities, configuration, and known limits.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — Host/Client split, hooks, state, and invariants.
- [docs/DETAIL.md](docs/DETAIL.md) — wire contracts, validation rules, counters, and audit events.
- [docs/ROADMAP.md](docs/ROADMAP.md) — current progress and planned direction.

If a change would alter behavior, a route body, an audit field, a configured default/range, or a boundary listed in the README, update those documents in the same contribution. If it is a new capability rather than a bug fix, explain which roadmap item or invariant it serves.

## Development environment

- Node 24 is required for local development and tests. The repository uses ES modules and built-in Node APIs; there is no build step and no package-manager install step is needed for the plugin.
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

The 0.2.0 preview suite has 49 tests and uses only synthetic fixtures and temporary directories. Tests must not require network access, real DSH user sessions, real user files, credentials, or external services. Clean up temporary directories with `t.after(...)` as the existing tests do.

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
- Fail open for real tool calls: lookup, cache-write, history, and audit errors must not change a real tool result. Prefetch failures stay confined to prefetch counters/audit.
- Never append session events from speculative paths. Prefetch calls to `tools.execute` omit `log` and `toolStep` and run inside `speculation.run`; preserve these properties.
- Do not execute non-`read` capabilities speculatively. `workspace.resolve`, `files.list`, `git.log`, and `files.search` are metadata/graph hints only in 0.2.0. Any proposal to broaden execution needs a design discussion and docs update before code.
- Keep path filters and guards conservative. Cwd containment is lexical (`path.resolve`/`path.relative`), not a realpath boundary; do not silently claim otherwise. If you change path handling, add tests for `..`, absolute targets, sibling-prefix directories, and Windows case behavior.
- Treat drafts, streamed arguments, and tool results as untrusted input. Bound strings, validate shapes, and avoid unbounded buffering.
- Keep helper callbacks defensive where they can influence a real call's outcome (see `onRead` and cache population in `src/reuse.js`).

### Client (`client.js`)

- Keep the module in the loader format (`window.__ModuleLoader__.load(...)`) expected by DSH.
- The probe stays headless and has one network responsibility: posting the debounced snapshot to `/api/speculative/draft` with `credentials: 'same-origin'`.
- Do not read or transmit cursor position, input-method state, or anything beyond the documented `draft`, `draftRev`, and `phase` selectors without an explicit privacy and contract update.
- Keep the Client cap (currently 8192 characters) and Host `maxDraftChars` clearly distinguished in docs and tests. If the Client cap becomes configurable, document the delivery mechanism rather than assuming it follows Host config.
- Preserve clear-on-non-plain behavior and the dedupe/retry reset semantics unless a change is intentional and documented.

### Privacy and diagnostics

- Draft text must never appear in the session log, audit file, stats response, or route response, and must never be sent to a remote model.
- Do not add file contents to audit, metrics, errors, or counters.
- Draft audit events stay limited to phase, revision, character count, candidate ids, and timestamp.
- Prefetch/stream/n-gram audit targets stay hashed (12-hex-character SHA-256 prefix). Reuse store/hit/stale events intentionally carry the requested path and line metadata; document any change to that disclosure.
- Stats stay aggregate-only: no paths, draft text, or session identifiers.
- Tests should assert absence of draft text and raw prefetch paths where relevant (see existing draft, prefetch, and wiring tests).

### Documentation and changelog

- Write in English for README, CONTRIBUTING, CHANGELOG, and roadmap/architecture docs. Keep necessary Chinese terms where they describe actual UI or pattern keywords.
- Describe implemented behavior and observable contracts, not aspirations, measured speedups, or benchmark claims. Do not invent user counts, hit rates, latency improvements, or citations.
- Installation docs must reflect the real route: add the local directory/bundle through DSH Plugins. Until public hosting exists, say "this repository (to be published)" rather than fabricating a remote address or package-registry entry.
- Keep README, `docs/DETAIL.md`, `docs/ARCHITECTURE.md`, defaults in `readConfig`, and the `cordis.patch.yml` preset consistent.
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
- [ ] Speculative execution remains `read`-only and cwd-scoped, never prompts for approval, and never writes session events.
- [ ] Draft text/file contents remain out of audit, stats, route responses, and remote transmission; prefetch targets stay hashed in prefetch/stream/n-gram audit events.
- [ ] No fabricated links, external citations, performance numbers, or claims for unimplemented capabilities are added.
- [ ] CHANGELOG/ROADMAP/README/DETAIL/ARCHITECTURE are updated when behavior or status changes.

## License

By contributing, you agree that your contributions are licensed under the MIT License in [LICENSE](LICENSE). No separate contributor license agreement is required. You retain copyright in your contributions.
