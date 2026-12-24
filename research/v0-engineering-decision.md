# V0.0 — Engineering Baseline and Decision Notes

Date: 2026-12-24

## Baseline reconciliation

The repository is not an empty starting point. It already contains a working prototype that reached a local `1.0.0` tag under an earlier, narrower scope:

- `index.js` / `client.js` / `src/*.js`: JavaScript ESM Host + Client bundle (`@local/dsh-speculative`), 25 configuration keys.
- `test/*.test.mjs`: 112 passing tests on Node v24.19.0.
- `bench/run.mjs`, `bench/policy.mjs`, `docs/BENCHMARKS.md`, `docs/POLICY_EVAL.md`: local microbenchmarks and a deterministic synthetic policy evaluation.
- `docs/`, `README.md`, `CHANGELOG.md`, `SECURITY.md`, `CONTRIBUTING.md`, `RELEASE_CHECKLIST.md`: release documentation.
- `.github/workflows/ci.yml`: Ubuntu/Windows Node 24 workflow configured, not yet exercised on GitHub.

The new implementation plan (V0.0–V1.0, TypeScript, upstream absorption, 49 task items, 300 benchmark scenarios, settings/transactions/bandit/trajectory work) is broader than the prototype. V0.0 therefore treats the existing plugin as a **feasibility baseline**, not as completion of the new plan.

## Language and toolchain facts (verified locally)

- Node: `v24.19.0`.
- `tsc`, `tsx`, `pnpm`, `npx`, `npm`: not found on `PATH`.
- No top-level `typescript`, `tsx`, or `esbuild` package found in the installed DSH `node_modules` directory.
- Node 24.19.0 can directly execute a small erasable-TypeScript probe (`.state/ts-probe.ts`, `const value: number = 42`) with `node file.ts`; the probe exited 0.
- The running DSH Electron Node is `v24.22.3` (with `amaro` type-stripping support). A disposable TypeScript Host entry at `research/poc-ts-host-bundle/index.ts` imports successfully under `ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE"`: the imported module exposed `name: 'dsh-speculative-ts-poc'` and `apply: 'function'`. This verifies native TS execution for Host-side code, not yet DSH's bundle manager loading it.
- The existing DSH bundle manifest points exports at `index.js` and `client.js`, and the browser Client is served as JavaScript. DSH's Client module path does not automatically transpile TypeScript.

### Disposable TS Host bundle installation attempt

`research/poc-ts-host-bundle/` was created as a minimal disposable bundle whose package export points at `index.ts` and whose patch inserts `@local/dsh-speculative-ts-poc`. `plugin_manager action=install_bundle` on that directory returned:

```text
application: failed, changed: false, stage: install
Error: Cannot find module 'D:\deepseekharness\resources\runtime\primary-runtime\dependencies\pnpm\bin\pnpm.mjs'
```

This is a concrete environment blocker in the installed DSH runtime, not a TypeScript parse failure: the entire `D:\deepseekharness\resources\runtime\primary-runtime\dependencies` path is absent on this machine. The bundle was not installed; the existing `@local/dsh-speculative` plugin remained active (a read after the failed install produced a `hit` with `verifiedBy: "fs"`). Therefore:

- Direct Electron/Node execution of an erasable TS Host entry is proven.
- Full `plugin_manager` bundle installation/loading from a `.ts` export remains unverified until the missing pnpm runtime path is repaired or an alternate official install path is identified.
- The already-installed, linked `@local/dsh-speculative` bundle can still be reloaded through `plugin_manager set_plugin` without pnpm: a TypeScript Host module imported by `index.js` loads successfully in the real DSH runtime (next section).

### Host TypeScript module loaded by the installed DSH bundle

`src/package-version.ts` is the first production Host module written in TypeScript and imported from `index.js` (`readPackageVersion(new URL('./package.json', import.meta.url))`). It uses only erasable syntax (interface + type annotations).

Verification:

- `node --test "test/*.test.mjs"` → 112 tests, 112 passed, 0 failed. `wiring.test.mjs` compares `stats.version` with `package.json`, so the TS helper is exercised.
- `plugin_manager set_plugin(target: include:dsh-speculative, enabled: true)` → `changed: false`, `application: applied`, `warnings: []` after the TS import was added and after the file was renamed to `src/package-version.ts`.
- Live audit: reading `src/package-version.ts` produced `stream`, `store`, and `prefetch stored` audit entries; earlier hit entries with `"verifiedBy":"fs"` confirm the reloaded plugin is serving requests.

Decision for V0.0 (Host TypeScript route accepted):

1. Do not create empty `src/index.ts` placeholders or pretend the existing JavaScript implementation is TypeScript.
2. **Host-side TypeScript is adopted incrementally via Node 24 native type stripping.** New and substantially modified Host modules should be `.ts` with erasable-only syntax; imports between them use explicit `.ts` paths. `index.js` remains the installed entry shim. No `tsc`/`tsx`/build dependency is required for this Host route in Node/Electron 24.
3. **The browser Client remains JavaScript (`client.js`)** until a reproducible browser build/serving route exists. Do not assume native type stripping applies to the DSH Web Client.
4. Avoid non-erasable TypeScript constructs (enums, namespaces with runtime code, parameter properties) unless a build compiler is later introduced. Static type-checking is desirable but not configured; `tsconfig.json` is intentionally deferred until the type-checking toolchain is selected.
5. Fresh `plugin_manager install_bundle` for the disposable `.ts`-entry POC remains blocked by the missing pnpm path; this is an environment packaging issue, not a TS loader failure. The existing linked bundle reload proves the Host TS execution path in DSH.
6. Any future migration must preserve the existing 112-test behavior and the live-verified DSH slot/tool contracts in `research/dsh-interface-matrix.md`.

## Planned directory mapping (current → new plan)

| New plan location | Current repository state | V0.0 note |
|---|---|---|
| `src/index.ts`, `src/interaction/`, `prediction/`, `planning/`, `execution/`, `verification/`, `learning/`, `storage/`, `adapters/dsh/`, `ui/` | Flat JS modules under `src/`; first Host TS module `src/package-version.ts`; root `index.js`/`client.js` | Host TS route proven via native type stripping; staged migration ongoing; no empty placeholder directories created |
| `research/papers.md`, `upstream-manifest.yaml`, `implementation-mapping.md`, `license-audit.md` | `research/` created in V0.0; manifest/license in progress; this file and POC report | `papers.md` mapping can be added after manifest verification |
| `benchmarks/datasets/`, `traces/`, `runner/`, `reports/` | `bench/` with local microbenchmarks and synthetic policy evaluation | 300-scenario benchmark library is not built yet; existing benches are not a substitute |
| `tests/unit/`, `integration/`, `replay/`, `security/`, `compatibility/` | `test/*.test.mjs` (112 tests) | Suite maps loosely to unit/integration/security; replay/compatibility buckets need expansion |
| `docs/architecture.md`, `installation.md`, `configuration.md`, `security.md`, `development.md` | `docs/ARCHITECTURE.md`, `DETAIL.md`, `ROADMAP.md`, `BENCHMARKS.md`, `POLICY_EVAL.md`, `README.md`, `SECURITY.md`, `CONTRIBUTING.md` | Existing docs are the baseline; new plan naming can be mapped without duplicating content |
| `scripts/` | absent | Add only when a real script is needed |
| `package.json`, `tsconfig.json` | `package.json` exists; no `tsconfig.json` yet | `tsconfig.json` should be added only together with the TypeScript toolchain decision, not as an empty placeholder |

## Consequences for the next stage (V0.1 gating)

Before coding V0.1 features, the team should settle:

1. TypeScript build/loading path for DSH Host and Client in this installation.
2. Interaction event envelope (`draft.changed`, `draft.submitted`, `agent.started`, etc.) mapped onto currently available hooks; note that cursor/IME composition internals are not in the existing `InputState`.
3. Predictor protocol and storage choice (DSH services vs local SQLite) for `prediction_history`.
4. Scope of read-only execution expansion beyond `read` and whitelisted `git log` (e.g. `files.list`, `files.search`, `git.status/diff/show`) with source-verified APIs only.
5. Split of existing prototype features vs new plan modules so a rewrite does not regress the verified 1.0.0 baseline.
