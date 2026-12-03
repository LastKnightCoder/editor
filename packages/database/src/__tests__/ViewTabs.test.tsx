import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { DndProvider } from "react-dnd";
import { HTML5Backend } from "react-dnd-html5-backend";
import { afterEach, describe, expect, it } from "vitest";
import ViewTabs from "../ViewTabs";
import { createDatabaseStore } from "../DatabaseStore";
import PluginManager from "../PluginManager";
import { builtInPlugins } from "../plugins";
import { DatabaseContext } from "../DatabaseContext";
import type { ColumnDef, TableViewConfig } from "../types";
import type { DatabaseView } from "../types";

let root: Root | undefined;
let host: HTMLDivElement;

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
});

const buildFixture = (type: "table" | "chart" = "table") => {
  const pluginManager = new PluginManager();
  pluginManager.registerPlugins(builtInPlugins as never);

  const columns: ColumnDef[] = [
    { id: "title", title: "标题", type: "text", width: 200, isPrimary: true },
    {
      id: "category",
      title: "分类",
      type: "select",
      width: 120,
      config: { options: [{ id: "lit", name: "摘录", color: "blue" as const }] },
    },
    { id: "update_time", title: "更新时间", type: "date", width: 140, readonly: true },
  ];

  const viewConfig: TableViewConfig = {
    columnOrder: columns.map(column => column.id),
    rowOrder: [],
    sorts: [{ id: "sort-1", fieldId: "update_time", direction: "desc", priority: 0 }],
    filters: null,
    groupBy: null,
  };

  const views: DatabaseView[] = [
    {
      id: 1,
      name: "全部卡片",
      type,
      order: 0,
      config: viewConfig,
    },
  ];

  const store = createDatabaseStore(columns, [], viewConfig, views, 1, pluginManager);
  return { pluginManager, store };
};

const renderViewTabs = (
  fixture = buildFixture(),
  permissions: { readonly?: boolean; allowViewEditing?: boolean } = {}
) => {
  const { pluginManager, store } = fixture;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  void act(() => {
    root!.render(
      <DndProvider backend={HTML5Backend}>
        <DatabaseContext.Provider value={store}>
          <ViewTabs pluginManager={pluginManager} theme="light" {...permissions} />
        </DatabaseContext.Provider>
      </DndProvider>
    );
  });
  return host;
};

const click = (el: Element) =>
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });

const pill = (label: string) => host.querySelector(`button[aria-label="${label}"]`);

/** Popover 内容经 Portal 挂到 body，面板断言查整棵文档树 */
const bodyText = () => document.body.textContent ?? "";

const setInputValue = (input: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};

describe("ViewTabs 工具栏", () => {
  it.each([false, true])("数据只读时图表页签编辑入口服从 allowViewEditing=%s", allowViewEditing => {
    renderViewTabs(buildFixture("chart"), { readonly: true, allowViewEditing });
    const tabActions = host.querySelector('button[title="视图操作"]');
    expect(Boolean(tabActions)).toBe(allowViewEditing);
    if (tabActions) {
      click(tabActions);
      expect(document.querySelector('[role="menuitem"][data-label="编辑"]')).not.toBeNull();
    }
  });
  it("禁用通用分组的图表视图在宽屏和折叠菜单均不提供分组操作", async () => {
    const fixture = buildFixture("chart");
    renderViewTabs(fixture);
    expect(pill("分组")).toBeNull();
    const trigger = pill("筛选、排序与分组");
    if (!trigger) throw new Error("折叠工具栏入口未挂载");
    click(trigger);
    expect(
      Array.from(document.querySelectorAll('[role="menuitem"]')).some(
        item => item.textContent?.trim() === "分组"
      )
    ).toBe(false);
  });
  it("冻结档位跟随实际可见列，隐藏列后保持配置偏好并保留其他表格选项", async () => {
    const fixture = buildFixture();
    fixture.store.getState().editColumn("update_time", { hidden: true });
    fixture.store.getState().setViewOptions("table", {
      frozenColumnCount: 3,
      rowHeight: "tall",
      highlightRules: [],
    });
    renderViewTabs(fixture);
    const layoutButton = pill("行高");
    if (!layoutButton) throw new Error("布局入口未挂载");
    click(layoutButton);
    const freezeOptions = () =>
      Array.from(
        document.querySelectorAll<HTMLButtonElement>(
          '[role="radiogroup"][aria-label="冻结左侧列"] button'
        )
      );
    expect(freezeOptions()[2].getAttribute("aria-checked")).toBe("true");
    expect(freezeOptions()[3].disabled).toBe(true);
    await act(async () => fixture.store.getState().toggleColumnHidden("category"));
    expect(freezeOptions()[1].getAttribute("aria-checked")).toBe("true");
    expect(freezeOptions()[2].disabled).toBe(true);

    const heightOptions = document.querySelectorAll<HTMLButtonElement>(
      '[role="radiogroup"][aria-label="行高与自动换行"] button'
    );
    click(heightOptions[1]);
    expect(fixture.store.getState().viewConfig.viewOptions?.table).toEqual({
      frozenColumnCount: 3,
      rowHeight: "medium",
      highlightRules: [],
    });
    await act(async () => fixture.store.getState().toggleColumnHidden("category"));
    expect(freezeOptions()[2].getAttribute("aria-checked")).toBe("true");
  });

  it("渲染折叠搜索图标与三个胶囊钮，激活计数来自视图配置", () => {
    renderViewTabs();

    expect(pill("搜索本视图")).toBeTruthy();
    expect(pill("筛选")).toBeTruthy();
    expect(pill("分组")).toBeTruthy();

    // 视图自带 1 条排序规则：排序胶囊为激活态并显示计数 1
    const sortPill = pill("排序")!;
    expect(sortPill.getAttribute("aria-pressed")).toBe("true");
    expect(sortPill.textContent).toContain("1");
    // 无筛选规则：筛选胶囊未激活且无计数
    expect(pill("筛选")!.getAttribute("aria-pressed")).toBe("false");
  });

  it("点击搜索图标展开输入框，Esc 清空关键词", () => {
    renderViewTabs();

    click(pill("搜索本视图")!);
    const input = host.querySelector<HTMLInputElement>('input[placeholder="搜索本视图…"]')!;
    expect(input).toBeTruthy();

    act(() => {
      setInputValue(input, "费曼");
    });
    act(() => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
      );
    });
    expect(input.value).toBe("");
  });

  it("点击筛选胶囊打开新版筛选面板（分段控件 + 底部按钮行）", () => {
    renderViewTabs();

    click(pill("筛选")!);
    const text = bodyText();
    expect(text).toContain("满足全部条件");
    expect(text).toContain("满足任一条件");
    expect(text).toContain("添加条件组");
    expect(text).toContain("取消");
    expect(text).toContain("确定");
  });

  it("点击排序胶囊打开新版排序面板（方向切换钮与人话提示）", () => {
    renderViewTabs();

    click(pill("排序")!);
    expect(document.body.querySelector('button[title="当前降序，点击切换为升序"]')).toBeTruthy();
    expect(bodyText()).toContain("新→旧");
  });

  it("点击分组胶囊打开分组面板（组数预览）", () => {
    renderViewTabs();

    click(pill("分组")!);
    expect(bodyText()).toContain("按字段值聚合行");
    // 日期列按默认粒度（月）提供组数预览
    expect(bodyText()).toMatch(/\d+ 组/);
  });
});
