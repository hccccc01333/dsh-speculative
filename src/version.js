import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';

export async function fileDigest(filePath, { maxBytes, signal } = {}) {
  if (typeof filePath !== 'string' || filePath.length === 0) return null;
  const info = await stat(filePath);
  if (!info.isFile()) return null;
  if (maxBytes !== undefined && info.size > maxBytes) return null;
  const bytes = await readFile(filePath, signal ? { signal } : undefined);
  if (maxBytes !== undefined && bytes.byteLength > maxBytes) return null;
  return createHash('sha256').update(bytes).digest('hex');
}
