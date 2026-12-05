import { useSidebarI18n } from "@/components/ChatSidebar/sidebar.i18n";
import { sidebarT } from "@/components/ChatSidebar/sidebar.binding";
import React, { memo, useCallback, useMemo, useState, type ElementType } from "react";
import type { ContentBlock, ToolCallExecutionState } from "@tau/shared";
import { ConfirmDialog, toast } from "@tau/ui";
import { ChatSessionMessage, RequestMessage, ResponseMessage } from "@/types";
import { Role } from "@/constants";
import MarkdownRenderer from "../MarkdownRenderer";
import { MarkdownMessageMeta } from "../MarkdownContext";
import { showInFolder, getHomeDir } from "@/commands";
import { remoteResourceToLocal } from "@/utils";
import LocalImage from "@/components/LocalImage";
import LocalImagePreviewPortal from "@/components/LocalImagePreviewPortal";
import {
  MessageView,
  type MessageMarkdownParams,
  type MessageViewFile,
  type MessageViewImage,
} from "@tau/chat-ui";
import { ToolCallBlock } from "@/components/ChatUI";
import { getAssistantContentBlocks } from "@/services/assistantMessageBlocks";
import { PluginActionsMenu } from "@/app/plugins/action-menu";
import { ChatRefMenu } from "@/editor-extensions/chat-ref/components/ChatRefMenu";
import type { ChatRefPayload } from "@/editor-extensions/chat-ref/types";
import { SubagentToolGroup } from "@/features/chat/components/subagents/SubagentToolGroup";
import { isSubagentDispatch } from "@/features/chat/components/subagents/dispatch";
import { IconButton } from "@tau/ui";
import { MoreHorizontal } from "lucide-react";

const ZoomableImage = ({ image, className }: { image: MessageViewImage; className: string }) => {
  const [previewOpen, setPreviewOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="block"
        onClick={() => setPreviewOpen(true)}
        aria-label="点击放大图片"
      >
        <LocalImage url={image.url} alt={image.alt} className={className} />
      </button>
      {previewOpen ? (
        <LocalImagePreviewPortal
          url={image.url}
          alt={image.alt}
          onClose={() => setPreviewOpen(false)}
        />
      ) : null}
    </>
  );
};

interface MessageItemProps {
  message: ChatSessionMessage;
  isDark: boolean;
  markdownComponents: Record<string, ElementType>;
  isVisible: boolean;
  onDeleteMessage?: (messageIndex: number) => void;
  onRegenerateMessage?: (messageIndex: number) => void;
  regenerateLabel?: string;
  onEditMessage?: (messageIndex: number, content: string) => void;
  onCreateBranch?: (messageIndex: number) => void;
  /** 插件可见的对话里传会话 ID：消息动作行末尾出现插件对象动作的「⋯」 */
  pluginSessionId?: string;
  /** 主对话里传：消息动作行出现「引用到正文」；返回 null 表示这条还没保存 */
  getChatRef?: (messageIndex: number) => ChatRefPayload | null;
  /** 宿主为助手消息追加的自定义动作（如 Notebook 一键存为笔记） */
  renderAssistantExtraActions?: (text: string, messageIndex: number) => React.ReactNode;
  onSwitchVersion?: (messageIndex: number, versionIndex: number) => void;
  messageIndex: number;
  messageMeta?: MarkdownMessageMeta;
}

const getTextContent = (message: RequestMessage): string => {
  if (typeof message.content === "string") {
    return message.content;
  }

  return message.content
    .filter(item => item.type === "text")
    .map(item => item.text)
    .join("\n");
};

const getImageContent = (message: RequestMessage): MessageViewImage[] => {
  if (typeof message.content === "string") {
    return [];
  }

  return message.content
    .filter(item => item.type === "image")
    .map((item, index) => ({
      url: item.image,
      alt: `User uploaded image ${index + 1}`,
    }));
};

const parseFileName = (path: string, fileName?: string) => {
  if (fileName?.trim()) {
    return fileName;
  }
  try {
    const url = new URL(path);
    return url.pathname.split("/").pop() || path;
  } catch {
    const normalized = path.replace(/\\/g, "/");
    const parts = normalized.split("/");
    return parts[parts.length - 1] || path;
  }
};

const getFileContent = (message: RequestMessage): MessageViewFile[] => {
  if (typeof message.content === "string") {
    return [];
  }

  return message.content
    .filter(
      (item): item is Extract<ChatSessionMessage["content"][number], { type: "file" }> =>
        item.type === "file" && typeof item.file === "string"
    )
    .map(item => ({
      path: item.file,
      name: parseFileName(item.file, item.fileName),
    }));
};

/**
 * 消息适配层：把会话消息拆成 MessageView 需要的文本 / 附件 / 内容块，并接上
 * markdown、本地图片、工具调用渲染与删除确认（全部走 @tau/ui，不再依赖 antd）。
 */
const MessageItem: React.FC<MessageItemProps> = memo(
  ({
    message,
    isDark,
    markdownComponents,
    isVisible,
    onDeleteMessage,
    onRegenerateMessage,
    regenerateLabel,
    onEditMessage,
    onCreateBranch,
    pluginSessionId,
    getChatRef,
    renderAssistantExtraActions,
    onSwitchVersion,
    messageIndex,
    messageMeta,
  }) => {
    const { t } = useSidebarI18n();
    const isUser = message.role === Role.User;
    const piVersions = isUser ? (message as RequestMessage).piVersions : undefined;
    const versions = piVersions
      ? { index: piVersions.index, count: piVersions.ids.length }
      : undefined;
    const [pendingDelete, setPendingDelete] = useState<number | null>(null);

    const userMessage = isUser ? (message as RequestMessage) : undefined;
    const userText = userMessage ? getTextContent(userMessage) : "";
    const images = userMessage ? getImageContent(userMessage) : [];
    const files = userMessage ? getFileContent(userMessage) : [];
    const assistantBlocks = useMemo(
      () =>
        isUser ? [] : (getAssistantContentBlocks(message as ResponseMessage) as ContentBlock[]),
      [isUser, message]
    );

    const openFileInExplorer = useCallback(async (file: MessageViewFile) => {
      try {
        let targetPath = file.path;
        if (/^https?:/i.test(file.path)) {
          targetPath = await remoteResourceToLocal(file.path);
        } else if (file.path.startsWith("~")) {
          const homeDir = await getHomeDir();
          targetPath = `${homeDir}${file.path.slice(1)}`;
        }
        await showInFolder(targetPath);
      } catch (error) {
        console.error("打开文件失败:", error);
        toast.error(sidebarT("message.fileFailed"));
      }
    }, []);

    const renderMarkdown = useCallback(
      ({ content, blockIndex, isLastTextBlock, textContent }: MessageMarkdownParams) => {
        const blockMeta =
          messageMeta && blockIndex !== undefined
            ? { ...messageMeta, blockIndex, isLastTextBlock, textContent }
            : messageMeta;

        return (
          <MarkdownRenderer
            content={content}
            markdownComponents={markdownComponents}
            shouldRender={isVisible}
            messageMeta={blockMeta}
          />
        );
      },
      [isVisible, markdownComponents, messageMeta]
    );

    const answerText = useMemo(
      () =>
        assistantBlocks
          .filter(block => block.type === "text")
          .map(block => block.content)
          .filter(content => content.trim())
          .join("\n\n"),
      [assistantBlocks]
    );

    const rendererContext = useMemo(() => ({ markdownComponents }), [markdownComponents]);

    // 消息还没保存（没有记录 ID）时不列插件动作
    const messageIds = message.piEntryIds;
    const renderExtraActions = useMemo(
      () =>
        (pluginSessionId && messageIds?.length) ||
        getChatRef ||
        (!isUser && renderAssistantExtraActions)
          ? (text: string) => (
              <>
                {!isUser &&
                  answerText.trim() &&
                  renderAssistantExtraActions?.(answerText, messageIndex)}
                {getChatRef && (
                  <ChatRefMenu
                    getPayload={() => getChatRef(messageIndex)}
                    quoteText={isUser ? "" : text}
                  />
                )}
                {pluginSessionId && messageIds?.length ? (
                  <PluginActionsMenu
                    target={{
                      kind: "chat-message",
                      session: { kind: "chat-session", id: pluginSessionId },
                      messageIds,
                      role: isUser ? "user" : "assistant",
                      text,
                    }}
                    trigger={
                      <IconButton
                        aria-label={t("action.more")}
                        title={t("action.more")}
                        className="size-[26px] [&_svg]:size-3.5"
                      >
                        <MoreHorizontal strokeWidth={1.75} />
                      </IconButton>
                    }
                  />
                ) : null}
              </>
            )
          : undefined,
      [
        pluginSessionId,
        messageIds,
        isUser,
        getChatRef,
        renderAssistantExtraActions,
        answerText,
        messageIndex,
        t,
      ]
    );

    const renderToolCall = useCallback(
      (execution: ToolCallExecutionState) => (
        <ToolCallBlock execution={execution} isDark={isDark} rendererContext={rendererContext} />
      ),
      [isDark, rendererContext]
    );
    // 子 Agent 派发按组合成任务卡；没有派发的工具组仍逐条渲染
    const hasDispatch = assistantBlocks.some(
      block => block.type === "tool_calls" && block.executions.some(isSubagentDispatch)
    );
    const renderToolGroup = useMemo(
      () =>
        hasDispatch
          ? (executions: ToolCallExecutionState[]) =>
              executions.some(isSubagentDispatch) ? (
                <SubagentToolGroup
                  executions={executions}
                  isDark={isDark}
                  renderTool={renderToolCall}
                />
              ) : (
                <div className="flex flex-col gap-0.5">
                  {executions.map(execution => (
                    <div key={execution.toolCallId} className="min-w-0">
                      {renderToolCall(execution)}
                    </div>
                  ))}
                </div>
              )
          : undefined,
      [hasDispatch, isDark, renderToolCall]
    );

    return (
      <>
        <MessageView
          role={isUser ? "user" : "assistant"}
          messageIndex={messageIndex}
          userText={userText}
          images={images}
          files={files}
          assistantBlocks={assistantBlocks}
          onDelete={onDeleteMessage ? setPendingDelete : undefined}
          onRegenerate={onRegenerateMessage}
          regenerateLabel={regenerateLabel}
          onEditUserMessage={onEditMessage}
          onCreateBranch={onCreateBranch}
          renderExtraActions={renderExtraActions}
          {...(versions ? { versions } : {})}
          onSwitchVersion={onSwitchVersion}
          onOpenFile={file => void openFileInExplorer(file)}
          renderMarkdown={renderMarkdown}
          renderImage={(image, index, className) => (
            <ZoomableImage key={`${image.url}-${index}`} image={image} className={className} />
          )}
          renderToolCall={renderToolCall}
          renderToolGroup={renderToolGroup}
        />
        <ConfirmDialog
          open={pendingDelete !== null}
          onOpenChange={open => !open && setPendingDelete(null)}
          title={t("message.deleteTitle")}
          description={t("message.deleteHint")}
          confirmText={t("action.delete")}
          danger
          size="sm"
          onConfirm={() => {
            if (pendingDelete !== null) onDeleteMessage?.(pendingDelete);
            setPendingDelete(null);
          }}
        />
      </>
    );
  }
);

MessageItem.displayName = "MessageItem";

export default MessageItem;
