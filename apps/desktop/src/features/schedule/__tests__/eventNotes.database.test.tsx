import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";

const boundary = vi.hoisted(() => {
  const state = { invoke: vi.fn(), create: vi.fn(), navigate: vi.fn() };
  Object.defineProperty(window, "electron", {
    configurable: true,
    value: {
      platform: "darwin",
      invoke: state.invoke,
      on: () => undefined,
      off: () => undefined,
    },
  });
  return state;
});
vi.mock("@/stores/useSettingStore", async () => {
  const { create } = await import("zustand");
  return { default: create(() => ({ setting: { database: { active: "A" } } })) };
});
vi.mock("@/hooks/useDatabaseConnected", () => ({ default: () => true }));
vi.mock("@/page/PageProvider", () => ({
  usePage: () => ({ navigator: { push: boundary.navigate } }),
}));
vi.mock("@/components/EntityPicker", () => ({ EntityPicker: () => null }));
vi.mock("@/commands/article", () => ({ createArticle: boundary.create }));

import useSettingStore from "@/stores/useSettingStore";
import { EventNoteLinksSection } from "../components/EventDialog/EventNoteLinksSection";
import { scheduleText } from "../i18n";
import { rememberDatabaseConnection } from "@/services/command-context";

it.each(["切库", "更换连接"])("新建会议笔记时%s，迟到关联保留原连接且不导航", async change => {
  useSettingStore.setState(state => ({
    setting: { ...state.setting, database: { ...state.setting.database, active: "A" } },
  }));
  rememberDatabaseConnection({ databaseName: "A", connectionId: "original" });
  boundary.invoke
    .mockReset()
    .mockImplementation(async channel => (channel === "calendarNote:list" ? [] : {}));
  boundary.navigate.mockReset();
  let finish: ((article: { id: number; contentId: number; title: string }) => void) | undefined;
  boundary.create.mockReset().mockImplementation(
    () =>
      new Promise(resolve => {
        finish = resolve;
      })
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <EventNoteLinksSection eventId={1} eventTitle="会议" />
        </QueryClientProvider>
      )
    );
    const action = [...host.querySelectorAll("button")].find(
      button => button.textContent === scheduleText("notes.createArticle")
    );
    if (!action) throw new Error("缺少会议笔记入口");
    await act(async () => action.click());
    if (change === "切库") {
      await act(async () =>
        useSettingStore.setState(state => ({
          setting: { ...state.setting, database: { ...state.setting.database, active: "B" } },
        }))
      );
    } else {
      await act(async () =>
        rememberDatabaseConnection({ databaseName: "A", connectionId: "replacement" })
      );
    }
    const complete = finish;
    if (!complete) throw new Error("创建尚未开始");
    await act(async () => complete({ id: 3, contentId: 7, title: "原库笔记" }));
    expect(boundary.invoke).toHaveBeenCalledWith(
      "calendarNote:attachExisting",
      expect.objectContaining({ eventId: 1, contentId: 7 }),
      expect.objectContaining({ toolDatabaseName: "A", toolDatabaseConnection: "original" })
    );
    expect(boundary.navigate).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    client.clear();
    host.remove();
  }
});
