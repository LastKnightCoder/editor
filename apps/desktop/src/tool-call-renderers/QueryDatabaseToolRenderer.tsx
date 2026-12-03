import { useState } from "react";
import { AlertCircle, Check, ChevronDown, ChevronRight, Database } from "lucide-react";
import { cn } from "@tau/ui";
import { ToolBadge, ToolCard, ToolCardBody, ToolCardHeader, ToolValuePill } from "@tau/chat-ui";
import DataTableOpenButton from "./DataTableOpenButton";
import { useDataTableToolI18n } from "./data-table.i18n";
import type { ToolCallCustomRendererProps } from "./types";

interface QueryToolPayload {
  ok?: boolean;
  databaseName?: string;
  kind?: "query-run" | "query-create" | "query-update";
  tableId?: number | null;
  itemId?: number | null;
  title?: string | null;
  language?: "dsl" | "javascript";
  code?: string;
  revision?: number;
  verified?: boolean;
  totalRows?: number;
  truncated?: boolean;
  dependencies?: string[];
  columns?: Array<{ key: string; title: string; type: string }>;
  previewRows?: Array<Record<string, string>>;
  error?: string;
}

function parsePayload(output?: string): QueryToolPayload | null {
  if (!output) return null;
  try {
    const parsed = JSON.parse(output) as QueryToolPayload;
    if (
      parsed &&
      typeof parsed === "object" &&
      (parsed.kind === "query-run" ||
        parsed.kind === "query-create" ||
        parsed.kind === "query-update")
    ) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

const QueryDatabaseToolRenderer = ({
  execution,
  isDark,
  renderDefault,
}: ToolCallCustomRendererProps) => {
  const payload = parsePayload(execution.output);
  if (!payload) return <>{renderDefault()}</>;
  return (
    <QueryDatabaseResult
      key={`${execution.toolCallId}:${payload.kind}:${payload.ok}`}
      payload={payload}
      isDark={isDark}
    />
  );
};

function QueryDatabaseResult({ payload, isDark }: { payload: QueryToolPayload; isDark: boolean }) {
  const { t } = useDataTableToolI18n();
  const isRun = payload.kind === "query-run";
  const failed = payload.ok === false;
  const [expanded, setExpanded] = useState(failed);
  const [showCodePreview, setShowCodePreview] = useState(failed);

  const langLabel = payload.language === "javascript" ? "JS" : "DSL";
  const columns = payload.columns ?? [];
  const previewRows = payload.previewRows ?? [];
  const openItemId =
    payload.ok && typeof payload.itemId === "number" && payload.itemId > 0 ? payload.itemId : null;

  const renderPreviewTable = () => {
    if (!previewRows.length || !columns.length) return null;
    const shownCols = columns.slice(0, 5);
    return (
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-[12px]">
          <thead>
            <tr className="border-line-2 text-ink-3 border-b text-[11px]">
              {shownCols.map(col => (
                <th key={col.key} className="py-1 pr-3 text-left font-medium">
                  {col.title || col.key}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {previewRows.map((row, idx) => (
              <tr key={idx} className="border-line-2 border-b last:border-b-0">
                {shownCols.map(col => (
                  <td
                    key={col.key}
                    className="text-ink-1 max-w-[180px] truncate py-1.5 pr-3 align-top"
                  >
                    {col.type === "boolean" && (row[col.key] === "true" || row[col.key] === "false")
                      ? t(row[col.key] === "true" ? "value.true" : "value.false")
                      : row[col.key] || "—"}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  };

  if (isRun) {
    const titleText = failed
      ? t("query.runFailed")
      : payload.title
        ? t("query.namedRunPassed", { title: payload.title })
        : t("query.runPassed");

    return (
      <ToolCard isDark={isDark}>
        <ToolCardHeader isDark={isDark}>
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded(prev => !prev)}
            className="flex w-full min-w-0 cursor-pointer flex-wrap items-center gap-2 text-left"
          >
            <span
              className={cn(
                "grid size-5 shrink-0 place-items-center rounded-[6px]",
                failed ? "bg-danger-soft text-danger" : "bg-tag-1-soft text-tag-1"
              )}
            >
              {failed ? (
                <AlertCircle className="size-3.5" strokeWidth={1.75} />
              ) : (
                <Check className="size-3.5" strokeWidth={2} />
              )}
            </span>
            <span className="text-ink-1 text-[12.5px] font-medium">{titleText}</span>
            {!failed && typeof payload.totalRows === "number" && (
              <ToolBadge isDark={isDark}>
                {t("query.matches", { rows: payload.totalRows, columns: columns.length })}
              </ToolBadge>
            )}
            {payload.language && <ToolBadge isDark={isDark}>{langLabel}</ToolBadge>}
            <span className="text-ink-3 ml-auto inline-flex items-center gap-0.5 text-[11.5px]">
              {expanded ? (
                <>
                  <span>{t("preview.collapse")}</span>
                  <ChevronDown className="size-3.5" strokeWidth={1.75} />
                </>
              ) : (
                <>
                  <span>{t("preview.expand")}</span>
                  <ChevronRight className="size-3.5" strokeWidth={1.75} />
                </>
              )}
            </span>
          </button>
        </ToolCardHeader>

        {expanded && (
          <ToolCardBody>
            <div className="space-y-2.5">
              {failed && payload.error && (
                <div
                  role="alert"
                  className="bg-danger-soft text-danger rounded-[8px] px-3 py-2 text-[12px] leading-relaxed"
                >
                  {payload.error}
                </div>
              )}
              {payload.code && (
                <pre className="border-line-2 bg-surface text-ink-1 overflow-x-auto rounded-[8px] border px-3 py-2 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap">
                  {payload.code}
                </pre>
              )}
              {!failed && renderPreviewTable()}
              {!failed && payload.dependencies?.length ? (
                <div className="text-ink-3 text-[11.5px]">
                  {t("query.dependencies", { sources: payload.dependencies.join(" · ") })}
                </div>
              ) : null}
            </div>
          </ToolCardBody>
        )}
      </ToolCard>
    );
  }

  // create_query_database / update_query_database
  const actionLabel =
    payload.kind === "query-create"
      ? failed
        ? t("query.createFailed")
        : t("query.created", {
            title: payload.title ? t("table.label", { title: payload.title }) : "",
          })
      : failed
        ? t("query.updateFailed")
        : t("query.updated", {
            title: payload.title ? t("table.label", { title: payload.title }) : "",
          });

  return (
    <ToolCard isDark={isDark}>
      <ToolCardHeader isDark={isDark}>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span
            className={cn(
              "grid size-5 shrink-0 place-items-center rounded-[6px]",
              failed ? "bg-danger-soft text-danger" : "bg-accent-soft text-accent-text"
            )}
          >
            {failed ? (
              <AlertCircle className="size-3.5" strokeWidth={1.75} />
            ) : (
              <Database className="size-3.5" strokeWidth={1.75} />
            )}
          </span>
          <span className="text-ink-1 text-[13px] font-medium">{actionLabel}</span>
          {!failed && payload.verified && typeof payload.totalRows === "number" && (
            <ToolBadge isDark={isDark}>
              {t("query.verified", { count: payload.totalRows })}
            </ToolBadge>
          )}
          {!failed && payload.language && (
            <ToolBadge isDark={isDark}>
              {langLabel}
              {payload.revision ? ` · v${payload.revision}` : ""}
            </ToolBadge>
          )}
          {openItemId !== null && (
            <DataTableOpenButton
              databaseName={payload.databaseName}
              itemId={openItemId}
              tableId={payload.tableId}
              query
            />
          )}
        </div>
      </ToolCardHeader>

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

          {!failed && (payload.dependencies?.length || columns.length > 0) && (
            <div className="flex flex-wrap gap-1.5">
              {payload.dependencies?.length ? (
                <ToolValuePill isDark={isDark}>
                  {t("query.sources", { sources: payload.dependencies.join(", ") })}
                </ToolValuePill>
              ) : null}
              {columns.length > 0 && (
                <ToolValuePill isDark={isDark}>
                  {t("query.columns", {
                    columns: columns
                      .map(c => c.title || c.key)
                      .slice(0, 6)
                      .join(" · "),
                  })}
                  {columns.length > 6 ? t("query.moreColumns", { count: columns.length }) : ""}
                </ToolValuePill>
              )}
            </div>
          )}

          {(payload.code || previewRows.length > 0) && (
            <div>
              <button
                type="button"
                aria-expanded={showCodePreview}
                onClick={() => setShowCodePreview(prev => !prev)}
                className="text-ink-3 hover:text-ink-1 inline-flex cursor-pointer items-center gap-1 text-[11.5px] transition-colors"
              >
                {showCodePreview ? (
                  <>
                    <ChevronDown className="size-3.5" strokeWidth={1.75} />
                    <span>{t("query.collapseCode")}</span>
                  </>
                ) : (
                  <>
                    <ChevronRight className="size-3.5" strokeWidth={1.75} />
                    <span>{t("query.expandCode")}</span>
                  </>
                )}
              </button>
              {showCodePreview && (
                <div className="mt-2 space-y-2.5">
                  {payload.code && (
                    <pre className="border-line-2 bg-surface text-ink-1 overflow-x-auto rounded-[8px] border px-3 py-2 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap">
                      {payload.code}
                    </pre>
                  )}
                  {!failed && renderPreviewTable()}
                </div>
              )}
            </div>
          )}
        </div>
      </ToolCardBody>
    </ToolCard>
  );
}

export default QueryDatabaseToolRenderer;
