import { IResourceService } from "@tau/shared/host-services";
import React, { forwardRef, useEffect, useState } from "react";
import { RESOURCE_REFERENCE_PREFIX } from "@tau/db-schema/replication";
import { useMemoizedFn } from "ahooks";
import { remoteResourceToLocal } from "@/utils";
import useSettingStore from "@/stores/useSettingStore";
import { useOptionalService } from "@tau/editor";
import {
  imagePreviewCache as previewCache,
  imagePreviewCacheKey,
  resolveMediaSource,
} from "@/utils/mediaSource";

interface ILocalImageProps {
  url: string;
  resolveResource?: (url: string) => Promise<string>;
  alt?: string;
  className?: string;
  style?: React.CSSProperties;
  onClick?: () => void;
  /** 回退地址也加载失败时回调（调用方据此换兜底展示，避免裂图） */
  onLoadError?: () => void;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- 任意属性透传给 <img>；索引签名不能改成 unknown（forwardRef 的 Omit<P,"ref"> 会吞掉具名属性）
  [key: string]: any;
}

const LocalImage = forwardRef<HTMLImageElement, ILocalImageProps>((props, ref) => {
  const { url, alt, className, style, onClick, onLoadError, resolveResource, ...restProps } = props;
  // 本组件既在编辑器内当图片插槽，也被大量宿主界面直接使用。
  // 编辑器内要尊重注册表的覆盖（共享模式下资源经 binding 解析），编辑器外回落默认实现。
  const resourceService = useOptionalService(IResourceService);
  const remoteResourceToLocalService =
    resolveResource ?? resourceService?.remoteResourceToLocal ?? remoteResourceToLocal;
  const autoCacheRemoteImage = useSettingStore(state => state.setting.misc.image.autoCacheRemote);
  const cacheKey = imagePreviewCacheKey(url, autoCacheRemoteImage);

  const [previewUrl, setPreviewUrl] = useState<string | undefined>(() =>
    previewCache.get(cacheKey)
  );
  const [isConverting, setIsConverting] = useState(() => !previewCache.has(cacheKey));
  const [attempt, setAttempt] = useState(0);
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    if (!waiting || !url.startsWith(RESOURCE_REFERENCE_PREFIX)) return;
    const timer = setTimeout(() => setAttempt(value => value + 1), 1000);
    return () => clearTimeout(timer);
  }, [waiting, url, attempt]);

  useEffect(() => {
    let active = true;
    const prepare = async () => {
      const cached = previewCache.get(cacheKey);
      if (cached) {
        setPreviewUrl(cached);
        setIsConverting(false);
        return;
      }
      setIsConverting(true);
      setWaiting(false);
      try {
        const resolved = await resolveMediaSource(url, {
          kind: "image",
          autoCacheRemote: autoCacheRemoteImage,
          title: alt,
          resolveCollaborationResource: remoteResourceToLocalService,
        });
        if (!active) return;
        if (!resolved) {
          setPreviewUrl(undefined);
          return;
        }
        if (!resolved.failed) previewCache.set(cacheKey, resolved.url);
        setPreviewUrl(resolved.url);
      } catch (e) {
        if (!active) return;
        if (url.startsWith(RESOURCE_REFERENCE_PREFIX)) {
          setPreviewUrl(undefined);
          setWaiting(true);
        } else {
          console.error(e);
          setPreviewUrl(url);
        }
      } finally {
        if (active) setIsConverting(false);
      }
    };
    void prepare();
    return () => {
      active = false;
    };
  }, [cacheKey, url, autoCacheRemoteImage, alt, remoteResourceToLocalService, attempt]);

  const onError = useMemoizedFn(() => {
    // 缓存的地址失效了（本地缓存文件被清等）就作废，下次挂载重新解析
    previewCache.delete(cacheKey);
    // 先回退到原始地址重试一次；仍失败才交给调用方兜底
    if (previewUrl !== url) {
      setPreviewUrl(url);
      return;
    }
    onLoadError?.();
  });

  if (isConverting || !previewUrl) return null;

  return (
    <img
      ref={ref}
      src={previewUrl}
      alt={alt}
      className={className}
      style={style}
      onClick={onClick}
      onError={onError}
      loading="lazy"
      {...restProps}
    />
  );
});

export default LocalImage;
