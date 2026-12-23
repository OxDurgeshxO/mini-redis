import fs from "fs";
import crypto from "crypto";
import { KeyValueStore, Value } from "../storage/memory-store.js";
import { logger } from "../observability/logger.js";
import { replaceFile } from "./files.js";

const MAGIC = "REDIS0009";
type Row = [type: "string" | "hash" | "set", key: string, value: any, expiresAt: number | null];

const sha256 = (text: string) => crypto.createHash("sha256").update(text).digest("hex");
// Version 2 files held normal text. The store keeps one character per byte.
const toBytes = (text: string) => Buffer.from(text, "utf-8").toString("latin1");

function readVersion2(data: any): Row[] {
  const { strings = {}, hashes = {}, sets = {} } = data;
  if (data.checksum && sha256(JSON.stringify({ strings, hashes, sets })) !== data.checksum) {
    throw new Error("checksum mismatch");
  }
  return [
    ...Object.entries<any>(strings).map(([k, v]): Row => ["string", toBytes(k), toBytes(v.value), v.expiresAt]),
    ...Object.entries<any>(hashes).map(
      ([k, v]): Row => ["hash", toBytes(k), Object.entries<string>(v).map((pair) => pair.map(toBytes)), null]
    ),
    ...Object.entries<any>(sets).map(([k, v]): Row => ["set", toBytes(k), v.map(toBytes), null])
  ];
}

/** Snapshot file: magic, JSON with a SHA-256 checksum, 0xFF. This is not the real Redis RDB format. */
export class RdbSnapshotEngine {
  /** Unix time in seconds of the last successful save. */
  public lastSave = Math.floor(Date.now() / 1000);
  public lastOk = true;

  constructor(private filepath: string = "dump.rdb") {}

  public save(store: KeyValueStore): boolean {
    try {
      const rows: Row[] = [];
      for (const [key, { value, expiresAt }] of store.liveEntries()) {
        if (typeof value === "string") rows.push(["string", key, value, expiresAt]);
        else rows.push([value instanceof Map ? "hash" : "set", key, [...value], expiresAt]);
      }
      const checksum = sha256(JSON.stringify(rows));
      const body = JSON.stringify({ version: 3, createdAt: Date.now(), checksum, rows });
      replaceFile(this.filepath, [Buffer.from(MAGIC), Buffer.from(body, "utf-8"), Buffer.from([0xff])]);
      this.lastSave = Math.floor(Date.now() / 1000);
      this.lastOk = true;
      logger.info("Snapshot saved", { path: this.filepath, keys: rows.length });
    } catch (err) {
      logger.error("Failed to save snapshot", { error: String(err) });
      this.lastOk = false;
    }
    return this.lastOk;
  }

  public restore(store: KeyValueStore): boolean {
    if (!fs.existsSync(this.filepath)) return false;
    try {
      const file = fs.readFileSync(this.filepath);
      if (file.toString("latin1", 0, MAGIC.length) !== MAGIC || file[file.length - 1] !== 0xff) {
        throw new Error("not a mini-redis snapshot, or cut off");
      }
      const data = JSON.parse(file.toString("utf-8", MAGIC.length, file.length - 1));
      const rows: Row[] = data.version === 3 ? data.rows : readVersion2(data);
      if (data.version === 3 && sha256(JSON.stringify(rows)) !== data.checksum) throw new Error("checksum mismatch");

      store.loading = true;
      for (const [type, key, value, expiresAt] of rows) {
        const typed: Value = type === "string" ? value : type === "hash" ? new Map(value) : new Set(value);
        store.put(key, typed, expiresAt);
      }
      logger.info("Snapshot restored", { keys: store.dbsize() });
      return true;
    } catch (err) {
      logger.error("Snapshot not loaded", { path: this.filepath, error: String(err) });
      return false;
    } finally {
      store.loading = false;
    }
  }
}
