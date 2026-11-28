/**
 * 在右栏打开网页：主窗口里的 http(s) 链接压进右栏历史栈（盖住当前视图，返回即回到它），
 * 其余情况（独立窗口、非网页协议）交给系统浏览器。
 */

import { useEffect } from "react";
import { toast } from "@tau/ui";
import { useAssistOwnerStore } from "@/app/assistOwner";
import { PAGE_CHAT_ENTRY, type AssistEntryInput } from "@/app/assistStack";
import { getAssistView } from "@/app/assistViews";
import { appTranslator } from "@/app/i18n/messages";
import { useShellStore } from "@/app/shellStore";
import { getPageNavigation } from "@/services/page-navigation";
import { openExternal } from "@/commands";
import { isMainWindow } from "@/utils/window-role";
import { isWebUrl } from "../../../shared/web-dock";

export interface WebDockParams {
  url: string;
}

/** macOS 的 Ctrl + 主键单击产生 contextmenu，其他桌面平台产生 click。 */
export function useExternalWebLinkClick() {
  useEffect(() => {
    const openLink = (event: MouseEvent) => {
      if (!event.ctrlKey || event.button !== 0 || !(event.target instanceof Element)) return;
      const target = event.target.closest("button, [data-web-link]");
      const url = target?.getAttribute("data-web-link");
      if (!url || !isWebUrl(url)) return;
      event.preventDefault();
      event.stopPropagation();
      void openExternal(url).catch(() => toast.error("打开链接失败"));
    };
    window.addEventListener("click", openLink, true);
    window.addEventListener("contextmenu", openLink, true);
    return () => {
      window.removeEventListener("click", openLink, true);
      window.removeEventListener("contextmenu", openLink, true);
    };
  }, []);
}

export function clearWebDock() {
  useShellStore.getState().removeAssist(entry => entry.view === "web");
}

export async function openWebInDock(url: string) {
  const target = url.trim();
  if (!isMainWindow() || !isWebUrl(target)) return openExternal(target);
  return openDockWebPage(target);
}

/**
 * 网页压在当前右栏视图之上（返回即回到它）；从自带对话栏的页面打开时，
 * 先放一个页面对话占位作返回目标。当前视图在本页让位时不留作返回目标。
 */
export async function openDockWebPage(url: string, available = () => true) {
  if (!isMainWindow() || !isWebUrl(url)) throw new Error("网页右栏仅支持主窗口中的 HTTP(S) 地址");
  if (!available()) throw new Error("网页打开请求已失效");
  const shell = useShellStore.getState();
  const key = getPageNavigation().navigator.current()?.key;
  const owner = key ? useAssistOwnerStore.getState().owners[key] : undefined;
  const currentView = getAssistView(shell.assistView);
  const yielded = !!currentView?.hiddenOn?.({ key, ownsChat: !!owner });
  const entries: AssistEntryInput[] = [];
  if ((yielded || !shell.assistView) && owner?.isChatOpen())
    entries.push({
      view: PAGE_CHAT_ENTRY,
      params: { instance: owner.instance },
      label: appTranslator.t("nav.chat"),
    });
  entries.push({ view: "web", params: { url } satisfies WebDockParams });
  if (!(await shell.pushAssist(entries, { available, replace: yielded })))
    throw new Error("已取消打开网页");
}
