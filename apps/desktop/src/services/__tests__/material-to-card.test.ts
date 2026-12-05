import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "@tau/ui";

const mocks = vi.hoisted(() => ({
  createScopedCard: vi.fn(),
  recordLineage: vi.fn(),
  resolveMaterials: vi.fn(),
  publishCardEvent: vi.fn(),
  databaseName: "main",
}));
vi.mock("@/commands/card", () => ({ createScopedCard: mocks.createScopedCard }));
vi.mock("@/commands/lineage", () => ({ recordLineage: mocks.recordLineage }));
vi.mock("../open-material", () => ({ resolveMaterials: mocks.resolveMaterials }));
vi.mock("../open-content", () => ({ openEntity: vi.fn() }));
vi.mock("../page-navigation", () => ({
  getPageNavigation: () => ({ navigator: { current: () => ({ key: "pdf-detail" }) } }),
}));
vi.mock("@/utils/event-bus/card-event-bus", () => ({
  defaultCardEventBus: { createEditor: () => ({ publishCardEvent: mocks.publishCardEvent }) },
}));
vi.mock("@/utils/markdown", () => ({ importFromMarkdown: (md: string) => [{ md }] }));
vi.mock("@/utils/helper", () => ({ getContentLength: () => 3 }));
vi.mock("@/stores/useSettingStore", () => ({
  default: { getState: () => ({ setting: { database: { active: mocks.databaseName } } }) },
}));

import {
  convertMaterialToCard,
  createCardFromMaterial,
  materialCardMarkdown,
} from "../material-to-card";
import { currentCommandScope, rememberDatabaseConnection } from "../command-context";
import { openEntity } from "../open-content";
import { useShellStore } from "@/app/shellStore";
import { PLUGIN_DOCK_ID, registerPluginDockGuard } from "@/app/pluginDock";

beforeEach(() => {
  vi.resetAllMocks();
  mocks.databaseName = "main";
  rememberDatabaseConnection({ databaseName: "main", connectionId: "main-connection" });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("外部材料转为卡片（E4）", () => {
  it.each(["切库", "拒绝离开"])(
    "等待右栏离开确认期间%s，不打开卡片或绕过守卫跳整页",
    async mode => {
      vi.stubGlobal("electron", { ...window.electron, windowRole: "main" });
      const success = vi.spyOn(toast, "success").mockReturnValue(1);
      vi.spyOn(toast, "error").mockReturnValue(2);
      mocks.resolveMaterials.mockResolvedValue([{ quote: "原文", note: "", meta: "来源" }]);
      mocks.createScopedCard.mockResolvedValue({ id: 42 });
      const shell = useShellStore.getState();
      shell.showAssist(PLUGIN_DOCK_ID);
      const previous = useShellStore.getState().assistStack;
      const approval = Promise.withResolvers<boolean>();
      const started = Promise.withResolvers<void>();
      const release = registerPluginDockGuard(() => {
        started.resolve();
        return approval.promise;
      });
      try {
        await convertMaterialToCard({ kind: "pdf-annotation", id: 5 }, { preferDock: true });
        const action = success.mock.calls.at(-1)?.[1]?.action;
        if (!action || typeof action !== "object") throw new Error("缺少打开动作");
        const opened = action.onClick?.();
        await started.promise;
        if (mode === "切库") mocks.databaseName = "other";
        approval.resolve(mode === "切库");
        await opened;
        if (mode === "拒绝离开") expect(toast.error).toHaveBeenCalled();
        expect(useShellStore.getState().assistStack).toEqual(previous);
        expect(openEntity).not.toHaveBeenCalled();
      } finally {
        release();
        useShellStore.getState().hideAssist();
      }
    }
  );
  it("材料读取期间切库或取消，不创建卡片", async () => {
    let finish!: (value: unknown[]) => void;
    mocks.resolveMaterials.mockImplementation(
      () =>
        new Promise(resolve => {
          finish = resolve;
        })
    );
    const controller = new AbortController();
    const pending = createCardFromMaterial(
      { kind: "excerpt", id: 3 },
      { databaseName: "main", signal: controller.signal }
    );
    const rejected = expect(pending).rejects.toThrow();
    mocks.databaseName = "other";
    controller.abort();
    finish([{ quote: "原文", note: "", meta: "来源" }]);
    await rejected;
    expect(mocks.createScopedCard).not.toHaveBeenCalled();
    expect(mocks.recordLineage).not.toHaveBeenCalled();
  });

  it("读取材料期间同名库重连，不在新连接上建卡", async () => {
    let finish!: (value: unknown[]) => void;
    mocks.resolveMaterials.mockImplementation(
      () =>
        new Promise(resolve => {
          finish = resolve;
        })
    );
    const pending = createCardFromMaterial({ kind: "pdf-annotation", id: 7 });
    const rejected = expect(pending).rejects.toThrow("数据库连接已切换");
    rememberDatabaseConnection({ databaseName: "main", connectionId: "reconnected-main" });
    finish([{ quote: "原库摘录", note: "", meta: "来源" }]);
    await rejected;
    expect(mocks.createScopedCard).not.toHaveBeenCalled();
    expect(mocks.recordLineage).not.toHaveBeenCalled();
  });

  it("创建已提交后切库，谱系仍关联原库且不通知新工作区", async () => {
    mocks.resolveMaterials.mockResolvedValue([{ quote: "原文", note: "", meta: "来源" }]);
    let finish!: (value: unknown) => void;
    let started!: () => void;
    const began = new Promise<void>(resolve => {
      started = resolve;
    });
    const scopes: unknown[] = [];
    mocks.createScopedCard.mockImplementation(() => {
      scopes.push(currentCommandScope()?.databaseName);
      started();
      return new Promise(resolve => {
        finish = resolve;
      });
    });
    mocks.recordLineage.mockImplementation(async () => {
      scopes.push(currentCommandScope()?.databaseName);
    });
    const controller = new AbortController();
    const pending = createCardFromMaterial(
      { kind: "excerpt", id: 3 },
      { databaseName: "main", signal: controller.signal }
    );
    await began;
    mocks.databaseName = "other";
    controller.abort();
    finish({ id: 42 });
    await pending;
    expect(scopes).toEqual(["main", "main"]);
    expect(mocks.publishCardEvent).not.toHaveBeenCalled();
  });
  it("引用块原文 + 想法 + 出处", () => {
    expect(
      materialCardMarkdown({
        quote: "第一段\n  第二段",
        note: "我的想法",
        meta: "PDF · 论文.pdf · 第 3 页",
      })
    ).toBe("> 第一段\n> 第二段\n\n我的想法\n\n—— PDF · 论文.pdf · 第 3 页");
    expect(materialCardMarkdown({ quote: "只有原文", note: "", meta: "网页 · a.com" })).toBe(
      "> 只有原文\n\n—— 网页 · a.com"
    );
  });

  it("建文献卡片并记谱系 excerpt_of", async () => {
    mocks.resolveMaterials.mockResolvedValue([{ quote: "原文", note: "", meta: "出处" }]);
    mocks.createScopedCard.mockResolvedValue({ id: 42 });
    await createCardFromMaterial({ kind: "pdf-annotation", id: 5 });

    expect(mocks.createScopedCard).toHaveBeenCalledWith(
      "main",
      expect.objectContaining({ content: [{ md: "> 原文\n\n—— 出处" }] })
    );
    expect(mocks.recordLineage).toHaveBeenCalledWith({
      src: { kind: "pdf-annotation", id: 5 },
      dst: { kind: "card", id: 42 },
      relation: "excerpt_of",
    });
    expect(mocks.publishCardEvent).toHaveBeenCalledWith("card:created", { id: 42 });
  });

  it("没有文字的材料（如无批注的区域截图）不建卡", async () => {
    mocks.resolveMaterials.mockResolvedValue([{ quote: "", note: "", meta: "出处" }]);
    await expect(createCardFromMaterial({ kind: "pdf-annotation", id: 6 })).rejects.toThrow();
    expect(mocks.createScopedCard).not.toHaveBeenCalled();
  });
});
