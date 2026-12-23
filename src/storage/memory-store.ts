import { CommandError } from "../protocol/resp/encoder.js";
import { EvictionPolicy } from "../protocol/resp/types.js";
import { metrics } from "../observability/metrics.js";

export type Value = string | Map<string, string> | Set<string>;

export interface Entry {
  value: Value;
  expiresAt: number | null; // epoch ms
  size: number;
}

export interface StoreOptions {
  maxMemoryBytes?: number;
  evictionPolicy?: EvictionPolicy;
}

const KEY_OVERHEAD = 64;
const ITEM_OVERHEAD = 32;
const INT64_MAX = 2n ** 63n - 1n;
const INT64_MIN = -(2n ** 63n);

export function parseInt64(text: string): bigint {
  if (/^(0|-?[1-9]\d{0,18})$/.test(text)) {
    const n = BigInt(text);
    if (n >= INT64_MIN && n <= INT64_MAX) return n;
  }
  throw new CommandError("value is not an integer or out of range");
}

/** Accepts plain bytes or Redis units: 100kb, 100mb, 1gb (1024) and 100k, 100m, 1g (1000). */
export function parseMemory(text: string): number {
  const m = /^(\d+)(b|k|kb|m|mb|g|gb)?$/i.exec(text.trim());
  const units: Record<string, number> = { b: 1, k: 1e3, kb: 1024, m: 1e6, mb: 1024 ** 2, g: 1e9, gb: 1024 ** 3 };
  const bytes = m ? Number(m[1]) * units[(m[2] ?? "b").toLowerCase()] : NaN;
  if (!Number.isSafeInteger(bytes)) throw new CommandError("argument must be a memory value");
  return bytes;
}

function sizeOf(key: string, value: Value): number {
  let size = key.length + KEY_OVERHEAD;
  if (typeof value === "string") return size + value.length;
  if (value instanceof Map) for (const [f, v] of value) size += f.length + v.length + ITEM_OVERHEAD;
  else for (const m of value) size += m.length + ITEM_OVERHEAD;
  return size;
}

/** Keys and values are latin1 strings, so .length is the byte length. */
export class KeyValueStore {
  // With allkeys-lru, reads move a key to the end, so the first key is the least recently used.
  private entries: Map<string, Entry> = new Map();
  private volatile: Set<string> = new Set(); // keys with an expiry
  private sweep: Iterator<string> = this.volatile.values();
  private usedBytes = 0;
  private maxMemoryBytes: number;
  private evictionPolicy: EvictionPolicy;
  private timer: NodeJS.Timeout;

  /** Goes up on every change, so callers can tell whether a command modified anything. */
  public changes = 0;
  /** While loading from disk the memory limit is ignored. */
  public loading = false;
  public onEvict: (key: string) => void = () => {};

  constructor(options: StoreOptions = {}) {
    this.maxMemoryBytes = options.maxMemoryBytes ?? 0;
    this.evictionPolicy = options.evictionPolicy ?? "noeviction";
    this.timer = setInterval(() => this.expireCycle(), 100);
    this.timer.unref();
  }

  public destroy(): void {
    clearInterval(this.timer);
  }

  // --- Configuration and memory ---
  public setConfig(param: string, value: string): boolean {
    const p = param.toLowerCase();
    if (p === "maxmemory") {
      this.maxMemoryBytes = parseMemory(value);
      return true;
    }
    if (p === "maxmemory-policy" && ["noeviction", "allkeys-lru", "volatile-ttl"].includes(value)) {
      this.evictionPolicy = value as EvictionPolicy;
      return true;
    }
    return false;
  }

  public getConfig(param: "maxmemory" | "maxmemory-policy"): string {
    return param === "maxmemory" ? String(this.maxMemoryBytes) : this.evictionPolicy;
  }

  public getEstimatedMemory(): number {
    return this.usedBytes;
  }

  private makeRoom(bytes: number): void {
    if (this.maxMemoryBytes <= 0 || this.loading) return;
    while (this.usedBytes + bytes > this.maxMemoryBytes) {
      const victim = this.pickVictim();
      if (victim === undefined) {
        throw new CommandError("OOM command not allowed when used memory > 'maxmemory'.");
      }
      this.remove(victim);
      metrics.incrementEvictedKeys(1);
      this.onEvict(victim);
    }
  }

  private pickVictim(): string | undefined {
    if (this.evictionPolicy === "allkeys-lru") return this.entries.keys().next().value;
    if (this.evictionPolicy === "noeviction") return undefined;
    // ponytail: scans every key with an expiry; use a heap if volatile-ttl gets slow.
    let victim: string | undefined;
    let soonest = Infinity;
    for (const key of this.volatile) {
      const at = this.entries.get(key)!.expiresAt!;
      if (at < soonest) [soonest, victim] = [at, key];
    }
    return victim;
  }

  // --- Entries ---
  /** Live entry for a key, dropping it if it has expired. */
  public peek(key: string): Entry | undefined {
    const entry = this.entries.get(key);
    if (entry && entry.expiresAt !== null && Date.now() >= entry.expiresAt) {
      this.remove(key);
      metrics.incrementExpiredKeys(1);
      return undefined;
    }
    return entry;
  }

  private read<T extends Value>(key: string, isType: (v: Value) => v is T): T | null {
    const entry = this.peek(key);
    if (!entry) return null;
    if (!isType(entry.value)) {
      throw new CommandError("WRONGTYPE Operation against a key holding the wrong kind of value");
    }
    if (this.maxMemoryBytes > 0 && this.evictionPolicy === "allkeys-lru") {
      this.entries.delete(key);
      this.entries.set(key, entry);
    }
    return entry.value;
  }
  private str = (key: string) => this.read(key, (v): v is string => typeof v === "string");
  private hash = (key: string) => this.read(key, (v): v is Map<string, string> => v instanceof Map);
  private members = (key: string) => this.read(key, (v): v is Set<string> => v instanceof Set);

  private remove(key: string): boolean {
    const entry = this.entries.get(key);
    if (!entry) return false;
    this.usedBytes -= entry.size;
    this.volatile.delete(key);
    return this.entries.delete(key);
  }

  /** Replaces a key, whatever its type. An expiry in the past deletes it. */
  public put(key: string, value: Value, expiresAt: number | null = null): void {
    const size = sizeOf(key, value);
    this.makeRoom(size - (this.entries.get(key)?.size ?? 0));
    this.remove(key);
    this.changes++;
    if (expiresAt !== null && expiresAt <= Date.now()) return;
    this.entries.set(key, { value, expiresAt, size });
    this.usedBytes += size;
    if (expiresAt !== null) this.volatile.add(key);
  }

  private grow(key: string, bytes: number): void {
    const entry = this.entries.get(key)!;
    entry.size += bytes;
    this.usedBytes += bytes;
    this.changes++;
  }

  public delete(key: string): boolean {
    if (!this.peek(key)) return false;
    this.changes++;
    return this.remove(key);
  }

  public exists(key: string): boolean {
    return this.peek(key) !== undefined;
  }

  public type(key: string): string {
    const value = this.peek(key)?.value;
    if (value === undefined) return "none";
    return typeof value === "string" ? "string" : value instanceof Map ? "hash" : "set";
  }

  public rename(from: string, to: string): boolean {
    const entry = this.peek(from);
    if (!entry) return false;
    this.changes++;
    if (from === to) return true;
    this.remove(from);
    this.remove(to);
    entry.size += to.length - from.length;
    this.entries.set(to, entry);
    this.usedBytes += entry.size;
    if (entry.expiresAt !== null) this.volatile.add(to);
    return true;
  }

  public *liveEntries(): Generator<[string, Entry]> {
    const now = Date.now();
    for (const pair of this.entries) {
      if (pair[1].expiresAt === null || pair[1].expiresAt > now) yield pair;
    }
  }

  public dbsize(): number {
    let dead = 0;
    const now = Date.now();
    for (const key of this.volatile) if (this.entries.get(key)!.expiresAt! <= now) dead++;
    return this.entries.size - dead;
  }

  public flushdb(): void {
    this.entries.clear();
    this.volatile.clear();
    this.usedBytes = 0;
    this.changes++;
  }

  // --- Expiry ---
  public expireAt(key: string, at: number | null): boolean {
    const entry = this.peek(key);
    if (!entry || (at === null && entry.expiresAt === null)) return false;
    this.changes++;
    if (at !== null && at <= Date.now()) return this.remove(key);
    entry.expiresAt = at;
    if (at === null) this.volatile.delete(key);
    else this.volatile.add(key);
    return true;
  }

  /** Milliseconds left, -1 without an expiry, -2 if the key does not exist. */
  public pttl(key: string): number {
    const entry = this.peek(key);
    if (!entry) return -2;
    return entry.expiresAt === null ? -1 : entry.expiresAt - Date.now();
  }

  /** Checks 20 keys at a time, carrying on from the last pass, and repeats while many are dead. */
  public expireCycle(): void {
    for (let round = 0; round < 50; round++) {
      let dead = 0;
      for (let i = 0; i < 20; i++) {
        const next = this.sweep.next();
        if (next.done) {
          this.sweep = this.volatile.values();
          return;
        }
        if (!this.peek(next.value)) dead++;
      }
      if (dead < 5) return;
    }
  }

  // --- Strings ---
  public set(key: string, value: string, ttlMs?: number): void {
    this.put(key, value, ttlMs === undefined ? null : Date.now() + ttlMs);
  }

  public get(key: string): string | null {
    return this.str(key);
  }

  public incr(key: string, delta: bigint): bigint {
    const next = parseInt64(this.str(key) ?? "0") + delta;
    if (next > INT64_MAX || next < INT64_MIN) throw new CommandError("increment or decrement would overflow");
    this.put(key, String(next), this.entries.get(key)?.expiresAt ?? null);
    return next;
  }

  public append(key: string, suffix: string): number {
    const next = (this.str(key) ?? "") + suffix;
    this.put(key, next, this.entries.get(key)?.expiresAt ?? null);
    return next.length;
  }

  // --- Hashes ---
  public hset(key: string, pairs: string[]): number {
    let map = this.hash(key);
    let bytes = map ? 0 : key.length + KEY_OVERHEAD;
    for (let i = 0; i < pairs.length; i += 2) bytes += pairs[i].length + pairs[i + 1].length + ITEM_OVERHEAD;
    this.makeRoom(bytes);
    map = this.hash(key); // making room may have evicted it
    if (!map) this.put(key, (map = new Map()));
    let added = 0;
    for (let i = 0; i < pairs.length; i += 2) {
      const [field, value] = [pairs[i], pairs[i + 1]];
      const old = map.get(field);
      map.set(field, value);
      this.grow(key, old === undefined ? field.length + value.length + ITEM_OVERHEAD : value.length - old.length);
      if (old === undefined) added++;
    }
    return added;
  }

  public hget(key: string, field: string): string | null {
    return this.hash(key)?.get(field) ?? null;
  }

  public hgetall(key: string): Map<string, string> {
    return this.hash(key) ?? new Map();
  }

  public hdel(key: string, fields: string[]): number {
    const map = this.hash(key);
    let removed = 0;
    for (const field of fields) {
      const old = map?.get(field);
      if (old === undefined) continue;
      map!.delete(field);
      this.grow(key, -(field.length + old.length + ITEM_OVERHEAD));
      removed++;
    }
    if (map?.size === 0) this.remove(key);
    return removed;
  }

  // --- Sets ---
  public sadd(key: string, members: string[]): number {
    let set = this.members(key);
    const added = new Set(members.filter((m) => !set?.has(m)));
    if (added.size === 0) return 0;
    let bytes = set ? 0 : key.length + KEY_OVERHEAD;
    for (const m of added) bytes += m.length + ITEM_OVERHEAD;
    this.makeRoom(bytes);
    set = this.members(key);
    if (!set) this.put(key, (set = new Set()));
    for (const m of added) {
      set.add(m);
      this.grow(key, m.length + ITEM_OVERHEAD);
    }
    return added.size;
  }

  public smembers(key: string): Set<string> {
    return this.members(key) ?? new Set();
  }

  public sismember(key: string, member: string): boolean {
    return this.members(key)?.has(member) ?? false;
  }

  public srem(key: string, members: string[]): number {
    const set = this.members(key);
    let removed = 0;
    for (const m of members) {
      if (!set?.delete(m)) continue;
      this.grow(key, -(m.length + ITEM_OVERHEAD));
      removed++;
    }
    if (set?.size === 0) this.remove(key);
    return removed;
  }
}
