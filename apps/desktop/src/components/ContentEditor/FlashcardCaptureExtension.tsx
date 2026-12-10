import { flashcardsTranslator, useFlashcardsI18n } from "@/features/flashcards/i18n";
/**
 * 编辑器选区浮条「划词制卡」与「AI 提炼闪卡」扩展：
 * 选中正文任意片段，一键弹出原地制卡浮层或 AI 可控去重制卡，
 * 自动带入当前块索引（EntityLocation { block }）与所在段落语境。
 */

import { Editor, Range } from "slate";
import { useSlate } from "slate-react";
import { Layers, Sparkles } from "lucide-react";
import { defineExtension } from "@tau/editor";
import { EditorTooltip } from "@tau/editor/api";
import { openFlashcardCreation } from "@/services/flashcard-creation";
import { openQuickCaptureFlashcard } from "@/services/flashcard-quick-capture";
import type {
  FlashcardSourceAnchor,
  FlashcardSourceEntityKind,
} from "@tau/shared/flashcard-source-anchor";
import type { AgentCommentTarget } from "./agentCommentDraft";

function firstNonEmptyHeading(editor: Editor, fallback: string): string {
  for (let i = 0; i < Math.min(editor.children.length, 6); i++) {
    const text = Editor.string(editor, [i]).trim();
    if (text) return text.slice(0, 60);
  }
  return fallback;
}

function readSelectionContext(
  editor: Editor,
  target: AgentCommentTarget,
  entityKind: FlashcardSourceEntityKind
): {
  selectedText: string;
  blockText: string;
  title: string;
  sourceAnchor: FlashcardSourceAnchor;
} | null {
  const selection = editor.selection;
  if (!selection || Range.isCollapsed(selection)) return null;
  const selectedText = Editor.string(editor, selection).trim();
  if (!selectedText) return null;
  const blockIndex = selection.anchor.path[0] ?? 0;
  const blockText =
    blockIndex >= 0 && blockIndex < editor.children.length
      ? Editor.string(editor, [blockIndex]).trim()
      : selectedText;
  const title = firstNonEmptyHeading(editor, `#${target.entityId}`);
  return {
    selectedText,
    blockText,
    title,
    sourceAnchor: {
      kind: "entity",
      entityKind,
      entityId: target.entityId,
      block: blockIndex,
      title,
      excerpt: (blockText || selectedText).slice(0, 240),
    },
  };
}

export function createFlashcardCaptureExtension(target: AgentCommentTarget) {
  const entityKind: FlashcardSourceEntityKind = target.entityType;

  function FlashcardCaptureItem() {
    useFlashcardsI18n();
    const editor = useSlate();
    const open = (event: React.MouseEvent) => {
      event.preventDefault();
      const ctx = readSelectionContext(editor, target, entityKind);
      if (!ctx) return;
      openQuickCaptureFlashcard({
        selectedText: ctx.selectedText,
        contextText: ctx.blockText || ctx.selectedText,
        contentId: target.contentId,
        sourceAnchor: ctx.sourceAnchor,
      });
    };

    return (
      <EditorTooltip content={flashcardsTranslator.t("capture.action")}>
        <div
          role="button"
          aria-label={flashcardsTranslator.t("capture.action")}
          className="ed-toolbar-item flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg transition-all duration-200"
          onMouseDown={open}
        >
          <Layers size={15} strokeWidth={2.2} />
        </div>
      </EditorTooltip>
    );
  }

  function FlashcardAiRefineItem() {
    useFlashcardsI18n();
    const editor = useSlate();
    const openAi = (event: React.MouseEvent) => {
      event.preventDefault();
      const ctx = readSelectionContext(editor, target, entityKind);
      if (!ctx) return;
      const content =
        ctx.selectedText.length >= 24 ? ctx.selectedText : ctx.blockText || ctx.selectedText;
      void openFlashcardCreation({
        mode: "ai",
        content,
        title: ctx.title,
        references: [{ refType: "content", contentId: target.contentId, title: ctx.title }],
        sourceAnchor: ctx.sourceAnchor,
      }).catch(() => undefined);
    };

    return (
      <EditorTooltip content={flashcardsTranslator.t("generation.refineAction")}>
        <div
          role="button"
          aria-label={flashcardsTranslator.t("generation.refineAction")}
          className="ed-toolbar-item flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg transition-all duration-200"
          onMouseDown={openAi}
        >
          <Sparkles size={15} strokeWidth={2.2} />
        </div>
      </EditorTooltip>
    );
  }

  return defineExtension({
    id: "host.flashcard-capture",
    toolbar: [
      { id: "flashcard-capture", order: 25, element: FlashcardCaptureItem },
      { id: "flashcard-ai-refine", order: 26, element: FlashcardAiRefineItem },
    ],
  });
}
