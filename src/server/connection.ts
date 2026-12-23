import net from "net";
import { Session } from "../commands/types.js";
import { RespEncoder } from "../protocol/resp/encoder.js";
import { DEFAULT_LIMITS, ProtocolError, RespParser, UNAUTHENTICATED_LIMITS } from "../protocol/resp/parser.js";
import { logger } from "../observability/logger.js";
import { CommandRouter } from "./router.js";

export class ClientConnection {
  private parser = new RespParser();
  private isDestroyed = false;

  constructor(
    public readonly session: Session,
    private socket: net.Socket,
    private router: CommandRouter,
    private onClose: () => void
  ) {
    socket.on("data", (chunk: Buffer) => this.handleData(chunk));
    socket.on("error", (err: Error) => {
      logger.debug("Client socket error", { connectionId: session.id, error: err.message });
      this.destroy();
    });
    socket.on("close", () => this.destroy());
  }

  private handleData(chunk: Buffer): void {
    const { session, parser, socket } = this;
    if (this.isDestroyed || session.closing) return;
    parser.append(chunk);

    const responses: Buffer[] = [];
    try {
      while (!session.closing) {
        parser.limits = session.authed ? DEFAULT_LIMITS : UNAUTHENTICATED_LIMITS;
        const args = parser.parse();
        if (!args) break;
        responses.push(this.router.dispatch(args, session));
      }
    } catch (err) {
      // One bad client must never take the server down.
      session.closing = true;
      if (err instanceof ProtocolError) responses.push(RespEncoder.error(`Protocol error: ${err.message}`));
      else logger.error("Connection closed after an unexpected error", { error: String(err) });
    }

    if (session.closing) {
      parser.clear();
      socket.end(Buffer.concat(responses));
    } else if (responses.length > 0 && !socket.write(Buffer.concat(responses))) {
      socket.pause();
      socket.once("drain", () => socket.resume());
    }
  }

  public destroy(): void {
    if (this.isDestroyed) return;
    this.isDestroyed = true;
    this.parser.clear();
    this.socket.destroy();
    this.onClose();
  }
}
