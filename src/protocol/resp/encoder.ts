import { ProtocolVersion } from "./types.js";

/** Simple string reply such as +OK. */
export class Status {
  constructor(public readonly text: string) {}
}
export const OK = new Status("OK");

/** Error sent to the client. Messages without an upper-case code get "ERR". */
export class CommandError extends Error {}

/** What a command returns. Strings are latin1: one character per byte. */
export type Reply = Status | string | number | bigint | null | Reply[] | Map<string, Reply> | Set<string>;

const raw = (text: string) => Buffer.from(text, "latin1");

export class RespEncoder {
  public static encode(reply: Reply, proto: ProtocolVersion = 2): Buffer {
    const parts: string[] = [];
    this.build(reply, proto, parts);
    return raw(parts.join(""));
  }

  private static build(reply: Reply, proto: ProtocolVersion, out: string[]): void {
    if (reply === null) out.push(proto === 3 ? "_\r\n" : "$-1\r\n");
    else if (typeof reply === "string") out.push(`$${reply.length}\r\n`, reply, "\r\n");
    else if (reply instanceof Status) out.push(`+${reply.text}\r\n`);
    else if (Array.isArray(reply)) {
      out.push(`*${reply.length}\r\n`);
      for (const item of reply) this.build(item, proto, out);
    } else if (reply instanceof Map) {
      out.push(proto === 3 ? `%${reply.size}\r\n` : `*${reply.size * 2}\r\n`);
      for (const [key, value] of reply) {
        this.build(key, proto, out);
        this.build(value, proto, out);
      }
    } else if (reply instanceof Set) {
      out.push(`${proto === 3 ? "~" : "*"}${reply.size}\r\n`);
      for (const item of reply) this.build(item, proto, out);
    } else out.push(`:${reply}\r\n`);
  }

  public static error(message: string): Buffer {
    const text = /^[A-Z]+ /.test(message) ? message : `ERR ${message}`;
    return raw(`-${text.replace(/[\r\n]+/g, " ")}\r\n`);
  }

  public static simpleString(text: string): Buffer {
    return this.encode(new Status(text));
  }
  public static integer(value: number): Buffer {
    return this.encode(value);
  }
  public static bulkString(text: string | null, proto: ProtocolVersion = 2): Buffer {
    return this.encode(text, proto);
  }
  public static null(proto: ProtocolVersion = 2): Buffer {
    return this.encode(null, proto);
  }
  public static array(items: (string | null)[], proto: ProtocolVersion = 2): Buffer {
    return this.encode(items, proto);
  }
  public static commandToBuffer(args: string[]): Buffer {
    return this.encode(args);
  }
}
