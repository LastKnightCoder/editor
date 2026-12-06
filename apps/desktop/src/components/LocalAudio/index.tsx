import { useState, useRef, memo, forwardRef, useCallback, useEffect } from "react";
import { readBinaryFile } from "@/commands";
import useSettingStore from "@/stores/useSettingStore";
import { toLocalMediaPreviewUrl } from "@/utils/localMediaPath";
import { resolveMediaSource } from "@/utils/mediaSource";
import { AudioPlayer, type AudioPlayerProps } from "@tau/shared";
import {
  MissingSyncedResourceCard,
  useMissingSyncedResource,
} from "@/components/MissingSyncedResourceCard";

type LocalAudioProps = AudioPlayerProps & {
  src: string;
  /** 远程地址是否后台缓存；不传按设置。临时直链（插件音频）必须传 false，否则按会过期的地址重复缓存 */
  autoCacheRemote?: boolean;
};

const LocalAudio = memo(
  forwardRef<HTMLAudioElement, LocalAudioProps>((props, ref) => {
    const { src, onError, autoCacheRemote, ...rest } = props;
    const [previewUrl, setPreviewUrl] = useState<string>("");
    // 解析出的本地文件路径：波形直接经 IPC 读文件（ltoh:// 协议不支持 fetch）
    const [localFilePath, setLocalFilePath] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    // 远程流式播放中（未命中缓存时先播远程地址，后台缓存）
    const [streaming, setStreaming] = useState(false);
    const [streamFailed, setStreamFailed] = useState(false);
    const [reloadNonce, setReloadNonce] = useState(0);
    const innerRef = useRef<HTMLAudioElement>(null);
    const autoCacheSetting = useSettingStore(state => state.setting.misc.audio.autoCacheRemote);
    const autoCacheRemoteAudio = autoCacheRemote ?? autoCacheSetting;
    const missing = useMissingSyncedResource(src, {
      onDownloaded: () => setReloadNonce(n => n + 1),
    });

    useEffect(() => {
      let active = true;
      let ownedUrl: string | undefined;
      setLoading(true);
      setLocalFilePath(null);
      setStreaming(false);
      setStreamFailed(false);
      void resolveMediaSource(src, {
        kind: "audio",
        autoCacheRemote: autoCacheRemoteAudio,
      })
        .then(resolved => {
          if (resolved?.method === "blob") {
            if (!active) URL.revokeObjectURL(resolved.url);
            else ownedUrl = resolved.url;
          }
          if (!active) return;
          setPreviewUrl(resolved?.url ?? "");
          if (resolved?.localPath) setLocalFilePath(resolved.localPath);
          if (resolved?.pendingLocalPath) {
            setStreaming(true);
            void resolved.pendingLocalPath.then(localPath => {
              if (localPath && active) setLocalFilePath(localPath);
            });
          }
        })
        .catch(error => {
          if (active) {
            console.warn("音频播放源读取失败", error);
            setPreviewUrl("");
          }
        })
        .finally(() => {
          if (active) setLoading(false);
        });
      return () => {
        active = false;
        if (ownedUrl) URL.revokeObjectURL(ownedUrl);
      };
    }, [src, autoCacheRemoteAudio, reloadNonce]);

    // 远程地址播不了（跨域、鉴权等）时，等后台缓存就绪后改播本地文件
    useEffect(() => {
      if (!streamFailed || !localFilePath) return;
      let active = true;
      let ownedUrl: string | undefined;
      void toLocalMediaPreviewUrl(localFilePath)
        .then(preview => {
          if (preview.method === "blob") {
            if (!active) URL.revokeObjectURL(preview.url);
            else ownedUrl = preview.url;
          }
          if (!active) return;
          setStreaming(false);
          setPreviewUrl(preview.url);
        })
        .catch(error => {
          if (active) console.warn("音频缓存预览读取失败", error);
        });
      return () => {
        active = false;
        if (ownedUrl) URL.revokeObjectURL(ownedUrl);
      };
    }, [streamFailed, localFilePath]);

    const handleError = useCallback<NonNullable<AudioPlayerProps["onError"]>>(
      event => {
        if (streaming) setStreamFailed(true);
        if (missing.fileName) {
          void missing.inspect().then(found => {
            if (!found) onError?.(event);
          });
          return;
        }
        onError?.(event);
      },
      [streaming, onError, missing]
    );

    const loadWaveformData = useCallback(async () => {
      if (!localFilePath) {
        throw new Error("no local file");
      }
      const data = await readBinaryFile(localFilePath);
      return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
    }, [localFilePath]);

    const audioRef = ref || innerRef;

    if (missing.info) {
      return (
        <MissingSyncedResourceCard
          info={missing.info}
          kind="audio"
          downloading={missing.downloading}
          error={missing.error}
          onDownload={() => void missing.download()}
        />
      );
    }

    // 解析期间以空 src 渲染，播放器保留卡片占位显示加载态，避免块凭空消失再出现
    return (
      <AudioPlayer
        ref={audioRef}
        src={loading ? "" : previewUrl}
        crossOrigin={"anonymous"}
        persistKey={src}
        loadWaveformData={localFilePath ? loadWaveformData : undefined}
        onError={handleError}
        {...rest}
      />
    );
  })
);

export default LocalAudio;
