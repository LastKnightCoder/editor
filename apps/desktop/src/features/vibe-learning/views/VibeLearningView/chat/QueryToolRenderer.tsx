import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Search } from "lucide-react";
import type { ToolCallCustomRendererProps } from "@/tool-call-renderers/types";
import { notebookCount, notebookTranslator, useNotebookI18n } from "@/features/vibe-learning/i18n";
import { toast } from "@tau/ui";
import useSettingStore from "@/stores/useSettingStore";
import { openPage } from "@/services/page-navigation";
import {
  citationTargetFromResult,
  formatVLCitationLocation,
  type VLCitationTarget,
} from "@/utils/vlCitation";
import { useVLTaskStore } from "../tasks/store";
const t = notebookTranslator.t;

interface QueryHit extends VLCitationTarget {
  snippet: string;
}

const asPositiveInt = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isInteger(v) && v > 0 ? v : undefined;

const asNonNegativeInt = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : undefined;

const asText = (v: unknown): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");

function extractHit(
  item: unknown,
  origin: { databaseName: string; projectId: number }
): QueryHit | null {
  if (!item || typeof item !== "object") return null;
  const r = item as Record<string, unknown>;
  const target = citationTargetFromResult(r, origin);
  if (!target) return null;
  const resourceId = asPositiveInt(r.resourceId);
  if (!resourceId) return null;
  const resourceName = asText(r.resourceName);
  const startLine =
    asPositiveInt(r.chunkStartLine) ?? asPositiveInt(r.startLine) ?? asPositiveInt(r.lineNumber);
  const endLine = asPositiveInt(r.chunkEndLine) ?? asPositiveInt(r.endLine) ?? startLine;
  const startOffset = asNonNegativeInt(r.startOffset);
  const endOffset = asNonNegativeInt(r.endOffset);
  const snippet = asText(r.preview || r.displayContent || r.content || r.matchedText).slice(0, 120);
  return {
    ...target,
    resourceId,
    resourceName: resourceName || undefined,
    startLine,
    endLine,
    startOffset,
    endOffset,
    previewText: snippet || undefined,
    snippet,
  };
}

function parseQueryPayload(raw: string | undefined): {
  projectId: number;
  databaseName: string;
  hits: QueryHit[];
  listCount?: number;
  outlineCount?: number;
  isRead?: boolean;
} | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed.success !== true) return null;
    const projectId = asPositiveInt(parsed.projectId);
    if (!projectId || typeof parsed.databaseName !== "string" || !parsed.databaseName) return null;
    const databaseName = parsed.databaseName;
    const origin = { databaseName, projectId };
    if (
      Array.isArray(parsed.contexts) &&
      parsed.contexts.some(
        item =>
          !item || typeof item !== "object" || (item as Record<string, unknown>).success !== true
      )
    )
      return null;
    if (
      Array.isArray(parsed.searches) &&
      parsed.searches.some(
        item => item && typeof item === "object" && (item as Record<string, unknown>).error
      )
    )
      return null;

    const hits: QueryHit[] = [];
    const seen = new Set<string>();
    const pushHit = (hit: QueryHit | null) => {
      if (!hit) return;
      const key = `${hit.resourceId}:${hit.startLine ?? ""}:${hit.startOffset ?? ""}`;
      if (seen.has(key)) return;
      seen.add(key);
      hits.push(hit);
    };

    if (Array.isArray(parsed.results)) {
      parsed.results.forEach(item => pushHit(extractHit(item, origin)));
      return { databaseName, projectId, hits };
    }
    if (Array.isArray(parsed.searches)) {
      for (const batch of parsed.searches) {
        if (
          batch &&
          typeof batch === "object" &&
          Array.isArray((batch as { results?: unknown }).results)
        ) {
          (batch as { results: unknown[] }).results.forEach(item =>
            pushHit(extractHit(item, origin))
          );
        }
      }
      return { databaseName, projectId, hits };
    }
    if (Array.isArray(parsed.contexts)) {
      parsed.contexts.forEach(item => pushHit(extractHit(item, origin)));
      return { databaseName, projectId, hits, isRead: true };
    }
    if (typeof parsed.resourceId === "number") {
      pushHit(extractHit(parsed, origin));
      return { databaseName, projectId, hits, isRead: true };
    }
    if (Array.isArray(parsed.outlines)) {
      return { databaseName, projectId, hits: [], outlineCount: parsed.outlines.length };
    }
    if (Array.isArray(parsed.resources)) {
      return { databaseName, projectId, hits: [], listCount: parsed.resources.length };
    }
    return null;
  } catch {
    return null;
  }
}

/** vibe_learning_query 工具结果的轻量淡墨折叠渲染：默认一行，展开可点命中项直达原文 */
const VLQueryToolRenderer = ({ execution, renderDefault }: ToolCallCustomRendererProps) => {
  useNotebookI18n();
  const [expanded, setExpanded] = useState(false);
  const requestOpen = useVLTaskStore(s => s.requestOpen);
  const databaseName = useSettingStore(s => s.setting.database.active);

  const parsed = useMemo(
    () => (execution.status === "success" ? parseQueryPayload(execution.output) : null),
    [execution.status, execution.output]
  );

  if (!parsed) return renderDefault();

  const summary =
    parsed.outlineCount !== undefined
      ? notebookCount("citation.queryOutlined", parsed.outlineCount)
      : parsed.listCount !== undefined
        ? notebookCount("citation.queryListed", parsed.listCount)
        : parsed.isRead && parsed.hits.length <= 1
          ? t("citation.queryReading")
          : notebookCount("citation.querySummary", parsed.hits.length);

  const hasExpandableHits = parsed.hits.length > 0;

  return (
    <div className="my-1 flex flex-col gap-1">
      <button
        type="button"
        disabled={!hasExpandableHits}
        onClick={() => hasExpandableHits && setExpanded(prev => !prev)}
        className="text-tau-micro text-ink-3 hover:text-ink-2 inline-flex cursor-pointer items-center gap-1.5 self-start py-0.5 transition-colors disabled:cursor-default"
      >
        <Search className="size-3 shrink-0" strokeWidth={1.75} />
        <span>{summary}</span>
        {hasExpandableHits &&
          (expanded ? (
            <ChevronDown className="size-3 shrink-0" strokeWidth={1.75} />
          ) : (
            <ChevronRight className="size-3 shrink-0" strokeWidth={1.75} />
          ))}
      </button>

      {expanded && hasExpandableHits && (
        <div className="border-line-2 bg-hover/40 flex flex-col gap-0.5 rounded-[8px] border p-1.5">
          {parsed.hits.slice(0, 12).map((hit, idx) => {
            const loc = formatVLCitationLocation(hit);
            return (
              <button
                key={`${hit.resourceId}-${idx}`}
                type="button"
                onClick={() => {
                  if (
                    parsed.databaseName.replace(/\.db$/, "") !== databaseName.replace(/\.db$/, "")
                  ) {
                    toast.warning(t("citation.scopeMismatch"));
                    return;
                  }
                  try {
                    openPage("vibe-learning-detail", { id: parsed.projectId });
                    requestOpen(parsed.projectId, { kind: "citation", citation: hit });
                  } catch (error) {
                    console.warn("[Notebook] 无法打开引用所在页面", error);
                    toast.warning(t("citation.unavailable"));
                  }
                }}
                className="hover:bg-hover text-tau-micro text-ink-2 hover:text-ink-1 flex w-full cursor-pointer items-baseline gap-2 rounded-[6px] px-2 py-1 text-left transition-colors"
              >
                {loc && (
                  <span className="text-accent-text shrink-0 font-mono text-[11px] tabular-nums">
                    {loc}
                  </span>
                )}
                <span className="min-w-0 flex-1 truncate">
                  {hit.resourceName && (
                    <span className="text-ink-1 mr-1.5 font-medium">{hit.resourceName}</span>
                  )}
                  {hit.snippet}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default VLQueryToolRenderer;
