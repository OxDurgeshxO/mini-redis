import { test } from "node:test";
import assert from "node:assert";
import * as fc from "fast-check";
import { ProtocolError, RespParser } from "../dist/protocol/resp/parser.js";
import { RespEncoder } from "../dist/protocol/resp/encoder.js";
import { KeyValueStore } from "../dist/storage/memory-store.js";
import { CommandRouter } from "../dist/server/router.js";

// Random bytes rarely look like a command, so build input from command fragments with bad lengths.
const almostValid = fc
  .array(
    fc.oneof(
      fc.constantFrom("*", "$", "\r\n", "*1\r\n", "*3\r\n", "$3\r\nSET\r\n", "$abc\r\n", "$-7\r\n", "PING\r\n", '"'),
      fc.integer().map((n) => `$${n}\r\n`),
      fc.integer().map((n) => `*${n}\r\n`),
      fc.string({ maxLength: 20 })
    ),
    { maxLength: 40 }
  )
  .map((parts) => Buffer.from(parts.join(""), "latin1"));

test("Property-based Fuzzing Suite (fast-check)", async (t) => {
  await t.test("Fuzz: RespParser only ever throws ProtocolError", async () => {
    await fc.assert(
      fc.property(almostValid, (bytes) => {
        const parser = new RespParser();
        const buf = Buffer.from(bytes);
        parser.append(buf);
        try {
          let commands = 0;
          while (parser.parse() !== null) {
            assert.ok(++commands <= buf.length, "parser is not making progress");
          }
        } catch (err: any) {
          assert.ok(err instanceof ProtocolError, `Parser threw: ${err.message}`);
        }
      }),
      { numRuns: 2000 }
    );
  });

  await t.test("Fuzz: Bulk string round-trip invariant", async () => {
    await fc.assert(
      fc.property(
        fc.string({ minLength: 0, maxLength: 256 }),
        (originalStr) => {
          const encoded = RespEncoder.commandToBuffer(["ECHO", originalStr]);
          const parser = new RespParser();
          parser.append(encoded);
          const parsed = parser.parse();
          assert.notStrictEqual(parsed, null);
          assert.strictEqual(parsed![0], "ECHO");
          assert.strictEqual(parsed![1], originalStr);
        }
      ),
      { numRuns: 200 }
    );
  });

  await t.test("Fuzz: CommandRouter never crashes on arbitrary command tokens", async () => {
    const store = new KeyValueStore();
    const router = new CommandRouter(store);

    await fc.assert(
      fc.property(
        fc.array(fc.string({ minLength: 1, maxLength: 50 }), { minLength: 1, maxLength: 5 }),
        (args) => {
          try {
            const response = router.dispatch(args);
            assert(Buffer.isBuffer(response));
            assert(response.length > 0);
          } catch (err: any) {
            assert.fail(`Router threw uncaught exception on args [${args.join(", ")}]: ${err.message}`);
          }
        }
      ),
      { numRuns: 300 }
    );
  });

  await t.test("Fuzz: KeyValueStore state transitions", async () => {
    const store = new KeyValueStore();

    await fc.assert(
      fc.property(
        fc.commands([
          fc.tuple(fc.string({ minLength: 1, maxLength: 20 }), fc.string({ minLength: 0, maxLength: 50 })).map(
            ([k, v]) => ({
              check: () => true,
              run: () => {
                store.set(k, v);
                const fetched = store.get(k);
                assert.strictEqual(fetched, v);
              }
            })
          ),
          fc.string({ minLength: 1, maxLength: 20 }).map((k) => ({
            check: () => true,
            run: () => {
              store.delete(k);
              assert.strictEqual(store.get(k), null);
            }
          }))
        ]),
        (cmds) => {
          const s = () => ({});
          fc.modelRun(s, cmds);
        }
      ),
      { numRuns: 100 }
    );
  });
});
