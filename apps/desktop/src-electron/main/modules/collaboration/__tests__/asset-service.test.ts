import { afterEach, describe, expect, it, vi } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { tmpdir } from "node:os";
import { ASSET_PREFIX, LOCAL_ASSET_PREFIX } from "@tau/collaboration";
import { CollaborationLocalStore } from "../local-store";
import { CollaborationAssetService } from "../asset-service";
import { prepareContentContract } from "@tau/db-schema/content-contracts";
import { localSessionId } from "../session-identity";
import { must } from "../../../test-support";

const SERVER = "https://collab.example";
const DOCUMENT = "doc-1";

const cleanup: (() => void)[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const fn of cleanup.splice(0).reverse()) fn();
});

function setup() {
  const root = mkdtempSync(join(tmpdir(), "tau-asset-test-"));
  const appDirectory = join(root, ".editor");
  mkdirSync(appDirectory, { recursive: true });
  const store = new CollaborationLocalStore(join(appDirectory, "collaboration"));
  cleanup.push(() => {
    if (store.db.open) store.db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const uploads: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      const id = String((init.headers as Record<string, string>)["X-Asset-Id"]);
      uploads.push(id);
      return new Response(JSON.stringify({ id }), { status: 200 });
    })
  );
  const assets = new CollaborationAssetService(store, appDirectory, async () => ({
    id: "device",
    secret: "secret",
    nickname: "作者",
  }));
  const file = (name: string, content = "FIXTURE") => {
    const path = join(appDirectory, "resources", name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    return path;
  };
  return { assets, file, uploads, root, store };
}

describe("发起共享时的资源处理", () => {
  it.each(["cached", "download"])(
    "通用 MIME 的 BMP 图片仍按作者配置补存且重连不重复：%s",
    async kind => {
      const { assets } = setup();
      const bytes = new Uint8Array(58);
      bytes.set([0x42, 0x4d]);
      bytes[2] = 58;
      bytes[10] = 54;
      bytes[14] = 40;
      bytes[18] = 1;
      bytes[22] = 1;
      bytes[26] = 1;
      bytes[28] = 24;
      const reference =
        kind === "cached"
          ? await assets.enqueue(DOCUMENT, {
              name: "legacy.bin",
              mime: "application/octet-stream",
              bytes,
            })
          : ASSET_PREFIX + crypto.randomUUID();
      vi.stubGlobal(
        "fetch",
        vi.fn(
          async () =>
            new Response(bytes, { headers: { "content-type": "application/octet-stream" } })
        )
      );
      const save = vi.fn(async (file: { mime: string; bytes: Uint8Array }) => {
        expect(file.mime).toBe("image/bmp");
        expect(file.bytes).toEqual(bytes);
        return "https://owner.test/saved.bmp";
      });
      await assets.preserveOwnerImages(SERVER, DOCUMENT, [reference], save);
      await assets.preserveOwnerImages(SERVER, DOCUMENT, [reference], save);
      expect(save).toHaveBeenCalledTimes(1);
      expect(await assets.localizeReference(SERVER, DOCUMENT, reference)).toBe(
        "https://owner.test/saved.bmp"
      );
    }
  );
  it("拒绝应用私有文件及越界链接，普通缓存必须经作者存储才能标记完成", async () => {
    const { assets, root, file, uploads, store } = setup();
    const secret = join(root, ".editor", "setting.json");
    writeFileSync(secret, "DUMMY_PRIVATE_SETTING");
    await expect(assets.shareReference(SERVER, DOCUMENT, secret)).rejects.toThrow("资源目录");
    const link = file("link.png");
    rmSync(link);
    symlinkSync(secret, link);
    await expect(assets.shareReference(SERVER, DOCUMENT, link)).rejects.toThrow("资源目录");
    expect(uploads).toEqual([]);
    const cached = join(root, ".editor", "remote-resources", "cached.png");
    mkdirSync(dirname(cached), { recursive: true });
    writeFileSync(cached, "IMAGE");
    const reference = await assets.shareReference(SERVER, DOCUMENT, cached, "", true);
    store.set(`owner-images:${DOCUMENT}`, { [reference]: cached });
    expect(assets.ownerImageReference(DOCUMENT, reference)).toBeUndefined();
    const save = vi.fn(async () => file("owned.webp"));
    await assets.preserveOwnerImages(SERVER, DOCUMENT, [reference], save);
    expect(save).toHaveBeenCalledTimes(1);
    expect(assets.ownerImageReference(DOCUMENT, reference)).toContain(
      join("resources", "owned.webp")
    );
  });
  it("本机会话的图片与视频可在 Windows 缓存，清理只删除目标文档", async () => {
    const { assets, root } = setup();
    const documentId = localSessionId("data.db", 1, 123);
    const otherId = localSessionId("data.db", 2, 123);
    const bytes = new Uint8Array([0, 255, 128]);
    const image = await assets.enqueue(documentId, { name: "图片.png", mime: "image/png", bytes });
    const video = await assets.keepLocalFile(documentId, {
      name: "视频.mp4",
      mime: "video/mp4",
      bytes,
    });
    const other = await assets.keepLocalFile(otherId, {
      name: "另一张.png",
      mime: "image/png",
      bytes,
    });
    const imagePath = must(
      assets.resolveLocalFile(image, documentId),
      "assets.resolveLocalFile(image, documentId)"
    );
    const videoPath = must(
      assets.resolveLocalFile(video, documentId),
      "assets.resolveLocalFile(video, documentId)"
    );
    const otherPath = must(
      assets.resolveLocalFile(other, otherId),
      "assets.resolveLocalFile(other, otherId)"
    );
    expect(relative(join(root, ".editor", "collaboration", "assets"), imagePath)).not.toMatch(
      /[<>:"|?*]/
    );
    expect(dirname(imagePath)).toBe(dirname(videoPath));
    expect(readFileSync(imagePath)).toEqual(Buffer.from(bytes));
    expect(readFileSync(videoPath)).toEqual(Buffer.from(bytes));
    expect(assets.hasPending(documentId)).toBe(true);
    expect(assets.resolveLocalFile(image, otherId)).toBeNull();
    assets.removeDocumentCache(documentId);
    expect(existsSync(dirname(imagePath))).toBe(false);
    expect(readFileSync(otherPath)).toEqual(Buffer.from(bytes));
    expect(basename(dirname(otherPath))).not.toContain(":");
  });
  it("大视频从旧文档缓存复制后，清理源文档仍保留完整文件", async () => {
    const { assets } = setup();
    const bytes = new Uint8Array(25 * 1024 * 1024 + 1);
    bytes[0] = 17;
    bytes[bytes.length - 1] = 29;
    const original = await assets.keepLocalFile(DOCUMENT, {
      name: "video.mp4",
      mime: "video/mp4",
      bytes,
    });
    const copied = await assets.copyReference("", DOCUMENT, "", "target", original);
    assets.removeDocumentCache(DOCUMENT);
    const path = await assets.resolveReference("", "target", copied);
    expect(readFileSync(path).equals(bytes)).toBe(true);
    await expect(assets.resolveReference("", "other", copied)).rejects.toThrow();
  });
  it("协作附件上传失败仍保留用户已保存的资源，不留下待上传引用", async () => {
    const { assets, file } = setup();
    const path = file("image.png", "SAVED_IMAGE");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("offline", { status: 503 }))
    );
    const reference = await assets.prepareReference(SERVER, DOCUMENT, path);
    expect(reference).toMatch(/^tau-collab-local:/);
    expect(readFileSync(await assets.resolveReference("", DOCUMENT, reference), "utf8")).toBe(
      "SAVED_IMAGE"
    );
    expect(assets.hasPending(DOCUMENT)).toBe(false);
  });

  it("资源下载使用相同的安全目录，已有共享文档目录名保持不变", async () => {
    const { assets } = setup();
    const bytes = new Uint8Array([0, 255, 128]);
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(bytes, {
            headers: { "content-type": "image/png" },
          })
      )
    );
    for (const documentId of [
      localSessionId("data.db", 3, 123),
      "11111111-1111-4111-8111-111111111111",
    ]) {
      const assetId = crypto.randomUUID();
      const path = await assets.resolve(SERVER, documentId, assetId);
      expect(basename(dirname(path))).toBe(encodeURIComponent(documentId));
      expect(readFileSync(path)).toEqual(Buffer.from(bytes));
      expect(await assets.resolve(SERVER, documentId, assetId)).toBe(path);
      assets.removeDocumentCache(documentId);
      expect(existsSync(path)).toBe(false);
    }
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("本机保留内嵌资源，发起共享时才转成服务器资产", async () => {
    const { assets, uploads } = setup();
    const uri = "data:image/png;base64," + Buffer.from("image-data").toString("base64");
    const definition = await prepareContentContract("tau.image", {
      type: "image",
      dataVersion: 1,
      kind: "block",
      isVoid: true,
      resources: [{ path: "url", kind: "image" }],
    });
    const value = {
      title: "",
      bannerBg: "",
      bannerPosition: "center",
      content: [
        {
          type: "image",
          collabId: "image",
          tauContract: definition.id,
          url: uri,
          children: [{ text: "" }],
        },
      ],
    };
    const prepared = await assets.prepareLocalDocument(DOCUMENT, value, {
      [definition.id]: definition.contract,
    });
    expect(prepared).toEqual(value);
    expect(uploads).toEqual([]);
    const shared = await assets.shareReference(SERVER, DOCUMENT, uri);
    expect(shared.startsWith(ASSET_PREFIX)).toBe(true);
    const path = await assets.resolveReference(SERVER, DOCUMENT, shared);
    expect(readFileSync(path).toString()).toBe("image-data");
  });
  it("本机保留图片路径，发起共享才按历史契约转换且不改业务字段", async () => {
    const { assets, file, uploads } = setup();
    const first = await prepareContentContract("plugin.example", {
      type: "example",
      dataVersion: 1,
      kind: "block",
      resources: [{ path: "oldCover", kind: "image" }],
    });
    const second = await prepareContentContract("plugin.example", {
      type: "example",
      dataVersion: 2,
      kind: "block",
      resources: [{ path: "cover", kind: "image" }],
    });
    const contracts = { [first.id]: first.contract, [second.id]: second.contract };
    const path = file("cover.png");
    const value = {
      title: "资源",
      bannerBg: "linear-gradient(red,blue)",
      bannerPosition: "center",
      content: [
        {
          type: "example",
          tauContract: first.id,
          oldCover: path,
          cover: "业务字符串",
          children: [{ text: "" }],
        },
        {
          type: "example",
          tauContract: second.id,
          cover: path,
          oldCover: "旧业务字段",
          children: [{ text: "" }],
        },
      ],
    };
    const prepared = await assets.prepareLocalDocument(DOCUMENT, value, contracts);
    expect(prepared).toEqual(value);
    expect(uploads).toEqual([]);
    const shared = await assets.shareDocument(SERVER, DOCUMENT, "shared", prepared, contracts);
    expect(shared.content[0]).toMatchObject({
      oldCover: expect.stringMatching(/^tau-collab-asset:/),
      cover: "业务字符串",
    });
    expect(shared.content[1]).toMatchObject({
      cover: shared.content[0].oldCover,
      oldCover: "旧业务字段",
    });
    expect(uploads).toHaveLength(1);
  });

  it("存量本机图片编号转存为持久资源，丢失与外来编号保留且不阻断正文", async () => {
    const { assets, uploads } = setup();
    const image = await prepareContentContract("tau.image", {
      type: "image",
      dataVersion: 1,
      kind: "block",
      isVoid: true,
      resources: [
        { path: "url", kind: "image" },
        { path: "previewUrl", kind: "image" },
      ],
    });
    const reference = await assets.keepLocalFile(DOCUMENT, {
      name: "image.png",
      mime: "image/png",
      bytes: new TextEncoder().encode("IMAGE"),
    });
    const foreign = LOCAL_ASSET_PREFIX + crypto.randomUUID();
    const value = {
      title: "存量图片",
      bannerBg: "",
      bannerPosition: "center",
      content: [reference, foreign].map((url, index) => ({
        type: "image",
        collabId: `image-${index}`,
        tauContract: image.id,
        url,
        previewUrl: url,
        children: [{ text: "" }],
      })),
    };
    const contracts = { [image.id]: image.contract };
    const prepared = await assets.prepareLocalDocument(DOCUMENT, value, contracts);
    const path = String(prepared.content[0].url);
    expect(path).toContain("~/.editor/resources/collaboration/");
    expect(prepared.content[0].previewUrl).toBe(path);
    expect(readFileSync(must(assets.resolveLocalFile(path), "persistent image"), "utf8")).toBe(
      "IMAGE"
    );
    expect(prepared.content[1].url).toBe(foreign);
    expect(await assets.prepareLocalDocument(DOCUMENT, prepared, contracts)).toEqual(prepared);
    const cached = must(
      assets.resolveLocalFile(reference, DOCUMENT),
      "assets.resolveLocalFile(reference, DOCUMENT)"
    );
    const fromPath = await assets.prepareLocalDocument(
      DOCUMENT,
      {
        ...value,
        content: [{ ...value.content[0], url: cached, previewUrl: cached }],
      },
      contracts
    );
    expect(fromPath.content[0].url).toBe(path);
    assets.removeDocumentCache(DOCUMENT);
    expect(readFileSync(must(assets.resolveLocalFile(path), "persistent image"), "utf8")).toBe(
      "IMAGE"
    );
    expect((await assets.prepareLocalDocument(DOCUMENT, value, contracts)).content[0].url).toBe(
      reference
    );
    expect(uploads).toEqual([]);
  });
  it("可读取的本地图片上传为服务器资产", async () => {
    const { assets, file, uploads } = setup();
    const shared = await assets.shareReference(SERVER, DOCUMENT, file("a.png"));
    expect(shared.startsWith(ASSET_PREFIX)).toBe(true);
    expect(uploads).toEqual([shared.slice(ASSET_PREFIX.length)]);
  });

  it("新插入的本地图片先排队，上传使用已压缩文件，公网地址不登记资产", async () => {
    const { assets, file, uploads, root } = setup();
    const remote = "https://images.test/compressed.webp";
    expect(await assets.shareReference(SERVER, DOCUMENT, remote, "", true)).toBe(remote);
    expect(assets.hasPending(DOCUMENT)).toBe(false);
    const path = file("compressed.webp", "COMPRESSED");
    const reference = await assets.shareReference(SERVER, DOCUMENT, path, "", true);
    expect(reference.startsWith(ASSET_PREFIX)).toBe(true);
    expect(assets.hasPending(DOCUMENT)).toBe(true);
    expect(uploads).toEqual([]);
    expect(await assets.resolveReference(SERVER, DOCUMENT, reference)).toBe(path);
    await assets.flush(SERVER, DOCUMENT);
    expect(assets.hasPending(DOCUMENT)).toBe(false);
    expect(uploads).toEqual([reference.slice(ASSET_PREFIX.length)]);
    const body = must(vi.mocked(fetch).mock.calls[0][1], "vi.mocked(fetch).mock.calls[0][1]")
      .body as FormData;
    const uploaded = body.get("file") as File;
    expect(uploaded.type).toBe("image/webp");
    expect(
      await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsText(uploaded);
      })
    ).toBe("COMPRESSED");
    await expect(
      assets.shareReference(SERVER, DOCUMENT, join(root, "missing.png"), "", true)
    ).rejects.toThrow("无法读取");
  });

  it.each(["local", "remote"])(
    "作者按自身存储保存成员图片，映射持久化且并发不重复：%s",
    async kind => {
      const { assets, file, store } = setup();
      const reference = ASSET_PREFIX + crypto.randomUUID();
      vi.stubGlobal(
        "fetch",
        vi.fn(
          async () =>
            new Response(new TextEncoder().encode("MEMBER_IMAGE"), {
              headers: { "content-type": "image/png" },
            })
        )
      );
      const owned =
        kind === "local" ? file("owned.webp", "COMPRESSED") : "https://owner.test/image.webp";
      const save = vi.fn(async (input: { name: string; mime: string; bytes: Uint8Array }) => {
        expect(input.mime).toBe("image/png");
        expect(new TextDecoder().decode(input.bytes)).toBe("MEMBER_IMAGE");
        return owned;
      });
      await Promise.all([
        assets.preserveOwnerImages(SERVER, DOCUMENT, [reference], save),
        assets.preserveOwnerImages(SERVER, DOCUMENT, [reference], save),
      ]);
      expect(save).toHaveBeenCalledTimes(1);
      expect(await assets.localizeReference(SERVER, DOCUMENT, reference)).toBe(owned);
      assets.removeDocumentCache(DOCUMENT);
      await assets.preserveOwnerImages(SERVER, DOCUMENT, [reference], save);
      expect(save).toHaveBeenCalledTimes(1);
      expect(await assets.localizeReference(SERVER, DOCUMENT, reference)).toBe(owned);
      store.remove(DOCUMENT);
      expect(assets.ownerImageReference(DOCUMENT, reference)).toBeUndefined();
      if (kind === "local") expect(readFileSync(owned, "utf8")).toBe("COMPRESSED");
    }
  );

  it("作者自己保存的图片不再压缩上传，成员图片保存失败时保留服务器资产供重试", async () => {
    const { assets, file } = setup();
    const path = file("owner.webp", "OWN_IMAGE");
    const own = await assets.shareReference(SERVER, DOCUMENT, path, "", true);
    const save = vi.fn(async () => {
      throw new Error("作者图床不可用");
    });
    await assets.preserveOwnerImages(SERVER, DOCUMENT, [own], save);
    expect(save).not.toHaveBeenCalled();
    expect(await assets.localizeReference(SERVER, DOCUMENT, own)).toBe(path);
    const member = await assets.enqueue(DOCUMENT, {
      name: "member.png",
      mime: "image/png",
      bytes: new Uint8Array([1, 2, 3]),
    });
    await expect(assets.preserveOwnerImages(SERVER, DOCUMENT, [member], save)).rejects.toThrow(
      "图床不可用"
    );
    expect(readFileSync(await assets.resolveReference(SERVER, DOCUMENT, member))).toEqual(
      Buffer.from([1, 2, 3])
    );
    const retry = vi.fn(async () => "https://owner.test/saved.webp");
    await assets.preserveOwnerImages(SERVER, DOCUMENT, [member], retry);
    expect(await assets.localizeReference(SERVER, DOCUMENT, member)).toBe(
      "https://owner.test/saved.webp"
    );
  });

  it("远程地址与渐变横幅原样保留", async () => {
    const { assets, uploads } = setup();
    const remote = "https://img.example/a.png";
    expect(await assets.shareReference(SERVER, DOCUMENT, remote)).toBe(remote);
    const gradient = "linear-gradient(90deg, red, blue)";
    expect(await assets.shareReference(SERVER, DOCUMENT, gradient, "bannerBg")).toBe(gradient);
    expect(uploads).toEqual([]);
  });

  it("本地视频、丢失文件与无法识别的路径换成仅本机引用，不上传也不报错", async () => {
    const { assets, file, root, uploads } = setup();
    for (const reference of [file("clip.mp4"), join(root, "missing.png"), "./relative.png"]) {
      const shared = await assets.shareReference(SERVER, DOCUMENT, reference);
      expect(shared).toMatch(/^tau-collab-local:[a-f0-9-]{36}$/);
      expect(shared).not.toContain(root);
    }
    expect(uploads).toEqual([]);
  });

  it("仅本机引用只在记录它的设备上解析，结束共享时还原为原始引用", async () => {
    const { assets, file } = setup();
    const video = file("clip.mp4");
    const shared = await assets.shareReference(SERVER, DOCUMENT, video);
    await expect(assets.resolveReference(SERVER, DOCUMENT, shared)).resolves.toBe(video);
    await expect(
      assets.resolveReference(SERVER, DOCUMENT, `${LOCAL_ASSET_PREFIX}${crypto.randomUUID()}`)
    ).rejects.toThrow("资源仅在分享者本机可用");
    expect(await assets.localizeReference(SERVER, DOCUMENT, shared)).toBe(video);
  });

  it("协作中插入的视频只缓存在本机，结束共享时转存到资源目录", async () => {
    const { assets, uploads } = setup();
    const reference = await assets.keepLocalFile(DOCUMENT, {
      name: "clip.mp4",
      mime: "video/mp4",
      bytes: new TextEncoder().encode("VIDEO"),
    });
    expect(reference.startsWith(LOCAL_ASSET_PREFIX)).toBe(true);
    expect(assets.hasPending(DOCUMENT)).toBe(false);
    const local = await assets.localizeReference(SERVER, DOCUMENT, reference);
    expect(local).toContain("~/.editor/resources/collaboration/");
    expect(readFileSync(must(assets.resolveLocalFile(local), "persistent video"), "utf8")).toBe(
      "VIDEO"
    );
    expect(uploads).toEqual([]);
  });

  it("本机没有记录的仅本机引用（其他成员插入）结束共享时原样保留", async () => {
    const { assets } = setup();
    const foreign = `${LOCAL_ASSET_PREFIX}${crypto.randomUUID()}`;
    expect(await assets.localizeReference(SERVER, DOCUMENT, foreign)).toBe(foreign);
  });
});

it("旧 Windows 附件路径跨平台并随资料目录迁移，本机引用指向实际文件", async () => {
  const { root } = setup();
  const relocated = join(root, "relocated-library");
  mkdirSync(join(relocated, "resources"), { recursive: true });
  const file = join(relocated, "resources", "历史附件.png");
  writeFileSync(file, "原始附件字节");
  const store = new CollaborationLocalStore(join(relocated, "collaboration"));
  cleanup.push(() => store.db.close());
  const assets = new CollaborationAssetService(store, relocated, async () => {
    throw new Error("本机资源读取不得联网");
  });
  for (const reference of [
    "~\\.editor\\resources\\历史附件.png",
    "~.editor\\resources\\历史附件.png",
    "~.editor/resources/历史附件.png",
    "~/.editor/resources/历史附件.png",
  ]) {
    expect(assets.resolveLocalFile(reference)).toBe(file);
    expect(readFileSync(file, "utf8")).toBe("原始附件字节");
  }
});

it("整库重新定位后保留协作离线附件，并从新位置上传原待提交材料", async () => {
  const { assets, store, root, uploads } = setup();
  const bytes = new Uint8Array([1, 2, 3, 4]);
  const reference = await assets.enqueue(DOCUMENT, {
    name: "offline.png",
    mime: "image/png",
    bytes,
  });
  const assetId = reference.slice(ASSET_PREFIX.length);
  const previous = join(root, ".editor"),
    moved = join(root, "relocated");
  store.db.close();
  renameSync(previous, moved);
  const reopened = new CollaborationLocalStore(join(moved, "collaboration"));
  cleanup.push(() => reopened.db.close());
  const relocated = new CollaborationAssetService(
    reopened,
    moved,
    async () => ({
      id: "device",
      secret: "isolated fixture",
      nickname: "作者",
    }),
    { directory: moved, historicalDirectories: [previous], locationId: "relocated", home: tmpdir() }
  );
  const upload = globalThis.fetch;
  const offline = vi.fn(async () => {
    throw new Error("offline");
  });
  vi.stubGlobal("fetch", offline);
  const filename = await relocated.resolve(SERVER, DOCUMENT, assetId);
  expect(relative(moved, filename)).not.toMatch(/^\.\./);
  expect(new Uint8Array(readFileSync(filename))).toEqual(bytes);
  expect(offline).not.toHaveBeenCalled();
  vi.stubGlobal("fetch", upload);
  await relocated.flush(SERVER, DOCUMENT);
  expect(uploads).toEqual([assetId]);
  expect(
    reopened.db.prepare("SELECT path,uploaded FROM resources WHERE id=?").get(assetId)
  ).toEqual({ path: filename, uploaded: 1 });
});
