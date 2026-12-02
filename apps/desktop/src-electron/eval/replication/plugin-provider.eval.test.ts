import { afterEach, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { build } from "esbuild";
import { PluginHost, createMemoryStorage } from "@tau/plugins/host";
import { RendererSyncRegistry } from "@tau/plugins/provider-host";
import type { SyncProvider, RemoteFileInfo } from "@tau/plugins/sync";
import {
  AutomaticReplicaSync,
  bytesHash,
  libraryObjectRoot,
} from "@tau/database-replication/transport";
import { PluginReplicaProvider } from "../../main/modules/database-replication/plugin-provider";
import { readReplicaCheckpoint } from "@tau/database-replication/checkpoint-transfer";
import { peer, visible, namespace } from "./fixture";
import type { ReplicaStore } from "@tau/database-replication/store";

vi.mock("electron", () => ({ app: { getVersion: () => "0.68.1" } }));
import { PluginSyncSessions } from "../../main/services/plugin-sync";

const root = libraryObjectRoot(namespace.source, namespace.epoch);
const hosts: PluginHost[] = [],
  providers: PluginReplicaProvider[] = [],
  syncs: AutomaticReplicaSync[] = [],
  stores: ReplicaStore[] = [],
  servers: Server[] = [],
  directories: string[] = [];
afterEach(async () => {
  for (const sync of syncs.splice(0)) await sync.stop();
  for (const provider of providers.splice(0)) await provider.close();
  for (const host of hosts.splice(0)) await host.dispose();
  for (const store of stores.splice(0)) if (store.driver.db.open) store.close();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close(error => (error ? reject(error) : resolve()))
    );
  }
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

class ObjectStorage implements SyncProvider {
  readonly objects = new Map<string, Uint8Array>();
  outcome: "normal" | "missing" | "unknown" = "normal";
  listing: RemoteFileInfo[] | undefined;
  uploadFile(): Promise<boolean> {
    throw new Error("复制不能覆盖远端对象");
  }
  async createFileIfAbsent(name: string, bytes: Uint8Array): Promise<boolean> {
    if (this.outcome === "missing" || this.objects.has(name)) return false;
    this.objects.set(name, new Uint8Array(bytes));
    if (this.outcome === "unknown") throw new Error("确认丢失");
    return true;
  }
  async downloadFile(name: string): Promise<Uint8Array> {
    const bytes = this.objects.get(name);
    if (!bytes) throw new Error("对象缺失");
    return new Uint8Array(bytes);
  }
  async fileExists(name: string): Promise<boolean> {
    return this.objects.has(name);
  }
  async listFiles(prefix = ""): Promise<RemoteFileInfo[]> {
    return (
      this.listing ??
      [...this.objects]
        .filter(([name]) => name.startsWith(prefix))
        .map(([path, bytes]) => ({
          path,
          name: path.split("/").at(-1) ?? path,
          size: bytes.byteLength,
        }))
    );
  }
}

async function plugin(storage: SyncProvider, owner = 10) {
  const registry = new RendererSyncRegistry();
  const host = new PluginHost({
    workspaceId: "replica-test",
    storage: createMemoryStorage(),
    sync: registry,
  });
  hosts.push(host);
  host.registerTrusted({
    id: "test.replica-storage",
    name: "replica-storage",
    version: "1.0.0",
    apiVersion: 1,
    create: () => ({
      activate(context) {
        context.sync.register({
          id: context.pluginId,
          name: "replica-storage",
          create: () => storage,
        });
      },
    }),
  });
  await host.enable("test.replica-storage");
  const sessions = new PluginSyncSessions(
    async id => {
      if (id !== "test.replica-storage") throw new Error("插件未安装");
    },
    (_owner, request) => registry.execute(request)
  );
  const provider = await sessions.openReplica(owner, "test.replica-storage", {}, namespace);
  providers.push(provider);
  return { provider, sessions, host };
}

it("真实插件会话并发发布不同内容时拒绝覆盖，重复和丢确认可回读确认", async () => {
  const storage = new ObjectStorage(),
    { provider } = await plugin(storage);
  const name = `${root}data/object.bin`;
  const choices = [new Uint8Array([0, 255]), new Uint8Array([7, 8])];
  const results = await Promise.allSettled(
    choices.map(bytes => provider.putImmutable(name, bytes))
  );
  const winner = results.findIndex(result => result.status === "fulfilled");
  const loser = results.findIndex(result => result.status === "rejected");
  expect(winner).toBeGreaterThanOrEqual(0);
  expect(loser).toBeGreaterThanOrEqual(0);
  expect(await provider.get(name)).toEqual(choices[winner]);
  await provider.putImmutable(name, choices[winner]);
  expect(await provider.get(name)).toEqual(choices[winner]);
  storage.outcome = "unknown";
  await provider.putImmutable(`${root}data/unknown.bin`, choices[loser]);
  expect(await provider.get(`${root}data/unknown.bin`)).toEqual(choices[loser]);
  storage.outcome = "missing";
  await expect(provider.putImmutable(`${root}data/failed.bin`, choices[0])).rejects.toThrow(
    "未能确认"
  );
  expect(await provider.get(`${root}data/failed.bin`)).toBeUndefined();
});

it("按完整对象路径补拉，排序与续读不混淆不同目录的同名文件", async () => {
  const storage = new ObjectStorage(),
    { provider } = await plugin(storage);
  for (const [name, value] of [
    ["z/item.bin", 7],
    ["a/item.bin", 9],
    ["a/other.bin", 2],
  ] as const)
    await provider.putImmutable(`${root}data/${name}`, new Uint8Array([value]));
  const names = (await provider.list(`${root}data/`)).names;
  expect(new Set(names.map(name => name.slice(`${root}data/`.length)))).toEqual(
    new Set(["z/item.bin", "a/item.bin", "a/other.bin"])
  );
  const after = names[0];
  expect((await provider.list(`${root}data/`, after)).names).toEqual(names.slice(1));
  expect(await provider.get(`${root}data/a/item.bin`)).toEqual(new Uint8Array([9]));
  expect(await provider.get(`${root}data/z/item.bin`)).toEqual(new Uint8Array([7]));
});

it("远端重复路径、穿越路径和跨资料库列表不能作为成功补拉", async () => {
  const storage = new ObjectStorage(),
    { provider } = await plugin(storage);
  const entry = (path: string): RemoteFileInfo => ({ path, name: "item.bin", size: 1 });
  for (const listing of [
    [entry(`${root}data/../secret`)],
    [entry(`${root}data/%2e%2e/secret`)],
    [entry(`${root}schema/file.bin`)],
    [entry("tau-replica-v1/another/data/item.bin")],
    [entry(`${root}data/item.bin`), entry(`${root}data/item.bin`)],
  ]) {
    storage.listing = listing;
    await expect(provider.list(`${root}data/`)).rejects.toThrow();
  }
  await expect(provider.get(`${root}../secret`)).rejects.toThrow("范围");
  await expect(provider.putImmutable(`${root}data//file.bin`, new Uint8Array([1]))).rejects.toThrow(
    "范围"
  );
  expect(storage.objects.size).toBe(0);
});

it("窗口释放或关闭会话后不再返回用户字节，插件修改保护随后释放", async () => {
  const storage = new ObjectStorage(),
    { provider, sessions } = await plugin(storage);
  const name = `${root}data/item.bin`;
  await provider.putImmutable(name, new Uint8Array([1]));
  await expect(sessions.protect("test.replica-storage", async () => true)).rejects.toThrow(
    "同步任务"
  );
  sessions.releaseOwner(10);
  await expect(provider.get(name)).rejects.toThrow("结束");
  await provider.close();
  expect(await sessions.protect("test.replica-storage", async () => true)).toBe(true);
  await expect(provider.list(root)).rejects.toMatchObject({ name: "AbortError" });
});

it("窗口在下载期间失效时拒绝迟到结果，不能把旧会话字节交给后续页面", async () => {
  const storage = new ObjectStorage();
  const ready = Promise.withResolvers<void>(),
    finish = Promise.withResolvers<void>();
  const name = `${root}data/in-flight.bin`;
  storage.objects.set(name, new Uint8Array([9, 8]));
  const read = storage.downloadFile.bind(storage);
  storage.downloadFile = async name => {
    ready.resolve();
    await finish.promise;
    return read(name);
  };
  const { provider, sessions } = await plugin(storage);
  const pending = provider.get(name);
  const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
  await ready.promise;
  sessions.releaseOwner(10);
  finish.resolve();
  await rejected;
  expect(storage.objects.get(name)).toEqual(new Uint8Array([9, 8]));
});

it("对象预算同时限制发布与读取，零字节仍是有效对象", async () => {
  const storage = new ObjectStorage();
  const provider = new PluginReplicaProvider(
    root,
    async (method, args) => {
      const name = args[0];
      if (typeof name !== "string") throw new Error("name required");
      if (method === "fileExists") return storage.fileExists(name);
      if (method === "downloadFile") return storage.downloadFile(name);
      if (method === "createFileIfAbsent" && args[1] instanceof Uint8Array)
        return storage.createFileIfAbsent(name, args[1]);
      return storage.listFiles(name);
    },
    () => Promise.resolve(),
    2
  );
  providers.push(provider);
  await provider.putImmutable(`${root}data/empty.bin`, new Uint8Array());
  expect((await provider.get(`${root}data/empty.bin`))?.byteLength).toBe(0);
  await expect(provider.putImmutable(`${root}data/large.bin`, new Uint8Array(3))).rejects.toThrow(
    "预算"
  );
  storage.objects.set(`${root}data/large.bin`, new Uint8Array(3));
  await expect(provider.get(`${root}data/large.bin`)).rejects.toThrow("预算");
});

async function s3Server() {
  const directory = mkdtempSync(join(tmpdir(), "tau-replica-plugin-"));
  directories.push(directory);
  const compiled = join(directory, "s3.cjs");
  await build({
    entryPoints: [
      fileURLToPath(new URL("../../../../../plugins/tau-plugin-s3/src/sync.ts", import.meta.url)),
    ],
    outfile: compiled,
    bundle: true,
    platform: "node",
    format: "cjs",
    logLevel: "silent",
  });
  const module: unknown = createRequire(import.meta.url)(compiled);
  if (
    !module ||
    typeof module !== "object" ||
    !("createS3SyncProvider" in module) ||
    typeof module.createS3SyncProvider !== "function"
  )
    throw new Error("官方 S3 提供方入口缺失");
  const createS3 = module.createS3SyncProvider;
  const state = {
    denied: false,
    dropNextPut: false,
    dropNextRead: false,
    objects: new Map<string, Uint8Array>(),
  };
  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const key = decodeURIComponent(url.pathname.replace(/^\/bucket\//, ""));
      const fail = (status: number, code: string) => {
        res.writeHead(status, { "Content-Type": "application/xml" });
        res.end(`<Error><Code>${code}</Code></Error>`);
      };
      if (state.denied || !req.headers.authorization) return fail(403, "AccessDenied");
      if (req.method === "GET" && state.dropNextRead) {
        state.dropNextRead = false;
        req.socket.destroy();
        return;
      }
      if (req.method === "GET" && url.searchParams.has("list-type")) {
        const prefix = url.searchParams.get("prefix") ?? "",
          after = url.searchParams.get("continuation-token");
        const names = [...state.objects.keys()]
          .filter(name => name.startsWith(prefix) && (!after || name > after))
          .sort();
        const selected = names.slice(0, 2),
          more = names.length > selected.length;
        res.writeHead(200, { "Content-Type": "application/xml" });
        res.end(
          `<ListBucketResult><IsTruncated>${more}</IsTruncated>${more ? `<NextContinuationToken>${selected.at(-1)}</NextContinuationToken>` : ""}${selected.map(name => `<Contents><Key>${name}</Key><Size>${state.objects.get(name)?.byteLength}</Size></Contents>`).join("")}</ListBucketResult>`
        );
        return;
      }
      if (req.method === "PUT") {
        const chunks: Uint8Array[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        if (req.headers["if-none-match"] !== "*") return fail(400, "MissingCondition");
        if (state.objects.has(key)) return fail(412, "PreconditionFailed");
        state.objects.set(key, Buffer.concat(chunks));
        if (state.dropNextPut) {
          state.dropNextPut = false;
          state.dropNextRead = true;
          req.socket.destroy();
          return;
        }
        res.end();
        return;
      }
      const bytes = state.objects.get(key);
      if (!bytes) return fail(404, "NoSuchKey");
      res.setHeader("Content-Length", bytes.byteLength);
      res.end(req.method === "HEAD" ? undefined : bytes);
    })().catch(error =>
      res.destroy(error instanceof Error ? error : new Error("test transport failed"))
    );
  });
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("test server unavailable");
  return {
    state,
    create: (): SyncProvider => {
      const provider: unknown = createS3(
        {
          endpoint: `http://127.0.0.1:${address.port}`,
          bucket: "bucket",
          region: "test-region",
          accessKeyId: "test-only",
          secretAccessKey: "test-only",
          urlStyle: "path",
          pathPrefix: "sync",
        },
        globalThis.fetch
      );
      if (
        !provider ||
        typeof provider !== "object" ||
        ["uploadFile", "downloadFile", "fileExists", "listFiles", "createFileIfAbsent"].some(
          method => typeof Reflect.get(provider, method) !== "function"
        )
      )
        throw new Error("官方 S3 提供方契约不完整");
      return provider as SyncProvider;
    },
  };
}

it("官方 S3 插件经真实宿主会话和 HTTP 完成双端增量、离线恢复与晚加入", async () => {
  const { state, create } = await s3Server();
  const left = await peer();
  stores.push(left);
  const right = await peer(left.checkpoint());
  stores.push(right);
  const first = await plugin(create(), 10),
    second = await plugin(create(), 20);
  const send = new AutomaticReplicaSync(left, first.provider, 1, 60_000);
  const receive = new AutomaticReplicaSync(right, second.provider, 1, 60_000);
  syncs.push(send, receive);
  const pending = left.frames().map(bytesHash),
    before = visible(left);
  state.dropNextPut = true;
  // 确认与后续回读均可能断连；下一轮仍须沿原身份和队列安全重试。
  await expect(send.start()).rejects.toThrow();
  expect(state.dropNextPut).toBe(false);
  expect(state.dropNextRead).toBe(false);
  expect(left.frames().map(bytesHash)).toEqual(pending);
  expect(visible(left)).toEqual(before);
  await send.flush();
  await receive.start();
  const original = new Map([...state.objects].map(([name, bytes]) => [name, bytesHash(bytes)]));
  await receive.stop();
  right.write(db => db.prepare("INSERT INTO folders(title)VALUES('离线手机分组')").run());
  left.write(db => db.prepare("INSERT INTO notes(title,body)VALUES('在线电脑','原位接收')").run());
  await send.flush();
  await receive.start();
  await send.flush();
  expect(visible(left)).toEqual(visible(right));
  state.denied = true;
  left.write(db => db.prepare("INSERT INTO folders(title)VALUES('网络失败期间待发')").run());
  const retained = left.frames().map(bytesHash);
  await expect(send.flush()).rejects.toThrow();
  expect(left.frames().map(bytesHash)).toEqual(retained);
  state.denied = false;
  await send.flush();
  await receive.flush();
  await send.flush();
  expect(visible(left)).toEqual(visible(right));
  const late = await peer(await readReplicaCheckpoint(first.provider, send.dataRoot, left.profile));
  stores.push(late);
  const third = await plugin(create(), 30);
  const join = new AutomaticReplicaSync(late, third.provider, 1, 60_000);
  syncs.push(join);
  await join.start();
  expect(visible(late)).toEqual(visible(left));
  for (const [name, hash] of original)
    expect(bytesHash(state.objects.get(name) ?? new Uint8Array())).toBe(hash);
  for (const store of stores) {
    expect(store.driver.db.pragma("foreign_key_check")).toEqual([]);
    expect(store.driver.db.pragma("integrity_check", { simple: true })).toBe("ok");
  }
});
