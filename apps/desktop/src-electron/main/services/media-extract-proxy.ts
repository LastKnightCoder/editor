import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { createServer, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { connect, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { SocksClient } from "socks";
import {
  isPublicVideoAddress,
  videoStreamUrl,
  VideoStreamRequestError,
} from "./online-video-stream-request";

const TIMEOUT = 30_000;

/** yt-dlp 的 HTTPS 请求逐次经过公网 DNS 校验；代理也只连接校验后的 IP。 */
export async function createMediaExtractProxy(upstream: string | undefined, signal: AbortSignal) {
  signal.throwIfAborted();
  const proxy = upstream ? new URL(upstream) : undefined;
  const token = randomUUID();
  const authorization = `Basic ${Buffer.from(`${token}:`).toString("base64")}`;
  const lifetime = new AbortController();
  const sockets = new Set<Duplex>();
  const watch = <T extends Duplex>(socket: T): T => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    return socket;
  };
  const tcp = (host: string, port: number, scoped: AbortSignal) =>
    new Promise<Socket>((resolve, reject) => {
      scoped.throwIfAborted();
      const socket = watch(connect({ host, port }));
      const cancel = () => socket.destroy(new DOMException("媒体请求已取消", "AbortError"));
      scoped.addEventListener("abort", cancel, { once: true });
      socket.once("close", () => scoped.removeEventListener("abort", cancel));
      socket.setTimeout(TIMEOUT, () => socket.destroy(new VideoStreamRequestError("timeout")));
      socket.once("error", reject);
      socket.once("connect", () => resolve(socket));
      if (scoped.aborted) cancel();
    });
  const tunnel = async (address: string, scoped: AbortSignal): Promise<Socket> => {
    if (!proxy) return tcp(address, 443, scoped);
    if (proxy.protocol === "socks5:" || proxy.protocol === "socks5h:") {
      const socket = await tcp(
        proxy.hostname.replace(/^\[|\]$/g, ""),
        Number(proxy.port) || 1080,
        scoped
      );
      try {
        const connected = await SocksClient.createConnection({
          command: "connect",
          destination: { host: address, port: 443 },
          proxy: {
            host: proxy.hostname.replace(/^\[|\]$/g, ""),
            port: Number(proxy.port) || 1080,
            type: 5,
            userId: decodeURIComponent(proxy.username),
            password: decodeURIComponent(proxy.password),
          },
          existing_socket: socket,
          timeout: TIMEOUT,
        });
        scoped.throwIfAborted();
        return connected.socket;
      } catch (error) {
        socket.destroy();
        throw error;
      }
    }
    return new Promise((resolve, reject) => {
      const destination = `${address.includes(":") ? `[${address}]` : address}:443`;
      const headers: Record<string, string> = { Host: destination };
      if (proxy.username || proxy.password) {
        headers["Proxy-Authorization"] = `Basic ${Buffer.from(
          `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`
        ).toString("base64")}`;
      }
      const endpoint = new URL(proxy);
      endpoint.username = "";
      endpoint.password = "";
      const request = (proxy.protocol === "https:" ? httpsRequest : httpRequest)(endpoint, {
        method: "CONNECT",
        path: destination,
        headers,
        agent: false,
        signal: scoped,
      });
      request.on("socket", socket => watch(socket));
      request.setTimeout(TIMEOUT, () => request.destroy(new VideoStreamRequestError("timeout")));
      request.once("error", reject);
      request.once("connect", (response, socket, head) => {
        if (response.statusCode !== 200 || scoped.aborted) {
          socket.destroy();
          reject(new VideoStreamRequestError("network"));
          return;
        }
        const cancel = () => socket.destroy();
        scoped.addEventListener("abort", cancel, { once: true });
        socket.once("close", () => scoped.removeEventListener("abort", cancel));
        if (head.length) socket.unshift(head);
        resolve(socket);
      });
      request.end();
    });
  };

  // 不转发明文 HTTP，重定向不能使 HTTPS 提取任务降级或绕过 CONNECT 校验。
  const server = createServer((request, response) => {
    request.resume();
    response.writeHead(403).end();
  });
  server.on("connection", socket => {
    watch(socket);
    socket.setTimeout(TIMEOUT, () => socket.destroy());
  });
  server.on("connect", (request, client, head) => {
    const controller = new AbortController();
    client.once("close", () => controller.abort());
    const scoped = AbortSignal.any([lifetime.signal, signal, controller.signal]);
    const reject = (status: number) => {
      if (!client.destroyed) client.end(`HTTP/1.1 ${status} Rejected\r\nConnection: close\r\n\r\n`);
    };
    void (async () => {
      if (request.headers["proxy-authorization"] !== authorization) return reject(407);
      if (!/^(?:\[[a-f\d:]+\]|[a-z\d_.-]+):443$/i.test(request.url ?? "")) return reject(403);
      const url = videoStreamUrl(`https://${request.url}`);
      const addresses = await lookup(url.hostname.replace(/^\[|\]$/g, ""), { all: true });
      scoped.throwIfAborted();
      if (!addresses.length || addresses.some(item => !isPublicVideoAddress(item.address)))
        return reject(403);
      const socket = await tunnel(addresses[0].address, scoped);
      if (scoped.aborted || client.destroyed) {
        socket.destroy();
        return;
      }
      client.on("error", () => socket.destroy());
      socket.on("error", () => client.destroy());
      socket.once("close", () => client.destroy());
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) socket.write(head);
      client.pipe(socket).pipe(client);
    })().catch(() => reject(502));
  });
  let closing: Promise<void> | undefined;
  const close = () =>
    (closing ??= new Promise<void>(resolve => {
      signal.removeEventListener("abort", cancel);
      lifetime.abort();
      for (const socket of sockets) socket.destroy();
      server.close(() => resolve());
    }));
  const cancel = () => {
    void close();
  };
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  signal.addEventListener("abort", cancel, { once: true });
  if (signal.aborted) {
    await close();
    signal.throwIfAborted();
  }
  const address = server.address();
  if (!address || typeof address === "string") {
    await close();
    throw new VideoStreamRequestError("network");
  }
  return { url: `http://${token}:@127.0.0.1:${address.port}`, close };
}
