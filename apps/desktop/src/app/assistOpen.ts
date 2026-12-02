import { useAssistOwnerStore } from "./assistOwner";
import { PAGE_CHAT_ENTRY, type AssistEntryInput } from "./assistStack";
import { getAssistView } from "./assistViews";
import { appTranslator } from "./i18n/messages";
import { useShellStore } from "./shellStore";
import { getPageNavigation } from "@/services/page-navigation";

/**
 * 把一个视图压在右栏当前视图之上，返回即回到它。从自带对话栏的页面打开时，先放页面对话占位
 * 作返回目标；当前视图在本页让位（如对话页上的对话栏）时不留作返回目标。
 */
export function pushAssistOverCurrent(entry: AssistEntryInput, available?: () => boolean) {
  const shell = useShellStore.getState();
  const key = getPageNavigation().navigator.current()?.key;
  const owner = key ? useAssistOwnerStore.getState().owners[key] : undefined;
  const yielded = !!getAssistView(shell.assistView)?.hiddenOn?.({ key, ownsChat: !!owner });
  const entries: AssistEntryInput[] = [];
  if ((yielded || !shell.assistView) && owner?.isChatOpen())
    entries.push({
      view: PAGE_CHAT_ENTRY,
      params: { instance: owner.instance },
      label: appTranslator.t("nav.chat"),
    });
  entries.push(entry);
  return shell.pushAssist(entries, { available, replace: yielded });
}
