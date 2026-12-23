import { AofEngine } from "../persistence/aof.js";
import { RdbSnapshotEngine } from "../persistence/rdb-snapshot.js";
import { ClusterManager } from "../cluster/cluster_manager.js";
import { ProtocolVersion } from "../protocol/resp/types.js";
import { Reply } from "../protocol/resp/encoder.js";
import { KeyValueStore } from "../storage/memory-store.js";

/** State of one client connection. */
export interface Session {
  id: number;
  addr: string;
  name: string;
  proto: ProtocolVersion;
  authed: boolean;
  createdAt: number;
  closing: boolean;
}

export interface Context {
  args: string[];
  store: KeyValueStore;
  session: Session;
  sessions: () => Iterable<Session>;
  password: string;
  aof?: AofEngine;
  rdb?: RdbSnapshotEngine;
  cluster: ClusterManager;
}

export interface Command {
  /** Argument count including the name. Negative means "at least". */
  arity: number;
  /** Changes data: refused when the disk is failing, and logged to the AOF. */
  write?: boolean;
  /** First key, last key, step, as in COMMAND INFO. Defaults to one key. */
  keys?: [number, number, number];
  run: (ctx: Context) => Reply;
}

export type CommandTable = Record<string, Command>;
