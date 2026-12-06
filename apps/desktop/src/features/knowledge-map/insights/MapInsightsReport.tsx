import { insightActionText as actionText } from "@/services/insight-actions.i18n";
/**
 * 知识地图右侧的平铺洞见清单：顶部状态切签（待处理 / 暂缓 / 已完成）与主题筛选，
 * 列表项以留白与细底线分隔（无套娃卡片），选中项左侧细色条提示并展开行动按钮。
 * 读的过程中保留真实的阶段说明。
 */

import { Loader2, RefreshCw, CircleHelp, Check } from "lucide-react";
import { Button, IconButton, cn } from "@tau/ui";
import type { InsightAsk } from "@/types/content-insights";
import type {
  KnowledgeEndpoint,
  KnowledgeInsightsPhase,
  KnowledgeMarkKind,
} from "@/types/knowledge-insights";
import { type MapFinding } from "./model";
import { useMapInsightsI18n, insightPhaseText, insightSummary } from "./i18n";

export type MapFindingStatusTab = "open" | "deferred" | "linked";
export type MapTopicFilter = "all" | "cross" | number;

export interface MapTopicOption {
  topicId: number;
  label: string;
  count: number;
}

export interface MapInsightsReportProps {
  reading: boolean;
  phase: KnowledgeInsightsPhase | null;
  findings: MapFinding[];
  asks: Array<{ nodeId: number; ask: InsightAsk }>;
  topics: MapTopicOption[];
  topicFilter: MapTopicFilter;
  statusTab: MapFindingStatusTab;
  selectedKey: string | null;
  counts: { open: number; deferred: number; linked: number };
  onTopicFilter(filter: MapTopicFilter): void;
  onStatusTab(tab: MapFindingStatusTab): void;
  onSelect(key: string): void;
  onLink(finding: MapFinding): void;
  onWriteCard(finding: MapFinding): void;
  onCompose(finding: MapFinding): void;
  onDefer(finding: MapFinding): void;
  onDismiss(finding: MapFinding): void;
  onReopen(finding: MapFinding): void;
  onOpenOutput(finding: MapFinding): void;
  onOpenTodo(finding: MapFinding): void;
  onOpenEnd(end: KnowledgeEndpoint): void;
  onAsk(nodeId: number, ask: InsightAsk): void;
  onReanalyze(): void;
}

const KIND_STYLE: Record<KnowledgeMarkKind, { label: string; cls: string }> = {
  bridge: {
    get label() {
      return actionText("bridge");
    },
    cls: "bg-info-soft text-info",
  },
  asked: {
    get label() {
      return actionText("asked");
    },
    cls: "bg-tag-3-soft text-tag-3",
  },
  pattern: {
    get label() {
      return actionText("pattern");
    },
    cls: "bg-accent-soft text-accent-text",
  },
  chain: {
    get label() {
      return actionText("chain");
    },
    cls: "bg-warn-soft text-warn",
  },
  gap: {
    get label() {
      return actionText("gap");
    },
    cls: "bg-ok-soft text-ok",
  },
  dup: {
    get label() {
      return actionText("dup");
    },
    cls: "bg-warn-soft text-warn",
  },
  conflict: {
    get label() {
      return actionText("conflict");
    },
    cls: "bg-danger-soft text-danger",
  },
  belong: {
    get label() {
      return actionText("belong");
    },
    cls: "bg-hover text-ink-2",
  },
  thin: {
    get label() {
      return actionText("thin");
    },
    cls: "bg-hover text-ink-2",
  },
};

function primaryLabel(kind: KnowledgeMarkKind): string {
  if (kind === "bridge") return actionText("linkDocuments");
  if (kind === "asked") return actionText("writeConversation");
  if (kind === "gap") return actionText("composeArticle");
  return actionText("writeMaterials");
}

export function MapInsightsReport({
  reading,
  phase,
  findings,
  asks,
  topics,
  topicFilter,
  statusTab,
  selectedKey,
  counts,
  onTopicFilter,
  onStatusTab,
  onSelect,
  onLink,
  onWriteCard,
  onCompose,
  onDefer,
  onDismiss,
  onReopen,
  onOpenOutput,
  onOpenTodo,
  onOpenEnd,
  onAsk,
  onReanalyze,
}: MapInsightsReportProps) {
  const { t, locale } = useMapInsightsI18n();

  if (reading) {
    return (
      <aside className="border-line-2 animate-fadeIn flex w-[360px] flex-none flex-col border-l px-5 py-5">
        <div className="text-ink-2 flex items-center gap-2 text-[13px]">
          <Loader2 className="text-accent size-4 animate-spin" strokeWidth={1.75} />
          <span>{insightPhaseText(phase, locale, t)}</span>
        </div>
      </aside>
    );
  }

  const tabs: Array<{ id: MapFindingStatusTab; label: string; count: number }> = [
    { id: "open", label: actionText("openStatus"), count: counts.open },
    { id: "deferred", label: actionText("deferredStatus"), count: counts.deferred },
    { id: "linked", label: actionText("completedStatus"), count: counts.linked },
  ];

  const handlePrimary = (finding: MapFinding) => {
    const { kind } = finding.mark;
    if (kind === "bridge") onLink(finding);
    else if (kind === "gap") onCompose(finding);
    else onWriteCard(finding);
  };

  return (
    <aside
      className="border-line-2 bg-surface animate-fadeIn flex w-[360px] flex-none flex-col overflow-hidden border-l"
      data-map-insights-report
    >
      {/* 顶部栏头：标题 + 状态切签 + 重算 */}
      <div className="border-line-2 flex h-11 flex-none items-center gap-1.5 border-b px-4">
        <span className="text-ink-1 text-[13px] font-semibold">{actionText("mapInsights")}</span>
        <span className="flex-1" />
        <div className="flex items-center gap-0.5">
          {tabs.map(tab => (
            <button
              key={tab.id}
              type="button"
              onClick={() => onStatusTab(tab.id)}
              className={cn(
                "rounded-tau-sm px-2 py-0.5 text-[12px] transition-colors",
                statusTab === tab.id
                  ? "bg-hover text-ink-1 font-semibold"
                  : "text-ink-3 hover:text-ink-1"
              )}
            >
              {tab.label} <span className="tabular-nums">{tab.count}</span>
            </button>
          ))}
        </div>
        <IconButton
          className="size-6"
          title={t("insights.reanalyze")}
          aria-label={t("insights.reanalyze")}
          onClick={onReanalyze}
        >
          <RefreshCw size={13} strokeWidth={1.75} />
        </IconButton>
      </div>

      {/* 主题筛选芯片 */}
      <div className="border-line-2 flex flex-none flex-wrap items-center gap-1 border-b px-4 py-2">
        <button
          type="button"
          onClick={() => onTopicFilter("all")}
          className={cn(
            "rounded-tau-sm h-6 px-2 text-[12px] transition-colors",
            topicFilter === "all"
              ? "bg-selected text-accent-text font-medium"
              : "text-ink-2 hover:bg-hover hover:text-ink-1"
          )}
        >
          {actionText("all")}
        </button>
        <button
          type="button"
          onClick={() => onTopicFilter("cross")}
          className={cn(
            "rounded-tau-sm h-6 px-2 text-[12px] transition-colors",
            topicFilter === "cross"
              ? "bg-selected text-accent-text font-medium"
              : "text-ink-2 hover:bg-hover hover:text-ink-1"
          )}
        >
          {actionText("crossTopic")}
        </button>
        {topics.map(topic => (
          <button
            key={topic.topicId}
            type="button"
            onClick={() => onTopicFilter(topic.topicId)}
            className={cn(
              "rounded-tau-sm h-6 max-w-[140px] truncate px-2 text-[12px] transition-colors",
              topicFilter === topic.topicId
                ? "bg-selected text-accent-text font-medium"
                : "text-ink-2 hover:bg-hover hover:text-ink-1"
            )}
          >
            {topic.label}
          </button>
        ))}
      </div>

      {/* 平铺洞见清单（无硬框卡片套娃） */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {findings.length === 0 ? (
          <div className="text-ink-3 px-4 py-10 text-center text-[12.5px]">
            {statusTab === "open"
              ? actionText("noPending")
              : statusTab === "deferred"
                ? actionText("noDeferred")
                : actionText("noCompleted")}
          </div>
        ) : (
          findings.map(finding => {
            const { mark } = finding;
            const style = KIND_STYLE[mark.kind] ?? KIND_STYLE.pattern;
            const isSelected = selectedKey === finding.key;
            const summary = insightSummary(mark, t);
            return (
              <div
                key={finding.key}
                role="button"
                tabIndex={0}
                onClick={() => onSelect(finding.key)}
                onKeyDown={e => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelect(finding.key);
                  }
                }}
                data-map-finding={mark.id}
                className={cn(
                  "border-line-2 relative flex cursor-pointer flex-col gap-1.5 border-b px-4 py-3.5 text-left transition-colors",
                  isSelected ? "bg-surface-hover" : "hover:bg-hover"
                )}
              >
                {isSelected && (
                  <span
                    aria-hidden
                    className="bg-accent absolute top-2.5 bottom-2.5 left-0 w-[2.5px] rounded-r"
                  />
                )}

                <div className="flex items-center gap-1.5">
                  <span
                    className={cn(
                      "rounded-tau-sm inline-flex h-5 items-center px-1.5 text-[11px] font-medium",
                      style.cls
                    )}
                  >
                    {style.label}
                  </span>
                  {finding.topicLabel && (
                    <span className="text-ink-3 truncate text-[11px]">{finding.topicLabel}</span>
                  )}
                  <span className="flex-1" />
                  {mark.status === "linked" && (
                    <span className="bg-ok-soft text-ok inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px]">
                      <Check size={11} strokeWidth={2} />
                      {actionText("completedStatus")}
                    </span>
                  )}
                  {mark.status === "deferred" && (
                    <span className="bg-warn-soft text-warn rounded px-1.5 py-0.5 text-[11px]">
                      {actionText("inTodo")}
                    </span>
                  )}
                </div>

                <div className="text-ink-1 text-[13px] leading-[1.5] font-semibold">{summary}</div>
                {mark.why && <p className="text-ink-2 text-[12px] leading-[1.6]">{mark.why}</p>}

                {mark.ends.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1 pt-0.5">
                    {mark.ends.map((end, idx) => (
                      <button
                        key={`${end.ref.kind}:${end.ref.id}:${idx}`}
                        type="button"
                        title={actionText("openEditableFull")}
                        onClick={e => {
                          e.stopPropagation();
                          onOpenEnd(end);
                        }}
                        className="bg-hover text-ink-2 hover:bg-selected hover:text-accent-text inline-flex max-w-full items-center gap-1.5 rounded px-2 py-0.5 text-[12px] transition-colors"
                      >
                        <span className="bg-accent size-1.5 shrink-0 rounded-full opacity-75" />
                        <span className="truncate">{end.title}</span>
                      </button>
                    ))}
                  </div>
                )}

                {isSelected && mark.status === "open" && (
                  <div
                    className="flex flex-wrap items-center gap-1.5 pt-1"
                    onClick={e => e.stopPropagation()}
                  >
                    <Button size="sm" variant="primary" onClick={() => handlePrimary(finding)}>
                      {primaryLabel(mark.kind)}
                    </Button>
                    {mark.kind !== "bridge" && mark.kind !== "gap" && (
                      <Button size="sm" variant="secondary" onClick={() => onCompose(finding)}>
                        {actionText("compose")}
                      </Button>
                    )}
                    {mark.kind === "gap" && (
                      <Button size="sm" variant="secondary" onClick={() => onWriteCard(finding)}>
                        {actionText("writeMaterials")}
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" onClick={() => onDefer(finding)}>
                      {actionText("addTodo")}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => onDismiss(finding)}>
                      {actionText("dismiss")}
                    </Button>
                  </div>
                )}

                {isSelected && mark.status !== "open" && (
                  <div
                    className="flex items-center justify-between pt-1"
                    onClick={e => e.stopPropagation()}
                  >
                    <span className="text-ink-3 text-[11.5px]">
                      {mark.status === "linked"
                        ? actionText("insightCompleted")
                        : actionText("deferredHint")}
                    </span>
                    {(mark.output || mark.composition) && (
                      <Button size="sm" variant="ghost" onClick={() => onOpenOutput(finding)}>
                        {actionText("openOutput")}
                      </Button>
                    )}
                    {mark.todoId && (
                      <Button size="sm" variant="ghost" onClick={() => onOpenTodo(finding)}>
                        {actionText("viewTodo")}
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" onClick={() => onReopen(finding)}>
                      {actionText("reopen")}
                    </Button>
                  </div>
                )}
              </div>
            );
          })
        )}

        {asks.length > 0 && statusTab === "open" && (
          <div className="border-line-2 border-t px-4 py-3">
            <div className="text-ink-3 mb-2 text-[11px] font-semibold">
              {actionText("moreThoughts")}
            </div>
            <div className="flex flex-col gap-1">
              {asks.map(({ nodeId, ask }) => (
                <button
                  key={`${nodeId}:${ask.id}`}
                  type="button"
                  onClick={() => onAsk(nodeId, ask)}
                  className="text-ink-2 hover:bg-hover hover:text-ink-1 rounded-tau-sm flex items-start gap-2 px-2 py-1.5 text-left text-[12px] leading-[1.55] transition-colors"
                >
                  <CircleHelp className="text-ink-3 mt-0.5 size-3.5 shrink-0" strokeWidth={1.75} />
                  <span>{ask.text}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
