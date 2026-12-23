import { timingSafeEqual } from "crypto";
import { keyToSlot } from "../cluster/hash_slot.js";
import { metrics } from "../observability/metrics.js";
import { CommandError, OK, Reply, Status } from "../protocol/resp/encoder.js";
import { globMatch } from "../storage/glob.js";
import { parseInt64 } from "../storage/memory-store.js";
import { VERSION } from "../version.js";
import { Command, CommandTable, Context, Session } from "./types.js";

/** The time taken can show whether the length is right, but not which characters are. */
function samePassword(given: string, expected: string): boolean {
  const a = Buffer.from(given, "latin1");
  const b = Buffer.from(expected, "latin1");
  return a.length === b.length && timingSafeEqual(a, b);
}

const unknownSub = (ctx: Context) =>
  new CommandError(`unknown subcommand '${ctx.args[1].slice(0, 128)}'. Try ${ctx.args[0].toUpperCase()} HELP.`);

function login({ session, password }: Context, user: string, given: string): void {
  if (user !== "default" || (password && !samePassword(given, password))) {
    throw new CommandError("WRONGPASS invalid username-password pair or user is disabled.");
  }
  session.authed = true;
}

function auth(ctx: Context): Reply {
  const { args, password } = ctx;
  if (args.length > 3) throw new CommandError("syntax error");
  if (args.length === 2 && !password) {
    throw new CommandError("AUTH <password> called without any password configured for the default user.");
  }
  login(ctx, args.length === 3 ? args[1] : "default", args[args.length - 1]);
  return OK;
}

function hello(ctx: Context): Reply {
  const { args, session } = ctx;
  const version = args[1] ?? String(session.proto);
  if (version !== "2" && version !== "3") throw new CommandError("NOPROTO unsupported protocol version");
  let name: string | undefined;
  for (let i = 2; i < args.length; i++) {
    const opt = args[i].toUpperCase();
    if (opt === "AUTH" && i + 2 < args.length) login(ctx, args[++i], args[++i]);
    else if (opt === "SETNAME" && i + 1 < args.length) name = args[++i];
    else throw new CommandError("syntax error in HELLO");
  }
  if (!session.authed) {
    throw new CommandError("NOAUTH HELLO must be called with the client already authenticated, or with AUTH.");
  }
  if (name !== undefined) session.name = name;
  session.proto = version === "3" ? 3 : 2;
  return new Map<string, Reply>([
    ["server", "mini-redis"],
    ["version", VERSION],
    ["proto", session.proto],
    ["id", session.id],
    ["mode", "standalone"],
    ["role", "master"],
    ["modules", []]
  ]);
}

const describe = (s: Session) =>
  `id=${s.id} addr=${s.addr} name=${s.name} age=${Math.floor((Date.now() - s.createdAt) / 1000)} db=0 resp=${s.proto}`;

function client(ctx: Context): Reply {
  const { args, session } = ctx;
  const sub = args[1].toUpperCase();
  if (sub === "ID") return session.id;
  if (sub === "GETNAME") return session.name || null;
  if (sub === "INFO") return describe(session) + "\n";
  if (sub === "LIST") return [...ctx.sessions()].map((s) => describe(s) + "\n").join("");
  if (sub === "SETINFO" && args.length === 4) return OK;
  if (sub === "SETNAME" && args.length === 3) {
    if (/[^!-~]/.test(args[2])) throw new CommandError("Client names cannot contain spaces, newlines or special characters.");
    session.name = args[2];
    return OK;
  }
  throw unknownSub(ctx);
}

function config(ctx: Context): Reply {
  const { args, store, aof } = ctx;
  const sub = args[1].toUpperCase();
  if (sub === "GET" && args.length > 2) {
    const settings: Record<string, string> = {
      maxmemory: store.getConfig("maxmemory"),
      "maxmemory-policy": store.getConfig("maxmemory-policy"),
      appendonly: aof ? "yes" : "no",
      appendfsync: aof?.policy ?? "everysec",
      save: "",
      databases: "1"
    };
    const patterns = args.slice(2).map((p) => p.toLowerCase());
    return new Map(Object.entries(settings).filter(([key]) => patterns.some((p) => globMatch(p, key))));
  }
  if (sub === "SET" && args.length === 4) {
    if (!store.setConfig(args[2], args[3])) {
      throw new CommandError("Unsupported CONFIG parameter or invalid value");
    }
    return OK;
  }
  throw unknownSub(ctx);
}

function info({ store, aof, rdb }: Context): Reply {
  const stats = metrics.getStats();
  const bytes = store.getEstimatedMemory();
  return [
    "# Server",
    "redis_version:7.2.4-mini",
    `mini_redis_version:${VERSION}`,
    "redis_mode:standalone",
    `uptime_in_seconds:${stats.uptimeSeconds}`,
    "",
    "# Clients",
    `connected_clients:${stats.connectedClients}`,
    "",
    "# Memory",
    `used_memory:${bytes}`,
    `used_memory_human:${(bytes / 1024).toFixed(2)}K`,
    `maxmemory:${store.getConfig("maxmemory")}`,
    `maxmemory_policy:${store.getConfig("maxmemory-policy")}`,
    "",
    "# Persistence",
    "loading:0",
    `rdb_last_save_time:${rdb?.lastSave ?? 0}`,
    `rdb_last_bgsave_status:${rdb?.lastOk === false ? "err" : "ok"}`,
    `aof_enabled:${aof ? 1 : 0}`,
    `aof_last_write_status:${aof?.failed ? "err" : "ok"}`,
    "",
    "# Stats",
    `total_commands_processed:${stats.totalCommandsProcessed}`,
    `expired_keys:${stats.expiredKeysTotal}`,
    `evicted_keys:${stats.evictedKeysTotal}`,
    `total_keys:${store.dbsize()}`,
    ""
  ].join("\r\n");
}

function cluster(ctx: Context): Reply {
  const sub = ctx.args[1].toUpperCase();
  if (sub === "KEYSLOT") {
    if (ctx.args.length !== 3) throw new CommandError("wrong number of arguments for 'cluster|keyslot' command");
    return keyToSlot(ctx.args[2]);
  }
  if (sub === "NODES") return ctx.cluster.getClusterNodes();
  if (sub === "INFO") return ctx.cluster.getClusterInfo();
  if (sub === "SLOTS") return ctx.cluster.getClusterSlots() as Reply;
  throw unknownSub(ctx);
}

function save({ store, rdb }: Context): Reply {
  if (!rdb) throw new CommandError("RDB persistence is disabled");
  if (!rdb.save(store)) throw new CommandError("Failed to save snapshot");
  return OK;
}

function bgsave({ store, rdb }: Context): Reply {
  if (!rdb) throw new CommandError("RDB persistence is disabled");
  setImmediate(() => rdb.save(store));
  return new Status("Background saving started");
}

function bgrewriteaof({ store, aof }: Context): Reply {
  if (!aof) throw new CommandError("AOF persistence is disabled");
  setImmediate(() => aof.rewrite(store));
  return new Status("Background append only file rewriting started");
}

function flush({ store }: Context): Reply {
  store.flushdb();
  return OK;
}

function select({ args }: Context): Reply {
  if (parseInt64(args[1]) !== 0n) throw new CommandError("ERR DB index is out of range");
  return OK;
}

/** COMMAND needs the full table, so the router passes it in. */
export function serverCommands(table: () => CommandTable): CommandTable {
  const describeCommand = ([name, c]: [string, Command]): Reply => [
    name.toLowerCase(),
    c.arity,
    [new Status(c.write ? "write" : "readonly")],
    ...(c.keys ?? [1, 1, 1])
  ];
  const command = (ctx: Context): Reply => {
    const sub = ctx.args[1]?.toUpperCase();
    if (!sub) return Object.entries(table()).map(describeCommand);
    if (sub === "COUNT") return Object.keys(table()).length;
    if (sub === "LIST") return Object.keys(table()).map((name) => name.toLowerCase());
    throw unknownSub(ctx);
  };

  const commands: CommandTable = {
    AUTH: { arity: -2, run: auth },
    HELLO: { arity: -1, run: hello },
    QUIT: {
      arity: -1,
      run: ({ session }) => {
        session.closing = true;
        return OK;
      }
    },
    SELECT: { arity: 2, run: select },
    PING: {
      arity: -1,
      run: ({ args }) => {
        if (args.length > 2) throw new CommandError("wrong number of arguments for 'ping' command");
        return args[1] ?? new Status("PONG");
      }
    },
    ECHO: { arity: 2, run: ({ args }) => args[1] },
    INFO: { arity: -1, run: info },
    COMMAND: { arity: -1, run: command },
    CLIENT: { arity: -2, run: client },
    CONFIG: { arity: -2, run: config },
    CLUSTER: { arity: -2, run: cluster },
    DBSIZE: { arity: 1, run: ({ store }) => store.dbsize() },
    FLUSHDB: { arity: -1, write: true, run: flush },
    FLUSHALL: { arity: -1, write: true, run: flush },
    TIME: { arity: 1, run: () => [String(Math.floor(Date.now() / 1000)), String((Date.now() % 1000) * 1000)] },
    SAVE: { arity: 1, run: save },
    BGSAVE: { arity: -1, run: bgsave },
    LASTSAVE: { arity: 1, run: ({ rdb }) => rdb?.lastSave ?? 0 },
    BGREWRITEAOF: { arity: 1, run: bgrewriteaof }
  };
  for (const c of Object.values(commands)) c.keys = [0, 0, 0];
  return commands;
}
