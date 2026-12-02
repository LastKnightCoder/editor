import AdmZip from "adm-zip";
import { describe, expect, it } from "vitest";
import { buildPublish, claim, registerDevice, sha256, testEnvironment } from "./testing";

const MAIN = "module.exports = { editorExtensions: [] };";

function centerRelease(
  { center, centerReleases }: ReturnType<typeof testEnvironment>,
  extra: { files?: Record<string, string>; manifest?: Record<string, unknown> } = {},
  id = "tau.chart",
  version = "1.0.0"
) {
  const zip = new AdmZip();
  const files = { "main.js": MAIN, ...extra.files };
  const integrity = Object.fromEntries(
    Object.entries(files).map(([path, content]) => [path, sha256(content)])
  );
  const manifest = { id, version, main: "main.js", integrity, ...extra.manifest };
  zip.addFile(`${id}/manifest.json`, Buffer.from(JSON.stringify(manifest)));
  for (const [path, content] of Object.entries(files))
    zip.addFile(`${id}/${path}`, Buffer.from(content));
  const bytes = zip.toBuffer();
  const key = `${id}/${version}/${sha256(bytes)}.zip`;
  centerReleases.objects.set(key, { bytes: new Uint8Array(bytes) });
  center.prepare("INSERT INTO plugins(id) VALUES(?)").run(id);
  center
    .prepare(
      "INSERT INTO releases(id,plugin_id,version,object_key,sha256,state) VALUES(?,?,?,?,?,'published')"
    )
    .run("r1", id, version, key, sha256(bytes));
}

describe("中心插件核验", () => {
  it("只有与中心发行字节一致的声明才被认作中心插件，并由分享入口按摘要分发", async () => {
    const environment = testEnvironment();
    centerRelease(environment);
    const device = await registerDevice(environment.env);
    const space = await claim(device, "library-1");
    const plan = buildPublish({
      space,
      source: { kind: "article", sourceId: "library-1", entityId: "e" },
    });
    const declaration = {
      source: "center",
      id: "tau.chart",
      version: "1.0.0",
      nodeTypes: ["chart"],
    };
    const forged = await device.call("POST", `/api/v1/spaces/${space}/publishes`, {
      ...plan.body,
      plugins: [{ ...declaration, mainSha256: sha256("伪造的入口") }],
    });
    expect(forged.data.unresolvedPlugins.map((item: { id: string }) => item.id)).toEqual([
      "tau.chart",
    ]);
    await device.call("DELETE", `/api/v1/publishes/${forged.data.publishId}`);

    const snapshot = JSON.parse(
      new TextDecoder().decode(plan.objects.get(plan.body.snapshot.sha256)!.bytes)
    );
    snapshot.plugins = [
      { source: "center", id: "tau.chart", version: "1.0.0", mainSha256: sha256(MAIN) },
    ];
    const bytes = new TextEncoder().encode(JSON.stringify(snapshot));
    const prepared = await device.call("POST", `/api/v1/spaces/${space}/publishes`, {
      ...plan.body,
      operationId: "center-op-2",
      snapshot: { sha256: sha256(bytes), size: bytes.byteLength },
      plugins: [{ ...declaration, mainSha256: sha256(MAIN) }],
    });
    expect(prepared.data.unresolvedPlugins).toEqual([]);
    await device.call(
      "PUT",
      `/api/v1/publishes/${prepared.data.publishId}/objects/${sha256(bytes)}`,
      bytes,
      { "Content-Type": "application/json" }
    );
    const committed = await device.call(
      "POST",
      `/api/v1/publishes/${prepared.data.publishId}/commit`
    );
    // 中心插件不计入用户额度。
    expect(committed.data.usage.usedBytes).toBe(bytes.byteLength);
    const read = await device.call("GET", `/api/v1/public/shares/${committed.data.shareId}`);
    const [renderer] = read.data.pluginRenderers;
    const entry = await device.call("GET", renderer.entry);
    expect(sha256(entry.text)).toBe(renderer.manifest.integrity[renderer.manifest.main]);
  });

  it("manifest 声明的运行时文件经分享入口分发；后台入口与越界路径不可取", async () => {
    const environment = testEnvironment();
    const files = {
      "fonts/math.woff2": "woff2-bytes",
      "engine.wasm": "wasm-bytes",
      "backend.js": "require('fs')",
    };
    centerRelease(environment, { files, manifest: { backend: { entry: "backend.js" } } });
    const device = await registerDevice(environment.env);
    const space = await claim(device, "library-1");
    const plan = buildPublish({
      space,
      source: { kind: "article", sourceId: "library-1", entityId: "e" },
    });
    const snapshot = JSON.parse(
      new TextDecoder().decode(plan.objects.get(plan.body.snapshot.sha256)!.bytes)
    );
    snapshot.plugins = [
      { source: "center", id: "tau.chart", version: "1.0.0", mainSha256: sha256(MAIN) },
    ];
    const bytes = new TextEncoder().encode(JSON.stringify(snapshot));
    const prepared = await device.call("POST", `/api/v1/spaces/${space}/publishes`, {
      ...plan.body,
      snapshot: { sha256: sha256(bytes), size: bytes.byteLength },
      plugins: [
        {
          source: "center",
          id: "tau.chart",
          version: "1.0.0",
          mainSha256: sha256(MAIN),
          nodeTypes: ["chart"],
        },
      ],
    });
    expect(prepared.data.unresolvedPlugins).toEqual([]);
    await device.call(
      "PUT",
      `/api/v1/publishes/${prepared.data.publishId}/objects/${sha256(bytes)}`,
      bytes,
      { "Content-Type": "application/json" }
    );
    const committed = await device.call(
      "POST",
      `/api/v1/publishes/${prepared.data.publishId}/commit`
    );
    const root = (
      await device.call("GET", `/api/v1/public/shares/${committed.data.shareId}`)
    ).data.pluginRenderers[0].entry.replace(/main\.js$/, "");
    const font = await device.call("GET", `${root}fonts/math.woff2`);
    expect(font.status).toBe(200);
    expect(font.headers.get("Content-Type")).toBe("font/woff2");
    expect(font.text).toBe(files["fonts/math.woff2"]);
    expect((await device.call("GET", `${root}engine.wasm`)).headers.get("Content-Type")).toBe(
      "application/wasm"
    );
    expect((await device.call("GET", `${root}backend.js`)).status).toBe(404);
    // 编码过的分隔符与 `..` 在路由解码后才出现，必须在服务端拒绝。
    for (const escape of [
      "fonts%2F..%2F..%2Fmanifest.json",
      "%2E%2E%2Fmanifest.json",
      "fonts%5Cmath.woff2",
    ])
      expect((await device.call("GET", root + escape)).status).toBe(400);
  });
});
