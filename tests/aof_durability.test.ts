import test from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AofEngine } from "../dist/persistence/aof.js";
import { CommandRouter } from "../dist/server/router.js";
import { KeyValueStore } from "../dist/storage/memory-store.js";

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "aof-")), "a.aof");

test("everysec syncs data already written", (t) => {
  const sync = t.mock.method(fs, "fsyncSync");
  const aof = new AofEngine(tmp(), "everysec");
  aof.init();
  aof.write(["SET", "k", "v"]);
  aof.flush(true);
  aof.flush(true);
  assert.strictEqual(sync.mock.callCount(), 1);
  aof.close();
});

test("expiry does not restart on replay", async () => {
  const file = tmp();
  const aof = new AofEngine(file, "always");
  aof.init();
  const router = new CommandRouter(new KeyValueStore(), aof);
  router.dispatch(["SET", "a", "v", "PX", "50"]);
  router.dispatch(["SET", "b", "v"]);
  router.dispatch(["EXPIRE", "b", "1"]);
  aof.close();
  await new Promise((r) => setTimeout(r, 1100));
  const store = new KeyValueStore();
  new AofEngine(file).replay(store);
  assert.ok(!store.get("a"));
  assert.ok(!store.get("b"));
});
