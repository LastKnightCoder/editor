import { forwardRef, useEffect, useState } from "react";
import type { SyntheticEvent } from "react";
import { resolveLocalMediaSource } from "./localMedia";
import { useOptionalService } from "@tau/editor";
import { IResourceService } from "@tau/shared/host-services";
import { VideoPlayer, type VideoPlayerProps } from "@tau/shared";
import {
  MobileMissingSyncedResourceCard,
  useMobileMissingSyncedResource,
} from "./MissingSyncedResourceCard";

type LocalVideoProps = VideoPlayerProps & {
  src: string;
};

const LocalVideo = forwardRef<HTMLVideoElement, LocalVideoProps>(
  ({ src, onError, ...restProps }, ref) => {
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
          console.error("[mobile-local-video] resolve failed", error);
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

    const handleError = (event: SyntheticEvent<HTMLVideoElement, Event>) => {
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
          kind="video"
          displayName={typeof restProps.title === "string" ? restProps.title : undefined}
          downloading={missing.downloading}
          error={missing.error}
          onDownload={() => void missing.download()}
        />
      );
    }

    return <VideoPlayer ref={ref} src={resolvedSrc || src} onError={handleError} {...restProps} />;
  }
);

LocalVideo.displayName = "LocalVideo";

export default LocalVideo;
