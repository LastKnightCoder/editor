import { expect, it, vi } from "vitest";
import { definePlugin, type PluginContext } from "../index";
import { PluginHost, createMemoryStorage } from "../host";
import type { VideoInstance, VideoProviderDefinition } from "../video";
import type { AudioInstance, AudioProviderDefinition } from "../audio";

const Picker: VideoProviderDefinition["picker"] = () => null;
const AudioPicker: AudioProviderDefinition["picker"] = () => null;

const instance: VideoInstance = {
  cacheKey: ref => String(ref.id),
  getPlayback: async () => ({ kind: "file", stream: { url: "https://example.com/a.mp4" } }),
};

it("视频提供方只注册当前插件，校验选片组件与实例方法，创建读取配置副本，停用后回收", async () => {
  const dispose = vi.fn();
  let context!: PluginContext;
  let definition!: VideoProviderDefinition;
  const host = new PluginHost({
    workspaceId: "test",
    storage: createMemoryStorage(),
    video: {
      register(_context, value) {
        definition = value;
        return { dispose };
      },
    },
  });
  host.registerTrusted(
    definePlugin({
      id: "test.video",
      name: "视频",
      version: "1.0.0",
      create: () => ({
        activate(value) {
          context = value;
          expect(() =>
            value.video.register({
              id: "other.video",
              name: "无效",
              picker: Picker,
              create: () => instance,
            })
          ).toThrow("属于当前插件");
          expect(() =>
            value.video.register({
              id: value.pluginId,
              name: "缺少选片器",
              picker: "not-a-component" as unknown as VideoProviderDefinition["picker"],
              create: () => instance,
            })
          ).toThrow("选片组件");
          value.video.register({
            id: value.pluginId,
            name: "视频",
            picker: Picker,
            pickerSize: "lg",
            create(config) {
              if (config && typeof config === "object" && !Array.isArray(config)) {
                const broken = config.broken === true;
                config.key = "changed";
                if (broken) return { ...instance, cacheKey: undefined } as unknown as VideoInstance;
              }
              return instance;
            },
          });
        },
      }),
    })
  );
  await host.enable("test.video");
  expect(definition.picker).toBe(Picker);
  expect(definition.pickerSize).toBe("lg");
  const config = { key: "original" };
  expect(definition.create(config)).toBe(instance);
  expect(config.key).toBe("original");
  expect(() => definition.create({ broken: true })).toThrow("缺少 cacheKey");
  await host.disable("test.video");
  expect(dispose).toHaveBeenCalledTimes(1);
  expect(() =>
    context.video.register({
      id: context.pluginId,
      name: "视频",
      picker: Picker,
      create: () => instance,
    })
  ).toThrow();
  expect(() => definition.create({})).toThrow();
  await host.dispose();
});

it("宿主未提供视频能力时拒绝注册", async () => {
  let error: unknown;
  const host = new PluginHost({ workspaceId: "test", storage: createMemoryStorage() });
  host.registerTrusted(
    definePlugin({
      id: "test.video",
      name: "视频",
      version: "1.0.0",
      create: () => ({
        activate(value) {
          try {
            value.video.register({
              id: value.pluginId,
              name: "视频",
              picker: Picker,
              create: () => instance,
            });
          } catch (caught) {
            error = caught;
          }
        },
      }),
    })
  );
  await host.enable("test.video");
  expect(String(error)).toContain("不支持视频提供方");
  await host.dispose();
});

const audioInstance: AudioInstance = {
  getPlayback: async () => ({ url: "https://example.com/a.mp3" }),
};

it("音频提供方校验选音组件与实例方法，创建读取配置副本，停用后回收", async () => {
  const dispose = vi.fn();
  let definition!: AudioProviderDefinition;
  const host = new PluginHost({
    workspaceId: "test",
    storage: createMemoryStorage(),
    audio: {
      register(_context, value) {
        definition = value;
        return { dispose };
      },
    },
  });
  host.registerTrusted(
    definePlugin({
      id: "test.audio",
      name: "音频",
      version: "1.0.0",
      create: () => ({
        activate(value) {
          expect(() =>
            value.audio.register({
              id: value.pluginId,
              name: "缺少选音器",
              picker: "bad" as unknown as AudioProviderDefinition["picker"],
              create: () => audioInstance,
            })
          ).toThrow("选音组件");
          value.audio.register({
            id: value.pluginId,
            name: "音频",
            picker: AudioPicker,
            pickerSize: "lg",
            create(config) {
              if (config && typeof config === "object" && !Array.isArray(config)) {
                const broken = config.broken === true;
                config.key = "changed";
                if (broken) return {} as AudioInstance;
              }
              return audioInstance;
            },
          });
        },
      }),
    })
  );
  await host.enable("test.audio");
  expect(definition.picker).toBe(AudioPicker);
  expect(definition.pickerSize).toBe("lg");
  const config = { key: "original" };
  expect(definition.create(config)).toBe(audioInstance);
  expect(config.key).toBe("original");
  expect(() => definition.create({ broken: true })).toThrow("缺少 getPlayback");
  await host.disable("test.audio");
  expect(dispose).toHaveBeenCalledTimes(1);
  expect(() => definition.create({})).toThrow();
  await host.dispose();
});
