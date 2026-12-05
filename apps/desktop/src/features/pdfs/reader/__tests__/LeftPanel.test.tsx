import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { LeftPanel } from "../components/LeftPanel";

it("白板嵌入阅读禁用关联时，旧页签状态回落目录且不暴露无动作条目", async () => {
  const opened: unknown[] = [];
  const props = {
    open: true,
    tab: "links" as const,
    onTabChange: () => undefined,
    outline: [],
    currentPage: 1,
    records: [],
    activeRecordId: null,
    bookmarks: [],
    onJumpPage: () => undefined,
    onJumpAnnotation: () => undefined,
    onRemoveBookmark: () => undefined,
    related: {
      chats: [],
      whiteboards: [],
      documents: [{ kind: "card" as const, id: 7, title: "我的笔记", updateTime: 1 }],
    },
    onOpenRelatedDoc: (kind: string, id: number) => opened.push([kind, id]),
  };
  const host = document.createElement("div"),
    root = createRoot(host);
  const entry = () =>
    [...host.querySelectorAll("button")].find(button => button.textContent?.includes("我的笔记"));
  try {
    await act(async () => root.render(<LeftPanel {...props} allowRelated />));
    const button = entry();
    if (!button) throw new Error("关联文档入口缺失");
    await act(async () => button.click());
    expect(opened).toEqual([["card", 7]]);
    await act(async () => root.render(<LeftPanel {...props} allowRelated={false} />));
    expect(entry()).toBeUndefined();
    expect(host.querySelector('[role="tab"][aria-selected="true"]')).toBe(
      host.querySelector('[role="tab"]')
    );
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
