# mini-redis

[![CI](https://github.com/OxDurgeshxO/mini-redis/actions/workflows/ci.yml/badge.svg)](https://github.com/OxDurgeshxO/mini-redis/actions/workflows/ci.yml)
[![Security](https://github.com/OxDurgeshxO/mini-redis/actions/workflows/security.yml/badge.svg)](https://github.com/OxDurgeshxO/mini-redis/actions/workflows/security.yml)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7+-blue.svg)](https://www.typescriptlang.org/)
[![Protocol](https://img.shields.io/badge/Protocol-RESP2%20%7C%20RESP3-red.svg)](./docs/PROTOCOL.md)
[![Persistence](https://img.shields.io/badge/Persistence-AOF%20%2B%20RDB-green.svg)](./docs/PERSISTENCE.md)

A Redis-compatible subset, built from scratch in TypeScript to learn how Redis works. It speaks the real Redis protocol, so `redis-cli` and Redis client libraries can connect to it. It is a learning project, not a replacement for Redis: see [what is missing](#not-supported).

---

## Architecture & Protocol Flow

```mermaid
sequenceDiagram
    autonumber
    actor Client as Redis CLI / TCP Client
    participant Server as TCP Server (net.Socket)
    participant Parser as RESP2 / RESP3 Parser
    participant Store as In-Memory Key-Value & Hash/Set Store
    participant AOF as AOF Persistence Engine (WAL)
    participant Sweeper as Active / Passive TTL Sweeper

    Client->>Server: Connect (Raw TCP Stream on port 6379)
    Client->>Server: Send HELLO 3 (Negotiate RESP3)
    Server-->>Client: RESP3 Server Map (%7\r\n...)
    Client->>Server: Send Mutating Command (HSET / SET / SADD)
    Server->>Parser: Parse Raw Bytes Buffer
    Parser->>Store: Execute Command
    Store->>AOF: Log the change, if there was one
    Store->>Sweeper: Register Key TTL (if expiry requested)
    Store-->>Parser: Result Frame
    Parser-->>Server: Serialized Frame Buffer
    Server-->>Client: Send Response
```

---

## Run with Docker (GitHub Container Registry)
```bash
docker run -d -p 127.0.0.1:6379:6379 -v mini_redis_data:/data ghcr.io/oxdurgeshxo/mini-redis:latest
```

This accepts connections from your own computer only and keeps data in the `mini_redis_data` volume. Set `-e REDIS_PASSWORD=...` before opening the port to anyone else.

---

## Architecture & Features

- **RESP2 & RESP3 Parser & Serializer:** Reads commands as arrays or plain text lines. With RESP3, replies use Maps (`%`), Sets (`~`) and Nulls (`_`). Keys and values can hold any bytes.
- **Protocol Handshake (`HELLO`):** Lets clients switch between RESP2 and RESP3.
- **Append-Only File (AOF) Persistence Engine:** Logs every change with a choice of `fsync` policy (`always`, `everysec`, `no`), replays the log at startup, and compacts it on `BGREWRITEAOF`. Compaction blocks other commands while it runs.
- **Snapshots:** Point-in-time snapshots with a SHA-256 check. The file format is this project's own, so real Redis cannot read it.
- **Data Types:** Strings, hashes and sets. Any key can have an expiry time.
- **Memory Limit:** `maxmemory` with `noeviction`, `allkeys-lru` or `volatile-ttl`.

---

## Supported Commands

| Group | Commands |
| :--- | :--- |
| Strings | `SET` `GET` `SETEX` `PSETEX` `SETNX` `GETSET` `GETDEL` `MGET` `MSET` `INCR` `DECR` `INCRBY` `DECRBY` `APPEND` `STRLEN` |
| Keys | `DEL` `UNLINK` `EXISTS` `EXPIRE` `PEXPIRE` `EXPIREAT` `PEXPIREAT` `TTL` `PTTL` `PERSIST` `KEYS` `SCAN` `TYPE` `RENAME` |
| Hashes | `HSET` `HGET` `HMGET` `HGETALL` `HDEL` `HLEN` `HEXISTS` `HKEYS` `HVALS` |
| Sets | `SADD` `SREM` `SMEMBERS` `SISMEMBER` `SCARD` |
| Persistence | `SAVE` `BGSAVE` `LASTSAVE` `BGREWRITEAOF` |
| Connection | `AUTH` `HELLO` `PING` `ECHO` `SELECT 0` `CLIENT` `QUIT` |
| Server | `INFO` `COMMAND` `CONFIG GET/SET` `DBSIZE` `FLUSHDB` `FLUSHALL` `TIME` `CLUSTER` |

The [command reference](./docs/COMMANDS.md) has the options.

### Not supported

Lists, sorted sets, streams, transactions (`MULTI`), publish/subscribe, Lua scripts, replication, real clustering, TLS, users (ACL), and more than one database.

---

## Quick Start

### 1. Build and Run
```bash
npm ci
npm run build
npm start
```

### 2. Run with AOF Persistence
```bash
node dist/index.js --port 6379 --aof --aof-path appendonly.aof
```

### 3. Connect via official `redis-cli`
```bash
# Connect and negotiate RESP3
redis-cli -p 6379 HELLO 3

# Hash operations
redis-cli -p 6379 HSET user:100 name "Durgesh" role "Developer"
redis-cli -p 6379 HGETALL user:100

# Set operations
redis-cli -p 6379 SADD tags:skills "cv" "redis" "compilers"
redis-cli -p 6379 SMEMBERS tags:skills
```

---

## Performance Benchmarks

Measured on version 2.1.0. Median of 10 runs on a laptop (Intel Core Ultra 5 226V, 16 GB RAM, on battery, Windows 11, Node.js v26.14.0). 1 client over TCP loopback, one command at a time with no pipelining, 3,000 requests per command, AOF off, server and client in the same process:

| Command | Value | Median ops/sec | Range over 10 runs |
| :--- | :--- | :--- | :--- |
| PING | N/A | **16,799** | 5,025 to 25,033 |
| SET | 13 bytes | **16,085** | 11,693 to 22,622 |
| GET | 13 bytes | **16,758** | 6,683 to 25,479 |
| INCR | Integer | **17,921** | 13,545 to 29,440 |

Other programs were running, so the spread is wide. The [benchmark report](./docs/BENCHMARKS.md) covers latency, 10 to 100 clients, memory and persistence.

Run the same benchmark once:
```bash
npm ci
npm run benchmark
```

---

## Documentation & Specifications

- **[Architecture & Design (`docs/ARCHITECTURE.md`)](./docs/ARCHITECTURE.md)**: TCP socket model, streaming parser, storage engine, and persistence lifecycles.
- **[Protocol Conformance (`docs/PROTOCOL.md`)](./docs/PROTOCOL.md)**: RESP2/RESP3 wire formats, inline commands, and pipelining.
- **[Command Reference (`docs/COMMANDS.md`)](./docs/COMMANDS.md)**: Every supported command.
- **[Persistence & Durability (`docs/PERSISTENCE.md`)](./docs/PERSISTENCE.md)**: AOF sync policies (`always`, `everysec`, `no`), log compaction, and SHA-256 RDB snapshots.
- **[Benchmark Report (`docs/BENCHMARKS.md`)](./docs/BENCHMARKS.md)**: Full throughput, p50/p95/p99 latency, concurrency, and memory metrics.
- **[Operations & Deployment (`docs/OPERATIONS.md`)](./docs/OPERATIONS.md)**: Docker health checks, Kubernetes deployment, and Prometheus telemetry.
- **[Architecture Roadmap (`docs/ROADMAP.md`)](./docs/ROADMAP.md)**: Ideas for later versions.
- **[Project Overview (`docs/OVERVIEW.md`)](./docs/OVERVIEW.md)**: Why this exists and what I learned.

---

## Test & Verification

The tests cover the protocol, malformed input, restarts after a crash, disk errors and memory limits:
```bash
npm test
```

## Password

Set `REDIS_PASSWORD` to require `AUTH <password>` before any other command. Without it the server accepts every connection, so keep it on the default local address (`127.0.0.1`) unless you set one. There is no limit on password guesses and no TLS, so do not expose it to the internet.
