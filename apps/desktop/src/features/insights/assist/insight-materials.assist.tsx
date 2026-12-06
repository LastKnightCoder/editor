import { useMapInsightsI18n, insightSummary } from "@/features/knowledge-map/insights/i18n";
import { captureInsightScope } from "@/services/insight-scope";
import { useInsightActionsI18n } from "@/services/insight-actions.i18n";
import { insightActionText as actionText } from "@/services/insight-actions.i18n";
import { subscribeEditorChanges } from "@/services/editor-changes";
import { citedKeys } from "@/features/compose/model";
/**
 * 全局右栏 AssistDock 视图：「洞见材料」伴写模式。
 * 随「带着材料写卡片」自动打开，平铺呈现洞见结论、理由、涉及笔记摘录及 asked 原对话上下文；
 * 点击笔记「打开全文」时通过 openContentInDock 压入右栏历史栈，返回即可无缝回到材料清单。
 */

import { useEffect, useState, useSyncExternalStore } from "react";
import { Editor as SlateEditor, Transforms } from "slate";
import { ReactEditor } from "slate-react";
import {
  ArrowUpRight,
  Check,
  ChevronLeft,
  FilePlus2,
  ListPlus,
  MessageSquare,
  Plus,
  Sparkles,
  X,
} from "lucide-react";
import { Button, IconButton, cn, toast } from "@tau/ui";
import { defineAssistView, type AssistViewProps } from "@/app/assistViews";
import { readPromptExchanges } from "@/commands/knowledge-insights";
import { insertEntityLink } from "@/features/compose/insert";
import { openContentInDock } from "@/features/content-dock/openInDock";
import {
  discussPrompt,
  endpointKey,
  markSummary,
  stripGapPrefix,
} from "@/features/knowledge-map/insights/model";
import { discussInsight } from "@/services/insight-chat";
import { startComposeFromInsight } from "@/services/insight-compose";
import { openPage } from "@/services/page-navigation";
import { getPatternCardEditor, subscribePatternCardEditors } from "@/services/pattern-card";
import type { KnowledgeEndpoint, KnowledgeMark, PromptExchange } from "@/types/knowledge-insights";
import {
  INSIGHT_MATERIALS_ASSIST_ID,
  type InsightMaterialsParams,
} from "@/services/insight-materials";

const KIND_BADGE: Record<string, { label: string; cls: string }> = {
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
};

function appendParagraphs(cardId: number, lines: string[]): boolean {
  const editor = getPatternCardEditor(cardId);
  if (!editor) {
    toast.info(actionText("returnToDraft"));
    return false;
  }
  const nodes = lines
    .map(line => line.trim())
    .filter(Boolean)
    .map(text => ({ type: "paragraph", children: [{ text }] }));
  if (!nodes.length) return false;
  try {
    const end = SlateEditor.end(editor, []);
    Transforms.select(editor, end);
    Transforms.insertNodes(editor, nodes as never);
    try {
      ReactEditor.focus(editor as ReactEditor);
    } catch {
      // 焦点无法获取时内容已写入
    }
    return true;
  } catch {
    return false;
  }
}

function buildOutlineLines(mark: KnowledgeMark): string[] {
  const summary = markSummary(mark);
  const lines = [summary];
  if (mark.kind === "chain" && mark.missing?.text) {
    lines.push(actionText("outlineChain1", { text: mark.missing.text }));
    lines.push(actionText("outlineChain2"));
    lines.push(actionText("outlineChain3"));
  } else if (mark.kind === "asked") {
    lines.push(actionText("outlineAsked1", { text: mark.text || summary }));
    lines.push(actionText("outlineAsked2"));
    lines.push(actionText("outlineAsked3"));
  } else if (mark.kind === "gap") {
    lines.push(actionText("outlineGap1", { text: stripGapPrefix(mark.text ?? "") }));
    lines.push(actionText("outlineGap2"));
    lines.push(actionText("outlineGap3"));
  } else {
    lines.push(actionText("outlinePattern1", { text: mark.text || "" }));
    lines.push(actionText("outlinePattern2"));
    lines.push(actionText("outlinePattern3"));
  }
  return lines;
}

const formatShortDate = (time: number, locale: string) => {
  if (!time) return "";
  try {
    return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(time);
  } catch {
    return "";
  }
};

function InsightMaterialsAssist({ entry, onClose, back }: AssistViewProps) {
  const { locale: actionLocale } = useInsightActionsI18n();
  const { t: mapT } = useMapInsightsI18n();
  const params = entry.params as Partial<InsightMaterialsParams> | undefined;
  const cardId = params?.cardId;
  const nodeId = params?.nodeId;
  const mark = params?.mark;

  const [exchanges, setExchanges] = useState<PromptExchange[]>([]);
  const [loadingExchanges, setLoadingExchanges] = useState(false);
  const [showOutline, setShowOutline] = useState(false);
  const [switchingCompose, setSwitchingCompose] = useState(false);
  const [, setCiteTick] = useState(0);

  const draftEditor = useSyncExternalStore(
    subscribePatternCardEditors,
    () => getPatternCardEditor(cardId ?? 0),
    () => null
  );
  const citedSet = citedKeys(draftEditor?.children ?? []);
  const scope = captureInsightScope();
  const available =
    params?.databaseName === scope.databaseName && params?.connectionId === scope.connectionId;
  useEffect(() => {
    if (!draftEditor) return;
    return subscribeEditorChanges(draftEditor, () => setCiteTick(tick => tick + 1));
  }, [draftEditor]);

  useEffect(() => {
    const prompts = mark?.prompts;
    if (!available || !prompts?.length) {
      setExchanges([]);
      return;
    }
    let cancelled = false;
    setLoadingExchanges(true);
    void readPromptExchanges(prompts)
      .then(list => {
        if (!cancelled) setExchanges(list);
      })
      .catch(() => {
        if (!cancelled) {
          setExchanges(
            prompts.map(prompt => ({
              sessionId: prompt.sessionId,
              messageId: prompt.messageId,
              time: prompt.time,
              question: prompt.text,
              answer: "",
              available: false,
            }))
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingExchanges(false);
      });
    return () => {
      cancelled = true;
    };
  }, [mark, available]);

  if (!available || !mark || !cardId) {
    return (
      <div className="text-ink-3 flex flex-1 items-center justify-center p-6 text-[13px]">
        {actionText("noMaterials")}
      </div>
    );
  }

  const badge = KIND_BADGE[mark.kind] ?? {
    get label() {
      return actionText("insight");
    },
    cls: "bg-hover text-ink-2",
  };
  const summary = insightSummary(mark, mapT);
  const outlineLines = buildOutlineLines(mark);

  const handleInsertEnd = (end: KnowledgeEndpoint) => {
    const editor = getPatternCardEditor(cardId);
    if (!editor) {
      toast.info(actionText("returnToCite"));
      return;
    }
    const ok = insertEntityLink(editor, {
      ref: end.ref,
      contentId: end.contentId,
      title: end.title,
    });
    if (!ok) {
      toast.error(actionText("cannotCite"));
      return;
    }
    setCiteTick(tick => tick + 1);
    toast.success(actionText("citeInserted", { title: end.title }));
  };

  const handleOpenEnd = (end: KnowledgeEndpoint) => {
    void openContentInDock(end.ref, { at: { block: end.block } }).catch(error =>
      toast.error(error instanceof Error ? error.message : actionText("openFailed"))
    );
  };

  const handleDiscuss = () => {
    void discussInsight(
      discussPrompt(mark),
      mark.ends.map(end => ({
        ref: end.ref,
        contentId: end.contentId,
        title: end.title,
      }))
    );
  };

  const handleToCompose = () => {
    if (!nodeId || switchingCompose || !draftEditor) return;
    setSwitchingCompose(true);
    void startComposeFromInsight(nodeId, mark, {
      cardId,
      content: structuredClone(getPatternCardEditor(cardId)?.children ?? []),
    })
      .catch(error => {
        if (scope.isCurrent())
          toast.error(error instanceof Error ? error.message : actionText("composeFailed"));
      })
      .finally(() => setSwitchingCompose(false));
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-line-2 flex h-12 flex-none items-center gap-1.5 border-b px-3">
        {back && (
          <Button
            variant="ghost"
            size="sm"
            icon={ChevronLeft}
            onClick={back.go}
            className="max-w-[8rem] flex-none px-1.5"
          >
            <span className="truncate">{back.label}</span>
          </Button>
        )}
        <span className="text-ink-1 text-[13px] font-semibold">{actionText("materialsTitle")}</span>
        <span
          className={cn(
            "rounded-tau-sm inline-flex h-5 items-center px-2 text-[11px] font-medium",
            badge.cls
          )}
        >
          {badge.label}
        </span>
        <span className="flex-1" />
        <IconButton
          aria-label={actionText("closeMaterials")}
          title={actionText("close")}
          onClick={onClose}
        >
          <X size={15} strokeWidth={1.75} />
        </IconButton>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {/* 顶部平铺结论与切口（无套娃卡片框） */}
        <section className="border-line-2 flex flex-col gap-2 border-b px-4 py-3.5">
          <p className="text-ink-1 text-[13.5px] leading-[1.55] font-semibold">{summary}</p>
          {mark.why && <p className="text-ink-2 text-[12.5px] leading-[1.65]">{mark.why}</p>}
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            <Button
              variant="ghost"
              size="sm"
              icon={ListPlus}
              onClick={() => setShowOutline(open => !open)}
              className="bg-accent-soft text-accent-text hover:bg-selected"
            >
              {showOutline ? actionText("hideOutline") : actionText("showOutline")}
            </Button>
            <Button variant="ghost" size="sm" icon={Sparkles} onClick={handleDiscuss}>
              {actionText("discuss")}
            </Button>
          </div>
        </section>

        {showOutline && (
          <section className="border-line-2 bg-surface-hover flex flex-col gap-2 border-b px-4 py-3">
            <span className="text-accent-text text-[11px] font-semibold">
              {actionText("outlineHint")}
            </span>
            <ol className="text-ink-1 list-decimal space-y-1 pl-4 text-[12.5px] leading-[1.65]">
              {outlineLines.slice(1).map((line, index) => (
                <li key={index}>{line}</li>
              ))}
            </ol>
            <div className="flex items-center gap-1.5">
              <Button
                variant="ghost"
                size="sm"
                className="bg-accent-soft text-accent-text hover:bg-selected"
                onClick={() => {
                  if (appendParagraphs(cardId, outlineLines.slice(1))) {
                    setShowOutline(false);
                    toast.success(actionText("outlineInserted"));
                  }
                }}
              >
                {actionText("insertText")}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setShowOutline(false)}>
                {actionText("collapse")}
              </Button>
            </div>
          </section>
        )}

        {/* asked 历史原对话上下文 */}
        {Boolean(mark.prompts?.length) && (
          <div>
            <div className="text-ink-3 px-4 pt-3 pb-1 text-[11px] font-semibold">
              {actionText("exchangesHeading", { count: mark.prompts?.length ?? 0 })}
            </div>
            {loadingExchanges ? (
              <div className="text-ink-3 px-4 py-3 text-[12px]">
                {actionText("loadingExchanges")}
              </div>
            ) : (
              exchanges.map(exchange => (
                <div
                  key={`${exchange.sessionId}:${exchange.messageId}`}
                  className="border-line-2 flex flex-col gap-1.5 border-b px-4 py-3"
                >
                  <div className="flex items-center gap-2 text-[11px]">
                    <span className="text-ink-3">
                      {formatShortDate(exchange.time, actionLocale)}
                    </span>
                    {!exchange.available && (
                      <span className="text-ink-3 bg-hover rounded px-1.5 py-0.5">
                        {actionText("missingConversation")}
                      </span>
                    )}
                  </div>
                  <p className="text-ink-1 text-[12.5px] leading-[1.55] font-medium">
                    {exchange.question}
                  </p>
                  {exchange.answer && (
                    <p className="border-line-1 text-ink-2 line-clamp-5 border-l-2 pl-2.5 text-[12px] leading-[1.65]">
                      {exchange.answer}
                    </p>
                  )}
                  <div className="flex items-center gap-1 pt-0.5">
                    {exchange.answer && (
                      <Button
                        variant="ghost"
                        size="sm"
                        icon={Plus}
                        className="-ml-2"
                        onClick={() => {
                          if (appendParagraphs(cardId, [exchange.answer])) {
                            toast.success(actionText("exchangeInserted"));
                          }
                        }}
                      >
                        {actionText("insertIdea")}
                      </Button>
                    )}
                    {exchange.available && (
                      <Button
                        variant="ghost"
                        size="sm"
                        icon={MessageSquare}
                        onClick={() => openPage("chat", { id: exchange.sessionId })}
                      >
                        {actionText("openConversation")}
                      </Button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* 涉及笔记摘录 */}
        {mark.ends.length > 0 && (
          <div>
            <div className="text-ink-3 px-4 pt-3 pb-1 text-[11px] font-semibold">
              {actionText("notesHeading", { count: mark.ends.length })}
            </div>
            {mark.ends.map(end => {
              const key = endpointKey(end);
              const isCited = citedSet.has(key);
              return (
                <div key={key} className="border-line-2 flex flex-col gap-1.5 border-b px-4 py-3">
                  <div className="flex items-center gap-2">
                    <span className="text-ink-1 min-w-0 flex-1 truncate text-[13px] font-semibold">
                      {end.title}
                    </span>
                    {isCited ? (
                      <span className="bg-ok-soft text-ok inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px]">
                        <Check size={11} strokeWidth={2} />
                        {actionText("cited")}
                      </span>
                    ) : (
                      end.heading && (
                        <span className="text-ink-3 max-w-[9rem] truncate text-[11px]">
                          {end.heading}
                        </span>
                      )
                    )}
                  </div>
                  {end.excerpt && (
                    <p
                      className={cn(
                        "text-ink-2 line-clamp-4 border-l-2 pl-2.5 text-[12px] leading-[1.65]",
                        isCited ? "border-ok" : "border-line-1"
                      )}
                    >
                      {end.excerpt}
                    </p>
                  )}
                  <div className="flex items-center gap-1 pt-0.5">
                    <Button
                      variant="ghost"
                      size="sm"
                      icon={Plus}
                      className="-ml-2"
                      onClick={() => handleInsertEnd(end)}
                    >
                      {isCited ? actionText("citeAgain") : actionText("cite")}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      icon={ArrowUpRight}
                      onClick={() => handleOpenEnd(end)}
                    >
                      {actionText("openFull")}
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {nodeId != null && (
        <div className="border-line-2 flex flex-none items-center gap-2 border-t px-4 py-2.5">
          <Button
            variant="ghost"
            size="sm"
            icon={FilePlus2}
            disabled={switchingCompose}
            onClick={handleToCompose}
            className="text-ink-2 hover:text-ink-1"
          >
            {switchingCompose ? actionText("preparingCompose") : actionText("moveCompose")}
          </Button>
        </div>
      )}
    </div>
  );
}

defineAssistView({
  id: INSIGHT_MATERIALS_ASSIST_ID,
  get label() {
    return actionText("materialsTitle");
  },
  component: InsightMaterialsAssist,
});
