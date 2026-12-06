// @vitest-environment node
import { request, createServer } from "node:http";
import { PassThrough, type Duplex } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createMediaExtractProxy } from "../media-extract-proxy";

const wire = vi.hoisted(() => ({ lookup: vi.fn(), connect: vi.fn(), socks: vi.fn() }));
vi.mock("node:dns/promises", () => ({ lookup: wire.lookup }));
vi.mock("node:net", async importOriginal => ({
  ...(await importOriginal<typeof import("node:net")>()),
  connect: wire.connect,
}));
vi.mock("socks", () => ({ SocksClient: { createConnection: wire.socks } }));

let proxy: Awaited<ReturnType<typeof createMediaExtractProxy>> | undefined;
beforeEach(() => {
  vi.clearAllMocks();
  wire.lookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  wire.connect.mockImplementation(() => {
    const socket = Object.assign(new PassThrough(), { setTimeout: vi.fn() });
    queueMicrotask(() => socket.emit("connect"));
    return socket;
  });
  wire.socks.mockImplementation(async options => ({ socket: options.existing_socket }));
});
afterEach(async () => {
  await proxy?.close();
  proxy = undefined;
});

async function open(target = "cdn.test:443", authenticated = true) {
  if (!proxy) throw new Error("Missing proxy");
  const endpoint = new URL(proxy.url);
  const auth = Buffer.from(`${endpoint.username}:`).toString("base64");
  endpoint.username = "";
  endpoint.password = "";
  return new Promise<{ status: number; socket: Duplex }>((resolve, reject) => {
    const outgoing = request(endpoint, {
      method: "CONNECT",
      path: target,
      headers: authenticated ? { "Proxy-Authorization": `Basic ${auth}` } : {},
    });
    outgoing.once("error", reject);
    outgoing.once("connect", (response, socket) =>
      resolve({ status: response.statusCode ?? 0, socket })
    );
    outgoing.end();
  });
}

it("逐次校验全部 DNS 结果并连接固定公网 IP，重绑定到私网时不建立连接", async () => {
  proxy = await createMediaExtractProxy(undefined, new AbortController().signal);
  const first = await open();
  expect(first.status).toBe(200);
  expect(wire.connect).toHaveBeenCalledWith({ host: "93.184.216.34", port: 443 });
  first.socket.destroy();
  wire.lookup.mockResolvedValue([
    { address: "93.184.216.34", family: 4 },
    { address: "127.0.0.1", family: 4 },
  ]);
  const rebound = await open();
  expect(rebound.status).toBe(403);
  rebound.socket.destroy();
  expect(wire.connect).toHaveBeenCalledTimes(1);
});

it("拒绝未认证、回环、非 HTTPS 端口和明文降级请求", async () => {
  proxy = await createMediaExtractProxy(undefined, new AbortController().signal);
  for (const [target, auth] of [
    ["cdn.test:443", false],
    ["127.0.0.1:443", true],
    ["cdn.test:80", true],
  ] as const) {
    const result = await open(target, auth);
    expect(result.status).not.toBe(200);
    result.socket.destroy();
  }
  const endpoint = new URL(proxy.url);
  const status = await new Promise<number>((resolve, reject) => {
    request(
      { hostname: endpoint.hostname, port: endpoint.port, path: "http://cdn.test/audio" },
      response => {
        response.resume();
        resolve(response.statusCode ?? 0);
      }
    )
      .on("error", reject)
      .end();
  });
  expect(status).toBe(403);
  expect(wire.connect).not.toHaveBeenCalled();
});

it("SOCKS 代理只收到固定公网目标，取消时关闭隧道", async () => {
  const controller = new AbortController();
  proxy = await createMediaExtractProxy(
    "socks5h://user:password@127.0.0.1:1080",
    controller.signal
  );
  const result = await open();
  expect(result.status).toBe(200);
  expect(wire.socks.mock.calls[0][0]).toMatchObject({
    destination: { host: "93.184.216.34", port: 443 },
    proxy: { host: "127.0.0.1", userId: "user", password: "password" },
  });
  const socket = wire.connect.mock.results[0].value;
  controller.abort();
  await proxy.close();
  expect(socket.destroyed).toBe(true);
  result.socket.destroy();
});

it("HTTP 上游代理的 CONNECT 使用校验后的 IP，凭据只交给上游", async () => {
  const connections: { destination: string | undefined; auth: string | undefined }[] = [];
  const upstream = createServer();
  const sockets = new Set<Duplex>();
  upstream.on("connection", socket => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  upstream.on("connect", (request, socket) => {
    connections.push({ destination: request.url, auth: request.headers["proxy-authorization"] });
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
  });
  await new Promise<void>(resolve => upstream.listen(0, "127.0.0.1", resolve));
  try {
    const address = upstream.address();
    if (!address || typeof address === "string") throw new Error("Missing address");
    proxy = await createMediaExtractProxy(
      `http://user:password@127.0.0.1:${address.port}`,
      new AbortController().signal
    );
    const result = await open();
    expect(result.status).toBe(200);
    expect(connections).toEqual([
      {
        destination: "93.184.216.34:443",
        auth: `Basic ${Buffer.from("user:password").toString("base64")}`,
      },
    ]);
    result.socket.destroy();
    await proxy.close();
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>(resolve => upstream.close(() => resolve()));
  }
});
