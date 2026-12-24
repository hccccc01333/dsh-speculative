# V0.0 Acceptance Review — DSH Speculative

Date: 2026-12-24 (Asia/Shanghai)

## Decision

**V0.0 technical gates pass with conditions.** The official interface matrix, upstream manifest, and five real-environment POCs are complete. Engineering initialization under the new plan is **partial** because the TypeScript build/loading route is not yet decided/validated. Do not start broad V0.1 feature coding until the entry conditions in the last section are resolved or explicitly accepted as V0.1 spike work.

This acceptance covers V0.0 only. It does not claim completion of the new plan's later milestones, 300-scenario benchmarks, performance thresholds, or TypeScript migration.

## Environment and baseline

- Running DSH: `0.3.0-rc.5` (Runtime.getVersion; install manifest confirms).
- Install anchor: `D:\deepseekharness\resources\app\dsh\node_modules\@deepseek-ai\dsh`.
- Profile: `desktop`.
- Repository baseline: `D:\Projects\dsh-speculative`, commit `138b94e`, local tag `v1.0.0`, package `@local/dsh-speculative@1.0.0`.
- Existing suite: 74 tests passing on Node v24.19.0 (not rerun as a new V0.0 gate; previous release validation stands).
- Live audit evidence: `.state/reuse-audit.jsonl` (gitignored). Snapshot counts: 2546 events before POC-05, remained 2564 after the disable-read wait (in-flight activity had settled), and reached 2568 after re-enable and a real read.

## Gate checklist

| V0.0 gate | Evidence | Result |
|---|---|---|
| Official source and interface review (`SPEC-0001`) | `research/dsh-interface-matrix.md`, `research/v0-source-review.md` | Pass. Installed rc.5 packages and consumed contracts verified with file:line evidence; `dsh-agent-spine-demo` absent and explicitly not depended on. |
| Five real-environment POCs (`SPEC-0003..0006`) | `research/poc-report.md` | 5/5 pass with documented limits: POC-01 input state, POC-02 guarded tool execution, POC-03 cached tool reuse, POC-04 cancellation/invalidation test-backed, POC-05 live disable/read/re-enable. |
| Upstream technology and license review (`SPEC-0002`) | `research/upstream-manifest.yaml`, `research/license-audit.md` | Review complete with pending items: 15/15 identities/entry points checked, 8 verified overall, 7 pending official code/license. Four primary code licenses verified MIT; no upstream code imported. |
| Engineering initialization (`SPEC-0007`) | `research/v0-engineering-decision.md`, `research/v0-task-tracking.yaml` | Partial. Research/tracking scaffold and baseline mapping exist; TypeScript toolchain and directory migration are unresolved. No placeholder TS modules created. |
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

1. **TypeScript toolchain decision.** Choose one:
   - run a time-boxed DSH bundle-loading POC for Node 24 erasable TypeScript on the Host side and define how the browser Client is built/served; or
   - authorize adding a reproducible TypeScript compiler/build dependency to the repository; or
   - explicitly retain the JavaScript ESM baseline for 1.x while prototyping new algorithms in isolated TS modules.
   `tsconfig.json` and `.ts` placeholders should not be committed until this choice is made.
   Note: direct Electron Node import of `research/poc-ts-host-bundle/index.ts` succeeded (Node v24.22.3, module exports loaded), but `plugin_manager.install_bundle` for the disposable bundle failed mechanically because `D:\deepseekharness\resources\runtime\primary-runtime\dependencies\pnpm\bin\pnpm.mjs` is missing (`application: failed`, no install). Repairing the runtime/pnpm path or confirming an alternative official install path is required before claiming DSH bundle loading from a `.ts` entry works.
2. **Interaction event envelope mapping.** Define how `draft.changed`, `draft.submitted`, `agent.started`, `tool.*` map to existing hooks. Mark `draft.composition.started/ended` as unavailable until an official input API exists.
3. **Upstream license policy.** Only UP-002/004/007/009 have verified MIT project code, and even those require code-level review before import. Pending items (UP-001/003/005/006/008/010/011) should not have code copied; UP-006 requires particular care (CC-BY-NC-ND paper; unofficial third-party repo not official code). Generic techniques UP-012..015 have reference-only verification.
4. **Prediction-history storage choice.** Define a local adapter (DSH storage if suitable, otherwise a separate SQLite/local-file design) without writing raw drafts or sensitive tool arguments by default.
5. **Benchmark plan.** The 300-scenario paired experiment design is not built. Create an initial scenario schema and a smaller executable pilot before claiming any V1.0 performance gate.

## Next recommended action

Run a **V0.1 entry spike** after condition 1 is decided: map one real composer draft change through a typed `InteractionEvent`/revision envelope into the existing rule-candidate pipeline, keep the 74-test baseline green, and record a new compatibility/behavior test. Do not mass-migrate existing modules until that spike proves the TypeScript loading/build path in the installed DSH.
