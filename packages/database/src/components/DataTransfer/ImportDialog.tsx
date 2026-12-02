import { useMemo, useState } from "react";
import { ArrowRight, FileSpreadsheet, TriangleAlert } from "lucide-react";
import { Button, Checkbox, Dialog, Select, cn } from "@tau/ui";
import type PluginManager from "../../PluginManager";
import type { ColumnDef } from "../../types";
import type { ImportFile } from "../../DataTransferHostContext";
import useDatabaseStore from "../../hooks/useDatabaseStore";
import { useDatabaseI18n, pluginDisplayName } from "../../i18n";
import { acceptsCellText, rawToText } from "../../core/cells";
import { inferField } from "../../core/infer";
import {
  IMPORT_ROW_LIMIT,
  countImportMatches,
  type ImportDuplicate,
  type ImportTarget,
  defaultImportTargets,
  detectHeader,
  planImport,
  sheetToSource,
} from "../../core/importPlan";
import { primaryColumnOf } from "../../core/relations";
import ColumnIcon from "../../ColumnIcon";

/** 新建列可选的类型：不含需要额外配置的公式、关联与引用 */
export const NEW_COLUMN_TYPES = [
  "text",
  "number",
  "select",
  "multiSelect",
  "date",
  "checkbox",
  "link",
  "star",
];

const targetKey = (target: ImportTarget) =>
  target.kind === "column"
    ? `col:${target.columnId}`
    : target.kind === "new"
      ? `new:${target.type}`
      : "skip";

const sampleOf = (cells: unknown[]) =>
  cells
    .map(cell => rawToText(cell as never))
    .filter(Boolean)
    .slice(0, 3)
    .join("、");

/**
 * 导入到这张表：每个来源列选对应到哪一列（同名自动对上，否则新建列），逐列说明导入后会怎样；
 * 与已有行重名时新增、按某列匹配后更新或跳过。确认后整次导入一步提交，可从结果条撤销。
 */
const ImportDialog = ({
  file,
  tableTitle,
  pluginManager,
  onClose,
}: {
  file: ImportFile;
  tableTitle: string;
  pluginManager: PluginManager;
  onClose(): void;
}) => {
  const { t } = useDatabaseI18n();
  const { columns, rows, related, applyCellChanges, setCellMarks, setClipboardState } =
    useDatabaseStore(state => ({
      columns: state.columns,
      rows: state.rows,
      related: state.related,
      applyCellChanges: state.applyCellChanges,
      setCellMarks: state.setCellMarks,
      setClipboardState: state.setClipboardState,
    }));
  const [sheetIndex, setSheetIndex] = useState(0);
  const sheet = useMemo(
    () => file.sheets[sheetIndex] ?? { name: "", rows: [] },
    [file.sheets, sheetIndex]
  );
  const [headerChoice, setHeaderChoice] = useState<Record<number, boolean>>({});
  const hasHeader = headerChoice[sheetIndex] ?? detectHeader(sheet.rows);
  const source = useMemo(() => sheetToSource(sheet.rows, hasHeader), [sheet, hasHeader]);
  const tooMany = source.records.length > IMPORT_ROW_LIMIT;
  const [targetsBySheet, setTargetsBySheet] = useState<Record<string, ImportTarget[]>>({});
  const sourceKey = `${sheetIndex}:${hasHeader}`;
  const defaults = useMemo(
    () =>
      tooMany
        ? source.headers.map((): ImportTarget => ({ kind: "skip" }))
        : defaultImportTargets(source, columns),
    [source, columns, tooMany]
  );
  const targets = targetsBySheet[sourceKey] ?? defaults;
  const primary = primaryColumnOf(columns);
  const [duplicate, setDuplicate] = useState<ImportDuplicate>({ mode: "append" });
  const writable = columns.filter(column => acceptsCellText(column, pluginManager));
  const mappedColumnIds = targets.flatMap(target =>
    target.kind === "column" ? [target.columnId] : []
  );
  const matchColumnId =
    duplicate.mode === "append"
      ? (mappedColumnIds.find(id => id === primary?.id) ?? mappedColumnIds[0])
      : duplicate.columnId;

  const plan = useMemo(
    () =>
      tooMany
        ? null
        : planImport(
            { columns, rows, plugins: pluginManager, related },
            source,
            targets,
            duplicate
          ),
    [columns, rows, pluginManager, related, source, targets, duplicate, tooMany]
  );
  const matched = useMemo(() => {
    if (!matchColumnId || tooMany) return 0;
    return countImportMatches(
      { columns, rows, plugins: pluginManager, related },
      source,
      targets,
      matchColumnId
    );
  }, [columns, rows, pluginManager, related, source, targets, matchColumnId, tooMany]);

  const setTarget = (index: number, key: string) => {
    if (tooMany) return;
    const next = [...targets];
    if (key === "skip") next[index] = { kind: "skip" };
    else if (key.startsWith("col:")) next[index] = { kind: "column", columnId: key.slice(4) };
    else {
      const type = key.slice(4);
      const field = inferField(source.records.map(row => row[index] ?? null));
      next[index] = {
        kind: "new",
        title: source.headers[index],
        type,
        config: field.type === type ? field.config : undefined,
      };
    }
    setTargetsBySheet(current => ({ ...current, [sourceKey]: next }));
  };

  const targetOptions = (index: number) => {
    const current = targets[index];
    if (tooMany) return [];
    const newType =
      current.kind === "new"
        ? current.type
        : inferField(source.records.map(row => row[index] ?? null)).type;
    return [
      ...writable.map(column => ({
        value: `col:${column.id}`,
        label: <OptionLabel column={column} pluginManager={pluginManager} />,
        searchText: column.title,
        group: t("import.dialog.existingColumns"),
      })),
      ...NEW_COLUMN_TYPES.map(type => ({
        value: `new:${type}`,
        label: (
          <span className="text-accent-text flex items-center gap-2">
            <ColumnIcon type={type} pluginManager={pluginManager} />
            {t("import.dialog.newColumn", { type: pluginDisplayName(t, type, type) })}
            {type === newType && current.kind !== "new" && (
              <span className="text-ink-3 text-tau-meta ml-auto">
                {t("import.dialog.inferred")}
              </span>
            )}
          </span>
        ),
        searchText: pluginDisplayName(t, type, type),
        group: t("import.dialog.newColumns"),
      })),
      { value: "skip", label: <span className="text-ink-3">{t("import.dialog.skip")}</span> },
    ];
  };

  const apply = () => {
    if (!plan) return;
    applyCellChanges(plan.changes);
    setCellMarks(plan.invalid);
    setClipboardState({
      importResult: {
        inserted: plan?.inserted ?? 0,
        updated: plan?.updated ?? 0,
        skippedRows: plan.skippedRows,
        invalid: plan.invalid,
        undo: plan.undo,
      },
    });
    onClose();
  };

  const duplicateModes: { mode: ImportDuplicate["mode"]; title: string; hint: string }[] = [
    { mode: "append", title: t("import.dialog.append"), hint: t("import.dialog.appendHint") },
    {
      mode: "update",
      title: t("import.dialog.update"),
      hint: t("import.dialog.updateHint", { count: matched }),
    },
    { mode: "skip", title: t("import.dialog.skipRows"), hint: t("import.dialog.skipRowsHint") },
  ];
  const matchColumn = columns.find(column => column.id === matchColumnId);

  return (
    <Dialog
      open
      onOpenChange={open => !open && onClose()}
      title={t("import.dialog.title", { table: tableTitle })}
      subtitle={t("import.dialog.from", { file: file.name })}
      width={840}
      footer={
        <div className="flex w-full items-center gap-2">
          <span className="text-ink-2 text-tau-sm mr-auto">
            {tooMany
              ? t("import.dialog.tooMany", { limit: IMPORT_ROW_LIMIT.toLocaleString() })
              : t("import.dialog.summary", {
                  inserted: plan?.inserted ?? 0,
                  updated: plan?.updated ?? 0,
                  columns: plan?.changes.addColumns.length ?? 0,
                  invalid: plan?.invalid.length ?? 0,
                })}
          </span>
          <Button variant="secondary" size="sm" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={
              tooMany || !source.records.length || !targets.some(target => target.kind !== "skip")
            }
            onClick={apply}
          >
            {t("import.dialog.confirm", { count: (plan?.inserted ?? 0) + (plan?.updated ?? 0) })}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4 px-6 pt-2 pb-4">
        <div className="flex flex-wrap items-center gap-3">
          <span className="bg-tag-1-soft text-tag-1 grid size-8 place-items-center rounded-lg">
            <FileSpreadsheet className="size-4" />
          </span>
          <span className="flex flex-col">
            <span className="text-ink-1 font-medium">{file.name}</span>
            <span className="text-ink-3 text-tau-meta">
              {t("import.dialog.size", {
                rows: source.records.length,
                columns: source.headers.length,
              })}
            </span>
          </span>
          {file.sheets.length > 1 && (
            <Select
              size="sm"
              className="w-auto min-w-36"
              matchTriggerWidth={false}
              options={file.sheets.map((item, index) => ({
                value: String(index),
                label: t("import.dialog.sheet", { name: item.name }),
              }))}
              value={String(sheetIndex)}
              onValueChange={value => setSheetIndex(Number(value))}
            />
          )}
          <Checkbox
            checked={hasHeader}
            onChange={event =>
              setHeaderChoice(current => ({ ...current, [sheetIndex]: event.target.checked }))
            }
            label={t("import.dialog.hasHeader")}
          />
        </div>

        <div className="ring-line-1 overflow-hidden rounded-[10px] ring-1 ring-inset">
          <div className="text-ink-3 text-tau-meta grid h-8 grid-cols-[180px_26px_230px_1fr] items-center px-3">
            <span>{t("import.dialog.sourceColumn")}</span>
            <span />
            <span>{t("import.dialog.target")}</span>
            <span>{t("import.dialog.after")}</span>
          </div>
          {source.headers.map((header, index) => {
            const target = targets[index];
            const report = plan?.columns[index] ?? { invalid: 0, skipped: false, newOptions: [] };
            const column =
              target.kind === "column"
                ? columns.find(item => item.id === target.columnId)
                : undefined;
            return (
              <div
                key={`${sourceKey}:${index}`}
                className="border-line-2 grid min-h-11 grid-cols-[180px_26px_230px_1fr] items-center border-t px-3 py-1.5"
              >
                <span className="flex min-w-0 flex-col">
                  <span className="text-ink-1 truncate">{header}</span>
                  <span className="text-ink-3 text-tau-meta truncate">
                    {sampleOf(source.records.slice(0, 20).map(row => row[index]))}
                  </span>
                </span>
                <ArrowRight className="text-ink-3 size-3.5" />
                <Select
                  size="sm"
                  className={cn(
                    "w-[214px]",
                    target.kind === "new" && "[&_button]:text-accent-text"
                  )}
                  matchTriggerWidth={false}
                  searchable
                  options={targetOptions(index)}
                  value={targetKey(target)}
                  onValueChange={value => setTarget(index, value)}
                />
                <span className="text-tau-meta flex flex-wrap items-center gap-1.5">
                  {target.kind === "skip" ? null : report.skipped ? (
                    <span className="text-ink-3">{t("import.dialog.notWritable")}</span>
                  ) : report.invalid > 0 ? (
                    <span className="bg-warn-soft text-warn inline-flex h-[22px] items-center gap-1 rounded-full px-2">
                      <TriangleAlert className="size-3" />
                      {t("import.dialog.invalid", {
                        count: report.invalid,
                        type: pluginDisplayName(
                          t,
                          column?.type ?? (target.kind === "new" ? target.type : ""),
                          ""
                        ),
                      })}
                    </span>
                  ) : report.newOptions.length ? (
                    <span className="text-ink-3">
                      {t("import.dialog.newOptions", {
                        names: report.newOptions.slice(0, 4).join("、"),
                      })}
                    </span>
                  ) : (
                    <span className="text-tag-1">{t("import.dialog.ok")}</span>
                  )}
                </span>
              </div>
            );
          })}
        </div>

        {matchColumnId && rows.length > 0 && (
          <div className="flex flex-col gap-2">
            <span className="text-ink-2 text-tau-meta font-medium">
              {t("import.dialog.duplicateTitle", { column: matchColumn?.title ?? "" })}
            </span>
            <div className="grid grid-cols-3 gap-2">
              {duplicateModes.map(item => (
                <button
                  key={item.mode}
                  type="button"
                  onClick={() =>
                    setDuplicate(
                      item.mode === "append"
                        ? { mode: "append" }
                        : { mode: item.mode, columnId: matchColumnId }
                    )
                  }
                  className={cn(
                    "rounded-[10px] px-3 py-2.5 text-left ring-inset",
                    duplicate.mode === item.mode ? "ring-accent ring-[1.5px]" : "ring-line-1 ring-1"
                  )}
                >
                  <span className="text-ink-1 block font-medium">{item.title}</span>
                  <span className="text-ink-3 text-tau-meta block">{item.hint}</span>
                </button>
              ))}
            </div>
            {duplicate.mode !== "append" && mappedColumnIds.length > 1 && (
              <div className="text-ink-2 text-tau-sm flex items-center gap-2">
                {t("import.dialog.matchBy")}
                <Select
                  size="sm"
                  className="w-auto min-w-32"
                  matchTriggerWidth={false}
                  options={mappedColumnIds.map(id => ({
                    value: id,
                    label: columns.find(item => item.id === id)?.title ?? id,
                  }))}
                  value={matchColumnId}
                  onValueChange={columnId =>
                    setDuplicate({ mode: duplicate.mode as "update" | "skip", columnId })
                  }
                />
              </div>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
};

function OptionLabel({
  column,
  pluginManager,
}: {
  column: ColumnDef;
  pluginManager: PluginManager;
}) {
  return (
    <span className="flex items-center gap-2">
      <ColumnIcon type={column.type} pluginManager={pluginManager} />
      {column.title}
    </span>
  );
}

export default ImportDialog;
