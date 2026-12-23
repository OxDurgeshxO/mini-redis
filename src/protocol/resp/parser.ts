export class ProtocolError extends Error {}

export interface ParserLimits {
  maxBulk: number;
  maxArgs: number;
  /** Total bytes of arguments in one command. */
  maxCommand: number;
}

export const DEFAULT_LIMITS: ParserLimits = {
  maxBulk: 64 * 1024 * 1024,
  maxArgs: 1024 * 1024,
  maxCommand: 128 * 1024 * 1024
};
// Same limits real Redis applies before login.
export const UNAUTHENTICATED_LIMITS: ParserLimits = { maxBulk: 16384, maxArgs: 10, maxCommand: 65536 };

const MAX_INLINE = 64 * 1024;
const ESCAPES: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", a: "\x07" };

function splitInline(line: string): string[] {
  const args: string[] = [];
  const token = /\s*(?:"((?:\\.|[^"\\])*)"(?=\s|$)|'((?:\\'|[^'])*)'(?=\s|$)|([^\s"']\S*))\s*/y;
  while (token.lastIndex < line.length) {
    const m = token.exec(line);
    if (!m) throw new ProtocolError("unbalanced quotes in request");
    if (m[1] !== undefined) {
      args.push(
        m[1].replace(/\\(?:x([0-9a-fA-F]{2})|(.))/g, (_, hex, ch) =>
          hex ? String.fromCharCode(parseInt(hex, 16)) : (ESCAPES[ch] ?? ch)
        )
      );
    } else {
      args.push(m[2] !== undefined ? m[2].replace(/\\'/g, "'") : m[3]);
    }
  }
  return args;
}

/**
 * Streaming command parser. Arguments are latin1 strings: one character per byte,
 * so binary values survive unchanged.
 */
export class RespParser {
  public limits: ParserLimits;
  /** Bytes used by commands that were returned in full. */
  public consumed = 0;

  private buffer: Buffer = Buffer.alloc(0);
  private chunks: Buffer[] = [];
  private pending = 0;
  private pos = 0;
  private need = 0; // do not join chunks until this many unread bytes are here
  private args: string[] | null = null; // command in progress
  private argsLeft = 0;
  private argBytes = 0;
  private started = 0; // total bytes read before the current buffer
  private allowInline: boolean;

  constructor(limits: ParserLimits = DEFAULT_LIMITS, allowInline = true) {
    this.limits = limits;
    this.allowInline = allowInline;
  }

  public append(data: Buffer): void {
    this.chunks.push(data);
    this.pending += data.length;
  }

  public getRemainingBytes(): number {
    return this.buffer.length - this.pos + this.pending;
  }

  public clear(): void {
    this.buffer = Buffer.alloc(0);
    this.chunks = [];
    this.pending = this.pos = this.need = 0;
    this.args = null;
  }

  /** Returns the next command, or null if more bytes are needed. Throws ProtocolError on bad input. */
  public parse(): string[] | null {
    if (this.getRemainingBytes() < this.need) return null;
    this.need = 0;
    if (this.chunks.length > 0) {
      this.started += this.pos;
      this.buffer = Buffer.concat([this.buffer.subarray(this.pos), ...this.chunks]);
      this.pos = 0;
      this.chunks = [];
      this.pending = 0;
    }

    while (true) {
      if (!this.args) {
        if (this.pos >= this.buffer.length) return null;
        if (this.buffer[this.pos] !== 42 /* '*' */) {
          if (!this.allowInline) throw new ProtocolError("expected '*'");
          const args = this.parseInline();
          if (args === null) return null;
          if (args.length === 0) continue;
          return this.finish(args);
        }
        const count = this.readLength(this.limits.maxArgs, "invalid multibulk length");
        if (count === null) return null;
        if (count <= 0) continue; // empty command, as in Redis
        this.args = [];
        this.argsLeft = count;
        this.argBytes = 0;
      }

      while (this.argsLeft > 0) {
        if (this.pos >= this.buffer.length) return null;
        if (this.buffer[this.pos] !== 36 /* '$' */) {
          throw new ProtocolError(`expected '$', got '${String.fromCharCode(this.buffer[this.pos])}'`);
        }
        const start = this.pos;
        const length = this.readLength(this.limits.maxBulk, "invalid bulk length");
        if (length === null) return null;
        if (length < 0) throw new ProtocolError("invalid bulk length");
        if (this.argBytes + length > this.limits.maxCommand) throw new ProtocolError("command too large");
        const end = this.pos + length;
        if (this.buffer.length < end + 2) {
          this.need = end + 2 - start;
          this.pos = start;
          return null;
        }
        if (this.buffer[end] !== 13 || this.buffer[end + 1] !== 10) {
          throw new ProtocolError("expected CRLF after bulk string");
        }
        this.args.push(this.buffer.toString("latin1", this.pos, end));
        this.argBytes += length;
        this.pos = end + 2;
        this.argsLeft--;
      }

      const args = this.args;
      this.args = null;
      return this.finish(args);
    }
  }

  private finish(args: string[]): string[] {
    this.consumed = this.started + this.pos;
    return args;
  }

  private readLength(max: number, message: string): number | null {
    const crlf = this.buffer.subarray(this.pos, this.pos + 32).indexOf("\r\n");
    if (crlf === -1) {
      if (this.buffer.length - this.pos >= 32) throw new ProtocolError(message);
      return null;
    }
    const text = this.buffer.toString("latin1", this.pos + 1, this.pos + crlf);
    if (!/^(-1|\d+)$/.test(text) || Number(text) > max) throw new ProtocolError(message);
    this.pos += crlf + 2;
    return Number(text);
  }

  private parseInline(): string[] | null {
    const newline = this.buffer.indexOf(10, this.pos);
    if (newline === -1 || newline - this.pos > MAX_INLINE) {
      if (this.buffer.length - this.pos > MAX_INLINE) throw new ProtocolError("too big inline request");
      return null;
    }
    const line = this.buffer.toString("latin1", this.pos, newline).trim();
    this.pos = newline + 1;
    return splitInline(line);
  }
}
