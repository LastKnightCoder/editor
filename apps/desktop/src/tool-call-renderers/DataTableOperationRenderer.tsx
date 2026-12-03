import { AlertCircle, Columns3, Pencil, Plus, Trash2 } from "lucide-react";
import { cn } from "@tau/ui";
import { ToolBadge, ToolCard, ToolCardBody, ToolCardHeader, ToolValuePill } from "@tau/chat-ui";
import DataTableOpenButton from "./DataTableOpenButton";
import { useDataTableToolI18n } from "./data-table.i18n";
import type { ToolCallCustomRendererProps } from "./types";

interface DataTableOperationPayload {
  ok?: boolean;
  databaseName?: string;
  kind?:
    | "table-create"
    | "table-upsert-rows"
    | "table-add-columns"
    | "table-delete-rows"
    | "table-delete-columns"
    | "table-delete";
  tableId?: number | null;
  itemId?: number | null;
  title?: string | null;
  columnCount?: number;
  rowCount?: number;
  previousRowCount?: number | null;
  addedCount?: number;
  updatedCount?: number;
  deletedCount?: number;
  totalAffected?: number;
  columns?: Array<{ id: string; title: string; type: string }>;
  added?: Array<{ id: string; title: string; type: string; formula?: string; output?: string }>;
  deletedColumns?: Array<{ id: string; title: string; type: string }>;
  createdOptions?: Array<{ columnId: string; columnTitle: string; optionName: string }>;
  items?: Array<{ action?: "add" | "update"; rowId: string; title: string; fields?: string[] }>;
  error?: string;
}

const VALID_KINDS = new Set([
  "table-create",
  "table-upsert-rows",
  "table-add-columns",
  "table-delete-rows",
  "table-delete-columns",
  "table-delete",
]);

function parsePayload(output?: string): DataTableOperationPayload | null {
  if (!output) return null;
  try {
    const parsed = JSON.parse(output) as DataTableOperationPayload;
    if (parsed && typeof parsed === "object" && parsed.kind && VALID_KINDS.has(parsed.kind)) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

const DataTableOperationRenderer = ({
  execution,
  isDark,
  renderDefault,
}: ToolCallCustomRendererProps) => {
  const { t } = useDataTableToolI18n();
  const payload = parsePayload(execution.output);
  if (!payload) {
    return <>{renderDefault()}</>;
  }

  const failed = payload.ok === false;
  const isDelete =
    payload.kind === "table-delete-rows" ||
    payload.kind === "table-delete-columns" ||
    payload.kind === "table-delete";
  const tableLabel = payload.title
    ? t("table.label", { title: payload.title })
    : payload.tableId
      ? `#${payload.tableId}`
      : t("table.unnamed");
  const openItemId =
    !failed &&
    payload.kind !== "table-delete" &&
    typeof payload.itemId === "number" &&
    payload.itemId > 0
      ? payload.itemId
      : null;

  let heading = t("table.done");
  let badgeText = "";

  if (failed) {
    heading = t("table.failed", { table: tableLabel });
  } else if (payload.kind === "table-create") {
    heading = t("table.created", { table: tableLabel });
    badgeText = t("table.size", { columns: payload.columnCount ?? 0, rows: payload.rowCount ?? 0 });
  } else if (payload.kind === "table-upsert-rows") {
    heading = t("table.updated", { table: tableLabel });
    const parts: string[] = [];
    if (payload.addedCount) parts.push(t("table.addedRows", { count: payload.addedCount }));
    if (payload.updatedCount) parts.push(t("table.updatedRows", { count: payload.updatedCount }));
    badgeText = parts.join(" · ");
  } else if (payload.kind === "table-add-columns") {
    heading = t("table.addedColumns", { table: tableLabel, count: payload.added?.length ?? 0 });
  } else if (payload.kind === "table-delete-rows") {
    heading = t("table.deletedRows", { table: tableLabel, count: payload.deletedCount ?? 0 });
    badgeText = t("table.deleteRows");
  } else if (payload.kind === "table-delete-columns") {
    heading = t("table.deletedColumns", {
      table: tableLabel,
      count: payload.deletedColumns?.length ?? 0,
    });
    badgeText = t("table.deleteColumns");
  } else if (payload.kind === "table-delete") {
    heading = t("table.deleted", { table: tableLabel });
    badgeText =
      typeof payload.previousRowCount === "number"
        ? t("table.previousRows", { count: payload.previousRowCount })
        : t("table.delete");
  }

  const renderIcon = () => {
    if (failed) return <AlertCircle className="size-3.5" strokeWidth={1.75} />;
    if (isDelete) return <Trash2 className="size-3.5" strokeWidth={1.75} />;
    if (payload.kind === "table-create") return <Plus className="size-3.5" strokeWidth={2} />;
    if (payload.kind === "table-add-columns")
      return <Columns3 className="size-3.5" strokeWidth={1.75} />;
    return <Pencil className="size-3.5" strokeWidth={1.75} />;
  };

  const hasBody =
    (failed && Boolean(payload.error)) ||
    Boolean(payload.columns?.length) ||
    Boolean(payload.added?.length) ||
    Boolean(payload.deletedColumns?.length) ||
    Boolean(payload.createdOptions?.length) ||
    Boolean(payload.items?.length);

  return (
    <ToolCard isDark={isDark}>
      <ToolCardHeader isDark={isDark}>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span
            className={cn(
              "grid size-5 shrink-0 place-items-center rounded-[6px]",
              failed || isDelete
                ? "bg-danger-soft text-danger"
                : payload.kind === "table-create"
                  ? "bg-tag-1-soft text-tag-1"
                  : payload.kind === "table-add-columns"
                    ? "bg-accent-soft text-accent-text"
                    : "bg-tag-2-soft text-tag-2"
            )}
          >
            {renderIcon()}
          </span>
          <span className="text-ink-1 text-[13px] font-medium">{heading}</span>
          {badgeText &&
            (isDelete ? (
              <span className="bg-danger-soft text-danger inline-flex h-5 items-center rounded-full px-2 text-[11px] font-medium">
                {badgeText}
              </span>
            ) : (
              <ToolBadge isDark={isDark}>{badgeText}</ToolBadge>
            ))}
          {openItemId !== null && (
            <DataTableOpenButton
              databaseName={payload.databaseName}
              itemId={openItemId}
              tableId={payload.tableId}
            />
          )}
        </div>
      </ToolCardHeader>

      {hasBody && (
        <ToolCardBody>
          <div className="space-y-2">
            {failed && payload.error && (
              <div
                role="alert"
                className="bg-danger-soft text-danger rounded-[8px] px-3 py-2 text-[12px] leading-relaxed"
              >
                {payload.error}
              </div>
            )}

            {!failed && payload.createdOptions && payload.createdOptions.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {payload.createdOptions.map((opt, idx) => (
                  <span
                    key={`${opt.columnId}-${opt.optionName}-${idx}`}
                    className="bg-accent-soft/60 text-accent-text inline-flex h-[22px] items-center rounded-[6px] px-2 text-[11.5px]"
                  >
                    {t("table.createdOption", { column: opt.columnTitle, option: opt.optionName })}
                  </span>
                ))}
              </div>
            )}

            {!failed && payload.columns && payload.columns.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {payload.columns.map(col => (
                  <ToolValuePill key={col.id} isDark={isDark}>
                    {col.title}（{col.type}）
                  </ToolValuePill>
                ))}
              </div>
            )}

            {!failed && payload.added && payload.added.length > 0 && (
              <div className="space-y-1.5">
                <div className="flex flex-wrap gap-1.5">
                  {payload.added.map(col => (
                    <ToolValuePill key={col.id} isDark={isDark}>
                      {col.title}（{col.type}
                      {col.output ? ` · ${col.output}` : ""}）
                    </ToolValuePill>
                  ))}
                </div>
                {payload.added
                  .filter(col => Boolean(col.formula))
                  .map(col => (
                    <pre
                      key={col.id}
                      className="border-line-2 bg-surface text-ink-1 overflow-x-auto rounded-[8px] border px-3 py-1.5 font-mono text-[11.5px]"
                    >
                      {col.title} = {col.formula}
                    </pre>
                  ))}
              </div>
            )}

            {!failed && payload.deletedColumns && payload.deletedColumns.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {payload.deletedColumns.map(col => (
                  <ToolValuePill key={col.id} isDark={isDark}>
                    {col.title}（{col.type}）
                  </ToolValuePill>
                ))}
              </div>
            )}

            {!failed && payload.items && payload.items.length > 0 && (
              <div className="divide-line-2 divide-y text-[12px]">
                {payload.items.slice(0, 5).map(item => {
                  const action =
                    payload.kind === "table-delete-rows"
                      ? "delete"
                      : item.action === "add"
                        ? "add"
                        : "update";
                  return (
                    <div
                      key={item.rowId}
                      className="flex items-center gap-2 py-1.5 first:pt-0 last:pb-0"
                    >
                      <span
                        className={cn(
                          "w-9 shrink-0 rounded-[4px] py-0.5 text-center font-mono text-[10.5px]",
                          action === "add"
                            ? "bg-tag-1-soft text-tag-1"
                            : action === "delete"
                              ? "bg-danger-soft text-danger"
                              : "bg-tag-2-soft text-tag-2"
                        )}
                      >
                        {t(
                          action === "add"
                            ? "action.add"
                            : action === "delete"
                              ? "action.delete"
                              : "action.update"
                        )}
                      </span>
                      <span className="text-ink-1 min-w-0 truncate font-medium">{item.title}</span>
                      {item.fields?.length ? (
                        <span className="text-ink-3 ml-auto shrink-0 text-[11px]">
                          {item.fields.slice(0, 3).join(" · ")}
                        </span>
                      ) : null}
                    </div>
                  );
                })}
                {(payload.totalAffected ?? payload.deletedCount ?? 0) > 5 && (
                  <div className="text-ink-3 pt-1.5 text-[11.5px]">
                    {t("table.moreItems", {
                      count: (payload.totalAffected ?? payload.deletedCount ?? 0) - 5,
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        </ToolCardBody>
      )}
    </ToolCard>
  );
};

export default DataTableOperationRenderer;
