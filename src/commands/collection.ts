import { CommandError } from "../protocol/resp/encoder.js";
import { CommandTable } from "./types.js";

/** Hash and set commands. */
export const collectionCommands: CommandTable = {
  HSET: {
    arity: -4,
    write: true,
    run: ({ args, store }) => {
      if (args.length % 2 !== 0) throw new CommandError("wrong number of arguments for 'hset' command");
      return store.hset(args[1], args.slice(2));
    }
  },
  HGET: { arity: 3, run: ({ args, store }) => store.hget(args[1], args[2]) },
  HMGET: {
    arity: -3,
    run: ({ args, store }) => {
      const map = store.hgetall(args[1]);
      return args.slice(2).map((field) => map.get(field) ?? null);
    }
  },
  HGETALL: { arity: 2, run: ({ args, store }) => store.hgetall(args[1]) },
  HDEL: { arity: -3, write: true, run: ({ args, store }) => store.hdel(args[1], args.slice(2)) },
  HLEN: { arity: 2, run: ({ args, store }) => store.hgetall(args[1]).size },
  HEXISTS: { arity: 3, run: ({ args, store }) => (store.hget(args[1], args[2]) === null ? 0 : 1) },
  HKEYS: { arity: 2, run: ({ args, store }) => [...store.hgetall(args[1]).keys()] },
  HVALS: { arity: 2, run: ({ args, store }) => [...store.hgetall(args[1]).values()] },
  SADD: { arity: -3, write: true, run: ({ args, store }) => store.sadd(args[1], args.slice(2)) },
  SREM: { arity: -3, write: true, run: ({ args, store }) => store.srem(args[1], args.slice(2)) },
  SMEMBERS: { arity: 2, run: ({ args, store }) => store.smembers(args[1]) },
  SISMEMBER: { arity: 3, run: ({ args, store }) => (store.sismember(args[1], args[2]) ? 1 : 0) },
  SCARD: { arity: 2, run: ({ args, store }) => store.smembers(args[1]).size }
};
