import type { MessageContentItem } from "@tau/shared";
import type { ChatMessage } from "@/types";

/** 输入受理前捕获的当轮数据；队列只保留它，不重新读取另一个页面的上下文。 */
export interface ChatSubmission {
  content: MessageContentItem[];
  restoreContent?: MessageContentItem[];
  turnContext?: string | null;
  beforeSend?: () => boolean | Promise<boolean>;
  onQueued?: () => void;
  onAccepted?: () => void;
  onRejected?: () => void;
  /** 编辑队列中的完整展示内容，保留已捕获的来源与受理回调。 */
  edit?: (content: MessageContentItem[]) => ChatSubmission;
}

export type PrepareChatSubmission = (
  content: MessageContentItem[],
  chat: ChatMessage
) => ChatSubmission;
