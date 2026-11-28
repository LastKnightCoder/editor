/**
 * 在右栏打开网页：主窗口里的 http(s) 链接压进右栏历史栈（盖住当前视图，返回即回到它），
 * 其余情况（独立窗口、非网页协议）交给系统浏览器。
 */

import { useEffect } from "react";
import { toast } from "@tau/ui";
import { pushAssistOverCurrent } from "@/app/assistOpen";
import { useShellStore } from "@/app/shellStore";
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

export async function openDockWebPage(url: string, available = () => true) {
  if (!isMainWindow() || !isWebUrl(url)) throw new Error("网页右栏仅支持主窗口中的 HTTP(S) 地址");
  if (!available()) throw new Error("网页打开请求已失效");
  const params: WebDockParams = { url };
  if (!(await pushAssistOverCurrent({ view: "web", params }, available)))
    throw new Error("已取消打开网页");
}
