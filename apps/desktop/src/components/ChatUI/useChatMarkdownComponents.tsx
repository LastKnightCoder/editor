/**
 * 对话 markdown 的代码与链接渲染：停靠栏、对话页及各域内对话共用。
 *  - 注册的可预览块（blockRegistry 按围栏语言解析）→ 块卡片，或渲染器的对话内直出形态
 *    （Mermaid / 白板，右上角「放大」）；
 *  - 其余围栏代码 → CodeBlock；行内代码 → surface 亮底 + line-1 描边 chip；
 *  - 网页链接 → 主窗口右栏；独立窗口交给系统浏览器。
 *
 * 块身份：liveChat 的对话面（对话页 / 停靠栏，会话在统一会话 store 里）用
 * 「会话 + 消息 . 段 . 围栏」稳定 key，预览页据此实时取内容；其它对话面按快照打开。
 * 打开方式由调用方决定（onOpenBlock）；未提供时推入块预览页（快照）。
 */

import { isValidElement, useMemo, type MouseEvent, type ReactNode } from "react";
import { Tooltip, toast } from "@tau/ui";
import { openWebInDock } from "@/features/web/openInDock";
import { getActivePageChatContext } from "@/services/active-page-chat-context";
import { getChatDatabase } from "@/services/chatDatabase";
import { bindDatabaseCommands, getWindowDatabaseConnection } from "@/services/command-context";
import { findDiscussedPdfIds } from "@/commands/lineage";
import { buildPdfCitationMarkerLabel, type PdfCitationTarget } from "@/utils/pdfCitation";
import BlockCard from "@/components/BlockCard";
import { RecoverableBoundary } from "@/components/ErrorState";
import { blockRegistry } from "@/utils/blockRegistry";
import type { BlockData, BlockRenderer } from "@/types/block-preview";
import { usePageOptional } from "@/page/PageProvider";
import { useMarkdownContext } from "@/components/ChatSidebar/MarkdownContext";
import { shouldRenderAsBlockCode } from "@/components/ChatSidebar/codeBlockUtils";
import { parseFences } from "@/features/previews/model/fences";
import { blockKey } from "@/features/previews/model/chatBlocks";
import { chatBlockId } from "@/features/previews/useChatBlocks";
import { openBlockPreview } from "@/features/previews/openBlock";
import { CodeBlock, INLINE_CODE_CLASS, MARKDOWN_LINK_CLASS } from "@tau/chat-ui";

function simpleHash(str: string): string {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = (hash << 5) - hash + str.charCodeAt(i);
    hash &= hash;
  }
  return Math.abs(hash).toString(36);
}

interface BuildBlockArgs {
  renderer: BlockRenderer;
  language: string;
  code: string;
  idPrefix: string;
  liveChat: boolean;
  /** 对话 id；非会话场景为空（只能按快照打开） */
  chatId: string | undefined;
  messageIndex: number;
  segmentIndex?: number;
  segmentText?: string;
  streamingSegment: boolean;
}

/** 渲染期组块：按所在文本段原文定位段内第几个围栏，得出与预览页一致的 key */
export function buildBlock(args: BuildBlockArgs): { block: BlockData; generating: boolean } {
  const { renderer, language, code, chatId, messageIndex, segmentIndex, segmentText } = args;
  const fences = segmentText ? parseFences(segmentText) : [];
  const fenceIndex = fences.findIndex(f => f.content === code);
  const fence = fences[fenceIndex];
  const generating = args.streamingSegment && Boolean(fence) && !fence.closed;
  const live = args.liveChat && Boolean(chatId) && segmentIndex != null && fenceIndex >= 0;
  const key = live ? blockKey(messageIndex, segmentIndex, fenceIndex) : undefined;
  const block: BlockData = {
    id:
      key && chatId
        ? chatBlockId(chatId, key)
        : `${args.idPrefix}-${language}-${chatId ?? "none"}-${messageIndex}-${segmentIndex ?? "x"}-${
            fenceIndex >= 0 ? fenceIndex : simpleHash(code.slice(0, 200))
          }`,
    type: renderer.type,
    content: code,
    metadata: {
      type: renderer.type,
      language,
      title: renderer.title?.(code)?.trim() || undefined,
      isGenerating: generating,
      sourceChatId: key ? chatId : undefined,
      blockKey: key,
    },
  };
  return { block, generating };
}

export function useChatMarkdownComponents({
  isDark: _isDark,
  onOpenBlock,
  idPrefix = "chat-block",
  liveChat = false,
}: {
  isDark: boolean;
  onOpenBlock?: (block: BlockData) => void;
  /** 快照块 id 前缀：同一会话在不同容器里打开时互不串 */
  idPrefix?: string;
  /** 主聊天的对话面（对话页 / 停靠栏，会话在统一会话 store 里）：块按稳定 key 实时预览 */
  liveChat?: boolean;
}) {
  return useMemo(() => {
    const Code = ({
      children,
      className,
      "data-markdown-block-code": markdownBlockCode,
      node: _node,
      ...rest
    }: {
      children?: ReactNode;
      className?: string;
      "data-markdown-block-code"?: string;
      node?: unknown;
    }) => {
      const { messageMeta } = useMarkdownContext();
      const page = usePageOptional();
      const match = /language-([\w-]+)/.exec(className || "");
      const language = match?.[1]?.toLowerCase();
      const isBlock =
        Boolean(match) ||
        shouldRenderAsBlockCode({ className, "data-markdown-block-code": markdownBlockCode });

      if (!isBlock) {
        return (
          <code {...rest} className={INLINE_CODE_CLASS}>
            {children}
          </code>
        );
      }

      const code = String(children)
        .replace(/^\r?\n/, "")
        .replace(/\r?\n$/, "");
      const renderer = blockRegistry.resolve(language, code);
      if (!renderer || !language) return <CodeBlock code={code} language={language ?? "text"} />;

      const { block, generating } = buildBlock({
        renderer,
        language,
        code,
        idPrefix,
        liveChat,
        chatId: messageMeta?.chatId,
        messageIndex: messageMeta?.messageIndex ?? 0,
        segmentIndex: messageMeta?.blockIndex,
        segmentText: messageMeta?.textContent,
        streamingSegment: Boolean(messageMeta?.isStreaming && messageMeta?.isLastTextBlock),
      });
      const open = onOpenBlock
        ? () => onOpenBlock(block)
        : page
          ? () => openBlockPreview(page.navigator, block)
          : undefined;

      const Inline = renderer.display === "inline" ? renderer.Inline : undefined;
      if (Inline) {
        return (
          <RecoverableBoundary
            resetKeys={[code]}
            fallback={() => <CodeBlock code={code} language={language} />}
          >
            <Inline block={block} generating={generating} onExpand={open} />
          </RecoverableBoundary>
        );
      }
      return <BlockCard block={block} renderer={renderer} generating={generating} onOpen={open} />;
    };

    const Link = ({
      children,
      href,
      node: _node,
      ...props
    }: {
      children?: ReactNode;
      href?: string;
      node?: unknown;
    }) => (
      <a
        {...props}
        href={href}
        data-web-link={href}
        className={MARKDOWN_LINK_CLASS}
        onClick={(event: MouseEvent<HTMLAnchorElement>) => {
          if (!href) return;
          event.preventDefault();
          openWebInDock(href).catch(() => toast.error("打开链接失败"));
        }}
      >
        {children}
      </a>
    );

    const extractText = (node: ReactNode): string => {
      if (typeof node === "string" || typeof node === "number") return String(node);
      if (Array.isArray(node)) return node.map(extractText).join("");
      if (isValidElement<{ children?: ReactNode }>(node)) return extractText(node.props.children);
      return "";
    };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any, @typescript-eslint/no-unused-vars
    const Span = ({ children, className, node: _node, ...props }: any) => {
      const page = usePageOptional();
      const { messageMeta } = useMarkdownContext();
      if (className !== "pdf-citation") {
        return (
          <span className={className} {...props}>
            {children}
          </span>
        );
      }
      const label = extractText(children).trim();
      const pageNumber = Number(props["data-page"]);
      if (!Number.isFinite(pageNumber) || pageNumber <= 0) {
        return <span className={className}>{children}</span>;
      }
      const pdfIdRaw = Number(props["data-pdf-id"]);
      const charStart = Number(props["data-char-start"]);
      const charEnd = Number(props["data-char-end"]);
      const citation: PdfCitationTarget = {
        ...(Number.isSafeInteger(pdfIdRaw) && pdfIdRaw > 0 ? { pdfId: pdfIdRaw } : {}),
        pageNumber,
        charStart: Number.isFinite(charStart) ? charStart : undefined,
        charEnd: Number.isFinite(charEnd) ? charEnd : undefined,
        previewText: props["data-preview-text"] || undefined,
        label: props["data-label"] || label,
      };
      const handleJump = async () => {
        const databaseName = getChatDatabase();
        const connection = getWindowDatabaseConnection();
        let target = citation;
        if (!target.pdfId) {
          if (!messageMeta?.chatId) {
            toast.warning("这条旧引用未记录来源 PDF，无法定位");
            return;
          }
          try {
            const commands = bindDatabaseCommands({ findDiscussedPdfIds }, connection);
            const ids = await commands.findDiscussedPdfIds(messageMeta.chatId);
            if (
              getChatDatabase() !== databaseName ||
              getWindowDatabaseConnection()?.connectionId !== connection?.connectionId
            )
              return;
            if (ids.length !== 1) {
              toast.warning("这条旧引用的来源 PDF 无法唯一确定");
              return;
            }
            target = { ...target, pdfId: ids[0] };
          } catch {
            toast.error("读取引用来源失败，请重试");
            return;
          }
        }
        const currentKey = page?.navigator.current()?.key;
        const activeCtx = getActivePageChatContext(currentKey);
        if (
          activeCtx?.kind === "pdf" &&
          activeCtx.onNavigatePdfCitation &&
          target.pdfId === activeCtx.entityId
        ) {
          if (activeCtx.onNavigatePdfCitation(target)) return;
        }
        if (target.pdfId && page?.navigator) {
          page.navigator.push("pdf-detail", {
            pdfId: target.pdfId,
            page: target.pageNumber,
            ...(target.charStart !== undefined ? { charStart: target.charStart } : {}),
            ...(target.charEnd !== undefined ? { charEnd: target.charEnd } : {}),
          });
        }
      };
      return (
        <Tooltip
          placement="top"
          delay={200}
          content={
            <span className="block max-w-[260px]">
              <span className="mb-0.5 block font-medium tabular-nums">第 {pageNumber} 页</span>
              <span className="block opacity-85">
                {citation.previewText || label || "PDF 引用"}
              </span>
            </span>
          }
        >
          <button
            type="button"
            className="rounded-tau-sm bg-accent-soft text-accent-text ease-tau-out text-tau-tiny hover:bg-selected mx-px inline-flex translate-y-[-0.2em] cursor-pointer items-center px-1.5 py-px leading-none font-medium tabular-nums transition-colors duration-[160ms]"
            aria-label={`跳转到第 ${pageNumber} 页`}
            onMouseDown={event => {
              event.preventDefault();
              event.stopPropagation();
            }}
            onClick={event => {
              event.preventDefault();
              event.stopPropagation();
              void handleJump();
            }}
          >
            {buildPdfCitationMarkerLabel(citation)}
          </button>
        </Tooltip>
      );
    };

    return { code: Code, a: Link, span: Span };
  }, [idPrefix, liveChat, onOpenBlock]);
}
