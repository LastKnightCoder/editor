import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  ArrowUp,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  Columns2,
  FolderPlus,
  Highlighter,
  History,
  Image as ImageIcon,
  KeyRound,
  List,
  NotebookPen,
  Plug,
  Plus,
  Quote,
  Search,
  Sparkles,
  Square,
  X,
} from "lucide-react";
import {
  COMPANION_METHODS,
  type NotebookBatchImportResult,
  type NotebookListResult,
} from "@tau/shared/browser-companion";
import {
  getAssistantContentBlocks,
  Role,
  type ChatSessionMessage,
  type ResponseMessage,
} from "@tau/shared/chat-core";
import type { ContentBlock, ToolCallExecutionState } from "@tau/shared/chat-renderers";
import { useChatAutoScroll } from "@tau/shared/src/hooks/useChatAutoScroll";
import {
  MessageView,
  ToolApprovalBar,
  ToolCallBlock,
  ToolCallRow,
  type MessageViewImage,
} from "@tau/chat-ui/conversation";
import { Button, cn, IconButton, Input, Popover, Select } from "@tau/ui";
import { hostSupportsMethod, isUnsupportedMethodError } from "../../shared/compat";
import { pageKeyOf, type OpenPageOption } from "../../shared/messages";
import { pageAsPrompt } from "../page/extract";
import { messageText, PAGE_TOOLS, splitQuote } from "../state/chat";
import { stripCites } from "../state/controller";
import { patchChat, showToast, useCompanion } from "../state/store";
import { useController } from "./context";
import { Markdown } from "./Markdown";
import { sessionTitle } from "./SessionNav";
import { chatTranslator, chatIssueText, relativeDay, useContentChatI18n } from "../chat.i18n";
import { useConnectionI18n } from "../i18n";

function extractUserImages(content: unknown): MessageViewImage[] {
  if (!Array.isArray(content)) return [];
  const images: MessageViewImage[] = [];
  for (const item of content) {
    if (!item || typeof item !== "object") continue;
    const part = item as {
      type?: unknown;
      image_url?: { url?: unknown };
      data?: unknown;
      mimeType?: unknown;
      image?: unknown;
    };
    if (part.type === "image_url" && typeof part.image_url?.url === "string") {
      images.push({ url: part.image_url.url });
    } else if (part.type === "image" && typeof part.image === "string") {
      images.push({ url: part.image });
    } else if (
      part.type === "image" &&
      typeof part.data === "string" &&
      typeof part.mimeType === "string"
    ) {
      images.push({ url: `data:${part.mimeType};base64,${part.data}` });
    }
  }
  return images;
}

const MAX_COMPARE_PAGES = 3;
const NEW_NOTEBOOK_VALUE = "__new__";

const SUGGESTIONS = [
  { id: "summary", icon: BookOpen, request: "总结本页" },
  { id: "points", icon: List, request: "列出要点" },
  { id: "questions", icon: Search, request: "这篇的论证有哪些可以追问的地方" },
] as const;

export function ChatTab() {
  const status = useCompanion(state => state.status);
  if (status.state !== "ready") return <ConnectionCard />;
  return <Conversation />;
}

function Conversation() {
  const context = useContentChatI18n();
  const { t } = context;
  const controller = useController();
  const chat = useCompanion(state => state.chat);
  const canUseTools = useCompanion(state => state.status.scopes?.includes("tools") ?? false);
  const { containerRef, enableAutoScroll, scrollToBottom } = useChatAutoScroll<HTMLDivElement>({});

  useLayoutEffect(() => {
    enableAutoScroll();
  }, [chat.sessionId, enableAutoScroll]);

  useLayoutEffect(() => {
    scrollToBottom();
  }, [chat.sessionId, chat.messages, scrollToBottom]);

  const send = (text: string) => void controller.chat.ask(text, { quote: chat.quote });
  const recent = useMemo(
    () =>
      [...chat.sessions]
        .filter(item => item.id !== chat.sessionId)
        .sort((a, b) => b.updateTime - a.updateTime)
        .slice(0, 2),
    [chat.sessions, chat.sessionId]
  );

  return (
    <>
      <div ref={containerRef} className="min-h-0 flex-1 overflow-y-auto px-4 pt-2 pb-3">
        {chat.messages.length === 0 ? (
          <div className="px-0.5 pt-5 pb-2">
            <h3 className="text-ink-1 mb-1 text-[18px] font-semibold tracking-[-0.015em]">
              {t("empty.title")}
            </h3>
            <p className="text-tau-meta text-ink-3 mb-4">{t("empty.hint")}</p>
            {recent.length > 0 && (
              <div className="mb-2">
                <p className="text-tau-micro text-ink-3 px-2.5 pb-1">{t("recent")}</p>
                {recent.map(item => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => void controller.chat.switchSession(item.id)}
                    className="text-ink-2 hover:bg-hover rounded-tau-sm flex w-full items-center gap-2 px-2.5 py-[7px] text-left"
                  >
                    <History size={13} strokeWidth={1.8} className="text-ink-3 flex-none" />
                    <span className="min-w-0 flex-1 truncate">{sessionTitle(item)}</span>
                    <span className="text-tau-micro text-ink-3 flex-none tabular-nums">
                      {t("history.detail", {
                        time: relativeDay(item.updateTime, context),
                        count: item.messageCount,
                      })}
                    </span>
                  </button>
                ))}
              </div>
            )}
            {SUGGESTIONS.map(({ id, icon: Icon, request }) => (
              <Suggestion key={id} icon={Icon} onClick={() => send(request)}>
                {t(`suggest.${id}`)}
              </Suggestion>
            ))}
            <Suggestion
              icon={Sparkles}
              onClick={() =>
                canUseTools
                  ? send("这页的内容和我在 Tau 里的笔记有什么关联？")
                  : showToast(chatTranslator.t("toast.toolsDisabled"))
              }
            >
              {t("suggest.related")}
            </Suggestion>
          </div>
        ) : (
          chat.messages.map((message, index) => (
            <ConversationMessage
              key={message.clientId ?? index}
              message={message}
              index={index}
              streaming={Boolean(chat.runId) && index === chat.messages.length - 1}
            />
          ))
        )}
        {chat.error && (
          <p className="text-tau-meta text-danger mt-2">{chatIssueText(chat.error)}</p>
        )}
      </div>
      <Composer onSend={send} />
    </>
  );
}

const PAGE_TOOL_NAMES = new Set((PAGE_TOOLS ?? []).map(tool => tool.function.name));

/**
 * 一条消息：与桌面对话同一个 MessageView——用户气泡、助手正文、思考与工具行按内容块原序排列，
 * 审批条与提问卡也是桌面同一套。桌面专用的工具卡片在这里退回通用工具行，旁边给「在 Tau 中查看」。
 */
const ConversationMessage = memo(function ConversationMessage({
  message,
  index,
  streaming,
}: {
  message: ChatSessionMessage;
  index: number;
  streaming: boolean;
}) {
  const { t } = useContentChatI18n();
  const controller = useController();
  const isDark = useCompanion(state => state.status.appearance?.mode === "dark");
  const isUser = message.role === Role.User;
  const { quote, body } = isUser
    ? splitQuote(messageText(message.content))
    : { quote: null, body: "" };
  const userImages = useMemo(
    () => (isUser ? extractUserImages(message.content) : []),
    [isUser, message.content]
  );
  const blocks = useMemo(
    () => (isUser ? [] : (getAssistantContentBlocks(message as ResponseMessage) as ContentBlock[])),
    [isUser, message]
  );
  const renderDefaultItem = useCallback(
    ({ execution }: { execution: ToolCallExecutionState }) => (
      <div className="group/tool flex min-w-0 items-center gap-1">
        <div className="min-w-0 flex-1">
          <ToolCallRow execution={execution} />
        </div>
        {!PAGE_TOOL_NAMES.has(execution.toolName) && execution.status === "success" && (
          <button
            type="button"
            onClick={() =>
              void controller.chat
                .openInTau()
                .catch(() => showToast(chatTranslator.t("toast.offline")))
            }
            className="text-tau-sm text-ink-3 hover:text-accent-text inline-flex flex-none items-center gap-0.5 opacity-0 transition-opacity group-hover/tool:opacity-100"
          >
            {t("viewTau")}
            <ArrowUpRight size={12} strokeWidth={1.8} />
          </button>
        )}
      </div>
    ),
    [controller, t]
  );

  return (
    <div className="my-3.5">
      {quote && (
        <div className="flex justify-end">
          <div className="border-accent text-tau-meta text-ink-2 mb-1.5 line-clamp-3 max-w-[85%] border-l-2 pl-2.5">
            {quote}
          </div>
        </div>
      )}
      <MessageView
        role={isUser ? "user" : "assistant"}
        messageIndex={index}
        userText={body}
        images={userImages}
        assistantBlocks={blocks}
        renderExtraActions={
          isUser || streaming
            ? undefined
            : text => (
                <IconButton
                  aria-label={t("saveNote")}
                  title={t("saveNote")}
                  className="size-[26px] [&_svg]:size-3.5"
                  onClick={() => {
                    void controller.appendToNote(stripCites(text));
                  }}
                >
                  <NotebookPen strokeWidth={1.75} />
                </IconButton>
              )
        }
        renderMarkdown={({ content }) => <Markdown text={content} />}
        renderImage={(image, imageIndex, className) => (
          <img key={imageIndex} src={image.url} alt={image.alt ?? ""} className={className} />
        )}
        renderToolCall={execution => (
          <ToolCallBlock
            execution={execution}
            isDark={isDark}
            renderApproval={item => <ToolApprovalBar execution={item} />}
            renderDefaultItem={renderDefaultItem}
          />
        )}
      />
      {streaming && !isUser && blocks.length === 0 && (
        <span className="bg-accent inline-block h-3.5 w-[7px] animate-pulse rounded-[1px] align-[-2px]" />
      )}
    </div>
  );
});

function Suggestion({
  icon: Icon,
  onClick,
  children,
}: {
  icon: typeof X;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="group/sug text-ink-1 hover:bg-hover rounded-tau-sm flex w-full items-center gap-2.5 px-2.5 py-2 text-left transition-colors"
    >
      <Icon size={15} strokeWidth={1.8} className="text-ink-3 flex-none" />
      <span className="min-w-0 flex-1">{children}</span>
      <ArrowRight
        size={13}
        strokeWidth={1.8}
        className="text-ink-3 flex-none opacity-0 transition-opacity group-hover/sug:opacity-100"
      />
    </button>
  );
}

function Composer({ onSend }: { onSend: (text: string) => void }) {
  const { t } = useContentChatI18n();
  const controller = useController();
  const chat = useCompanion(state => state.chat);
  const pageUrl = useCompanion(state => state.pageUrl);
  const length = controller.chat.content().length;
  const [value, setValue] = useState("");
  const [modelMenu, setModelMenu] = useState(false);
  const [compareMenu, setCompareMenu] = useState(false);
  const [openPages, setOpenPages] = useState<OpenPageOption[]>([]);
  const [loadingOpenPages, setLoadingOpenPages] = useState(false);
  const [notebookMenu, setNotebookMenu] = useState(false);
  const [notebooks, setNotebooks] = useState<NotebookListResult | null>(null);
  const [selectedNotebook, setSelectedNotebook] = useState<string | null>(null);
  const [newNotebookTitle, setNewNotebookTitle] = useState("");
  const [importingNotebook, setImportingNotebook] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const compareAnchor = useRef<HTMLButtonElement>(null);
  const notebookAnchor = useRef<HTMLButtonElement>(null);
  const compareRequest = useRef(0);
  const notebookRequest = useRef(0);
  const importRequest = useRef(0);

  useEffect(() => {
    compareRequest.current += 1;
    notebookRequest.current += 1;
    importRequest.current += 1;
    setCompareMenu(false);
    setNotebookMenu(false);
    setModelMenu(false);
    setOpenPages([]);
    setNotebooks(null);
    setLoadingOpenPages(false);
    setImportingNotebook(false);
    setSelectedNotebook(null);
    setNewNotebookTitle("");
    return () => {
      compareRequest.current += 1;
      notebookRequest.current += 1;
      importRequest.current += 1;
    };
  }, [pageUrl, chat.sessionId]);

  useEffect(() => {
    inputRef.current?.focus();
  }, [chat.quote, chat.attachedImage]);

  const submit = () => {
    if (chat.runId) return;
    const text = value.trim() || (chat.attachedImage ? t("image.defaultPrompt") : "");
    if (!text) return;
    setValue("");
    onSend(text);
  };

  const openComparePicker = () => {
    const request = ++compareRequest.current;
    const next = !compareMenu;
    setCompareMenu(next);
    setModelMenu(false);
    setNotebookMenu(false);
    if (!next) return;
    setLoadingOpenPages(true);
    void controller
      .listOpenPages()
      .then(list => {
        if (request === compareRequest.current) setOpenPages(list);
      })
      .catch(() => {
        if (request === compareRequest.current) setOpenPages([]);
      })
      .finally(() => {
        if (request === compareRequest.current) setLoadingOpenPages(false);
      });
  };

  const toggleComparePage = (page: OpenPageOption) => {
    patchChat(current => {
      const exists = current.comparePages.some(item => item.url === page.url);
      if (exists) {
        return { comparePages: current.comparePages.filter(item => item.url !== page.url) };
      }
      if (current.comparePages.length >= MAX_COMPARE_PAGES) {
        showToast(t("compare.limit", { max: MAX_COMPARE_PAGES }));
        return {};
      }
      return { comparePages: [...current.comparePages, page] };
    });
  };

  const openNotebookPicker = () => {
    const request = ++notebookRequest.current;
    const next = !notebookMenu;
    setNotebookMenu(next);
    setCompareMenu(false);
    setModelMenu(false);
    if (!next) return;
    setNotebooks(null);
    setSelectedNotebook(null);
    void controller
      .callRpc<NotebookListResult>(COMPANION_METHODS.notebookList, {})
      .then(result => {
        if (request !== notebookRequest.current) return;
        setNotebooks(result);
        setSelectedNotebook(
          current =>
            current ??
            (result.notebooks.length > 0 ? String(result.notebooks[0].id) : NEW_NOTEBOOK_VALUE)
        );
      })
      .catch(error => {
        if (request !== notebookRequest.current) return;
        if (isUnsupportedMethodError(error)) {
          setNotebookMenu(false);
          showToast(t("compare.notebookUnsupported"));
          return;
        }
        showToast(
          error instanceof Error && error.message ? error.message : t("compare.notebookFail")
        );
      });
  };

  const handleBatchNotebook = async () => {
    if (importingNotebook || !notebooks || !selectedNotebook) return;
    const request = ++importRequest.current;
    const contextVersion = controller.chat.contextVersion;
    const isCurrent = () =>
      request === importRequest.current && contextVersion === controller.chat.contextVersion;
    const currentUrl = pageKeyOf(pageUrl || location.href);
    const currentTitle = document.title || location.hostname;
    const isNew = selectedNotebook === NEW_NOTEBOOK_VALUE;
    const title = newNotebookTitle.trim();
    if (isNew && !title) {
      showToast(t("compare.notebookTitleRequired"));
      return;
    }
    setImportingNotebook(true);
    try {
      const currentMarkdown = pageAsPrompt(controller.chat.content(), 24_000);
      const extraPages = await Promise.all(
        chat.comparePages.map(async page => {
          const excerpt = await controller.readPageExcerpt(page.url, 24_000).catch(() => null);
          return {
            url: page.url,
            title: excerpt?.title || page.title,
            markdown: excerpt?.text || undefined,
          };
        })
      );
      if (!isCurrent()) return;
      const result = await controller.callRpc<NotebookBatchImportResult>(
        COMPANION_METHODS.notebookBatchImport,
        {
          connectionId: notebooks.connectionId,
          ...(isNew ? { newNotebookTitle: title } : { notebookId: Number(selectedNotebook) }),
          pages: [
            {
              url: currentUrl,
              title: currentTitle,
              markdown: currentMarkdown,
            },
            ...extraPages,
          ],
          openInTau: true,
        }
      );
      if (!isCurrent()) return;
      setNotebookMenu(false);
      setNewNotebookTitle("");
      showToast(t("compare.notebookDone", { count: result.importedCount, title: result.title }));
    } catch (error) {
      if (!isCurrent()) return;
      showToast(
        isUnsupportedMethodError(error)
          ? t("compare.notebookUnsupported")
          : error instanceof Error && error.message
            ? error.message
            : t("compare.notebookFail")
      );
    } finally {
      if (isCurrent()) setImportingNotebook(false);
    }
  };

  const hasAttachments = Boolean(chat.attachedImage || chat.quote || chat.comparePages.length > 0);

  return (
    <div className="px-3 pt-1.5 pb-3">
      <div className="relative mb-2 flex flex-wrap items-center gap-1.5">
        <ContextChip
          active={chat.usePage}
          icon={BookOpen}
          title={t("context.pageHint")}
          onClick={() => patchChat(current => ({ usePage: !current.usePage }))}
        >
          {t("context.page", {
            length: length >= 1000 ? `${(length / 1000).toFixed(1)}k` : length,
          })}
        </ContextChip>
        <ContextChip
          active={chat.useAnnotations}
          icon={Highlighter}
          title={t("context.annotationsHint")}
          onClick={() => patchChat(current => ({ useAnnotations: !current.useAnnotations }))}
        >
          {t("context.annotations")}
        </ContextChip>
        <ContextChip
          active={chat.comparePages.length > 0 || compareMenu}
          ref={compareAnchor}
          icon={Plus}
          title={t("compare.hint")}
          onClick={openComparePicker}
        >
          {chat.comparePages.length > 0
            ? t("compare.count", { count: chat.comparePages.length })
            : t("compare.add")}
        </ContextChip>
        {compareMenu && (
          <Popover
            anchor={compareAnchor.current}
            open={compareMenu}
            onOpenChange={open => {
              setCompareMenu(open);
              if (!open) compareRequest.current += 1;
            }}
            placement="top"
            arrow={false}
            className="w-[290px] p-2"
          >
            <Popover.Header>
              {t("compare.title")}
              <span className="text-tau-micro text-ink-3">
                {chat.comparePages.length}/{MAX_COMPARE_PAGES}
              </span>
            </Popover.Header>
            {loadingOpenPages ? (
              <p className="text-tau-sm text-ink-3 px-1 py-3 text-center">{t("compare.loading")}</p>
            ) : openPages.length === 0 ? (
              <p className="text-tau-sm text-ink-3 px-1 py-3 text-center">{t("compare.empty")}</p>
            ) : (
              <div className="max-h-[210px] space-y-1 overflow-y-auto">
                {openPages.map(page => {
                  const picked = chat.comparePages.some(item => item.url === page.url);
                  return (
                    <button
                      key={page.url}
                      type="button"
                      onClick={() => toggleComparePage(page)}
                      className={cn(
                        "rounded-tau-sm flex w-full items-start gap-2 border px-2 py-1.5 text-left transition-colors",
                        picked
                          ? "border-accent/35 bg-accent-soft/75 text-ink-1"
                          : "border-transparent hover:bg-hover text-ink-1"
                      )}
                    >
                      <span
                        className={cn(
                          "mt-0.5 grid size-4 flex-none place-items-center rounded-[4px] border",
                          picked
                            ? "border-accent bg-accent text-ink-inverse"
                            : "border-line-1 bg-surface"
                        )}
                      >
                        {picked && <Check size={11} strokeWidth={2.4} />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="text-tau-sm block truncate font-medium">{page.title}</span>
                        <span className="text-tau-micro text-ink-3 block truncate">
                          {page.host}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </Popover>
        )}
        {notebookMenu && (
          <Popover
            anchor={notebookAnchor.current}
            open={notebookMenu}
            onOpenChange={open => {
              setNotebookMenu(open);
              if (!open) notebookRequest.current += 1;
            }}
            placement="top"
            arrow={false}
            className="w-[276px] space-y-2 p-3"
          >
            <Popover.Header>
              {t("compare.notebookHeading", { count: chat.comparePages.length + 1 })}
            </Popover.Header>
            <Select
              aria-label={t("compare.notebookSelect")}
              size="sm"
              value={selectedNotebook}
              onValueChange={setSelectedNotebook}
              options={[
                ...(notebooks?.notebooks ?? []).map(item => ({
                  value: String(item.id),
                  label: item.title,
                })),
                { value: NEW_NOTEBOOK_VALUE, label: t("compare.notebookNew") },
              ]}
            />
            {selectedNotebook === NEW_NOTEBOOK_VALUE && (
              <Input
                size="sm"
                placeholder={t("compare.notebookPlaceholder")}
                value={newNotebookTitle}
                onChange={event => setNewNotebookTitle(event.target.value)}
              />
            )}
            <Button
              variant="primary"
              size="sm"
              className="w-full"
              disabled={importingNotebook || !notebooks || !selectedNotebook}
              onClick={() => void handleBatchNotebook()}
            >
              {importingNotebook ? t("compare.notebookSaving") : t("compare.notebookConfirm")}
            </Button>
          </Popover>
        )}
      </div>
      <div className="bg-surface border-line-1 focus-within:border-accent rounded-tau-md flex flex-col border transition-[border-color,box-shadow] focus-within:shadow-[var(--tau-focus-ring)]">
        {hasAttachments && (
          <div className="border-line-2 space-y-1.5 border-b px-2.5 pt-2 pb-1.5">
            {chat.attachedImage && (
              <div className="bg-page rounded-tau-sm flex items-center gap-2 p-1.5">
                <img
                  src={chat.attachedImage.dataUrl}
                  alt={chat.attachedImage.alt}
                  className="border-line-1 size-8 flex-none rounded border object-cover"
                />
                <div className="min-w-0 flex-1">
                  <div className="text-tau-sm text-ink-1 flex items-center gap-1 font-medium">
                    <ImageIcon size={12} strokeWidth={1.8} className="text-accent-text flex-none" />
                    <span className="truncate">{chat.attachedImage.alt || t("context.image")}</span>
                  </div>
                  <div className="text-tau-micro text-ink-3">
                    {Math.max(1, Math.round(chat.attachedImage.bytes / 1024))} KB
                  </div>
                </div>
                <button
                  type="button"
                  aria-label={t("context.removeImage")}
                  onClick={() => patchChat({ attachedImage: null })}
                  className="text-ink-3 hover:bg-hover hover:text-ink-1 grid size-6 flex-none place-items-center rounded"
                >
                  <X size={13} strokeWidth={2} />
                </button>
              </div>
            )}
            {chat.quote && (
              <div className="bg-page rounded-tau-sm text-tau-sm flex items-start gap-2 px-2.5 py-1.5">
                <Quote size={12} strokeWidth={1.9} className="text-accent-text mt-0.5 flex-none" />
                <span className="text-ink-2 min-w-0 flex-1 truncate">{chat.quote.text}</span>
                <button
                  type="button"
                  aria-label={t("context.removeQuote")}
                  onClick={() => patchChat({ quote: null })}
                  className="text-ink-3 hover:text-ink-1 grid size-4 flex-none place-items-center rounded"
                >
                  <X size={11} strokeWidth={2.2} />
                </button>
              </div>
            )}
            {chat.comparePages.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                {chat.comparePages.map(page => (
                  <span
                    key={page.url}
                    title={page.title}
                    className="bg-accent-soft text-accent-text text-tau-micro inline-flex h-[22px] max-w-[152px] items-center gap-1 rounded-full pr-1 pl-2"
                  >
                    <Columns2 size={11.5} strokeWidth={1.8} className="flex-none" />
                    <span className="truncate">{page.title}</span>
                    <button
                      type="button"
                      aria-label={t("compare.remove")}
                      onClick={() => toggleComparePage(page)}
                      className="hover:bg-press grid size-3.5 flex-none place-items-center rounded-full"
                    >
                      <X size={10.5} strokeWidth={2.2} />
                    </button>
                  </span>
                ))}
                {hostSupportsMethod(
                  useCompanion.getState().status,
                  COMPANION_METHODS.notebookBatchImport
                ) && (
                  <button
                    type="button"
                    ref={notebookAnchor}
                    onClick={openNotebookPicker}
                    className="text-tau-micro text-accent-text hover:bg-accent-soft/70 ml-auto inline-flex h-[22px] items-center gap-1 rounded-full px-1.5 font-medium"
                  >
                    <FolderPlus size={12} strokeWidth={1.9} />
                    <span>{t("compare.toNotebook")}</span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}
        <textarea
          ref={inputRef}
          rows={2}
          value={value}
          placeholder={t("composer.placeholder")}
          onChange={event => setValue(event.target.value)}
          onKeyDown={event => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              submit();
            }
          }}
          className="text-ink-1 placeholder:text-ink-3 block max-h-40 min-h-[46px] w-full resize-none bg-transparent px-3 pt-2.5 pb-1 leading-relaxed outline-none"
        />
        <div className="relative flex items-center justify-between gap-2 px-2 pt-0.5 pb-2">
          {chat.model ? (
            <button
              type="button"
              onClick={() => {
                setModelMenu(open => !open);
                setCompareMenu(false);
                setNotebookMenu(false);
              }}
              className={cn(
                "text-ink-2 hover:bg-hover hover:text-ink-1 text-tau-sm rounded-tau-sm inline-flex h-7 max-w-[235px] items-center gap-1 px-2 transition-colors",
                modelMenu && "bg-hover text-ink-1"
              )}
            >
              <span className="truncate">{chat.model.label}</span>
              <ChevronDown size={13} strokeWidth={1.8} className="flex-none opacity-75" />
            </button>
          ) : (
            <span />
          )}
          {modelMenu && (
            <div
              role="menu"
              className="bg-surface shadow-float rounded-tau-md absolute bottom-10 left-2 z-20 max-h-[240px] min-w-[216px] overflow-y-auto p-1"
            >
              {chat.models.map(model => {
                const current =
                  chat.model?.providerId === model.providerId &&
                  chat.model.modelId === model.modelId;
                return (
                  <button
                    key={`${model.providerId}/${model.modelId}`}
                    type="button"
                    role="menuitemradio"
                    aria-checked={current}
                    onClick={() => {
                      patchChat({ model });
                      setModelMenu(false);
                    }}
                    className="text-ink-1 hover:bg-hover rounded-tau-sm flex h-[30px] w-full items-center gap-2 px-2 text-left"
                  >
                    <span className="text-accent-text grid w-4 place-items-center">
                      {current && <Check size={14} strokeWidth={2} />}
                    </span>
                    <span className="flex-1 truncate">{model.label}</span>
                    {model.isDefault && (
                      <span className="text-tau-sm text-ink-3">{t("model.default")}</span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
          {chat.runId ? (
            <button
              type="button"
              aria-label={t("stop")}
              onClick={() => void controller.chat.abort()}
              className="bg-ink-1 text-surface grid size-7 flex-none place-items-center rounded-[8px] hover:opacity-90"
            >
              <Square size={11} strokeWidth={0} fill="currentColor" />
            </button>
          ) : (
            <button
              type="button"
              aria-label={t("send")}
              disabled={!value.trim() && !chat.attachedImage}
              onClick={submit}
              className="bg-accent text-ink-inverse hover:bg-accent-hover disabled:bg-hover disabled:text-ink-3 grid size-7 flex-none place-items-center rounded-[8px] transition-colors"
            >
              <ArrowUp size={15} strokeWidth={2.2} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function ContextChip({
  ref,
  active,
  icon: Icon,
  title,
  onClick,
  children,
}: {
  ref?: React.Ref<HTMLButtonElement>;
  active: boolean;
  icon: typeof X;
  title: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      ref={ref}
      type="button"
      title={title}
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "text-tau-sm inline-flex h-[25px] items-center gap-[5px] rounded-full border px-2.5 whitespace-nowrap transition-colors",
        active
          ? "border-accent/25 bg-accent-soft text-accent-text"
          : "border-line-1 text-ink-2 hover:bg-hover hover:text-ink-1"
      )}
    >
      <Icon size={13} strokeWidth={1.8} />
      {children}
    </button>
  );
}

/** 没连上 Tau 时的说明卡：未找到 / 等待授权（校验码）/ 被拒绝 / 被撤销 */
function ConnectionCard() {
  const { t } = useConnectionI18n();
  const controller = useController();
  const status = useCompanion(state => state.status);
  const [help, setHelp] = useState(false);

  if (status.state === "pairing")
    return (
      <StateCard icon={KeyRound} tone="warn" title={t("pair.title")}>
        <p>{t("pair.hint")}</p>
        <div
          className="my-1 flex justify-center gap-1.5"
          aria-label={t("pair.code", { code: status.code ?? "" })}
        >
          {(status.code ?? "").split("").map((digit, index) => (
            <span
              key={index}
              className="border-line-1 text-ink-1 grid h-[46px] w-[38px] place-items-center rounded-[10px] border font-mono text-[22px] font-semibold"
            >
              {digit}
            </span>
          ))}
        </div>
        <span className="text-tau-meta text-ink-3 mt-3 inline-flex items-center gap-2">
          <span className="border-line-1 border-t-accent size-[13px] animate-spin rounded-full border-[1.5px]" />
          {t("pair.waiting")}
        </span>
        <div className="text-tau-sm text-ink-3 mt-3.5">
          <button
            type="button"
            className="text-accent-text"
            onClick={() => setHelp(value => !value)}
          >
            {t("pair.help")}
          </button>
          {help && (
            <ol className="text-ink-2 mx-auto mt-2 max-w-[260px] list-decimal pl-[18px] text-left">
              <li>{t("pair.running")}</li>
              <li>{t("pair.accept")}</li>
              <li>{t("pair.cooldown")}</li>
            </ol>
          )}
        </div>
      </StateCard>
    );

  if (status.state === "connecting")
    return (
      <StateCard icon={Plug} title={t("connect.title")}>
        <p>{t("connect.soon")}</p>
      </StateCard>
    );

  if (status.state === "launching")
    return (
      <StateCard icon={Plug} title={t("launch.title")}>
        <p>{t("launch.hint")}</p>
        <span className="text-tau-sm text-ink-3 inline-flex items-center gap-2" role="status">
          <span className="border-line-1 border-t-accent size-[13px] animate-spin rounded-full border-[1.5px]" />
          {t("launch.confirm")}
        </span>
      </StateCard>
    );

  if (status.state === "offline" || status.state === "unpaired")
    return (
      <StateCard
        icon={Plug}
        title={status.launchTimedOut ? t("offline.timeout") : t("offline.title")}
      >
        {status.launchTimedOut && <p>{t("offline.hint")}</p>}
        <Button
          variant="primary"
          icon={ArrowUpRight}
          className="mx-auto mt-1"
          onClick={() => controller.openTau()}
        >
          {status.launchTimedOut ? t("offline.reopen") : t("offline.open")}
        </Button>
        <Button variant="ghost" size="sm" onClick={() => controller.retryConnect()}>
          {t("offline.check")}
        </Button>
      </StateCard>
    );

  const kind =
    status.state === "denied" ||
    status.state === "revoked" ||
    status.state === "closed" ||
    status.state === "throttled"
      ? status.state
      : "missing";
  const variant = {
    title: t(`${kind}.title`),
    body: t(`${kind}.body`),
    action: t(`${kind}.action`),
    tone: kind === "denied" ? ("danger" as const) : undefined,
  };
  return (
    <StateCard icon={Plug} tone={variant.tone} title={variant.title}>
      <p>{variant.body}</p>
      <Button variant="primary" className="mx-auto mt-1" onClick={() => controller.retryConnect()}>
        {variant.action}
      </Button>
    </StateCard>
  );
}

function StateCard({
  icon: Icon,
  tone,
  title,
  children,
}: {
  icon: typeof X;
  tone?: "warn" | "danger";
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="m-auto flex flex-col items-center px-7 py-6 text-center">
      <span
        className={cn(
          "mb-3.5 grid size-11 place-items-center rounded-full",
          tone === "warn"
            ? "bg-warn-soft text-warn"
            : tone === "danger"
              ? "bg-danger-soft text-danger"
              : "bg-hover text-ink-3"
        )}
      >
        <Icon size={18} strokeWidth={1.8} />
      </span>
      <h3 className="text-tau-title text-ink-1 mb-1.5 font-semibold">{title}</h3>
      <div className="text-tau-meta text-ink-2 flex max-w-[280px] flex-col items-center gap-3">
        {children}
      </div>
    </div>
  );
}
