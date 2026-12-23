import { KeyValueStore } from "../storage/memory-store.js";
import { CommandError, Reply, RespEncoder } from "../protocol/resp/encoder.js";
import { ProtocolVersion } from "../protocol/resp/types.js";
import { stringCommands } from "../commands/string.js";
import { keyCommands } from "../commands/key.js";
import { collectionCommands } from "../commands/collection.js";
import { serverCommands } from "../commands/server.js";
import { Command, CommandTable, Session } from "../commands/types.js";
import type { AofEngine } from "../persistence/aof.js";
import type { RdbSnapshotEngine } from "../persistence/rdb-snapshot.js";
import { metrics } from "../observability/metrics.js";
import { logger } from "../observability/logger.js";
import { ClusterManager } from "../cluster/cluster_manager.js";

const COMMANDS: CommandTable = {
  ...stringCommands,
  ...keyCommands,
  ...collectionCommands,
  ...serverCommands(() => COMMANDS)
};
const BEFORE_LOGIN = new Set(["AUTH", "HELLO", "QUIT"]);
const VALUE_WITH_EXPIRY = new Set(["SET", "SETEX", "PSETEX"]);
const EXPIRY = new Set(["EXPIRE", "PEXPIRE", "EXPIREAT", "PEXPIREAT"]);

export function newSession(proto: ProtocolVersion = 2, authed = true): Session {
  return { id: 0, addr: "local", name: "", proto, authed, createdAt: Date.now(), closing: false };
}

export class CommandRouter {
  /** Set by the server so CLIENT LIST can show real connections. */
  public sessions: () => Iterable<Session> = () => [];
  public password = "";

  constructor(
    private store: KeyValueStore,
    private aof?: AofEngine,
    private rdb?: RdbSnapshotEngine,
    private cluster: ClusterManager = new ClusterManager()
  ) {
    if (aof) store.onEvict = (key) => aof.write(["DEL", key]);
  }

  /** Runs a client command and records it in the metrics. */
  public dispatch(args: string[], session: Session = newSession()): Buffer {
    const name = args[0].toUpperCase();
    metrics.incrementCommand(Object.hasOwn(COMMANDS, name) ? name : "UNKNOWN");
    try {
      // Look at session.proto after running: HELLO may have changed it.
      const reply = this.execute(args, session);
      return RespEncoder.encode(reply, session.proto);
    } catch (err) {
      if (err instanceof CommandError) return RespEncoder.error(err.message);
      logger.error("Command failed", { command: name, error: String(err) });
      return RespEncoder.error("internal error");
    }
  }

  /** Runs a command and logs its effect to the AOF. Throws CommandError on failure. */
  public execute(args: string[], session: Session = newSession()): Reply {
    const name = args[0].toUpperCase();
    if (!session.authed && !BEFORE_LOGIN.has(name)) throw new CommandError("NOAUTH Authentication required.");
    const command: Command | undefined = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
    if (!command) throw new CommandError(`unknown command \`${args[0].slice(0, 128)}\``);
    if (command.arity > 0 ? args.length !== command.arity : args.length < -command.arity) {
      throw new CommandError(`wrong number of arguments for '${name.toLowerCase()}' command`);
    }

    const { store, aof, rdb, cluster, password, sessions } = this;
    if (command.write && aof?.failed) {
      aof.flush(true); // the disk may have recovered
      this.checkDisk();
    }
    const before = store.changes;
    try {
      return command.run({ args, store, session, sessions, password, aof, rdb, cluster });
    } finally {
      // In finally, so a command that fails half-way still logs what it changed.
      if (aof && command.write && store.changes !== before) {
        aof.write(this.effect(name, args));
        this.checkDisk();
      }
    }
  }

  private checkDisk(): void {
    if (!this.aof?.failed) return;
    throw new CommandError("MISCONF Errors writing to the AOF file. Commands that change data are disabled.");
  }

  /** The command to log: relative and conditional options become the resulting state. */
  private effect(name: string, args: string[]): string[] {
    const key = args[1];
    const isValue = VALUE_WITH_EXPIRY.has(name);
    if (!isValue && !EXPIRY.has(name)) return args;
    const entry = this.store.peek(key);
    if (!entry) return ["DEL", key];
    if (!isValue) return ["PEXPIREAT", key, String(entry.expiresAt)];
    const set = ["SET", key, entry.value as string];
    return entry.expiresAt === null ? set : [...set, "PXAT", String(entry.expiresAt)];
  }
}
