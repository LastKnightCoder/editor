import { useReadingI18n } from "./reading.i18n";
import { memo, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Check,
  ChevronDown,
  Library,
  MoreHorizontal,
  Pencil,
  Pin,
  Search,
  Trash2,
} from "lucide-react";
import { useMemoizedFn } from "ahooks";
import { ConfirmDialog, IconButton, Menu, Popover, cn, toast } from "@tau/ui";

import { EditText } from "@tau/ui";
import { FadeScroll } from "@tau/ui";
import type { EditTextHandle } from "@tau/ui";
import type { ChatMessage } from "@/types";
import type { ChatSessionRow } from "@/types/chat-session";
import { isDraftChat } from "@/stores/useChatSessionStore";

interface ChatDropdownSelectorProps {
  /** 对话列表（会话目录行，含归档） */
  chats: ChatSessionRow[];
  /** 当前对话；草稿（还没发过消息）没有重命名/删除 */
  currentChat: ChatMessage;
  onChatSelect: (chatId: string) => void;
  onTitleChange: (title: string) => void;
  onChatDelete?: (chatId: string) => void;
  disabled?: boolean;
  titleRef?: React.RefObject<EditTextHandle | null>;
  /** 列表末行「全部会话…」（有全量管理入口的宿主才传） */
  onOpenLibrary?: () => void;
  /** 与当前打开文档关联的会话 ID：置顶分组成「与当前文档相关」 */
  relatedChatIds?: readonly string[];
  relatedGroupLabel?: string;
  otherGroupLabel?: string;
  /** 外部受控展开（如续接提示条点「全部 ▾」） */
  listOpen?: boolean;
  onListOpenChange?: (open: boolean) => void;
  /** 标题行 ⋯ 菜单中的附加操作项（无工作目录栏的宿主用于承接终端开关） */
  extraMenuItems?: ReactNode;
}

/**
 * 对话标题行（停靠栏 / 项目 / PDF / 视频笔记对话共用）：
 * 标题 ▾ = 会话切换 Popover（搜索 + 置顶在前的会话列表；新建对话走输入框 ＋）；
 * ⋯ = 重命名 / 删除（删除走 ConfirmDialog）。
 * 分支在对话内部的会话树上，在用户消息的 ‹ i/n › 切换，不在这里。
 */
const ChatDropdownSelector = memo(
  ({
    chats,
    currentChat,
    onChatSelect,
    onTitleChange,
    onChatDelete,
    disabled,
    titleRef,
    onOpenLibrary,
    relatedChatIds,
    relatedGroupLabel,
    otherGroupLabel,
    listOpen: controlledListOpen,
    onListOpenChange,
    extraMenuItems,
  }: ChatDropdownSelectorProps) => {
    const { t } = useReadingI18n();
    const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
    const listOpen = controlledListOpen ?? uncontrolledOpen;
    const setListOpen = (next: boolean) => {
      setUncontrolledOpen(next);
      onListOpenChange?.(next);
    };
    const [query, setQuery] = useState("");
    const [renaming, setRenaming] = useState(false);
    const draftTitle = useRef("");
    const [pendingDelete, setPendingDelete] = useState<string | null>(null);
    const hasChat = !isDraftChat(currentChat);

    // 会话列表：未归档对话，置顶（orderNum）在前，其余按更新时间
    const rows = useMemo(() => {
      const q = query.trim().toLowerCase();
      const roots = chats.filter(c => !c.archived);
      const pinned = roots
        .filter(c => c.orderNum != null)
        .sort((a, b) => (a.orderNum ?? 0) - (b.orderNum ?? 0));
      const rest = roots
        .filter(c => c.orderNum == null)
        .sort((a, b) => b.updateTime - a.updateTime);
      return [...pinned, ...rest]
        .filter(c => !q || (c.title || "").toLowerCase().includes(q))
        .map(chat => ({ chat, pinned: chat.orderNum != null }));
    }, [chats, query]);

    const relatedIdSet = useMemo(
      () => (relatedChatIds && relatedChatIds.length > 0 ? new Set(relatedChatIds) : null),
      [relatedChatIds]
    );
    const { relatedRows, otherRows } = useMemo(() => {
      if (!relatedIdSet) return { relatedRows: [] as typeof rows, otherRows: rows };
      const related: typeof rows = [];
      const other: typeof rows = [];
      for (const item of rows) {
        if (relatedIdSet.has(item.chat.id)) related.push(item);
        else other.push(item);
      }
      return { relatedRows: related, otherRows: other };
    }, [rows, relatedIdSet]);

    const renderRow = ({ chat, pinned }: (typeof rows)[number]) => {
      const active = chat.id === currentChat.id;
      return (
        <button
          type="button"
          key={chat.id}
          onClick={() => select(chat.id)}
          className={cn(
            "text-tau-meta flex h-8 w-full items-center gap-2 rounded-[7px] px-2.5 text-left",
            active
              ? "bg-selected text-ink-1 font-medium"
              : "text-ink-2 hover:bg-hover hover:text-ink-1"
          )}
        >
          <span className="min-w-0 flex-1 truncate">{chat.title || t("chat.new")}</span>
          {pinned ? <Pin size={12} strokeWidth={1.75} className="text-ink-3 shrink-0" /> : null}
          {active && <Check size={13} strokeWidth={2} className="text-accent-text shrink-0" />}
        </button>
      );
    };

    const select = (chatId: string) => {
      setListOpen(false);
      setQuery("");
      if (chatId !== currentChat.id) onChatSelect(chatId);
    };

    const askDelete = useMemoizedFn(() => {
      if (!onChatDelete || !hasChat) return;
      setPendingDelete(currentChat.id);
    });

    const title = hasChat ? currentChat.title || t("chat.new") : t("chat.new");

    return (
      <div className="flex w-full min-w-0 items-center gap-0.5">
        {renaming && hasChat ? (
          <div className="text-tau-body text-ink-1 min-w-0 flex-1 px-1.5 font-semibold">
            <EditText
              key={currentChat.id}
              ref={titleRef}
              defaultValue={currentChat.title}
              value={currentChat.title}
              // 逐字变化只记草稿，失焦 / 回车才落库（legacy 每个字都写一次库）
              onChange={value => {
                draftTitle.current = value;
              }}
              onBlur={() => {
                const next = draftTitle.current.trim();
                if (next && next !== currentChat.title) onTitleChange(next);
                setRenaming(false);
              }}
              contentEditable={!disabled}
              defaultFocus
            />
          </div>
        ) : (
          <Popover
            open={listOpen}
            onOpenChange={open => {
              setListOpen(open);
              if (!open) setQuery("");
            }}
            placement="bottom-start"
            arrow={false}
            className="w-[310px] p-1.5"
            trigger={
              <button
                type="button"
                disabled={disabled}
                title={t("chat.switch")}
                className="hover:bg-hover aria-expanded:bg-hover text-tau-body text-ink-1 ease-tau-out -ml-1 flex max-w-full min-w-0 items-center gap-1 rounded-[8px] px-1.5 py-1 font-semibold transition-colors duration-[160ms]"
              >
                <span className="min-w-0 truncate">{title}</span>
                <ChevronDown size={14} strokeWidth={1.75} className="text-ink-3 shrink-0" />
              </button>
            }
          >
            <div className="border-line-1 bg-surface mr-2.5 mb-1 flex h-8 items-center gap-2 rounded-[8px] border px-2.5">
              <Search size={13} strokeWidth={1.75} className="text-ink-3 shrink-0" />
              <input
                autoFocus
                value={query}
                onChange={event => setQuery(event.target.value)}
                placeholder={t("chat.search")}
                className="text-tau-meta text-ink-1 placeholder:text-ink-3 min-w-0 flex-1 bg-transparent outline-none"
              />
            </div>
            <FadeScroll className="-mr-1.5 max-h-[320px] pr-1.5">
              {rows.length === 0 ? (
                <p className="text-tau-sm text-ink-3 px-2.5 py-3">{t("chat.empty")}</p>
              ) : relatedRows.length > 0 ? (
                <>
                  <div className="text-tau-tiny text-ink-3 px-2.5 pt-1 pb-1 font-medium">
                    {relatedGroupLabel || "与当前文档相关"} ({relatedRows.length})
                  </div>
                  {relatedRows.map(renderRow)}
                  {otherRows.length > 0 && (
                    <>
                      <div className="bg-line-2 my-1.5 h-px" />
                      <div className="text-tau-tiny text-ink-3 px-2.5 pt-0.5 pb-1 font-medium">
                        {otherGroupLabel || "最近对话"}
                      </div>
                      {otherRows.map(renderRow)}
                    </>
                  )}
                </>
              ) : (
                rows.map(renderRow)
              )}
            </FadeScroll>
            {onOpenLibrary && (
              <button
                type="button"
                onClick={() => {
                  setListOpen(false);
                  onOpenLibrary();
                }}
                className="hover:bg-hover text-tau-meta text-ink-2 mt-1 flex h-8 w-[calc(100%-10px)] items-center gap-2 rounded-[7px] px-2.5"
              >
                <Library size={14} strokeWidth={1.75} className="text-ink-3" />
                {t("chat.library")}
                <span className="text-tau-tiny text-ink-3 ml-auto">{t("chat.organize")}</span>
              </button>
            )}
          </Popover>
        )}

        <span className="min-w-0 flex-1" />

        {(hasChat || Boolean(extraMenuItems)) && (
          <Menu
            align="end"
            className="min-w-[168px]"
            trigger={
              <IconButton
                aria-label={t("chat.more")}
                title={t("chat.more")}
                className="size-7"
                disabled={disabled}
              >
                <MoreHorizontal size={16} strokeWidth={1.75} />
              </IconButton>
            }
          >
            {hasChat && (
              <Menu.Item
                icon={<Pencil />}
                onSelect={() => {
                  draftTitle.current = currentChat.title;
                  setRenaming(true);
                }}
              >
                {t("chat.rename")}
              </Menu.Item>
            )}
            {extraMenuItems && (
              <>
                {hasChat && <Menu.Separator />}
                {extraMenuItems}
              </>
            )}
            {hasChat && onChatDelete && (
              <>
                <Menu.Separator />
                <Menu.Item danger icon={<Trash2 />} onSelect={askDelete}>
                  {t("chat.delete")}
                </Menu.Item>
              </>
            )}
          </Menu>
        )}

        <ConfirmDialog
          open={pendingDelete !== null}
          onOpenChange={open => !open && setPendingDelete(null)}
          title={t("chat.deleteTitle")}
          context={currentChat.title}
          description={t("chat.deleteDescription")}
          confirmText={t("delete")}
          danger
          size="sm"
          onConfirm={async () => {
            if (!pendingDelete || !onChatDelete) return;
            try {
              await onChatDelete(pendingDelete);
              toast.success(t("chat.deleted"));
            } catch (error) {
              toast.error(t("chat.deleteFailed"));
              console.error(error);
            } finally {
              setPendingDelete(null);
            }
          }}
        />
      </div>
    );
  }
);

export default ChatDropdownSelector;
