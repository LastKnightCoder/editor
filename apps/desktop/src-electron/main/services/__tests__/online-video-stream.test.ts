// @vitest-environment node
import { EventEmitter } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import Express from "express";
import log from "electron-log";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OnlineVideoStreamService, isHttpVideoUrl } from "../online-video-stream";

import { isHlsVideoUrl, rewriteHlsPlaylist } from "../online-video-hls";

vi.mock("electron-log", () => ({ default: { warn: vi.fn(), error: vi.fn() } }));

interface Harness {
  service: OnlineVideoStreamService;
  port: number;
  close: () => Promise<void>;
}

async function startHarness(options: {
  fetchImpl: typeof fetch;
  now?: () => number;
}): Promise<Harness> {
  const app = Express();
  const server = http.createServer(app);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const service = new OnlineVideoStreamService({
    fetchImpl: options.fetchImpl,
    port,
    now: options.now,
  });
  app.use("/video-stream", service.createRouter("http://localhost:5173"));
  return {
    service,
    port,
    close: async () => {
      service.closeAll();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

describe("online-video-stream", () => {
  let harness: Harness | undefined;

  afterEach(async () => {
    await harness?.close();
    harness = undefined;
  });

  it("rewriteHlsPlaylist 重写相对与绝对分片、变体清单和标签内 URI，拒绝非 HTTP 地址", () => {
    const registered: Array<{ url: string; playlist: boolean }> = [];
    const raw = [
      "#EXTM3U",
      '#EXT-X-KEY:METHOD=AES-128,URI="keys/enc.key",IV=0x1',
      '#EXT-X-MAP:URI="/init/fmp4.mp4"',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="zh",URI="audio/zh.m3u8"',
      "#EXT-X-STREAM-INF:BANDWIDTH=1200000",
      "720p/list.m3u8?token=abc",
      "#EXTINF:6.0,",
      "seg01.ts",
      "#EXTINF:6.0,",
      "https://other.cdn.test/seg02.ts",
      "#EXTINF:6.0,",
    ].join("\n");

    const out = rewriteHlsPlaylist(raw, "https://cdn.test/live/master.m3u8", (url, playlist) => {
      const idx = registered.push({ url, playlist });
      return `/video-stream/tok/res/${idx}${playlist ? ".m3u8" : ""}`;
    });

    expect(registered).toEqual([
      { url: "https://cdn.test/live/keys/enc.key", playlist: false },
      { url: "https://cdn.test/init/fmp4.mp4", playlist: false },
      { url: "https://cdn.test/live/audio/zh.m3u8", playlist: true },
      { url: "https://cdn.test/live/720p/list.m3u8?token=abc", playlist: true },
      { url: "https://cdn.test/live/seg01.ts", playlist: false },
      { url: "https://other.cdn.test/seg02.ts", playlist: false },
    ]);
    expect(out).toContain('URI="/video-stream/tok/res/1"');
    expect(out).toContain('URI="/video-stream/tok/res/2"');
    expect(out).toContain('URI="/video-stream/tok/res/3.m3u8"');
    expect(out).toContain("\n/video-stream/tok/res/4.m3u8\n");
    expect(out).toContain("\n/video-stream/tok/res/5\n");
    expect(out).toContain("\n/video-stream/tok/res/6\n");
    expect(isHttpVideoUrl("https://a.test/v.mp4")).toBe(true);
    expect(isHttpVideoUrl("file:///a.mp4")).toBe(false);
    expect(() =>
      rewriteHlsPlaylist("#EXTM3U\nfile:///etc/passwd", "https://cdn.test/a.m3u8", () => "")
    ).toThrow();
    expect(isHlsVideoUrl("https://a.test/live/index.m3u8?k=1")).toBe(true);
    expect(isHlsVideoUrl("https://a.test/v.mp4")).toBe(false);
  });

  it("渐进式 stream 透传 Range 与自定义请求头，支持 HEAD，关闭后立即返回 404", async () => {
    const payload = Buffer.from("0123456789abcdef");
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const headers = new Headers(init?.headers);
      expect(url).toBe("https://drive.test/movie.mp4");
      expect(headers.get("cookie")).toBe("sid=secret");
      expect(headers.get("referer")).toBe("https://drive.test/");
      expect(headers.get("host")).toBeNull();
      const range = headers.get("range");
      if (init?.method === "HEAD") {
        return new Response(null, {
          status: 200,
          headers: {
            "content-type": "video/mp4",
            "content-length": String(payload.byteLength),
            "accept-ranges": "bytes",
          },
        });
      }
      if (range === "bytes=4-7") {
        return new Response(payload.subarray(4, 8), {
          status: 206,
          headers: {
            "content-type": "video/mp4",
            "content-length": "4",
            "content-range": `bytes 4-7/${payload.byteLength}`,
            "accept-ranges": "bytes",
          },
        });
      }
      return new Response(payload, { status: 200 });
    });

    harness = await startHarness({ fetchImpl: fetchMock });
    const current = harness;
    expect(() =>
      current.service.openStream({ kind: "stream", stream: { url: "file:///etc/passwd" } })
    ).toThrow();

    const opened = harness.service.openStream({
      providerId: "cloud.drive",
      kind: "stream",
      stream: {
        url: "https://drive.test/movie.mp4",
        headers: {
          Cookie: "sid=secret",
          Referer: "https://drive.test/",
          Host: "spoofed.invalid",
        },
      },
      mimeType: "video/mp4",
    });

    const head = await fetch(opened.url, { method: "HEAD", headers: { Origin: "null" } });
    expect(head.status).toBe(200);
    expect(head.headers.get("accept-ranges")).toBe("bytes");
    expect(head.headers.get("cache-control")).toBe("no-store");
    expect(head.headers.get("access-control-allow-origin")).toBe("null");

    const partial = await fetch(opened.url, { headers: { Range: "bytes=4-7" } });
    expect(partial.status).toBe(206);
    expect(partial.headers.get("content-range")).toBe("bytes 4-7/16");
    expect(await partial.text()).toBe("4567");

    // 伪造或已关闭的会话令牌一律 404
    const bogus = await fetch(`http://127.0.0.1:${harness.port}/video-stream/nonexistent/media`);
    expect(bogus.status).toBe(404);
    harness.service.close(opened.sessionId);
    const afterClose = await fetch(opened.url);
    expect(afterClose.status).toBe(404);
  });

  it("HLS 会话重写嵌套清单并仅放行已登记资源，拒绝未登记资源路径（SSRF 边界）", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const headers = new Headers(init?.headers);
      expect(headers.get("cookie")).toBe("hls=1");
      if (url === "https://cdn.test/v/master.m3u8") {
        return new Response("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\n1080p/index.m3u8\n", {
          status: 200,
          headers: { "content-type": "application/vnd.apple.mpegurl" },
        });
      }
      if (url === "https://cdn.test/v/1080p/index.m3u8") {
        return new Response("#EXTM3U\n#EXTINF:5.0,\nchunk-1.ts\n", {
          status: 200,
          headers: { "content-type": "application/vnd.apple.mpegurl" },
        });
      }
      if (url === "https://cdn.test/v/1080p/chunk-1.ts") {
        return new Response(new Uint8Array([0x47, 0x40, 0x11]), {
          status: 200,
          headers: { "content-type": "video/mp2t" },
        });
      }
      return new Response("missing", { status: 404 });
    });

    harness = await startHarness({ fetchImpl: fetchMock });
    const opened = harness.service.openStream({
      kind: "hls",
      stream: { url: "https://cdn.test/v/master.m3u8", headers: { Cookie: "hls=1" } },
    });

    const masterRes = await fetch(opened.url);
    expect(masterRes.status).toBe(200);
    const masterBody = await masterRes.text();
    const variantPath = masterBody.split("\n").find(line => line.startsWith("/video-stream/"));
    expect(variantPath).toBeTruthy();

    const variantRes = await fetch(`http://127.0.0.1:${harness.port}${variantPath}`);
    expect(variantRes.status).toBe(200);
    const variantBody = await variantRes.text();
    const segPath = variantBody.split("\n").find(line => line.startsWith("/video-stream/"));
    expect(segPath).toBeTruthy();

    const segRes = await fetch(`http://127.0.0.1:${harness.port}${segPath}`);
    expect(segRes.status).toBe(200);
    expect(new Uint8Array(await segRes.arrayBuffer())).toEqual(new Uint8Array([0x47, 0x40, 0x11]));

    // 未在清单中登记过的资源 ID 一律 404
    const unregistered = await fetch(
      `http://127.0.0.1:${harness.port}/video-stream/${opened.sessionId}/res/999`
    );
    expect(unregistered.status).toBe(404);
  });

  it("上游 403 时静默刷新并合并并发刷新，冷却期内持续 403 不死循环且原样透出状态码", async () => {
    let clock = 100_000;
    let currentToken = "expired";
    let failAll = false;
    const refresh = vi.fn(async () => {
      currentToken = "fresh";
      return {
        stream: {
          url: "https://cdn.test/movie.mp4?t=fresh",
          headers: { Authorization: "Bearer fresh" },
        },
        expiresAt: clock + 60_000,
      };
    });

    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      if (failAll) return new Response("forbidden", { status: 403 });
      const auth = new Headers(init?.headers).get("authorization");
      if (String(url).includes("t=fresh") && auth === "Bearer fresh") {
        return new Response("ok-bytes", {
          status: 206,
          headers: { "content-range": "bytes 0-7/8", "content-type": "video/mp4" },
        });
      }
      expect(currentToken).toBe("expired");
      return new Response("expired", { status: 403 });
    });

    harness = await startHarness({ fetchImpl: fetchMock, now: () => clock });
    const opened = harness.service.openStream({
      kind: "stream",
      stream: {
        url: "https://cdn.test/movie.mp4?t=expired",
        headers: { Authorization: "Bearer expired" },
      },
      refresh,
    });

    // 两个并发 Range 请求都撞 403，后台只触发一次 refresh，两次请求均恢复成功
    const [r1, r2] = await Promise.all([
      fetch(opened.url, { headers: { Range: "bytes=0-7" } }),
      fetch(opened.url, { headers: { Range: "bytes=0-7" } }),
    ]);
    expect(r1.status).toBe(206);
    expect(r2.status).toBe(206);
    expect(await r1.text()).toBe("ok-bytes");
    expect(await r2.text()).toBe("ok-bytes");
    expect(refresh).toHaveBeenCalledTimes(1);

    // 冷却期（10s）内持续 403：不再重复刷新，干净返回 403（不退化为 502）
    failAll = true;
    clock += 2_000;
    const denied = await fetch(opened.url, { headers: { Range: "bytes=0-7" } });
    expect(denied.status).toBe(403);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("按 owner 隔离关闭权限，窗口销毁或提供方移除时释放会话并中止在途拉流", async () => {
    let upstreamSignal!: AbortSignal;
    let started!: () => void;
    const fetchStarted = new Promise<void>(resolve => {
      started = resolve;
    });
    const fetchMock = vi.fn<typeof fetch>((_url, init) => {
      const signal = init?.signal;
      if (!signal) throw new Error("missing upstream signal");
      upstreamSignal = signal;
      started();
      return new Promise<Response>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        });
      });
    });

    harness = await startHarness({ fetchImpl: fetchMock });
    const ownerA = Object.assign(new EventEmitter(), { id: 101 });
    const ownerB = Object.assign(new EventEmitter(), { id: 202 });

    const s1 = harness.service.openStream({
      owner: ownerA as never,
      providerId: "cloud.a",
      kind: "stream",
      stream: { url: "https://cdn.test/slow.mp4" },
    });
    const s2 = harness.service.openStream({
      owner: ownerB as never,
      providerId: "cloud.b",
      kind: "stream",
      stream: { url: "https://cdn.test/other.mp4" },
    });

    // 非 owner 不能关闭他人会话
    expect(harness.service.close(s1.sessionId, ownerB.id)).toBe(false);
    expect(harness.service.size).toBe(2);

    // 启动一个挂起的请求，随后移除 provider 应立即中止上游 fetch 并清理会话
    const pendingReq = fetch(s1.url).catch(() => null);
    await fetchStarted;
    harness.service.closeProvider("cloud.a");
    expect(upstreamSignal.aborted).toBe(true);
    expect(harness.service.size).toBe(1);
    await pendingReq;

    // 窗口销毁自动清理其名下剩余会话
    ownerB.emit("destroyed");
    expect(harness.service.size).toBe(0);
    expect(harness.service.close(s2.sessionId, ownerB.id)).toBe(false);
  });

  it("清单不能引入私网、本机或非 HTTP 资源，重定向也不能越过目的地址检查", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    harness = await startHarness({ fetchImpl: fetchMock });
    for (const url of [
      "http://127.1/a",
      "http://[::1]/a",
      "http://[::ffff:127.0.0.1]/a",
      "http://169.254.169.254/a",
    ]) {
      expect(() => harness?.service.openStream({ kind: "stream", stream: { url } })).toThrow();
    }
    const opened = harness.service.openStream({
      kind: "hls",
      stream: { url: "https://cdn.test/master.m3u8" },
    });
    for (const url of ["http://192.168.1.1/key", "file:///etc/passwd", "http://localhost/key"]) {
      fetchMock.mockResolvedValueOnce(
        new Response(`#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="${url}"\n`)
      );
      expect((await fetch(opened.url)).status).toBe(502);
    }
    const progressive = harness.service.openStream({
      kind: "stream",
      stream: { url: "https://cdn.test/v.mp4" },
    });
    for (const location of [
      "http://10.0.0.1/private",
      "file:///etc/passwd",
      "https://user:password@cdn.test/v",
      "http://cdn.test/downgrade",
    ]) {
      fetchMock.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location } }));
      expect((await fetch(progressive.url)).status).toBe(502);
    }
    // 每次只访问获授权的根来源，恶意目标从未进入传输层。
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
      ...Array(3).fill("https://cdn.test/master.m3u8"),
      ...Array(4).fill("https://cdn.test/v.mp4"),
    ]);
  });

  it("跨源分片及逐跳重定向不继承凭据，重定向后的地址仍正确解析相对分片", async () => {
    const seen = new Map<string, Headers>();
    const fetchMock = vi.fn<typeof fetch>(async (value, options) => {
      const url = String(value);
      seen.set(url, new Headers(options?.headers));
      expect(options?.redirect).toBe("manual");
      if (url === "https://cdn.test/master.m3u8")
        return new Response(null, {
          status: 302,
          headers: { location: "https://other.test/path/list" },
        });
      if (url === "https://other.test/path/list")
        return new Response("#EXTM3U\n#EXTINF:1,\nsegment.ts\n");
      return new Response("segment");
    });
    harness = await startHarness({ fetchImpl: fetchMock });
    const opened = harness.service.openStream({
      kind: "hls",
      stream: {
        url: "https://cdn.test/master.m3u8",
        headers: {
          Cookie: "secret",
          Authorization: "Bearer secret",
          "X-Api-Key": "secret",
          Referer: "https://cdn.test/?secret=1",
        },
      },
    });
    const text = await (await fetch(opened.url)).text();
    const resource = text.split("\n").find(line => line.startsWith("/video-stream/"));
    if (!resource) throw new Error("缺少改写后的分片");
    expect(await (await fetch(`http://127.0.0.1:${harness.port}${resource}`)).text()).toBe(
      "segment"
    );
    expect(seen.get("https://cdn.test/master.m3u8")?.get("cookie")).toBe("secret");
    for (const url of ["https://other.test/path/list", "https://other.test/path/segment.ts"])
      for (const name of ["cookie", "authorization", "x-api-key", "referer"])
        expect(seen.get(url)?.get(name)).toBeNull();
  });

  it.each(["403", "expiresAt"])(
    "%s 刷新后，已签发的嵌套清单和并发分片地址继续读取新签名",
    async reason => {
      let clock = 100_000;
      let expired = false;
      const requests: string[] = [];
      const fetchMock = vi.fn<typeof fetch>(async value => {
        const url = String(value);
        requests.push(url);
        const token = url.includes("new") ? "new" : "old";
        if (expired && token === "old") return new Response(null, { status: 403 });
        if (url.includes("master"))
          return new Response(
            `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\n${token}/variant?sig=${token}\n`
          );
        if (url.includes("variant"))
          return new Response(
            `#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:12\n#EXTINF:6,\nsegment.ts?sig=${token}\n`
          );
        return new Response(`bytes-${token}`);
      });
      const refresh = vi.fn(async () => ({
        stream: { url: "https://cdn.test/master.m3u8?sig=new" },
        expiresAt: clock + 100_000,
      }));
      harness = await startHarness({ fetchImpl: fetchMock, now: () => clock });
      const opened = harness.service.openStream({
        kind: "hls",
        stream: { url: "https://cdn.test/master.m3u8?sig=old" },
        expiresAt: clock + 100_000,
        refresh,
      });
      const childOf = async (url: string) => {
        const text = await (await fetch(url)).text();
        const child = text.split("\n").find(line => line.startsWith("/video-stream/"));
        if (!child) throw new Error("缺少清单资源");
        return `http://127.0.0.1:${harness?.port}${child}`;
      };
      const variant = await childOf(opened.url);
      const segment = await childOf(variant);
      expired = true;
      if (reason === "expiresAt") clock += 90_000;
      const responses = await Promise.all([fetch(segment), fetch(segment)]);
      expect(await Promise.all(responses.map(response => response.text()))).toEqual([
        "bytes-new",
        "bytes-new",
      ]);
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(await childOf(opened.url)).toBe(variant);
      expect(await childOf(variant)).toBe(segment);
      expect(requests).toContain("https://cdn.test/new/segment.ts?sig=new");
    }
  );

  it("上游诊断包含鉴权头或签名地址时，日志不记录这些内容", async () => {
    vi.mocked(log.warn).mockClear();
    const fetchMock = vi.fn<typeof fetch>(async (_url, options) => {
      new Headers(options?.headers);
      throw new Error("https://cdn.test/?signature=synthetic-private-query");
    });
    harness = await startHarness({ fetchImpl: fetchMock });
    const opened = harness.service.openStream({
      kind: "stream",
      stream: {
        url: "https://cdn.test/v.mp4?signature=synthetic-private-query",
        headers: { Authorization: "Bearer synthetic-private-header\ninvalid" },
      },
    });
    expect((await fetch(opened.url)).status).toBe(502);
    expect(log.warn).toHaveBeenCalled();
    const logs = JSON.stringify(vi.mocked(log.warn).mock.calls);
    expect(logs).not.toContain("synthetic-private");
    expect(logs).not.toContain(opened.sessionId);
  });

  it("播放器断开请求时中止上游，不需要等待窗口或整个会话关闭", async () => {
    let start!: () => void;
    let aborted!: () => void;
    const started = new Promise<void>(resolve => {
      start = resolve;
    });
    const stopped = new Promise<void>(resolve => {
      aborted = resolve;
    });
    const fetchMock = vi.fn<typeof fetch>(async (_url, options) => {
      const signal = options?.signal;
      if (!signal) throw new Error("缺少取消信号");
      start();
      return new Promise<Response>((_resolve, reject) =>
        signal.addEventListener(
          "abort",
          () => {
            aborted();
            reject(signal.reason);
          },
          { once: true }
        )
      );
    });
    harness = await startHarness({ fetchImpl: fetchMock });
    const opened = harness.service.openStream({
      kind: "stream",
      stream: { url: "https://cdn.test/slow.mp4" },
    });
    const controller = new AbortController();
    const request = fetch(opened.url, { signal: controller.signal }).catch(() => null);
    await started;
    controller.abort();
    await stopped;
    await request;
    expect(harness.service.size).toBe(1);
  });

  it("BYTERANGE 的连续区间沿用同一资源地址并透传各自 Range", async () => {
    const ranges: string[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (url, options) => {
      if (String(url).includes("master"))
        return new Response(
          "#EXTM3U\n#EXTINF:1,\n#EXT-X-BYTERANGE:4@0\nmedia.ts\n#EXTINF:1,\n#EXT-X-BYTERANGE:4\nmedia.ts\n#EXT-X-ENDLIST\n"
        );
      const range = new Headers(options?.headers).get("range");
      if (!range) throw new Error("缺少区间");
      ranges.push(range);
      return new Response(range === "bytes=0-3" ? "0123" : "4567", {
        status: 206,
        headers: { "content-range": range === "bytes=0-3" ? "bytes 0-3/8" : "bytes 4-7/8" },
      });
    });
    harness = await startHarness({ fetchImpl: fetchMock });
    const opened = harness.service.openStream({
      kind: "hls",
      stream: { url: "https://cdn.test/master.m3u8" },
    });
    const text = await (await fetch(opened.url)).text();
    const urls = text.split("\n").filter(line => line.startsWith("/video-stream/"));
    expect(urls).toHaveLength(2);
    expect(urls[0]).toBe(urls[1]);
    const segment = `http://127.0.0.1:${harness.port}${urls[0]}`;
    expect(await (await fetch(segment, { headers: { Range: "bytes=0-3" } })).text()).toBe("0123");
    expect(await (await fetch(segment, { headers: { Range: "bytes=4-7" } })).text()).toBe("4567");
    expect(ranges).toEqual(["bytes=0-3", "bytes=4-7"]);
  });
});
