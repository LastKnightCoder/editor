/**
 * 设置里一条导入记录的详情：概况、分组提醒与整批撤销。
 * 撤销进行中锁定窗口；撤销未完成时保留剩余项，可再次撤销。旧记录缺少可核验身份时不提供撤销。
 */

import { Button, Dialog } from "@tau/ui";
import { useSettingsStore } from "@/app/settingsStore";
import { openPage } from "@/services/page-navigation";
import { useImportHistoryStore, type ImportRecord } from "@/stores/useImportHistoryStore";
import { IssueGroups } from "./IssueGroups";
import { legacyIssues } from "./issues";
import { UndoStatus } from "./UndoStatus";
import { useUndoImport } from "./useUndoImport";
import { useImportText, type ImportText } from "./useImportText";
import { importedKind } from "./resultKind";

export const recordTitle = (record: ImportRecord, { t }: ImportText) =>
  importedKind(record) === "databases"
    ? t("history.tables", { source: record.sourceName })
    : record.target === "project"
      ? record.existingProjectId !== undefined
        ? t("history.existingProject", { source: record.sourceName })
        : t("history.project", {
            source: record.sourceName,
            title: record.projectTitle || record.sourceName,
          })
      : t(record.target === "card" ? "history.card" : "history.article", {
          source: record.sourceName,
        });

export const recordIssueCount = (record: ImportRecord) =>
  record.issues?.length ?? record.warnings.length;

export function ImportRecordDialog({
  recordId,
  onClose,
}: {
  recordId: string;
  onClose: () => void;
}) {
  const text = useImportText();
  const { t, count, number, locale } = text;
  const record = useImportHistoryStore(s => s.records.find(item => item.id === recordId));
  const undo = useUndoImport(onClose);
  if (!record) return null;

  const canUndo = !!record.runId && !!record.sourceId;
  const kind = importedKind(record) ?? (canUndo ? record.target : undefined);
  const remaining = undo.state.phase === "partial" ? undo.state.remaining : record.undoRemaining;
  const issues = record.issues ?? legacyIssues(record.warnings);
  const facts: Array<[number, string]> = [
    [record.docCount, t("result.docs")],
    [record.assetCount, t("result.assets")],
    [record.linkCount, t("result.links")],
    ...(record.databaseIds?.length
      ? [[record.databaseIds.length, t("result.tables")] as [number, string]]
      : []),
  ];

  const open = () => {
    onClose();
    useSettingsStore.getState().closeSettings();
    if (kind === "databases") {
      openPage("databases", {});
      return;
    }
    const projectId = record.projectId ?? record.existingProjectId;
    if (record.target === "project" && projectId !== undefined)
      openPage("project-detail", { id: projectId });
    else openPage(record.target === "article" ? "articles" : "cards");
  };

  return (
    <>
      <Dialog
        open
        title={recordTitle(record, text)}
        onOpenChange={next => !next && !undo.running && onClose()}
        locked={undo.running}
        subtitle={undo.running ? t("dialog.undoLocked") : undefined}
        impact={canUndo ? undefined : t("undo.legacy")}
        width={640}
        footer={
          <>
            {canUndo && (
              <Button
                size="sm"
                variant="danger-soft"
                disabled={undo.running}
                onClick={() => (remaining ? undo.retry(record) : undo.ask(record))}
              >
                {remaining ? count("undo.retry", remaining) : t("undo.action")}
              </Button>
            )}
            <Button size="sm" disabled={undo.running} onClick={onClose}>
              {t("common.close")}
            </Button>
            {kind && !remaining && (
              <Button size="sm" variant="primary" disabled={undo.running} onClick={open}>
                {t(`result.open.${kind}`)}
              </Button>
            )}
          </>
        }
      >
        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-[22px] pt-1 pb-2.5">
          <div className="text-ink-2 text-tau-meta flex flex-col gap-0.5">
            <span>
              {new Date(record.at).toLocaleString(locale)}
              {record.stopped &&
                ` · ${t(record.stopped === "canceled" ? "history.stopped" : "history.failed")}`}
            </span>
            <span className="font-tau-mono break-all">
              {t("history.from", { path: record.sourcePath })}
            </span>
          </div>
          <dl className="flex flex-wrap gap-x-7 gap-y-1.5">
            {facts.map(([value, label]) => (
              <div key={label} className="flex flex-col-reverse">
                <dt className="text-ink-3 text-tau-meta">{label}</dt>
                <dd className="text-ink-1 text-[16px] font-[650] tabular-nums">{number(value)}</dd>
              </div>
            ))}
          </dl>
          {undo.state.phase !== "idle" ? (
            <UndoStatus state={undo.state} />
          ) : (
            !!record.undoRemaining && (
              <UndoStatus state={{ phase: "partial", remaining: record.undoRemaining }} />
            )
          )}
          {issues.length > 0 ? (
            <IssueGroups issues={issues} />
          ) : (
            <p className="text-ink-3 text-tau-meta">{t("result.okClean")}</p>
          )}
        </div>
      </Dialog>
      {undo.confirm}
    </>
  );
}
