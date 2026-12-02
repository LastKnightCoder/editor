// @vitest-environment node
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SHARE_OMITTED_NODE_TYPE, SHARE_RESOURCE_SCHEME } from "@tau/share-cloudflare/contracts";
import { buildShareSnapshot } from "../snapshot";

vi.mock("electron");

const directories: string[] = [];
afterEach(() =>
  directories.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true }))
);

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from("pixels"),
]);

describe("公开分享快照", () => {
  it("本地图片改写为平台资源地址并收集字节，外链原样保留，本地视频替换为占位并记入 omitted", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "share-snapshot-"));
    directories.push(dir);
    const imagePath = path.join(dir, "土地出让收入走势.png");
    const videoPath = path.join(dir, "课堂录像.mp4");
    writeFileSync(imagePath, PNG);
    writeFileSync(videoPath, Buffer.from("video"));
    const content = [
      { type: "image", url: imagePath, children: [{ type: "formatted", text: "" }] },
      {
        type: "image",
        url: "https://img.example.com/a.png",
        children: [{ type: "formatted", text: "" }],
      },
      { type: "video", src: videoPath, children: [{ type: "formatted", text: "" }] },
    ];

    const built = await buildShareSnapshot({
      contentType: "article",
      title: "《置身事内》读书笔记",
      content,
      resourceContext: { directory: dir, home: dir, locationId: "test" },
      plugins: [],
      uploadPlugins: new Set(),
      now: 1,
    });

    const digest = createHash("sha256").update(PNG).digest("hex");
    const [local, external, video] = built.snapshot.content as Record<string, unknown>[];
    expect(local.url).toBe(SHARE_RESOURCE_SCHEME + digest);
    expect(external.url).toBe("https://img.example.com/a.png");
    expect(video).toMatchObject({
      type: SHARE_OMITTED_NODE_TYPE,
      kind: "media",
      label: "课堂录像.mp4",
    });
    expect(built.snapshot.omitted).toEqual([{ kind: "media", label: "课堂录像.mp4" }]);
    expect(built.unsupported).toEqual([
      expect.objectContaining({ label: "课堂录像.mp4", reason: "video" }),
    ]);

    expect(built.declarations.resources).toEqual([
      { sha256: digest, size: PNG.length, mediaType: "image/png" },
    ]);
    expect(Buffer.from(built.resources[0].bytes).equals(PNG)).toBe(true);
    expect(built.external.hosts).toEqual(["img.example.com"]);
    // 快照对象的摘要与上传字节一致；原正文不被改写。
    expect(built.snapshotObject.sha256).toBe(
      createHash("sha256").update(built.snapshotObject.bytes).digest("hex")
    );
    expect(content[0].url).toBe(imagePath);
  });

  // 「正文有修改」按比较摘要判断；createdAt 每次生成都不同，不能让未改动的文档显示有修改。
  it("只改 createdAt 时比较摘要相同，改动正文后不同", async () => {
    const paragraph = (text: string) => [
      { type: "paragraph", children: [{ type: "formatted", text }] },
    ];
    const build = (text: string, now: number) =>
      buildShareSnapshot({
        contentType: "card",
        title: "费曼学习法实践记录",
        content: paragraph(text),
        plugins: [],
        uploadPlugins: new Set(),
        now,
      });

    const published = await build("用自己的话讲给别人听", 1);
    const regenerated = await build("用自己的话讲给别人听", 2);
    const edited = await build("用自己的话讲给外行听", 2);

    expect(regenerated.snapshotObject.sha256).not.toBe(published.snapshotObject.sha256);
    expect(regenerated.contentSha256).toBe(published.contentSha256);
    expect(edited.contentSha256).not.toBe(published.contentSha256);
  });
});
