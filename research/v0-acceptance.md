# V0.0 Acceptance Review — DSH Speculative

Date: 2026-12-24 (Asia/Shanghai)

## Decision

**V0.0 technical gates pass.** The official interface matrix, upstream manifest, five real-environment POCs, and the V0.0 engineering foundation are complete. The Host TypeScript route is decided and proven in the installed DSH bundle: `index.js` imports the production TypeScript module `src/package-version.ts` and the reloaded plugin reports `application: applied` with no warnings. The browser Client remains JavaScript until a build/serving toolchain exists. Fresh `plugin_manager.install_bundle` remains mechanically blocked by a missing runtime pnpm path; this is an environment packaging limitation, not a TypeScript loader failure.

This acceptance covers V0.0 only. It does not claim completion of the new plan's later milestones, 300-scenario benchmarks, performance thresholds, or a full Host/Client TypeScript migration.

## Environment and baseline

- Running DSH: `0.3.0-rc.5` (Runtime.getVersion; install manifest confirms).
- Install anchor: `D:\deepseekharness\resources\app\dsh\node_modules\@deepseek-ai\dsh`.
- Profile: `desktop`.
- Repository baseline: `D:\Projects\dsh-speculative`, commit `138b94e`, local tag `v1.0.0`, package `@local/dsh-speculative@1.0.0`.
- Existing suite: 140 tests passing on Node v24.19.0 after V0.1 interaction, V0.2/V0.7 prediction (semantic+trajectory registered, engine candidates drive prefetch), V0.3 planning, V0.4 adapter/scheduler/formal-priority/git-scheduler/V0.4 demo, V0.5 transaction/final-intent/rollback, V0.6 event/parallel-read-prefetch, V0.8 adaptive controller wired, V0.9 diagnostics recorder and 300-scenario catalog foundations.
- Live audit evidence: `.state/reuse-audit.jsonl` (gitignored). Snapshot counts: 2546 events before POC-05, remained 2564 after the disable-read wait (in-flight activity had settled), and reached 2568 after re-enable and a real read.

## Gate checklist

| V0.0 gate | Evidence | Result |
|---|---|---|
| Official source and interface review (`SPEC-0001`) | `research/dsh-interface-matrix.md`, `research/v0-source-review.md` | Pass. Installed rc.5 packages and consumed contracts verified with file:line evidence; `dsh-agent-spine-demo` absent and explicitly not depended on. |
| Five real-environment POCs (`SPEC-0003..0006`) | `research/poc-report.md` | 5/5 pass with documented limits: POC-01 input state, POC-02 guarded tool execution, POC-03 cached tool reuse, POC-04 cancellation/invalidation test-backed, POC-05 live disable/read/re-enable. |
| Upstream technology and license review (`SPEC-0002`) | `research/upstream-manifest.yaml`, `research/license-audit.md` | Review complete with pending items: 15/15 identities/entry points checked, 8 verified overall, 7 pending official code/license. Four primary code licenses verified MIT; no upstream code imported. |
| Engineering initialization (`SPEC-0007`) | `research/v0-engineering-decision.md`, `research/v0-task-tracking.yaml`, `index.js`, `src/package-version.ts` | Pass for V0.0 foundation. Research/tracking scaffold and baseline mapping exist; Host TypeScript route accepted and live-loaded; Client stays JavaScript; fresh-install pnpm blocker recorded separately. No placeholder TS modules created. |
| V0.0 acceptance record (`SPEC-0008`) | This file + `research/poc-report.md` | Completed with conditions. |

## Key findings that bind later work

1. **Use public bundle contracts only.** `ctx.tools`, `tools/execute`, `tools/pre-execute`, `tools/result`, `agent/assistant-stream`, `agent/disposed`, `workingDirectory`, `fs`, `connection.fetch.register`, and Client slots are source-verified against rc.5. The plan's `dsh-agent-spine-demo` does not exist in this installation; do not depend on it. `dsh-agent-loop` is the installed driver and `dsh-sdk-minimal` is composition guidance, not an API-equivalent replacement.
2. **`InputState` has no cursor/IME composition.** Published state exposes `draft`, `draftRev`, and five-phase `phase`. Cursor and IME composition events from the new plan need an official extension point or must be scoped out; do not fabricate them.
3. **Speculative scope is process-local.** AsyncLocalStorage context and the tools guard were verified in this local runtime and mocks, not across Worker/process/remote transports. Cross-process execution requires a new explicit capability/authorization design.
4. **MCP is available only as ordinary tools.** The installed MCP client does not propagate a reliable read-only hint to tool definitions. Do not auto-speculate MCP tools merely because they exist. The explicit read-only MCP resource tools are not currently used by the prototype.
5. **Session persistence is not a prediction cache.** `dsh-session-data-persisted` is a session event-log provider. Prediction history/cache must use a separate adapter or local store.
6. **Version compatibility is evidence-bounded.** `^0.3.0-rc.2` accepts `0.3.0-rc.5` under DSH's prerelease semver rule, and rc.5 source supports the consumed contracts. rc.2/rc.3/rc.4 and remote hosts were not exercised.
7. **No upstream code has been ported.** The manifest records what may be reused and what remains pending. Local intent graph, feedback weights, and SHA-256 checks are not evidence of an imported LLMCompiler scheduler, contextual bandit, or content-addressed store.

## SPEC-0003 integration decision

Continue with the DSH-native Host + Client bundle architecture:

- Host entry `index.js` imports only public DSH services/events and the existing local modules.
- Client entry registers only through `ctx.slots.inject/register` in published slots; it has no standalone client.
- File and git prefetch remain allow-listed local read-only actions; speculative results are revalidated before reuse.
- Persistence, TypeScript build outputs, and future module boundaries must remain inside the bundle workspace; do not write into the DSH profile or installation.

## Conditions before implementing V0.1

1. **TypeScript engineering route (Host decided, Client/type-check deferred).** Host modules use erasable TypeScript executed by Node/Electron 24 native type stripping; `index.js` remains the entry shim and `src/package-version.ts` is the first production TS module. New/modified Host modules should follow this route; avoid enums/namespaces/parameter properties. The browser Client remains JavaScript until a reproducible build/serving route exists; no `tsconfig.json`/type-checker is configured yet. Fresh bundle installation is separately blocked by the environment's missing `D:\deepseekharness\resources\runtime\primary-runtime\dependencies\pnpm\bin\pnpm.mjs` path (the parent directory is absent); the existing linked bundle reload works without pnpm. Repairing that runtime path is required for fresh-install testing, not for Host TS execution.
2. **Interaction event envelope mapping.** Define how `draft.changed`, `draft.submitted`, `agent.started`, `tool.*` map to existing hooks. Mark `draft.composition.started/ended` as unavailable until an official input API exists.
3. **Upstream license policy.** Only UP-002/004/007/009 have verified MIT project code, and even those require code-level review before import. Pending items (UP-001/003/005/006/008/010/011) should not have code copied; UP-006 requires particular care (CC-BY-NC-ND paper; unofficial third-party repo not official code). Generic techniques UP-012..015 have reference-only verification.
4. **Prediction-history storage choice.** Define a local adapter (DSH storage if suitable, otherwise a separate SQLite/local-file design) without writing raw drafts or sensitive tool arguments by default.
5. **Benchmark plan.** The 300-scenario paired experiment design is not built. Create an initial scenario schema and a smaller executable pilot before claiming any V1.0 performance gate.

## Next recommended action

Run a **V0.1 entry spike**: map one real composer draft change through a typed `InteractionEvent`/revision envelope implemented in a Host TypeScript module into the existing rule-candidate pipeline, keep the existing test baseline green, and record a new compatibility/behavior test. Preserve the JavaScript Client until its build route is addressed. After the spike, settle the event/status mapping and benchmark pilot; do not claim 300-scenario or performance gates yet.
