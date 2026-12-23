# Performance Benchmarks & Quality Report: mini-redis

## 1. Test Environment

- **Machine**: Laptop, Intel Core Ultra 5 226V (8 cores), 16 GB RAM, on battery with the Balanced power plan
- **Operating System**: Windows 11 (x64)
- **Runtime**: Node.js v26.14.0
- **Measured**: 2026-12-23, mini-redis v2.1.0. Version 2.2.0 changed the storage and AOF code, and these figures have not been measured again
- **Harness**: `benchmarks/run-all.ts`, with the server and the clients in the same Node.js process
- **Clients**: Native TCP sockets over loopback. Each client waits for a reply before sending the next command, so there is no pipelining.

Reproduce one run with:

```bash
npm ci
npm run benchmark
```

Each figure below is the median of 10 back-to-back runs, followed by the lowest and highest run. Other programs were open, and total CPU load before each run varied from 2% to 88%, so the spread is wide. Expect different numbers on other machines.

---

## 2. Throughput Benchmarks (ops/sec)

1 client, 3,000 requests per command, AOF off:

| Command | Value Size | Median (ops/sec) | Range (ops/sec) |
|---|---|---|---|
| **PING** | N/A | **16,799** | 5,025 to 25,033 |
| **SET** | 13 bytes | **16,085** | 11,693 to 22,622 |
| **GET** | 13 bytes | **16,758** | 6,683 to 25,479 |
| **INCR** | Integer | **17,921** | 13,545 to 29,440 |

---

## 3. Latency Distribution (ms)

1 client, 2,000 requests per command, 10-byte values, AOF off. Median of 10 runs, with the range in brackets:

| Operation | p50 | p95 | p99 | p999 | Average |
|---|---|---|---|---|---|
| **SET** | **0.039** (0.029 to 0.059) | 0.112 (0.051 to 0.322) | 0.315 (0.160 to 0.650) | 1.402 (0.545 to 2.467) | 0.062 (0.038 to 0.089) |
| **GET** | **0.038** (0.027 to 0.057) | 0.113 (0.053 to 0.255) | 0.302 (0.205 to 0.600) | 0.736 (0.440 to 2.376) | 0.059 (0.034 to 0.080) |

---

## 4. Concurrency Scaling

PING only, 200 requests per client, AOF off:

| Concurrent Clients | Total Requests | Median (ops/sec) | Range (ops/sec) |
|---|---|---|---|
| **10 clients** | 2,000 | **18,297** | 10,516 to 28,812 |
| **50 clients** | 10,000 | **16,941** | 11,142 to 25,163 |
| **100 clients** | 20,000 | **13,780** | 11,019 to 24,706 |

---

## 5. Memory Efficiency & Overhead

64-byte values. Store size is the server's own estimate and was the same in every run. Process heap covers the whole benchmark process, so it does not measure the store alone:

| Active Keys | Keys + Values | Store Estimated | Avg Bytes / Key | Process Heap (median, range) |
|---|---|---|---|---|
| **1,000** | 74.9 KB | 138.9 KB | ~139 bytes | 17.2 MB (14.9 to 18.1) |
| **5,000** | 378.9 KB | 698.9 KB | ~140 bytes | 19.7 MB (17.4 to 20.6) |
| **10,000** | 758.9 KB | 1.40 MB | ~140 bytes | 17.7 MB (15.6 to 22.4) |

---

## 6. Persistence Performance Impact

These call the persistence engines directly, with no network or command handling, so they are not comparable with the throughput in section 2. AOF tests append 1,500 `SET` commands with 14-byte values and end with one `fsync`:

| Persistence Strategy | Median | Range | Notes |
|---|---|---|---|
| **AOF (`always`)** | **1,363 ops/sec** | 1,058 to 1,459 | `fsync` after every command |
| **AOF (`everysec`)** | **98,068 ops/sec** | 68,643 to 144,182 | Test ends before the 1-second background sync runs |
| **AOF (`no`)** | **104,309 ops/sec** | 62,570 to 140,135 | OS decides when to flush, apart from the final `fsync` |
| **RDB Snapshot Save** | 11.39 ms | 7.05 to 14.63 ms | Serialize and save 5,000 keys with SHA-256 |
| **RDB Snapshot Restore** | 11.15 ms | 8.83 to 15.23 ms | Verify checksum and restore 5,000 keys |
