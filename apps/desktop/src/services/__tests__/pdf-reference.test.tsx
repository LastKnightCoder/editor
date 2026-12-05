import { Activity, act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
vi.mock("../page-navigation", () => ({ openPage: vi.fn() }));
import { openPage } from "../page-navigation";
import { navigatePdfReference } from "../pdf-reference";
import { useActivePageChatContext, type ActivePageChatContext } from "../active-page-chat-context";
import { setChatDatabase } from "../chatDatabase";
import useSettingStore from "@/stores/useSettingStore";

it("同一来源可反复定位，PDF 经 Activity 隐藏后必须导航回页面", async () => {
  const databaseName = "pdf-navigation";
  setChatDatabase(databaseName);
  useSettingStore.setState(state => ({
    setting: { ...state.setting, database: { ...state.setting.database, active: databaseName } },
  }));
  const received: number[] = [];
  const context: ActivePageChatContext = {
    databaseName,
    pageKey: "pdf-detail",
    entityKey: "pdf:7",
    lineageNode: { kind: "pdf", id: 7 },
    kind: "pdf",
    entityId: 7,
    title: "论文",
    badgeLabel: "论文",
    buildTurnContext: () => null,
    onNavigatePdfAnnotation: id => {
      received.push(id);
      return true;
    },
  };
  function Reader() {
    useActivePageChatContext(context);
    return null;
  }
  const host = document.createElement("div"),
    root = createRoot(host);
  const target = { databaseName, pdfId: 7, pageNumber: 3, annotationId: 9 };
  try {
    await act(async () =>
      root.render(
        <Activity mode="visible">
          <Reader />
        </Activity>
      )
    );
    await navigatePdfReference(target);
    await navigatePdfReference(target);
    expect(received).toEqual([9, 9]);
    expect(openPage).not.toHaveBeenCalled();
    await act(async () =>
      root.render(
        <Activity mode="hidden">
          <Reader />
        </Activity>
      )
    );
    await navigatePdfReference(target);
    expect(openPage).toHaveBeenCalledWith("pdf-detail", { pdfId: 7, page: 3, annotation: 9 });
    expect(received).toEqual([9, 9]);
    await expect(navigatePdfReference({ ...target, databaseName: "other" })).rejects.toThrow();
    expect(openPage).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    setChatDatabase("");
  }
});
