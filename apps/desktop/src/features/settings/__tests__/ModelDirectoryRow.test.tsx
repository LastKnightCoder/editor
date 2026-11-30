import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { UiProvider } from "@tau/ui";
import { ModelDirectoryRow } from "../components/ModelDirectoryRow";
import { modelStorageText as t } from "../components/model-storage.i18n";
import type {
  ModelStorageInspection,
  ModelStorageProgress,
  ModelStorageResult,
  ModelStorageSnapshot,
} from "@/commands/contracts/model-storage";

const boundary = vi.hoisted(() => ({
  read: vi.fn(),
  inspect: vi.fn(),
  change: vi.fn(),
  open: vi.fn(),
  openRetained: vi.fn(),
  dismissRetained: vi.fn(),
  pick: vi.fn(),
  refresh: vi.fn(),
  changed: undefined as undefined | ((value: { kind: string; directory: string }) => void),
  progress: undefined as undefined | ((value: ModelStorageProgress) => void),
}));
vi.mock("@/commands/extra", () => ({ selectDirectoryWithDialog: boundary.pick }));
vi.mock("@/commands/model-storage", () => ({
  readModelStorage: boundary.read,
  inspectModelStorage: boundary.inspect,
  changeModelStorage: boundary.change,
  openModelStorage: boundary.open,
  openRetainedModelStorage: boundary.openRetained,
  dismissRetainedModelStorage: boundary.dismissRetained,
  onModelStorageChanged: (callback: typeof boundary.changed) => {
    boundary.changed = callback;
    return () => {
      boundary.changed = undefined;
    };
  },
  onModelStorageProgress: (callback: typeof boundary.progress) => {
    boundary.progress = callback;
    return () => {
      boundary.progress = undefined;
    };
  },
}));
const snapshot = (directory: string): ModelStorageResult<ModelStorageSnapshot> => ({
  success: true,
  data: {
    kind: "embedding",
    directory,
    available: true,
    models: ["bge-m3"],
    busy: false,
    operation: null,
    totalBytes: 100,
    freeBytes: 1000,
    retainedDirectories: [],
  },
});
const inspection: ModelStorageResult<ModelStorageInspection> = {
  success: true,
  data: {
    directory: "/original",
    target: "/new folder",
    models: ["bge-m3"],
    sourceModels: ["bge-m3"],
    totalBytes: 100,
    copyBytes: 0,
    targetFreeBytes: 1000,
    conflicts: [],
  },
};
let container: HTMLDivElement;
let root: Root;
const button = (key: Parameters<typeof t>[0]) => {
  const result = [...document.querySelectorAll("button")].find(
    node => node.textContent === t(key, { noun: "", name: "" })
  );
  if (!result) throw new Error("目录动作入口不可用：" + key);
  return result;
};
const chooseMove = () => {
  const input = document.querySelector<HTMLInputElement>('input[value="move"]');
  if (!input) throw new Error("迁移选项不可用");
  input.click();
};
const render = () =>
  act(async () =>
    root.render(
      <UiProvider>
        <ModelDirectoryRow kind="embedding" currentModel="bge-m3" onRefresh={boundary.refresh} />
      </UiProvider>
    )
  );
beforeEach(() => {
  vi.clearAllMocks();
  boundary.read.mockResolvedValue(snapshot("/original"));
  boundary.inspect.mockResolvedValue(inspection);
  boundary.pick.mockResolvedValue("/new folder");
  boundary.change.mockResolvedValue({
    success: true,
    data: { directory: "/new folder", retainedDirectories: [] },
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
});

it("选用已有目录时等待主进程确认，成功后刷新模型而不发起迁移", async () => {
  await render();
  await act(async () => button("ui.change").click());
  boundary.read.mockResolvedValue(snapshot("/new folder"));
  await act(async () => button("action.use").click());
  expect(boundary.change).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "embedding",
      directory: "/original",
      target: "/new folder",
      mode: "use",
    })
  );
  expect(container.textContent).toContain("/new folder");
  expect(boundary.refresh).toHaveBeenCalled();
});

it("迁移时禁用重复动作并展示实际进度，失败后可重试且保留原目录", async () => {
  let finish!: (value: unknown) => void;
  boundary.change.mockReturnValueOnce(
    new Promise(resolve => {
      finish = resolve;
    })
  );
  await render();
  await act(async () => button("ui.change").click());
  await act(async () => chooseMove());
  await act(async () => button("action.move").click());
  expect(button("ui.change").disabled).toBe(true);
  expect(boundary.change).toHaveBeenCalledWith(expect.objectContaining({ mode: "move" }));
  await act(async () =>
    boundary.progress?.({
      id: "copy",
      kind: "embedding",
      phase: "copying",
      copiedBytes: 512 * 1024 ** 2,
      totalBytes: 2 * 1024 ** 3,
    })
  );
  expect(document.body.textContent).toContain("512 MB / 2.0 GB");
  await act(async () => finish({ success: false, code: "conflict", error: "model collision" }));
  expect(button("ui.change").disabled).toBe(false);
  expect(document.querySelector('[role="dialog"] [role="alert"]')).not.toBeNull();
  expect(container.textContent).toContain("/original");
  await act(async () => button("action.retry").click());
  expect(boundary.change).toHaveBeenCalledTimes(2);
});

it("取消系统目录选择不更改模型位置", async () => {
  boundary.pick.mockResolvedValue(null);
  await render();
  await act(async () => button("ui.change").click());
  expect(boundary.inspect).not.toHaveBeenCalled();
  expect(boundary.change).not.toHaveBeenCalled();
  expect(container.textContent).toContain("/original");
});

it("迁移窗口可以关闭，后台任务继续并在完成后刷新目录", async () => {
  let finish!: (value: unknown) => void;
  boundary.change.mockReturnValueOnce(
    new Promise(resolve => {
      finish = resolve;
    })
  );
  await render();
  await act(async () => button("ui.change").click());
  await act(async () => chooseMove());
  await act(async () => button("action.move").click());
  await act(async () => button("action.background").click());
  expect(boundary.change).toHaveBeenCalledTimes(1);
  boundary.read.mockResolvedValue(snapshot("/new folder"));
  await act(async () =>
    finish({ success: true, data: { directory: "/new folder", retainedDirectories: [] } })
  );
  expect(container.textContent).toContain("/new folder");
  expect(boundary.refresh).toHaveBeenCalled();
});

it("旧读取迟到时不能覆盖另一窗口刚提交的新目录", async () => {
  let finish!: (value: ModelStorageResult<ModelStorageSnapshot>) => void;
  boundary.read.mockReturnValueOnce(
    new Promise(resolve => {
      finish = resolve;
    })
  );
  await render();
  boundary.read.mockResolvedValue(snapshot("/new folder"));
  await act(async () => boundary.changed?.({ kind: "embedding", directory: "/new folder" }));
  await act(async () => finish(snapshot("/original")));
  expect(container.textContent).toContain("/new folder");
  expect(container.textContent).not.toContain("/original");
});
