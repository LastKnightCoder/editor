/**
 * 卡面内容渲染：
 *  - RichContent：只读编辑器渲染 Slate 内容（题干 / 补充说明 / 富文本答案与解析 / 参考资料）；
 *  - ClozePrompt：复用同一套只读 <Editor /> + ClozeReviewContext，
 *    公式、代码块、列表、图片等块级/行内节点完整保留，仅将 flashcard-blank 渲染为行内输入或点击揭晓。
 */

import { useFlashcardsI18n } from "../i18n";
import { ErrorBoundary } from "@tau/ui";
import { getFlashcardKit } from "@/services/editorKit";
import { Editor } from "@tau/editor";
import { resolveActiveClozeGroup } from "@tau/shared/flashcard-cloze";
import { ClozeReviewContext } from "@tau/shared/flashcard-cloze-context";
import type { ClozeReviewMode } from "@tau/shared/flashcard-cloze";
import { cn } from "@tau/ui";
import { useMemo } from "react";
import type { Descendant } from "slate";

export function RichContent({
  content,
  className,
  blanks = true,
}: {
  content: Descendant[];
  className?: string;
  blanks?: boolean;
}) {
  useFlashcardsI18n();
  // initValue 仅在挂载时生效：内容变化（编辑后）重建只读实例
  const revision = useMemo(() => JSON.stringify(content), [content]);
  return (
    <ErrorBoundary>
      <Editor
        kit={getFlashcardKit({ blanks })}
        key={revision}
        readonly
        initValue={content}
        className={cn("cursor-default", className)}
      />
    </ErrorBoundary>
  );
}

export function ClozePrompt({
  content,
  values,
  revealed,
  mode = "type",
  fuzzy = true,
  activeGroup,
  tappedBlanks,
  onChange,
  onToggleTap,
  onSubmit,
}: {
  content: Descendant[];
  values: Record<string, string>;
  revealed: boolean;
  mode?: ClozeReviewMode;
  fuzzy?: boolean;
  activeGroup?: number;
  tappedBlanks?: Record<string, boolean>;
  onChange(blankId: string, value: string): void;
  onToggleTap?(blankId: string): void;
  /** 在最后一个空按回车 = 提交；前面的空回车跳到下一个空 */
  onSubmit(): void;
}) {
  useFlashcardsI18n();
  const ctxValue = useMemo(
    () => ({
      mode,
      revealed,
      fuzzy,
      activeGroup: resolveActiveClozeGroup(content, activeGroup),
      values,
      tappedBlanks,
      onChange,
      onToggleTap,
      onSubmit,
    }),
    [
      content,
      mode,
      revealed,
      fuzzy,
      activeGroup,
      values,
      tappedBlanks,
      onChange,
      onToggleTap,
      onSubmit,
    ]
  );

  return (
    <div data-cloze>
      <ClozeReviewContext.Provider value={ctxValue}>
        <RichContent content={content} blanks />
      </ClozeReviewContext.Provider>
    </div>
  );
}
