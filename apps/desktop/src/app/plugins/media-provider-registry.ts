import { VideoHostFailure } from "../../../shared/video-host-failure";
import type { Disposable, PluginContext } from "@tau/plugins";
import type { VideoProvidersState } from "../../../shared/video-renderer";

export interface MediaProviderRegistration<Definition> {
  context: PluginContext;
  definition: Definition;
}

/**
 * 在线媒体提供方（视频、音频）在主窗口渲染进程的登记表：维护启用列表与就绪态，
 * 每次调用新建实例，并把插件停用与调用取消合并为同一个中止信号。
 */
export abstract class MediaProviderRegistry<
  Definition extends { id: string; name: string; pickerSize?: "md" | "lg" },
  Instance extends { matches?(url: string): boolean },
> {
  protected readonly registrations = new Map<string, MediaProviderRegistration<Definition>>();
  private readonly listeners = new Set<() => void>();
  private ready = false;
  private snapshotCache: readonly MediaProviderRegistration<Definition>[] = [];
  private stateCache: VideoProvidersState = { ready: false, providers: [] };

  constructor(private readonly label: string) {}

  protected abstract create(pluginId: string, definition: Definition): Instance;

  onChange(listener: () => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify() {
    this.snapshotCache = [...this.registrations.values()];
    this.stateCache = {
      ready: this.ready,
      providers: this.snapshotCache.map(({ definition }) => ({
        id: definition.id,
        name: definition.name,
        ...(definition.pickerSize ? { pickerSize: definition.pickerSize } : {}),
      })),
    };
    for (const listener of this.listeners) {
      try {
        listener();
      } catch (error) {
        console.error(`${this.label}提供方变更通知失败`, error);
      }
    }
  }

  /** 返回当前窗口注册的提供方对象（包含 UI 组件与插件上下文），引用在变更前保持稳定。 */
  listRegistrations(): readonly MediaProviderRegistration<Definition>[] {
    return this.snapshotCache;
  }

  getRegistration(pluginId: string): MediaProviderRegistration<Definition> | undefined {
    const registration = this.registrations.get(pluginId);
    if (!registration || registration.context.signal.aborted) return undefined;
    return registration;
  }

  state(): VideoProvidersState {
    return this.stateCache;
  }

  /** 首次插件激活完成后调用，此后缺少的提供方视为未安装或未启用。 */
  markReady() {
    if (this.ready) return;
    this.ready = true;
    this.notify();
  }

  register(context: PluginContext, definition: Definition): Disposable {
    if (this.registrations.has(context.pluginId)) throw new VideoHostFailure("providerDuplicate");
    const registration = { context, definition };
    this.registrations.set(context.pluginId, registration);
    this.notify();
    return {
      dispose: () => {
        if (this.registrations.get(context.pluginId) !== registration) return;
        this.registrations.delete(context.pluginId);
        this.notify();
      },
    };
  }

  protected instance(pluginId: string): { instance: Instance; signal: AbortSignal } {
    const registration = this.registrations.get(pluginId);
    if (!registration || registration.context.signal.aborted)
      throw new VideoHostFailure("providerMissing", { pluginId });
    return {
      instance: this.create(pluginId, registration.definition),
      signal: registration.context.signal,
    };
  }

  /** 返回识别该链接的提供方；指定 pluginId 时只检查该提供方。 */
  protected match(url: string, pluginId?: string): string | null {
    if (pluginId) return this.instance(pluginId).instance.matches?.(url) ? pluginId : null;
    for (const id of this.registrations.keys()) {
      try {
        if (this.instance(id).instance.matches?.(url)) return id;
      } catch (error) {
        console.error(`${this.label}插件 ${id} 识别链接失败`, error);
      }
    }
    return null;
  }

  /** 插件停用或调用方取消时立即结束，迟到的插件结果被丢弃。 */
  protected async run<T>(
    pluginId: string,
    callSignal: AbortSignal | undefined,
    execute: (instance: Instance, signal: AbortSignal) => T | Promise<T>
  ): Promise<T> {
    const { instance, signal: lifetime } = this.instance(pluginId);
    const signal = AbortSignal.any([lifetime, ...(callSignal ? [callSignal] : [])]);
    signal.throwIfAborted();
    let onAbort = () => {};
    const aborted = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(new VideoHostFailure("providerStopped", {}, { name: "AbortError" }));
      signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
      return await Promise.race([aborted, Promise.resolve().then(() => execute(instance, signal))]);
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }
}
