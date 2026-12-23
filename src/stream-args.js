export function extractJsonStringField(raw, field) {
  if (typeof raw !== 'string') return null;
  const key = JSON.stringify(field);
  const keyIndex = raw.indexOf(key);
  if (keyIndex < 0) return null;

  let index = keyIndex + key.length;
  while (index < raw.length && /\s/.test(raw[index])) index += 1;
  if (raw[index] !== ':') return null;
  index += 1;
  while (index < raw.length && /\s/.test(raw[index])) index += 1;
  if (raw[index] !== '"') return null;

  const start = index;
  index += 1;
  let escaped = false;
  for (; index < raw.length; index += 1) {
    const char = raw[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (char === '\\') {
      escaped = true;
      continue;
    }
    if (char === '"') {
      try {
        const value = JSON.parse(raw.slice(start, index + 1));
        return typeof value === 'string' && value.length > 0 ? value : null;
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function filePathFromArguments(raw) {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  try {
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof parsed.file_path === 'string' &&
      parsed.file_path.length > 0
    ) {
      return parsed.file_path;
    }
  } catch {
    // Partial JSON is expected while a tool-call argument is still streaming.
  }
  if (!/^\s*\{\s*"file_path"\s*:/.test(raw)) return null;
  return extractJsonStringField(raw, 'file_path');
}
