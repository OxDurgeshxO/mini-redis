import { CommandError, OK, Reply, Status } from "../protocol/resp/encoder.js";
import { globMatch } from "../storage/glob.js";
import { parseInt64 } from "../storage/memory-store.js";
import { expiryTime } from "./string.js";
import { CommandTable, Context } from "./types.js";

const count = (args: string[], test: (key: string) => boolean) => args.slice(1).filter(test).length;

const expire = (unit: 1 | 1000, absolute: boolean, name: string) => ({ args, store }: Context): Reply => {
  const at = expiryTime(args[2], unit, absolute, name, false);
  const current = store.peek(args[1])?.expiresAt ?? null;
  for (const option of args.slice(3)) {
    const allowed: Record<string, boolean> = {
      NX: current === null,
      XX: current !== null,
      GT: current !== null && at > current,
      LT: current === null || at < current
    };
    const ok = allowed[option.toUpperCase()];
    if (ok === undefined) throw new CommandError(`Unsupported option ${option}`);
    if (!ok) return 0;
  }
  return store.expireAt(args[1], at) ? 1 : 0;
};

const matching = ({ store }: Context, pattern: string, type?: string): string[] => {
  const found: string[] = [];
  for (const [key] of store.liveEntries()) {
    if (globMatch(pattern, key) && (!type || store.type(key) === type)) found.push(key);
  }
  return found;
};

function scan(ctx: Context): Reply {
  // ponytail: returns every match in one page (COUNT is only a hint). Add real cursors if this blocks too long.
  const { args } = ctx;
  if (parseInt64(args[1]) !== 0n) return ["0", []];
  const options: Record<string, string> = { MATCH: "*", COUNT: "10", TYPE: "" };
  for (let i = 2; i < args.length; i += 2) {
    const opt = args[i].toUpperCase();
    if (!Object.hasOwn(options, opt) || i + 1 >= args.length) throw new CommandError("syntax error");
    options[opt] = args[i + 1];
  }
  if (parseInt64(options.COUNT) < 1n) throw new CommandError("syntax error");
  return ["0", matching(ctx, options.MATCH, options.TYPE.toLowerCase())];
}

const del: CommandTable[string] = {
  arity: -2,
  write: true,
  keys: [1, -1, 1],
  run: ({ args, store }) => count(args, (key) => store.delete(key))
};

export const keyCommands: CommandTable = {
  DEL: del,
  UNLINK: del,
  EXISTS: { arity: -2, keys: [1, -1, 1], run: ({ args, store }) => count(args, (key) => store.exists(key)) },
  EXPIRE: { arity: -3, write: true, run: expire(1000, false, "expire") },
  PEXPIRE: { arity: -3, write: true, run: expire(1, false, "pexpire") },
  EXPIREAT: { arity: -3, write: true, run: expire(1000, true, "expireat") },
  PEXPIREAT: { arity: -3, write: true, run: expire(1, true, "pexpireat") },
  TTL: {
    arity: 2,
    run: ({ args, store }) => {
      const ms = store.pttl(args[1]);
      return ms < 0 ? ms : Math.floor((ms + 500) / 1000);
    }
  },
  PTTL: { arity: 2, run: ({ args, store }) => store.pttl(args[1]) },
  PERSIST: { arity: 2, write: true, run: ({ args, store }) => (store.expireAt(args[1], null) ? 1 : 0) },
  KEYS: { arity: 2, keys: [0, 0, 0], run: (ctx) => matching(ctx, ctx.args[1]) },
  SCAN: { arity: -2, keys: [0, 0, 0], run: scan },
  TYPE: { arity: 2, run: ({ args, store }) => new Status(store.type(args[1])) },
  RENAME: {
    arity: 3,
    write: true,
    keys: [1, 2, 1],
    run: ({ args, store }) => {
      if (!store.rename(args[1], args[2])) throw new CommandError("no such key");
      return OK;
    }
  }
};
