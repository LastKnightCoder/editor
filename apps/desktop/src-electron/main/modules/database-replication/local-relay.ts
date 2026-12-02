import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { WebSocket, WebSocketServer } from "ws";
import Database from "better-sqlite3";
import { transferableAbortController } from "node:util";
import { HttpReplicaProvider } from "@tau/database-replication/http-provider";
import { bytesHash } from "@tau/database-replication/transport";

export interface LocalRelayOptions {
  readonly database: string;
  readonly token?: string;
  readonly maxObjectBytes?: number;
  readonly port?: number;
}

function prefixEnd(prefix: string): string | undefined {
  const points = Array.from(prefix);
  for (let index = points.length - 1; index >= 0; index--) {
    const code = points[index]?.codePointAt(0);
    if (code === undefined || code === 0x10ffff) continue;
    const next = code + 1;
    return (
      points.slice(0, index).join("") +
      String.fromCodePoint(next >= 0xd800 && next <= 0xdfff ? 0xe000 : next)
    );
  }
}

export async function startLocalReplicaRelay(options: LocalRelayOptions) {
  const token = options.token ?? randomBytes(32).toString("hex");
  const db = new Database(options.database);
  db.pragma("journal_mode=WAL");
  db.exec(
    "CREATE TABLE IF NOT EXISTS objects(name TEXT PRIMARY KEY NOT NULL,hash TEXT NOT NULL,bytes BLOB NOT NULL)"
  );
  db.exec(
    "CREATE TABLE IF NOT EXISTS relay_meta(key TEXT PRIMARY KEY NOT NULL,value TEXT NOT NULL)"
  );
  db.exec(
    "CREATE TABLE IF NOT EXISTS object_changes(sequence INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL UNIQUE REFERENCES objects(name))"
  );
  db.transaction(() => {
    if (!db.prepare("SELECT 1 FROM relay_meta WHERE key='changes-v1'").get()) {
      db.exec("INSERT OR IGNORE INTO object_changes(name) SELECT name FROM objects ORDER BY rowid");
      db.prepare("INSERT INTO relay_meta VALUES('changes-v1','ready')").run();
    }
  })();
  db.prepare("INSERT OR IGNORE INTO relay_meta VALUES('generation',?)").run(randomUUID());
  const generation = db
    .prepare("SELECT value FROM relay_meta WHERE key='generation'")
    .pluck()
    .get() as string;
  const maxBytes = options.maxObjectBytes ?? 128 * 1024 * 1024;
  const authorized = (request: IncomingMessage) => {
    const given = Buffer.from(request.headers.authorization ?? "");
    const expected = Buffer.from(`Bearer ${token}`);
    return given.length === expected.length && timingSafeEqual(given, expected);
  };
  const sockets = new Set<WebSocket>();
  const server = createServer((request, response) => {
    void handle(request, response).catch(error => {
      if (!response.headersSent) {
        response.writeHead(400, { "content-type": "application/json" });
        response.end(
          JSON.stringify({ error: error instanceof Error ? error.message : "relay error" })
        );
      } else response.destroy();
    });
  });
  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (!authorized(request)) {
      response.writeHead(401);
      response.end();
      return;
    }
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/changes" && request.method === "GET") {
      const prefix = url.searchParams.get("prefix") ?? "",
        previous = url.searchParams.get("cursor");
      const scope = bytesHash(Buffer.from(prefix));
      let after = "0";
      const high = String(
        db
          .prepare("SELECT COALESCE(MAX(sequence),0) FROM object_changes")
          .safeIntegers()
          .pluck()
          .get()
      );
      if (previous) {
        if (previous.length > 4096) throw new Error("change cursor too large");
        const value: unknown = JSON.parse(Buffer.from(previous, "base64url").toString());
        if (
          !value ||
          typeof value !== "object" ||
          Reflect.get(value, "scope") !== scope ||
          !/^(0|[1-9][0-9]{0,18})$/.test(String(Reflect.get(value, "after")))
        )
          throw new Error("invalid change cursor");
        after = String(Reflect.get(value, "after"));
        if (Reflect.get(value, "generation") !== generation || BigInt(after) > BigInt(high)) {
          response.writeHead(410);
          response.end();
          return;
        }
      }
      const rows = db
        .prepare(
          "SELECT name,CAST(sequence AS TEXT) AS position FROM object_changes WHERE sequence>? AND sequence<=? AND substr(name,1,length(?))=? ORDER BY sequence LIMIT 257"
        )
        .all(BigInt(after), BigInt(high), prefix, prefix) as { name: string; position: string }[];
      const page = rows.slice(0, 256),
        hasMore = rows.length > 256;
      const position = hasMore ? page.at(-1)?.position : high;
      const cursor = Buffer.from(JSON.stringify({ generation, scope, after: position })).toString(
        "base64url"
      );
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ names: page.map(row => row.name), cursor, hasMore }));
      return;
    }
    if (url.pathname === "/objects" && request.method === "GET") {
      const prefix = url.searchParams.get("prefix") ?? "",
        after = url.searchParams.get("after") ?? "";
      const end = prefixEnd(prefix);
      const rows =
        end === undefined
          ? db
              .prepare("SELECT name FROM objects WHERE name>=? AND name>? ORDER BY name LIMIT 257")
              .all(prefix, after)
          : db
              .prepare(
                "SELECT name FROM objects WHERE name>=? AND name<? AND name>? ORDER BY name LIMIT 257"
              )
              .all(prefix, end, after);
      const names = (rows as { name: string }[]).map(row => row.name);
      const page = names.slice(0, 256);
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({ names: page, ...(names.length > 256 ? { next: page.at(-1) } : {}) })
      );
      return;
    }
    if (!url.pathname.startsWith("/objects/")) {
      response.writeHead(404);
      response.end();
      return;
    }
    const name = decodeURIComponent(url.pathname.slice("/objects/".length));
    if (!name || name.length > 4096 || name.includes("\0")) throw new Error("invalid object name");
    if (request.method === "GET") {
      const row = db.prepare("SELECT bytes FROM objects WHERE name=?").get(name) as
        | { bytes: Buffer }
        | undefined;
      if (!row) {
        response.writeHead(404);
        response.end();
        return;
      }
      response.writeHead(200, { "content-type": "application/octet-stream" });
      response.end(row.bytes);
      return;
    }
    if (request.method !== "PUT") {
      response.writeHead(405);
      response.end();
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const value of request) {
      const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
      size += chunk.length;
      if (size > maxBytes) throw new Error("object too large");
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks),
      hash = bytesHash(bytes);
    const existing = db.prepare("SELECT hash FROM objects WHERE name=?").get(name) as
      | { hash: string }
      | undefined;
    if (existing) {
      response.writeHead(existing.hash === hash ? 200 : 409);
      response.end();
      return;
    }
    db.transaction(() => {
      db.prepare("INSERT INTO objects VALUES(?,?,?)").run(name, hash, bytes);
      db.prepare("INSERT INTO object_changes(name)VALUES(?)").run(name);
    })();
    response.writeHead(201);
    response.end();
    for (const socket of sockets)
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ name }));
  }
  const websocket = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  server.on("upgrade", (request, socket, head) => {
    if (!authorized(request)) {
      socket.destroy();
      return;
    }
    websocket.handleUpgrade(request, socket, head, client =>
      websocket.emit("connection", client, request)
    );
  });
  websocket.on("connection", socket => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => socket.close());
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("relay address unavailable");
  return {
    url: `http://127.0.0.1:${address.port}`,
    token,
    objects: () =>
      db.prepare("SELECT name,hash,length(bytes) AS bytes FROM objects ORDER BY name").all(),
    async close() {
      for (const socket of sockets) socket.terminate();
      await new Promise<void>(resolve => websocket.close(() => resolve()));
      await new Promise<void>((resolve, reject) =>
        server.close(error => (error ? reject(error) : resolve()))
      );
      db.close();
    },
  };
}

export class LoopbackReplicaProvider extends HttpReplicaProvider {
  constructor(
    url: string,
    token: string,
    options: { readonly timeoutMilliseconds?: number; readonly maxObjectBytes?: number } = {}
  ) {
    const address = new URL(url);
    if (
      address.protocol !== "http:" ||
      !["127.0.0.1", "localhost", "[::1]"].includes(address.hostname)
    )
      throw new Error("本地提供方只允许回环地址");
    super(url, token, { ...options, createAbortController: transferableAbortController });
  }
  watch(prefix: string, changed: () => void): () => void {
    const socket = new WebSocket(this.url.replace(/^http/, "ws"), { headers: this.headers });
    socket.on("message", bytes => {
      try {
        const value: unknown = JSON.parse(bytes.toString());
        if (
          value &&
          typeof value === "object" &&
          typeof Reflect.get(value, "name") === "string" &&
          String(Reflect.get(value, "name")).startsWith(prefix)
        )
          changed();
      } catch {
        socket.close();
      }
    });
    socket.on("error", () => socket.close());
    return () => socket.terminate();
  }
}
