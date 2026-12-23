# Benchmarks — dsh-speculative

`bench/run.mjs` is a small, dependency-free, reproducible local microbenchmark harness. It imports the repository's actual `fileDigest`, `projectReadValue`, `deriveCandidates`, and `buildIntentGraph` implementations, runs them against temporary fixtures, and prints one pretty-printed JSON report to stdout.

These measurements describe isolated local operations only. They are **not** a DSH end-to-end benchmark, a user-facing latency or throughput measurement, a cold-storage test, or a promise of speedup. No benchmark result here should be read as a universal performance claim.

`read.reuse-hit` in this harness measures **only the SHA-256 fallback hit path**. The script calls `fileDigest` and `projectReadValue` directly, with no DSH `fs` service, no `fsVersion` callback, and no `createReuseService` lookup. It does not exercise the provider FsVersion fast path (`fs.resolve` + `fs.stat` version comparison). The captured `0.4418 ms` median and every other number below must not be quoted as real DSH hit latency, provider fast-path cost, or an overall performance conclusion.

## Running

Requirements: Node.js 24 (the captured run used v24.19.0). There are no third-party dependencies and no install step.

```text
node bench/run.mjs
node bench/run.mjs --quick
node bench/run.mjs --help
```

- `node bench/run.mjs` runs the default measurement counts.
- `--quick` reduces warmup and measured counts for a faster check; it is not used for the captured result below.
- A normal run writes only JSON to stdout; `--help` writes usage text instead. Errors, including cancellation, go to stderr with a non-zero exit code (1 for a benchmark error, 2 for bad arguments, 130 for SIGINT, 143 for SIGTERM).
- The script creates a unique `dsh-speculative-bench-*` directory under `os.tmpdir()`. Cleanup runs in a `try/finally`, retries the recursive removal, and checks that the directory is gone. A successful report contains `"temporaryDirectoryRemoved": true`.
- Each timed iteration performs one benchmark operation. Warmup runs before measurement and is excluded from every statistic. Elapsed time is measured with `node:perf_hooks` `performance.now()`.
- `medianMs` is the median of the per-iteration elapsed milliseconds. `p95Ms` is the nearest-rank 95th percentile of the sorted samples: `sorted[Math.ceil(0.95 * n) - 1]`. `opsPerSec` is `1000 / medianMs`; `microsecondsPerOp` is `1000 * medianMs`; `MBperSec` is decimal MB/s (`bytesPerOp / 1e6 / (medianMs / 1000)`). Rates are derived from the unrounded median before display rounding.

| Benchmark | Default warmup | Default measured iterations | `--quick` warmup | `--quick` measured iterations |
|---|---:|---:|---:|---:|
| `read.reuse-hit` | 50 | 301 | 10 | 31 |
| `read.uncached-full` | 50 | 301 | 10 | 31 |
| `file-digest.throughput` | 50 | 201 | 10 | 21 |
| `intent-graph.throughput` | 100 | 1001 | 10 | 101 |

## What each benchmark measures

### `read.reuse-hit`

This is the local SHA-256 fallback cache-hit minimum, using the real APIs from `src/version.js` and `src/derive.js`. It is not a measurement of the provider FsVersion fast path: the harness has no DSH fs service and never invokes `createReuseService` or `fsVersion`.

- Fixture: 2,000 LF-terminated lines, each 42 ASCII characters plus its newline, for 86,000 bytes total.
- Setup (outside timing): the fixture is read once and a real full value `{ path, offset: 1, lines, totalLines }` is constructed, validated with `isReadValue`, and digested once to obtain the cached version.
- Each timed iteration: `await fileDigest(filePath, { maxBytes: 4194304, signal })`, compare the returned SHA-256 digest with the cached version, then call `projectReadValue(cached, { file_path, offset: 1101, limit: 120 })`. The returned projection is checked for offset, 120 lines, total lines, and first/last line numbers.
- Included: file open/stat/read/close in `fileDigest`, SHA-256 hashing, digest comparison, `projectReadValue`'s internal `isReadValue`/`isReadArgs` validation over the cached value, range scan, and construction of the 120-line result.
- Excluded: the provider FsVersion fast path (`fs.resolve`, `fs.stat`, and version comparison), the DSH tool pipeline, path resolution, `ReuseStore` candidate lookup/LRU/TTL bookkeeping, deep-frozen cloning done by the store, audit events, speculative prefetch, error fallbacks, and content rendering.

### `read.uncached-full`

This is a deliberately small uncached baseline, not a model of the whole DSH `read` tool.

- Each timed iteration: `await readFile(filePath, { encoding: 'utf8', signal })`, split the text into lines, construct all 2,000 `{ number, text }` objects, and return `{ path, offset: 1, lines, totalLines: 2000 }`. The line count and endpoints are checked.
- Included: full file read, UTF-8 decoding, line splitting, and full value construction.
- Excluded: the DSH tool pipeline, `isReadValue` validation, store lookup/population, audit, and content rendering.
- The two read benchmarks return different amounts of data: the reuse path returns the requested 120-line projection, while the uncached baseline builds the full 2,000-line value. Their medians are therefore not a like-for-like end-to-end speedup ratio; they only expose the cost of these specified local steps.

### `file-digest.throughput`

- Fixture: a deterministic 1,048,576-byte temporary file (1 MiB).
- Each timed iteration: one awaited `fileDigest(filePath, { maxBytes: 4194304, signal })` with a returned-digest equality check.
- Included: `node:fs/promises` `open`, `stat`, repeated 64 KiB reads, SHA-256 via `node:crypto`, `close`, and the small equality check.
- `MBperSec` uses decimal megabytes. The read is from a warm page cache after warmup; this is not cold-disk, filesystem-repair, antivirus-interference, or network-storage throughput.

### `intent-graph.throughput`

- Each timed iteration: `deriveCandidates(text)` followed by `buildIntentGraph({ text, candidates })`, then a check that candidates, branches, and tasks are non-empty.
- The five fixed drafts are cycled in order, starting at sample 1. They are:

```text
帮我看看这个项目最近的提交有没有问题
Check the recent commits in this repository for potential bugs
Search for the token parser in src/intent-rules.js and review its tests
继续检查这个项目刚才提到的测试问题
Please review docs/ROADMAP.md and check the related tests
```

- Included: regular-expression intent signals, path extraction, candidate derivation/deduplication/sorting, and graph construction.
- Excluded: HTTP ingress, draft-store I/O and idempotence cache, response redaction, prefetch, tools, UI, and rendering.

## Interpreting the numbers

- These are wall-clock samples from one ordinary Node process, run sequentially, with warmup intended to reduce JIT and page-cache effects. They are sensitive to CPU model, power plan, Node version, OS/filesystem behavior, security software, and concurrent load. Results from one machine or run do not transfer to another.
- Warm page cache and JIT effects make these figures unsuitable for describing first-use, cold-start, or end-to-end user latency. No confidence intervals, memory measurements, or cross-machine claims are produced.
- The intent benchmark uses five fixed drafts. Its rate characterises those regex/graph paths, not every possible draft, request mix, or real-time typing/debounce workload.
- The read pair compares different amounts of returned data and excludes the surrounding tool pipeline. A faster or slower result here is not evidence of a user-visible speedup or slowdown.
- `read.reuse-hit` always runs `fileDigest` followed by a SHA-256 comparison. It covers the fallback path used when no provider FsVersion is available, not the provider fast path that compares DSH `fs` versions after `resolve` and `stat`. Results from this benchmark therefore cannot be used to estimate fast-path hit latency or overall DSH reuse performance.
- The harness reports observations, not performance guarantees. Re-run it locally when comparing changes under the same machine, Node version, power conditions, and measurement settings.

## Captured run

The following is a summary of one real local execution of `node bench/run.mjs` (default counts).

- Date: 2026-12-24 (Asia/Shanghai); JSON timestamp: `2026-12-23T16:53:33.635Z`.
- Node: `v24.19.0`; platform: `win32`; OS release: `10.0.19045`; architecture: `x64`.
- CPU: `Intel(R) Core(TM) i5-10200H CPU @ 2.40GHz`, 8 logical CPUs.
- Command result: exit code `0`; the stdout was parsed successfully as JSON; `temporaryDirectoryRemoved` was `true`. A separate check of the system temp directory found zero `dsh-speculative-bench-*` directories before and after the run.
- Workload: read fixture 86,000 bytes (2,000 lines × 42 characters plus newlines), digest fixture 1,048,576 bytes, five fixed intent drafts.

| Benchmark | Iterations | Warmup | Median ms | p95 ms | ops/s | µs/op | MB/s |
|---|---:|---:|---:|---:|---:|---:|---:|
| `read.reuse-hit` | 301 | 50 | 0.4418 | 0.6007 | 2263.47 | 441.8 | — |
| `read.uncached-full` | 301 | 50 | 0.2942 | 0.4332 | 3399.05 | 294.2 | — |
| `file-digest.throughput` | 201 | 50 | 2.7434 | 3.0153 | 364.51 | 2743.4 | 382.218 |
| `intent-graph.throughput` | 1001 | 100 | 0.0077 | 0.0161 | 129870.13 | 7.7 | — |

In this particular run, the measured SHA-256 fallback path (median 0.4418 ms) was slower than the minimal uncached-full path (median 0.2942 ms), despite projecting only 120 lines from the cached value. The digest verification and projection/validation work dominate on this warm, small file. This is an observation about these isolated steps on this machine only; `0.4418 ms` is not a real DSH hit latency, does not measure the provider FsVersion fast path, and is neither a claim of end-to-end slowdown nor evidence that the higher-level reuse mechanism is ineffective. It illustrates why these microbenchmarks must not be presented as user-facing speedup results or overall performance conclusions.
