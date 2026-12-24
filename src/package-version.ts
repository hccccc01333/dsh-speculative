import { readFileSync } from 'node:fs';

interface PackageManifest {
  readonly version?: unknown;
}

/**
 * Read the package version from an ESM import.meta URL.
 * Host-side TypeScript in this bundle uses only erasable syntax so Node 24
 * (including DSH's Electron runtime) can execute it without a build step.
 */
export function readPackageVersion(manifestUrl: URL | string): string {
  const parsed: PackageManifest = JSON.parse(readFileSync(manifestUrl, 'utf8')) as PackageManifest;
  if (typeof parsed.version !== 'string' || parsed.version.length === 0) {
    throw new Error('package.json has no valid version string');
  }
  return parsed.version;
}
