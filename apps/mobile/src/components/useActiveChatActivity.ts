import { useMemo } from "react";
import { useAppContext } from "../app/AppContext";
import {
  selectActiveChatActivity,
  useChatStore,
  type ChatActivitySummary,
} from "../services/aiChat/chatStore";

/** 订阅当前库的最高优先级活跃对话状态（待审批 > AI 提问 > 后台生成中） */
export function useActiveChatActivity(): ChatActivitySummary | null {
  const app = useAppContext();
  const databaseName =
    app.syncSettings.safeSetting?.database?.active ?? app.bootstrap.databases?.activeDatabase ?? "";
  const chats = useChatStore(state => state.chats);
  return useMemo(() => selectActiveChatActivity(chats, databaseName), [chats, databaseName]);
}
