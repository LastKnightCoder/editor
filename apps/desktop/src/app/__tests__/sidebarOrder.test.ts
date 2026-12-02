import { describe, expect, it } from "vitest";
import {
  applySidebarOrder,
  normalizeSidebarOrder,
  reorderSidebarGroup,
  reorderSidebarItem,
  type OrderableNavSection,
} from "../sidebarOrder";

const BASE: OrderableNavSection[] = [
  {
    id: "daily",
    items: [{ key: "home" }, { key: "schedule" }, { key: "todos" }, { key: "diary" }],
  },
  {
    id: "knowledge",
    items: [{ key: "cards" }, { key: "articles" }, { key: "projects" }],
  },
  {
    id: "learning",
    items: [{ key: "vibe-learning" }, { key: "pdfs" }, { key: "review" }],
  },
];

describe("sidebarOrder", () => {
  it("归一化顺序去重且可序列化往返，不丢失幽灵项", () => {
    const saved = normalizeSidebarOrder({
      groups: ["daily", "plugin:disabled:group", "daily"],
      items: { daily: ["home", "plugin:disabled:item", "home"] },
    });
    expect(saved.groups).toEqual(["daily", "plugin:disabled:group"]);
    expect(saved.items.daily).toEqual(["home", "plugin:disabled:item"]);
    expect(normalizeSidebarOrder(JSON.parse(JSON.stringify(saved)))).toEqual(saved);
  });

  it.each(["__proto__", "constructor", "prototype"])("拒绝危险标识 %s", id => {
    for (const value of [
      { groups: [id], items: {} },
      { groups: [], items: Object.fromEntries([[id, ["home"]]]) },
      { groups: ["daily"], items: { daily: [id] } },
    ]) {
      expect(() => normalizeSidebarOrder(value)).toThrow();
    }
  });

  it("拒绝超限、非法值及稀疏数组，避免本机配置重启后无法继续排序", () => {
    const many = Array.from({ length: 1000 }, (_, index) => `id-${index}`);
    for (const value of [
      null,
      [],
      {},
      { groups: [], items: [] },
      { groups: [""], items: {} },
      { groups: [1], items: {} },
      { groups: many, items: {} },
      { groups: [], items: { daily: many } },
      { groups: [], items: Object.fromEntries(many.map(id => [id, ["home"]])) },
      { groups: ["daily"], items: { daily: ["x".repeat(1000)] } },
      { groups: Array<string>(1), items: {} },
      { groups: [], items: { daily: Array<string>(1) } },
    ]) {
      expect(() => normalizeSidebarOrder(value)).toThrow();
    }
  });

  it("支持任意分组与组内条目排序（含今日与日常），未记录的新增项追加到声明分组末尾", () => {
    const saved = {
      groups: ["learning", "knowledge", "daily"],
      items: {
        daily: ["todos", "home", "diary", "schedule"],
        knowledge: ["projects", "cards"],
      },
    };
    const withNewAndPlugin: OrderableNavSection[] = [
      ...BASE.map(section =>
        section.id === "knowledge"
          ? { ...section, items: [...section.items, { key: "bookmarks" }] }
          : section.id === "learning"
            ? { ...section, items: [...section.items, { key: "plugin:tau.podcast:episodes" }] }
            : section
      ),
      { id: "plugin:tau.studio:group", items: [{ key: "plugin:tau.studio:canvas" }] },
    ];

    const result = applySidebarOrder(withNewAndPlugin, saved);
    expect(result.map(s => s.id)).toEqual([
      "learning",
      "knowledge",
      "daily",
      "plugin:tau.studio:group",
    ]);
    expect(result.find(s => s.id === "daily")?.items.map(i => i.key)).toEqual([
      "todos",
      "home",
      "diary",
      "schedule",
    ]);
    expect(result.find(s => s.id === "knowledge")?.items.map(i => i.key)).toEqual([
      "projects",
      "cards",
      "articles",
      "bookmarks",
    ]);
    expect(result.find(s => s.id === "learning")?.items.map(i => i.key)).toEqual([
      "vibe-learning",
      "pdfs",
      "review",
      "plugin:tau.podcast:episodes",
    ]);
  });

  it("插件停用或功能隐藏后重排其余条目时，保留缺失项的相对占位，重新启用后回到原位", () => {
    const withPlugin: OrderableNavSection[] = BASE.map(section =>
      section.id === "learning"
        ? { ...section, items: [...section.items, { key: "plugin:tau.podcast:episodes" }] }
        : section
    );
    // 把播客移到学习组第 2 位（vibe-learning 之后、pdfs 之前）
    const afterPin = reorderSidebarItem(
      withPlugin,
      null,
      "learning",
      ["vibe-learning", "pdfs", "review", "plugin:tau.podcast:episodes"],
      3,
      1
    );
    expect(afterPin.items.learning).toEqual([
      "vibe-learning",
      "plugin:tau.podcast:episodes",
      "pdfs",
      "review",
    ]);

    // 插件停用后（当前只剩内置 3 项），用户把 review 移到 pdfs 之前
    const afterReorderWhileDisabled = reorderSidebarItem(
      BASE,
      afterPin,
      "learning",
      ["vibe-learning", "pdfs", "review"],
      2,
      1
    );
    // 播客仍保留在 vibe-learning 之后的第 2 位，不因本次重排丢失
    expect(
      applySidebarOrder(withPlugin, afterReorderWhileDisabled)
        .find(s => s.id === "learning")
        ?.items.map(i => i.key)
    ).toEqual(["vibe-learning", "plugin:tau.podcast:episodes", "review", "pdfs"]);
  });

  it("分组重排时保留未激活插件分组的相对占位", () => {
    const withCustomGroup: OrderableNavSection[] = [
      ...BASE,
      { id: "plugin:tau.studio:group", items: [{ key: "plugin:tau.studio:canvas" }] },
    ];
    const moved = reorderSidebarGroup(
      withCustomGroup,
      null,
      ["daily", "knowledge", "learning", "plugin:tau.studio:group"],
      3,
      1
    );
    expect(moved.groups).toEqual(["daily", "plugin:tau.studio:group", "knowledge", "learning"]);

    // 插件停用期间调整其余分组：把 learning 拖到 knowledge 前面
    const movedWhileHidden = reorderSidebarGroup(
      BASE,
      moved,
      ["daily", "knowledge", "learning"],
      2,
      1
    );
    // 插件恢复后仍在 daily 之后、learning 之前
    expect(applySidebarOrder(withCustomGroup, movedWhileHidden).map(s => s.id)).toEqual([
      "daily",
      "plugin:tau.studio:group",
      "learning",
      "knowledge",
    ]);
  });
});
