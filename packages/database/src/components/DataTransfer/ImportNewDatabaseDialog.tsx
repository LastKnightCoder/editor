import { useMemo, useState } from "react";
import { ChevronDown, Check } from "lucide-react";
import { Button, Checkbox, Dialog, Input, Menu, Select, cn } from "@tau/ui";
import type { CellPlugin, ColumnDef, RowData } from "../../types";
import type { ImportFile } from "../../DataTransferHostContext";
import type { DatabaseExtension } from "../../extensions";
import { installDatabaseExtensions } from "../../extensions";
import { builtInPlugins } from "../../plugins";
import { emptyRelated } from "../../core/relations";
import {
  buildImportedTable,
  detectHeader,
  sheetToSource,
  IMPORT_ROW_LIMIT,
} from "../../core/importPlan";
import { inferField } from "../../core/infer";
import { useDatabaseI18n, pluginDisplayName } from "../../i18n";
import ColumnIcon from "../../ColumnIcon";
import { NEW_COLUMN_TYPES } from "./ImportDialog";

const PREVIEW_ROWS = 6;
const noop = () => undefined;
const emptyExtensions: readonly DatabaseExtension[] = [];

export interface ImportedDatabase {
  title: string;
  columns: ColumnDef[];
  rows: RowData[];
}

/**
 * 导入为新数据库：名称默认取文件名，预览按推断出的类型渲染前几行，
 * 表头上的类型可以改，改了预览立即按新类型重排。确认后交给宿主建库。
 */
export const ImportNewDatabaseDialog = ({
  file,
  extensions = emptyExtensions,
  onCancel,
  onCreate,
}: {
  file: ImportFile;
  extensions?: readonly DatabaseExtension[];
  onCancel(): void;
  onCreate(database: ImportedDatabase): Promise<void>;
}) => {
  const { t } = useDatabaseI18n();
  const pluginManager = useMemo(
    () =>
      installDatabaseExtensions(builtInPlugins as CellPlugin<unknown>[], extensions).pluginManager,
    [extensions]
  );
  const [sheetIndex, setSheetIndex] = useState(0);
  const sheet = useMemo(
    () => file.sheets[sheetIndex] ?? { name: "", rows: [] },
    [file.sheets, sheetIndex]
  );
  const [headerChoice, setHeaderChoice] = useState<Record<number, boolean>>({});
  const hasHeader = headerChoice[sheetIndex] ?? detectHeader(sheet.rows);
  const source = useMemo(() => sheetToSource(sheet.rows, hasHeader), [sheet, hasHeader]);
  const tooMany = source.records.length > IMPORT_ROW_LIMIT;
  const defaultTitle =
    (file.sheets.length > 1 ? sheet.name : file.name.replace(/\.[^.]+$/, "")) || file.name;
  const [title, setTitle] = useState<string | null>(null);
  const [overrides, setOverrides] = useState<Record<string, { type?: string; skip?: boolean }>>({});
  const key = `${sheetIndex}:${hasHeader}`;
  const list = useMemo(
    () =>
      source.headers.map((_, index) => {
        const override = overrides[`${key}:${index}`];
        if (tooMany) return undefined;
        if (!override?.type) return override?.skip ? { skip: true } : undefined;
        const field = inferField(source.records.map(row => row[index] ?? null));
        return {
          type: override.type,
          config: field.type === override.type ? field.config : undefined,
        };
      }),
    [source, overrides, key, tooMany]
  );
  const built = useMemo(
    () =>
      tooMany
        ? { columns: [], rows: [], invalid: [] }
        : buildImportedTable({ plugins: pluginManager, related: emptyRelated }, source, list),
    [pluginManager, source, tooMany, list]
  );
  const [busy, setBusy] = useState(false);
  const counts = built.columns.reduce<Record<string, number>>((all, column) => {
    all[column.type] = (all[column.type] ?? 0) + 1;
    return all;
  }, {});
  const keptIndexes = source.headers.map((_, index) => index).filter(index => !list[index]?.skip);

  const setType = (index: number, type: string | null) =>
    setOverrides(current => ({
      ...current,
      [`${key}:${index}`]: type === null ? { skip: true } : { type },
    }));

  const create = async () => {
    setBusy(true);
    try {
      await onCreate({ title: (title ?? defaultTitle).trim() || defaultTitle, ...built });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={open => !open && onCancel()}
      title={t("import.newDatabase.title")}
      subtitle={t("import.dialog.from", { file: file.name })}
      width={900}
      footer={
        <div className="flex w-full items-center gap-2">
          <span className="text-ink-2 text-tau-sm mr-auto">
            {tooMany
              ? t("import.dialog.tooMany", { limit: IMPORT_ROW_LIMIT.toLocaleString() })
              : t("import.newDatabase.summary", {
                  columns: built.columns.length,
                  types: Object.entries(counts)
                    .map(([type, count]) => `${pluginDisplayName(t, type, type)} ${count}`)
                    .join("、"),
                })}
          </span>
          <Button variant="secondary" size="sm" onClick={onCancel}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={busy || tooMany || !built.columns.length}
            onClick={() => void create()}
          >
            {t("import.newDatabase.confirm", { count: built.rows.length })}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4 px-6 pt-2 pb-4">
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex w-80 flex-col gap-1.5">
            <span className="text-ink-2 text-tau-meta font-medium">
              {t("import.newDatabase.name")}
            </span>
            <Input value={title ?? defaultTitle} onChange={event => setTitle(event.target.value)} />
          </label>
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
        <span className="text-ink-2 text-tau-meta -mb-2 font-medium">
          {t("import.newDatabase.types")}
        </span>
        <div className="ring-line-1 overflow-x-auto rounded-[10px] ring-1 ring-inset">
          <div
            className="grid min-w-max"
            style={{ gridTemplateColumns: `repeat(${source.headers.length}, minmax(140px, 1fr))` }}
          >
            {source.headers.map((header, index) => {
              const kept = keptIndexes.indexOf(index);
              const column = kept >= 0 ? built.columns[kept] : undefined;
              return (
                <div
                  key={`h${index}`}
                  className="border-line-1 flex h-10 items-center gap-1.5 border-b px-2"
                >
                  {column && <ColumnIcon type={column.type} pluginManager={pluginManager} />}
                  <span
                    className={cn("truncate", column ? "text-ink-1" : "text-ink-3 line-through")}
                  >
                    {header}
                  </span>
                  <Menu
                    align="end"
                    trigger={
                      <button
                        type="button"
                        className="ring-line-1 text-ink-2 text-tau-micro ml-auto flex h-[22px] shrink-0 items-center gap-1 rounded-md pr-1.5 pl-2 ring-1 ring-inset"
                      >
                        {column
                          ? pluginDisplayName(t, column.type, column.type)
                          : t("import.dialog.skip")}
                        <ChevronDown className="size-3" />
                      </button>
                    }
                  >
                    {NEW_COLUMN_TYPES.map(type => (
                      <Menu.Item
                        key={type}
                        icon={<ColumnIcon type={type} pluginManager={pluginManager} />}
                        onSelect={() => setType(index, type)}
                      >
                        <span className="flex w-full items-center gap-2">
                          {pluginDisplayName(t, type, type)}
                          {column?.type === type && (
                            <Check className="text-accent-text ml-auto size-3.5" />
                          )}
                        </span>
                      </Menu.Item>
                    ))}
                    {kept !== 0 && (
                      <>
                        <Menu.Separator />
                        <Menu.Item onSelect={() => setType(index, null)}>
                          {t("import.newDatabase.skipColumn")}
                        </Menu.Item>
                      </>
                    )}
                  </Menu>
                </div>
              );
            })}
            {built.rows.slice(0, PREVIEW_ROWS).map(row =>
              source.headers.map((_, index) => {
                const kept = keptIndexes.indexOf(index);
                const column = kept >= 0 ? built.columns[kept] : undefined;
                const Renderer = column
                  ? pluginManager.getPlugin(column.type)?.Renderer
                  : undefined;
                return (
                  <div
                    key={`${row.id}:${index}`}
                    className="border-line-2 flex h-9 min-w-0 items-center overflow-hidden border-b"
                  >
                    {column && Renderer && (
                      <Renderer
                        value={pluginManager.transformAfterLoad(
                          column.type,
                          row[column.id],
                          column.config
                        )}
                        column={column}
                        theme="light"
                        readonly
                        onCellValueChange={noop}
                      />
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
        {built.invalid.some(Boolean) && (
          <p className="text-warn text-tau-sm">
            {t("import.newDatabase.invalid", { count: built.invalid.reduce((a, b) => a + b, 0) })}
          </p>
        )}
      </div>
    </Dialog>
  );
};
