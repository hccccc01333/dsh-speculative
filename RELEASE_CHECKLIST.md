# Release checklist — dsh-speculative 1.0.0

## Done in this repository

- [x] MIT `LICENSE` with `Copyright (c) 2026 dsh-speculative contributors`
- [x] `package.json`: version `1.0.0`, `license: MIT`, description, keywords, files list
- [x] Open-source docs: `README.md`, `CONTRIBUTING.md`, `CHANGELOG.md`, `SECURITY.md`,
  `docs/ARCHITECTURE.md`, `docs/DETAIL.md`, `docs/ROADMAP.md`, `docs/BENCHMARKS.md`,
  `docs/POLICY_EVAL.md`
- [x] CI workflow `.github/workflows/ci.yml` for `ubuntu-latest` and `windows-latest`, Node 24
- [x] Full local suite: `node --test "test/*.test.mjs"` → 74 tests, 74 passed, 0 failed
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
- [ ] Create tag `v1.0.0` and a GitHub release from `CHANGELOG.md`
- [ ] Install from a fresh clone into a clean DSH profile and run
  `POST /api/speculative/draft` plus a repeated `read` as a smoke test

## Not part of 1.0.0

- No npm publish, full dashboard page, write operations, MCP/Skills prewarming, or execution
  of `files.list` / `files.search` / `workspace.resolve` (only whitelisted `git.log` runs)
- No contextual-bandit model; feedback weights and per-session thresholds are smoothed heuristics
- No performance, hit-rate, or speedup claims
