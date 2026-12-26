import { createHash } from 'node:crypto';
import { open, stat, access, constants } from 'node:fs/promises';

// A digest alone cannot distinguish a replacement with identical contents.
export async function readStamp(filePath) {
  try {
    await access(filePath, constants.R_OK);
    const s = await stat(filePath, { bigint: true });
    if (!s.isFile()) return null;
    return {
      size: Number(s.size),
      key: [s.dev, s.ino, s.birthtimeNs, s.ctimeNs, s.mtimeNs, s.size, s.mode].join('/'),
    };
  } catch {
    return null;
  }
}

export async function fileDigest(filePath, { maxBytes, signal } = {}) {
  if (typeof filePath !== 'string' || filePath.length === 0) return null;
  let handle;
  try {
    handle = await open(filePath, 'r');
  } catch {
    return null;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) return null;
    if (maxBytes !== undefined && info.size > maxBytes) return null;

    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let position = 0;
    let total = 0;
    while (true) {
      if (signal?.aborted) {
        throw signal.reason instanceof Error ? signal.reason : new Error('aborted');
      }
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
      if (bytesRead === 0) break;
      position += bytesRead;
      total += bytesRead;
      if (maxBytes !== undefined && total > maxBytes) return null;
      hash.update(buffer.subarray(0, bytesRead));
    }
    return hash.digest('hex');
  } finally {
    await handle.close();
  }
}
