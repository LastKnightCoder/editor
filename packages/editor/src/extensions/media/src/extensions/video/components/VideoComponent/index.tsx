import { useEditorI18n } from "../../../../../../../i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMemoizedFn } from "ahooks";
import { ReactEditor, useReadOnly, useSlateStatic } from "slate-react";
import { Transforms } from "slate";
import { LoadingOverlay, cn } from "@tau/ui";

import { ElementRenderProps as IExtensionBaseProps } from "@tau/editor/api";
import { type VideoElement } from "../../../../types/index";
import { AddParagraph } from "@tau/editor/api";
import { useImageResize, ResizeDirection } from "../../../../hooks/useImageResize";
import { useIsLastElement, useTouchVoidSelection } from "@tau/editor/api";

import { If, VideoPlayer } from "@tau/shared";

import { IVideoContentProviders } from "../../../../services/tokens";
import { useEditorSlots } from "../../../../services/hooks";
import { useNotifier, useOptionalService } from "@tau/editor/api";
import { openLocalMediaPicker } from "../../../../utils/mediaInsert";
import { useMediaUploading } from "../../../../utils/mediaSubmission";
import {
  MEDIA_ALIGN_CLASS,
  MEDIA_CORNER_HANDLE_CLASS,
  MEDIA_CORNER_POSITION_CLASS,
  MEDIA_RESIZE_INFO_CLASS,
  MEDIA_SELECTED_OUTLINE_CLASS,
} from "../../../../utils/mediaFrameClasses";
import VideoSelectionToolbar from "./VideoSelectionToolbar";
import { WIDTH_PRESETS } from "../../../../utils/mediaWidth";
import { mediaWidthControls } from "../../../../utils/mediaWidthControls";

const MIN_WIDTH = 200;

/** 从地址里取文件名作为无标题视频的显示名 */
const fileNameOf = (src: string) => {
  const path = src.split(/[?#]/)[0];
  const name = path.split(/[\\/]/).filter(Boolean).pop() ?? "";
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
};

const VideoComponent = (props: IExtensionBaseProps<VideoElement>) => {
  const { t } = useEditorI18n();
  const { element, children, attributes } = props;
  const readOnly = useReadOnly();
  const isLast = useIsLastElement(element);
  const editor = useSlateStatic();
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [naturalSize, setNaturalSize] = useState({ width: 0, height: 0 });
  const [maxWidth, setMaxWidth] = useState<number>(Infinity);
  const [pointerSelected, setIsSelected] = useState(false);
  const touchSelection = useTouchVoidSelection(element);
  const { touch } = touchSelection;
  const isSelected = touch ? touchSelection.selected : pointerSelected;
  const { Video } = useEditorSlots();
  const notifier = useNotifier();
  const videoProviders = useOptionalService(IVideoContentProviders) ?? [];

  const matchedProvider = useMemo(
    () => videoProviders.find(provider => provider.match(element)),
    [videoProviders, element]
  );

  const { src, playbackRate = 1, width, align = "center" } = element;
  const uploading = useMediaUploading(editor, element);

  // 底栏信息位：「来源 · 标题」，无标题的直链 / 本地文件退回文件名
  const title = typeof element.metaInfo?.title === "string" ? element.metaInfo.title : undefined;
  const providerLabel = matchedProvider?.label;
  const infoText = [
    typeof providerLabel === "function" ? providerLabel(element) : providerLabel,
    title ?? (matchedProvider ? undefined : fileNameOf(src)),
  ]
    .filter(Boolean)
    .join(" · ");
  const info = infoText ? <span className="truncate">{infoText}</span> : undefined;

  // 外部点击取消选中
  useEffect(() => {
    const handleDocMouseDown = (e: MouseEvent) => {
      if (!containerRef.current) return;
      const target = e.target as Node;
      if (!containerRef.current.contains(target)) {
        setIsSelected(false);
      }
    };
    document.addEventListener("mousedown", handleDocMouseDown);
    return () => document.removeEventListener("mousedown", handleDocMouseDown);
  }, []);

  const getEditorWidth = useMemoizedFn(() => {
    const editorEl = containerRef.current?.closest(
      '[data-slate-editor="true"]'
    ) as HTMLElement | null;
    return editorEl?.clientWidth ?? 0;
  });

  useEffect(() => {
    const editorWidth = getEditorWidth();
    if (editorWidth) {
      setMaxWidth(editorWidth);
    }
  }, [getEditorWidth]);

  const setElementProps = useMemoizedFn((props: Partial<VideoElement>) => {
    const path = ReactEditor.findPath(editor, element);
    Transforms.setNodes(editor, props, { at: path });
  });

  const updateElementWidth = useMemoizedFn((newWidth?: number) => {
    if (typeof newWidth !== "number") return;
    setElementProps({ width: newWidth });
  });

  // 捕获阶段选中：暂停态的播放覆盖层、底栏按钮上按下同样算选中本块
  const handleSelect = useMemoizedFn(() => {
    if (!readOnly && !touch) {
      setIsSelected(true);
    }
  });

  // 触屏按点击选中（按下时可能是在滚动页面），播放控件照常响应
  const handleTouchSelect = useMemoizedFn(() => {
    if (!readOnly && touch) touchSelection.select();
  });

  const presetWidth = (ratio: number) => {
    const available = getEditorWidth() || maxWidth;
    return Number.isFinite(available) ? Math.max(MIN_WIDTH, Math.round(available * ratio)) : 0;
  };

  const handleWidthPreset = useMemoizedFn((ratio: number) => {
    const next = presetWidth(ratio);
    resize.setSize({ width: next });
    updateElementWidth(next);
  });

  useEffect(() => {
    mediaWidthControls.set(element, {
      applyPreset: ratio => {
        if (!readOnly) handleWidthPreset(ratio);
      },
    });
    return () => {
      mediaWidthControls.delete(element);
    };
  });

  const handleCopyLink = useMemoizedFn(() => {
    navigator.clipboard
      .writeText(src)
      .then(() => notifier.success(t("av.copy.success")))
      .catch(() => notifier.error(t("av.copy.failed")));
  });

  const handlePlaybackRateChange = useMemoizedFn((rate: number) => {
    if (!readOnly) {
      setElementProps({ playbackRate: rate });
    }
  });

  const handleVideoLoad = useMemoizedFn(() => {
    if (videoRef.current) {
      const video = videoRef.current;
      const videoNaturalWidth = video.videoWidth;
      const videoNaturalHeight = video.videoHeight;
      setNaturalSize({ width: videoNaturalWidth, height: videoNaturalHeight });

      if (!width) {
        const editorEl = containerRef.current?.closest(
          '[data-slate-editor="true"]'
        ) as HTMLElement | null;
        const editorWidth = editorEl?.clientWidth || 0;
        const initialWidth = Math.min(videoNaturalWidth, editorWidth || videoNaturalWidth);
        updateElementWidth(initialWidth);
        resize.setSize({ width: initialWidth });
      }
    }
  });

  const resize = useImageResize({
    initialSize: { width },
    minWidth: MIN_WIDTH,
    maxWidth,
    minHeight: 100,
    aspectRatio:
      naturalSize.width && naturalSize.height ? naturalSize.width / naturalSize.height : undefined,
    onResizeEnd: size => {
      if (size.width) {
        updateElementWidth(size.width);
      }
    },
    readonly: readOnly,
    keepAspectRatio: true,
  });

  // 仅四角句柄
  const RESIZE_HANDLES: { direction: ResizeDirection; cursor: string }[] = [
    { direction: "nw", cursor: "nwse-resize" },
    { direction: "ne", cursor: "nesw-resize" },
    { direction: "se", cursor: "nwse-resize" },
    { direction: "sw", cursor: "nesw-resize" },
  ];

  // 包裹视频的容器，添加调整大小功能；也是业务内容源解析出地址后的通用播放入口
  const renderPlayback = (
    videoUrl: string,
    useLocalVideo = true,
    persistKey = src || element.uuid
  ) => {
    const currentWidth = resize.size.width ?? width;
    const activePreset =
      currentWidth == null
        ? null
        : (WIDTH_PRESETS.find(ratio => Math.abs(presetWidth(ratio) - currentWidth) <= 2) ?? null);
    const playerProps = {
      ref: videoRef,
      className: "w-full cursor-default",
      src: videoUrl,
      persistKey,
      playbackRate,
      onPlaybackRateChange: handlePlaybackRateChange,
      info,
      onLoadedMetadata: handleVideoLoad,
    };

    return (
      <div
        ref={containerRef}
        className={cn(
          "rounded-tau-md relative my-0 block w-fit max-w-full",
          MEDIA_ALIGN_CLASS[align],
          isSelected && !readOnly && MEDIA_SELECTED_OUTLINE_CLASS
        )}
        style={{
          width: resize.size.width ? `${resize.size.width}px` : width ? `${width}px` : "auto",
          maxWidth: "100%",
        }}
        onPointerDownCapture={handleSelect}
        onClickCapture={handleTouchSelect}
      >
        {!readOnly && isSelected && !touch && (
          <VideoSelectionToolbar
            align={align}
            activePreset={activePreset}
            onAlign={next => setElementProps({ align: next })}
            onWidthPreset={handleWidthPreset}
            onCopyLink={handleCopyLink}
          />
        )}
        {useLocalVideo ? (
          <Video {...playerProps} controls />
        ) : (
          // 流式地址每次解析都会变，续播按节点的原始地址记忆
          <VideoPlayer {...playerProps} />
        )}
        {!readOnly && isSelected && !touch && (
          <>
            {RESIZE_HANDLES.map(({ direction, cursor }) => (
              <div
                key={direction}
                className={cn(MEDIA_CORNER_HANDLE_CLASS, MEDIA_CORNER_POSITION_CLASS[direction])}
                style={{ cursor }}
                onPointerDown={e => resize.handleResizeStart(e, direction)}
              />
            ))}
            {resize.isResizing && (
              <div className={MEDIA_RESIZE_INFO_CLASS}>{Math.round(resize.size.width || 0)} px</div>
            )}
          </>
        )}
      </div>
    );
  };

  // 遗留空视频元素的最小占位（正常流程经 slash 菜单直接创建已填充的元素）
  const renderEmpty = () => {
    if (readOnly) return null;
    return (
      <div className="flex items-center justify-center gap-[0.5em] rounded-[0.75em] border border-dashed border-gray-300 p-[1.5em] text-[0.875em] text-gray-500 dark:border-zinc-700 dark:text-zinc-400">
        {uploading ? (
          <span>{t("av.video.uploading")}</span>
        ) : (
          <>
            <span>{t("av.video.empty")}</span>
            <button
              type="button"
              className="cursor-pointer border-none bg-transparent p-0 font-semibold text-[var(--ed-text-inverse)] underline-offset-2 hover:underline"
              onClick={() => openLocalMediaPicker(editor, "video", element)}
            >
              {t("av.chooseFile")}
            </button>
          </>
        )}
      </div>
    );
  };

  return (
    <div contentEditable={false} className="relative">
      <div {...attributes}>
        <LoadingOverlay loading={!!uploading}>
          <If condition={!src && !matchedProvider}>{renderEmpty()}</If>
          <If condition={!!src || !!matchedProvider}>
            {matchedProvider ? (
              <matchedProvider.Content
                element={element}
                readOnly={readOnly}
                renderPlayback={renderPlayback}
              />
            ) : (
              renderPlayback(src)
            )}
          </If>
        </LoadingOverlay>
        {children}
        {!(readOnly && isLast) && <AddParagraph element={element} />}
      </div>
    </div>
  );
};

export default VideoComponent;
