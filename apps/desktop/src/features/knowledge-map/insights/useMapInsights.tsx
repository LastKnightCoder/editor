import { insightActionText as actionText } from "@/services/insight-actions.i18n";
import { captureInsightScope } from "@/services/insight-scope";
import { knowledgeMarkKey } from "@/types/insight-actions";
/**
 * 知识地图的洞见视图：右侧平铺宏观洞见清单（全局 + 全主题一屏展示，支持主题筛选与状态切换），
 * 左侧画布承担空间聚光灯（点击条目聚焦缩放并高亮节点、关闭 Hover 预览、不再弹中心遮挡浮层）。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Loader2, Sparkles } from "lucide-react";
import { cn, toast } from "@tau/ui";
import type { GraphOverlayApi } from "@/components/LinkGraph";
import { openContentInDock, isDockContentKind } from "@/features/content-dock/openInDock";
import type { KnowledgeMapNode, KnowledgeMapTopic } from "@/knowledge-map/types";
import { useOverlayDismiss } from "@/page/PageProvider";
import { discussInsight } from "@/services/insight-chat";
import {
  deferInsightWithUndo,
  linkEntitiesWithUndo,
  notesOfKnowledgeMark,
} from "@/services/insight-actions";
import { startComposeFromInsight } from "@/services/insight-compose";
import { startPatternCard } from "@/services/pattern-card";
import type { InsightAsk } from "@/types/content-insights";
import type { KnowledgeEndpoint } from "@/types/knowledge-insights";
import { useSettingsStore } from "@/app/settingsStore";
import { aiNotifyText } from "@/services/notifications/ai.i18n";
import {
  currentDatabaseName,
  isCurrentDatabase,
  isViewingPage,
  notifyAiTask,
} from "@/services/notifications/aiNotify";
import { openEntity } from "@/services/open-content";
import { openPage } from "@/services/page-navigation";
import { useKnowledgeInsights, useKnowledgeInsightsPhase } from "../insightsQueries";
import { MapInsightsOverlay, type OverlayMarkEntry } from "./MapInsightsOverlay";
import {
  MapInsightsReport,
  type MapFindingStatusTab,
  type MapTopicFilter,
  type MapTopicOption,
} from "./MapInsightsReport";
import { MapReadingOverlay } from "./MapReadingOverlay";
import {
  allMapFindings,
  endpointKey,
  findingKey,
  findingTopicList,
  hasUnseen,
  markSummary,
  parseInsightParam,
  type MapFinding,
} from "./model";
import { useMapInsightsI18n, insightsFailure } from "./i18n";

type ViewState = "off" | "reading" | "on";
const EMPTY_NODES: KnowledgeMapNode[] = [];

export interface MapInsightsHost {
  preview(end: KnowledgeEndpoint): void;
}

export function useMapInsights(
  topics: KnowledgeMapTopic[],
  initial: string | undefined,
  host: MapInsightsHost,
  nodes: KnowledgeMapNode[] = EMPTY_NODES
) {
  const { t } = useMapInsightsI18n();
  const { enabled, data, analyze, setStatus } = useKnowledgeInsights();
  const [api, setApi] = useState<GraphOverlayApi | null>(null);
  const [view, setView] = useState<ViewState>("off");
  const [topicFilter, setTopicFilter] = useState<MapTopicFilter>("all");
  const [statusTab, setStatusTab] = useState<MapFindingStatusTab>("open");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [revealKey, setRevealKey] = useState(0);
  const phase = useKnowledgeInsightsPhase(view === "reading");
  const on = view === "on";

  const topicByLabel = useMemo(() => {
    const byLabel = new Map(
      topics.filter(topic => topic.parent === -1).map(topic => [topic.label, topic.id])
    );
    return (label: string) => byLabel.get(label) ?? null;
  }, [topics]);

  const topicIds = useMemo(
    () => topics.filter(topic => topic.parent === -1).map(topic => topic.id),
    [topics]
  );

  const findings = useMemo(() => allMapFindings(data), [data]);
  const findingTopics = useMemo(() => findingTopicList(data), [data]);

  const topicOptions = useMemo<MapTopicOption[]>(() => {
    const countsByTopic = new Map<number, { label: string; count: number }>();
    for (const item of findings) {
      if (item.topicId === null) continue;
      const existing = countsByTopic.get(item.topicId);
      if (existing) existing.count += 1;
      else countsByTopic.set(item.topicId, { label: item.topicLabel, count: 1 });
    }
    return [...countsByTopic.entries()]
      .map(([topicId, info]) => ({ topicId, label: info.label, count: info.count }))
      .sort((a, b) => b.count - a.count);
  }, [findings]);

  const counts = useMemo(
    () => ({
      open: findings.filter(item => item.mark.status === "open").length,
      deferred: findings.filter(item => item.mark.status === "deferred").length,
      linked: findings.filter(item => item.mark.status === "linked").length,
    }),
    [findings]
  );

  const filteredFindings = useMemo(
    () =>
      findings.filter(item => {
        if (item.mark.status !== statusTab) return false;
        if (topicFilter === "cross") return item.topicId === null;
        if (typeof topicFilter === "number") return item.topicId === topicFilter;
        return true;
      }),
    [findings, statusTab, topicFilter]
  );

  const overlayEntries = useMemo<OverlayMarkEntry[]>(() => {
    return findings
      .filter(item => {
        if (item.mark.status !== "open" && item.mark.status !== "linked") return false;
        if (topicFilter === "cross") return item.topicId === null;
        if (typeof topicFilter === "number") return item.topicId === topicFilter;
        return true;
      })
      .map(item => ({
        key: item.key,
        topicId: item.topicId,
        mark: item.mark,
      }));
  }, [findings, topicFilter]);

  const asks = useMemo(() => {
    const result: Array<{ nodeId: number; ask: InsightAsk }> = [];
    if (data?.global && (topicFilter === "all" || topicFilter === "cross")) {
      for (const ask of data.global.result.asks) {
        if (ask.status === "open") result.push({ nodeId: data.global.id, ask });
      }
    }
    for (const topic of data?.topics ?? []) {
      if (typeof topicFilter === "number" && topic.topicId !== topicFilter) continue;
      if (topicFilter === "cross") continue;
      for (const ask of topic.result.asks) {
        if (ask.status === "open") result.push({ nodeId: topic.id, ask });
      }
    }
    return result.slice(0, 4);
  }, [data, topicFilter]);

  const focusFinding = useCallback(
    (finding: MapFinding | null) => {
      if (!api || !finding) return;
      if (finding.mark.ends.length > 0) {
        api.flyToItems(finding.mark.ends.map(endpointKey));
        return;
      }
      const targetTopicId =
        finding.topicId ?? (finding.mark.topicLabel ? topicByLabel(finding.mark.topicLabel) : null);
      if (targetTopicId !== null) api.flyToTopic(targetTopicId);
    },
    [api, topicByLabel]
  );

  const handleSelect = useCallback(
    (key: string) => {
      setSelectedKey(key);
      const target = findings.find(item => item.key === key) ?? null;
      focusFinding(target);
    },
    [findings, focusFinding]
  );

  const handleTopicFilter = useCallback(
    (next: MapTopicFilter) => {
      setSelectedKey("__select_first__");
      setTopicFilter(next);
      setRevealKey(k => k + 1);
      if (typeof next === "number") api?.flyToTopic(next);
      else api?.flyToAll();
    },
    [api]
  );

  const run = useCallback(() => {
    setSelectedKey(null);
    setSelectedKey("__select_first__");
    setView("reading");
    const dbName = currentDatabaseName();
    const isOnMap = () => isViewingPage("knowledge-map");
    const openMap = () => {
      useSettingsStore.getState().closeSettings();
      openPage("knowledge-map");
    };
    void analyze.mutateAsync().then(
      () => {
        setView("on");
        setRevealKey(key => key + 1);
        notifyAiTask({
          id: "knowledge-map-insights",
          title: aiNotifyText("insights.mapDoneTitle"),
          body: aiNotifyText("insights.mapDoneBody"),
          source: aiNotifyText("source.insights"),
          icon: "sparkles",
          tone: "ok",
          databaseName: dbName,
          isOnSurface: isOnMap,
          actions: [
            { label: aiNotifyText("action.view"), primary: true, reveal: true, onClick: openMap },
          ],
        });
      },
      error => {
        setView(data?.global ? "on" : "off");
        const message = insightsFailure("insights.analyzeFailed", error);
        const notified = notifyAiTask({
          id: "knowledge-map-insights",
          title: aiNotifyText("insights.mapFailedTitle"),
          body: message(),
          source: aiNotifyText("source.insights"),
          icon: "sparkles",
          tone: "danger",
          sticky: true,
          databaseName: dbName,
          isOnSurface: isOnMap,
          actions: [
            { label: aiNotifyText("action.view"), primary: true, reveal: true, onClick: openMap },
          ],
        });
        if (!notified && isCurrentDatabase(dbName)) toast.error(message);
      }
    );
  }, [analyze, data]);

  const enter = useCallback(() => {
    setTopicFilter("all");
    setStatusTab("open");
    if (data?.global || (data?.topics.length ?? 0) > 0) {
      setSelectedKey(findings.find(item => item.mark.status === "open")?.key ?? null);
      setView("on");
      setRevealKey(key => key + 1);
      return;
    }
    run();
  }, [data, run, findings]);

  const exit = useCallback(() => {
    api?.flyToAll();
    setView("off");
    setTopicFilter("all");
    setSelectedKey(null);
  }, [api]);

  useOverlayDismiss(() => {
    if (selectedKey) setSelectedKey(null);
    else if (topicFilter !== "all") {
      setTopicFilter("all");
      api?.flyToAll();
    } else exit();
  }, view !== "off");

  // 进入洞见模式或切换筛选时自动选中第一条，保持清单与画布联动
  useEffect(() => {
    if (!on) return;
    if (selectedKey === null || filteredFindings.some(item => item.key === selectedKey)) return;
    const first = filteredFindings[0] ?? null;
    setSelectedKey(first?.key ?? null);
  }, [on, filteredFindings, selectedKey]);

  // 带着 insight 参数进来（首页「图谱中查看」）：直达并聚焦该条目
  const handledParam = useRef<string | null>(null);
  useEffect(() => {
    if (!initial || handledParam.current === initial || !data || !api) return;
    const parsed = parseInsightParam(initial);
    handledParam.current = initial;
    if (!parsed) return;
    setView("on");
    setStatusTab("open");
    if (parsed.level.kind === "topic") {
      const topicId = parsed.level.topicId;
      setTopicFilter(topicId);
      const topicNode = data.topics.find(item => item.topicId === topicId);
      const targetKey = topicNode && parsed.markId ? findingKey(topicNode.id, parsed.markId) : null;
      setSelectedKey(targetKey);
      const target = targetKey ? (findings.find(item => item.key === targetKey) ?? null) : null;
      if (target) focusFinding(target);
      else api.flyToTopic(topicId);
    } else {
      setTopicFilter("all");
      const targetKey =
        data.global && parsed.markId ? findingKey(data.global.id, parsed.markId) : null;
      setSelectedKey(targetKey);
      const target = targetKey ? (findings.find(item => item.key === targetKey) ?? null) : null;
      if (target) focusFinding(target);
    }
  }, [initial, data, api, findings, focusFinding]);

  /* ── 行动处理 ── */
  const handleLink = (finding: MapFinding) => {
    if (finding.mark.ends.length < 2) return;
    const [a, b] = finding.mark.ends;
    void linkEntitiesWithUndo(
      { ref: a.ref, title: a.title },
      { ref: b.ref, title: b.title },
      {
        onApplied: () =>
          setStatus.mutate({ nodeId: finding.nodeId, itemId: finding.mark.id, status: "linked" }),
        onReverted: () =>
          setStatus.mutate({ nodeId: finding.nodeId, itemId: finding.mark.id, status: "open" }),
      }
    ).catch(error => toast.error(insightsFailure("insights.connectFailed", error)));
  };

  const handleWriteCard = (finding: MapFinding) => {
    void startPatternCard(finding.nodeId, finding.mark).catch(error =>
      toast.error(insightsFailure("insights.writeFailed", error))
    );
  };

  const handleCompose = (finding: MapFinding) => {
    void startComposeFromInsight(finding.nodeId, finding.mark).catch(error =>
      toast.error(error instanceof Error ? error.message : actionText("openComposeFailed"))
    );
  };

  const handleDefer = (finding: MapFinding) => {
    void deferInsightWithUndo({
      identity: { source: "knowledge", id: finding.nodeId, key: knowledgeMarkKey(finding.mark) },
      title: markSummary(finding.mark),
      description: finding.mark.why,
      notes: notesOfKnowledgeMark(finding.mark),
    }).catch(error =>
      toast.error(error instanceof Error ? error.message : actionText("addTodoFailed"))
    );
  };

  const handleDismiss = (finding: MapFinding) => {
    const scope = captureInsightScope();
    setStatus.mutate({ nodeId: finding.nodeId, itemId: finding.mark.id, status: "dismissed" });
    toast.success(actionText("dismissed"), {
      duration: 4500,
      action: {
        label: actionText("undo"),
        onClick: () => {
          if (scope.isCurrent())
            setStatus.mutate({ nodeId: finding.nodeId, itemId: finding.mark.id, status: "open" });
        },
      },
    });
  };

  const handleReopen = (finding: MapFinding) => {
    setStatus.mutate({ nodeId: finding.nodeId, itemId: finding.mark.id, status: "open" });
    setStatusTab("open");
    setSelectedKey(finding.key);
  };

  const handleOpenEnd = (end: KnowledgeEndpoint) => {
    if (isDockContentKind(end.ref.kind)) {
      void openContentInDock(end.ref, { at: { block: end.block } }).catch(() => host.preview(end));
      return;
    }
    host.preview(end);
  };

  const handleAsk = (nodeId: number, ask: InsightAsk) => {
    void discussInsight(ask.text, []).then(sent => {
      if (sent) setStatus.mutate({ nodeId, itemId: ask.id, status: "linked" });
    });
  };

  /* ── 渲染件 ── */
  const unseen = hasUnseen(data);
  const button = enabled ? (
    <button
      type="button"
      onClick={() => (view === "off" ? enter() : exit())}
      disabled={view === "reading"}
      title={view === "off" ? t("insights.enterHint") : t("insights.exit")}
      className={cn(
        "text-tau-meta text-ink-2 hover:bg-hover hover:text-ink-1 inline-flex h-[26px] shrink-0 items-center gap-[5px] rounded-full px-2.5 transition-colors",
        view !== "off" &&
          "bg-accent-soft text-accent-text hover:bg-accent-soft hover:text-accent-text"
      )}
    >
      {view === "reading" ? (
        <Loader2 className="size-[13px] animate-spin" strokeWidth={1.75} />
      ) : (
        <Sparkles className="size-[13px]" strokeWidth={1.75} />
      )}
      {view === "reading"
        ? t("insights.reading")
        : view === "on"
          ? t("insights.exit")
          : t("insights.title")}
      {view === "off" && unseen && <i className="bg-accent size-[5px] rounded-full opacity-75" />}
    </button>
  ) : null;

  const report =
    view === "off" ? null : (
      <MapInsightsReport
        reading={view === "reading"}
        phase={phase}
        findings={filteredFindings}
        asks={asks}
        topics={topicOptions}
        topicFilter={topicFilter}
        statusTab={statusTab}
        selectedKey={selectedKey}
        counts={counts}
        onTopicFilter={handleTopicFilter}
        onStatusTab={tab => {
          setSelectedKey("__select_first__");
          setStatusTab(tab);
        }}
        onSelect={handleSelect}
        onLink={handleLink}
        onWriteCard={handleWriteCard}
        onCompose={handleCompose}
        onDefer={handleDefer}
        onDismiss={handleDismiss}
        onReopen={handleReopen}
        onOpenOutput={finding => {
          const output = finding.mark.output?.ref ?? finding.mark.composition?.ref;
          if (output)
            void openEntity(output, finding.mark.composition ? { compose: true } : {}).catch(
              error => toast.error(insightsFailure("insights.openFailed", error))
            );
        }}
        onOpenTodo={finding => {
          if (finding.mark.todoId) openPage("todos", { selectedId: finding.mark.todoId });
        }}
        onOpenEnd={handleOpenEnd}
        onAsk={handleAsk}
        onReanalyze={run}
      />
    );

  const overlay =
    view === "off" ? null : (
      <>
        {view === "reading" && api && (
          <MapReadingOverlay api={api} nodes={nodes} phase={phase} topicIds={topicIds} />
        )}
        {on && api && (
          <MapInsightsOverlay
            api={api}
            entries={overlayEntries}
            topicByLabel={topicByLabel}
            topics={topicFilter === "all" ? findingTopics : []}
            current={selectedKey}
            revealKey={revealKey}
            onPick={key => {
              const found = findings.find(item => item.key === key);
              if (found && found.mark.status !== statusTab) {
                setStatusTab(found.mark.status === "linked" ? "linked" : "open");
              }
              handleSelect(key);
            }}
            onPickTopic={topicId => handleTopicFilter(topicId)}
          />
        )}
      </>
    );

  return { enabled, view, button, report, overlay, overlayRef: setApi, floating: null };
}
