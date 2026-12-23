import test, { type TestContext } from "node:test";
import assert from "node:assert";
import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { RespEncoder } from "../dist/protocol/resp/encoder.js";
import { CommandRouter, newSession } from "../dist/server/router.js";
import { AofEngine } from "../dist/persistence/aof.js";
import { RdbSnapshotEngine } from "../dist/persistence/rdb-snapshot.js";
import { KeyValueStore } from "../dist/storage/memory-store.js";

const ENTRY = path.resolve("dist/index.js");
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "mini-redis-"));
let nextPort = 6410;

/** Runs the real server so a test can kill it without a clean shutdown. */
async function start(t: TestContext, dir: string, args: string[] = [], env: Record<string, string> = {}) {
  const port = nextPort;
  nextPort += 2;
  const proc: ChildProcess = spawn(
    process.execPath,
    [ENTRY, "--port", String(port), "--metrics-port", String(port + 1), ...args],
    { cwd: dir, env: { ...process.env, HOST: "127.0.0.1", ...env } }
  );
  let log = "";
  proc.stdout!.on("data", (d) => (log += d));
  proc.stderr!.on("data", (d) => (log += d));
  const exited = new Promise<void>((r) => proc.once("exit", () => r()));
  const kill = async () => {
    proc.kill("SIGKILL");
    await exited;
  };
  t.after(kill);
  while (!log.includes("Mini-Redis v")) {
    if (proc.exitCode !== null) throw new Error(`server did not start: ${log}`);
    await new Promise((r) => setTimeout(r, 20));
  }

  const connect = async () => {
    const sock = net.connect(port, "127.0.0.1");
    sock.on("error", () => {});
    await new Promise((r) => sock.once("connect", r));
    const send = (data: Buffer | string) =>
      new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("no reply")), 5000);
        sock.once("data", (d) => {
          clearTimeout(timer);
          resolve(d.toString("latin1"));
        });
        sock.write(data);
      });
    return { sock, send, run: (line: string) => send(RespEncoder.commandToBuffer(line.split(" "))) };
  };
  return { kill, connect, port, log: () => log };
}

test("malformed input closes one connection, never the server", async (t) => {
  await Promise.all([{}, { REDIS_PASSWORD: "test-only" }].map(async (env: { REDIS_PASSWORD?: string }) => {
    const server = await start(t, tmpDir(), ["--no-aof"], env);
    for (const input of ["*1\r\n$abc\r\n", "*2147483647\r\n$-7\r\n", "*1\r\n$-7\r\n", "*1\r\nXPING\r\n", "*1\r\n$999999999\r\n"]) {
      const { sock, send } = await server.connect();
      const closed = new Promise((r) => sock.once("close", r));
      assert.match(await send(input), /^-ERR Protocol error/, JSON.stringify(input));
      await closed;
    }
    const blank = await server.connect();
    assert.match(await blank.send("\r\n".repeat(20000) + "PING\r\n"), env.REDIS_PASSWORD ? /NOAUTH/ : /PONG/);
    const empty = await server.connect();
    assert.match(await empty.send("*0\r\nPING\r\n"), env.REDIS_PASSWORD ? /NOAUTH/ : /PONG/);
    await server.kill();
  }));
});

test("data is the same after a SAVE, a kill and a restart", async (t) => {
  const cases: { name: string; before: string[]; expect: Record<string, string> }[] = [
    {
      name: "nothing is applied twice",
      before: ["INCR c", "INCR c", "INCR c", "APPEND s ab", "SAVE"],
      expect: { "GET c": "$1\r\n3\r\n", "GET s": "$2\r\nab\r\n" }
    },
    {
      name: "deleted keys stay deleted",
      before: ["SET a 1", "SET keep 1", "SAVE", "DEL a", "BGREWRITEAOF"],
      expect: { "GET a": "$-1\r\n", "GET keep": "$1\r\n1\r\n" }
    },
    { name: "FLUSHDB is kept", before: ["SET a 1", "SAVE", "FLUSHDB", "BGREWRITEAOF"], expect: { DBSIZE: ":0\r\n" } },
    {
      name: "the server still starts",
      before: ["INCR x", "DEL x", "SET x abc", "SAVE"],
      expect: { "GET x": "$3\r\nabc\r\n" }
    }
  ];
  await Promise.all(cases.map(async ({ name, before, expect }) => {
    const dir = tmpDir();
    let server = await start(t, dir);
    let client = await server.connect();
    for (const line of before) await client.run(line);
    await client.run("PING");
    await server.kill();
    server = await start(t, dir);
    client = await server.connect();
    for (const [line, reply] of Object.entries(expect)) assert.strictEqual(await client.run(line), reply, name);
    await server.kill();
  }));
});

/** In-process helpers for the AOF tests below. */
const open = (file: string, store = new KeyValueStore()) => {
  const aof = new AofEngine(file, "no");
  aof.init();
  aof.replay(store);
  const router = new CommandRouter(store, aof);
  return { store, aof, run: (line: string) => router.dispatch(line.split(" ")).toString("latin1") };
};
const newFile = () => path.join(tmpDir(), "a.aof");

test("a large hash can be replayed", () => {
  const file = newFile();
  const db = open(file);
  db.store.hset("big", Array.from({ length: 400000 }, (_, i) => String(i)));
  assert.ok(db.aof.rewrite(db.store));
  db.aof.close();
  const again = open(file);
  assert.strictEqual(again.store.hget("big", "399998"), "399999");
  again.aof.close();
});

test("a cut-off AOF command does not swallow later writes", () => {
  const file = newFile();
  let db = open(file);
  db.run("SET old 1");
  db.aof.close();
  fs.appendFileSync(file, "*3\r\n$3\r\nSET\r\n$1\r\nk\r\n$5000\r\npart");
  db = open(file);
  for (let i = 0; i < 100; i++) db.run(`SET n${i} v`);
  db.aof.close();
  assert.strictEqual(open(file).store.dbsize(), 101);
  assert.strictEqual(fs.readdirSync(path.dirname(file)).filter((f) => f.includes(".dropped.")).length, 1);
});

test("binary values survive the network format, the AOF, a rewrite and a snapshot", () => {
  const bytes = Buffer.from(Array.from({ length: 256 }, (_, i) => i)).toString("latin1");
  const file = newFile();
  let db = open(file);
  db.store.set("x", "1");
  new CommandRouter(db.store, db.aof).dispatch(["SET", bytes, bytes]);
  db.aof.close();
  db = open(file);
  assert.strictEqual(db.store.get(bytes), bytes);
  assert.strictEqual(db.aof.rewrite(db.store), true);
  db.aof.close();
  db = open(file);
  assert.strictEqual(db.store.get(bytes), bytes);
  db.store.set("__proto__", "kept");
  const rdb = new RdbSnapshotEngine(file + ".rdb");
  assert.ok(rdb.save(db.store));
  const copy = new KeyValueStore();
  assert.ok(rdb.restore(copy));
  assert.strictEqual(copy.get(bytes), bytes);
  assert.strictEqual(copy.get("__proto__"), "kept");
});

test("a version 2 snapshot still loads", async () => {
  const { createHash } = await import("node:crypto");
  const data = {
    strings: { "naïve": { value: "日本", expiresAt: null } },
    hashes: { h: { f: "v" } },
    sets: { s: ["a", "b"] }
  };
  const checksum = createHash("sha256").update(JSON.stringify(data)).digest("hex");
  const file = newFile();
  fs.writeFileSync(
    file,
    Buffer.concat([Buffer.from("REDIS0009" + JSON.stringify({ version: 2, checksum, ...data })), Buffer.from([255])])
  );
  const store = new KeyValueStore();
  assert.ok(new RdbSnapshotEngine(file).restore(store));
  const utf8 = (s: string) => Buffer.from(s, "utf-8").toString("latin1");
  assert.strictEqual(store.get(utf8("naïve")), utf8("日本"));
  assert.strictEqual(store.hget("h", "f"), "v");
  assert.strictEqual(store.sismember("s", "b"), true);
});

test("a failed SET NX is not logged", async () => {
  const file = newFile();
  const db = open(file);
  db.run("SET lock A PX 60");
  assert.strictEqual(db.run("SET lock B NX"), "$-1\r\n");
  db.aof.close();
  await new Promise((r) => setTimeout(r, 80));
  assert.strictEqual(open(file).store.get("lock"), null);
});

test("evicted keys stay evicted, and a lower limit does not stop loading", () => {
  const file = newFile();
  const db = open(file, new KeyValueStore({ maxMemoryBytes: 170, evictionPolicy: "allkeys-lru" }));
  for (let i = 0; i < 4; i++) db.run(`SET k${i} aaaaaaaaaa`);
  assert.strictEqual(db.store.dbsize(), 2);
  db.aof.close();
  assert.strictEqual(open(file).store.dbsize(), 2);
  assert.strictEqual(open(file, new KeyValueStore({ maxMemoryBytes: 80 })).store.dbsize(), 2);
});

test("a failed disk write is reported, and nothing is lost once the disk recovers", (t) => {
  const file = newFile();
  const db = open(file);
  const write = t.mock.method(fs, "writeSync", () => {
    throw new Error("ENOSPC");
  });
  assert.match(db.run("SET a 1"), /^-MISCONF/);
  assert.match(db.run("SET b 1"), /^-MISCONF/);
  assert.strictEqual(db.aof.failed, true);
  write.mock.restore();
  assert.strictEqual(db.run("SET c 1"), "+OK\r\n");
  db.aof.close();
  assert.deepStrictEqual([...open(file).store.liveEntries()].map(([k]) => k), ["a", "c"]);
});

test("a rewrite that fails keeps the old AOF", (t) => {
  const file = newFile();
  const db = open(file);
  db.run("SET a 1");
  const rename = t.mock.method(fs, "renameSync", () => {
    throw new Error("simulated");
  });
  assert.strictEqual(db.aof.rewrite(db.store), false);
  rename.mock.restore();
  db.run("SET b 1");
  db.aof.close();
  assert.strictEqual(open(file).store.dbsize(), 2);
});

test("replies match Redis", () => {
  const router = new CommandRouter(new KeyValueStore());
  const session = newSession();
  const cases: [string, string | RegExp][] = [
    ["SET n 5 EX 100", "+OK\r\n"],
    ["TTL n", ":100\r\n"],
    ["INCR n", ":6\r\n"],
    ["APPEND n 0", ":2\r\n"],
    ["TTL n", ":100\r\n"],
    ["SET n 7 KEEPTTL", "+OK\r\n"],
    ["TTL n", ":100\r\n"],
    ["SET n 7 PX 5 EX 5", "-ERR syntax error\r\n"],
    ["SET n 7 EX 0", /invalid expire time/],
    ["EXPIRE n 99999999999999999999999", /not an integer/],
    ["HSET n f v", /^-WRONGTYPE/],
    ["HSET h f v", ":1\r\n"],
    ["HSET h f v extra", /wrong number/],
    ["GET h", /^-WRONGTYPE/],
    ["EXPIRE h 100", ":1\r\n"],
    ["TTL h", ":100\r\n"],
    ["EXPIRE h 50 GT", ":0\r\n"],
    ["RENAME h h2", "+OK\r\n"],
    ["TTL h2", ":100\r\n"],
    ["RENAME no no", "-ERR no such key\r\n"],
    ["HDEL h2 f", ":1\r\n"],
    ["EXISTS h2", ":0\r\n"],
    ["SET x 10abc", "+OK\r\n"],
    ["INCR x", /not an integer/],
    ["SET big 9007199254740993", "+OK\r\n"],
    ["INCR big", ":9007199254740994\r\n"],
    ["INCRBY big 9223372036854775807", /overflow/],
    ["MSET a.b 1 axb 2", "+OK\r\n"],
    ["KEYS a.b", "*1\r\n$3\r\na.b\r\n"],
    ["KEYS a[.x]?", /^\*2/],
    ["KEYS (", "*0\r\n"],
    ["MGET a.b none", "*2\r\n$1\r\n1\r\n$-1\r\n"],
    ["SCAN 0 MATCH a*", "*2\r\n$1\r\n0\r\n*2\r\n$3\r\na.b\r\n$3\r\naxb\r\n"],
    ["SELECT 0", "+OK\r\n"],
    ["SELECT 1", "-ERR DB index is out of range\r\n"],
    ["COMMAND DOCS", /^-ERR unknown subcommand/],
    ["CLIENT BOGUS", /^-ERR unknown subcommand/],
    ["HELLO 4", /^-NOPROTO/],
    ["CONFIG SET maxmemory 100mb", "+OK\r\n"],
    ["CONFIG GET maxmemory", "*2\r\n$9\r\nmaxmemory\r\n$9\r\n104857600\r\n"],
    ["CONFIG SET maxmemory lots", /memory value/],
    ["HELLO 3", /^%7/],
    ["GET none", "_\r\n"]
  ];
  for (const [line, expected] of cases) {
    const reply = router.dispatch(line.split(" "), session).toString("latin1");
    if (typeof expected === "string") assert.strictEqual(reply, expected, line);
    else assert.match(reply, expected, line);
  }
});

test("memory is tracked exactly and limited for every type", () => {
  const store = new KeyValueStore();
  store.set("a", "12345");
  store.append("a", "678");
  store.hset("h", ["f", "v", "g", "w"]);
  store.hset("h", ["f", "longer"]);
  store.hdel("h", ["g"]);
  store.sadd("s", ["x", "y", "x"]);
  store.srem("s", ["x"]);
  store.rename("s", "renamed");
  assert.strictEqual(store.getEstimatedMemory(), 1 + 64 + 8 + (1 + 64 + 1 + 6 + 32) + (7 + 64 + 1 + 32));
  store.delete("a");
  store.hdel("h", ["f"]);
  store.srem("renamed", ["y"]);
  assert.strictEqual(store.getEstimatedMemory(), 0);

  const small = new KeyValueStore({ maxMemoryBytes: 300 });
  assert.throws(() => small.hset("h", ["f", "x".repeat(300)]), /OOM/);
  assert.throws(() => small.sadd("s", ["x".repeat(300)]), /OOM/);
  assert.strictEqual(small.dbsize(), 0);
});

test("background expiry gets past long-lived keys", () => {
  const store = new KeyValueStore();
  for (let i = 0; i < 20; i++) store.set(`long${i}`, "v", 1e6);
  for (let i = 0; i < 200; i++) store.set(`short${i}`, "v", 1);
  const end = Date.now() + 5;
  while (Date.now() < end);
  for (let i = 0; i < 5; i++) store.expireCycle();
  assert.strictEqual(store.getEstimatedMemory(), [...store.liveEntries()].reduce((n, [, e]) => n + e.size, 0));
});
