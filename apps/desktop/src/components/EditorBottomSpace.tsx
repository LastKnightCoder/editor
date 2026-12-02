import type { RefObject } from "react";
import type { EditorRef } from "@tau/editor";
import { cn } from "@tau/ui";
import {
  EDITOR_BOTTOM_SPACE_CLASS,
  EDITOR_BOTTOM_SPACE_GROW_CLASS,
  EDITOR_TYPEWRITER_BOTTOM_SPACE_CLASS,
  EDITOR_TYPEWRITER_BOTTOM_SPACE_GROW_CLASS,
  READER_BOTTOM_SPACER_CLASS,
} from "@/utils/pageMargin";

export interface EditorBottomSpaceProps {
  /** 编辑态点击空白区域时聚焦文末的编辑器引用 */
  editorRef?: RefObject<EditorRef | null>;
  /** 只读态仅保留轻呼吸留白，不开启点击聚焦 */
  readonly?: boolean;
  /** 打字机模式需要半屏余量，使文末也能停在视线中线 */
  typewriter?: boolean;
  /** 在 flex-col min-h-full 容器内吃满短文档剩余视口高度，同时保底留白 */
  grow?: boolean;
  className?: string;
}

/**
 * 笔记/文档正文底部的过滚留白热区：
 * - 编辑态提供 40vh（打字机 50vh）过滚空间，左键点击即聚焦正文末尾；
 * - 只读态降为 72~96px 轻呼吸留白，避开底部渐隐边缘且不制造「未加载完」的错觉。
 */
export function EditorBottomSpace({
  editorRef,
  readonly = false,
  typewriter = false,
  grow = false,
  className,
}: EditorBottomSpaceProps) {
  const interactive = !readonly && Boolean(editorRef);
  const sizeClass = readonly
    ? READER_BOTTOM_SPACER_CLASS
    : typewriter
      ? grow
        ? EDITOR_TYPEWRITER_BOTTOM_SPACE_GROW_CLASS
        : EDITOR_TYPEWRITER_BOTTOM_SPACE_CLASS
      : grow
        ? EDITOR_BOTTOM_SPACE_GROW_CLASS
        : EDITOR_BOTTOM_SPACE_CLASS;

  return (
    <div
      aria-hidden="true"
      className={cn("w-full shrink-0", sizeClass, interactive && "cursor-text", className)}
      onMouseDown={
        interactive
          ? event => {
              if (event.button !== 0) return;
              event.preventDefault();
              editorRef?.current?.focus();
            }
          : undefined
      }
    />
  );
}
