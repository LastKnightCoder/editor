import type { CSSProperties } from "react";
import type { PublishSettings } from "@tau/plugins/publish-data";
import { createEditorKit, defaultExtensions, type EditorKit } from "@tau/editor";
import { previewMenuExtension } from "@tau/editor/source-view/menu";
import webviewExtension from "@tau/editor/extensions/webview";
import { createImageExtensions, type ImageAppearanceConfig } from "@tau/editor/extensions/media";
import { IHighlightStyle, isHighlightStyle } from "@tau/editor/extensions/text-formatting";
import {
  ICodeBlockDisplay,
  isCodeBlockFontSize,
  type CodeBlockDisplayDefaults,
} from "@tau/editor/extensions/code-block";
import {
  IEditorSlots,
  IMediaAppearance,
  IVideoContentProviders,
  type VideoContentProvider,
} from "@tau/editor/extensions/media/services";
import { createDefaultEditorSlots } from "@tau/editor/extensions/media/slots";
import { AudioPlayer, VideoPlayer } from "@tau/editor/extensions/media/players";
import { contentLinkExtension } from "./contentLink";
import { chatRefExtension } from "./chatRef";
import { projectCardListExtension } from "./projectCardList";
import { useBlogI18n } from "./i18n";

const notice: CSSProperties = {
  border: "1px dashed var(--tau-line-1)",
  borderRadius: "var(--tau-radius-md)",
  padding: 16,
  color: "var(--tau-ink-3)",
};
/** 在线视频依赖桌面端插件取源，发布站点显示说明。 */
const videoProviders: VideoContentProvider[] = [
  {
    id: "online",
    match: element => typeof element.metaInfo?.type === "string",
    Content: () => {
      const { t } = useBlogI18n();
      return <div style={notice}>{t("video.desktopOnly")}</div>;
    },
  },
];

const kits = new Map<string, EditorKit>();

/** 发布清单里的布尔设置只认真正的布尔值，其余当作未设置 */
const booleanSetting = (value: unknown): boolean | undefined =>
  typeof value === "boolean" ? value : undefined;

/** 发布内容的完整渲染组合；图片外观、代码块显示与高亮笔触取发布设置，同一设置复用同一个 kit。 */
export function publishedKit(settings?: PublishSettings): EditorKit {
  const appearance = (settings?.appearance?.image ?? {}) as ImageAppearanceConfig;
  const rawHighlightStyle = settings?.appearance?.highlight?.style;
  const highlightStyle = isHighlightStyle(rawHighlightStyle) ? rawHighlightStyle : "flat";
  const rawCodeBlockFontSize = settings?.appearance?.codeBlock?.fontSize;
  const codeBlockDisplay: CodeBlockDisplayDefaults = {
    wrap: booleanSetting(settings?.appearance?.codeBlock?.wrap),
    lineNumbers: booleanSetting(settings?.appearance?.codeBlock?.lineNumbers),
    fontSize: isCodeBlockFontSize(rawCodeBlockFontSize) ? rawCodeBlockFontSize : undefined,
  };
  const key = `${appearance.borderRadius ?? ""}|${String(appearance.shadow ?? "")}|${highlightStyle}|${codeBlockDisplay.wrap ?? ""}|${codeBlockDisplay.lineNumbers ?? ""}|${codeBlockDisplay.fontSize ?? ""}`;
  let kit = kits.get(key);
  if (!kit) {
    kit = createEditorKit({
      extensions: [
        ...defaultExtensions,
        previewMenuExtension,
        webviewExtension,
        contentLinkExtension,
        chatRefExtension,
        projectCardListExtension,
        ...createImageExtensions({ appearance }),
      ],
      services: [
        register => {
          register(IEditorSlots, {
            ...createDefaultEditorSlots(),
            Video: VideoPlayer,
            Audio: AudioPlayer,
          });
          register(IVideoContentProviders, videoProviders);
          register(IMediaAppearance, appearance);
          register(IHighlightStyle, highlightStyle);
          register(ICodeBlockDisplay, codeBlockDisplay);
        },
      ],
      // 图片扩展按 type 替换默认组合里的同名扩展。
      override: true,
    });
    kits.set(key, kit);
  }
  return kit;
}
