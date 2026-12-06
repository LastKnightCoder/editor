import { useRemoteVideoWithContext } from "@tau/shared";
import {
  type MediaInsertSource,
  type VideoContentProvider,
} from "@tau/editor/extensions/media/services";
import { MonitorPlay } from "lucide-react";

import RemoteVideoLoader from "@/components/RemoteVideoLoader";
import OnlineVideoLoader from "@/components/OnlineVideoLoader";
import OnlineVideoSelectModal, {
  type OnlineVideoPickerResult,
} from "@/components/OnlineVideoSelectModal";
import { getVideoProviders } from "@/commands/plugin-video";
import { rendererVideoRegistry } from "@/app/plugins/video-bridge";
import { useOnlineVideo } from "@/hooks/useOnlineVideo";
import { useRemoteVideoStream } from "@/hooks/useRemoteVideoStream";
import useSettingStore from "@/stores/useSettingStore";
import {
  buildOnlineVideoMeta,
  isOnlineVideoType,
  onlineVideoPlaybackKey,
} from "@/types/online-video";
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
      {videoUrl && !loading && !error
        ? renderPlayback(
            videoUrl,
            !isStreaming,
            onlineVideoPlaybackKey(element.src, { ...element.metaInfo, type: providerId })
          )
        : null}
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

/** 每个启用的视频提供方一个入口，名称与图标取提供方定义；插件启停后下次打开菜单即更新。 */
export const getDesktopVideoInsertSources = (): MediaInsertSource[] =>
  getVideoProviders().providers.map(definition => ({
    id: `video-plugin:${definition.id}`,
    label: definition.name,
    icon: rendererVideoRegistry.getRegistration(definition.id)?.definition.icon ?? MonitorPlay,
    mediaTypes: ["video"],
    open: ({ onInsert }) => {
      const close = showMediaNode(
        <OnlineVideoSelectModal
          providerId={definition.id}
          open
          onCancel={() => close()}
          onConfirm={(result: OnlineVideoPickerResult) => {
            const payloads = result.items.map(item => ({
              src: item.url ?? "",
              metaInfo: buildOnlineVideoMeta(result.providerId, item.ref, item.title, item.cover),
            }));
            if (payloads.length === 1) onInsert(payloads[0]);
            else if (payloads.length > 1) onInsert(payloads);
            close();
          }}
        />
      );
    },
  }));
