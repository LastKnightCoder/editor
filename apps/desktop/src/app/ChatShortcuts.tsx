import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { usePage } from "@/page/PageProvider";
import { openChatInDock } from "@/features/chat/openInDock";
import { useShellStore } from "./shellStore";
import { getActivePageChatContext } from "@/services/active-page-chat-context";
import { bindDatabaseCommands, getWindowDatabaseConnection } from "@/services/command-context";
import { recordLineage } from "@/commands/lineage";

const QuickChatInput = lazy(() => import("@/features/chat/components/QuickChatInput"));

export function ChatShortcuts() {
  const { navigator } = usePage();
  const [request, setRequest] = useState<{
    entry: ReturnType<typeof navigator.current>;
    origin: HTMLElement | null;
  } | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const entry = navigator.current();

  useEffect(() => {
    const onKeydown = (event: KeyboardEvent) => {
      if (
        event.isComposing ||
        event.altKey ||
        !(event.ctrlKey || event.metaKey) ||
        event.key.toLowerCase() !== "j"
      )
        return;
      event.preventDefault();
      const page = navigator.current();
      if (!event.shiftKey) {
        useShellStore.getState().toggleAssist();
        return;
      }
      if (
        event.repeat ||
        (event.target instanceof Element && event.target.closest('[aria-modal="true"]'))
      )
        return;
      if (input.current) {
        input.current.focus();
        return;
      }
      const origin = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setRequest({ entry: page, origin });
    };
    window.addEventListener("keydown", onKeydown);
    return () => window.removeEventListener("keydown", onKeydown);
  }, [navigator]);

  if (!request || request.entry !== entry) return null;
  const pageCtx = getActivePageChatContext(entry?.key);
  const commands = bindDatabaseCommands({ recordLineage }, getWindowDatabaseConnection());
  const target = {
    chatScope: "main-chat",
    placeholder: pageCtx
      ? `围绕「${pageCtx.title}」提问，回答会在右栏继续`
      : entry?.key === "chat"
        ? "开一个新对话，问点什么"
        : "问点什么，回答会在右栏的新对话里继续",
    beforeSend: pageCtx?.beforeSend,
    getTurnContext: pageCtx ? () => pageCtx.buildTurnContext({}) : undefined,
    show: (id: string) => {
      if (pageCtx) {
        void commands.recordLineage({
          src: pageCtx.lineageNode,
          dst: { kind: "chat-session", id },
          relation: "discussed_in",
        });
      }
      if (entry?.key === "chat") navigator.push("chat", { id });
      else openChatInDock(id);
    },
  };
  return (
    <Suspense fallback={null}>
      <QuickChatInput
        target={target}
        input={input}
        onClose={() => {
          setRequest(null);
          if (request.origin?.isConnected) request.origin.focus({ preventScroll: true });
        }}
      />
    </Suspense>
  );
}
