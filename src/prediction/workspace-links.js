import path from 'node:path';
import { sha256Text } from '../hash.js';

// Infer relationships from complete, successful foreground reads alone.
// A dependency is a ranking signal within a user-configured group, never a
// reason to visit a path, follow a link or open an additional workspace.
const namePattern = /^(?:@[a-z0-9._-]+\/)?[a-z0-9][a-z0-9._-]{0,127}$/;
const digestName = name => typeof name === 'string' && name.length <= 160 && namePattern.test(name)
  ? sha256Text(name) : undefined;
export function packageSignal(value, scope) {
  if (typeof value?.path !== 'string' || !path.isAbsolute(value.path) ||
      path.basename(value.path) !== 'package.json' || sha256Text(path.dirname(value.path)) !== scope) return;
  if (value.truncated || value.offset !== 1 || !Array.isArray(value.lines) || value.totalLines !== value.lines.length ||
      !value.totalLines || value.totalLines > 512) return null;
  let text = '';
  for (const [i, line] of value.lines.entries()) {
    if (line?.number !== i + 1 || typeof line.text !== 'string' || text.length + line.text.length > 65536) return null;
    text += line.text + '\n';
  }
  try {
    const data = JSON.parse(text);
    const name = digestName(data.name);
    if (!name) return null;
    const dependencies = new Set();
    for (const key of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
      const group = data[key];
      if (!group || typeof group !== 'object' || Array.isArray(group)) continue;
      for (const [pkg, version] of Object.entries(group).slice(0, 256)) {
        const hash = digestName(pkg);
        if (hash && typeof version === 'string' && version.startsWith('workspace:')) dependencies.add(hash);
      }
    }
    const scripts = ['test', 'build', 'lint', 'typecheck'].filter(key => typeof data.scripts?.[key] === 'string');
    return { name, dependencies, scripts, expires: Date.now() + 900000 };
  } catch { return null; }
}

export function workspaceLinks(manifests, scope, related) {
  const own = manifests.get(scope), now = Date.now();
  const links = new Map();
  if (!own || own.expires <= now) return links;
  for (const [other, manifest] of manifests) {
    if (scope === other || manifest.expires <= now || !related(other)) continue;
    if (own.dependencies.has(manifest.name)) links.set(other, 'dependency');
    else if (manifest.dependencies.has(own.name)) links.set(other, 'dependent');
  }
  return links;
}
