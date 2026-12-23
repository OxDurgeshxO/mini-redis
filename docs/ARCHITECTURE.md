# Architecture & System Design: mini-redis

## 1. System Overview

`mini-redis` is an in-memory data store that supports a subset of Redis. It reads RESP2 and RESP3 over TCP sockets, expires keys, evicts keys when memory is full, and saves data with an Append-Only File (AOF) and snapshots.

```mermaid
flowchart TD
    Client["redis-cli / Redis SDK (TCP)"] --> Listener["TCP Server (src/server/tcp-server.ts)"]
    Listener --> Conn["Connection Handler (src/server/connection.ts)"]
    Conn --> Parser["RESP Parser (src/protocol/resp/parser.ts)"]
    Parser --> Router["Command Router (src/server/router.ts)"]
    
    Router --> Commands["Command Handlers (src/commands/)"]
    Commands --> Store["Memory Store (src/storage/memory-store.ts)"]
    
    Router -- Mutating Commands --> AOF["AOF Engine (src/persistence/aof.ts)"]
    AOF --> AOFDisk[("appendonly.aof")]
    Store -- SAVE / BGSAVE --> RDB["RDB Snapshot Engine (src/persistence/rdb-snapshot.ts)"]
    RDB --> RDBDisk[("dump.rdb")]
    
    Router --> Metrics["Prometheus Metrics & Health (src/observability/metrics.ts)"]
    Metrics --> HTTP[":9121 /metrics & /healthz"]
```

---

## 2. Component Design

### 2.1 Server & Networking Layer (`src/server/`)
- **`tcp-server.ts`**: Oversees the TCP socket listener, client tracking, connection ceilings (`maxclients`), backpressure handling, and graceful shutdown orchestration (`SIGINT` / `SIGTERM`).
- **`connection.ts`**: Encapsulates client socket state, per-connection buffer accumulation, protocol version negotiation (`HELLO`), pipelining execution, and socket draining.
- **`router.ts`**: Looks each command up in a table, checks the argument count and login, and runs it. If the data changed, it logs the resulting state to the AOF, not the command text. For example, `EXPIRE` is logged as a fixed point in time.

### 2.2 Protocol Layer (`src/protocol/resp/`)
- **`parser.ts`**: Streaming parser for commands sent as arrays of bulk strings or as inline text. Keeps partial commands until the rest arrives, and enforces size limits. Arguments are strings with one character per byte, so binary data survives.
- **`encoder.ts`**: Turns replies into bytes (`+OK`, `$-1`, `*2`, `:42`, `-ERR`).

### 2.3 Storage Layer (`src/storage/`)
- **`memory-store.ts`**: One map of keys to strings, hashes and sets, each with an optional expiry time. Keeps a running total of estimated bytes for `maxmemory`. Expired keys are removed in two ways:
  1. *Lazy Expiration*: A key is checked when it is used.
  2. *Active Expiration*: A timer checks keys that have an expiry time.

### 2.4 Persistence Layer (`src/persistence/`)
- **`aof.ts`**: Logs every change with a choice of sync policy (`always`, `everysec`, `no`), replays the log at startup, and rewrites it for `BGREWRITEAOF`.
- **`files.ts`**: Replaces a file safely: write a temporary file, sync, rename.
- **`rdb-snapshot.ts`**: Point-in-time binary snapshotting with `REDIS0009` header, JSON state payload, and cryptographic SHA-256 integrity checksums.
- **`recovery.ts`**: Loads the AOF if it has data, otherwise the snapshot. See [PERSISTENCE.md](./PERSISTENCE.md#5-what-happens-at-startup).

### 2.5 Observability Layer (`src/observability/`)
- **`logger.ts`**: Structured JSON logging emitting level, timestamp, pid, and correlation context.
- **`metrics.ts`**: Prometheus registry providing counters and gauges over an embedded HTTP service on port 9121.
