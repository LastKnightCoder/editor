import { afterEach, describe, expect, it, vi } from "vitest";
import { SHARE_LIMITS } from "../contracts";
import { adminApi } from "./admin";
import { reclaimObjects } from "./reclaim";
import {
  PNG,
  buildPublish,
  claim,
  publish,
  registerDevice,
  sha256,
  testEnvironment,
  type TestDevice,
} from "./testing";

const actor = { githubId: "1", login: "admin" };
const source = (sourceId: string, entityId: string) => ({
  kind: "article" as const,
  sourceId,
  entityId,
});

afterEach(() => vi.useRealTimers());

async function pairInto(owner: TestDevice, joiner: TestDevice, sourceId: string, space: string) {
  const pairing = await joiner.call("POST", "/api/v1/pairings", { sourceId });
  await owner.call("POST", `/api/v1/spaces/${space}/pairings/${pairing.data.pairingId}/approve`, {
    code: pairing.data.code,
  });
}

describe("运营处置与作者状态互不覆盖", () => {
  it("停用后作者更新不能解除；恢复许可不会复活作者已取消的分享", async () => {
    const { env } = testEnvironment();
    const admin = adminApi(env);
    const device = await registerDevice(env);
    const space = await claim(device, "library-1");
    const kept = await publish(device, { space, source: source("library-1", "a") });
    const keptId = kept.committed!.data.shareId;
    await admin.disableShare(actor, { shareId: keptId, reason: "侵权", keepReviewMaterial: true });
    expect((await device.call("GET", `/api/v1/public/shares/${keptId}`)).status).toBe(451);
    const update = await publish(device, {
      space,
      source: source("library-1", "a"),
      shareId: keptId,
      baseRevision: 1,
      text: "改",
    });
    expect(update.prepared.error.code).toBe("SHARE_DISABLED");
    expect((await device.call("GET", `/api/v1/public/shares/${keptId}`)).status).toBe(451);
    expect((await admin.getShare(actor, keptId))!.preview).toEqual([
      { kind: "text", text: "正文" },
    ]);

    const gone = await publish(device, { space, source: source("library-1", "b") });
    const goneId = gone.committed!.data.shareId;
    await device.call("POST", `/api/v1/spaces/${space}/shares/${goneId}/cancel`, {
      observedRevision: 1,
    });
    await admin.disableShare(actor, { shareId: goneId, reason: "举报", keepReviewMaterial: false });
    const restored = await admin.restoreShare(actor, { shareId: goneId, reason: "误判" });
    expect(restored).toMatchObject({
      authorState: "cancelled",
      moderation: "allowed",
      publiclyVisible: false,
    });
    expect((await device.call("GET", `/api/v1/public/shares/${goneId}`)).status).toBe(410);
    const audit = await admin.listAudit(actor, { target: goneId });
    expect(audit.rows.map(row => row.action).sort()).toEqual(["disable_share", "restore_share"]);
  });
});

describe("空间封禁", () => {
  it("封禁后不能准备发布；现有分享封禁期间不公开，解封后是否恢复取决于是否同时停用分享", async () => {
    const { env } = testEnvironment();
    const admin = adminApi(env);
    const device = await registerDevice(env);
    const read = (shareId: string) =>
      device.call("GET", `/api/v1/public/shares/${shareId}`).then(response => response.status);
    const spaces = [];
    for (const disableShares of [false, true]) {
      const sourceId = `library-${disableShares}`;
      const space = await claim(device, sourceId);
      const shared = await publish(device, { space, source: source(sourceId, "a") });
      const shareId = shared.committed!.data.shareId;
      await admin.banSpace(actor, {
        spaceId: space,
        reason: "违规",
        disableShares,
        restrictDevices: false,
      });
      const blocked = await device.call(
        "POST",
        `/api/v1/spaces/${space}/publishes`,
        buildPublish({ space, source: source(sourceId, "b") }).body
      );
      expect(blocked.error.code).toBe("SPACE_BANNED");
      expect((await device.call("GET", `/api/v1/spaces/${space}`)).data.usage.reservedBytes).toBe(
        0
      );
      expect(await read(shareId)).toBe(451);
      await admin.unbanSpace(actor, { spaceId: space, reason: "解除" });
      spaces.push({ disableShares, shareId });
    }
    expect(await read(spaces[0].shareId)).toBe(200);
    expect(await read(spaces[1].shareId)).toBe(451);
    expect((await admin.getShare(actor, spaces[1].shareId))!.moderation).toBe("disabled");
  });
});

describe("回收与新引用的竞态", () => {
  async function cancelledImage() {
    const environment = testEnvironment();
    const device = await registerDevice(environment.env);
    const space = await claim(device, "library-1");
    const image = PNG(9, 300);
    const first = await publish(device, {
      space,
      source: source("library-1", "a"),
      images: [image],
    });
    await device.call(
      "POST",
      `/api/v1/spaces/${space}/shares/${first.committed!.data.shareId}/cancel`,
      { observedRevision: 1 }
    );
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + SHARE_LIMITS.unreferencedGraceMs + 1000);
    return { ...environment, device, space, image };
  }
  const objectRow = (sqlite: ReturnType<typeof testEnvironment>["sqlite"], sha: string) =>
    sqlite.prepare("SELECT state, r2_key, generation FROM objects WHERE sha256=?").get(sha) as
      | { state: string; r2_key: string; generation: number }
      | undefined;

  it("回收认领后、删除完成前被新发布重新上传的同摘要对象不被误删", async () => {
    const { env, sqlite, objects, device, space, image } = await cancelledImage();
    const imageKey = objectRow(sqlite, sha256(image))!.r2_key;
    const originalDelete = objects.delete;
    let next: Awaited<ReturnType<typeof publish>> | null = null;
    // 回收任务已认领、正在删除 R2 时，新发布复用同一图片。
    objects.delete = async keys => {
      if (!next && String(keys) === imageKey) {
        next = await publish(device, { space, source: source("library-1", "b"), images: [image] });
      }
      return originalDelete(keys);
    };
    await reclaimObjects(env, Date.now());
    objects.delete = originalDelete;
    expect(next!.prepared.data.missing).toContain(sha256(image));
    expect(next!.committed!.status).toBe(200);
    const row = objectRow(sqlite, sha256(image))!;
    expect(row.state).toBe("stored");
    expect(objects.objects.has(row.r2_key)).toBe(true);
    const read = await device.call(
      "GET",
      `/api/v1/public/shares/${next!.committed!.data.shareId}/r/${sha256(image)}`
    );
    expect(read.status).toBe(200);
  });

  it("回收认领返回前被重新上传时，仍删除已认领的旧键并保留新文件", async () => {
    const { env, sqlite, objects, device, space, image } = await cancelledImage();
    const imageId = sqlite.prepare("SELECT id FROM objects WHERE sha256=?").get(sha256(image))?.id;
    const oldKey = objectRow(sqlite, sha256(image))?.r2_key;
    if (!imageId || !oldKey) throw new Error("待回收的图片不存在");
    const prepare = env.DB.prepare.bind(env.DB);
    let next: Awaited<ReturnType<typeof publish>> | undefined;
    vi.spyOn(env.DB, "prepare").mockImplementation(sql => {
      const statement = prepare(sql);
      if (sql.startsWith("UPDATE objects SET state='deleting'")) {
        const bind = statement.bind.bind(statement);
        vi.spyOn(statement, "bind").mockImplementation((...args) => {
          const bound = bind(...args);
          const run = bound.run.bind(bound);
          vi.spyOn(bound, "run").mockImplementation(async () => {
            const result = await run();
            if (result.meta.changes && args[1] === imageId && !next)
              next = await publish(device, {
                space,
                source: source("library-1", "b"),
                images: [image],
              });
            return result;
          });
          return bound;
        });
      }
      return statement;
    });
    await reclaimObjects(env, Date.now());
    expect(next?.committed?.status).toBe(200);
    expect(objects.objects.has(oldKey)).toBe(false);
    const read = await device.call(
      "GET",
      `/api/v1/public/shares/${next?.committed?.data.shareId}/r/${sha256(image)}`
    );
    expect(read.status).toBe(200);
    const rows = sqlite.prepare("SELECT r2_key FROM objects").all() as { r2_key: string }[];
    expect([...objects.objects.keys()].sort()).toEqual(rows.map(row => row.r2_key).sort());
  });

  it("新发布先持有待回收对象时，回收任务不能认领它", async () => {
    const { env, sqlite, device, space, image } = await cancelledImage();
    const plan = buildPublish({ space, source: source("library-1", "b"), images: [image] });
    const prepared = await device.call("POST", `/api/v1/spaces/${space}/publishes`, plan.body);
    expect(prepared.data.missing).not.toContain(sha256(image));
    await reclaimObjects(env, Date.now());
    expect(objectRow(sqlite, sha256(image))!.state).toBe("reclaiming");
    const snapshot = plan.objects.get(plan.body.snapshot.sha256)!;
    await device.call(
      "PUT",
      `/api/v1/publishes/${prepared.data.publishId}/objects/${plan.body.snapshot.sha256}`,
      snapshot.bytes,
      { "Content-Type": snapshot.type }
    );
    const commit = await device.call("POST", `/api/v1/publishes/${prepared.data.publishId}/commit`);
    expect(commit.status).toBe(200);
    expect(objectRow(sqlite, sha256(image))!.state).toBe("stored");
    expect(commit.data.usage.reclaimingBytes).toBe(0);
  });

  it("无人持有的对象宽限期后被删除，用量只结算一次", async () => {
    const { env, sqlite, objects, device, space, image } = await cancelledImage();
    const before = (await device.call("GET", `/api/v1/spaces/${space}`)).data.usage;
    expect(before.reclaimingBytes).toBeGreaterThanOrEqual(image.byteLength);
    const key = objectRow(sqlite, sha256(image))!.r2_key;
    await reclaimObjects(env, Date.now());
    await reclaimObjects(env, Date.now());
    expect(objectRow(sqlite, sha256(image))).toBeUndefined();
    expect(objects.objects.has(key)).toBe(false);
    const after = (await device.call("GET", `/api/v1/spaces/${space}`)).data.usage;
    expect(after).toMatchObject({ usedBytes: 0, reclaimingBytes: 0, reservedBytes: 0 });
  });
});

describe("空间合并", () => {
  it("重复正文快照合并并回收源文件后，两条分享链接仍能读取", async () => {
    const { env, sqlite } = testEnvironment();
    const device = await registerDevice(env);
    const spaceA = await claim(device, "library-a");
    const spaceB = await claim(device, "library-b");
    const image = PNG(10);
    const first = await publish(device, {
      space: spaceA,
      source: source("library-a", "a"),
      title: "相同标题",
      text: "相同正文",
      images: [image],
    });
    const second = await publish(device, {
      space: spaceB,
      source: source("library-b", "b"),
      title: "相同标题",
      text: "相同正文",
      images: [image],
    });
    expect(first.committed?.status).toBe(200);
    expect(second.committed?.status).toBe(200);
    expect(first.plan.body.snapshot.sha256).toBe(second.plan.body.snapshot.sha256);
    const merged = await device.call("POST", "/api/v1/spaces/merge", {
      operationId: "merge-duplicate-snapshots",
      sourceSpaceId: spaceA,
      targetSpaceId: spaceB,
    });
    expect(merged.status).toBe(200);
    sqlite.prepare("UPDATE objects SET reclaim_after=0 WHERE state='reclaiming'").run();
    await reclaimObjects(env, Date.now());
    for (const share of [first, second]) {
      const id = share.committed?.data.shareId;
      const read = await device.call("GET", `/api/v1/public/shares/${id}`);
      expect(read.status).toBe(200);
      expect(read.data.content.content[0].children[0].text).toBe("相同正文");
      expect(
        (await device.call("GET", `/api/v1/public/shares/${id}/r/${sha256(image)}`)).status
      ).toBe(200);
    }
    expect(merged.data.usage.usedBytes).toBe(first.plan.body.snapshot.size + image.byteLength);
  });

  it("合并后全部分享链接、作者状态与运营状态保留，旧空间 ID 仍可访问", async () => {
    const { env } = testEnvironment();
    const admin = adminApi(env);
    const a = await registerDevice(env, "A");
    const b = await registerDevice(env, "B");
    const spaceA = await claim(a, "library-a");
    const spaceB = await claim(b, "library-b");
    const shared = PNG(10, 200);
    const visible = await publish(a, {
      space: spaceA,
      source: source("library-a", "x"),
      images: [shared],
      text: "甲",
    });
    const cancelled = await publish(a, { space: spaceA, source: source("library-a", "y") });
    const disabled = await publish(b, {
      space: spaceB,
      source: source("library-b", "z"),
      images: [shared],
      text: "乙",
    });
    await a.call(
      "POST",
      `/api/v1/spaces/${spaceA}/shares/${cancelled.committed!.data.shareId}/cancel`,
      { observedRevision: 1 }
    );
    await admin.disableShare(actor, {
      shareId: disabled.committed!.data.shareId,
      reason: "复核",
      keepReviewMaterial: false,
    });
    await pairInto(b, a, "library-b", spaceB);
    const merged = await a.call("POST", "/api/v1/spaces/merge", {
      operationId: "merge-op-1",
      sourceSpaceId: spaceA,
      targetSpaceId: spaceB,
    });
    expect(merged.data.spaceId).toBe(spaceB);
    const repeat = await a.call("POST", "/api/v1/spaces/merge", {
      operationId: "merge-op-1",
      sourceSpaceId: spaceA,
      targetSpaceId: spaceB,
    });
    expect(repeat.data).toEqual(merged.data);
    const list = await a.call("GET", `/api/v1/spaces/${spaceA}/shares`);
    const states = Object.fromEntries(
      list.data.shares.map(
        (share: { shareId: string; authorState: string; moderation: { state: string } }) => [
          share.shareId,
          [share.authorState, share.moderation.state],
        ]
      )
    );
    expect(states).toEqual({
      [visible.committed!.data.shareId]: ["active", "allowed"],
      [cancelled.committed!.data.shareId]: ["cancelled", "allowed"],
      [disabled.committed!.data.shareId]: ["active", "disabled"],
    });
    const info = await a.call("GET", `/api/v1/spaces/${spaceA}`);
    expect(info.data.sourceIds.sort()).toEqual(["library-a", "library-b"]);
    expect(info.data.usage.usedBytes).toBe(
      visible.plan.body.snapshot.size + disabled.plan.body.snapshot.size + shared.byteLength
    );
    expect(
      (
        await a.call(
          "GET",
          `/api/v1/public/shares/${visible.committed!.data.shareId}/r/${sha256(shared)}`
        )
      ).status
    ).toBe(200);
    expect(
      (await a.call("GET", `/api/v1/public/shares/${cancelled.committed!.data.shareId}`)).status
    ).toBe(410);
    expect(
      (await a.call("GET", `/api/v1/public/shares/${disabled.committed!.data.shareId}`)).status
    ).toBe(451);
  });

  it("源空间已撤销的设备合并后仍返回 GRANT_REVOKED；两侧任一撤销即撤销，源空间有效授权并入目标", async () => {
    const { env } = testEnvironment();
    const a = await registerDevice(env, "A");
    const revokedInSource = await registerDevice(env, "B");
    const revokedOnOneSide = await registerDevice(env, "C");
    const activeInSource = await registerDevice(env, "D");
    const spaceA = await claim(a, "library-a");
    const spaceB = await claim(a, "library-b");
    await pairInto(a, revokedInSource, "library-a", spaceA);
    await pairInto(a, revokedOnOneSide, "library-a", spaceA);
    await pairInto(a, revokedOnOneSide, "library-b", spaceB);
    await pairInto(a, activeInSource, "library-a", spaceA);
    await a.call("DELETE", `/api/v1/spaces/${spaceA}/devices/${revokedInSource.deviceId}`);
    await a.call("DELETE", `/api/v1/spaces/${spaceA}/devices/${revokedOnOneSide.deviceId}`);
    const merged = await a.call("POST", "/api/v1/spaces/merge", {
      operationId: "merge-op-grants",
      sourceSpaceId: spaceA,
      targetSpaceId: spaceB,
    });
    expect(merged.status).toBe(200);
    for (const device of [revokedInSource, revokedOnOneSide])
      for (const space of [spaceA, spaceB])
        expect((await device.call("GET", `/api/v1/spaces/${space}`)).error?.code).toBe(
          "GRANT_REVOKED"
        );
    expect((await activeInSource.call("GET", `/api/v1/spaces/${spaceB}`)).status).toBe(200);
    const devices = await a.call("GET", `/api/v1/spaces/${spaceB}/devices`);
    expect(devices.data.map((item: { deviceId: string }) => item.deviceId).sort()).toEqual(
      [a.deviceId, activeInSource.deviceId].sort()
    );
  });
});
