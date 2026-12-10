/**
 * 电子书批注编辑浮卡：轻量 Slate 富文本（getDescriptionKit），⌘↵ 保存，Esc 取消。
 */

import { useCallback, useState } from "react";
import type { Descendant } from "slate";
import { Editor as SlateEditor, Transforms } from "slate";
import { ReactEditor } from "slate-react";
import { v4 as uuid } from "uuid";
import { MessageCircle } from "lucide-react";
import { Button, IconButton, cn } from "@tau/ui";
import { Editor } from "@tau/editor";
import { getDescriptionKit } from "@/services/editorKit";
import { useOverlayDismiss } from "@/page/PageProvider";
import type { EbookAnnotation, Note } from "@/types";
import { COLOR_SPECS } from "@/features/pdfs/reader/annotationModel";
import { pdfText, usePdfI18n } from "@/features/pdfs/i18n";

const emptyValue = (): Descendant[] => [
  { type: "paragraph", children: [{ type: "formatted", text: "" }] } as unknown as Descendant,
];

interface EbookNoteCardProps {
  annotation: EbookAnnotation;
  anchor: { x: number; y: number };
  onSave: (notes: Note[]) => Promise<unknown>;
  onCancel: () => void;
  onDelete?: () => void;
  onAsk?: () => void;
}

export function EbookNoteCard({
  annotation,
  anchor,
  onSave,
  onCancel,
  onDelete,
  onAsk,
}: EbookNoteCardProps) {
  usePdfI18n();
  const [value, setValue] = useState<Descendant[]>(() => {
    const existing = annotation.notes?.[0]?.note;
    return existing && existing.length ? existing : emptyValue();
  });
  const [saving, setSaving] = useState(false);
  useOverlayDismiss(onCancel, true);

  const save = useCallback(async () => {
    if (saving) return;
    setSaving(true);
    try {
      const base = annotation.notes?.[0];
      await onSave([
        base ? { ...base, note: value } : { id: uuid(), note: value },
        ...(annotation.notes?.slice(1) ?? []),
      ]);
    } finally {
      setSaving(false);
    }
  }, [annotation, saving, value, onSave]);

  const focusEnd = useCallback((editor: SlateEditor) => {
    window.setTimeout(() => {
      try {
        Transforms.select(editor, SlateEditor.end(editor, []));
        ReactEditor.focus(editor as never);
      } catch {
        // 编辑器已卸载
      }
    }, 0);
  }, []);

  const pct = Math.round(Math.max(0, Math.min(1, annotation.progress)) * 100);

  return (
    <div
      role="dialog"
      aria-label={pdfText("note.write")}
      onPointerDown={e => e.stopPropagation()}
      onMouseDown={e => e.stopPropagation()}
      onKeyDownCapture={e => {
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
          e.preventDefault();
          e.stopPropagation();
          void save();
        }
      }}
      style={{
        left: `${Math.max(16, anchor.x)}px`,
        top: `${Math.max(16, anchor.y)}px`,
      }}
      className="bg-surface border-line-1 shadow-float rounded-tau-md text-ink-1 absolute z-40 flex w-[340px] max-w-[calc(100%-32px)] flex-col gap-2 border p-3"
    >
      {annotation.quoteText && (
        <div
          className={cn(
            "text-tau-meta text-ink-2 line-clamp-2 border-l-[3px] pl-2",
            COLOR_SPECS[annotation.color]?.border ?? "border-tag-4"
          )}
        >
          {annotation.quoteText}
        </div>
      )}
      <div className="border-line-1 bg-surface focus-within:border-accent rounded-tau-sm text-tau-body max-h-[220px] min-h-[76px] overflow-y-auto border px-2.5 py-1.5 focus-within:shadow-[var(--tau-focus-ring)]">
        <Editor
          kit={getDescriptionKit()}
          initValue={value}
          onChange={setValue}
          onInit={focusEnd}
          placeHolder={pdfText("note.placeholder")}
          readonly={false}
        />
      </div>
      <div className="text-tau-meta text-ink-3 flex items-center gap-2">
        <span className="max-w-[110px] truncate tabular-nums">
          {annotation.chapterTitle || `Ch.${annotation.spineIndex + 1}`} · {pct}%
        </span>
        {onAsk && (
          <IconButton
            title={pdfText("chat.ask")}
            aria-label={pdfText("chat.ask")}
            onClick={onAsk}
            className="size-6"
          >
            <MessageCircle size={13} strokeWidth={1.75} />
          </IconButton>
        )}
        <span className="flex-1" />
        {onDelete && (
          <Button variant="ghost" size="sm" className="hover:text-danger" onClick={onDelete}>
            {pdfText("action.delete")}
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={onCancel}>
          {pdfText("action.cancel")}
        </Button>
        <Button
          variant="primary"
          size="sm"
          onClick={() => void save()}
          loading={saving}
          loadingText={pdfText("action.saving")}
        >
          {pdfText("action.save")}
          <span className="ml-1 opacity-75">⌘↵</span>
        </Button>
      </div>
    </div>
  );
}
