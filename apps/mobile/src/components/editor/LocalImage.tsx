import { forwardRef, useEffect, useState } from "react";
import type { SyntheticEvent } from "react";
import { resolveLocalMediaSource } from "./localMedia";
import { useOptionalService } from "@tau/editor";
import { IResourceService } from "@tau/shared/host-services";
import {
  MobileMissingSyncedResourceCard,
  useMobileMissingSyncedResource,
} from "./MissingSyncedResourceCard";

type LocalImageProps = Omit<React.ImgHTMLAttributes<HTMLImageElement>, "src"> & {
  url: string;
  /** 列表等小图场景：走后端缩略图通道，避免全尺寸图经 base64 IPC */
  thumbnail?: boolean;
  /** 回退到原始地址后仍失败时回调 */
  onLoadError?: () => void;
};

const LocalImage = forwardRef<HTMLImageElement, LocalImageProps>(
  ({ url, thumbnail = false, onError, onLoadError, ...restProps }, ref) => {
    const resolveResource = useOptionalService(IResourceService)?.remoteResourceToLocal;
    const [resolvedUrl, setResolvedUrl] = useState(url);
    const [reloadNonce, setReloadNonce] = useState(0);
    const missing = useMobileMissingSyncedResource(url, {
      onDownloaded: () => setReloadNonce(n => n + 1),
    });

    useEffect(() => {
      let cancelled = false;
      setResolvedUrl(url);

      void (async () => {
        try {
          const nextUrl = await resolveLocalMediaSource(url, { thumbnail, resolveResource });
          if (!cancelled) {
            setResolvedUrl(nextUrl);
          }
        } catch (error) {
          console.error("[mobile-local-image] resolve failed", error);
          if (!cancelled) {
            setResolvedUrl(url);
          }
        }
      })();

      return () => {
        cancelled = true;
      };
    }, [url, thumbnail, resolveResource, reloadNonce]);

    const handleError = (event: SyntheticEvent<HTMLImageElement, Event>) => {
      if (resolvedUrl !== url) {
        setResolvedUrl(url);
        onError?.(event);
        return;
      }
      if (!thumbnail && missing.fileName) {
        void missing.inspect().then(found => {
          if (!found) onLoadError?.();
        });
        onError?.(event);
        return;
      }
      onLoadError?.();
      onError?.(event);
    };

    if (!thumbnail && missing.info) {
      return (
        <MobileMissingSyncedResourceCard
          info={missing.info}
          kind="image"
          displayName={typeof restProps.alt === "string" ? restProps.alt : undefined}
          downloading={missing.downloading}
          error={missing.error}
          onDownload={() => void missing.download()}
        />
      );
    }

    return (
      <img ref={ref} src={resolvedUrl || url} loading="lazy" onError={handleError} {...restProps} />
    );
  }
);

LocalImage.displayName = "LocalImage";

export default LocalImage;
