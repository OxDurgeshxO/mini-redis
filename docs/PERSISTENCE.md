# Persistence & Durability Architecture: mini-redis

## 1. Overview of Durability Modes

`mini-redis` provides two distinct durability subsystems:
1. **Append-Only File (AOF)**: Operation logging capturing every state-altering mutation in wire-compatible RESP format.
2. **Redis Database Snapshot (RDB)**: Point-in-time binary snapshotting of in-memory data structures with SHA-256 integrity verification.

By default, **AOF is enabled** with the `everysec` synchronization policy.

---

## 2. AOF Synchronization Policies (`appendfsync`)

| Policy | Behavior | AOF Append Rate (median) | Data Loss Window |
|---|---|---|---|
| `always` | `fsync` executed synchronously after every single write command. | 1,363 ops/sec (I/O bound) | 0 seconds (maximum durability) |
| `everysec` *(default)* | Buffered writes flushed to OS cache immediately; background timer runs `fsync` every 1,000ms. | 98,068 ops/sec | About 1 second if the computer crashes |
| `no` | Flushed to OS buffer cache; OS flushes to physical disk when ready. | 104,309 ops/sec | Dependent on OS buffer flush (~30s) |

Rates were measured on version 2.1.0 and come from direct engine tests with no network, 1,500 `SET` commands each. See [BENCHMARKS.md](./BENCHMARKS.md#6-persistence-performance-impact) for the setup and ranges.

---

## 3. AOF Log Compaction (`BGREWRITEAOF`)

Over time, write-heavy workloads cause the AOF log to grow indefinitely (e.g. 100,000 `INCR counter` commands). Compaction synthesizes the exact current state of the database into the minimum number of commands:
- 100,000 `INCR counter` -> 1 `SET counter 100000`
- Intermediate writes to deleted keys are omitted entirely.
- Expiry times are kept as fixed points in time (`PEXPIREAT`), so they do not restart after a reboot.

Compaction writes a temporary file, syncs it to disk and renames it over the log, so a crash leaves either the old log or the new one. Other commands wait while it runs.

---

## 4. RDB Snapshots (`SAVE` & `BGSAVE`)

RDB snapshots freeze the database into an immutable file (`dump.rdb`). The format is this project's own, so real Redis cannot read it, and this server cannot read a real Redis file:
```text
+-------------------+-----------------------------------+------+
| REDIS0009 (9B)    | JSON Envelope with SHA-256 Checksum | 0xFF |
+-------------------+-----------------------------------+------+
```

### Checksum Validation
When restoring an RDB file, the engine recalculates the SHA-256 hash across the serialized dataset. If any byte was corrupted or tampered with on disk, the snapshot is rejected and an error is logged, preventing corrupted state initialization.

---

## 5. What Happens at Startup

1. **AOF on, with data:** only the AOF is loaded. It holds every change, so loading the snapshot too would apply commands twice.
2. **AOF on, but empty or missing:** the snapshot is loaded and copied into a new AOF.
3. **`--no-aof`:** only the snapshot is loaded. Nothing is saved unless you run `SAVE` or `BGSAVE`, not even on a clean shutdown.

If the end of the AOF is cut off or damaged, everything before it is loaded. The damaged part is moved to `appendonly.aof.dropped.<timestamp>` and a warning is logged.

If a write to the AOF fails, for example because the disk is full, write commands return `-MISCONF` and `/healthz` returns 503 until writing works again. Reads keep working. The change that got the error stays in memory and is written once the disk recovers.

### Upgrading from 2.1.0 or older

Older versions loaded the snapshot and then the AOF. Version 2.2.0 uses only the AOF when it has data. If you ever ran with `--no-aof` and saved a snapshot, an older AOF in the same folder would now win. Back up both files first, and move the older one away.

---

## 6. Backup & Restore Runbook

### Creating a Hot Backup
1. Trigger background snapshot:
   ```bash
   redis-cli -p 6379 BGSAVE
   ```
2. Wait until `LASTSAVE` changes.
3. Copy `dump.rdb` to offsite storage:
   ```bash
   cp dump.rdb /backups/dump-$(date +%Y%m%d%H%M%S).rdb
   ```

### Restoring from Backup
1. Stop the running `mini-redis` instance.
2. Copy the backup file into the data directory as `dump.rdb`:
   ```bash
   cp /backups/dump-20261116.rdb ./dump.rdb
   ```
3. Move the old `appendonly.aof` out of the data directory. If it stays, the server uses it and ignores the snapshot.
4. Start `mini-redis`. It loads the snapshot and copies it into a new AOF.
