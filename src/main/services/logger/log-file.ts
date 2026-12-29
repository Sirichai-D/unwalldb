import * as fs from 'node:fs';

export const MAX_LOG_BYTES = 10 * 1024 * 1024;

/** Before an append: a log over the limit becomes `.1`, and the previous `.1` becomes `.2` */
export function rotateLog(filePath: string, maxBytes: number = MAX_LOG_BYTES): void {
  try {
    if (fs.statSync(filePath).size <= maxBytes) return;
    if (fs.existsSync(`${filePath}.1`)) fs.renameSync(`${filePath}.1`, `${filePath}.2`);
    fs.renameSync(filePath, `${filePath}.1`);
  } catch {
    // No log yet, or another program holds it open: keep appending to the same file
  }
}
