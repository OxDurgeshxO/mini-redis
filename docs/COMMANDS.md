# Command Reference: mini-redis

## 1. Strings

### `SET key value [EX seconds | PX milliseconds | EXAT unix-seconds | PXAT unix-ms | KEEPTTL] [NX | XX] [GET]`
Sets key to hold string value.
- `EX`: Set expiration time in seconds.
- `PX`: Set expiration time in milliseconds.
- `EXAT` / `PXAT`: Set the time at which the key expires.
- `KEEPTTL`: Keep the current expiration time.
- `NX`: Only set the key if it does not already exist.
- `XX`: Only set the key if it already exists.
- `GET`: Return the old string stored at key, or nil if key did not exist.

### `GET key`
Get the value of key. Returns `nil` (`$-1\r\n`) if key does not exist.

### `SETEX key seconds value` / `PSETEX key milliseconds value` / `SETNX key value`
Older forms of `SET` with `EX`, `PX` and `NX`.

### `GETSET key value` / `GETDEL key`
Returns the old value, then replaces or deletes it.

### `MGET key [key ...]` / `MSET key value [key value ...]`
Reads or writes several strings at once.

### `DEL key [key ...]` / `UNLINK key [key ...]`
Removes the specified keys. Returns integer count of removed keys.

### `INCR key` / `DECR key` / `INCRBY key amount` / `DECRBY key amount`
Changes the number stored at key. Returns the result. Works on 64-bit whole numbers and keeps the expiration time.

### `APPEND key value`
Appends value to key. If key does not exist, it is created. Returns total length.

### `STRLEN key`
Returns the byte length of the string value stored at key.

---

## 2. Keys & TTL

### `EXISTS key [key ...]`
Returns the number of specified keys that exist in the database.

### `EXPIRE key seconds [NX | XX | GT | LT]`
Sets a timeout on a key of any type. `PEXPIRE` takes milliseconds; `EXPIREAT` and `PEXPIREAT` take a Unix time. Returns `1` if timeout was set, `0` if key does not exist.

### `TTL key` / `PTTL key`
Returns remaining time to live in seconds, or milliseconds for `PTTL`:
- Remaining seconds if key has an expiration.
- `-1` if key exists but has no associated expire.
- `-2` if key does not exist.

### `PERSIST key`
Removes the existing timeout on key. Returns `1` if timeout was removed, `0` otherwise.

### `KEYS pattern`
Returns all keys matching pattern (glob-style: `*`, `?`, `[a-z]`, `\` to escape).

### `SCAN cursor [MATCH pattern] [COUNT n]`
Returns all matching keys in one reply with cursor `0`. `COUNT` is accepted but has no effect.

### `TYPE key`
Returns string representation of the type of the value: `string`, `hash`, `set`, or `none`.

### `RENAME oldkey newkey`
Renames `oldkey` to `newkey`. Returns `+OK` or error if `oldkey` does not exist.

---

## 3. Hashes & Sets

- `HSET key field value [field value ...]`, `HGET key field`, `HMGET key field [field ...]`, `HGETALL key`
- `HDEL key field [field ...]`, `HLEN key`, `HEXISTS key field`, `HKEYS key`, `HVALS key`
- `SADD key member [member ...]`, `SREM key member [member ...]`, `SMEMBERS key`, `SISMEMBER key member`, `SCARD key`

A command used on the wrong type returns `-WRONGTYPE`. A hash or set is deleted when its last item is removed.

---

## 4. Server & Operations

### `PING [message]`
Returns `+PONG` or returns `message` if provided.

### `ECHO message`
Returns `message`.

### `INFO [section]`
Returns server metadata, connected client count, memory statistics, and command counters.

### `COMMAND`
Returns array of supported commands.

### `AUTH [username] password`
Logs in when `REDIS_PASSWORD` is set. The only username is `default`.

### `HELLO [2 | 3] [AUTH username password] [SETNAME name]`
Switches the protocol version.

### `SELECT 0`, `QUIT`, `TIME`, `LASTSAVE`
There is one database, so `SELECT` accepts only `0`.

### `CLUSTER KEYSLOT | INFO | SLOTS | NODES`
Information only. The server always runs alone and never redirects clients.

### `FLUSHDB` / `FLUSHALL`
Flushes and deletes all keys in the current database.

### `DBSIZE`
Returns the total number of keys currently in the database.

### `CONFIG GET parameter` / `CONFIG SET parameter value`
Reads or alters runtime configurations (`maxmemory`, `maxmemory-policy`).

### `CLIENT LIST`
Returns list of connected clients and connection telemetry.

---

## 5. Persistence

### `SAVE`
Synchronously writes an RDB point-in-time snapshot to disk (`dump.rdb`) with SHA-256 verification.

### `BGSAVE`
Replies first, then saves. Unlike Redis, other commands wait while the file is written.

### `BGREWRITEAOF`
Compacts the Append-Only File into the smallest set of commands that rebuilds the data. Other commands wait while it runs.
