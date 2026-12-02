import { memo, useState, type PropsWithChildren } from "react";
import { Transforms, type Element } from "slate";
import {
  ReactEditor,
  useReadOnly,
  useSelected,
  useSlateStatic,
  type RenderElementProps,
} from "slate-react";
import { ImageOff, Play } from "lucide-react";
import { AddParagraph } from "@tau/editor";
import { openImageLightbox } from "@tau/editor/extensions/media";
import { EditText, cn } from "@tau/ui";
import LocalImage from "@/components/LocalImage";
import { useVideoRefI18n } from "../i18n";
import { locateVideo } from "../locator";
import { formatTimestamp, isLegacyScreenshotCaption, type VideoScreenshotElement } from "../types";
import { useVideoRef, useVideoRefMount } from "../useVideoRef";

interface VideoScreenshotProps {
  attributes: RenderElementProps["attributes"];
  element: VideoScreenshotElement;
}

/**
 * 视频截图：图片按普通图片交互（编辑态单击选中、双击大图；只读单击大图），
 * 图下的来源行负责定位视频，再下是可编辑说明。
 */
export const VideoScreenshot = memo(function VideoScreenshot({
  attributes,
  element,
  children,
}: PropsWithChildren<VideoScreenshotProps>) {
  const { t } = useVideoRefI18n();
  const editor = useSlateStatic();
  const readOnly = useReadOnly();
  const selected = useSelected();
  const info = useVideoRef(element);
  const [broken, setBroken] = useState(false);
  const [frame, setFrame] = useState<HTMLDivElement | null>(null);
  useVideoRefMount(info.contentId, info.source, element.time, frame);
  const time = formatTimestamp(element.time);
  const caption = isLegacyScreenshotCaption(element.caption) ? "" : element.caption;
  const canLocate = !!info.source;

  const select = () => {
    const path = ReactEditor.findPath(editor, element as unknown as Element);
    Transforms.select(editor, path);
    ReactEditor.focus(editor);
  };
  const preview = () => openImageLightbox(editor, element as unknown as Element);

  const setCaption = (value: string) => {
    const path = ReactEditor.findPath(editor, element as unknown as Element);
    Transforms.setNodes(editor, { caption: value } as Partial<VideoScreenshotElement>, {
      at: path,
    });
  };

  return (
    <div {...attributes} className="my-2">
      <div contentEditable={false} ref={setFrame}>
        {broken || !element.url ? (
          <div className="bg-hover text-ink-3 text-tau-sm rounded-tau-md flex aspect-video w-full flex-col items-center justify-center gap-2">
            <ImageOff className="size-5" strokeWidth={1.5} />
            {t("shot.missing", { time })}
          </div>
        ) : (
          <div
            className={cn(
              "rounded-tau-md overflow-hidden",
              readOnly ? "cursor-zoom-in" : selected ? "cursor-default" : "cursor-pointer",
              selected && !readOnly && "outline-accent outline-2 outline-offset-2"
            )}
            onClick={event => {
              event.preventDefault();
              if (readOnly) preview();
              else select();
            }}
            onDoubleClick={event => {
              event.preventDefault();
              preview();
            }}
          >
            <LocalImage
              url={element.url}
              className="block w-full"
              onLoadError={() => setBroken(true)}
            />
          </div>
        )}
        <button
          type="button"
          disabled={!canLocate}
          onClick={() =>
            info.source &&
            locateVideo(info.source, element.time, {
              contentId: info.contentId,
              element: frame,
              origin: element.origin,
              restoreFocus: info.restoreFocus,
            })
          }
          className={cn(
            "text-tau-meta text-ink-3 mt-1.5 flex max-w-full items-center gap-1.5 rounded-md px-1 py-0.5 text-left tabular-nums transition-colors",
            canLocate && "hover:bg-hover hover:text-ink-1 cursor-pointer",
            !canLocate && "cursor-default"
          )}
          title={info.problemText || undefined}
        >
          {info.dot && (
            <span
              aria-hidden
              className="size-1.5 shrink-0 rounded-full"
              style={{ background: info.dot }}
            />
          )}
          <Play className="size-3 shrink-0" strokeWidth={2} />
          <span className="truncate">
            {info.source ? t("shot.source", { time, video: info.title }) : time}
          </span>
        </button>
        {(caption || !readOnly) && (
          <div data-slate-editor className="px-1">
            <EditText
              defaultValue={caption}
              onChange={setCaption}
              contentEditable={!readOnly}
              placeholder={t("shot.captionPlaceholder")}
              className="text-tau-sm text-ink-2 w-full"
            />
          </div>
        )}
      </div>
      {children}
      {!readOnly && <AddParagraph element={element as unknown as Element} />}
    </div>
  );
});
