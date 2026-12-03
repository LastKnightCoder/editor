import { isPdfUrl } from "../shared/media";

/** 标签页快照按代次应用，启动扫描不能覆盖期间发生的导航。 */
export class CompanionAction {
  private readonly revisions = new Map<number, number>();

  async initialize(): Promise<void> {
    const tabs = await chrome.tabs.query({});
    await Promise.all(
      tabs
        .filter(tab => tab.id !== undefined && !this.revisions.has(tab.id))
        .map(tab => this.update(tab))
    );
  }

  async update(tab: chrome.tabs.Tab): Promise<void> {
    if (tab.id === undefined) return;
    this.revisions.set(tab.id, (this.revisions.get(tab.id) ?? 0) + 1);
    await this.apply(tab);
  }

  async refresh(tabId: number): Promise<void> {
    const revision = (this.revisions.get(tabId) ?? 0) + 1;
    this.revisions.set(tabId, revision);
    const tab = await chrome.tabs.get(tabId);
    if (this.revisions.get(tabId) === revision) await this.apply(tab);
  }

  remove(tabId: number): void {
    this.revisions.delete(tabId);
  }

  private async apply(tab: chrome.tabs.Tab): Promise<void> {
    const tabId = tab.id;
    if (tabId === undefined) return;
    const pdf = Boolean(tab.url && isPdfUrl(tab.url));
    const query = new URLSearchParams({ url: tab.url ?? "", title: tab.title ?? "" });
    await Promise.all([
      chrome.action.setPopup({ tabId, popup: pdf ? `/handoff.html?${query}` : "" }),
      chrome.action.setBadgeText({ tabId, text: pdf ? "PDF" : "" }),
      chrome.action.setTitle({ tabId, title: chrome.i18n.getMessage("extensionName") }),
      ...(pdf ? [chrome.action.setBadgeBackgroundColor({ tabId, color: "#a05236" })] : []),
    ]);
  }

  async toggle(tab: chrome.tabs.Tab): Promise<void> {
    if (tab.id === undefined || !tab.url || !/^https?:\/\//i.test(tab.url)) return;
    if (isPdfUrl(tab.url)) return this.openHandoff(tab);
    try {
      const result = (await chrome.tabs.sendMessage(
        tab.id,
        { kind: "tau:toggle-companion" },
        { frameId: 0 }
      )) as { html?: boolean } | undefined;
      if (result?.html === false) return this.openHandoff(tab);
      if (result?.html === true) return;
    } catch {
      // 扩展重载后的旧 HTML 页面需要刷新，不能误当成 PDF 导入。
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const response = await fetch(tab.url, {
        method: "HEAD",
        credentials: "include",
        signal: controller.signal,
      });
      const type = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
      if (response.ok && type && type !== "text/html" && type !== "application/xhtml+xml")
        return this.openHandoff(tab);
    } catch {
      // 站点可能不支持 HEAD；无法确认内容类型时只提示刷新，不尝试导入。
    } finally {
      clearTimeout(timer);
    }
    await chrome.action.setBadgeText({ tabId: tab.id, text: "!" });
    await chrome.action.setTitle({ tabId: tab.id, title: chrome.i18n.getMessage("refreshPage") });
  }

  private async openHandoff(tab: chrome.tabs.Tab): Promise<void> {
    const query = new URLSearchParams({ url: tab.url ?? "", title: tab.title ?? "" });
    await chrome.tabs.create({ url: chrome.runtime.getURL(`/handoff.html?${query}`) });
  }
}
