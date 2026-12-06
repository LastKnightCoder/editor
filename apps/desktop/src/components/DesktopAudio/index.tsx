import { forwardRef, memo } from "react";
import { AudioPlayer, type AudioPlayerProps } from "@tau/shared";
import LocalAudio from "@/components/LocalAudio";
import { useAudioProviderName } from "@/hooks/useAudioProviders";
import { useOnlineAudio } from "@/hooks/useOnlineAudio";
import { useAudioSourceI18n } from "@/services/audio-source.i18n";
import {
  isOnlineAudioMeta,
  onlineAudioPlaybackKey,
  type OnlineAudioMetaInfo,
} from "@/types/online-audio";

type OnlineAudioProps = AudioPlayerProps & { src: string; meta: OnlineAudioMetaInfo };

/** 音频插件提供的音频：src 是来源页面链接，播放地址每次经插件获取。 */
const OnlineAudio = forwardRef<HTMLAudioElement, OnlineAudioProps>(
  ({ src, meta, info, ...rest }, ref) => {
    const { t } = useAudioSourceI18n();
    const name = useAudioProviderName(meta.type);
    const { url, cached, loading, error, retry } = useOnlineAudio(meta);
    const status = error ? (
      <span className="text-danger">
        {t("playback.failed", { reason: error })}
        <button
          type="button"
          className="text-accent-text ml-1.5 cursor-pointer border-none bg-transparent p-0 hover:underline"
          onClick={retry}
        >
          {t("playback.retry")}
        </button>
      </span>
    ) : loading ? (
      t("playback.preparing")
    ) : (
      (info ?? name)
    );
    if (!url) return <AudioPlayer ref={ref} src="" label={meta.title} info={status} {...rest} />;
    // 续播与波形缓存跟随来源链接，不跟随会变化的直链
    return (
      <LocalAudio
        ref={ref}
        src={url}
        autoCacheRemote={cached ? undefined : false}
        label={meta.title}
        info={status}
        persistKey={onlineAudioPlaybackKey(src, meta)}
        {...rest}
      />
    );
  }
);

type DesktopAudioProps = AudioPlayerProps & {
  src: string;
  metaInfo?: { type?: string } & Record<string, unknown>;
};

/** 桌面音频插槽：插件音频走提供方取源，其余交给 LocalAudio（本地、资源、远程直链）。 */
const DesktopAudio = memo(
  forwardRef<HTMLAudioElement, DesktopAudioProps>(({ metaInfo, ...props }, ref) =>
    isOnlineAudioMeta(metaInfo) ? (
      <OnlineAudio ref={ref} meta={metaInfo} {...props} />
    ) : (
      <LocalAudio ref={ref} {...props} />
    )
  )
);

export default DesktopAudio;
