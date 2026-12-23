import fs from "fs";
import path from "path";
import { RespEncoder } from "../protocol/resp/encoder.js";
import { RespParser } from "../protocol/resp/parser.js";
import { KeyValueStore } from "../storage/memory-store.js";
import { FsyncPolicy } from "../protocol/resp/types.js";
import { CommandRouter } from "../server/router.js";
import { logger } from "../observability/logger.js";
import { replaceFile } from "./files.js";

export { FsyncPolicy };

const NO_LIMITS = { maxBulk: Infinity, maxArgs: Infinity, maxCommand: Infinity };

/** Smallest set of commands that rebuilds the current data. */
function* snapshotCommands(store: KeyValueStore): Generator<string[]> {
  for (const [key, { value, expiresAt }] of store.liveEntries()) {
    if (typeof value === "string") yield ["SET", key, value];
    else if (value instanceof Map) yield ["HSET", key, ...[...value].flat()];
    else yield ["SADD", key, ...value];
    if (expiresAt !== null) yield ["PEXPIREAT", key, String(expiresAt)];
  }
}

export class AofEngine {
  /** True after a write error, until a later write succeeds. */
  public failed = false;
  private fd: number | null = null;
  private syncTimer: NodeJS.Timeout | null = null;
  private queue: Buffer[] = []; // not written yet; kept when a write fails
  private unsynced = false;

  constructor(
    private filepath: string = "appendonly.aof",
    public readonly policy: FsyncPolicy = "everysec"
  ) {}

  public init(): void {
    fs.mkdirSync(path.dirname(this.filepath), { recursive: true });
    this.fd = fs.openSync(this.filepath, "a+");
    if (this.policy === "everysec") {
      this.syncTimer = setInterval(() => this.flush(true), 1000);
      this.syncTimer.unref();
    }
  }

  public write(args: string[]): void {
    if (this.fd === null) return;
    this.queue.push(RespEncoder.commandToBuffer(args));
    this.flush(this.policy === "always");
  }

  /** Writes queued commands. On an error, sets `failed` and keeps what was not written. */
  public flush(sync = false): void {
    if (this.fd === null) return;
    try {
      while (this.queue.length > 0) {
        const written = fs.writeSync(this.fd, this.queue[0]);
        this.unsynced = true;
        if (written < this.queue[0].length) this.queue[0] = this.queue[0].subarray(written);
        else this.queue.shift();
      }
      if (sync && this.unsynced) {
        fs.fsyncSync(this.fd);
        this.unsynced = false;
      }
      this.failed = false;
    } catch (err) {
      if (!this.failed) logger.error("Error writing AOF", { error: String(err) });
      this.failed = true;
    }
  }

  public hasData(): boolean {
    return fs.existsSync(this.filepath) && fs.statSync(this.filepath).size > 0;
  }

  /**
   * Rebuilds the store from the log. If the end is cut off or unreadable, that part is
   * moved to a separate file, so new writes are never appended to a broken command.
   */
  public replay(store: KeyValueStore): number {
    if (!this.hasData()) return 0;
    const content = fs.readFileSync(this.filepath);
    const parser = new RespParser(NO_LIMITS, false);
    parser.append(content);
    const router = new CommandRouter(store);

    let replayed = 0;
    let skipped = 0;
    let problem = "incomplete last command";
    store.loading = true;
    try {
      for (let args = parser.parse(); args; args = parser.parse()) {
        try {
          router.execute(args);
          replayed++;
        } catch {
          skipped++; // one bad command must not stop the server from starting
        }
      }
    } catch (err) {
      problem = String(err);
    } finally {
      store.loading = false;
    }

    if (parser.consumed < content.length) {
      const saved = `${this.filepath}.dropped.${Date.now()}`;
      fs.writeFileSync(saved, content.subarray(parser.consumed));
      fs.truncateSync(this.filepath, parser.consumed);
      logger.warn("AOF was cut back to its last complete command", {
        problem,
        droppedBytes: content.length - parser.consumed,
        saved
      });
    }
    if (skipped > 0) logger.warn("AOF commands skipped because they failed", { skipped });
    logger.info("AOF replay complete", { filepath: this.filepath, replayed });
    return replayed;
  }

  /** Replaces the log with the current data. Blocks other commands while it runs. */
  public rewrite(store: KeyValueStore): boolean {
    if (this.fd === null) return false;
    try {
      replaceFile(
        this.filepath,
        (function* () {
          // An empty log would mean "no data yet", and an old snapshot would be loaded at the next start.
          if (store.dbsize() === 0) yield RespEncoder.commandToBuffer(["FLUSHDB"]);
          for (const args of snapshotCommands(store)) yield RespEncoder.commandToBuffer(args);
        })(),
        () => {
          // Windows cannot replace a file that is open.
          fs.closeSync(this.fd!);
          this.fd = null;
        }
      );
      this.queue = []; // already part of the snapshot
      this.unsynced = this.failed = false;
      logger.info("AOF rewritten", { filepath: this.filepath });
      return true;
    } catch (err) {
      logger.error("AOF rewrite failed", { error: String(err) });
      return false;
    } finally {
      try {
        this.fd ??= fs.openSync(this.filepath, "a+");
      } catch (err) {
        logger.error("Cannot reopen the AOF", { error: String(err) });
        this.failed = true;
      }
    }
  }

  public close(): void {
    if (this.syncTimer) clearInterval(this.syncTimer);
    this.syncTimer = null;
    this.flush(true);
    if (this.fd !== null) fs.closeSync(this.fd);
    this.fd = null;
  }
}
