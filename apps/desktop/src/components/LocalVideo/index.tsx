import React, { useEffect, useRef, useState, memo, forwardRef, useCallback } from "react";
import { useMemoizedFn } from "ahooks";
import { getHomeDir } from "@/commands";
import { remoteResourceToLocal } from "@/utils";
import {
  isDirectMediaUrl,
  resolveLocalMediaPath,
  toLocalMediaPreviewUrl,
} from "@/utils/localMediaPath";
import { resolveMediaSource } from "@/utils/mediaSource";
import { useRemoteVideoStream } from "@/hooks/useRemoteVideoStream";
import useSettingStore from "@/stores/useSettingStore";
import { VideoPlayer, type VideoPlayerProps } from "@tau/shared";
import {
  MissingSyncedResourceCard,
  useMissingSyncedResource,
} from "@/components/MissingSyncedResourceCard";

type LocalVideoProps = VideoPlayerProps & {
  src: string;
  autoCacheRemote?: boolean;
  resolveResource?: (url: string) => Promise<string>;
  onLoadError?: (error: unknown) => void;
};

const LocalVideo = memo(
  forwardRef<HTMLVideoElement, LocalVideoProps>((props, ref) => {
    const { src, children, autoCacheRemote, resolveResource, onError, onLoadError, ...rest } =
      props;
    const autoCacheSetting = useSettingStore(state => state.setting.misc.video.autoCacheRemote);
    const autoCacheRemoteVideo = autoCacheRemote ?? autoCacheSetting;
    const loadError = useRef(onLoadError);
    loadError.current = onLoadError;
    const sourceVersion = useRef(0);
    const cancelSource = useCallback(() => {
      sourceVersion.current++;
    }, []);

    const [previewUrl, setPreviewUrl] = useState<string>("");
    const [diagnosticSource, setDiagnosticSource] = useState<string>();
    const [reloadNonce, setReloadNonce] = useState(0);
    const needsProxy = /^https?:\/\//i.test(previewUrl) && !isDirectMediaUrl(previewUrl);
    const stream = useRemoteVideoStream(needsProxy ? previewUrl : undefined);
    const playbackUrl = needsProxy ? stream.streamUrl : previewUrl;
    useEffect(() => {
      if (stream.error) loadError.current?.(new Error(stream.error));
    }, [stream.error]);
    const missing = useMissingSyncedResource(src, {
      onDownloaded: () => setReloadNonce(n => n + 1),
    });
    const videoTitle = typeof rest?.title === "string" ? (rest.title as string) : undefined;
    // 标题只写进缓存条目，变化时不重新解析
    const videoTitleRef = useRef(videoTitle);
    videoTitleRef.current = videoTitle;

    const innerRef = useRef<HTMLVideoElement>(null);
    const currentTime = useRef(0);
    const playStatus = useRef(false);
    const currentMethod = useRef("default");

    const setVideoRef = useCallback(
      (element: HTMLVideoElement | null) => {
        innerRef.current = element;
        if (typeof ref === "function") {
          ref(element);
        } else if (ref) {
          ref.current = element;
        }
      },
      [ref]
    );

    const getVideoElement = useMemoizedFn(() => {
      if (ref && typeof ref !== "function" && ref.current) {
        return ref.current;
      }
      return innerRef.current;
    });

    useEffect(() => {
      const version = ++sourceVersion.current;
      void (async () => {
        try {
          const resolved = await resolveMediaSource(src, {
            kind: "video",
            resolveCollaborationResource: resolveResource,
            autoCacheRemote: autoCacheRemoteVideo,
            title: videoTitleRef.current,
          });
          if (version !== sourceVersion.current) return;
          if (!resolved) {
            setPreviewUrl("");
            currentMethod.current = "default";
            return;
          }
          currentMethod.current =
            resolved.method === "app-protocol"
              ? "localhost"
              : resolved.method === "blob"
                ? "read-file"
                : "default";

          const videoElement = getVideoElement();
          if (videoElement && currentMethod.current !== "default") {
            currentTime.current = videoElement.currentTime;
            playStatus.current = !videoElement.paused;
          }
          setDiagnosticSource(resolved.localPath);
          setPreviewUrl(resolved.url);
        } catch (error) {
          if (version !== sourceVersion.current) return;
          console.error("[video] 视频取源失败", error);
          setPreviewUrl("");
          const found = await missing.inspect();
          if (!found) loadError.current?.(error);
        }
      })();
      return cancelSource;
    }, [
      src,
      autoCacheRemoteVideo,
      resolveResource,
      getVideoElement,
      cancelSource,
      reloadNonce,
      missing.inspect,
    ]);

    useEffect(() => {
      const videoElement = getVideoElement();
      if (videoElement && playbackUrl) {
        videoElement.currentTime = currentTime.current;
        if (playStatus.current) {
          void videoElement.play().catch(error => console.warn("[video] 无法恢复播放", error));
        }
      }
    }, [playbackUrl, getVideoElement]);

    const handleOnError = useMemoizedFn(
      async (e: React.SyntheticEvent<HTMLVideoElement, Event>) => {
        const version = sourceVersion.current;
        const errorCode = String(e.currentTarget.error?.code ?? "");
        const errorMessage: string =
          {
            "1": "MEDIA_ERR_ABORTED - 用户取消加载",
            "2": "MEDIA_ERR_NETWORK - 网络错误",
            "3": "MEDIA_ERR_DECODE - 解码错误",
            "4": "MEDIA_ERR_SRC_NOT_SUPPORTED - 格式不支持",
          }[errorCode] || "未知错误";

        console.error("视频错误:", errorMessage);

        try {
          if (currentMethod.current === "localhost") {
            let localUrl = await resolveLocalMediaPath(src);
            if (version !== sourceVersion.current) return;

            if (localUrl.startsWith("http")) {
              try {
                localUrl = await remoteResourceToLocal(localUrl);
                if (version !== sourceVersion.current) return;
              } catch (error) {
                if (version !== sourceVersion.current) return;
                console.error(error);
                setPreviewUrl(localUrl);
                currentMethod.current = "default";
                return;
              }
            }

            const homeDir = await getHomeDir();
            if (version !== sourceVersion.current) return;
            const absolutePath = localUrl.startsWith("~")
              ? `${homeDir}${localUrl.slice(1)}`
              : localUrl;
            const { url: videoUrl } = await toLocalMediaPreviewUrl(absolutePath);
            if (version !== sourceVersion.current) return;
            setPreviewUrl(videoUrl);

            currentMethod.current = "read-file";

            return;
          } else if (currentMethod.current === "read-file") {
            setPreviewUrl(src);
            currentMethod.current = "default";
          } else {
            const found = await missing.inspect();
            if (!found) onError?.(e);
          }
        } catch (error) {
          if (version !== sourceVersion.current) return;
          console.error("[video] 视频备用取源失败", error);
          const found = await missing.inspect();
          if (!found) loadError.current?.(error);
        }
      }
    );

    if (missing.info) {
      return (
        <MissingSyncedResourceCard
          info={missing.info}
          kind="video"
          displayName={videoTitle}
          downloading={missing.downloading}
          error={missing.error}
          onDownload={() => void missing.download()}
        />
      );
    }

    if (!playbackUrl) {
      return null;
    }

    return (
      <VideoPlayer
        ref={setVideoRef}
        onError={handleOnError}
        src={playbackUrl}
        diagnosticSource={diagnosticSource}
        crossOrigin="anonymous"
        persistKey={src}
        {...rest}
      >
        {children}
      </VideoPlayer>
    );
  })
);

export default LocalVideo;
