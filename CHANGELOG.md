# Changelog: mini-redis

All notable changes to this project will be documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [2.2.0] - 2026-12-24

### Security
- Optional password: `REDIS_PASSWORD` and `AUTH`.
- The server listens on `127.0.0.1` by default. Set `HOST` to change it.
- Malformed input can no longer crash or hang the server, with or without a password. It closes only that connection.
- Size limits on commands, with much lower limits before login.
- The metrics port listens on `HOST` (default `127.0.0.1`) instead of every address.
- The Docker image no longer contains npm.

### Fixed
- Restarting no longer applies commands twice, brings back deleted, flushed or evicted keys, or fails to start on some data.
- A cut-off AOF no longer swallows later writes. The damaged part is kept in a separate file.
- Failed AOF writes are reported (`-MISCONF`, `/healthz` 503) instead of returning `OK`.
- A crash during `BGREWRITEAOF` or `SAVE` no longer loses the old file.
- Keys and values can hold any bytes.
- `maxmemory` covers hashes and sets, accepts units such as `100mb`, and is much faster with many keys.
- `INCR` and `APPEND` keep the expiry time. Hashes and sets can expire, be renamed and report their type.
- `npm run demo` and the smoke test work again.

### Added
- `SETEX` `PSETEX` `SETNX` `GETSET` `GETDEL` `MGET` `MSET` `INCRBY` `DECRBY` `UNLINK` `PEXPIRE` `EXPIREAT` `PEXPIREAT` `PTTL` `SCAN` `HMGET` `HDEL` `HLEN` `HEXISTS` `HKEYS` `HVALS` `SREM` `SCARD` `SELECT 0` `FLUSHALL` `TIME` `LASTSAVE` `QUIT`, and the `KEEPTTL`, `EXAT` and `PXAT` options of `SET`.

### Changed
- **When the AOF has data, the snapshot is ignored at startup.** See "Upgrading" in `docs/PERSISTENCE.md`.
- `SISMEMBER` returns an integer in RESP3, as Redis does.
- The Docker image keeps its data in `/data`.
- The Kubernetes manifest needs a password secret and creates its own volume claim.

### Removed
- Command latency histogram, the single executable build, which did not run, and npm package publishing.

---

## [2.1.0] - 2026-11-16

### Added
- `CLUSTER` information commands. The server still runs alone.

---

## [2.0.0] - 2026-11-16

### Added
- **Streaming RESP2 Protocol Parser**: Full zero-copy capable parser supporting arrays, bulk strings, integers, simple strings, nulls, and inline commands.
- **Pipelining & Partial Framing**: Accumulates fragmented TCP packets across network boundaries and processes pipelined command streams.
- **Dual Persistence Subsystems**:
  - Write-ahead AOF engine with configurable `appendfsync` policies (`always`, `everysec`, `no`).
  - Atomic AOF rewrite and compaction (`BGREWRITEAOF`).
  - RDB point-in-time snapshotting with `REDIS0009` envelope and cryptographic SHA-256 integrity verification.
  - Automatic boot recovery sequence replaying snapshots and log journals.
- **Memory Management & Eviction**:
  - Enforces configurable `maxmemory` ceilings.
  - Eviction policies: `noeviction`, `allkeys-lru`, and `volatile-ttl`.
- **TTL Schedulers**: Hybrid active background sampling sweeps + lazy read expiration.
- **Observability**:
  - Embedded Prometheus HTTP exporter on `:9121/metrics`.
  - Kubernetes health probes on `:9121/healthz`.
  - Structured JSON logging with configurable log severity levels.
- **Testing & Benchmarks**:
  - 46 automated tests across protocol conformance, AOF crash-recovery, fast-check property fuzzing, and operations.
  - Multi-dimensional benchmark suite measuring throughput (ops/sec), p50/p95/p99 latency, concurrency scaling, and memory efficiency.
- **Deployment**:
  - Multi-stage Docker image with container health checks.
  - Production Kubernetes deployment manifest (`k8s/deployment.yaml`).
  - Full documentation suite (`ARCHITECTURE.md`, `PROTOCOL.md`, `COMMANDS.md`, `PERSISTENCE.md`, `BENCHMARKS.md`, `OPERATIONS.md`, `ROADMAP.md`, `OVERVIEW.md`).

---

## [1.1.0] - 2026-11-15
### Added
- Initial experimental RESP3 protocol handshake (`HELLO 3`).
- Basic AOF logging prototype.
- GitHub Packages publish workflow.
