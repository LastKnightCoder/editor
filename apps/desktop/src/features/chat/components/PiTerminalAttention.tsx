import { useState } from "react";
import { MessageCircleQuestion } from "lucide-react";
import { Popover, toast } from "@tau/ui";
import { useSidebarI18n } from "@/components/ChatSidebar/sidebar.i18n";
import { piChatRuntime } from "@/services/piChatRuntime";
import { piChatSessionManager } from "@/services/piChatSession";
import { isCurrentDatabase } from "@/services/notifications/aiNotify";
import { openChatTarget } from "@/services/notifications/aiTaskTargets";
import { expandPiTerminal, usePiTerminal } from "./PiTerminalHost";

/** 标题栏：本资料库里有 Pi 扩展原生交互在等待的对话，任何页面都能一键回到对话作答。 */
export function PiTerminalAttention() {
  const { t } = useSidebarI18n();
  const pending = usePiTerminal(state => state.pending);
  const [open, setOpen] = useState(false);
  const chats = Object.keys(pending).flatMap(sessionId => {
    const startingKey = piChatSessionManager.resolveStartingConversationKey(sessionId);
    const meta =
      piChatRuntime.findBySessionId(sessionId) ??
      (startingKey ? piChatRuntime.findByKey(startingKey) : undefined);
    return meta && (!meta.databaseName || isCurrentDatabase(meta.databaseName))
      ? [{ sessionId, meta }]
      : [];
  });
  if (!chats.length) return null;
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      placement="bottom-end"
      arrow={false}
      className="w-[min(320px,calc(100vw-32px))] max-w-none p-1.5"
      trigger={
        <button
          type="button"
          className="app-region-no-drag bg-warn-soft text-warn text-tau-meta flex h-[30px] items-center gap-[7px] rounded-full pr-[11px] pl-[9px] font-medium"
        >
          <MessageCircleQuestion size={15} strokeWidth={1.75} />
          {t("terminal.attention")}
          <span className="bg-warn text-ink-inverse text-tau-tiny grid h-[18px] min-w-[18px] place-items-center rounded-full px-[5px] tabular-nums">
            {chats.length}
          </span>
        </button>
      }
    >
      <div className="text-tau-sm text-ink-3 px-2.5 pt-2 pb-1.5">{t("terminal.attentionHint")}</div>
      {chats.map(({ sessionId, meta }) => (
        <button
          key={sessionId}
          type="button"
          className="hover:bg-hover text-tau-sm text-ink-1 flex w-full items-center gap-2 rounded-[8px] px-2.5 py-2 text-left"
          onClick={() => {
            setOpen(false);
            expandPiTerminal(sessionId);
            void openChatTarget(
              meta.chatScope || "main-chat",
              meta.chatId,
              meta.databaseName
            ).catch(error => toast.error(error instanceof Error ? error.message : String(error)));
          }}
        >
          <span className="min-w-0 flex-1 truncate">{meta.title || t("terminal.untitled")}</span>
        </button>
      ))}
    </Popover>
  );
}
