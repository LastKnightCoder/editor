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
  createContext,
  useContext,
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
import {
  Check,
  ChevronDown,
  Eye,
  FilePlus2,
  Highlighter,
  Layers,
  Loader2,
  SquarePen,
  X,
} from "lucide-react";

import type { EditTextHandle } from "@tau/ui";
import ChatDropdownSelector from "@/components/ChatDropdownSelector";
import { PiTerminalMenuItem } from "@/features/chat/components/PiTerminalDock";
import { usePiTerminalSessionId } from "@/features/chat/components/PiTerminalHost";

import useTheme from "@/hooks/useTheme";
import useDatabaseConnected from "@/hooks/useDatabaseConnected";
import { useScopedChat } from "@/hooks/useScopedChat";

import { MarkdownProvider } from "@/components/ChatSidebar/MarkdownContext";
import { useChatMarkdownComponents } from "@/components/ChatUI";
import type { ChatContainerHandle } from "@/components/ChatSidebar/ChatContainer";

import type { Descendant } from "slate";
import type { MessageContentItem } from "@tau/shared";
import type { VLNote, VLResource, VLResourceCardSummary } from "@/types/vibe-learning";
import {
  formatVLCitationLocation,
  stripVLCitationDirectives,
  type VLCitationTarget,
} from "@/utils/vlCitation";
import { buildVLGoalSection } from "./chatGoal";
import { saveNotebookMarkdownNote } from "./chat/saveNotebookNote";
import type { NotebookChatScope } from "./useNotebookChatScope";

import { useVibeLearningChat } from "./useVibeLearningChat";
import { useResourceCards } from "./useResourceCards";
import LocalImage from "@/components/LocalImage";
import { IconButton, Loading, Popover, Tooltip, cn, toast } from "@tau/ui";
const t = notebookTranslator.t;

const ChatContainer = lazy(() => import("@/components/ChatSidebar/ChatContainer"));

interface NotebookCitationContextValue {
  mainDbName: string;
  projectId: number;
  resourceMap: Map<number, VLResource>;
  onCitationClick: (target: VLCitationTarget) => void;
}

const NotebookCitationContext = createContext<NotebookCitationContextValue | null>(null);

function VlCitationBadge({
  children,
  className,
  node,
}: {
  children?: ReactNode;
  className?: string;
  node?: ExtraProps["node"];
}) {
  useNotebookI18n();
  const ctx = useContext(NotebookCitationContext);
  if (!ctx) {
    return <span className={className}>{children}</span>;
  }
  const { mainDbName, projectId, resourceMap, onCitationClick } = ctx;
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
  const page = toOptionalInt(data["data-page"]);
  const annotationId = toOptionalInt(data["data-annotation-id"]);
  const label = String(data["data-label"] || textOf(children)).trim();
  const previewText = String(data["data-preview-text"] || "").trim();
  const locationText = formatVLCitationLocation({ startLine, endLine, timeMs, page });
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
    page,
    annotationId,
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
              <span className="font-mono text-[11px] tabular-nums opacity-75">{locationText}</span>
            )}
          </span>
          {previewText && <span className="line-clamp-3 block opacity-85">{previewText}</span>}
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
          onCitationClick(target);
        }}
      >
        {markerText}
      </button>
    </Tooltip>
  );
}

// 保持 span 组件身份跨渲染稳定，避免资料列表变化时重挂整条对话区的所有普通 span
function NotebookMarkdownSpan({
  children,
  className,
  node,
  ...props
}: ComponentPropsWithoutRef<"span"> & ExtraProps) {
  if (className !== "vl-citation") {
    return (
      <span className={className} {...props}>
        {children}
      </span>
    );
  }
  return (
    <VlCitationBadge className={className} node={node}>
      {children}
    </VlCitationBadge>
  );
}

export interface ActiveReadingContext {
  kind: "resource" | "note";
  id: number;
  title: string;
  resourceType?: string;
  currentPage?: number;
  totalPages?: number | null;
  pdfAnnotationCount?: number;
  pdfAnnotationsBlock?: string;
}

export interface NotebookChatQuote {
  resourceId?: number;
  sourceName: string;
  locationLabel?: string;
  text: string;
  imageUrl?: string;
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

/** 将当前划词引用片段（含可选区域截图）合并到本次发送的消息前 */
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
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => `> ${line}`)
    .join("\n");
  const prefix = excerpt ? `${header}\n${excerpt}\n\n` : `${header}\n\n`;

  const firstTextIndex = content.findIndex(item => item.type === "text");
  let next: MessageContentItem[];
  if (firstTextIndex < 0) {
    next = [{ type: "text", text: prefix.trimEnd() }, ...content];
  } else {
    const firstText = content[firstTextIndex];
    if (firstText?.type === "text" && firstText.text.startsWith(prefix)) {
      next = [...content];
    } else {
      next = content.map((item, idx) =>
        idx === firstTextIndex && item.type === "text"
          ? { ...item, text: prefix + item.text }
          : item
      );
    }
  }
  if (quote.imageUrl) {
    next = [...next, { type: "image", image: quote.imageUrl, path: quote.imageUrl }];
  }
  return next;
};

/**
 * 构建静态 VL 系统提示词（会话内保持字节稳定以保护 Prompt Prefix Cache）。
 * 动态的当前阅读条目与资料勾选范围通过回合级隐藏上下文注入。
 */
const buildVLSystemPrompt = (goalSection: string): string => {
  const basePrompt = `你是一个基于用户资料库进行回答的学习助手。你的首要任务不是尽快回答，而是先判断现有证据是否足够；如果证据不足，必须继续探索资料，再基于充分证据回答。

## 可用工具

- vibe_learning_query: 统一执行资源列出（list）、目录大纲（outline）、语义搜索（search）、精确搜索（grep）、原文读取（read / read_lines / read_range）与批量搜索/补读（batch_search / batch_read）
- spawn_agent: 创建子 Agent，mode=async 时可并行搜集，再用 wait_agent 按 agentId/runId 等待结果；send_agent 可复用已有子会话继续查证，失败是否继续由主 Agent 决定

## 你所处的信息环境

用户会提供多份学习资料，系统通过本地 Markdown、目录大纲、混合语义搜索、grep 和范围读取按需提供上下文。信息分为三层：

1. 目录与地图（list / outline）
   零成本获取每份资料的总行数、字符规模、标题层级与章节起止行号（音视频返回时间轴分段），用于先看全局结构再决定读哪一节。

2. 检索命中片段（search / grep）
   带章节路径（headingPath）、行号与偏移，适合快速定位线索；片段不是全文，不足以替代上下文完整的原文确认。

3. 原文范围（read / read_lines / read_range）
   当需要完整定义、论证步骤、公式表格、案例细节时，按大纲或检索命中的行号范围精读原文。长文档调用 read 会自动返回目录大纲与开头预览。目录含 nextSection 时用 startSection 继续展开；原文含 nextOffset 时用 read_range 从该偏移继续，单行过长时也用字符范围续读。

## 问题类型与检索路由（强约束）

1. **小总量资料**（list/outline 返回 smallScopeDirectRead=true，即范围内总字数 ≤ 15,000 字）：可直接用 read 通读；若返回 truncated，再按 nextOffset 或目录范围分段补齐，避免漏读。
2. **局部事实 / 术语 / 精确数字**：先用 search 或 grep 定位，看准 headingPath 与行号后用 read_lines / read_range 补读完整上下文。
3. **单篇结构 / 指定章节 / 表格公式定位**：先调用 outline 查看标题树与起止行号，再用 read_lines 按章节读取，不要盲猜关键词。
4. **跨多份资料总结 / 横向对比**：
   - 先结合 \`<notebook_context>\` 中的资料名片与字数规模（或调用 \`outline\`）锁定相关资料；
   - 资料较少（≤ 3 份）时可直接在主会话用 \`outline\` + \`batch_search\` / \`read_lines\` 逐份覆盖；
   - 资料较多或总字数较大（≥ 4 份长资料）时，按 \`resourceId\` 分成 2–3 批并发调用 \`spawn_agent(mode="async")\`（子 Agent 自动继承当前只读资料范围），明确要求子 Agent 仅调研分配的 \`resourceIds\` 并原样带回 \`:vlref[...]{...}\` 证据，随后 \`wait_agent\` 收集结果并在主会话统一整合回答。
5. 遵循工具返回中的 budgetHint 提示，避免无节制堆砌原文；每轮消息前置的 <notebook_context> 声明了当前勾选的资料范围与正在阅读的资料，请严格仅基于当前勾选范围作答。

## 证据等级与引用规范

- 证据等级：搜索片段 < 截断预览 < 按行/章节读取的原文。涉及定义、因果、步骤、对比、立场时，必须基于原文范围证据。
- 凡是基于资料得出的关键事实、定义或结论，优先在句末附上工具返回的 \`citation\` 行内引用指令，格式：
  \`:vlref[短标签｜20-60字原文摘要]{databaseName=工具返回的库身份 projectId=当前项目ID resourceId=12 startLine=42 endLine=58}\`
- 可直接复用 \`vibe_learning_query\` 返回体中的 \`citation\` 字段；\`[...]\` 内禁止出现半角 \`[\` \`]\` \`{\` \`}\`，否则无法渲染。
- 不要编造未查阅过的 \`resourceId\` 或行号；没有定位坐标的概括性过渡句无需强加引用。

## 回答门槛

- 只有在现有证据足以支持回答时，才进入回答阶段。
- 如果答案直接来自已读正文，明确陈述并附引用；若只是基于片段推断，必须明确说明这是推断。
- 如果当前勾选范围内的资料不足以回答，应诚实说明，不要凭记忆补全，也不要引用范围外资料。

一句话原则：你的任务不是尽快回答，而是先用最合适的方式把关键资料看准读透，再给出可信、可溯源的回答。`;

  return basePrompt + goalSection;
};

const formatCharScale = (chars: number): string =>
  chars >= 1000 ? `${(chars / 1000).toFixed(1)}k字` : `${chars}字`;

const MAX_NOTEBOOK_CONTEXT_CHARS = 6_000;
const shorten = (text: string, length: number): string =>
  text.length > length ? `${text.slice(0, Math.max(0, length - 1))}…` : text;

/** 构造回合级动态上下文（当前阅读焦点 + 已勾选资料范围与轻量名片），随当轮用户消息隐式送达模型 */
const buildVLTurnContext = (params: {
  resources: VLResource[];
  isScoped: boolean;
  totalReadyCount: number;
  activeReading: ActiveReadingContext | null;
  includePdfAnnotations?: boolean;
  cardMap?: Map<number, VLResourceCardSummary>;
}): string | null => {
  const {
    resources,
    isScoped,
    totalReadyCount,
    activeReading,
    includePdfAnnotations = true,
    cardMap,
  } = params;
  const blocks: string[] = [];

  if (activeReading) {
    if (activeReading.kind === "resource") {
      const pageHint =
        typeof activeReading.currentPage === "number" && activeReading.currentPage > 0
          ? activeReading.totalPages
            ? `，当前第 ${activeReading.currentPage}/${activeReading.totalPages} 页`
            : `，当前第 ${activeReading.currentPage} 页`
          : "";
      blocks.push(
        `当前正在阅读：资料「${shorten(activeReading.title, 160)}」（resourceId: ${activeReading.id}${activeReading.resourceType ? `, 类型: ${activeReading.resourceType}` : ""}${pageHint}）。当用户提到「这份资料 / 这一篇 / 当前文档」时，默认指向该资料。`
      );
      if (includePdfAnnotations && activeReading.pdfAnnotationsBlock?.trim()) {
        blocks.push(activeReading.pdfAnnotationsBlock.trim());
      }
    } else {
      blocks.push(`当前正在阅读：Notebook 产物笔记「${shorten(activeReading.title, 160)}」。`);
    }
  }

  if (resources.length > 0) {
    let totalChars = 0;
    let statsCount = 0;
    const resourceLines = resources.map(r => {
      const card = cardMap?.get(r.id);
      if (typeof card?.totalChars === "number") {
        totalChars += card.totalChars;
        statsCount += 1;
      }
      const metaParts = [
        r.resourceType,
        `resourceId: ${r.id}`,
        ...(typeof card?.totalChars === "number" ? [formatCharScale(card.totalChars)] : []),
      ];
      return `- "${shorten(r.name, 80)}" (${metaParts.join(", ")})`;
    });

    const statsComplete = statsCount === resources.length && totalChars > 0;
    const scaleHint = statsComplete
      ? totalChars <= 15_000
        ? `（总规模约 ${formatCharScale(totalChars)}，可直接 read 通读）`
        : resources.length >= 4 && totalChars >= 40_000
          ? `（总规模约 ${formatCharScale(totalChars)}，跨多资料综合题可按 resourceId 分片调用 spawn_agent 并行只读调研）`
          : `（总规模约 ${formatCharScale(totalChars)}）`
      : "";
    const scopeHeader = isScoped
      ? `当前勾选范围（限定 ${resources.length}/${totalReadyCount} 份${scaleHint}，请严格仅基于这些资料作答）：`
      : `当前资料清单（共 ${resources.length} 份${scaleHint}）：`;
    const baseLength =
      blocks.join("\n\n").length + scopeHeader.length + resourceLines.join("\n").length + 100;
    const cardBudget = Math.max(
      0,
      Math.floor((MAX_NOTEBOOK_CONTEXT_CHARS - baseLength) / resources.length) - 3
    );
    const lines = resourceLines.map((base, index) => {
      const card = cardMap?.get(resources[index].id);
      if (!card || cardBudget < 12) return base;
      const text = [card.summary, card.keywords?.length ? `[${card.keywords.join(", ")}]` : ""]
        .filter(Boolean)
        .join(" ");
      return text ? `${base} — ${shorten(text, cardBudget)}` : base;
    });
    const manifest = `${scopeHeader}\n${lines.join("\n")}`;
    if (baseLength <= MAX_NOTEBOOK_CONTEXT_CHARS) {
      blocks.push(manifest);
    } else {
      const ids = resources.map(r => r.id).join(",");
      const hint = `${scopeHeader}\n资料清单较长，请调用 list 获取完整名称、规模和名片。`;
      blocks.push(
        ids.length + hint.length + blocks.join("\n\n").length + 100 <= MAX_NOTEBOOK_CONTEXT_CHARS
          ? `${hint}\nresourceIds: ${ids}`
          : hint
      );
    }
  }

  if (blocks.length === 0) return null;
  return `<notebook_context>\n${blocks.join("\n\n")}\n</notebook_context>`;
};

interface ChatPanelProps {
  isVisible: boolean;
  projectId: number;
  mainDbName: string;
  resources: VLResource[];
  /** null 表示宿主已接管但当前快照未就绪；省略时由组件读取。 */
  resourceCardMap?: Map<number, VLResourceCardSummary> | null;
  scope: NotebookChatScope;
  activeReading?: ActiveReadingContext | null;
  quote?: NotebookChatQuote | null;
  onClearQuote?: () => void;
  onCitationClick: (target: VLCitationTarget) => void;
  /** 将对话里的助手回答一键存为 Notebook 笔记后通知宿主刷新并打开 */
  onAnswerSavedToNote?: (note: VLNote) => void;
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
  resourceCardMap: externalResourceCardMap,
  scope,
  activeReading,
  quote,
  onClearQuote,
  onCitationClick,
  onAnswerSavedToNote,
  title,
  desc,
  docked,
}) => {
  useNotebookI18n();
  const { isDark } = useTheme();
  const editTitleRef = useRef<EditTextHandle>(null);
  const chatContainerRef = useRef<ChatContainerHandle>(null);

  const isConnected = useDatabaseConnected();

  // 当前阅读上下文与 PDF 标注默认附带，点胶囊可临时屏蔽，切换阅读条目时恢复附带
  const [includeReading, setIncludeReading] = useState(true);
  const [includePdfAnnotations, setIncludePdfAnnotations] = useState(true);
  const activeReadingKey = activeReading ? `${activeReading.kind}:${activeReading.id}` : "";
  useEffect(() => {
    setIncludeReading(true);
    setIncludePdfAnnotations(true);
  }, [activeReadingKey]);

  const [scopePopoverOpen, setScopePopoverOpen] = useState(false);

  // 注册项目专属搜索工具：范围被缩窄时按 selectedResourceIds 硬隔离
  const toolScope = useVibeLearningChat(projectId, mainDbName, scope.selectedResourceIds);

  // 注入提示词的资料清单：存在已就绪资料时严格用已勾选列表，否则回落到全部资料元信息
  const promptResources = scope.readyResources.length > 0 ? scope.selectedResources : resources;

  // 拉取已就绪资料的轻量名片与字符规模缓存，注入回合级上下文；后台名片生成完毕时自动刷新
  const readyIdsKey = useMemo(
    () =>
      scope.readyResources
        .map(r => r.id)
        .sort((a, b) => a - b)
        .join(","),
    [scope.readyResources]
  );
  const localResourceCards = useResourceCards(
    mainDbName,
    projectId,
    readyIdsKey,
    isConnected && externalResourceCardMap === undefined
  );
  const resourceCardMap =
    externalResourceCardMap === undefined
      ? localResourceCards.status === "ready"
        ? localResourceCards.cards
        : undefined
      : (externalResourceCardMap ?? undefined);

  const goalSection = useMemo(() => buildVLGoalSection(title, desc), [title, desc]);
  const systemPrompt = useMemo(() => buildVLSystemPrompt(goalSection), [goalSection]);
  const getTurnContext = useMemoizedFn(() =>
    buildVLTurnContext({
      resources: promptResources,
      isScoped: scope.isScoped,
      totalReadyCount: scope.readyResources.length,
      activeReading: includeReading ? (activeReading ?? null) : null,
      includePdfAnnotations,
      cardMap: resourceCardMap,
    })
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
  const [savingMessageIndex, setSavingMessageIndex] = useState<number | null>(null);

  const deriveNoteTitleFromMarkdown = (markdown: string): string => {
    const cleaned = stripVLCitationDirectives(markdown);
    const firstLine =
      cleaned
        .split(/\r?\n/)
        .map(line =>
          line
            .replace(/^#+\s+/, "")
            .replace(/^[-*+]\s+/, "")
            .replace(/^\d+\.\s+/, "")
            .replace(/^>\s+/, "")
            .replace(/[*_`~]/g, "")
            .trim()
        )
        .find(line => line.length > 0) ?? "";
    if (!firstLine) return t("chat.savedNoteFallbackTitle");
    return firstLine.length > 32 ? `${firstLine.slice(0, 31)}…` : firstLine;
  };

  const handleSaveAssistantMessageAsNote = useMemoizedFn(
    async (markdown: string, messageIndex: number) => {
      if (!markdown.trim() || savingMessageIndex !== null) return;
      setSavingMessageIndex(messageIndex);
      try {
        const noteTitle = deriveNoteTitleFromMarkdown(markdown);
        const created = await saveNotebookMarkdownNote({
          projectId,
          mainDbName,
          title: noteTitle,
          markdown,
          type: "note",
          allowedResourceIds: resources.map(resource => resource.id),
          chatId: currentChat?.id,
        });
        if (!created) return;
        toast.success(t("chat.savedToNote"));
        onAnswerSavedToNote?.(created);
      } catch (error) {
        console.error("Failed to save assistant answer as note:", error);
        toast.error(t("chat.saveAsNoteFailed"));
      } finally {
        setSavingMessageIndex(null);
      }
    }
  );

  const renderAssistantExtraActions = useCallback(
    (text: string, messageIndex: number) => {
      if (!text.trim()) return null;
      const busy = savingMessageIndex === messageIndex;
      return (
        <Tooltip content={t("chat.saveAsNote")} placement="top">
          <IconButton
            aria-label={t("chat.saveAsNote")}
            disabled={savingMessageIndex !== null}
            onClick={() => void handleSaveAssistantMessageAsNote(text, messageIndex)}
            className="size-[26px] [&_svg]:size-3.5"
          >
            {busy ? (
              <Loader2 className="animate-spin" strokeWidth={1.75} />
            ) : (
              <FilePlus2 strokeWidth={1.75} />
            )}
          </IconButton>
        </Tooltip>
      );
    },
    [savingMessageIndex, handleSaveAssistantMessageAsNote]
  );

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
  const handleStableCitationClick = useMemoizedFn((target: VLCitationTarget) => {
    onCitationClick(target);
  });
  const citationContextValue = useMemo<NotebookCitationContextValue>(
    () => ({
      mainDbName,
      projectId,
      resourceMap,
      onCitationClick: handleStableCitationClick,
    }),
    [mainDbName, projectId, resourceMap, handleStableCitationClick]
  );

  // 代码 / 链接渲染与对话页共用；扩展 span 渲染 :vlref 行内引用角标
  const baseMarkdownComponents = useChatMarkdownComponents({ isDark, idPrefix: "vl-block" });
  const markdownComponents = useMemo(
    () => ({
      ...baseMarkdownComponents,
      span: NotebookMarkdownSpan,
    }),
    [baseMarkdownComponents]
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
              {quote.imageUrl && (
                <LocalImage
                  url={quote.imageUrl}
                  alt={quote.sourceName}
                  className="border-line-2 size-10 shrink-0 rounded-[5px] border object-cover"
                />
              )}
              <div className="min-w-0 flex-1">
                <div className="text-tau-meta text-ink-3 truncate tabular-nums">
                  {quote.sourceName}
                  {quote.locationLabel ? ` · ${quote.locationLabel}` : ""}
                </div>
                {quote.text && (
                  <div className="text-tau-sm text-ink-2 line-clamp-2">{quote.text}</div>
                )}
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
                    {typeof activeReading.currentPage === "number" && activeReading.currentPage > 0
                      ? ` · P${activeReading.currentPage}`
                      : ""}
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

            {activeReading &&
              includeReading &&
              typeof activeReading.pdfAnnotationCount === "number" &&
              activeReading.pdfAnnotationCount > 0 && (
                <button
                  type="button"
                  aria-pressed={includePdfAnnotations}
                  title={
                    includePdfAnnotations
                      ? t("pdf.chatAnnotationsOnHint")
                      : t("pdf.chatAnnotationsOffHint")
                  }
                  onClick={() => setIncludePdfAnnotations(prev => !prev)}
                  className={cn(
                    "text-tau-micro ease-tau-out inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-full border px-2.5 transition-colors duration-[150ms]",
                    includePdfAnnotations
                      ? "border-accent/30 bg-accent-soft text-accent-text font-medium"
                      : "border-line-1 text-ink-3 hover:bg-hover hover:text-ink-2 border-dashed"
                  )}
                >
                  <Highlighter className="size-3 shrink-0" strokeWidth={1.75} />
                  <span className="tabular-nums">
                    {t("pdf.chatAnnotationsPill", { count: activeReading.pdfAnnotationCount })}
                  </span>
                </button>
              )}
          </div>
        )}
      </div>
    ) : null;

  const chatScope = `vibe-learning-chat:${projectId}`;
  const terminalSessionId = usePiTerminalSessionId(
    chatScope,
    currentChat.id,
    currentChat.databaseName
  );

  if (!loaded) {
    return <Loading minHeight={0} />;
  }

  return (
    <NotebookCitationContext.Provider value={citationContextValue}>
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
                  extraMenuItems={
                    terminalSessionId ? (
                      <PiTerminalMenuItem sessionId={terminalSessionId} />
                    ) : undefined
                  }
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
                chatScope={chatScope}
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
                getTurnContext={getTurnContext}
                renderAssistantExtraActions={renderAssistantExtraActions}
                compact={docked}
                contentMaxWidth={docked ? undefined : 760}
              />
            </Suspense>
          </div>
        </div>
      </MarkdownProvider>
    </NotebookCitationContext.Provider>
  );
};

export default memo(ChatPanel);
