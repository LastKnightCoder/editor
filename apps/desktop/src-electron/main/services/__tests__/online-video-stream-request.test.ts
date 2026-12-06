// @vitest-environment node
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { gzipSync } from "node:zlib";
import { beforeEach, expect, it, vi } from "vitest";
import {
  requestVideoStream,
  fetchMediaStream,
  type VideoStreamFetch,
} from "../online-video-stream-request";

const wire = vi.hoisted(() => ({
  lookup: vi.fn(),
  request: vi.fn(),
  payload: Buffer.from(""),
  headers: {} as Record<string, string>,
}));
vi.mock("node:dns/promises", () => ({ lookup: wire.lookup }));
vi.mock("node:http", () => ({ request: wire.request }));
vi.mock("node:https", () => ({ request: wire.request }));

beforeEach(() => {
  vi.clearAllMocks();
  wire.payload = Buffer.from("media bytes");
  wire.headers = {};
  wire.lookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  wire.request.mockImplementation((_url, _options, receive) => {
    const outgoing = Object.assign(new EventEmitter(), {
      setTimeout: vi.fn(),
      destroy: vi.fn(),
      end: () => {
        const incoming = Object.assign(new PassThrough(), {
          statusCode: 200,
          headers: wire.headers,
        });
        receive(incoming);
        incoming.end(wire.payload);
      },
    });
    return outgoing;
  });
});

const options = () => ({
  method: "GET" as const,
  redirect: "manual" as const,
  signal: new AbortController().signal,
  headers: {},
});

it("DNS 包含私网地址时拒绝建立连接，不能只检查其中一个公网结果", async () => {
  wire.lookup.mockResolvedValue([
    { address: "93.184.216.34", family: 4 },
    { address: "127.0.0.1", family: 4 },
  ]);
  await expect(requestVideoStream("https://cdn.test/v.mp4", options())).rejects.toMatchObject({
    code: "destination",
  });
  expect(wire.request).not.toHaveBeenCalled();
});

it("连接固定到校验过的地址，下一次 DNS 变为私网时拒绝再次连接", async () => {
  const response = await requestVideoStream("https://cdn.test/v.mp4", options());
  await response.body?.cancel();
  wire.lookup.mockResolvedValue([{ address: "10.0.0.1", family: 4 }]);
  const connect = wire.request.mock.calls[0][1];
  const connected = vi.fn();
  connect.lookup("cdn.test", {}, connected);
  expect(connected).toHaveBeenCalledWith(null, "93.184.216.34", 4);
  await expect(requestVideoStream("https://cdn.test/v.mp4", options())).rejects.toMatchObject({
    code: "destination",
  });
  expect(wire.request).toHaveBeenCalledTimes(1);
});

it("压缩清单解码后删除压缩长度，取消在途读取也能回收流", async () => {
  const playlist = "#EXTM3U\n#EXTINF:1,\npart.ts\n";
  wire.payload = gzipSync(Buffer.from(playlist));
  wire.headers = { "content-encoding": "gzip", "content-length": String(wire.payload.length) };
  const response = await requestVideoStream("https://cdn.test/master.m3u8", options());
  expect(response.headers.get("content-length")).toBeNull();
  expect(response.headers.get("content-encoding")).toBeNull();
  expect(await new Response(response.body).text()).toBe(playlist);
  const cancelled = await requestVideoStream("https://cdn.test/master.m3u8", options());
  await cancelled.body?.cancel();
});

it("下载与播放逐跳校验目标，跨源跳转不转发任何来源凭证", async () => {
  const transport = vi.fn<VideoStreamFetch>();
  transport.mockResolvedValueOnce(
    new Response(null, { status: 302, headers: { location: "https://other.test/audio" } })
  );
  transport.mockResolvedValueOnce(new Response("audio"));
  const response = await fetchMediaStream(
    {
      url: "https://cdn.test/audio",
      headers: {
        Cookie: "sid=synthetic",
        Authorization: "Bearer synthetic",
        "X-API-Key": "synthetic",
      },
    },
    { signal: new AbortController().signal, fetchImpl: transport }
  );
  expect(transport.mock.calls[0][1].headers).toMatchObject({
    cookie: "sid=synthetic",
    authorization: "Bearer synthetic",
    "x-api-key": "synthetic",
  });
  const forwarded = transport.mock.calls[1][1].headers;
  expect(forwarded.cookie).toBeUndefined();
  expect(forwarded.authorization).toBeUndefined();
  expect(forwarded["x-api-key"]).toBeUndefined();
  await response.body?.cancel();
  transport.mockClear();
  await expect(
    fetchMediaStream(
      { url: "http://127.0.0.1/audio" },
      { signal: new AbortController().signal, fetchImpl: transport }
    )
  ).rejects.toMatchObject({ code: "destination" });
  expect(transport).not.toHaveBeenCalled();
  transport.mockResolvedValueOnce(
    new Response(null, { status: 302, headers: { location: "http://cdn.test/audio" } })
  );
  await expect(
    fetchMediaStream(
      { url: "https://cdn.test/audio" },
      { signal: new AbortController().signal, fetchImpl: transport }
    )
  ).rejects.toMatchObject({ code: "destination" });
});
