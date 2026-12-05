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
}

export type PrepareChatSubmission = (
  content: MessageContentItem[],
  chat: ChatMessage
) => ChatSubmission;
