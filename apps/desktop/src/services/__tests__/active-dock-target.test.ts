import { describe, expect, it, beforeEach } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import useSettingStore from "@/stores/useSettingStore";
import { rememberDatabaseConnection } from "../command-context";
import {
  getActiveDockTarget,
  useActiveDockTargetStore,
  useActiveDockTarget,
  type ActiveContentDockTarget,
  type ActiveWhiteboardDockTarget,
} from "../active-dock-target";

describe("active-dock-target", () => {
  beforeEach(() => {
    useActiveDockTargetStore.setState({ instance: null, target: null });
  });

  it("按知识库隔离活跃右栏目标，兼容 .db 后缀归一化", () => {
    const target: ActiveContentDockTarget = {
      kind: "content",
      entityKind: "card",
      entityId: 12,
      title: "Attention 随记",
      databaseName: "main.db",
      insertPdfExcerpt: () => true,
    };
    useActiveDockTargetStore.setState({ instance: Symbol("doc"), target });

    expect(getActiveDockTarget("main")).toBe(target);
    expect(getActiveDockTarget("main.db")).toBe(target);
    expect(getActiveDockTarget("other")).toBeNull();
  });

  it("支持切换为 WhiteboardDock 目标并可清空", () => {
    const boardTarget: ActiveWhiteboardDockTarget = {
      kind: "whiteboard",
      whiteboardId: 7,
      pageId: 3,
      title: "论文架构图",
      databaseName: "research",
      dropPdfExcerpt: () => true,
    };
    useActiveDockTargetStore.setState({ instance: Symbol("wb"), target: boardTarget });

    expect(getActiveDockTarget("research")).toEqual(boardTarget);
    useActiveDockTargetStore.setState({ instance: null, target: null });
    expect(getActiveDockTarget("research")).toBeNull();
  });
});

it("隐藏后旧插入器永久失效，恢复及叠层切换只接受当前目标", async () => {
  const databaseName = "dock-lifecycle";
  rememberDatabaseConnection({ databaseName, connectionId: "first" });
  useSettingStore.setState(state => ({
    setting: { ...state.setting, database: { ...state.setting.database, active: databaseName } },
  }));
  const contents: string[] = [];
  const target = (id: number): ActiveContentDockTarget => ({
    kind: "content",
    entityKind: "card",
    entityId: id,
    title: `笔记${id}`,
    databaseName,
    insertPdfExcerpt: payload => {
      contents.push(`${id}:${payload.quote}`);
      return true;
    },
  });
  const first = target(1),
    second = target(2);
  function Dock({ value, open }: { value: ActiveContentDockTarget; open: boolean }) {
    useActiveDockTarget(value, open);
    return null;
  }
  const host = document.createElement("div"),
    root = createRoot(host);
  const render = (value: ActiveContentDockTarget, open: boolean) =>
    act(async () => root.render(createElement(Dock, { value, open })));
  const payload = { pdfId: 3, sourceTitle: "论文", pageNumber: 2, quote: "摘录" };
  try {
    await render(first, true);
    const old = getActiveDockTarget(databaseName) as ActiveContentDockTarget;
    await render(first, false);
    expect(old.insertPdfExcerpt(payload)).toBe(false);
    await render(first, true);
    expect(old.insertPdfExcerpt(payload)).toBe(false);
    await render(second, true);
    const current = getActiveDockTarget(databaseName) as ActiveContentDockTarget;
    expect(current.insertPdfExcerpt(payload)).toBe(true);
    rememberDatabaseConnection({ databaseName, connectionId: "reconnected" });
    expect(current.insertPdfExcerpt(payload)).toBe(false);
    expect(contents).toEqual(["2:摘录"]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
