import { extractJsonStringField } from '../stream-args.js';

const NO_ARG_TOOLS = new Set(['files.list', 'git.status', 'git.diff', 'git.show']);
const SUPPORTED = new Set(['grep', 'glob', ...NO_ARG_TOOLS]);

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * Turns streamed read-only tool-call name/argument fragments into a safe
 * speculative preview request. No-arg tools require complete JSON; grep/glob
 * require a complete quoted pattern field and only the pattern key.
 */
export function previewFromStreamedToolCall(name, rawArgs, complete = false) {
  if (typeof name !== 'string' || !SUPPORTED.has(name)) return null;
  const text = typeof rawArgs === 'string' ? rawArgs.trim() : '';
  let parsed = null;
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  } else if (complete) {
    parsed = {};
  }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const keys = Object.keys(parsed);
    if (NO_ARG_TOOLS.has(name)) return { toolName: name, args: parsed };
    if ((name === 'grep' || name === 'glob') && keys.length === 1 && typeof parsed.pattern === 'string' && parsed.pattern.trim().length > 0) {
      return { toolName: name, args: { pattern: parsed.pattern.trim() } };
    }
    return null;
  }
  if (!complete && (name === 'grep' || name === 'glob')) {
    if (!/^\s*\{\s*"pattern"\s*:/.test(text)) return null;
    const pattern = extractJsonStringField(text, 'pattern');
    if (typeof pattern === 'string' && pattern.trim().length > 0) {
      return { toolName: name, args: { pattern: pattern.trim() } };
    }
  }
  return null;
}

export function streamPreviewKey(sessionId, toolName, args) {
  return `${sessionId}\u0000${toolName}\u0000${canonical(args)}`;
}
