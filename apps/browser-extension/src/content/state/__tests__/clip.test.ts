import { beforeEach, expect, it, vi } from "vitest";
import type { ClipStartResult, ClipTargetsResult } from "@tau/shared/browser-companion";
import { PageClip, type ClipSubmitOptions } from "../clip";
import { getState, initialClip, setState } from "../store";
import type { BackgroundBridge } from "../../bridge";

vi.mock("../../../shared/chrome-storage", () => ({ storageGet: async () => undefined }));
vi.mock("../../clip.i18n", () => ({ clipTranslator: { t: (key: string) => key } }));
const targets: ClipTargetsResult = {
  contextId: "scope",
  tasks: [],
  hasLlmModel: false,
  projects: [],
  notebooks: [],
  articleTags: [],
  cardTags: [],
  archives: [],
};
const options: ClipSubmitOptions = {
  title: "Page",
  target: "card",
  engine: "llm",
  translateToChinese: false,
  syncNotes: false,
  downloadImages: false,
};
beforeEach(() => {
  document.body.innerHTML = "<article><p>正文</p></article>";
  setState({ status: { state: "ready" }, clip: initialClip(), annotations: [] });
});

it("受理前拒绝重复保存，先到的完成事件不能被迟到的受理响应复活", async () => {
  let resolve!: (result: ClipStartResult) => void;
  let taskId = "";
  const rpc = vi.fn((_method, params) => {
    taskId = params.taskId;
    return new Promise<ClipStartResult>(done => {
      resolve = done;
    });
  });
  const page = new PageClip({ rpc } as unknown as BackgroundBridge);
  page.setPage("https://page.test/a");
  setState({ clip: { ...initialClip(), targets } });
  const saving = page.submit(options);
  expect(await page.submit(options)).toBeNull();
  const archive = { target: "card" as const, entityId: 1, title: "", createdAt: 1, updatedAt: 1 };
  page.onEvent({ taskId, url: "https://page.test/a", type: "done", archive });
  resolve({ status: "running", taskId });
  await saving;
  expect(rpc).toHaveBeenCalledTimes(1);
  expect(getState().clip.running).toBeNull();
  expect(getState().clip.lastArchive?.entityId).toBe(1);
  expect(getState().clip.submitting).toBe(false);
});

it("切页后的旧响应和其他任务的事件不能覆盖新页", async () => {
  let resolve!: (result: ClipStartResult) => void;
  const page = new PageClip({
    rpc: () =>
      new Promise<ClipStartResult>(done => {
        resolve = done;
      }),
  } as unknown as BackgroundBridge);
  page.setPage("https://page.test/a");
  setState({ clip: { ...initialClip(), targets } });
  const saving = page.submit(options);
  page.setPage("https://page.test/b");
  resolve({ status: "running", taskId: "old" });
  await saving;
  page.onEvent({
    taskId: "unknown",
    url: "https://page.test/b",
    type: "error",
    error: "old error",
  });
  expect(getState().clip.running).toBeNull();
  expect(getState().clip.error).toBeNull();
});

it("受理期间目标快照换库，旧库完成事件和响应不能污染新库状态", async () => {
  let finish!: (result: ClipStartResult) => void;
  let requestId = "";
  const page = new PageClip({
    rpc: (method: string, payload: { taskId?: string }) => {
      if (method === "clip.targets")
        return Promise.resolve({ ...targets, contextId: "new-library" });
      requestId = payload.taskId ?? "";
      return new Promise<ClipStartResult>(resolve => {
        finish = resolve;
      });
    },
  } as unknown as BackgroundBridge);
  page.setPage("https://page.test/a");
  setState({ clip: { ...initialClip(), targets } });
  const saving = page.submit(options);
  await page.loadTargets();
  page.onEvent({
    taskId: requestId,
    url: "https://page.test/a",
    type: "done",
    archive: { target: "card", entityId: 999, title: "old", createdAt: 1, updatedAt: 1 },
  });
  finish({ status: "running", taskId: requestId });
  await saving;
  expect(getState().clip.targets?.contextId).toBe("new-library");
  expect(getState().clip.targets?.archives).toEqual([]);
  expect(getState().clip.lastArchive).toBeNull();
  expect(getState().clip.running).toBeNull();
  expect(getState().clip.submitting).toBe(false);
});
