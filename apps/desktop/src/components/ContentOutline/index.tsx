/**
 * 正文公共目录：点击条目定位标题，滚动时同步高亮当前节。
 * 锚点解析协议：默认按 header.id 查 DOM；编辑器场景由调用方传 resolveAnchor
 * （按序索引编辑器实时 children，见 props 注释）。
 */

import type { Descendant } from "slate";
import type { HeaderElement } from "@tau/editor/extensions/header";
export { resolveHeaderAnchor as resolveEditorHeaderAnchor } from "@tau/editor/extensions/header";
import { getInlineElementText } from "@/utils";
import { cn } from "@tau/ui";
import type { OutlineHeader } from "./types";
import { useOutlineSync, type ResolveOutlineAnchor } from "./useOutlineSync";
import { OutlineItems } from "./OutlineItems";
import { useContentOutlineI18n } from "./i18n";

export type { OutlineHeader } from "./types";
export { ContentOutlineRail } from "./ContentOutlineRail";

interface ContentOutlineProps {
  headers: OutlineHeader[];
  /** 滚动容器：高亮同步的观察根，也是点击定位的滚动目标 */
  scrollEl?: HTMLElement | null;
  /**
   * 锚点解析：默认按 id 查 DOM；编辑器场景按序索引实时 editor.children，
   * 避免用宿主投影快照中的节点引用解析 DOM。
   */
  resolveAnchor?: ResolveOutlineAnchor;
  /** 顶部「大纲」小标题（外层已有标题时关掉，如侧栏页签） */
  showTitle?: boolean;
  className?: string;
}

/** 从 Slate 正文提取标题结构（提取口径复刻 legacy EditorOutline） */
export function extractContentHeaders(
  content: readonly Descendant[] | null | undefined
): OutlineHeader[] {
  if (!content) return [];
  const headers = content.filter(
    node => (node as { type?: string }).type === "header"
  ) as HeaderElement[];
  return headers.map((header, index) => ({
    id: `content-h-${index}`,
    level: header.level,
    title: header.children.map(getInlineElementText).join(""),
  }));
}

export function ContentOutline({
  headers: incomingHeaders,
  scrollEl,
  resolveAnchor,
  showTitle = true,
  className,
}: ContentOutlineProps) {
  const { t } = useContentOutlineI18n();
  const { headers, activeId, scrollToHeader } = useOutlineSync(
    incomingHeaders,
    scrollEl,
    resolveAnchor
  );

  if (headers.length === 0) return null;

  return (
    <nav aria-label={t("title")} className={cn("w-[208px]", className)}>
      {showTitle && (
        <div className="px-0.5 pb-2">
          <b className="text-tau-sm font-semibold">{t("title")}</b>
        </div>
      )}
      <OutlineItems headers={headers} activeId={activeId} onSelect={scrollToHeader} />
    </nav>
  );
}
