import {
  VideoHostFailure,
  videoHostFailureData,
  videoHostFailureFromData,
  type VideoHostResponse,
} from "../../../shared/video-host-failure";
import log from "electron-log";
import { randomUUID } from "node:crypto";
import { BrowserWindow, type WebContents } from "electron";
import type {
  VideoProvidersState,
  VideoRendererReply,
  VideoRendererRequest,
  VideoRendererResults,
} from "../../../shared/video-renderer";
import type { AudioRendererRequest, AudioRendererResults } from "../../../shared/audio-renderer";

/** 主进程自身发起的调用（如学习资源索引队列）没有调用窗口。 */
const MAIN_CALLER = -1;

interface Host {
  contents: WebContents;
  session: string;
  state: VideoProvidersState;
}

interface Pending {
  caller: number;
  contents: WebContents | null;
  picker: boolean;
  host: Host;
  selection?: { resolve(): void; reject(error: Error): void };
  resolve(value: unknown): void;
  reject(error: Error): void;
}

/** 只在调用方与主窗口渲染宿主之间转发，不加载插件代码；视频与音频提供方各用一路通道。 */
export class PluginMediaRelay<
  Request extends { kind: string },
  Results extends Record<Request["kind"], unknown>,
> {
  constructor(private readonly channel: "video" | "audio") {}

  private readonly hosts = new Map<number, Host>();
  private readonly pending = new Map<string, Pending>();
  private readonly watched = new WeakSet<WebContents>();
  private readonly providerListeners = new Set<() => void>();

  connect(contents: WebContents, session: string) {
    this.release(contents.id);
    this.hosts.set(contents.id, { contents, session, state: { ready: false, providers: [] } });
    this.watch(contents);
  }

  /** 调用窗口自身是宿主时就地执行，否则交给任一主窗口。 */
  private hostFor(caller: WebContents | null): Host | undefined {
    return (caller && this.hosts.get(caller.id)) ?? this.hosts.values().next().value;
  }

  providers(): VideoProvidersState {
    return this.hostFor(null)?.state ?? { ready: false, providers: [] };
  }

  subscribeProviders(listener: (state: VideoProvidersState) => void): () => void {
    const wrapped = () => listener(this.providers());
    this.providerListeners.add(wrapped);
    return () => {
      this.providerListeners.delete(wrapped);
    };
  }

  waitUntilReady(signal: AbortSignal): Promise<VideoProvidersState> {
    signal.throwIfAborted();
    if (this.providers().ready) return Promise.resolve(this.providers());
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        this.providerListeners.delete(changed);
        signal.removeEventListener("abort", cancelled);
      };
      const changed = () => {
        const state = this.providers();
        if (!state.ready) return;
        cleanup();
        resolve(state);
      };
      const cancelled = () => {
        cleanup();
        reject(new Error("视频插件尚未就绪，请稍后重试"));
      };
      this.providerListeners.add(changed);
      signal.addEventListener("abort", cancelled, { once: true });
      changed();
    });
  }

  publish(owner: number, session: string, state: VideoProvidersState) {
    const host = this.hosts.get(owner);
    if (host?.session !== session) return;
    host.state = {
      ready: state.ready === true,
      providers: state.providers.map(({ id, name, pickerSize }) => ({
        id,
        name,
        ...(pickerSize === "md" || pickerSize === "lg" ? { pickerSize } : {}),
      })),
    };
    this.broadcast();
  }

  private broadcast() {
    for (const listener of this.providerListeners) listener();
    const providers = this.providers();
    for (const window of BrowserWindow.getAllWindows()) {
      try {
        if (window.isDestroyed() || window.webContents.isDestroyed()) continue;
        window.webContents.send(`plugin-${this.channel}:providers`, providers);
      } catch (error) {
        log.warn(`${this.channel} 插件状态通知失败:`, error);
      }
    }
  }

  private watch(contents: WebContents) {
    if (this.watched.has(contents)) return;
    this.watched.add(contents);
    const release = () => this.release(contents.id);
    contents.once("destroyed", release);
    contents.on("did-navigate", release);
    contents.on("render-process-gone", release);
  }

  release(owner: number, session?: string) {
    const host = this.hosts.get(owner);
    // 过期会话的迟到释放不影响同一窗口重新连接后的宿主。
    if (session && host?.session !== session) return;
    if (host) {
      this.hosts.delete(owner);
      this.broadcast();
    }
    for (const [id, pending] of this.pending)
      if (pending.caller === owner || pending.host.contents.id === owner) {
        this.pending.delete(id);
        this.notifyCancel(pending.host, id);
        pending.selection?.reject(new VideoHostFailure("hostReleased"));
        pending.reject(new VideoHostFailure("hostReleased", {}, { name: "AbortError" }));
      }
  }

  private notifyCancel(host: Host, requestId: string) {
    try {
      if (!host.contents.isDestroyed())
        host.contents.send(`plugin-${this.channel}:cancel`, {
          requestId,
          hostSession: host.session,
        });
    } catch {
      /* 渲染进程退出的竞态不能阻塞本地请求回收。 */
    }
  }

  request(caller: WebContents | null, requestId: string, request: Request) {
    const host = this.hostFor(caller);
    if (!host || host.contents.isDestroyed())
      return Promise.reject(new VideoHostFailure("hostUnavailable"));
    if (caller?.isDestroyed()) return Promise.reject(new VideoHostFailure("callerClosed"));
    if (caller) this.watch(caller);
    if (this.pending.has(requestId))
      return Promise.reject(new VideoHostFailure("requestDuplicate"));
    return new Promise<unknown>((resolve, reject) => {
      this.pending.set(requestId, {
        caller: caller?.id ?? MAIN_CALLER,
        contents: caller,
        picker: request.kind === "picker",
        host,
        resolve,
        reject,
      });
      try {
        host.contents.send(`plugin-${this.channel}:request`, {
          requestId,
          hostSession: host.session,
          request,
        });
      } catch (error) {
        this.pending.delete(requestId);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  cancel(caller: number, requestId: string) {
    const pending = this.pending.get(requestId);
    if (!pending || pending.caller !== caller) return;
    this.pending.delete(requestId);
    this.notifyCancel(pending.host, requestId);
    pending.selection?.reject(new VideoHostFailure("requestCancelled"));
    pending.reject(new VideoHostFailure("requestCancelled", {}, { name: "AbortError" }));
  }

  reply(owner: number, reply: VideoRendererReply) {
    const pending = this.pending.get(reply.requestId);
    if (
      !pending ||
      pending.host.contents.id !== owner ||
      pending.host.session !== reply.hostSession
    )
      return;
    this.pending.delete(reply.requestId);
    pending.selection?.reject(new VideoHostFailure("requestCancelled"));
    if (reply.response.ok) pending.resolve(reply.response.value);
    else pending.reject(videoHostFailureFromData(reply.response.failure));
  }

  /** 选择界面留在主窗口，只有发起窗口确认写入成功后才结束提交。 */
  async select(
    owner: number,
    requestId: string,
    selection: unknown
  ): Promise<VideoHostResponse<void>> {
    const pending = this.pending.get(requestId);
    if (
      !pending?.picker ||
      pending.host.contents.id !== owner ||
      !pending.contents ||
      pending.contents.isDestroyed()
    )
      return { ok: false, failure: videoHostFailureData(new VideoHostFailure("callerClosed")) };
    if (pending.selection)
      return { ok: false, failure: videoHostFailureData(new VideoHostFailure("requestDuplicate")) };
    try {
      await new Promise<void>((resolve, reject) => {
        pending.selection = { resolve, reject };
        try {
          pending.contents?.send(`plugin-${this.channel}:selection`, { requestId, selection });
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });
      return { ok: true, value: undefined };
    } catch (error) {
      return { ok: false, failure: videoHostFailureData(error) };
    } finally {
      pending.selection = undefined;
    }
  }

  selectionReply(caller: number, requestId: string, response: VideoHostResponse<void>): void {
    const pending = this.pending.get(requestId);
    if (!pending || pending.caller !== caller || !pending.selection) return;
    if (response.ok) pending.selection.resolve();
    else pending.selection.reject(videoHostFailureFromData(response.failure));
  }

  /** IPC-only envelope; request/call keep their original rejection contract. */
  requestResponse(
    caller: WebContents | null,
    requestId: string,
    request: Request
  ): Promise<VideoHostResponse<unknown>> {
    return this.request(caller, requestId, request).then(
      value => ({ ok: true as const, value }),
      error => ({ ok: false as const, failure: videoHostFailureData(error) })
    );
  }

  /** 主进程内部调用入口，取消信号同步转发给渲染宿主。 */
  async call<K extends Request["kind"]>(
    request: Extract<Request, { kind: K }>,
    signal?: AbortSignal
  ): Promise<Results[K]> {
    signal?.throwIfAborted();
    const requestId = randomUUID();
    const cancel = () => this.cancel(MAIN_CALLER, requestId);
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      return (await this.request(null, requestId, request)) as Results[K];
    } finally {
      signal?.removeEventListener("abort", cancel);
    }
  }
}

export class PluginVideoRelay extends PluginMediaRelay<VideoRendererRequest, VideoRendererResults> {
  constructor() {
    super("video");
  }
}

export const pluginVideoRelay = new PluginVideoRelay();
export const pluginAudioRelay = new PluginMediaRelay<AudioRendererRequest, AudioRendererResults>(
  "audio"
);
