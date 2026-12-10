// 闪卡富文本只读渲染：直接复用 @tau/editor + getMobileFlashcardKit，
// 完整保留公式、代码块、列表、图片等节点；填空复习经 ClozeReviewContext 接管行内节点。

import { useMemo } from "react";
import type { Descendant } from "slate";
import { Editor } from "@tau/editor";
import { ErrorBoundary } from "@tau/ui";
import { resolveActiveClozeGroup } from "@tau/shared/flashcard-cloze";
import { ClozeReviewContext } from "@tau/shared/flashcard-cloze-context";
import type { ClozeReviewMode } from "@tau/shared/flashcard-cloze";
import { getMobileFlashcardKit } from "../../services/editorKit";

export function RichContent({
  content,
  blanks = false,
  className,
}: {
  content: unknown[];
  blanks?: boolean;
  className?: string;
}) {
  const revision = useMemo(() => JSON.stringify(content), [content]);
  if (!Array.isArray(content) || content.length === 0) return null;
  return (
    <ErrorBoundary>
      <Editor
        kit={getMobileFlashcardKit({ blanks })}
        key={revision}
        readonly
        initValue={content as Descendant[]}
        className={className ? `w-full outline-none ${className}` : "w-full outline-none"}
      />
    </ErrorBoundary>
  );
}

export function ClozePrompt({
  content,
  values,
  revealed,
  mode = "reveal",
  fuzzy = true,
  activeGroup,
  tappedBlanks,
  onChange,
  onToggleTap,
  className,
}: {
  content: unknown[];
  values: Record<string, string>;
  revealed: boolean;
  mode?: ClozeReviewMode;
  fuzzy?: boolean;
  activeGroup?: number;
  tappedBlanks?: Record<string, boolean>;
  onChange: (blankId: string, value: string) => void;
  onToggleTap?: (blankId: string) => void;
  className?: string;
}) {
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
    }),
    [content, mode, revealed, fuzzy, activeGroup, values, tappedBlanks, onChange, onToggleTap]
  );

  return (
    <div data-cloze>
      <ClozeReviewContext.Provider value={ctxValue}>
        <RichContent content={content} blanks className={className} />
      </ClozeReviewContext.Provider>
    </div>
  );
}
