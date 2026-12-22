# Project Overview: mini-redis

## Problem
Redis is the de facto industry standard for in-memory caching and real-time coordination, but understanding its internal systems architecture—specifically protocol framing, single-threaded event loop multiplexing, memory eviction heuristics, and persistence trade-offs—requires constructing one from first principles. Many reference implementations cut corners by skipping binary framing, omitting active TTL expiration, or avoiding durable persistence.

## Solution
`mini-redis` is a wire-compatible, production-ready Redis server engineered from scratch in strict TypeScript. It implements streaming RESP2/RESP3 parsing over TCP sockets, dual AOF/RDB persistence engines with cryptographic checksum validation, hybrid active/lazy key expiration, maxmemory LRU eviction, and complete Prometheus observability.

## Key Features
- **Strict Protocol Conformance**: Full streaming RESP2 & RESP3 parser supporting arrays, bulk strings, integers, errors, inline commands, pipelining, and partial TCP frames.
- **Dual Persistence Subsystems**: Configurable Append-Only File (AOF) with `always`, `everysec`, and `no` synchronization policies, non-blocking AOF rewrite (`BGREWRITEAOF`), and SHA-256 verified RDB snapshots (`SAVE`/`BGSAVE`).
- **Memory & Eviction Management**: Enforces configurable `maxmemory` ceilings with `noeviction`, `allkeys-lru`, and `volatile-ttl` policies.
- **Production Observability**: Built-in Prometheus metrics exporter (`/metrics`), Kubernetes health checks (`/healthz`), and structured JSON logging.
- **Rigorous Verification**: 55 automated tests spanning protocol conformance, fast-check property-based fuzzing, AOF crash-recovery, and multi-client benchmarks.

## Architecture
```mermaid
flowchart TD
    Client["redis-cli / SDK"] --> TCP["TCP Socket Listener (:6379)"]
    TCP --> Parser["RESP Streaming Parser"]
    Parser --> Router["Command Router"]
    
    Router --> KVStore["In-Memory KeyValue Store"]
    KVStore --> Eviction["Eviction Engine (LRU / TTL)"]
    
    Router -- Mutating Commands --> AOF["AOF Engine (appendonly.aof)"]
    KVStore -- Snapshot --> RDB["RDB Engine (dump.rdb)"]
    
    Router --> Prometheus["Prometheus Metrics (:9121)"]
```

## Tech Stack
- **Language & Runtime**: TypeScript 5.7+ running on Node.js 22 LTS (ESM modules)
- **Networking**: Node.js `net.Server` with raw TCP stream buffering
- **Validation**: Zod schema validation for runtime configuration
- **Testing**: Node Test Runner (`node:test`) + `fast-check` property-based testing
- **Observability**: Prometheus HTTP metrics + Structured JSON logging
- **Containerization**: Multi-stage Alpine Dockerfile + Kubernetes deployment manifests

## Demo
Run directly via npx or Docker:
```bash
# Connect with official redis-cli
redis-cli -p 6379
127.0.0.1:6379> SET user:101 "Durgesh" EX 60
OK
127.0.0.1:6379> GET user:101
"Durgesh"
127.0.0.1:6379> INCR visits
(integer) 1
127.0.0.1:6379> INFO
# Server ...
```

## Metrics
- **Throughput**: 16,085 SET ops/sec and 17,921 INCR ops/sec (1 client, no pipelining, AOF off; median of 10 laptop runs, see [BENCHMARKS.md](./BENCHMARKS.md)).
- **Latency**: SET p50: 0.039ms, p95: 0.112ms, p99: 0.315ms (same setup).
- **Memory Footprint**: ~140 bytes per key (server estimate, 64-byte values) including full access timestamps and type metadata.
- **Test Suite**: 55 passing tests covering conformance, fuzzing, recovery, and persistence.

## Roadmap
- [x] Full RESP2/3 engine with dual AOF/RDB persistence.
- [x] Prometheus exporter, structured logging, and eviction policies.
- [ ] Asynchronous master-replica replication (`PSYNC`).
- [ ] Redis Streams and Pub/Sub broadcasting.
- [ ] WebAssembly in-process scripting engine.

## What I Learned
Building a database engine from scratch illuminates the delicate trade-offs between durability and latency: synchronous `fsync` drops AOF append throughput from about 98k ops/sec (`everysec`) to 1.4k ops/sec (`always`) in direct engine tests. Implementing streaming byte parsers requires defensive buffer slicing to handle TCP fragmentation gracefully, while active TTL sampling prevents memory leaks without stalling the single-threaded event loop.
