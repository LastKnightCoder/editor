import { afterEach, describe, expect, it, vi } from "vitest";
import { SHARE_LIMITS } from "../contracts";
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

const source = (entityId = "entity-1") => ({
  kind: "article" as const,
  sourceId: "library-1",
  entityId,
});

async function pairInto(owner: TestDevice, joiner: TestDevice, sourceId: string, space: string) {
  const pairing = await joiner.call("POST", "/api/v1/pairings", { sourceId });
  await owner.call("POST", `/api/v1/spaces/${space}/pairings/${pairing.data.pairingId}/approve`, {
    code: pairing.data.code,
  });
}

afterEach(() => vi.useRealTimers());

describe("发布事务", () => {
  it("同一对象并发重试上传后只保留一份可计量、可回收的文件", async () => {
    const { env, sqlite, objects } = testEnvironment();
    const device = await registerDevice(env);
    const space = await claim(device, "library-1");
    const image = PNG(1);
    const plan = buildPublish({ space, source: source(), images: [image] });
    const prepared = await device.call("POST", `/api/v1/spaces/${space}/publishes`, plan.body);
    expect(prepared.status).toBe(201);
    let enter!: () => void;
    let release!: () => void;
    const entered = new Promise<void>(resolve => {
      enter = resolve;
    });
    const resume = new Promise<void>(resolve => {
      release = resolve;
    });
    const put = objects.put.bind(objects);
    let blocked = false;
    vi.spyOn(objects, "put").mockImplementation(async (key, bytes, options) => {
      await put(key, bytes, options);
      if (!key.startsWith("staging/") && !blocked) {
        blocked = true;
        enter();
        await resume;
      }
    });
    const url = `/api/v1/publishes/${prepared.data.publishId}/objects/${sha256(image)}`;
    const first = device.call("PUT", url, image, { "Content-Type": "image/png" });
    await entered;
    try {
      const second = await device.call("PUT", url, image, { "Content-Type": "image/png" });
      expect(second.status).toBe(200);
    } finally {
      release();
    }
    expect((await first).status).toBe(200);
    const rows = sqlite.prepare("SELECT r2_key FROM objects").all() as { r2_key: string }[];
    expect([...objects.objects.keys()].sort()).toEqual(rows.map(row => row.r2_key).sort());
    expect((await device.call("GET", `/api/v1/spaces/${space}`)).data.usage.reservedBytes).toBe(
      prepared.data.reservedBytes
    );
  });

  it("同一空间并发两次准备只有一个取得预占", async () => {
    const { env } = testEnvironment();
    const device = await registerDevice(env);
    const space = await claim(device, "library-1");
    const [first, second] = await Promise.all([
      device.call(
        "POST",
        `/api/v1/spaces/${space}/publishes`,
        buildPublish({ space, source: source("a"), images: [PNG(1)] }).body
      ),
      device.call(
        "POST",
        `/api/v1/spaces/${space}/publishes`,
        buildPublish({ space, source: source("b"), images: [PNG(2)] }).body
      ),
    ]);
    expect([first.status, second.status].sort()).toEqual([201, 409]);
    expect([first, second].find(item => item.status === 409)!.error.code).toBe(
      "PUBLISH_IN_PROGRESS"
    );
    const accepted = [first, second].find(item => item.status === 201)!;
    const info = await device.call("GET", `/api/v1/spaces/${space}`);
    expect(info.data.usage.reservedBytes).toBe(accepted.data.reservedBytes);
  });

  it("全站只剩一份余量时，不同空间并发两次准备只有一个取得预占", async () => {
    const { env } = testEnvironment();
    const a = await registerDevice(env, "A");
    const b = await registerDevice(env, "B");
    const spaceA = await claim(a, "library-a");
    const spaceB = await claim(b, "library-b");
    const planA = buildPublish({
      space: spaceA,
      source: { kind: "article", sourceId: "library-a", entityId: "x" },
      images: [PNG(1)],
    });
    const planB = buildPublish({
      space: spaceB,
      source: { kind: "article", sourceId: "library-b", entityId: "y" },
      images: [PNG(2)],
    });
    const bytes = (plan: typeof planA) =>
      plan.body.snapshot.size + plan.body.resources.reduce((sum, item) => sum + item.size, 0);
    // 任一次单独都放得下，两次相加超出一字节。
    env.TOTAL_STORAGE_CAP_BYTES = String(bytes(planA) + bytes(planB) - 1);
    const [first, second] = await Promise.all([
      a.call("POST", `/api/v1/spaces/${spaceA}/publishes`, planA.body),
      b.call("POST", `/api/v1/spaces/${spaceB}/publishes`, planB.body),
    ]);
    expect([first.status, second.status].sort()).toEqual([201, 503]);
    expect([first, second].find(item => item.status === 503)!.error.code).toBe("UPLOADS_PAUSED");
    const reserved = [first, second].find(item => item.status === 201)!.data.reservedBytes;
    const total =
      (await a.call("GET", `/api/v1/spaces/${spaceA}`)).data.usage.reservedBytes +
      (await b.call("GET", `/api/v1/spaces/${spaceB}`)).data.usage.reservedBytes;
    expect(total).toBe(reserved);
  });

  it("同一操作重复提交返回同一回执且不重复计量", async () => {
    const { env, sqlite } = testEnvironment();
    const device = await registerDevice(env);
    const space = await claim(device, "library-1");
    const image = PNG(3);
    const { prepared, committed, plan } = await publish(device, {
      space,
      source: source(),
      images: [image],
    });
    const again = await device.call("POST", `/api/v1/publishes/${prepared.data.publishId}/commit`);
    expect(again.data).toEqual(committed!.data);
    const operation = await device.call("GET", `/api/v1/operations/${plan.body.operationId}`);
    expect(operation.data.receipt).toEqual(committed!.data);
    expect(committed!.data.usage.usedBytes).toBe(plan.body.snapshot.size + image.byteLength);
    expect(committed!.data.usage.reservedBytes).toBe(0);
    const holdings = sqlite.prepare("SELECT COUNT(*) AS n FROM holdings").get() as { n: number };
    expect(holdings.n).toBe(2);
    const shares = sqlite.prepare("SELECT COUNT(*) AS n FROM shares").get() as { n: number };
    expect(shares.n).toBe(1);
  });

  it("基于旧修订的更新返回修订冲突，不覆盖新快照", async () => {
    const { env } = testEnvironment();
    const device = await registerDevice(env);
    const space = await claim(device, "library-1");
    const first = await publish(device, { space, source: source(), text: "v1" });
    const shareId = first.committed!.data.shareId;
    const second = await publish(device, {
      space,
      source: source(),
      shareId,
      baseRevision: 1,
      text: "v2",
    });
    expect(second.committed!.data.revision).toBe(2);
    const stale = await publish(device, {
      space,
      source: source(),
      shareId,
      baseRevision: 1,
      text: "旧",
    });
    expect(stale.prepared.error.code).toBe("REVISION_CONFLICT");
    const duplicate = await publish(device, { space, source: source(), text: "重复首发" });
    expect(duplicate.prepared.error).toMatchObject({
      code: "REVISION_CONFLICT",
      details: { shareId },
    });
    const read = await device.call("GET", `/api/v1/public/shares/${shareId}`);
    expect(read.data.content.content[0].children[0].text).toBe("v2");
  });

  it("作者取消后，另一台设备迟到的更新提交不能复活分享", async () => {
    const { env } = testEnvironment();
    const a = await registerDevice(env, "A");
    const b = await registerDevice(env, "B");
    const space = await claim(a, "library-1");
    await pairInto(a, b, "library-1", space);
    const first = await publish(a, { space, source: source(), images: [PNG(4)] });
    const shareId = first.committed!.data.shareId;
    const late = buildPublish({
      space,
      source: source(),
      shareId,
      baseRevision: 1,
      text: "迟到",
      images: [PNG(5)],
    });
    const prepared = await b.call("POST", `/api/v1/spaces/${space}/publishes`, late.body);
    expect(prepared.status).toBe(201);
    const cancelled = await a.call("POST", `/api/v1/spaces/${space}/shares/${shareId}/cancel`, {
      observedRevision: 1,
    });
    expect(cancelled.status).toBe(200);
    for (const sha of prepared.data.missing as string[]) {
      const object = late.objects.get(sha)!;
      await b.call(
        "PUT",
        `/api/v1/publishes/${prepared.data.publishId}/objects/${sha}`,
        object.bytes,
        { "Content-Type": object.type }
      );
    }
    const commit = await b.call("POST", `/api/v1/publishes/${prepared.data.publishId}/commit`);
    expect(commit.error.code).toBe("SHARE_CANCELLED");
    expect((await a.call("GET", `/api/v1/public/shares/${shareId}`)).status).toBe(410);
    const again = await a.call("POST", `/api/v1/spaces/${space}/shares/${shareId}/cancel`, {
      observedRevision: 1,
    });
    expect(again.status).toBe(200);
    const list = await a.call("GET", `/api/v1/spaces/${space}/shares`);
    expect(list.data.shares[0].authorState).toBe("cancelled");
    expect(list.data.usage.reservedBytes).toBe(0);
  });

  it("两篇共用同一图片：只计一份，取消其中一篇后另一篇仍能读取", async () => {
    const { env } = testEnvironment();
    const device = await registerDevice(env);
    const space = await claim(device, "library-1");
    const image = PNG(6, 500);
    const first = await publish(device, {
      space,
      source: source("a"),
      images: [image],
      text: "一",
    });
    const second = await publish(device, {
      space,
      source: source("b"),
      images: [image],
      text: "二",
    });
    expect(second.prepared.data.missing).toEqual([second.plan.body.snapshot.sha256]);
    const both = first.plan.body.snapshot.size + second.plan.body.snapshot.size + image.byteLength;
    expect(second.committed!.data.usage.usedBytes).toBe(both);
    const list = await device.call("GET", `/api/v1/spaces/${space}/shares`);
    for (const share of list.data.shares) expect(share.sharedResourceCount).toBe(1);
    await device.call(
      "POST",
      `/api/v1/spaces/${space}/shares/${first.committed!.data.shareId}/cancel`,
      { observedRevision: 1 }
    );
    const after = await device.call("GET", `/api/v1/spaces/${space}`);
    expect(after.data.usage.usedBytes).toBe(second.plan.body.snapshot.size + image.byteLength);
    const read = await device.call(
      "GET",
      `/api/v1/public/shares/${second.committed!.data.shareId}/r/${sha256(image)}`
    );
    expect(read.status).toBe(200);
    expect(read.headers.get("X-Content-Type-Options")).toBe("nosniff");
    const viaCancelled = await device.call(
      "GET",
      `/api/v1/public/shares/${first.committed!.data.shareId}/r/${sha256(image)}`
    );
    expect(viaCancelled.status).toBe(410);
  });

  it("上传字节与摘要或声明大小不符时拒绝", async () => {
    const { env } = testEnvironment();
    const device = await registerDevice(env);
    const space = await claim(device, "library-1");
    const image = PNG(7);
    const plan = buildPublish({ space, source: source(), images: [image] });
    const prepared = await device.call("POST", `/api/v1/spaces/${space}/publishes`, plan.body);
    const tampered = PNG(8);
    const wrong = await device.call(
      "PUT",
      `/api/v1/publishes/${prepared.data.publishId}/objects/${sha256(image)}`,
      tampered,
      { "Content-Type": "image/png" }
    );
    expect(wrong.error.code).toBe("DIGEST_MISMATCH");
    const oversized = await device.call(
      "PUT",
      `/api/v1/publishes/${prepared.data.publishId}/objects/${sha256(image)}`,
      PNG(7, 65),
      { "Content-Type": "image/png" }
    );
    expect(oversized.error.code).toBe("LIMIT_EXCEEDED");
    const snapshot = plan.objects.get(plan.body.snapshot.sha256)!;
    await device.call(
      "PUT",
      `/api/v1/publishes/${prepared.data.publishId}/objects/${plan.body.snapshot.sha256}`,
      snapshot.bytes,
      { "Content-Type": snapshot.type }
    );
    const commit = await device.call("POST", `/api/v1/publishes/${prepared.data.publishId}/commit`);
    expect(commit.status).toBe(409);
    expect(commit.error.details.missing).toContain(sha256(image));
  });

  it("配对码错误不授权，核对正确后才授权", async () => {
    const { env } = testEnvironment();
    const a = await registerDevice(env, "A");
    const b = await registerDevice(env, "B");
    const space = await claim(a, "library-1");
    const rejected = await b.call("POST", "/api/v1/spaces/claim", { sourceId: "library-1" });
    expect(rejected.error).toMatchObject({
      code: "SPACE_REQUIRES_PAIRING",
      details: { spaceId: space },
    });
    const pairing = await b.call("POST", "/api/v1/pairings", { sourceId: "library-1" });
    const wrongCode = pairing.data.code === "000000" ? "000001" : "000000";
    const wrong = await a.call(
      "POST",
      `/api/v1/spaces/${space}/pairings/${pairing.data.pairingId}/approve`,
      { code: wrongCode }
    );
    expect(wrong.status).toBe(403);
    expect((await b.call("GET", `/api/v1/spaces/${space}`)).status).toBe(404);
    expect((await b.call("GET", `/api/v1/pairings/${pairing.data.pairingId}`)).data.state).toBe(
      "pending"
    );
    await a.call("POST", `/api/v1/spaces/${space}/pairings/${pairing.data.pairingId}/approve`, {
      code: pairing.data.code,
    });
    expect((await b.call("GET", `/api/v1/spaces/${space}`)).status).toBe(200);
  });

  it("额度不足时准备发布被拒，不留下预占也不占用发布槽", async () => {
    const { env } = testEnvironment();
    const device = await registerDevice(env);
    const space = await claim(device, "library-1");
    const image = (seed: number) => PNG(seed, 1_900_000);
    // 5 张 1.9 MB 图片分三篇发布，接近 10 MB 额度。
    for (const [entity, seeds] of [
      ["a", [11, 12]],
      ["b", [13, 14]],
      ["c", [15]],
    ] as const) {
      const done = await publish(device, {
        space,
        source: source(entity),
        images: seeds.map(image),
      });
      expect(done.committed!.status).toBe(200);
    }
    const before = (await device.call("GET", `/api/v1/spaces/${space}`)).data.usage;
    const over = buildPublish({ space, source: source("d"), images: [image(16)] });
    const rejected = await device.call("POST", `/api/v1/spaces/${space}/publishes`, over.body);
    expect(rejected.status).toBe(409);
    expect(rejected.error.code).toBe("QUOTA_EXCEEDED");
    expect(rejected.error.details.requiredBytes).toBe(over.body.snapshot.size + 1_900_000);
    expect(rejected.error.details.availableBytes).toBe(
      SHARE_LIMITS.spaceQuotaBytes - before.usedBytes
    );
    const after = (await device.call("GET", `/api/v1/spaces/${space}`)).data.usage;
    expect(after).toEqual(before);
    expect(after.reservedBytes).toBe(0);
    const small = await device.call(
      "POST",
      `/api/v1/spaces/${space}/publishes`,
      buildPublish({ space, source: source("e") }).body
    );
    expect(small.status).toBe(201);
  });

  it("发布任务过期后释放预占，迟到的提交被拒且不能复用", async () => {
    const { env } = testEnvironment();
    const device = await registerDevice(env);
    const space = await claim(device, "library-1");
    const plan = buildPublish({ space, source: source(), images: [PNG(17)] });
    const prepared = await device.call("POST", `/api/v1/spaces/${space}/publishes`, plan.body);
    expect(prepared.data.usage.reservedBytes).toBe(prepared.data.reservedBytes);
    for (const sha of prepared.data.missing as string[]) {
      const object = plan.objects.get(sha)!;
      await device.call(
        "PUT",
        `/api/v1/publishes/${prepared.data.publishId}/objects/${sha}`,
        object.bytes,
        { "Content-Type": object.type }
      );
    }
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + SHARE_LIMITS.publishTtlMs + 1000);
    const late = await device.call("POST", `/api/v1/publishes/${prepared.data.publishId}/commit`);
    expect(late.status).toBe(410);
    expect(late.error.code).toBe("PUBLISH_EXPIRED");
    const usage = (await device.call("GET", `/api/v1/spaces/${space}`)).data.usage;
    expect(usage).toMatchObject({ reservedBytes: 0, usedBytes: 0 });
    const again = await device.call("POST", `/api/v1/publishes/${prepared.data.publishId}/commit`);
    expect(again.error.code).toBe("PUBLISH_EXPIRED");
    const operation = await device.call("GET", `/api/v1/operations/${plan.body.operationId}`);
    expect(operation.data.state).toBe("expired");
    const retry = await device.call("POST", `/api/v1/spaces/${space}/publishes`, plan.body);
    expect(retry.status).toBe(409);
    const fresh = await device.call("POST", `/api/v1/spaces/${space}/publishes`, {
      ...plan.body,
      operationId: "retry-op-1",
    });
    expect(fresh.status).toBe(201);
  });

  it("配对请求过期后即使配对码正确也不能批准", async () => {
    const { env } = testEnvironment();
    const a = await registerDevice(env, "A");
    const b = await registerDevice(env, "B");
    const space = await claim(a, "library-1");
    const pairing = await b.call("POST", "/api/v1/pairings", { sourceId: "library-1" });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + SHARE_LIMITS.pairingTtlMs + 1000);
    const approve = await a.call(
      "POST",
      `/api/v1/spaces/${space}/pairings/${pairing.data.pairingId}/approve`,
      { code: pairing.data.code }
    );
    expect(approve.status).toBe(404);
    expect((await b.call("GET", `/api/v1/pairings/${pairing.data.pairingId}`)).data.state).toBe(
      "expired"
    );
    expect((await b.call("GET", `/api/v1/spaces/${space}`)).status).toBe(404);
  });

  it("授权被撤销的设备访问空间得到 403 GRANT_REVOKED，从未授权的设备仍是 404", async () => {
    const { env } = testEnvironment();
    const a = await registerDevice(env, "A");
    const b = await registerDevice(env, "B");
    const stranger = await registerDevice(env, "C");
    const space = await claim(a, "library-1");
    await pairInto(a, b, "library-1", space);
    expect((await b.call("GET", `/api/v1/spaces/${space}`)).status).toBe(200);
    await a.call("DELETE", `/api/v1/spaces/${space}/devices/${b.deviceId}`);
    const revoked = await b.call("GET", `/api/v1/spaces/${space}/shares`);
    expect(revoked.status).toBe(403);
    expect(revoked.error.code).toBe("GRANT_REVOKED");
    const prepare = await b.call(
      "POST",
      `/api/v1/spaces/${space}/publishes`,
      buildPublish({ space, source: source() }).body
    );
    expect(prepare.error.code).toBe("GRANT_REVOKED");
    const unknown = await stranger.call("GET", `/api/v1/spaces/${space}`);
    expect(unknown.status).toBe(404);
    expect(unknown.error.code).toBe("NOT_FOUND");
    expect(
      (await b.call("GET", "/api/v1/spaces/00000000-0000-0000-0000-000000000000")).error.code
    ).toBe("NOT_FOUND");
  });

  it("按来源查询空间只读：不创建空间、不占每日新建额度", async () => {
    const { env } = testEnvironment();
    const a = await registerDevice(env, "A");
    const b = await registerDevice(env, "B");
    const lookup = (device: TestDevice, sourceId: string) =>
      device.call("GET", `/api/v1/spaces/lookup?sourceId=${sourceId}`);
    for (let index = 0; index < SHARE_LIMITS.newSpacesPerDevicePerDay + 1; index++)
      expect((await lookup(a, `library-${index}`)).data).toEqual({ spaceId: null, granted: false });
    // 查询过的来源都没有建空间，额度仍可用满。
    const spaces = [];
    for (let index = 0; index < SHARE_LIMITS.newSpacesPerDevicePerDay; index++)
      spaces.push(await claim(a, `library-${index}`));
    expect((await lookup(a, "library-0")).data).toEqual({ spaceId: spaces[0], granted: true });
    expect((await lookup(b, "library-0")).data).toEqual({ spaceId: spaces[0], granted: false });
    expect(
      (await lookup(a, `library-${SHARE_LIMITS.newSpacesPerDevicePerDay}`)).data.spaceId
    ).toBeNull();
    expect((await a.call("GET", "/api/v1/spaces/lookup")).status).toBe(400);
  });
});
