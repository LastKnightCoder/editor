import WebSocket, { WebSocketServer } from "ws";
import { randomUUID } from "node:crypto";
import type { Replica } from "./replica";

interface Frame {
  kind: "request" | "reply" | "failure";
  id: string;
  payload: string;
}
function frame(data: string): Frame {
  const value: unknown = JSON.parse(data);
  if (
    !value ||
    typeof value !== "object" ||
    !("id" in value) ||
    typeof value.id !== "string" ||
    !("payload" in value) ||
    typeof value.payload !== "string" ||
    !("kind" in value) ||
    !["request", "reply", "failure"].includes(String(value.kind))
  )
    throw new Error("INVALID_TRANSPORT_FRAME");
  return { id: value.id, payload: value.payload, kind: value.kind as Frame["kind"] };
}
/** 仅处理字节和关联 ID，不导入业务表或增量内容格式。 */
export class ByteTransport {
  private readonly socket: WebSocket;
  readonly ready: Promise<void>;
  private readonly pending = new Map<
    string,
    { resolve(value: Uint8Array): void; reject(error: Error): void; dispose(): void }
  >();
  constructor(url: string, receive: (bytes: Uint8Array) => Uint8Array) {
    this.socket = new WebSocket(url);
    this.ready = new Promise((resolve, reject) => {
      this.socket.once("open", resolve);
      this.socket.once("error", reject);
    });
    this.socket.on("message", data => {
      const value = frame(data.toString());
      if (value.kind !== "request") {
        const request = this.pending.get(value.id);
        if (!request) return;
        this.pending.delete(value.id);
        request.dispose();
        if (value.kind === "failure") request.reject(new Error("REMOTE_HANDLER_FAILED"));
        else request.resolve(Buffer.from(value.payload, "base64"));
        return;
      }
      let response: Frame;
      try {
        response = {
          kind: "reply",
          id: value.id,
          payload: Buffer.from(receive(Buffer.from(value.payload, "base64"))).toString("base64"),
        };
      } catch {
        response = { kind: "failure", id: value.id, payload: "" };
      }
      this.socket.send(JSON.stringify(response));
    });
    this.socket.on("close", () => {
      for (const request of this.pending.values()) {
        request.dispose();
        request.reject(new Error("CONNECTION_CLOSED"));
      }
      this.pending.clear();
    });
  }
  async send(bytes: Uint8Array, signal?: AbortSignal): Promise<Uint8Array> {
    await this.ready;
    signal?.throwIfAborted();
    if (this.socket.readyState !== WebSocket.OPEN) throw new Error("CONNECTION_CLOSED");
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const abort = () => {
        this.pending.delete(id);
        reject(new Error("CANCELED"));
      };
      const dispose = () => signal?.removeEventListener("abort", abort);
      this.pending.set(id, { resolve, reject, dispose });
      signal?.addEventListener("abort", abort, { once: true });
      this.socket.send(
        JSON.stringify({
          kind: "request",
          id,
          payload: Buffer.from(bytes).toString("base64"),
        } satisfies Frame)
      );
    });
  }
  close() {
    this.socket.terminate();
  }
}
export async function relay() {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0, maxPayload: 8 * 1024 * 1024 });
  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("RELAY_ADDRESS_MISSING");
  let drop: (() => void) | undefined;
  server.on("connection", socket =>
    socket.on("message", data => {
      if (drop && frame(data.toString()).kind === "reply") {
        const done = drop;
        drop = undefined;
        done();
        return;
      }
      for (const peer of server.clients)
        if (peer !== socket && peer.readyState === WebSocket.OPEN) peer.send(data);
    })
  );
  return {
    url: `ws://127.0.0.1:${address.port}`,
    dropReply: () =>
      new Promise<void>(resolve => {
        drop = resolve;
      }),
    close: () =>
      new Promise<void>((resolve, reject) => {
        for (const peer of server.clients) peer.terminate();
        server.close(error => (error ? reject(error) : resolve()));
      }),
  };
}
/** 宿主编排；传输实现始终只接触 Uint8Array。 */
export class AutomaticSync {
  private readonly controller = new AbortController();
  private readonly stop: () => void;
  private running?: Promise<void>;
  private requested = false;
  error?: Error;
  constructor(
    readonly replica: Replica,
    readonly transport: ByteTransport
  ) {
    this.stop = replica.onOutbound(() => this.kick());
    this.kick();
  }
  kick() {
    this.requested = true;
    if (this.running || this.controller.signal.aborted) return;
    this.requested = false;
    this.error = undefined;
    this.running = this.pump()
      .catch(error => {
        this.error = error instanceof Error ? error : new Error("SYNC_FAILED");
      })
      .finally(() => {
        this.running = undefined;
        if (this.requested && !this.controller.signal.aborted) this.kick();
      });
  }
  private async pump() {
    for (let pending = this.replica.pending(); pending.length; pending = this.replica.pending())
      this.replica.acknowledge(await this.transport.send(pending[0], this.controller.signal));
  }
  async idle() {
    while (this.running) await this.running;
  }
  async close() {
    this.stop();
    this.controller.abort();
    await this.running;
  }
}
