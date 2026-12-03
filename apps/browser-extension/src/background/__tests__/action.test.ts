import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CompanionAction } from "../action";

const tab = (id: number, url: string) => ({ id, url, title: "paper" }) as chrome.tabs.Tab;
let tabs: {
  query: ReturnType<typeof vi.fn>;
  get: ReturnType<typeof vi.fn>;
  sendMessage: ReturnType<typeof vi.fn>;
  create: ReturnType<typeof vi.fn>;
};
let action: {
  setPopup: ReturnType<typeof vi.fn>;
  setBadgeText: ReturnType<typeof vi.fn>;
  setTitle: ReturnType<typeof vi.fn>;
  setBadgeBackgroundColor: ReturnType<typeof vi.fn>;
};
beforeEach(() => {
  tabs = {
    query: vi.fn(async () => []),
    get: vi.fn(),
    sendMessage: vi.fn(),
    create: vi.fn(async () => ({})),
  };
  action = {
    setPopup: vi.fn().mockResolvedValue(undefined),
    setBadgeText: vi.fn().mockResolvedValue(undefined),
    setTitle: vi.fn().mockResolvedValue(undefined),
    setBadgeBackgroundColor: vi.fn().mockResolvedValue(undefined),
  };
  vi.stubGlobal("chrome", {
    tabs,
    action,
    i18n: { getMessage: (key: string) => key },
    runtime: { getURL: (path: string) => "chrome-extension://tau" + path },
  });
});
afterEach(() => vi.unstubAllGlobals());

it("冷启动扫描为已经打开的 PDF 绑定弹窗，普通网页保留图标切换", async () => {
  tabs.query.mockResolvedValue([
    tab(1, "https://arxiv.org/pdf/1706.03762"),
    tab(2, "https://a.com/post"),
  ]);
  const manager = new CompanionAction();
  await manager.initialize();
  expect(action.setPopup).toHaveBeenCalledWith(
    expect.objectContaining({ tabId: 1, popup: expect.stringContaining("handoff.html?") })
  );
  expect(action.setPopup).toHaveBeenCalledWith({ tabId: 2, popup: "" });
  tabs.sendMessage.mockResolvedValue({ html: true });
  await manager.toggle(tab(2, "https://a.com/post"));
  expect(tabs.create).not.toHaveBeenCalled();
});

it("迟到的标签页查询和启动快照都不能覆盖新导航的弹窗清理", async () => {
  const pending = Promise.withResolvers<chrome.tabs.Tab>();
  const startup = Promise.withResolvers<chrome.tabs.Tab[]>();
  tabs.get.mockReturnValue(pending.promise);
  tabs.query.mockReturnValue(startup.promise);
  const manager = new CompanionAction();
  const initializing = manager.initialize();
  const refreshing = manager.refresh(1);
  await manager.update(tab(1, "https://a.com/post"));
  pending.resolve(tab(1, "https://a.com/old.pdf"));
  startup.resolve([tab(1, "https://a.com/old.pdf")]);
  await Promise.all([initializing, refreshing]);
  expect(action.setPopup.mock.calls.every(([value]) => value.popup === "")).toBe(true);
  expect(action.setBadgeText).toHaveBeenLastCalledWith({ tabId: 1, text: "" });
});

it("无内容脚本的 HTML 页面提示刷新，确认非 HTML 后才进入交接", async () => {
  tabs.sendMessage.mockRejectedValue(new Error("Receiving end does not exist"));
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("", { headers: { "content-type": "text/html" } }))
  );
  const manager = new CompanionAction();
  await manager.toggle(tab(1, "https://a.com/post"));
  expect(tabs.create).not.toHaveBeenCalled();
  expect(action.setBadgeText).toHaveBeenLastCalledWith({ tabId: 1, text: "!" });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("", { headers: { "content-type": "application/pdf" } }))
  );
  await manager.toggle(tab(2, "https://a.com/download?id=2"));
  expect(tabs.create).toHaveBeenCalledWith({ url: expect.stringContaining("handoff.html?") });
});
