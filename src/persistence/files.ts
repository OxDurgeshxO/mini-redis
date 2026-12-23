import fs from "fs";
import path from "path";

/**
 * Writes a temporary file, syncs it to disk, then renames it over the target.
 * A crash at any point leaves either the old file or the new one.
 */
export function replaceFile(target: string, chunks: Iterable<Buffer>, beforeRename: () => void = () => {}): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = `${target}.tmp.${process.pid}`;
  try {
    const fd = fs.openSync(temp, "w");
    try {
      let batch: Buffer[] = [];
      let size = 0;
      const drain = () => {
        const data = Buffer.concat(batch);
        for (let at = 0; at < data.length; ) at += fs.writeSync(fd, data, at);
        batch = [];
        size = 0;
      };
      for (const chunk of chunks) {
        batch.push(chunk);
        size += chunk.length;
        if (size > 1 << 20) drain();
      }
      drain();
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    beforeRename();
    fs.renameSync(temp, target);
  } catch (err) {
    fs.rmSync(temp, { force: true });
    throw err;
  }
}
