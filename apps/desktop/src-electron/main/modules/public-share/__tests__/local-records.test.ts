// @vitest-environment node
import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import schema from "@tau/db-schema/schema/main.sql?raw";
import type { ShareSummary } from "@tau/share-cloudflare/contracts";
import { ContentIdentityTable } from "../../tables/content-identity";
import { PublicShareApi } from "../api";
import { PublicShareService, type PublicShareServiceDeps } from "../service";
import { PublicShareStore, type SecretCipher } from "../store";
import { must } from "../../../test-support";

vi.mock("electron");

const ORIGIN = "https://share.test";
const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach(cleanup => cleanup()));

function library() {
  const db = new Database(":memory:");
  db.exec(schema);
  ContentIdentityTable.establishBaseline(db);
  cleanups.push(() => db.close());
  return db;
}

const cipher: SecretCipher = {
  encrypt: value => Buffer.from([...Buffer.from(value)].map(byte => byte ^ 0x5a)),
  decrypt: value => Buffer.from([...value].map(byte => byte ^ 0x5a)).toString(),
};

const usage = {
  quotaBytes: 10_000_000,
  usedBytes: 1200,
  reservedBytes: 0,
  reclaimingBytes: 0,
  breakdown: { snapshots: 200, images: 1000, customPlugins: 0 },
  overQuota: false,
};

/** 服务端替身：A 库来源首次认领建空间 S1，其他来源已有空间但本机未授权。 */
function server(ownedSource: () => string) {
  const calls: string[] = [];
  const share: () => ShareSummary = () => ({
    shareId: "k7Qm2vXa",
    url: `${ORIGIN}/k7Qm2vXa`,
    contentType: "card",
    title: "费曼学习法实践记录",
    source: { kind: "card", sourceId: ownedSource(), entityId: "entity-1" },
    revision: 1,
    authorState: "active",
    moderation: { state: "allowed", reason: null, at: null },
    reclaiming: false,
    createdAt: 1,
    publishedAt: 1,
    publishedByDevice: { deviceId: "device-1", name: "MacBook" },
    exclusiveBytes: 1200,
    sharedResourceCount: 0,
  });
  const json = (data: unknown, status = 200) => Response.json({ data }, { status });
  const fail = (status: number, code: string, details?: unknown) =>
    Response.json({ error: { code, message: code, details } }, { status });
  const fetch = vi.fn(async (input: string, init?: RequestInit) => {
    const route = `${init?.method ?? "GET"} ${input.slice(ORIGIN.length + "/api/v1".length)}`;
    calls.push(route);
    if (route === "POST /devices")
      return json(
        { deviceId: "8f14e45f-ceea-467a-9575-6f2a1f3b0c11", secret: "s".repeat(32) },
        201
      );
    if (route === "POST /spaces/claim") {
      const { sourceId } = JSON.parse(String(init?.body));
      return sourceId === ownedSource()
        ? json({ spaceId: "S1", created: true }, 201)
        : fail(409, "SPACE_REQUIRES_PAIRING", { spaceId: "S2" });
    }
    if (route.startsWith("GET /spaces/lookup?sourceId=")) {
      const sourceId = decodeURIComponent(route.slice("GET /spaces/lookup?sourceId=".length));
      return sourceId === ownedSource()
        ? json({ spaceId: "S1", granted: true })
        : json({ spaceId: "S2", granted: false });
    }
    if (route === "GET /spaces/S1")
      return json({ spaceId: "S1", sourceIds: [ownedSource()], state: "active", usage });
    if (route === "GET /spaces/S1/shares")
      return json({ shares: [share()], usage, nextCursor: null });
    return fail(404, "NOT_FOUND");
  });
  return { fetch, calls };
}

function service(
  root: string,
  fetch: (input: string, init?: RequestInit) => Promise<Response>,
  overrides: Partial<PublicShareServiceDeps> = {}
) {
  return new PublicShareService({
    store: new PublicShareStore(root, ORIGIN, () => cipher),
    api: new PublicShareApi(ORIGIN, fetch),
    deviceName: () => "MacBook",
    loadEntity: () => null,
    saveContent: async () => undefined,
    snapshotContext: async () => {
      throw new Error("本用例不生成快照");
    },
    changed: () => undefined,
    ...overrides,
  });
}

describe("公开分享的本机记录", () => {
  it("等待保存完成后重新读取标题并冻结快照", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "public-share-"));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const db = library();
    db.prepare(
      "INSERT INTO articles(id,title,create_time,update_time) VALUES (1,'原题',1,1)"
    ).run();
    const sourceId = must(ContentIdentityTable.library(db), "资料库来源不存在").sourceId;
    const remote = server(() => sourceId);
    let title = "原题";
    const shares = service(root, remote.fetch, {
      loadEntity: () => ({
        kind: "article",
        id: 1,
        contentId: 7,
        title,
        contentType: "article",
        content: [],
        updatedAt: 1,
      }),
      saveContent: async () => {
        await Promise.resolve();
        title = "最后输入的新标题";
      },
      snapshotContext: async (_library, entity) => ({ content: entity.content, plugins: [] }),
    });
    const review = await shares.review(
      { db, name: "读书与研究" },
      { kind: "article", id: 1 },
      null
    );
    expect(review.title).toBe("最后输入的新标题");
  });

  it("保存失败时终止分享检查，不使用数据库中的旧内容继续发布", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "public-share-"));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const db = library();
    db.prepare(
      "INSERT INTO articles(id,title,create_time,update_time) VALUES (1,'原题',1,1)"
    ).run();
    const remote = server(
      () => must(ContentIdentityTable.library(db), "资料库来源不存在").sourceId
    );
    const shares = service(root, remote.fetch, {
      loadEntity: () => ({
        kind: "article",
        id: 1,
        contentId: 7,
        title: "原题",
        contentType: "article",
        content: [],
        updatedAt: 1,
      }),
      saveContent: async () => {
        throw new Error("保存失败");
      },
      snapshotContext: async (_library, entity) => ({ content: entity.content, plugins: [] }),
    });
    await expect(
      shares.review({ db, name: "读书与研究" }, { kind: "article", id: 1 }, null)
    ).rejects.toThrow("保存失败");
  });

  it("主库被下载替换为另一来源后，设备凭据与原来源的空间授权仍在，原分享照常可管理", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "public-share-"));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const original = library();
    const originalSource = ContentIdentityTable.library(original)!.sourceId;
    const remote = server(() => originalSource);

    const before = service(root, remote.fetch);
    expect(await before.link({ db: original, name: "读书与研究" })).toMatchObject({
      status: "linked",
      spaceId: "S1",
    });
    expect((await before.overview({ db: original, name: "读书与研究" })).shares).toHaveLength(1);

    // 下载覆盖：同名库换成另一台设备建的库（来源 UUID 不同），应用重启后重新读取本机记录。
    const replaced = library();
    const after = service(root, remote.fetch);
    const overview = await after.overview({ db: replaced, name: "读书与研究" });
    expect(overview.state).toBe("needs-pairing");
    expect(overview.otherSources).toEqual([
      expect.objectContaining({ sourceId: originalSource, spaceId: "S1", shareCount: 1 }),
    ]);
    // 同名不同来源不自动接管：需要已授权设备确认。
    expect(await after.link({ db: replaced, name: "读书与研究" })).toEqual({
      status: "needs-pairing",
    });

    const kept = await after.overview({ db: replaced, name: "读书与研究" }, originalSource);
    expect(kept.state).toBe("ready");
    expect(kept.shares).toEqual([expect.objectContaining({ shareId: "k7Qm2vXa", local: null })]);

    // 设备只注册过一次，覆盖后沿用同一凭据。
    expect(remote.calls.filter(call => call === "POST /devices")).toHaveLength(1);
    const store = new PublicShareStore(root, ORIGIN, () => cipher);
    expect(await store.device()).toMatchObject({
      deviceId: "8f14e45f-ceea-467a-9575-6f2a1f3b0c11",
      secret: "s".repeat(32),
    });
    expect((await store.source(originalSource))?.spaceId).toBe("S1");
  });

  it("授权被撤销（403 GRANT_REVOKED）时提示已移除并保留空间；空间不存在（404）时清除记录回到未分享", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "public-share-"));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const db = library();
    const sourceId = ContentIdentityTable.library(db)!.sourceId;
    const remote = server(() => sourceId);
    let spaceRoute: "ok" | "revoked" | "gone" = "ok";
    const fetch = vi.fn(async (input: string, init?: RequestInit) => {
      const route = `${init?.method ?? "GET"} ${input.slice(ORIGIN.length + "/api/v1".length)}`;
      if (spaceRoute === "revoked" && route.startsWith("GET /spaces/S1"))
        return Response.json(
          { error: { code: "GRANT_REVOKED", message: "revoked" } },
          { status: 403 }
        );
      if (spaceRoute === "gone") {
        if (route.startsWith("GET /spaces/lookup"))
          return Response.json({ data: { spaceId: null, granted: false } });
        if (route.startsWith("GET /spaces/S1"))
          return Response.json({ error: { code: "NOT_FOUND", message: "gone" } }, { status: 404 });
      }
      return remote.fetch(input, init);
    });
    const share = service(root, fetch);
    const lib = { db, name: "读书与研究" };
    await share.link(lib);
    expect((await share.overview(lib)).state).toBe("ready");

    // lookup 仍报已授权（撤销发生在两次请求之间），空间接口返回 GRANT_REVOKED。
    spaceRoute = "revoked";
    const revoked = await share.overview(lib);
    expect(revoked).toMatchObject({ state: "revoked", spaceId: "S1" });

    spaceRoute = "gone";
    const gone = await share.overview(lib);
    expect(gone).toMatchObject({ state: "unlinked", spaceId: null, shares: [] });
    expect(await share.contentStatus(lib, { kind: "card", id: 1 }, null)).toEqual({
      share: null,
      modified: false,
    });
  });
});
