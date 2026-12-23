import { KeyValueStore } from "../storage/memory-store.js";
import { AofEngine } from "./aof.js";
import { RdbSnapshotEngine } from "./rdb-snapshot.js";
import { logger } from "../observability/logger.js";

/**
 * As in Redis, the AOF wins when it is on and has data. Loading both would apply commands twice.
 * With an empty AOF, the snapshot is loaded and copied into the AOF, so the AOF is complete.
 */
export function recover(store: KeyValueStore, aof: AofEngine | undefined, rdb: RdbSnapshotEngine): void {
  if (aof?.hasData()) {
    aof.replay(store);
    logger.info("Loaded the AOF. The snapshot file, if any, was not used");
  } else if (rdb.restore(store) && aof) {
    if (!aof.rewrite(store)) throw new Error("Could not copy the snapshot into the AOF");
  }
}
