import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VLProjectUpgradeBatch, VLProjectUpgradeStatus } from "@/types/vibe-learning";
import { desktopLocaleSource } from "@/app/i18n/runtime";
import { notebookTranslator } from "@/features/vibe-learning/i18n";

const boundary = vi.hoisted(() => ({
  status:
    vi.fn<(params: { mainDbName: string; projectId: number }) => Promise<VLProjectUpgradeStatus>>(),
  start: vi.fn(),
  cancel: vi.fn(),
  events: new Map<
    string,
    Set<(_event: unknown, payload: { projectId: number; mainDbName: string }) => void>
  >(),
}));
vi.mock("@/commands/vibe-learning", () => ({
  getVLProjectUpgradeStatus: boundary.status,
  upgradeVLProjectResources: boundary.start,
  cancelVLProjectUpgrade: boundary.cancel,
}));
vi.mock("@/electron", () => ({
  on: (
    name: string,
    handler: (_event: unknown, payload: { projectId: number; mainDbName: string }) => void
  ) => {
    const handlers = boundary.events.get(name) ?? new Set();
    handlers.add(handler);
    boundary.events.set(name, handlers);
  },
  off: (
    name: string,
    handler: (_event: unknown, payload: { projectId: number; mainDbName: string }) => void
  ) => boundary.events.get(name)?.delete(handler),
}));
import { IndexUpgradeDialog } from "../IndexUpgradeDialog";
import { useIndexUpgrade } from "../useIndexUpgrade";
import { getUpgradeGapSignature } from "../upgradeCounts";

function status(batch: VLProjectUpgradeBatch | null = null): VLProjectUpgradeStatus {
  return {
    currentIndexVersion: 2,
    embeddingModel: "embedding",
    cardModel: { modelId: "light", slot: "contentMetadata" },
    batch,
    resources: [1, 2].map(id => ({
      resourceId: id,
      name: `resource-${id}`,
      resourceType: "pdf",
      ready: true,
      indexUpToDate: false,
      hasCard: false,
    })),
  };
}
function batch(
  phase: "queued" | "indexing" | "card" | "completed" | "failed" | "cancelled",
  revision = 1
): VLProjectUpgradeBatch {
  return {
    id: "batch",
    mainDbName: "main",
    projectId: 7,
    revision,
    resources: [1, 2].map(resourceId => ({ resourceId, name: `resource-${resourceId}`, phase })),
  };
}
function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>(done => {
    resolve = done;
  });
  return { promise, resolve };
}
let controller: ReturnType<typeof useIndexUpgrade> | undefined;
let closeDialog: () => void = () => undefined;
let root: Root;
let host: HTMLDivElement;
const resources = [1, 2].map(id => ({ id, name: `resource-${id}`, markdownPath: `${id}.md` }));
function Harness({
  projectId = 7,
  mainDbName = "main.db",
}: {
  projectId?: number;
  mainDbName?: string;
}) {
  const upgrade = useIndexUpgrade(mainDbName, projectId, resources);
  controller = upgrade;
  const [open, setOpen] = useState(true);
  closeDialog = () => setOpen(false);
  return (
    <IndexUpgradeDialog
      open={open}
      onOpenChange={setOpen}
      projectId={projectId}
      mainDbName={mainDbName}
      status={upgrade.status}
      statusError={upgrade.statusError}
      onRefreshStatus={() => upgrade.refreshStatus()}
      onBatchStarted={upgrade.onBatchStarted}
      onStop={upgrade.stop}
    />
  );
}
function control() {
  if (!controller) throw new Error("升级控制器未挂载");
  return controller;
}
async function render(props = {}) {
  await act(async () => {
    root.render(<Harness {...props} />);
  });
}
async function click(element: HTMLElement | null) {
  if (!element) throw new Error("控件不存在");
  await act(async () => {
    element.click();
  });
}
function startButton(amount = resources.length) {
  const label = notebookTranslator.t("upgrade.start", { amount });
  return (
    [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
      button => button.textContent?.trim() === label
    ) ?? null
  );
}
function checkboxFor(name: string) {
  return (
    [...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find(input =>
      input.closest("label")?.textContent?.includes(name)
    ) ?? null
  );
}
function emit() {
  for (const handler of boundary.events.get("vibe-learning-upgrade-status-change") ?? [])
    handler(undefined, { projectId: 7, mainDbName: "main" });
}
beforeEach(() => {
  boundary.events.clear();
  boundary.status.mockReset();
  boundary.start.mockReset();
  boundary.cancel.mockReset();
  boundary.status.mockImplementation(async () => status());
  boundary.cancel.mockResolvedValue({ cancelledIndexCount: 0, cancelledCardCount: 1 });
  boundary.start.mockResolvedValue({
    queuedIndexIds: [1, 2],
    queuedCardOnlyIds: [],
    skippedIds: [],
    batch: batch("queued"),
  });
  desktopLocaleSource.setLocale("zh-CN");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  controller = undefined;
  vi.restoreAllMocks();
});

describe("Notebook 升级配置和批次交互", () => {
  it("父级重新渲染和后台覆盖率变化不重复查询或重置手工配置", async () => {
    await render();
    const settledCalls = boundary.status.mock.calls.length;
    await render();
    expect(boundary.status.mock.calls.length).toBe(settledCalls);
    await click(document.querySelector<HTMLInputElement>('input[type="radio"][value="all"]'));
    await click(document.querySelector<HTMLButtonElement>("button[aria-controls]"));
    expect(document.querySelector("button[aria-controls]")?.getAttribute("aria-expanded")).toBe(
      "true"
    );
    await click(checkboxFor("resource-2"));
    const includeCards = [
      ...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
    ].find(input => !input.closest("label")?.textContent?.includes("resource-"));
    await click(includeCards ?? null);
    const next = status();
    next.resources[0] = { ...next.resources[0], indexUpToDate: true, hasCard: true };
    boundary.status.mockResolvedValue(next);
    await act(async () => {
      emit();
    });
    expect(document.querySelector<HTMLInputElement>('input[value="all"]')?.checked).toBe(true);
    expect(document.querySelector("button[aria-controls]")?.getAttribute("aria-expanded")).toBe(
      "true"
    );
    expect(checkboxFor("resource-2")?.checked).toBe(false);
    expect(includeCards?.checked).toBe(false);
    await click(startButton(1));
    expect(boundary.start).toHaveBeenCalledWith(
      expect.objectContaining({
        indexResourceIds: [1],
        cardResourceIds: [],
        forceCardRefresh: true,
      })
    );
  });

  it("提交后的首个快照尚未返回时仍显示批次，停止后保留运行进度", async () => {
    await render();
    const waiting = deferred<VLProjectUpgradeStatus>();
    boundary.status.mockReturnValue(waiting.promise);
    await click(startButton());
    expect(document.querySelector('[role="progressbar"]')).not.toBeNull();
    expect(control().status?.batch?.resources.every(item => item.phase === "queued")).toBe(true);
    const running = batch("card", 2);
    waiting.resolve(status(running));
    await act(async () => {
      await waiting.promise;
    });
    const stopped = batch("cancelled", 3);
    stopped.resources[0].phase = "card";
    boundary.status.mockResolvedValue(status(stopped));
    await act(async () => {
      await control().stop();
    });
    expect(boundary.cancel).toHaveBeenCalledWith({
      mainDbName: "main.db",
      projectId: 7,
      batchId: "batch",
    });
    expect(document.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("1");
    expect(control().status?.batch?.resources[0].phase).toBe("card");
  });

  it("后台最后一份名片失败事件到达后清除运行态，重新打开也可重试", async () => {
    await render();
    boundary.status.mockResolvedValue(status(batch("card", 2)));
    await click(startButton());
    await act(async () => {
      closeDialog();
    });
    const failed = batch("completed", 3);
    failed.resources[1].phase = "failed";
    boundary.status.mockResolvedValue(status(failed));
    await act(async () => {
      emit();
    });
    expect(control().status?.batch?.resources.map(item => item.phase)).toEqual([
      "completed",
      "failed",
    ]);
    expect(document.querySelector('[role="progressbar"]')).toBeNull();
  });

  it("旧项目和旧资料库的迟到查询不会覆盖新作用域", async () => {
    const old = deferred<VLProjectUpgradeStatus>();
    boundary.status.mockReturnValue(old.promise);
    await render();
    const fresh = status();
    fresh.embeddingModel = "new-library";
    boundary.status.mockResolvedValue(fresh);
    await render({ projectId: 8, mainDbName: "other.db" });
    old.resolve(status());
    await act(async () => {
      await old.promise;
    });
    expect(control().status?.embeddingModel).toBe("new-library");
    expect(boundary.status).toHaveBeenLastCalledWith({ projectId: 8, mainDbName: "other.db" });
  });

  it("同一项目的迟到快照不能回退已完成批次", async () => {
    await render();
    const older = deferred<VLProjectUpgradeStatus>();
    const newer = deferred<VLProjectUpgradeStatus>();
    boundary.status.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    let first: Promise<void>;
    let second: Promise<void>;
    await act(async () => {
      first = control().refreshStatus();
      second = control().refreshStatus();
    });
    newer.resolve(status(batch("completed", 3)));
    await act(async () => {
      await second;
    });
    older.resolve(status(batch("card", 2)));
    await act(async () => {
      await first;
    });
    expect(control().status?.batch?.resources.every(item => item.phase === "completed")).toBe(true);
    await act(async () => {
      control().onBatchStarted(batch("queued", 1));
    });
    expect(control().status?.batch?.resources.every(item => item.phase === "completed")).toBe(true);
  });

  it("状态查询失败保留可恢复错误，重试成功后清除", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    boundary.status.mockRejectedValue(new Error("暂时不可读"));
    await render();
    expect(control().statusError).toBe(true);
    expect(document.querySelector('[role="alert"]')).not.toBeNull();
    expect(warn).toHaveBeenCalled();
    boundary.status.mockResolvedValue(status());
    await act(async () => {
      await control().refreshStatus();
    });
    expect(control().statusError).toBe(false);
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it("关闭记忆忽略资料顺序，升级缺口变化才重新提示", () => {
    const original = status();
    const sorted = { ...original, resources: [...original.resources].reverse() };
    expect(getUpgradeGapSignature(sorted)).toBe(getUpgradeGapSignature(original));
    sorted.resources[0] = { ...sorted.resources[0], hasCard: true };
    expect(getUpgradeGapSignature(sorted)).not.toBe(getUpgradeGapSignature(original));
  });
});
