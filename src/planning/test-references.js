import path from 'node:path';

// Only use observed local source references. A naming convention identifies
// a test, never the production module it covers.
const code = /\.(?:[cm]?[jt]sx?|py)$/i;
const test = /(?:^|\/)(?:__tests__|tests?|spec)\/|(?:^|\/)test_[^/]+\.py$|_test\.py$|\.(?:test|spec)\.[cm]?[jt]sx?$/i;
export function localCode(root, input) {
  if (typeof input !== 'string' || !input || input.length > 1024 || !code.test(input)) return;
  const relative = path.relative(root, path.resolve(root, input)).split(path.sep).join('/');
  if (relative.length > 256 || !/^[\p{L}\p{N}_ ./-]+$/u.test(relative) ||
      /secret|credential|password|token|private|node_modules|vendor/i.test(relative) ||
      relative.split('/').some(p => !p || p.startsWith('.') || p.trim() !== p)) return;
  return relative;
}

export function importedModule(file, line) {
  if (typeof line !== 'string' || line.length > 2048) return;
  if (file.endsWith('.py')) {
    const found = /^\s*(?:from\s+([\w.]+)\s+import\s+|import\s+([\w.]+)(?:\s|$))/.exec(line);
    const name = found?.[1] ?? found?.[2];
    if (name && /^\w+(?:\.\w+)*$/.test(name)) return name.replaceAll('.', '/') + '.py';
    return;
  }
  const m = /^\s*(?:import\s+(?:[^'";]+?\s+from\s+)?|(?:const|let|var)\s+[^=;]+=\s*require\s*\(\s*|(?:await\s+)?import\s*\(\s*)['"](\.{1,2}\/[\w./-]+)['"]/.exec(line);
  if (!m) return;
  const ref = path.posix.join(path.posix.dirname(file), m[1]);
  if (!ref.startsWith('../') && code.test(ref)) return ref;
}

// The workspace lookup may be asynchronous. Queue only bounded import lines.
export function referenceSample(name, value) {
  if (name === 'grep' && value?.truncated) return;
  const small = s => typeof s === 'string' && s.length <= 2048 ? s : undefined;
  if (name === 'read' && Array.isArray(value?.lines)) {
    return { path: small(value.path), lines: value.lines.slice(0, 128)
      .map(row => ({ number: row?.number, text: small(row?.text) })) };
  }
  if (name === 'grep' && value?.incomplete === undefined && Array.isArray(value?.matches)) {
    return { matches: value.matches.slice(0, 128)
      .map(row => ({ path: small(row?.path), line: small(row?.line), lineNumber: row?.lineNumber })) };
  }
}

export function testReferences(root, name, value) {
  const rows = [];
  function add(raw, line, number) {
    if (!Number.isInteger(number) || number < 1 || number > 128) return;
    const file = localCode(root, raw);
    if (!file || !test.test(file)) return;
    const dependency = importedModule(file, line);
    if (dependency && dependency !== file) rows.push({ file, dependency, number, via: name });
  }
  if (name === 'read' && Array.isArray(value?.lines)) {
    for (const item of value.lines.slice(0, 128)) add(value.path, item?.text, item?.number);
  }
  if (name === 'grep' && value?.incomplete === undefined && Array.isArray(value?.matches)) {
    for (const match of value.matches.slice(0, 128)) add(match?.path, match?.line, match?.lineNumber);
  }
  return rows;
}

export function changedPaths(name, args, value) {
  if (name === 'edit' || name === 'write') return [value?.path];
  if (name === 'str_replace_editor' && ['str_replace', 'insert', 'create'].includes(args?.command)) return [args.path];
  if (name !== 'apply_patch' || value?.phase !== 'commit' || !Array.isArray(value.operations)) return;
  const committed = value.operations.slice(0, 64).filter(op => op?.status === 'completed');
  if (value.cancelled) return [];
  return committed.filter(op => ['add', 'update', 'move'].includes(op.kind))
    .map(op => op.kind === 'move' ? op.destination : op.path);
}
