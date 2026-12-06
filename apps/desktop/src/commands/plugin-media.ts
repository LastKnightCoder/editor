import {
  unwrapVideoHostResponse,
  videoHostFailureData,
  type VideoHostResponse,
} from "../../shared/video-host-failure";
import { invoke, isElectron, on, off } from "@/electron";
import { withModule } from "./module-init";
import type { VideoProvidersState } from "../../shared/video-renderer";

/** 在线媒体（视频、音频）插件的调用与提供方列表同步，两路通道结构相同。 */
export function createMediaProviderChannel<
  Request extends { kind: string },
  Results extends Record<Request["kind"], unknown>,
>(channel: "video" | "audio") {
  /** 经主进程转发到主窗口的插件；取消时同步通知插件侧。 */
  function call<K extends Request["kind"]>(
    request: Extract<Request, { kind: K }>,
    signal?: AbortSignal,
    onSelection?: (selection: unknown) => void | Promise<void>
  ): Promise<Results[K]> {
    return withModule("plugin-local", async () => {
      signal?.throwIfAborted();
      const requestId = crypto.randomUUID();
      const cancel = () => {
        void invoke(`plugin-local:${channel}-cancel`, requestId).catch(() => undefined);
      };
      signal?.addEventListener("abort", cancel, { once: true });
      const selected = async (
        _event: unknown,
        message: { requestId: string; selection: unknown }
      ) => {
        if (message.requestId !== requestId || !onSelection) return;
        let response: VideoHostResponse<void>;
        try {
          signal?.throwIfAborted();
          await onSelection(message.selection);
          response = { ok: true, value: undefined };
        } catch (error) {
          response = { ok: false, failure: videoHostFailureData(error) };
        }
        try {
          await invoke(`plugin-local:${channel}-selection-reply`, requestId, response);
        } catch (error) {
          cancel();
          console.warn(`${channel} 选片提交响应失败`, error);
        }
      };
      if (onSelection) on(`plugin-${channel}:selection`, selected);
      try {
        const result = await invoke<VideoHostResponse<Results[K]>>(
          `plugin-local:${channel}-request`,
          requestId,
          request
        );
        signal?.throwIfAborted();
        return unwrapVideoHostResponse(result);
      } finally {
        if (onSelection) off(`plugin-${channel}:selection`, selected);
        signal?.removeEventListener("abort", cancel);
      }
    });
  }

  let state: VideoProvidersState = { ready: false, providers: [] };
  const listeners = new Set<() => void>();
  let connected = false;

  const publish = (next: VideoProvidersState) => {
    state = next;
    listeners.forEach(listener => listener());
  };

  function connect() {
    if (connected || !isElectron) return;
    connected = true;
    on(`plugin-${channel}:providers`, (_event: unknown, next: VideoProvidersState) =>
      publish(next)
    );
    void withModule("plugin-local", () =>
      invoke<VideoProvidersState>(`plugin-local:${channel}-providers`)
    )
      .then(publish)
      .catch(() => undefined);
  }

  /** 已启用的提供方列表，所有窗口经主进程广播同步；首次读取或订阅时建立同步。 */
  function subscribe(listener: () => void) {
    connect();
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  const get = () => {
    connect();
    return state;
  };

  return { call, subscribe, get };
}
