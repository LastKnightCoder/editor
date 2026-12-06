import { useMemo, type RefObject } from "react";
import type { Descendant } from "slate";
import { Spinner } from "@tau/ui";
import MindMapRenderer from "@/components/ChatSidebar/MindMapRenderer";
import { notebookTranslator, useNotebookI18n } from "@/features/vibe-learning/i18n";
import { getMarkdown } from "@/utils";

const t = notebookTranslator.t;

interface MindMapNoteStageProps {
  content: Descendant[];
  exportRef: RefObject<HTMLDivElement | null>;
  exportingImage: boolean;
}

export function MindMapNoteStage({ content, exportRef, exportingImage }: MindMapNoteStageProps) {
  useNotebookI18n();
  const markdown = useMemo(() => getMarkdown(content), [content]);

  return (
    <div ref={exportRef} className="relative h-full">
      {exportingImage && (
        <div
          data-export-mask
          className="bg-surface/80 absolute inset-0 z-10 flex items-center justify-center backdrop-blur-[1px]"
        >
          <div className="text-tau-meta text-ink-2 flex items-center gap-2">
            <Spinner className="size-4" />
            {t("note.exportingImage")}
          </div>
        </div>
      )}
      <MindMapRenderer code={markdown} fillContainer />
    </div>
  );
}
