function stable(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : stable(item))).join(',')}]`;
  }
  const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
}

export function canonicalArgs(value) {
  return stable(value);
}

export function isReadArgs(args) {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return false;
  if (Object.keys(args).some((key) => key !== 'file_path' && key !== 'offset' && key !== 'limit')) {
    return false;
  }
  if (typeof args.file_path !== 'string' || args.file_path.length === 0) return false;
  if (args.offset !== undefined && (!Number.isInteger(args.offset) || args.offset < 1)) return false;
  if (args.limit !== undefined && (!Number.isInteger(args.limit) || args.limit < 1)) return false;
  return true;
}

export function isReadValue(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  if (typeof value.path !== 'string' || value.path.length === 0) return false;
  if (!Number.isInteger(value.offset) || value.offset < 1) return false;
  if (!Number.isInteger(value.totalLines) || value.totalLines < 0) return false;
  if (!Array.isArray(value.lines)) return false;
  if (value.lines.length > 0 && value.lines[0]?.number !== value.offset) return false;
  let previous = value.offset - 1;
  for (const line of value.lines) {
    if (line === null || typeof line !== 'object' || Array.isArray(line)) return false;
    if (!Number.isInteger(line.number) || line.number <= previous || line.number > value.totalLines) return false;
    if (typeof line.text !== 'string') return false;
    previous = line.number;
  }
  return true;
}

export function projectReadValue(cached, incoming) {
  if (!isReadValue(cached) || !isReadArgs(incoming)) return null;
  if (!Number.isInteger(incoming.limit) || incoming.limit < 1) return null;

  const start = incoming.offset === undefined ? 1 : incoming.offset;

  if (cached.totalLines === 0) {
    if (start !== 1) return null;
    return { path: cached.path, offset: 1, lines: [], totalLines: 0 };
  }
  if (start > cached.totalLines) return null;

  const requestedEnd = start + incoming.limit - 1;
  const wantedEnd = Math.min(requestedEnd, cached.totalLines);
  const first = cached.lines.length > 0 ? cached.lines[0].number : null;
  const last = cached.lines.length > 0 ? cached.lines[cached.lines.length - 1].number : null;
  if (first === null || last === null) return null;
  if (start < first || wantedEnd > last) return null;

  const lines = [];
  for (const line of cached.lines) {
    if (line.number >= start && line.number <= wantedEnd) lines.push(line);
  }
  if (lines.length !== wantedEnd - start + 1) return null;
  return { path: cached.path, offset: start, lines, totalLines: cached.totalLines };
}
