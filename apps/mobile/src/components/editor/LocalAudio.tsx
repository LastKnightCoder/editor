import { forwardRef, useEffect, useState } from "react";
import type { SyntheticEvent } from "react";
import { resolveLocalMediaSource } from "./localMedia";
import { useOptionalService } from "@tau/editor";
import { IResourceService } from "@tau/shared/host-services";
import { AudioPlayer, type AudioPlayerProps } from "@tau/shared";
import { TranscriptionStatus } from "../../features/cards/recording/TranscriptionStatus";
import {
  MobileMissingSyncedResourceCard,
  useMobileMissingSyncedResource,
} from "./MissingSyncedResourceCard";

type LocalAudioProps = AudioPlayerProps & {
  src: string;
  /** 桌面音频插件的元数据；手机暂不接音频插件，不透传到播放器 */
  metaInfo?: unknown;
};

const LocalAudio = forwardRef<HTMLAudioElement, LocalAudioProps>(
  ({ src, onError, metaInfo: _metaInfo, ...restProps }, ref) => {
    const resolveResource = useOptionalService(IResourceService)?.remoteResourceToLocal;
    const [resolvedSrc, setResolvedSrc] = useState(src);
    const [reloadNonce, setReloadNonce] = useState(0);
    const missing = useMobileMissingSyncedResource(src, {
      onDownloaded: () => setReloadNonce(n => n + 1),
    });

    useEffect(() => {
      let cancelled = false;
      setResolvedSrc(src);

      void (async () => {
        try {
          const nextSrc = await resolveLocalMediaSource(src, { resolveResource });
          if (!cancelled) {
            setResolvedSrc(nextSrc);
          }
        } catch (error) {
          console.error("[mobile-local-audio] resolve failed", error);
          if (!cancelled) {
            setResolvedSrc(src);
            void missing.inspect();
          }
        }
      })();

      return () => {
        cancelled = true;
      };
    }, [src, resolveResource, reloadNonce, missing.inspect]);

    const handleError = (event: SyntheticEvent<HTMLAudioElement, Event>) => {
      if (resolvedSrc !== src) {
        setResolvedSrc(src);
      } else if (missing.fileName) {
        void missing.inspect();
      }
      onError?.(event);
    };

    if (missing.info) {
      return (
        <MobileMissingSyncedResourceCard
          info={missing.info}
          kind="audio"
          downloading={missing.downloading}
          error={missing.error}
          onDownload={() => void missing.download()}
        />
      );
    }

    return (
      <>
        <AudioPlayer ref={ref} src={resolvedSrc || src} onError={handleError} {...restProps} />
        <TranscriptionStatus src={src} />
      </>
    );
  }
);

LocalAudio.displayName = "LocalAudio";

export default LocalAudio;
