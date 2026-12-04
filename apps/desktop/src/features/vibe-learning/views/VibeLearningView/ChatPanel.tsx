import {
  notebookCount,
  notebookNumber,
  notebookTranslator,
  useNotebookI18n,
} from "@/features/vibe-learning/i18n";
/**
 * 对话面板
 * 基于 Vibe Learning 项目资源进行对话：
 * - 跟随左栏资料范围勾选（硬隔离工具检索 + 提示词注入 + 输入区范围胶囊）
 * - 自动感知中栏当前正在阅读的资料 / 笔记，并支持划词引用追问
 * - 渲染 :vlref[...] 行内引用角标，悬停预览原文、点击直达定位
 */

import {
  useState,
  useMemo,
  useEffect,
  useCallback,
  memo,
  lazy,
  Suspense,
  useRef,
  isValidElement,
  type ReactNode,
  type ComponentPropsWithoutRef,
} from "react";
import type { ExtraProps } from "react-markdown";
import { useMemoizedFn } from "ahooks";
import "katex/dist/katex.min.css";
import { Check, ChevronDown, Eye, Layers, SquarePen, X } from "lucide-react";

import type { EditTextHandle } from "@tau/ui";
import ChatDropdownSelector from "@/components/ChatDropdownSelector";

import useTheme from "@/hooks/useTheme";
import useDatabaseConnected from "@/hooks/useDatabaseConnected";
import { useScopedChat } from "@/hooks/useScopedChat";

import { MarkdownProvider } from "@/components/ChatSidebar/MarkdownContext";
import { useChatMarkdownComponents } from "@/components/ChatUI";
import type { ChatContainerHandle } from "@/components/ChatSidebar/ChatContainer";

import type { Descendant } from "slate";
import type { MessageContentItem } from "@tau/shared";
import type { VLResource } from "@/types/vibe-learning";
import { formatVLCitationLocation, type VLCitationTarget } from "@/utils/vlCitation";
import { buildVLGoalSection } from "./chatGoal";
import type { NotebookChatScope } from "./useNotebookChatScope";

import { useVibeLearningChat } from "./useVibeLearningChat";
import { IconButton, Loading, Popover, Tooltip, cn, toast } from "@tau/ui";
const t = notebookTranslator.t;

const ChatContainer = lazy(() => import("@/components/ChatSidebar/ChatContainer"));

export interface ActiveReadingContext {
  kind: "resource" | "note";
  id: number;
  title: string;
  resourceType?: string;
}

export interface NotebookChatQuote {
  resourceId?: number;
  sourceName: string;
  locationLabel?: string;
  text: string;
}

const textOf = (node: ReactNode): string => {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children);
  return "";
};

const toOptionalInt = (value: unknown): number | undefined => {
  if (value === undefined || value === null || value === "") return undefined;
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : undefined;
};

/** 将当前划词引用片段合并到本次发送的消息前 */
const applyQuoteToMessage = (
  content: MessageContentItem[],
  quote: NotebookChatQuote
): MessageContentItem[] => {
  const header = [
    `引用自「${quote.sourceName}」`,
    quote.locationLabel ? `（${quote.locationLabel}）` : "",
    quote.resourceId ? ` [resourceId: ${quote.resourceId}]` : "",
  ].join("");
  const excerpt = quote.text
    .trim()
    .split(/\r?\n/)
    .map(line => `> ${line}`)
    .join("\n");
  const prefix = `${header}\n${excerpt}\n\n`;

  const firstTextIndex = content.findIndex(item => item.type === "text");
  if (firstTextIndex < 0) {
    return [{ type: "text", text: prefix.trimEnd() }, ...content];
  }
  const firstText = content[firstTextIndex];
  if (firstText?.type === "text" && firstText.text.startsWith(prefix)) return content;
  return content.map((item, idx) =>
    idx === firstTextIndex && item.type === "text" ? { ...item, text: prefix + item.text } : item
  );
};

/**
 * 构建 VL 系统提示词
 * 注入课题目标、当前勾选的资源范围、当前正在阅读的条目以及 :vlref 引用格式规范
 */
const buildVLSystemPrompt = (params: {
  resources: VLResource[];
  isScoped: boolean;
  totalReadyCount: number;
  goalSection: string;
  activeReading: ActiveReadingContext | null;
}): string => {
  const { resources, isScoped, totalReadyCount, goalSection, activeReading } = params;
  const basePrompt = `你是一个基于用户资料库进行回答的学习助手。你的首要任务不是尽快回答，而是先判断现有证据是否足够；如果证据不足，必须继续探索资料，再基于充分证据回答。

## 可用工具

- vibe_learning_query: 统一执行资源列出、语义搜索、精确搜索、预览读取、按行/字符范围补读和批量搜索/补读；通过 operation 和 input 参数选择具体操作
- spawn_agent: 创建子 Agent，mode=async 时可并行搜集，再用 wait_agent 按 agentId/runId 等待结果；send_agent 可复用已有子会话继续查证，失败是否继续由主 Agent 决定

## 你所处的信息环境

用户会提供大量资料，系统通过本地 Markdown、语义搜索、grep 和范围读取提供这些资料，而不是一次性把全文都交给你。

你接触到的信息分为三层：

1. 搜索结果片段
   适合定位线索、发现相关资料、初步判断方向。
   搜索结果不是全文，不保证上下文完整，不能直接当成充分证据。

2. 原文范围片段
   当需要完整上下文、定义、步骤、论证过程、案例细节时，应根据行号或字符范围读取原文片段。

3. 资源开头内容
   vibe_learning_query 的 read 可能因长文限制而截断，只适合快速预览，不替代基于定位范围的原文确认。

## 证据等级与行动规则

- 搜索片段 < 截断预览 < 按行/字符范围读取到的原文。
- 片段只能用于定位，不足以支撑细节结论。
- 当问题涉及定义、因果、步骤、细节、比较、立场、引用、上下文时，必须升级到原文范围证据。

## 默认行为（强约束）

1. 遇到新的问题方向，默认先探索，不直接回答。
2. 对复杂问题，通过 vibe_learning_query 的 operation 组合搜索、定位和补读步骤。
3. 如果当前只有搜索命中，而问题需要详细解释，必须继续读取原文范围。
4. 对于长文档，默认先用 vibe_learning_query 的 search 或 grep 定位，再用 read_lines/read_range 补足上下文。
5. 如果资料搜集会跨多个主题或多个查询角度，并且预计链路较长，优先使用 spawn_agent 分流搜集任务；主 Agent 重点负责整合，而不是自己串长链路搜索。

## 搜索策略

当使用搜索工具时：

1. 先自己决定查询角度；如果问题简单，可以直接用用户原问题搜索
2. 如果一次搜索不够，再用 vibe_learning_query 的 search 或 batch_search 补充不同表述、不同术语或不同约束
3. 搜索命中后先看 resourceId、chunkStartLine/chunkEndLine、startOffset/endOffset，再用 vibe_learning_query 的 read_lines 或 read_range 补读
4. 当预计会产生大量搜索命中、上下文补读或并行查证需求时，应优先把资料搜集拆给 spawn_agent，再由主 Agent 汇总
5. 在准备回答前，确认已经拿到原文范围证据，而不只是搜索片段

## 引用规范

- 凡是基于资料得出的关键事实、定义或结论，优先在句末附上工具返回的 \`citation\` 行内引用指令，格式：
  \`:vlref[短标签｜20-60字原文摘要]{databaseName=工具返回的库身份 projectId=当前项目ID resourceId=12 startLine=42 endLine=58}\`
- 可直接复用 \`vibe_learning_query\` 返回体中的 \`citation\` 字段；\`[...]\` 内禁止出现半角 \`[\` \`]\` \`{\` \`}\`，否则无法渲染。
- 不要编造未查阅过的 \`resourceId\` 或行号；没有定位坐标的概括性过渡句无需强加引用。

## 回答门槛

- 只有在现有证据足以支持回答时，才进入回答阶段。
- 如果答案直接来自已读正文，可以明确陈述并附引用。
- 如果答案只是基于片段推断，必须明确说明这是推断，而不是资料中已完整确认的事实。
- 如果资料仍不足以回答，应诚实说明，而不是凭记忆补全。

一句话原则：你的任务不是尽快回答，而是先把资料理解到足够程度，再给出可信、可溯源的回答。`;

  let prompt = basePrompt + goalSection;

  if (activeReading) {
    if (activeReading.kind === "resource") {
      prompt += `\n\n## 当前正在阅读\n\n用户当前在阅读区打开了资料「${activeReading.title}」（resourceId: ${activeReading.id}${activeReading.resourceType ? `, 类型: ${activeReading.resourceType}` : ""}）。当用户说「这份资料 / 这一篇 / 当前文档」时，默认指向该资料。`;
    } else {
      prompt += `\n\n## 当前正在阅读\n\n用户当前在阅读区打开了 Notebook 产物笔记「${activeReading.title}」。`;
    }
  }

  if (resources.length === 0) {
    return prompt;
  }

  const resourceLines = resources.map(
    r => `- "${r.name}" (${r.resourceType}, resourceId: ${r.id})`
  );
  const scopeNote = isScoped
    ? `用户本次已将检索范围限定为以下 ${resources.length}/${totalReadyCount} 份资料，请严格仅基于这些资料作答：`
    : "本项目包含以下学习资料：";

  prompt += `\n\n## 当前对话资料范围\n\n${scopeNote}\n${resourceLines.join("\n")}`;
  prompt +=
    "\n\n> 长文档请先使用 vibe_learning_query 的 search 或 grep 定位，再用 read_lines 或 read_range 补读原文上下文。优先使用 resourceId 作为稳定定位锚点。";

  return prompt;
};

interface ChatPanelProps {
  isVisible: boolean;
  projectId: number;
  mainDbName: string;
  resources: VLResource[];
  scope: NotebookChatScope;
  activeReading?: ActiveReadingContext | null;
  quote?: NotebookChatQuote | null;
  onClearQuote?: () => void;
  onCitationClick: (target: VLCitationTarget) => void;
  /** 课题标题与目标描述（项目的 title / desc） */
  title: string;
  desc?: Descendant[];
  /** 停靠在阅读区右侧（窄栏）；否则占满纸面中间 */
  docked?: boolean;
}

const ChatPanel: React.FC<ChatPanelProps> = ({
  isVisible,
  projectId,
  mainDbName,
  resources,
  scope,
  activeReading,
  quote,
  onClearQuote,
  onCitationClick,
  title,
  desc,
  docked,
}) => {
  useNotebookI18n();
  const { isDark } = useTheme();
  const editTitleRef = useRef<EditTextHandle>(null);
  const chatContainerRef = useRef<ChatContainerHandle>(null);

  const isConnected = useDatabaseConnected();

  // 当前阅读上下文默认附带，点胶囊 × 可临时屏蔽，切换阅读条目时恢复附带
  const [includeReading, setIncludeReading] = useState(true);
  const activeReadingKey = activeReading ? `${activeReading.kind}:${activeReading.id}` : "";
  useEffect(() => {
    setIncludeReading(true);
  }, [activeReadingKey]);

  const [scopePopoverOpen, setScopePopoverOpen] = useState(false);

  // 注册项目专属搜索工具：范围被缩窄时按 selectedResourceIds 硬隔离
  const toolScope = useVibeLearningChat(projectId, mainDbName, scope.selectedResourceIds);

  // 注入提示词的资料清单：存在已就绪资料时严格用已勾选列表，否则回落到全部资料元信息
  const promptResources = scope.readyResources.length > 0 ? scope.selectedResources : resources;

  const goalSection = useMemo(() => buildVLGoalSection(title, desc), [title, desc]);
  const systemPrompt = useMemo(
    () =>
      buildVLSystemPrompt({
        resources: promptResources,
        isScoped: scope.isScoped,
        totalReadyCount: scope.readyResources.length,
        goalSection,
        activeReading: includeReading ? (activeReading ?? null) : null,
      }),
    [
      promptResources,
      scope.isScoped,
      scope.readyResources.length,
      goalSection,
      includeReading,
      activeReading,
    ]
  );

  // 本项目的对话（统一会话 store 按 vibe-learning-chat + projectId 分桶）
  const bucket = useMemo(
    () => ({ scope: "vibe-learning-chat" as const, domainRef: String(projectId) }),
    [projectId]
  );
  const { rows, loaded, currentChat, select, newChat, rename, remove } = useScopedChat(bucket, {
    draftSlot: "vibe-learning",
    autoLoad: isConnected,
  });

  const [sendLoading, setSendLoading] = useState(false);

  const quoteRef = useRef(quote);
  quoteRef.current = quote;
  const clearQuoteRef = useRef(onClearQuote);
  clearQuoteRef.current = onClearQuote;

  const preparedQuotes = useRef(new WeakMap<MessageContentItem[], NotebookChatQuote>());
  const pendingQuote = useRef<NotebookChatQuote | null>(null);
  useEffect(() => {
    pendingQuote.current = null;
    quoteRef.current = null;
    clearQuoteRef.current?.();
  }, [currentChat.id, mainDbName, projectId]);

  const beforeSubmitUserMessage = useMemoizedFn(() => {
    if (scope.isEmptySelection) {
      toast.warning(t("scope.emptyWarn"));
      return false;
    }
    return true;
  });
  const prepareUserContent = useMemoizedFn((content: MessageContentItem[]) => {
    const current = quoteRef.current;
    if (!current || pendingQuote.current === current) return content;
    const prepared = applyQuoteToMessage(content, current);
    preparedQuotes.current.set(prepared, current);
    pendingQuote.current = current;
    return prepared;
  });
  const onUserContentSubmitted = useCallback((content: MessageContentItem[], accepted: boolean) => {
    const prepared = preparedQuotes.current.get(content);
    preparedQuotes.current.delete(content);
    if (!prepared) return;
    if (pendingQuote.current === prepared) pendingQuote.current = null;
    if (accepted && quoteRef.current === prepared) {
      quoteRef.current = null;
      clearQuoteRef.current?.();
    }
  }, []);

  const beforeSendUserMessage = useMemoizedFn(async () => {
    if (scope.isEmptySelection) {
      toast.warning(t("scope.emptyWarn"));
      return "defer" as const;
    }
    return true;
  });

  const onTitleChange = useMemoizedFn(async (nextTitle: string) => {
    try {
      await rename(currentChat.id, nextTitle);
    } catch (error) {
      toast.error(t("chat.titleFailed"));
      console.error(error);
    }
  });

  const handleChatSelect = useMemoizedFn((chatId: string) => {
    chatContainerRef.current?.scrollToTop();
    select(chatId);
  });

  const handleChatDelete = useMemoizedFn(async (chatId: string) => {
    try {
      await remove(chatId);
    } catch (error) {
      toast.error(t("chat.deleteFailed"));
      console.error(error);
      throw error;
    }
  });

  const fillInput = useMemoizedFn((prompt: string) => {
    chatContainerRef.current?.setInputValue(prompt);
    chatContainerRef.current?.focusInput();
  });

  // 资源 ID → 名称索引（供 :vlref 角标解析实时标题与判断是否存在）
  const resourceMap = useMemo(() => new Map(resources.map(r => [r.id, r])), [resources]);
  const onCitationClickRef = useRef(onCitationClick);
  onCitationClickRef.current = onCitationClick;

  // 代码 / 链接渲染与对话页共用；扩展 span 渲染 :vlref 行内引用角标
  const baseMarkdownComponents = useChatMarkdownComponents({ isDark, idPrefix: "vl-block" });
  const markdownComponents = useMemo(
    () => ({
      ...baseMarkdownComponents,
      span: function VlCitationSpan({
        children,
        className,
        node,
        ...props
      }: ComponentPropsWithoutRef<"span"> & ExtraProps) {
        useNotebookI18n();
        if (className !== "vl-citation") {
          return (
            <span className={className} {...props}>
              {children}
            </span>
          );
        }
        const data = node?.properties ?? {};
        let citationDatabase: string | undefined;
        try {
          citationDatabase =
            typeof data["data-database-name"] === "string"
              ? decodeURIComponent(data["data-database-name"])
              : undefined;
        } catch {
          citationDatabase = undefined;
        }
        const citationProject = toOptionalInt(data["data-project-id"]);
        const resourceId = toOptionalInt(data["data-resource-id"]);
        if (!resourceId || resourceId <= 0) {
          return <span className={className}>{children}</span>;
        }
        const sameOrigin =
          citationDatabase?.replace(/\.db$/, "") === mainDbName.replace(/\.db$/, "") &&
          citationProject === projectId;
        const resource = sameOrigin ? resourceMap.get(resourceId) : undefined;
        const startLine = toOptionalInt(data["data-start-line"]);
        const endLine = toOptionalInt(data["data-end-line"]);
        const startOffset = toOptionalInt(data["data-start-offset"]);
        const endOffset = toOptionalInt(data["data-end-offset"]);
        const timeMs = toOptionalInt(data["data-time-ms"]);
        const label = String(data["data-label"] || textOf(children)).trim();
        const previewText = String(data["data-preview-text"] || "").trim();
        const locationText = formatVLCitationLocation({ startLine, endLine, timeMs });
        const shortName = resource?.name.replace(/\.[^.]+$/, "");
        const markerText = shortName
          ? locationText
            ? `${shortName.slice(0, 10)}${shortName.length > 10 ? "…" : ""} · ${locationText}`
            : shortName.slice(0, 12) + (shortName.length > 12 ? "…" : "")
          : label || `#${resourceId}`;

        const target: VLCitationTarget = {
          databaseName: citationDatabase,
          projectId: citationProject,
          resourceId,
          resourceName: resource?.name,
          startLine,
          endLine,
          startOffset,
          endOffset,
          timeMs,
          previewText: previewText || label || undefined,
          label: label || undefined,
        };

        return (
          <Tooltip
            placement="top"
            delay={200}
            content={
              <span className="block max-w-[280px]">
                <span className="mb-0.5 flex items-baseline justify-between gap-2 font-medium">
                  <span className="truncate">{resource?.name ?? t("citation.missing")}</span>
                  {locationText && (
                    <span className="font-mono text-[11px] tabular-nums opacity-75">
                      {locationText}
                    </span>
                  )}
                </span>
                {previewText && (
                  <span className="line-clamp-3 block opacity-85">{previewText}</span>
                )}
                {resource && (
                  <span className="mt-1 block text-[11px] opacity-65">{t("citation.jump")}</span>
                )}
              </span>
            }
          >
            <button
              type="button"
              className={cn(
                "rounded-tau-sm ease-tau-out text-tau-tiny mx-px inline-flex translate-y-[-0.15em] items-center px-1.5 py-px leading-none font-medium tabular-nums transition-colors duration-[140ms]",
                resource
                  ? "bg-accent-soft text-accent-text hover:bg-selected cursor-pointer"
                  : "bg-hover text-ink-3 cursor-not-allowed line-through"
              )}
              aria-label={
                resource ? `${resource.name} ${locationText ?? ""}`.trim() : t("citation.missing")
              }
              onMouseDown={event => {
                event.preventDefault();
                event.stopPropagation();
              }}
              onClick={event => {
                event.preventDefault();
                event.stopPropagation();
                if (!resource) {
                  toast.info(t("citation.missing"));
                  return;
                }
                onCitationClickRef.current(target);
              }}
            >
              {markerText}
            </button>
          </Tooltip>
        );
      },
    }),
    [baseMarkdownComponents, resourceMap, mainDbName, projectId]
  );

  const quickAsks = [
    { label: t("reading.quickExplain"), prompt: t("reading.quickExplainPrompt") },
    { label: t("reading.quickCompare"), prompt: t("reading.quickComparePrompt") },
    { label: t("reading.quickPractice"), prompt: t("reading.quickPracticePrompt") },
  ];

  const showScopePill = scope.readyResources.length > 0;
  const showContextStrip = showScopePill || Boolean(activeReading);
  const scopePillLabel = scope.isEmptySelection
    ? t("scope.empty")
    : scope.isScoped
      ? t("scope.partial", {
          selected: notebookNumber(scope.selectedResources.length),
          total: notebookNumber(scope.readyResources.length),
        })
      : notebookCount("scope.all", scope.readyResources.length);

  const composerAccessory =
    quote || showContextStrip ? (
      <div className="mb-2 flex flex-col gap-1.5">
        {quote && (
          <div className="flex flex-col gap-1.5">
            <div className="bg-surface border-line-1 rounded-tau-md flex items-start gap-2 border px-2.5 py-2">
              <div className="min-w-0 flex-1">
                <div className="text-tau-meta text-ink-3 truncate tabular-nums">
                  {quote.sourceName}
                  {quote.locationLabel ? ` · ${quote.locationLabel}` : ""}
                </div>
                <div className="text-tau-sm text-ink-2 line-clamp-2">{quote.text}</div>
              </div>
              <IconButton
                title={t("reading.removeQuote")}
                aria-label={t("reading.removeQuote")}
                onClick={() => onClearQuote?.()}
                className="-mt-0.5 -mr-1 size-6"
              >
                <X size={13} strokeWidth={1.75} />
              </IconButton>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {quickAsks.map(ask => (
                <button
                  key={ask.label}
                  type="button"
                  onClick={() => fillInput(ask.prompt)}
                  className="border-line-1 text-tau-meta text-ink-2 hover:bg-hover hover:text-ink-1 ease-tau-out h-6 cursor-pointer rounded-full border px-2.5 transition-colors duration-[160ms]"
                >
                  {ask.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {showContextStrip && (
          <div className="flex flex-wrap items-center gap-1.5">
            {showScopePill && (
              <Popover
                open={scopePopoverOpen}
                onOpenChange={setScopePopoverOpen}
                placement="top-start"
                arrow={false}
                trigger={
                  <button
                    type="button"
                    className={cn(
                      "text-tau-micro ease-tau-out inline-flex h-6 max-w-[220px] cursor-pointer items-center gap-1.5 rounded-full border px-2.5 transition-colors duration-[140ms]",
                      scope.isEmptySelection
                        ? "bg-warn-soft text-warn border-transparent font-medium"
                        : scope.isScoped
                          ? "bg-accent-soft text-accent-text border-transparent font-medium"
                          : "border-line-1 bg-surface text-ink-2 hover:bg-hover hover:text-ink-1"
                    )}
                  >
                    <Layers className="size-3 shrink-0" strokeWidth={1.75} />
                    <span className="truncate">{scopePillLabel}</span>
                    <ChevronDown className="size-3 shrink-0 opacity-70" strokeWidth={1.75} />
                  </button>
                }
              >
                <div className="w-[260px] p-1.5">
                  <div className="text-tau-micro text-ink-3 flex items-center justify-between px-2 pt-1 pb-1.5">
                    <span>{t("scope.popoverTitle")}</span>
                    <button
                      type="button"
                      onClick={() =>
                        scope.selectedResources.length === scope.readyResources.length
                          ? scope.clearAll()
                          : scope.selectAll()
                      }
                      className="text-accent-text cursor-pointer font-medium hover:underline"
                    >
                      {scope.selectedResources.length === scope.readyResources.length
                        ? t("scope.clearAll")
                        : t("scope.selectAll")}
                    </button>
                  </div>
                  <div className="max-h-[220px] overflow-y-auto">
                    {scope.readyResources.map(res => {
                      const checked = scope.isSelected(res.id);
                      return (
                        <button
                          key={res.id}
                          type="button"
                          onClick={() => scope.toggle(res.id)}
                          className="hover:bg-hover text-tau-sm text-ink-1 flex w-full cursor-pointer items-center gap-2 rounded-[6px] px-2 py-1.5 text-left transition-colors"
                        >
                          <span
                            className={cn(
                              "grid size-[15px] shrink-0 place-items-center rounded-[4px] border-[1.5px]",
                              checked
                                ? "border-accent bg-accent text-ink-inverse"
                                : "border-ink-3 bg-transparent"
                            )}
                          >
                            {checked && <Check className="size-[11px]" strokeWidth={2.6} />}
                          </span>
                          <span className="min-w-0 flex-1 truncate">{res.name}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </Popover>
            )}

            {activeReading &&
              (includeReading ? (
                <div
                  title={activeReading.title}
                  className="border-line-1 bg-surface text-tau-micro text-ink-2 inline-flex h-6 max-w-[230px] items-center gap-1.5 rounded-full border pr-1 pl-2.5"
                >
                  <Eye className="text-accent-text size-3 shrink-0" strokeWidth={1.75} />
                  <span className="truncate">
                    {t("reading.current", { title: activeReading.title })}
                  </span>
                  <button
                    type="button"
                    aria-label={t("reading.ignore")}
                    title={t("reading.ignore")}
                    onClick={() => setIncludeReading(false)}
                    className="hover:bg-hover text-ink-3 hover:text-ink-1 grid size-4 shrink-0 cursor-pointer place-items-center rounded-full transition-colors"
                  >
                    <X className="size-2.5" strokeWidth={2} />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  title={t("reading.restore")}
                  onClick={() => setIncludeReading(true)}
                  className="border-line-1 text-tau-micro text-ink-3 hover:bg-hover hover:text-ink-2 inline-flex h-6 max-w-[230px] cursor-pointer items-center gap-1.5 rounded-full border border-dashed px-2.5 transition-colors"
                >
                  <Eye className="size-3 shrink-0 opacity-60" strokeWidth={1.75} />
                  <span className="truncate">{t("reading.ignored")}</span>
                </button>
              ))}
          </div>
        )}
      </div>
    ) : null;

  if (!loaded) {
    return <Loading minHeight={0} />;
  }

  return (
    <MarkdownProvider isDark={isDark} isVisible={isVisible}>
      <div className="box-border h-full min-h-0">
        <div className={cn("box-border flex h-full flex-col pb-3", docked ? "px-3" : "px-5")}>
          <div className="flex h-[52px] shrink-0 items-center gap-1">
            <div className="min-w-0 flex-1">
              <ChatDropdownSelector
                chats={rows}
                currentChat={currentChat}
                onChatSelect={handleChatSelect}
                onTitleChange={onTitleChange}
                onChatDelete={handleChatDelete}
                titleRef={editTitleRef}
              />
            </div>
            <IconButton
              title={t("chat.new")}
              aria-label={t("chat.new")}
              onClick={newChat}
              className="size-7"
            >
              <SquarePen size={15} strokeWidth={1.75} />
            </IconButton>
          </div>

          <Suspense fallback={<Loading minHeight={0} />}>
            <ChatContainer
              ref={chatContainerRef}
              currentChat={currentChat}
              isDark={isDark}
              markdownComponents={markdownComponents}
              isVisible={isVisible}
              chatScope={`vibe-learning-chat:${projectId}`}
              toolScope={toolScope}
              sendLoading={sendLoading}
              setSendLoading={setSendLoading}
              titleRef={editTitleRef}
              onCreateNewMessage={newChat}
              createMessageLoading={false}
              onChatCreated={select}
              customSystemPrompt={systemPrompt}
              beforeSendUserMessage={beforeSendUserMessage}
              queueBlocked={scope.isEmptySelection}
              composerAccessory={composerAccessory}
              prepareUserContent={prepareUserContent}
              beforeSubmitUserMessage={beforeSubmitUserMessage}
              onUserContentSubmitted={onUserContentSubmitted}
              compact={docked}
              contentMaxWidth={docked ? undefined : 760}
            />
          </Suspense>
        </div>
      </div>
    </MarkdownProvider>
  );
};

export default memo(ChatPanel);
