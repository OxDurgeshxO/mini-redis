import net from "net";
import { KeyValueStore } from "../storage/memory-store.js";
import { CommandRouter, newSession } from "./router.js";
import { ClientConnection } from "./connection.js";
import { AofEngine, FsyncPolicy } from "../persistence/aof.js";
import { RdbSnapshotEngine } from "../persistence/rdb-snapshot.js";
import { recover } from "../persistence/recovery.js";
import { ProtocolVersion, EvictionPolicy } from "../protocol/resp/types.js";
import { metrics } from "../observability/metrics.js";
import { logger } from "../observability/logger.js";

export interface ServerOptions {
  port?: number;
  maxClients?: number;
  rdbPath?: string;
  aofPath?: string;
  enableAof?: boolean;
  fsyncPolicy?: FsyncPolicy;
  maxMemoryBytes?: number;
  evictionPolicy?: EvictionPolicy;
  metricsPort?: number;
}

export class MiniRedisServer {
  private server: net.Server;
  private store: KeyValueStore;
  private router: CommandRouter;
  private connections: Map<number, ClientConnection> = new Map();
  private aofEngine?: AofEngine;
  private rdbEngine: RdbSnapshotEngine;
  private host = process.env.HOST || "127.0.0.1";
  private port: number;
  private maxClients: number;
  private nextConnectionId = 1;
  private isShuttingDown = false;

  constructor(optionsOrPort?: number | ServerOptions, legacyRdbPath?: string) {
    let options: ServerOptions = {};
    if (typeof optionsOrPort === "number") {
      options = {
        port: optionsOrPort,
        rdbPath: legacyRdbPath ?? "dump.rdb",
        enableAof: false
      };
    } else if (optionsOrPort) {
      options = optionsOrPort;
    }

    this.port = options.port ?? 6379;
    this.maxClients = options.maxClients ?? 10000;

    // 1. Initialize Storage
    this.store = new KeyValueStore({
      maxMemoryBytes: options.maxMemoryBytes,
      evictionPolicy: options.evictionPolicy
    });

    // 2. Initialize Persistence Engines
    const rdbPath = options.rdbPath ?? "dump.rdb";
    this.rdbEngine = new RdbSnapshotEngine(rdbPath);

    const enableAof = options.enableAof ?? false;
    if (enableAof) {
      const aofPath = options.aofPath ?? "appendonly.aof";
      this.aofEngine = new AofEngine(aofPath, options.fsyncPolicy ?? "everysec");
      this.aofEngine.init();
    }

    // 3. Database Recovery
    recover(this.store, this.aofEngine, this.rdbEngine);

    // 4. Initialize Command Router
    this.router = new CommandRouter(this.store, this.aofEngine, this.rdbEngine);
    // latin1 because command arguments hold one character per byte.
    this.router.password = Buffer.from(process.env.REDIS_PASSWORD ?? "", "utf-8").toString("latin1");
    this.router.sessions = () => [...this.connections.values()].map((c) => c.session);

    // 5. Initialize TCP Listener
    this.server = net.createServer((socket: net.Socket) => {
      this.handleNewConnection(socket);
    });

    // 6. Metrics HTTP listener (port default 9121 or options.metricsPort)
    if (options.metricsPort !== undefined && options.metricsPort > 0) {
      metrics.startHttpServer(options.metricsPort, this.host, () => ({
        memoryBytes: this.store.getEstimatedMemory(),
        keysCount: this.store.dbsize(),
        healthy: this.server.listening && !this.aofEngine?.failed
      }));
    }
  }

  private handleNewConnection(socket: net.Socket): void {
    if (this.isShuttingDown || this.connections.size >= this.maxClients) {
      socket.on("error", () => {});
      socket.end("-ERR max number of clients reached\r\n");
      return;
    }

    const id = this.nextConnectionId++;
    const session = newSession(2, !this.router.password);
    session.id = id;
    session.addr = `${socket.remoteAddress}:${socket.remotePort}`;
    const conn = new ClientConnection(session, socket, this.router, () => {
      this.connections.delete(id);
      metrics.setConnectedClients(this.connections.size);
    });
    this.connections.set(id, conn);
    metrics.setConnectedClients(this.connections.size);
  }

  public executeCommand(args: string[], proto: ProtocolVersion = 2): Buffer {
    return this.router.dispatch(args, newSession(proto));
  }

  public listen(port?: number): Promise<void> {
    const targetPort = port ?? this.port;
    return new Promise((resolve, reject) => {
      // Local only by default. Set HOST=0.0.0.0 to expose it, and REDIS_PASSWORD to require AUTH.
      this.server.listen(targetPort, this.host, () => {
        if (!["127.0.0.1", "::1", "localhost"].includes(this.host) && !this.router.password) {
          logger.warn("Listening beyond this machine without a password. Set REDIS_PASSWORD", { host: this.host });
        }
        logger.info(`mini-redis server listening on port ${targetPort}`, {
          port: targetPort,
          maxClients: this.maxClients
        });
        resolve();
      });
      this.server.on("error", (err) => reject(err));
    });
  }

  public async close(): Promise<void> {
    this.isShuttingDown = true;

    // 1. Drain and close all client connections
    for (const [_, conn] of this.connections) {
      conn.destroy();
    }
    this.connections.clear();

    // 2. Stop storage TTL scheduler
    this.store.destroy();

    // 3. Flush and close AOF engine
    if (this.aofEngine) {
      this.aofEngine.close();
    }

    // 4. Stop metrics HTTP server
    metrics.stopHttpServer();

    // 5. Close TCP server
    return new Promise((resolve) => {
      this.server.close(() => {
        logger.info("mini-redis server shutdown cleanly");
        resolve();
      });
    });
  }

  public getStore(): KeyValueStore {
    return this.store;
  }
}
