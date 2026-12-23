import http from "http";
import { logger } from "./logger.js";

export interface MetricsSource {
  memoryBytes: number;
  keysCount: number;
  healthy: boolean;
}

export class MetricsRegistry {
  private commandCounts: Map<string, number> = new Map();
  private connectedClients = 0;
  private totalCommandsProcessed = 0;
  private expiredKeysTotal = 0;
  private evictedKeysTotal = 0;
  private startTime = Date.now();
  private httpServer: http.Server | null = null;

  /** Pass only known command names: they become metric labels. */
  public incrementCommand(command: string): void {
    this.commandCounts.set(command, (this.commandCounts.get(command) ?? 0) + 1);
    this.totalCommandsProcessed++;
  }

  public setConnectedClients(count: number): void {
    this.connectedClients = count;
  }

  public incrementExpiredKeys(count: number = 1): void {
    this.expiredKeysTotal += count;
  }

  public incrementEvictedKeys(count: number = 1): void {
    this.evictedKeysTotal += count;
  }

  public getSnapshot(memoryBytes: number, totalKeys: number): string {
    const metric = (name: string, type: string, help: string, value: number) =>
      `# HELP mini_redis_${name} ${help}\n# TYPE mini_redis_${name} ${type}\nmini_redis_${name} ${value}\n`;
    const commands = [...this.commandCounts].map(
      ([cmd, count]) => `mini_redis_commands_total{command="${cmd}"} ${count}`
    );
    return [
      metric("uptime_seconds", "gauge", "Seconds since the server started.", this.getStats().uptimeSeconds),
      metric("connected_clients", "gauge", "Connected client sockets.", this.connectedClients),
      metric("memory_bytes", "gauge", "Estimated memory used by the data.", memoryBytes),
      metric("keys_total", "gauge", "Keys in the database.", totalKeys),
      "# HELP mini_redis_commands_total Commands run, by name.",
      "# TYPE mini_redis_commands_total counter",
      ...commands,
      "",
      metric("expired_keys_total", "counter", "Keys removed because they expired.", this.expiredKeysTotal),
      metric("evicted_keys_total", "counter", "Keys evicted by the maxmemory policy.", this.evictedKeysTotal)
    ].join("\n");
  }

  public getStats() {
    return {
      uptimeSeconds: Math.floor((Date.now() - this.startTime) / 1000),
      connectedClients: this.connectedClients,
      totalCommandsProcessed: this.totalCommandsProcessed,
      expiredKeysTotal: this.expiredKeysTotal,
      evictedKeysTotal: this.evictedKeysTotal
    };
  }

  public startHttpServer(port: number, host: string, source: () => MetricsSource): void {
    if (this.httpServer) return;
    this.httpServer = http.createServer((req, res) => {
      const { memoryBytes, keysCount, healthy } = source();
      if (req.url === "/metrics") {
        res.writeHead(200, { "Content-Type": "text/plain; version=0.0.4; charset=utf-8" });
        res.end(this.getSnapshot(memoryBytes, keysCount));
      } else if (req.url === "/healthz" || req.url === "/health") {
        res.writeHead(healthy ? 200 : 503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: healthy ? "healthy" : "unhealthy", timestamp: new Date().toISOString() }));
      } else {
        res.writeHead(404, { "Content-Type": "text/plain" });
        res.end("Not Found\n");
      }
    });
    this.httpServer.on("error", (err) => logger.error("Metrics server is not running", { port, error: String(err) }));
    this.httpServer.listen(port, host);
  }

  public stopHttpServer(): void {
    this.httpServer?.close();
    this.httpServer = null;
  }
}

export const metrics = new MetricsRegistry();
