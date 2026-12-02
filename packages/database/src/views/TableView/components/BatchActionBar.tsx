import React, { useEffect, useRef, useState } from "react";
import { Copy, Pencil, Trash2, Undo2, X } from "lucide-react";
import { cn } from "@tau/ui";
import type { BatchFeedback } from "../../../DatabaseStore";
import { useDatabaseI18n } from "../../../i18n";

const FEEDBACK_MS = 8000;

export interface BatchActionBarProps {
  checkedCount: number;
  feedback: BatchFeedback | null;
  editOpen: boolean;
  canEdit: boolean;
  canDuplicate: boolean;
  canDelete: boolean;
  duplicating: boolean;
  onToggleEdit: (anchor: HTMLElement) => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onClearSelection: () => void;
  onUndo: () => void;
  onDismissFeedback: () => void;
}

/** 底部常驻不透明批量操作条；复制反馈合并在同一条内，不叠双条；删除后无勾选时退为撤销轻条 */
const BatchActionBar: React.FC<BatchActionBarProps> = ({
  checkedCount,
  feedback,
  editOpen,
  canEdit,
  canDuplicate,
  canDelete,
  duplicating,
  onToggleEdit,
  onDuplicate,
  onDelete,
  onClearSelection,
  onUndo,
  onDismissFeedback,
}) => {
  const { t } = useDatabaseI18n();
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const [visibleFeedbackNonce, setVisibleFeedbackNonce] = useState<number | null>(null);

  useEffect(() => {
    if (!feedback) {
      setVisibleFeedbackNonce(null);
      return;
    }
    setVisibleFeedbackNonce(feedback.nonce);
    const timer = window.setTimeout(() => {
      setVisibleFeedbackNonce(null);
      onDismissFeedback();
    }, FEEDBACK_MS);
    return () => window.clearTimeout(timer);
  }, [feedback, onDismissFeedback]);

  const activeFeedback = feedback && visibleFeedbackNonce === feedback.nonce ? feedback : null;

  if (checkedCount === 0) {
    if (!activeFeedback) return null;
    const message =
      activeFeedback.kind === "deleted"
        ? t("batch.feedback.deleted", { count: activeFeedback.count })
        : activeFeedback.hiddenCount
          ? t("batch.feedback.duplicatedHidden", {
              count: activeFeedback.count,
              hidden: activeFeedback.hiddenCount,
            })
          : t("batch.feedback.duplicated", { count: activeFeedback.count });

    return (
      <div
        onMouseDown={event => event.stopPropagation()}
        className="bg-surface border-line-1 text-tau-sm absolute bottom-5 left-1/2 z-30 flex -translate-x-1/2 items-center gap-2.5 rounded-xl border py-2 pr-2.5 pl-3.5 whitespace-nowrap shadow-[var(--tau-shadow-float)]"
      >
        <span className="text-tag-1 font-semibold">✓</span>
        <span className="text-ink-1">{message}</span>
        <span className="bg-line-1 h-4 w-px" />
        <button
          type="button"
          className="text-ink-2 hover:bg-hover hover:text-ink-1 inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2.5"
          onClick={() => {
            onUndo();
            onDismissFeedback();
          }}
        >
          <Undo2 className="size-3.5" />
          {t("paste.result.undo")}
        </button>
      </div>
    );
  }

  const showInlineDuplicate = activeFeedback?.kind === "duplicated";

  return (
    <div
      onMouseDown={event => event.stopPropagation()}
      className="bg-surface border-line-1 text-tau-sm absolute bottom-5 left-1/2 z-30 flex h-[42px] -translate-x-1/2 items-center gap-1.5 rounded-xl border pr-2 pl-3.5 whitespace-nowrap shadow-[var(--tau-shadow-float)]"
    >
      {showInlineDuplicate ? (
        <>
          <span className="text-ink-1 inline-flex items-center gap-1.5 font-medium">
            <span className="text-tag-1 font-semibold">✓</span>
            {activeFeedback.hiddenCount
              ? t("batch.feedback.duplicatedHidden", {
                  count: activeFeedback.count,
                  hidden: activeFeedback.hiddenCount,
                })
              : t("batch.feedback.duplicated", { count: activeFeedback.count })}
          </span>
          <button
            type="button"
            className="text-accent-text hover:bg-hover inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2"
            onClick={() => {
              onUndo();
              onDismissFeedback();
            }}
          >
            <Undo2 className="size-3.5" />
            {t("paste.result.undo")}
          </button>
        </>
      ) : (
        <span className="text-ink-1 inline-flex items-center gap-1.5 pr-1 font-medium">
          <span className="bg-accent size-[7px] rounded-full" />
          {t("batch.selectedCount", { count: checkedCount })}
        </span>
      )}

      <span className="bg-line-1 mx-0.5 h-[18px] w-px" />

      {canEdit && (
        <button
          ref={editButtonRef}
          type="button"
          aria-label={t("batch.edit")}
          onClick={() => {
            if (editButtonRef.current) onToggleEdit(editButtonRef.current);
          }}
          className={cn(
            "inline-flex h-[30px] cursor-pointer items-center gap-1.5 rounded-lg px-2.5 transition-colors",
            editOpen
              ? "bg-hover text-accent-text ring-accent ring-1 ring-inset"
              : "text-ink-1 hover:bg-hover"
          )}
        >
          <Pencil className="size-3.5" strokeWidth={1.75} />
          <span>{t("batch.edit")}</span>
        </button>
      )}

      {canDuplicate && (
        <button
          type="button"
          disabled={duplicating}
          aria-label={t("batch.duplicate")}
          onClick={onDuplicate}
          className="text-ink-1 hover:bg-hover inline-flex h-[30px] cursor-pointer items-center gap-1.5 rounded-lg px-2.5 transition-colors disabled:opacity-50"
        >
          <Copy className="size-3.5" strokeWidth={1.75} />
          <span>{t("batch.duplicate")}</span>
          <span className="text-ink-3 font-mono text-[11px]">⌘D</span>
        </button>
      )}

      {canDelete && (
        <button
          type="button"
          onClick={onDelete}
          aria-label={t("batch.delete")}
          className="text-danger hover:bg-danger-soft inline-flex h-[30px] cursor-pointer items-center gap-1.5 rounded-lg px-2.5 transition-colors"
        >
          <Trash2 className="size-3.5" strokeWidth={1.75} />
          <span>{t("batch.delete")}</span>
          <span className="text-danger/70 font-mono text-[11px]">⌫</span>
        </button>
      )}

      <span className="bg-line-1 mx-0.5 h-[18px] w-px" />

      <button
        type="button"
        title={`${t("batch.clearSelection")} (Esc)`}
        aria-label={t("batch.clearSelection")}
        onClick={onClearSelection}
        className="text-ink-3 hover:bg-hover hover:text-ink-1 grid size-7 cursor-pointer place-items-center rounded-lg transition-colors"
      >
        <X className="size-3.5" strokeWidth={1.75} />
      </button>
    </div>
  );
};

export default BatchActionBar;
