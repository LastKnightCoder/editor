/**
 * 撤销一次导入：确认 → 逐项删除（真实计数）→ 全部完成或保留剩余项供再次撤销。
 * 结果页与设置里的导入记录共用；撤销进行中由调用方锁定所在窗口。
 */

import { useState } from "react";
import { ConfirmDialog, toast } from "@tau/ui";
import { undoImport } from "@/services/batch-import";
import type { ImportRecord } from "@/stores/useImportHistoryStore";
import { useImportText } from "./useImportText";
import { importedKind } from "./resultKind";

export type UndoState =
  | { phase: "idle" }
  | { phase: "running"; done: number; total: number }
  | { phase: "partial"; remaining: number; error?: string }
  | { phase: "failed"; error: string };

export function useUndoImport(onDone: () => void) {
  const [state, setState] = useState<UndoState>({ phase: "idle" });
  const [confirming, setConfirming] = useState<ImportRecord | null>(null);
  const { t } = useImportText();

  const run = async (record: ImportRecord) => {
    setState({ phase: "running", done: 0, total: 0 });
    try {
      const result = await undoImport(record, (done, total) =>
        setState({ phase: "running", done, total })
      );
      if (result.remaining) {
        setState({ phase: "partial", remaining: result.remaining, error: result.error });
        return;
      }
      setState({ phase: "idle" });
      toast.success(t("undo.done"));
      onDone();
    } catch (error) {
      setState({ phase: "failed", error: error instanceof Error ? error.message : String(error) });
    }
  };

  return {
    state,
    running: state.phase === "running",
    ask: (record: ImportRecord) => setConfirming(record),
    /** 撤销未完成后再次撤销：剩余项已确认过影响，不再弹确认 */
    retry: (record: ImportRecord) => void run(record),
    confirm: confirming ? (
      <UndoConfirm
        record={confirming}
        onClose={() => setConfirming(null)}
        onConfirm={() => {
          const record = confirming;
          setConfirming(null);
          void run(record);
        }}
      />
    ) : null,
  };
}

function UndoConfirm({
  record,
  onClose,
  onConfirm,
}: {
  record: ImportRecord;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const { t, count } = useImportText();
  const databases = record.databaseIds?.length ?? 0;
  const items = [
    importedKind(record) === "databases"
      ? null
      : record.target === "project"
        ? record.existingProjectId !== undefined
          ? count("undo.intoProject", record.docCount)
          : t("undo.newProject", { title: record.projectTitle || record.sourceName })
        : count(
            record.target === "card" ? "undo.entries.card" : "undo.entries.article",
            record.docCount
          ),
    databases ? count("undo.databases", databases) : null,
    t("undo.edits"),
  ].filter((item): item is string => !!item);
  return (
    <ConfirmDialog
      open
      onOpenChange={open => !open && onClose()}
      danger
      title={t("undo.title")}
      description={
        <div className="flex flex-col gap-1.5">
          <p>{t("undo.removes")}</p>
          <ul className="ml-[18px] list-disc">
            {items.map(item => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
      }
      impact={t("undo.impact")}
      confirmText={t("undo.confirm")}
      onConfirm={onConfirm}
    />
  );
}
