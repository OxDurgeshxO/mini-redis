import test from "node:test";
import assert from "node:assert";
import net from "node:net";
import { MiniRedisServer } from "../dist/server/tcp-server.js";

const ask = (sock: net.Socket, line: string) =>
  new Promise<string>((resolve) => {
    sock.once("data", (d) => resolve(d.toString()));
    sock.write(line);
  });

test("REDIS_PASSWORD requires AUTH", async () => {
  process.env.REDIS_PASSWORD = "s3cret";
  const server = new MiniRedisServer({ port: 6392, enableAof: false });
  await server.listen();
  const sock = net.connect(6392, "127.0.0.1");
  await new Promise((r) => sock.once("connect", r));
  assert.match(await ask(sock, "*1\r\n$4\r\nPING\r\n"), /NOAUTH/);
  assert.match(await ask(sock, "*2\r\n$4\r\nAUTH\r\n$5\r\nwrong\r\n"), /WRONGPASS/);
  assert.match(await ask(sock, "AUTH s3creT\r\n"), /WRONGPASS/); // same length
  assert.match(await ask(sock, "AUTH someone s3cret\r\n"), /WRONGPASS/);
  assert.match(await ask(sock, "HELLO 3\r\n"), /NOAUTH/);
  assert.match(await ask(sock, "*2\r\n$4\r\nAUTH\r\n$6\r\ns3cret\r\n"), /\+OK/);
  assert.match(await ask(sock, "*1\r\n$4\r\nPING\r\n"), /PONG/);
  sock.destroy();
  delete process.env.REDIS_PASSWORD;
  await server.close();
});
