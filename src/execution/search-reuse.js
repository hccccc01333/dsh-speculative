import { createToolPreviewCache } from './tool-preview-cache.js';

/** Only committed, pattern-only grep calls may use this separate cache. */
export function createSearchReuseCache(options) {
  const cache = createToolPreviewCache(options);
  return {
    ...cache,
    remember(agentId, pattern, result, version) {
      if (typeof pattern !== 'string' || !pattern) return false;
      return cache.remember(agentId, 'grep', { pattern }, result, version);
    },
    lookup(agentId, args, version) {
      if (!args || typeof args !== 'object' || Array.isArray(args) ||
          Object.keys(args).length !== 1 || !Object.hasOwn(args, 'pattern') ||
          typeof args.pattern !== 'string' || !args.pattern) return null;
      return cache.lookup(agentId, 'grep', args, version);
    },
  };
}
