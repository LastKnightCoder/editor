import { onlineVideoPlaybackKey, buildOnlineVideoMeta } from "@/types/online-video";
import { onlineAudioPlaybackKey, buildOnlineAudioMeta } from "@/types/online-audio";
import { expect, it, vi } from "vitest";
import type {
  PluginContext,
  VideoInstance,
  VideoPickerProps,
  VideoProviderDefinition,
} from "@tau/plugins";
import { RendererVideoRegistry, validateVideoPickerSelection } from "../video-registry";
import { RendererAudioRegistry, validateAudioPickerSelection } from "../audio-registry";

const Picker = (_props: VideoPickerProps) => null;

const context = (pluginId: string, controller = new AbortController()) =>
  ({ pluginId, signal: controller.signal }) as unknown as PluginContext;

const instance = (overrides: Partial<VideoInstance> = {}): VideoInstance => ({
  matches: url => url.includes("a.test"),
  resolveUrl: async () => ({
    title: " 标题 ",
    cover: undefined,
    url: "https://a.test/1",
    ref: { id: "1", q: 80 },
  }),
  cacheKey: ref => `${ref.id}-${ref.q}`,
  getPlayback: async () => ({
    kind: "split",
    video: {
      url: "https://cdn.test/v",
      headers: { Referer: "https://a.test" },
    },
    audio: { url: "https://cdn.test/a" },
  }),
  ...overrides,
});

const definition = (
  id: string,
  create: VideoProviderDefinition["create"],
  overrides: Partial<VideoProviderDefinition> = {}
): VideoProviderDefinition => ({
  id,
  name: id,
  picker: Picker,
  create,
  ...overrides,
});

it("按当前配置创建实例，支持可选链接匹配与解析并返回校验后的结果副本", async () => {
  const configs: Record<string, unknown> = { "a.video": { token: "t" } };
  const create = vi.fn(() => instance());
  const registry = new RendererVideoRegistry(id => configs[id] as never);
  const changed = vi.fn();
  registry.onChange(changed);
  registry.register(context("a.video"), definition("a.video", create, { pickerSize: "lg" }));
  // 纯目录选片提供方无需实现 matches / resolveUrl
  registry.register(
    context("b.video"),
    definition("b.video", () => ({
      cacheKey: ref => String(ref.id),
      getPlayback: async () => ({ kind: "stream", stream: { url: "https://cdn.test/s.mp4" } }),
    }))
  );
  expect(changed).toHaveBeenCalledTimes(2);
  expect(registry.state()).toMatchObject({ ready: false });
  registry.markReady();
  expect(changed).toHaveBeenCalledTimes(3);
  expect(registry.state().providers.map(item => item.id)).toEqual(["a.video", "b.video"]);
  expect(registry.getRegistration("a.video")?.definition.pickerSize).toBe("lg");
  expect(await registry.execute({ kind: "match", url: "https://a.test/1" })).toBe("a.video");
  expect(await registry.execute({ kind: "match", url: "https://c.test/1" })).toBeNull();
  expect(create).toHaveBeenCalledWith({ token: "t" });

  const resolved = await registry.execute({
    kind: "resolveUrl",
    pluginId: "a.video",
    url: "https://a.test/1",
  });
  expect(resolved).toEqual({
    title: "标题",
    url: "https://a.test/1",
    ref: { id: "1", q: 80 },
  });
  await expect(
    registry.execute({ kind: "resolveUrl", pluginId: "b.video", url: "https://b.test/1" })
  ).rejects.toThrow();

  expect(
    await registry.execute({
      kind: "cacheKey",
      pluginId: "a.video",
      ref: { id: "1", q: 80 },
    })
  ).toBe("1-80");
  expect(
    await registry.execute({
      kind: "playback",
      pluginId: "a.video",
      ref: { id: "1" },
    })
  ).toMatchObject({
    kind: "split",
    video: { headers: { Referer: "https://a.test" } },
  });
});

it("拒绝无效结果、未注册或已停用的提供方", async () => {
  const registry = new RendererVideoRegistry(() => ({}));
  const controller = new AbortController();
  registry.register(
    context("bad.video", controller),
    definition("bad.video", () =>
      instance({
        resolveUrl: async () => ({ title: "x" }) as never,
        getPlayback: async () => ({ kind: "file" }) as never,
        cacheKey: () => "",
      })
    )
  );
  await expect(
    registry.execute({ kind: "resolveUrl", pluginId: "bad.video", url: "u" })
  ).rejects.toThrow();
  await expect(
    registry.execute({ kind: "playback", pluginId: "bad.video", ref: {} })
  ).rejects.toThrow("播放源无效");
  await expect(
    registry.execute({ kind: "cacheKey", pluginId: "bad.video", ref: {} })
  ).rejects.toThrow("缓存身份无效");
  await expect(registry.execute({ kind: "cacheKey", pluginId: "none", ref: {} })).rejects.toThrow(
    "安装并启用"
  );
  controller.abort();
  expect(registry.getRegistration("bad.video")).toBeUndefined();
  await expect(
    registry.execute({ kind: "cacheKey", pluginId: "bad.video", ref: {} })
  ).rejects.toThrow("安装并启用");
});

it("调用中插件停用或调用方取消时立即结束，注销后不再列出", async () => {
  const registry = new RendererVideoRegistry(() => ({}));
  const lifetime = new AbortController();
  let pluginSignal!: AbortSignal;
  const handle = registry.register(
    context("slow.video", lifetime),
    definition("slow.video", () =>
      instance({
        getPlayback: (_ref, signal) => {
          pluginSignal = signal;
          return new Promise(() => undefined);
        },
      })
    )
  );
  const call = new AbortController();
  const pending = registry.execute(
    { kind: "playback", pluginId: "slow.video", ref: {} },
    call.signal
  );
  await Promise.resolve();
  call.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(pluginSignal.aborted).toBe(true);
  const second = registry.execute({
    kind: "playback",
    pluginId: "slow.video",
    ref: {},
  });
  await Promise.resolve();
  lifetime.abort();
  await expect(second).rejects.toMatchObject({ name: "AbortError" });
  await handle.dispose();
  expect(registry.state().providers).toEqual([]);
  expect(registry.listRegistrations()).toEqual([]);
});

it("字幕为可选能力，空结果返回 null，有效字幕按时间排序并复制", async () => {
  const registry = new RendererVideoRegistry(() => ({}));
  const captions = {
    language: "zh",
    segments: [
      { text: " 第二句 ", start: 2000, end: 3000 },
      { text: "第一句", start: 0, end: 1000 },
    ],
  };
  const getCaptions = vi.fn(async () => captions);
  registry.register(
    context("a.video"),
    definition("a.video", () => instance())
  );
  expect(await registry.execute({ kind: "captions", pluginId: "a.video", ref: {} })).toBeNull();
  registry.register(
    context("b.video"),
    definition("b.video", () => instance({ getCaptions }))
  );
  const result = await registry.execute({
    kind: "captions",
    pluginId: "b.video",
    ref: { id: "1" },
  });
  expect(result).toEqual({
    language: "zh",
    segments: [
      { text: "第一句", start: 0, end: 1000 },
      { text: "第二句", start: 2000, end: 3000 },
    ],
  });
  expect(result?.segments[0]).not.toBe(captions.segments[1]);
  getCaptions.mockResolvedValue({ language: "zh", segments: [] });
  expect(await registry.execute({ kind: "captions", pluginId: "b.video", ref: {} })).toBeNull();
  getCaptions.mockResolvedValue({
    language: "zh",
    segments: [{ text: "错", start: 10, end: 5 }],
  });
  await expect(
    registry.execute({ kind: "captions", pluginId: "b.video", ref: {} })
  ).rejects.toThrow("时间戳");
});

it("停用字幕提供方后拒绝迟到结果", async () => {
  const registry = new RendererVideoRegistry(() => ({}));
  const lifetime = new AbortController();
  let finish!: (value: null) => void;
  registry.register(
    context("a.video", lifetime),
    definition("a.video", () =>
      instance({
        getCaptions: () =>
          new Promise(resolve => {
            finish = resolve;
          }),
      })
    )
  );
  const result = registry.execute({
    kind: "captions",
    pluginId: "a.video",
    ref: {},
  });
  await Promise.resolve();
  lifetime.abort();
  finish(null);
  await expect(result).rejects.toMatchObject({ name: "AbortError" });
});

it("validateVideoPickerSelection 校验并深拷贝提交结果，单选模式仅保留首项", () => {
  const rawRef = { id: "f1", quality: 80 };
  const multi = validateVideoPickerSelection(
    {
      groupTitle: " 科幻合集 ",
      items: [
        { title: " 星际穿越 ", cover: "https://img/1", ref: rawRef },
        { title: "降临", url: "https://drive/2", ref: { id: "f2" } },
      ],
    },
    true
  );
  expect(multi).toEqual({
    groupTitle: "科幻合集",
    items: [
      { title: "星际穿越", cover: "https://img/1", ref: { id: "f1", quality: 80 } },
      { title: "降临", url: "https://drive/2", ref: { id: "f2" } },
    ],
  });
  expect(multi.items[0].ref).not.toBe(rawRef);

  const single = validateVideoPickerSelection(
    {
      items: [
        { title: "A", ref: { id: "a" } },
        { title: "B", ref: { id: "b" } },
      ],
    },
    false
  );
  expect(single.items).toEqual([{ title: "A", ref: { id: "a" } }]);

  expect(() => validateVideoPickerSelection({ items: [] }, true)).toThrow();
  expect(() => validateVideoPickerSelection({ items: [{ title: "缺ref" }] }, true)).toThrow();
});

it("校验 stream 与 hls 流式播放源，拒绝非 HTTP 地址并忽略非法过期时间", async () => {
  const registry = new RendererVideoRegistry(() => ({}));
  let nextSource: unknown;
  registry.register(
    context("stream.video"),
    definition("stream.video", () => instance({ getPlayback: async () => nextSource as never }))
  );
  const run = () =>
    registry.execute({ kind: "playback", pluginId: "stream.video", ref: { id: "1" } });

  nextSource = {
    kind: "stream",
    stream: {
      url: "https://cdn.test/movie.mp4",
      headers: { Cookie: "sid=1", Referer: "https://drive.test/" },
    },
    mimeType: "video/mp4",
    expiresAt: 1_900_000_000_000,
  };
  expect(await run()).toEqual(nextSource);

  nextSource = {
    kind: "hls",
    stream: { url: "https://cdn.test/master.m3u8" },
    expiresAt: 1_900_000_000_000,
  };
  expect(await run()).toEqual(nextSource);

  nextSource = { kind: "stream", stream: { url: "file:///etc/passwd" } };
  await expect(run()).rejects.toThrow("播放源无效");

  nextSource = { kind: "hls", stream: { url: "javascript:alert(1)" } };
  await expect(run()).rejects.toThrow("播放源无效");

  nextSource = { kind: "stream", stream: { url: "https://cdn.test/v.mp4" }, expiresAt: -1 };
  expect(await run()).toEqual({
    kind: "stream",
    stream: { url: "https://cdn.test/v.mp4" },
  });
});

it("音频注册表按配置创建实例、校验选音提交与带请求头/过期时间的播放源", async () => {
  const configs: Record<string, unknown> = { "drive.audio": { token: "t1" } };
  const registry = new RendererAudioRegistry(id => (configs[id] ?? {}) as never);
  registry.register(context("drive.audio"), {
    id: "drive.audio",
    name: "音频源",
    picker: () => null,
    create: config => ({
      getPlayback: async ref => ({
        url: `https://cdn.test/${String(ref.fid)}.m4a`,
        headers: {
          Authorization: `Bearer ${String((config as Record<string, unknown>).token)}`,
        },
        mimeType: "audio/mp4",
        expiresAt: 1_900_000_000_000,
      }),
    }),
  });

  expect(
    await registry.execute({ kind: "playback", pluginId: "drive.audio", ref: { fid: "f1" } })
  ).toEqual({
    url: "https://cdn.test/f1.m4a",
    headers: { Authorization: "Bearer t1" },
    mimeType: "audio/mp4",
    expiresAt: 1_900_000_000_000,
  });
  expect(await registry.execute({ kind: "captions", pluginId: "drive.audio", ref: {} })).toBeNull();

  let extractSource: unknown = {
    kind: "extract",
    url: "https://www.youtube.com/watch?v=abc",
    audioFormat: "140",
    proxy: "http://127.0.0.1:7890",
  };
  registry.register(context("yt.audio"), {
    id: "yt.audio",
    name: "YouTube",
    picker: () => null,
    create: () => ({
      getPlayback: async () => extractSource as never,
      getCaptions: async () => ({
        language: "en",
        segments: [
          { text: "second", start: 2000, end: 3000 },
          { text: " first ", start: 0, end: 1000 },
        ],
      }),
    }),
  });
  expect(await registry.execute({ kind: "playback", pluginId: "yt.audio", ref: {} })).toEqual(
    extractSource
  );
  extractSource = { kind: "extract", url: "file:///etc/passwd" };
  await expect(
    registry.execute({ kind: "playback", pluginId: "yt.audio", ref: {} })
  ).rejects.toThrow("播放源无效");
  for (const source of [
    { url: "https://127.0.0.1/audio" },
    { url: "https://user:password@www.youtube.com/watch?v=abc" },
    { url: "https://www.youtube.com/watch?v=abc", audioFormat: "140+137" },
    { url: "https://www.youtube.com/watch?v=abc", proxy: "file:///tmp/proxy" },
  ]) {
    extractSource = { kind: "extract", ...source };
    await expect(
      registry.execute({ kind: "playback", pluginId: "yt.audio", ref: {} })
    ).rejects.toThrow("播放源无效");
  }
  expect(await registry.execute({ kind: "captions", pluginId: "yt.audio", ref: {} })).toEqual({
    language: "en",
    segments: [
      { text: "first", start: 0, end: 1000 },
      { text: "second", start: 2000, end: 3000 },
    ],
  });

  const single = validateAudioPickerSelection(
    {
      groupTitle: "  第一季  ",
      items: [
        { title: "  第 1 期  ", author: "主播", ref: { eid: "1" } },
        { title: "第 2 期", ref: { eid: "2" } },
      ],
    },
    false
  );
  expect(single).toEqual({
    groupTitle: "第一季",
    items: [{ title: "第 1 期", author: "主播", ref: { eid: "1" } }],
  });
  expect(() => validateAudioPickerSelection({ items: [] }, true)).toThrow();
});

it("无原页面地址时按提供方和私有引用隔离播放身份，改名与引用键顺序不影响续播", () => {
  for (const [build, key] of [
    [buildOnlineVideoMeta, onlineVideoPlaybackKey],
    [buildOnlineAudioMeta, onlineAudioPlaybackKey],
  ] as const) {
    const first = build("cloud", { id: "a", folder: "one" }, "old title");
    const renamed = build("cloud", { folder: "one", id: "a" }, "new title");
    expect(key("", first)).toBe(key("", renamed));
    expect(key("", first)).not.toBe(key("", build("cloud", { id: "b" })));
    expect(key("https://example.com/page", first)).toBe("https://example.com/page");
  }
});
