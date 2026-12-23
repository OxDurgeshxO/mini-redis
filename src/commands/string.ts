import { CommandError, OK, Reply } from "../protocol/resp/encoder.js";
import { parseInt64 } from "../storage/memory-store.js";
import { CommandTable, Context } from "./types.js";

/** Turns a time argument into an absolute epoch time in ms. */
export function expiryTime(text: string, unit: 1 | 1000, absolute: boolean, command: string, positive = true): number {
  const n = Number(parseInt64(text)) * unit;
  const at = absolute ? n : Date.now() + n;
  if ((positive && n <= 0) || !Number.isSafeInteger(at)) {
    throw new CommandError(`invalid expire time in '${command}' command`);
  }
  return at;
}

function set({ args, store }: Context): Reply {
  const [, key, value] = args;
  let expiresAt: number | null = null;
  let condition = "";
  let expiry = "";
  let returnOld = false;
  for (let i = 3; i < args.length; i++) {
    const opt = args[i].toUpperCase();
    if ((opt === "NX" || opt === "XX") && (!condition || condition === opt)) condition = opt;
    else if (opt === "GET") returnOld = true;
    else if (opt === "KEEPTTL" && !expiry) expiry = opt;
    else if (["EX", "PX", "EXAT", "PXAT"].includes(opt) && !expiry && i + 1 < args.length) {
      expiry = opt;
      expiresAt = expiryTime(args[++i], opt.startsWith("E") ? 1000 : 1, opt.endsWith("AT"), "set");
    } else throw new CommandError("syntax error");
  }

  const old = returnOld ? store.get(key) : null;
  const entry = store.peek(key);
  if (condition && (condition === "NX") === (entry !== undefined)) return old;
  store.put(key, value, expiry === "KEEPTTL" ? (entry?.expiresAt ?? null) : expiresAt);
  return returnOld ? old : OK;
}

const setex = (unit: 1 | 1000, name: string) => ({ args, store }: Context): Reply => {
  store.put(args[1], args[3], expiryTime(args[2], unit, false, name));
  return OK;
};

function mset({ args, store }: Context): Reply {
  if (args.length % 2 === 0) throw new CommandError("wrong number of arguments for 'mset' command");
  for (let i = 1; i < args.length; i += 2) store.put(args[i], args[i + 1]);
  return OK;
}

/** Like store.get, but null for a key of another type (MGET never fails). */
const getAny = (ctx: Context, key: string) => {
  const value = ctx.store.peek(key)?.value;
  return typeof value === "string" ? value : null;
};

export const stringCommands: CommandTable = {
  SET: { arity: -3, write: true, run: set },
  SETEX: { arity: 4, write: true, run: setex(1000, "setex") },
  PSETEX: { arity: 4, write: true, run: setex(1, "psetex") },
  SETNX: {
    arity: 3,
    write: true,
    run: ({ args, store }) => {
      if (store.exists(args[1])) return 0;
      store.put(args[1], args[2]);
      return 1;
    }
  },
  GET: { arity: 2, run: ({ args, store }) => store.get(args[1]) },
  GETSET: {
    arity: 3,
    write: true,
    run: ({ args, store }) => {
      const old = store.get(args[1]);
      store.put(args[1], args[2]);
      return old;
    }
  },
  GETDEL: {
    arity: 2,
    write: true,
    run: ({ args, store }) => {
      const old = store.get(args[1]);
      if (old !== null) store.delete(args[1]);
      return old;
    }
  },
  MGET: { arity: -2, keys: [1, -1, 1], run: (ctx) => ctx.args.slice(1).map((key) => getAny(ctx, key)) },
  MSET: { arity: -3, write: true, keys: [1, -1, 2], run: mset },
  INCR: { arity: 2, write: true, run: ({ args, store }) => store.incr(args[1], 1n) },
  DECR: { arity: 2, write: true, run: ({ args, store }) => store.incr(args[1], -1n) },
  INCRBY: { arity: 3, write: true, run: ({ args, store }) => store.incr(args[1], parseInt64(args[2])) },
  DECRBY: { arity: 3, write: true, run: ({ args, store }) => store.incr(args[1], -parseInt64(args[2])) },
  APPEND: { arity: 3, write: true, run: ({ args, store }) => store.append(args[1], args[2]) },
  STRLEN: { arity: 2, run: ({ args, store }) => (store.get(args[1]) ?? "").length }
};
