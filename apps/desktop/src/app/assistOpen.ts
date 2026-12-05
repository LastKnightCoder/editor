import type { AssistEntryInput } from "./assistStack";
import { getAssistView } from "./assistViews";
import { useShellStore } from "./shellStore";
import { getPageNavigation } from "@/services/page-navigation";

/**
 * 把一个视图压在右栏当前视图之上，返回即回到它；
 * 当前视图在本页让位（如对话页上的对话栏）时不留作返回目标。
 */
export function pushAssistOverCurrent(entry: AssistEntryInput, available?: () => boolean) {
  const shell = useShellStore.getState();
  const key = getPageNavigation().navigator.current()?.key;
  const yielded = !!getAssistView(shell.assistView)?.hiddenOn?.({ key });
  return shell.pushAssist([entry], { available, replace: yielded });
}
