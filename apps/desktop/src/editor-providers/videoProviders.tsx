import { useRemoteVideoWithContext } from "@tau/shared";
import {
  type MediaInsertSource,
  type VideoContentProvider,
} from "@tau/editor/extensions/media/services";
import { MonitorPlay } from "lucide-react";

import RemoteVideoLoader from "@/components/RemoteVideoLoader";
import OnlineVideoLoader from "@/components/OnlineVideoLoader";
import OnlineVideoSelectModal, {
  type OnlineVideoSelection,
} from "@/components/OnlineVideoSelectModal";
import { getVideoProviders } from "@/commands/plugin-video";
import { useOnlineVideo } from "@/hooks/useOnlineVideo";
import { useRemoteVideoStream } from "@/hooks/useRemoteVideoStream";
import useSettingStore from "@/stores/useSettingStore";
import { buildOnlineVideoMeta, isOnlineVideoType } from "@/types/online-video";
import { isHlsVideoUrl } from "@/utils/video";

import { showMediaNode } from "./mediaModalHost";

/**
 * 视频内容源 Provider（desktop）：
 * 视频插件与远程直链两种内容源的渲染，以及各视频插件的插入入口。
 */

// ---- 内容渲染 ----

const OnlineContent: VideoContentProvider["Content"] = ({ element, renderPlayback }) => {
  const providerId = String(element.metaInfo?.type);
  const { videoUrl, mode, loading, error, streamProgress, retry } = useOnlineVideo(
    element.metaInfo
  );
  const isStreaming = mode === "stream" || mode === "hls";
  return (
    <>
      <OnlineVideoLoader
        providerId={providerId}
        cover={
          typeof element.metaInfo?.thumbnail === "string" ? element.metaInfo.thumbnail : undefined
        }
        coverKey={String(element.metaInfo?.title ?? element.src ?? providerId)}
        framed
        loading={loading}
        error={error}
        streamProgress={streamProgress}
        onRetry={retry}
      />
      {videoUrl && !loading && !error ? renderPlayback(videoUrl, !isStreaming) : null}
    </>
  );
};

const RemoteContent: VideoContentProvider["Content"] = ({ element, renderPlayback }) => {
  const autoCacheRemoteVideo = useSettingStore(state => state.setting.misc.video.autoCacheRemote);
  const isHls = isHlsVideoUrl(element.src);
  const remote = useRemoteVideoWithContext(
    isHls ? undefined : element.src,
    autoCacheRemoteVideo ? undefined : { autoDownload: false }
  );
  const shouldStream = isHls || (!autoCacheRemoteVideo && remote.needsDownload);
  const stream = useRemoteVideoStream(shouldStream ? element.src : undefined);
  const videoUrl = shouldStream ? stream.streamUrl : remote.videoUrl;
  const loading = shouldStream ? stream.loading : remote.loading;
  const error = shouldStream ? stream.error : remote.error;
  const retry = shouldStream ? stream.retry : remote.retry;
  return (
    <>
      <RemoteVideoLoader
        coverKey={element.src}
        framed
        loading={loading}
        error={error}
        streamProgress={shouldStream ? null : remote.streamProgress}
        onRetry={retry}
      />
      {videoUrl && !loading && !error ? renderPlayback(videoUrl, false) : null}
    </>
  );
};

const onlineVideoProvider: VideoContentProvider = {
  id: "online",
  label: element => {
    const type = element.metaInfo?.type;
    return getVideoProviders().providers.find(provider => provider.id === type)?.name ?? type;
  },
  match: element => isOnlineVideoType(element.metaInfo?.type),
  Content: OnlineContent,
};

const remoteVideoProvider: VideoContentProvider = {
  id: "remote",
  match: element => !element.metaInfo && /^https?:\/\//i.test(element.src || ""),
  Content: RemoteContent,
};

export const desktopVideoContentProviders: VideoContentProvider[] = [
  onlineVideoProvider,
  remoteVideoProvider,
];

// ---- 插入来源 ----

/** 每个启用的视频插件一个入口，名称取插件名；插件启停后下次打开菜单即更新。 */
export const getDesktopVideoInsertSources = (): MediaInsertSource[] =>
  getVideoProviders().providers.map(provider => ({
    id: `video-plugin:${provider.id}`,
    label: provider.name,
    icon: MonitorPlay,
    mediaTypes: ["video"],
    open: ({ onInsert }) => {
      const toPayload = (result: OnlineVideoSelection) => ({
        src: result.url,
        metaInfo: buildOnlineVideoMeta(result.providerId, result.ref, result.title),
      });
      // 批量时先收集，结束后按列表顺序一次插入，避免逐个插入打断光标位置
      const pending = new Map<number, ReturnType<typeof toPayload>>();
      const close = showMediaNode(
        <OnlineVideoSelectModal
          providerId={provider.id}
          open
          onCancel={() => close()}
          onConfirm={result => {
            onInsert(toPayload(result));
            close();
          }}
          batch={{
            start: async () => async (result, index) => {
              pending.set(index, toPayload(result));
            },
            finish: () => {
              const payloads = [...pending.entries()]
                .sort(([a], [b]) => a - b)
                .map(([, payload]) => payload);
              if (payloads.length) onInsert(payloads);
              close();
            },
          }}
        />
      );
    },
  }));
