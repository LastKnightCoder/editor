import { videoHostFailureData } from "../../../shared/video-host-failure";
import { isElectron, on, off } from "@/electron";
import { withModule } from "@/commands/module-init";
import type { VideoRendererMessage, VideoRendererReply } from "../../../shared/video-renderer";
import { deliverPluginReply } from "./bridge-reply";
import type { MediaProviderRegistry } from "./media-provider-registry";

type Registry = Pick<
  MediaProviderRegistry<{ id: string; name: string }, { matches?(url: string): boolean }>,
  "state" | "onChange"
> & { execute(request: never, signal?: AbortSignal): Promise<unknown> };

/** 主窗口作为在线媒体插件宿主：执行主进程转发来的请求并上报已启用的提供方。 */
export function connectMediaRenderer(channel: "video" | "audio", registry: Registry) {
  if (!isElectron) return () => {};
  const hostSession = crypto.randomUUID();
  const tasks = new Map<string, AbortController>();
  let disposed = false;
  const cancel = (_event: unknown, message: { hostSession: string; requestId: string }) => {
    if (message.hostSession === hostSession) tasks.get(message.requestId)?.abort();
  };
  const receive = async (_event: unknown, message: VideoRendererMessage) => {
    if (disposed || message.hostSession !== hostSession) return;
    const controller = new AbortController();
    tasks.set(message.requestId, controller);
    let reply: VideoRendererReply;
    try {
      reply = {
        requestId: message.requestId,
        hostSession,
        response: {
          ok: true,
          value:
            message.request.kind === "picker"
              ? await (
                  await import("./media-picker")
                ).openRendererMediaPicker(
                  channel,
                  message.requestId,
                  message.request,
                  controller.signal
                )
              : await registry.execute(message.request as never, controller.signal),
        },
      };
    } catch (error) {
      reply = {
        requestId: message.requestId,
        hostSession,
        response: { ok: false, failure: videoHostFailureData(error) },
      };
    } finally {
      tasks.delete(message.requestId);
    }
    if (!disposed) await deliverPluginReply(channel, message.requestId, reply);
  };
  const ready = withModule("plugin-local", async () => {
    if (disposed) return;
    await window.electron.invoke(`plugin-local:${channel}-connect`, hostSession);
    await publish();
  }).catch(error => console.error(`${channel} 插件宿主连接失败`, error));
  const publish = () =>
    window.electron
      .invoke(`plugin-local:${channel}-publish`, hostSession, registry.state())
      .catch(() => undefined);
  const stopChanges = registry.onChange(() => {
    void ready.then(() => !disposed && publish());
  });
  on(`plugin-${channel}:request`, receive);
  on(`plugin-${channel}:cancel`, cancel);
  return () => {
    disposed = true;
    off(`plugin-${channel}:request`, receive);
    off(`plugin-${channel}:cancel`, cancel);
    for (const controller of tasks.values()) controller.abort();
    tasks.clear();
    stopChanges();
    void ready
      .then(() => window.electron.invoke(`plugin-local:${channel}-release`, hostSession))
      .catch(() => undefined);
  };
}
