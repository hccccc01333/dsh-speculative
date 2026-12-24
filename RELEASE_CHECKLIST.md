# Prototype release checklist — dsh-speculative 0.1.0-dev

> This checklist covers existing prototype capabilities only. It is **not** acceptance against the full V0.0–V1.0 implementation plan. The local `v1.0.0` tag was a prototype-scope milestone and must not be presented as plan V1.0.

## Done in this repository

- [x] MIT `LICENSE` with `Copyright (c) 2026 dsh-speculative contributors`
- [x] `package.json`: version `0.1.0-dev`, `license: MIT`, description, keywords, files list
- [x] Open-source docs: `README.md`, `CONTRIBUTING.md`, `CHANGELOG.md`, `SECURITY.md`,
  `docs/ARCHITECTURE.md`, `docs/DETAIL.md`, `docs/ROADMAP.md`, `docs/BENCHMARKS.md`,
  `docs/POLICY_EVAL.md`
- [x] CI workflow `.github/workflows/ci.yml` for `ubuntu-latest` and `windows-latest`, Node 24
- [x] Full local suite: `node --test "test/*.test.mjs"` → 118 tests, 118 passed, 0 failed
- [x] Local DSH install: bundle loaded in the `desktop` profile with `application: applied`
- [x] Git repository initialized on `main` with an initial commit
- [x] Whitelisted git-log read cache and draft-driven `pwsh` prefetch, with speculation guards
- [x] Draft-parsed git-log prefetch limit (integer 1–50, default 20) with a fixed command template
- [x] Client status readout (`dsh-speculative-status`) over `GET /api/speculative/stats`
- [x] Read-only `Speculative` dashboard tab in the Plugins page (`plugins.tab`)
- [x] Adaptive per-session, per-source feedback weighting and learned prefetch thresholds
- [x] Optional DSH `fs` provider FsVersion hit verification with bounded SHA-256 fallback
- [x] Pre-read provider-version / stat guards prevent caching values that changed during a read
- [x] File-prefetch writes carry their own pre-read version/stat guards through `recordResult`
- [x] Provider target identities prevent case-folded path-key collisions from serving another file
- [x] Newer page instances (`instanceStartedAt`) reject late drafts from older pages (`stale-instance`)
- [x] Reproducible microbenchmark harness (`node bench/run.mjs`)
- [x] Deterministic synthetic policy evaluation harness (`node bench/policy.mjs`, docs/POLICY_EVAL.md)

## Maintainer steps before/after pushing

- [ ] Create the public repository and add a remote (`git remote add origin <url>`), then push `main`
- [ ] Optionally add the repository URL to `package.json` and `README.md` once it exists
- [ ] Confirm GitHub Actions runs both matrix jobs green on the pushed commit
- [ ] Do not create a final release tag until the full implementation-plan V1.0 gates in section 14 are verified; the existing local `v1.0.0` tag is prototype-only
- [ ] Install from a fresh clone into a clean DSH profile and run
  `POST /api/speculative/draft` plus a repeated `read` as a smoke test

## Not part of 0.1.0-dev

- No npm publish, full dashboard page, write operations, MCP/Skills prewarming, or execution
  of `files.list` / `files.search` / `workspace.resolve` (only whitelisted `git.log` runs)
- No contextual-bandit model; feedback weights and per-session thresholds are smoothed heuristics
- No performance, hit-rate, or speedup claims
