/**
 * PDF 批注只读富文本预览：与 NoteCard 共用 getDescriptionKit()，保证编辑态与预览态样式一致。
 */

import { memo } from "react";
import type { Descendant } from "slate";
import { Editor, EditorThemeOverride, type EditorThemeMode } from "@tau/editor";
import { cn } from "@tau/ui";
import { getDescriptionKit } from "@/services/editorKit";

// Editor 仅在挂载时读取 initValue；按数组身份递增版本键，笔记保存更新时重建实例、滚动重渲染不重建。
const contentIds = new WeakMap<Descendant[], number>();
let nextContentId = 0;

function contentKey(value: Descendant[]): number {
  let id = contentIds.get(value);
  if (id === undefined) {
    id = ++nextContentId;
    contentIds.set(value, id);
  }
  return id;
}

interface NotePreviewProps {
  value: Descendant[];
  /** 页边随 PDF 纸色着色时强制对应明暗；缺省跟随宿主主题 */
  themeMode?: EditorThemeMode;
  className?: string;
}

export const NotePreview = memo(function NotePreview({
  value,
  themeMode,
  className,
}: NotePreviewProps) {
  const editor = (
    <Editor
      key={contentKey(value)}
      kit={getDescriptionKit()}
      initValue={value}
      readonly
      showDragHandle={false}
      className={cn("min-w-0 break-words", className)}
    />
  );

  return themeMode ? <EditorThemeOverride mode={themeMode}>{editor}</EditorThemeOverride> : editor;
});
