import type { MediaPickerRequest } from "../../../shared/media-picker";
import {
  unwrapVideoHostResponse,
  type VideoHostResponse,
} from "../../../shared/video-host-failure";
import { invoke } from "@/electron";
import { showMediaNode } from "@/editor-providers/mediaModalHost";
import OnlineVideoSelectModal from "@/components/OnlineVideoSelectModal";
import OnlineAudioSelectModal from "@/components/OnlineAudioSelectModal";

export function openRendererMediaPicker(
  channel: "video" | "audio",
  requestId: string,
  request: MediaPickerRequest,
  signal: AbortSignal
): Promise<boolean> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const finish = (confirmed: boolean) => {
      signal.removeEventListener("abort", abort);
      close();
      resolve(confirmed);
    };
    const abort = () => {
      close();
      reject(new DOMException("选择已取消", "AbortError"));
    };
    const Modal = channel === "video" ? OnlineVideoSelectModal : OnlineAudioSelectModal;
    const close = showMediaNode(
      <Modal
        open
        providerId={request.pluginId}
        multiple={request.multiple}
        initialUrl={request.initialUrl}
        onCancel={() => finish(false)}
        onConfirm={async selection => {
          const response = await invoke<VideoHostResponse<void>>(
            `plugin-local:${channel}-selection`,
            requestId,
            selection
          );
          unwrapVideoHostResponse(response);
          finish(true);
        }}
      />
    );
    signal.addEventListener("abort", abort, { once: true });
  });
}
