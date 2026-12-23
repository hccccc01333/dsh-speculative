#!/usr/bin/env node

import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { performance } from 'node:perf_hooks';
import { isReadValue, projectReadValue } from '../src/derive.js';
import { buildIntentGraph } from '../src/intent-graph.js';
import { deriveCandidates } from '../src/intent-rules.js';
import { fileDigest } from '../src/version.js';

const READ_LINE_COUNT = 2000;
const READ_LINE_LENGTH = 42;
const READ_OFFSET = 1101;
const READ_LIMIT = 120;
const READ_MAX_BYTES = 4 * 1024 * 1024;
const DIGEST_BYTES = 1024 * 1024;
const DIGEST_MAX_BYTES = 4 * 1024 * 1024;

const INTENT_SAMPLES = Object.freeze([
  '帮我看看这个项目最近的提交有没有问题',
  'Check the recent commits in this repository for potential bugs',
  'Search for the token parser in src/intent-rules.js and review its tests',
  '继续检查这个项目刚才提到的测试问题',
  'Please review docs/ROADMAP.md and check the related tests',
]);

const PRESETS = Object.freeze({
  default: Object.freeze({
    readReuse: Object.freeze({ warmupIterations: 50, iterations: 301 }),
    readFull: Object.freeze({ warmupIterations: 50, iterations: 301 }),
    digest: Object.freeze({ warmupIterations: 50, iterations: 201 }),
    intent: Object.freeze({ warmupIterations: 100, iterations: 1001 }),
  }),
  quick: Object.freeze({
    readReuse: Object.freeze({ warmupIterations: 10, iterations: 31 }),
    readFull: Object.freeze({ warmupIterations: 10, iterations: 31 }),
    digest: Object.freeze({ warmupIterations: 10, iterations: 21 }),
    intent: Object.freeze({ warmupIterations: 10, iterations: 101 }),
  }),
});

const USAGE = [
  'Usage: node bench/run.mjs [--quick] [--help]',
  '',
  '  --quick   use fewer warmup and measured iterations',
  '  --help    show this message',
  '',
].join('\n');

function parseOptions(argv) {
  let quick = false;
  let help = false;
  for (const arg of argv) {
    if (arg === '--quick') quick = true;
    else if (arg === '--help' || arg === '-h') help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return { quick, help };
}

function makeReadFixture() {
  const lines = [];
  for (let number = 1; number <= READ_LINE_COUNT; number += 1) {
    lines.push(`Read fixture ${String(number).padStart(4, '0')} | ${'x'.repeat(22)}`);
  }
  return `${lines.join('\n')}\n`;
}

function makeDigestFixture(size) {
  const buffer = Buffer.allocUnsafe(size);
  const unit = Buffer.from(
    '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\n',
  );
  for (let offset = 0; offset < size; offset += unit.length) {
    unit.copy(buffer, offset);
  }
  return buffer;
}

function buildFullReadValue(raw, filePath) {
  const textLines = raw.split(/\r?\n/);
  if (textLines.at(-1) === '') textLines.pop();
  const lines = textLines.map((text, index) => ({ number: index + 1, text }));
  return { path: filePath, offset: 1, lines, totalLines: lines.length };
}

function throwIfAborted(signal) {
  if (!signal?.aborted) return;
  throw signal.reason instanceof Error ? signal.reason : new Error('Benchmark cancelled.');
}

function round(value, decimals) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function nearestRank(sorted, probability) {
  const index = Math.max(0, Math.min(sorted.length - 1, Math.ceil(sorted.length * probability) - 1));
  return sorted[index];
}

function median(sorted) {
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
}

function summarize({ name, iterations, warmupIterations, samples, bytesPerOp, notes }) {
  const sorted = [...samples].sort((left, right) => left - right);
  const medianMs = median(sorted);
  const p95Ms = nearestRank(sorted, 0.95);
  const result = {
    name,
    iterations,
    warmupIterations,
    operationsPerIteration: 1,
    medianMs: round(medianMs, 6),
    p95Ms: round(p95Ms, 6),
    opsPerSec: round(1000 / medianMs, 2),
    microsecondsPerOp: round(medianMs * 1000, 3),
  };
  if (bytesPerOp !== undefined) {
    result.bytesPerOp = bytesPerOp;
    result.MBperSec = round(bytesPerOp / 1e6 / (medianMs / 1000), 3);
  }
  result.notes = notes;
  return result;
}

async function measure({ name, warmupIterations, iterations, run, bytesPerOp, notes }, signal) {
  throwIfAborted(signal);
  for (let index = 0; index < warmupIterations; index += 1) {
    throwIfAborted(signal);
    try {
      await run(index);
    } catch (error) {
      if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : error;
      throw error;
    }
  }

  const samples = [];
  for (let index = 0; index < iterations; index += 1) {
    throwIfAborted(signal);
    const started = performance.now();
    try {
      await run(index);
    } catch (error) {
      if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : error;
      throw error;
    }
    const elapsed = performance.now() - started;
    if (!Number.isFinite(elapsed) || elapsed <= 0) {
      throw new Error(
        `${name}: performance.now() did not produce a positive finite elapsed time (${elapsed} ms).`,
      );
    }
    samples.push(elapsed);
  }
  throwIfAborted(signal);
  return summarize({ name, iterations, warmupIterations, samples, bytesPerOp, notes });
}

async function removeTempDir(tempDir) {
  await rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  try {
    await stat(tempDir);
  } catch (error) {
    if (error?.code === 'ENOENT') return;
    throw error;
  }
  throw new Error(`Temporary directory still exists after cleanup: ${tempDir}`);
}

async function collectBenchmarks({ tempDir, quick }, signal) {
  const config = quick ? PRESETS.quick : PRESETS.default;
  const readPath = path.join(tempDir, 'read-fixture.txt');
  const digestPath = path.join(tempDir, 'digest-fixture.bin');
  const readContent = makeReadFixture();
  if (readContent.length !== READ_LINE_COUNT * (READ_LINE_LENGTH + 1)) {
    throw new Error('Read fixture size does not match the declared workload.');
  }
  const readBytes = Buffer.byteLength(readContent, 'utf8');
  const digestBuffer = makeDigestFixture(DIGEST_BYTES);

  await writeFile(readPath, readContent, { encoding: 'utf8', signal });
  await writeFile(digestPath, digestBuffer, { signal });
  throwIfAborted(signal);

  const initialRaw = await readFile(readPath, { encoding: 'utf8', signal });
  const cachedValue = buildFullReadValue(initialRaw, readPath);
  if (!isReadValue(cachedValue)) {
    throw new Error('Read fixture did not produce a valid cached read value.');
  }

  const cachedVersion = await fileDigest(readPath, { maxBytes: READ_MAX_BYTES, signal });
  const digestVersion = await fileDigest(digestPath, { maxBytes: DIGEST_MAX_BYTES, signal });
  if (cachedVersion === null || digestVersion === null) {
    throw new Error('Fixture digest returned null.');
  }
  const expectedProjection = projectReadValue(cachedValue, {
    file_path: readPath,
    offset: READ_OFFSET,
    limit: READ_LIMIT,
  });
  if (
    expectedProjection === null ||
    expectedProjection.lines.length !== READ_LIMIT ||
    expectedProjection.lines[0].number !== READ_OFFSET ||
    expectedProjection.lines.at(-1).number !== READ_OFFSET + READ_LIMIT - 1
  ) {
    throw new Error('Cached read value does not cover the requested projection.');
  }

  async function reuseHit() {
    const digest = await fileDigest(readPath, { maxBytes: READ_MAX_BYTES, signal });
    if (digest !== cachedVersion) {
      throw new Error('read.reuse-hit: file version changed or digest verification failed.');
    }
    const projected = projectReadValue(cachedValue, {
      file_path: readPath,
      offset: READ_OFFSET,
      limit: READ_LIMIT,
    });
    if (
      projected === null ||
      projected.offset !== READ_OFFSET ||
      projected.lines.length !== READ_LIMIT ||
      projected.totalLines !== READ_LINE_COUNT ||
      projected.lines[0].number !== READ_OFFSET ||
      projected.lines.at(-1).number !== READ_OFFSET + READ_LIMIT - 1
    ) {
      throw new Error('read.reuse-hit: projection did not match the expected covered range.');
    }
    return projected.lines.length;
  }

  async function uncachedFull() {
    const raw = await readFile(readPath, { encoding: 'utf8', signal });
    const value = buildFullReadValue(raw, readPath);
    if (
      value.totalLines !== READ_LINE_COUNT ||
      value.lines.length !== READ_LINE_COUNT ||
      value.offset !== 1 ||
      value.lines[0].number !== 1 ||
      value.lines.at(-1).number !== READ_LINE_COUNT
    ) {
      throw new Error('read.uncached-full: constructed read value did not match the fixture.');
    }
    return value.lines.length;
  }

  async function digestOnce() {
    const digest = await fileDigest(digestPath, { maxBytes: DIGEST_MAX_BYTES, signal });
    if (digest !== digestVersion) {
      throw new Error('file-digest.throughput: digest verification failed.');
    }
    return digest.length;
  }

  function intentGraphOnce(index) {
    const sampleIndex = index % INTENT_SAMPLES.length;
    const text = INTENT_SAMPLES[sampleIndex];
    const candidates = deriveCandidates(text);
    const graph = buildIntentGraph({ text, candidates });
    if (candidates.length === 0 || graph.tasks.length === 0 || graph.branches.length === 0) {
      throw new Error(`intent-graph.throughput: sample ${sampleIndex + 1} produced an empty result.`);
    }
    return graph.tasks.length;
  }

  const benchmarks = [];
  benchmarks.push(
    await measure(
      {
        name: 'read.reuse-hit',
        ...config.readReuse,
        run: reuseHit,
        notes:
          'Local cache-hit minimum: awaited fileDigest (SHA-256, maxBytes=4194304), digest equality check, and projectReadValue over a 2000-line cached value for offset=1101, limit=120. Excludes the DSH tool pipeline, path resolution, store lookup, audit, and content rendering.',
      },
      signal,
    ),
  );
  benchmarks.push(
    await measure(
      {
        name: 'read.uncached-full',
        ...config.readFull,
        run: uncachedFull,
        notes:
          'Local uncached minimum: full fs.readFile, UTF-8 decoding, LF/CRLF split, and construction of all 2000 line objects for 42-character lines. Excludes the DSH tool pipeline, validation, store operations, and content rendering.',
      },
      signal,
    ),
  );
  benchmarks.push(
    await measure(
      {
        name: 'file-digest.throughput',
        ...config.digest,
        run: digestOnce,
        bytesPerOp: DIGEST_BYTES,
        notes:
          'One awaited fileDigest per iteration on a 1048576-byte temporary file (maxBytes=4194304), including digest equality check. MBperSec is decimal MB/s (1,000,000 bytes) derived from medianMs. Covers open/stat/read/close and SHA-256 with a warm page cache, not cold storage throughput.',
      },
      signal,
    ),
  );
  benchmarks.push(
    await measure(
      {
        name: 'intent-graph.throughput',
        ...config.intent,
        run: intentGraphOnce,
        notes:
          'deriveCandidates(text) followed by buildIntentGraph({ text, candidates }) for one of five fixed Chinese/English drafts, cycling in order and starting at sample 1. Includes result sanity checks; excludes HTTP, draft-store I/O, redaction, prefetch, and UI.',
      },
      signal,
    ),
  );
  throwIfAborted(signal);

  const cpus = os.cpus();
  return {
    schemaVersion: 1,
    timestamp: new Date().toISOString(),
    environment: {
      nodeVersion: process.version,
      platform: process.platform,
      osRelease: os.release(),
      cpuModel: cpus[0]?.model?.trim() || 'unknown',
      cpuCount: cpus.length,
      arch: process.arch,
    },
    method: {
      clock: 'node:perf_hooks performance.now()',
      sampleUnit: 'One benchmark operation per timed iteration; operationsPerIteration is 1 for every entry.',
      warmup: 'Warmup runs before measurement and is excluded from all statistics.',
      medianMs: 'Median of per-iteration elapsed milliseconds.',
      p95Ms: 'Nearest-rank 95th percentile of per-iteration elapsed milliseconds: sorted[Math.ceil(0.95 * n) - 1].',
      derivedRates:
        'opsPerSec = 1000 / medianMs; microsecondsPerOp = 1000 * medianMs; MBperSec = bytesPerOp / 1e6 / (medianMs / 1000). Rates use the unrounded median before display rounding.',
      scope:
        'Local microbenchmarks only. No DSH end-to-end, user-facing latency, cold-I/O, cross-machine, or speedup claim.',
    },
    workload: {
      read: {
        lines: READ_LINE_COUNT,
        lineCharacters: READ_LINE_LENGTH,
        bytes: readBytes,
        cachedOffset: 1,
        cachedLines: READ_LINE_COUNT,
        requestedOffset: READ_OFFSET,
        requestedLimit: READ_LIMIT,
        digestMaxBytes: READ_MAX_BYTES,
      },
      digest: {
        bytes: DIGEST_BYTES,
        maxBytes: DIGEST_MAX_BYTES,
      },
      intent: {
        sampleCount: INTENT_SAMPLES.length,
        samples: INTENT_SAMPLES,
      },
    },
    benchmarks,
  };
}

async function executeBenchmarks(options, signal) {
  let tempDir;
  let result;
  let failure = null;
  try {
    try {
      tempDir = await mkdtemp(path.join(os.tmpdir(), 'dsh-speculative-bench-'));
      result = await collectBenchmarks({ tempDir, quick: options.quick }, signal);
    } catch (error) {
      failure = error;
    }
  } finally {
    if (tempDir !== undefined) {
      try {
        await removeTempDir(tempDir);
      } catch (cleanupError) {
        failure =
          failure === null
            ? cleanupError
            : new AggregateError(
                [failure, cleanupError],
                'Benchmark failed and temporary-directory cleanup also failed.',
              );
      }
    }
  }
  if (failure !== null) throw failure;
  throwIfAborted(signal);
  return { ...result, temporaryDirectoryRemoved: true };
}

function formatFailure(error) {
  if (error instanceof AggregateError) {
    const details = error.errors
      .map((item, index) => `  [${index + 1}] ${item?.stack ?? String(item)}`)
      .join('\n');
    return `${error.message}\n${details}`;
  }
  return error?.stack ?? String(error);
}

const cancellation = {
  requested: false,
  signalName: null,
  controller: new AbortController(),
};

function requestCancellation(signalName) {
  if (cancellation.requested) return;
  cancellation.requested = true;
  cancellation.signalName = signalName;
  cancellation.controller.abort(new Error(`Benchmark cancelled by ${signalName}.`));
}

const onSigint = () => requestCancellation('SIGINT');
const onSigterm = () => requestCancellation('SIGTERM');

let options;
try {
  options = parseOptions(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`${error.message}\n${USAGE}`);
  process.exitCode = 2;
}

if (options?.help) {
  process.stdout.write(USAGE);
} else if (options) {
  process.on('SIGINT', onSigint);
  process.on('SIGTERM', onSigterm);
  try {
    const report = await executeBenchmarks(options, cancellation.controller.signal);
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } catch (error) {
    const prefix = cancellation.signalName ? ` (${cancellation.signalName})` : '';
    process.stderr.write(`benchmark failed${prefix}:\n${formatFailure(error)}\n`);
    process.exitCode =
      cancellation.signalName === 'SIGINT' ? 130 : cancellation.signalName === 'SIGTERM' ? 143 : 1;
  } finally {
    process.off('SIGINT', onSigint);
    process.off('SIGTERM', onSigterm);
  }
}
