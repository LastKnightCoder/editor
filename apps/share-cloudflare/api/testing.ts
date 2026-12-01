import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import type { Env } from "./platform";
import { handle } from "./router";

/**
 * D1 按位置绑定 `?NNN`，node:sqlite 却把它当命名参数、拒绝位置绑定；
 * 这里按 SQLite 的编号规则（裸 `?` 取已用最大编号 + 1）展开成裸 `?` 与对应参数。
 */
function positional(sql: string, args: unknown[]) {
  let highest = 0;
  const expanded: unknown[] = [];
  const text = sql.replace(/\?(\d+)?/g, (_, digits?: string) => {
    const index = digits ? Number(digits) : highest + 1;
    highest = Math.max(highest, index);
    expanded.push(args[index - 1]);
    return "?";
  });
  return { text, values: expanded as never[] };
}

/** 用 node:sqlite 跑真实迁移伪造 D1：batch 为单个事务，任一语句抛错整体回滚。 */
export function fakeD1(sqlite: DatabaseSync) {
  class Statement {
    constructor(
      readonly sql: string,
      readonly args: unknown[] = []
    ) {}
    bind(...args: unknown[]) {
      return new Statement(this.sql, args);
    }
    private prepared() {
      const { text, values } = positional(this.sql, this.args);
      return { statement: sqlite.prepare(text), values };
    }
    async first(column?: string) {
      const { statement, values } = this.prepared();
      const row = (statement.get(...values) ?? null) as Record<string, unknown> | null;
      return column ? (row?.[column] ?? null) : row;
    }
    async all() {
      const { statement, values } = this.prepared();
      return { results: statement.all(...values), success: true };
    }
    async run() {
      return this.execute();
    }
    execute() {
      const { statement, values } = this.prepared();
      const result = statement.run(...values);
      return { success: true, meta: { changes: Number(result.changes) } };
    }
  }
  return {
    prepare: (sql: string) => new Statement(sql),
    batch: async (statements: Statement[]) => {
      sqlite.exec("BEGIN");
      try {
        const results = statements.map(statement => statement.execute());
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

/** 内存版 R2：只实现本服务用到的 put/get/delete/list。 */
export function memoryR2() {
  const objects = new Map<string, { bytes: Uint8Array; contentType?: string }>();
  const view = (bytes: Uint8Array) => ({
    size: bytes.byteLength,
    arrayBuffer: async () => bytes.slice().buffer,
    text: async () => new TextDecoder().decode(bytes),
    get body() {
      return new Blob([bytes.slice()]).stream();
    },
  });
  return {
    objects,
    put: async (
      key: string,
      value: Uint8Array | ArrayBuffer,
      options?: { httpMetadata?: { contentType?: string } }
    ) => {
      objects.set(key, {
        bytes: new Uint8Array(value instanceof ArrayBuffer ? value : value.slice()),
        contentType: options?.httpMetadata?.contentType,
      });
    },
    get: async (key: string) => {
      const value = objects.get(key);
      return value ? view(value.bytes) : null;
    },
    delete: async (keys: string | string[]) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key);
    },
    list: async ({ prefix = "" }: { prefix?: string } = {}) => ({
      objects: [...objects.keys()].filter(key => key.startsWith(prefix)).map(key => ({ key })),
      truncated: false,
    }),
  };
}

const migrations = (root: URL) =>
  readdirSync(root)
    .filter(name => name.endsWith(".sql"))
    .sort()
    .map(name => readFileSync(new URL(name, root), "utf8"));

export function testEnvironment() {
  const sqlite = new DatabaseSync(":memory:");
  for (const sql of migrations(new URL("../infra/migrations/", import.meta.url))) sqlite.exec(sql);
  const center = new DatabaseSync(":memory:");
  center.exec(`CREATE TABLE plugins (id TEXT PRIMARY KEY, disabled_at TEXT);
    CREATE TABLE releases (id TEXT PRIMARY KEY, plugin_id TEXT, version TEXT, object_key TEXT, sha256 TEXT, state TEXT, revoked_at TEXT)`);
  const objects = memoryR2();
  const centerReleases = memoryR2();
  const env = {
    DB: fakeD1(sqlite),
    OBJECTS: objects,
    CENTER_DB: fakeD1(center),
    CENTER_RELEASES: centerReleases,
    ASSETS: {
      fetch: async () =>
        new Response("<!doctype html>", { headers: { "Content-Type": "text/html" } }),
    },
    PUBLIC_ORIGIN: "https://share.test",
  } as unknown as Env;
  return { env, sqlite, center, objects, centerReleases };
}

export const sha256 = (value: string | Uint8Array) =>
  createHash("sha256").update(value).digest("hex");

export type TestEnvironment = ReturnType<typeof testEnvironment>;

/** 设备视角的 HTTP 客户端：所有调用都走真实路由。 */
export function client(env: Env, credential?: { deviceId: string; secret: string }) {
  return async (
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {}
  ) => {
    const init: RequestInit & { duplex?: string } = {
      method,
      headers: {
        ...(credential
          ? { Authorization: `Bearer ${credential.deviceId}:${credential.secret}` }
          : {}),
        ...(body instanceof Uint8Array
          ? {}
          : body === undefined
            ? {}
            : { "Content-Type": "application/json" }),
        ...headers,
      },
      body: (body instanceof Uint8Array
        ? body
        : body === undefined
          ? undefined
          : JSON.stringify(body)) as BodyInit | undefined,
    };
    const response = await handle(new Request(`https://share.test${path}`, init), env);
    const text = await response.text();
    const parsed =
      text && response.headers.get("Content-Type")?.includes("json") ? JSON.parse(text) : null;
    return {
      status: response.status,
      headers: response.headers,
      data: parsed?.data,
      error: parsed?.error,
      text,
    };
  };
}

export async function registerDevice(env: Env, name = "测试设备") {
  const response = await client(env)("POST", "/api/v1/devices", { name });
  const credential = response.data as { deviceId: string; secret: string };
  return { ...credential, call: client(env, credential) };
}
export type TestDevice = Awaited<ReturnType<typeof registerDevice>>;

export const PNG = (seed: number, size = 64) => {
  const bytes = new Uint8Array(size);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  for (let index = 8; index < size; index++) bytes[index] = (seed * 31 + index) % 256;
  return bytes;
};

let counter = 0;
export const operationId = () => `op-${Date.now()}-${++counter}`;

export interface PublishInput {
  space: string;
  source: { kind: "article"; sourceId: string; entityId: string };
  shareId?: string | null;
  baseRevision?: number | null;
  title?: string;
  images?: Uint8Array[];
  text?: string;
}

/** 构造快照与图片声明，返回准备请求体与需上传的字节。 */
export function buildPublish(input: PublishInput) {
  const images = input.images ?? [];
  const imageShas = images.map(image => sha256(image));
  const snapshot = JSON.stringify({
    version: 1,
    contentType: "article",
    title: input.title ?? "测试文章",
    content: [
      { type: "paragraph", children: [{ text: input.text ?? "正文" }] },
      ...imageShas.map(sha => ({
        type: "image",
        url: `tau-share-resource://${sha}`,
        children: [{ text: "" }],
      })),
    ],
    plugins: [],
    contentStyles: [],
    omitted: [],
    createdAt: 1,
  });
  const snapshotBytes = new TextEncoder().encode(snapshot);
  const objects = new Map<string, { bytes: Uint8Array; type: string }>([
    [sha256(snapshotBytes), { bytes: snapshotBytes, type: "application/json" }],
  ]);
  images.forEach((image, index) =>
    objects.set(imageShas[index], { bytes: image, type: "image/png" })
  );
  return {
    body: {
      operationId: operationId(),
      shareId: input.shareId ?? null,
      baseRevision: input.baseRevision ?? null,
      source: input.source,
      contentType: "article",
      title: input.title ?? "测试文章",
      snapshot: { sha256: sha256(snapshotBytes), size: snapshotBytes.byteLength },
      resources: images.map((image, index) => ({
        sha256: imageShas[index],
        size: image.byteLength,
        mediaType: "image/png",
      })),
      plugins: [],
    },
    objects,
  };
}

/** 准备 → 上传缺失对象 → 提交的完整发布。 */
export async function publish(device: TestDevice, input: PublishInput) {
  const plan = buildPublish(input);
  const prepared = await device.call("POST", `/api/v1/spaces/${input.space}/publishes`, plan.body);
  if (prepared.status !== 201) return { prepared, plan };
  for (const sha of prepared.data.missing as string[]) {
    const object = plan.objects.get(sha)!;
    const uploaded = await device.call(
      "PUT",
      `/api/v1/publishes/${prepared.data.publishId}/objects/${sha}`,
      object.bytes,
      {
        "Content-Type": object.type,
      }
    );
    if (uploaded.status !== 200) throw new Error(`上传失败：${uploaded.text}`);
  }
  const committed = await device.call(
    "POST",
    `/api/v1/publishes/${prepared.data.publishId}/commit`
  );
  return { prepared, committed, plan };
}

export async function claim(device: TestDevice, sourceId: string) {
  const response = await device.call("POST", "/api/v1/spaces/claim", { sourceId });
  return response.data.spaceId as string;
}
