import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SUITE_SPECS, buildScenarioLibrary, validateScenarioLibrary } from '../scenarios.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const reportDir = path.resolve(here, '..', 'reports');
const reportPath = path.join(reportDir, 'scenarios.json');

const scenarios = buildScenarioLibrary();
const validation = validateScenarioLibrary(scenarios);
if (!validation.ok) {
  console.error(JSON.stringify(validation, null, 2));
  process.exit(1);
}
await mkdir(reportDir, { recursive: true });
await writeFile(reportPath, `${JSON.stringify({
  schemaVersion: 1,
  kind: 'scenario-catalog',
  note: 'Deterministic 300-scenario benchmark library. This file is a catalog only; no paired latency or success measurements are included.',
  suites: SUITE_SPECS,
  total: validation.total,
  counts: validation.counts,
  scenarios,
}, null, 2)}\n`, 'utf8');
console.log(JSON.stringify({ ok: true, total: validation.total, counts: validation.counts, reportPath }, null, 2));
