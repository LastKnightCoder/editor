import React, { useEffect, useRef, useState, memo, forwardRef, useCallback } from "react";
import { useMemoizedFn } from "ahooks";
import { getHomeDir } from "@/commands";
import { remoteResourceToLocal } from "@/utils";
import { resolveLocalMediaPath, toLocalMediaPreviewUrl } from "@/utils/localMediaPath";
import { resolveMediaSource } from "@/utils/mediaSource";
import { VideoPlayer, type VideoPlayerProps } from "@tau/shared";
import {
  MissingSyncedResourceCard,
  useMissingSyncedResource,
} from "@/components/MissingSyncedResourceCard";

type LocalVideoProps = VideoPlayerProps & {
  src: string;
  resolveResource?: (url: string) => Promise<string>;
  onLoadError?: (error: unknown) => void;
};

const LocalVideo = memo(
  forwardRef<HTMLVideoElement, LocalVideoProps>((props, ref) => {
    const { src, children, resolveResource, onError, onLoadError, ...rest } = props;
    const loadError = useRef(onLoadError);
    loadError.current = onLoadError;
    const sourceVersion = useRef(0);
    const cancelSource = useCallback(() => {
      sourceVersion.current++;
    }, []);

    const [previewUrl, setPreviewUrl] = useState<string>("");
    const [reloadNonce, setReloadNonce] = useState(0);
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
            autoCacheRemote: true,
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
    }, [src, resolveResource, getVideoElement, cancelSource, reloadNonce, missing.inspect]);

    useEffect(() => {
      const videoElement = getVideoElement();
      if (videoElement && previewUrl) {
        videoElement.currentTime = currentTime.current;
        if (playStatus.current) {
          void videoElement.play().catch(error => console.warn("[video] 无法恢复播放", error));
        }
      }
    }, [previewUrl, getVideoElement]);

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

    if (!previewUrl) {
      return null;
    }

    return (
      <VideoPlayer
        ref={setVideoRef}
        onError={handleOnError}
        src={previewUrl}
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
