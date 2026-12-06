import { queryClient } from "@/queryClient";
import type { MediaNoteEntry } from "@/types/media-note";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/stores/useSettingStore", async () => {
  const { create } = await import("zustand");
  return { default: create(() => ({ setting: { database: { active: "a.db" } } })) };
});
const feedback = vi.hoisted(() => ({ undo: undefined as (() => void) | undefined }));
vi.mock("@tau/ui", () => ({
  toast: {
    success: (_label: string, options: { action: { onClick: () => void } }) => {
      feedback.undo = options.action.onClick;
    },
  },
}));

const invoke = vi.fn();
const listeners = new Map<string, (...args: unknown[]) => void>();
let context: typeof import("@/services/command-context");
let settings: (typeof import("@/stores/useSettingStore"))["default"];
let queries: typeof import("@/features/media-notes/queries");
let tracking: typeof import("@/components/MediaNote/useMediaPlaybackTracking");
let root: Root;
let host: HTMLDivElement;
let element: HTMLVideoElement;
let tags: ReturnType<typeof queries.useMediaNoteTagMutations>;
let captured: ReturnType<typeof queries.useMediaNoteMutations>;
const connections = new Map<string, string>();
const states = new Map<string, { position: number; status: string }>();

beforeAll(async () => {
  window.electron = {
    platform: "darwin",
    invoke,
    on: (channel: string, listener: (...args: unknown[]) => void) =>
      listeners.set(channel, listener),
  } as unknown as ElectronAPI;
  context = await import("@/services/command-context");
  settings = (await import("@/stores/useSettingStore")).default;
  queries = await import("@/features/media-notes/queries");
  tracking = await import("@/components/MediaNote/useMediaPlaybackTracking");
});
beforeEach(() => {
  feedback.undo = undefined;
  connections.clear();
  states.clear();
  for (const name of ["a.db", "b.db"]) {
    connections.set(name, name + "-1");
    states.set(name, { position: 0, status: "watching" });
    context.rememberDatabaseConnection({ databaseName: name, connectionId: name + "-1" });
  }
  settings.setState({ setting: { database: { active: "a.db" } } } as never);
  context.rememberDatabaseConnection({ databaseName: "a.db", connectionId: "a.db-1" });
  invoke.mockReset();
  invoke.mockImplementation(
    async (
      channel: string,
      payload: { positionMs?: number; watchStatus?: string; allowAutoComplete?: boolean },
      scope: { toolDatabaseName: string; toolDatabaseConnection: string }
    ) => {
      if (connections.get(scope.toolDatabaseName) !== scope.toolDatabaseConnection)
        throw new Error("DATABASE_CONNECTION_CHANGED");
      const state = states.get(scope.toolDatabaseName);
      if (!state) throw new Error("Unknown library fixture");
      if (channel === "media-note:record-progress") {
        if (payload.positionMs === undefined) throw new Error("Missing position");
        state.position = payload.positionMs;
        const completed = payload.allowAutoComplete !== false;
        if (completed) state.status = "done";
        return {
          watchStatus: state.status,
          autoCompleted: completed,
          lastPositionMs: state.position,
        };
      }
      if (channel === "media-note:batch-update") state.status = payload.watchStatus ?? state.status;
      return { watchStatus: state.status };
    }
  );
  element = document.createElement("video");
  element.currentTime = 95;
  Object.defineProperty(element, "duration", { value: 100, configurable: true });
  Object.defineProperty(element, "readyState", { value: 1, configurable: true });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  queryClient.clear();
});
function Probe({ playing = false, resumeMs }: { playing?: boolean; resumeMs?: number }) {
  tags = queries.useMediaNoteTagMutations();
  captured = queries.useMediaNoteMutations();
  tracking.useMediaPlaybackTracking({
    kind: "video",
    id: 7,
    mediaElement: element,
    enabled: playing,
    resumeMs,
  });
  return null;
}

it("切库后的播放清理与完播撤回仍操作原库，不改新库同号条目", async () => {
  await act(async () => root.render(<Probe playing />));
  await act(async () => {
    element.dispatchEvent(new Event("playing"));
    element.dispatchEvent(new Event("timeupdate"));
  });
  expect(states.get("a.db")).toEqual({ position: 95000, status: "done" });
  const undo = feedback.undo;
  if (!undo) throw new Error("缺少可撤回的完播结果");
  await act(async () => {
    settings.setState({ setting: { database: { active: "b.db" } } } as never);
    context.rememberDatabaseConnection({ databaseName: "b.db", connectionId: "b.db-1" });
    root.unmount();
  });
  await act(async () => undo());
  expect(states.get("a.db")?.status).toBe("watching");
  expect(states.get("b.db")).toEqual({ position: 0, status: "watching" });
});

it("同名资料库被覆盖后，旧写入被拒绝，新连接可正常写入", async () => {
  await act(async () => root.render(<Probe />));
  const old = captured;
  await act(async () => {
    connections.set("a.db", "replacement");
    context.updateDatabaseConnection({ databaseName: "a.db", connectionId: "replacement" });
  });
  await expect(
    old.batchUpdate({ refs: [{ kind: "video", id: 7 }], watchStatus: "archived" })
  ).rejects.toThrow("DATABASE_CONNECTION_CHANGED");
  expect(old.isCurrent()).toBe(false);
  await captured.batchUpdate({ refs: [{ kind: "video", id: 7 }], watchStatus: "done" });
  expect(states.get("a.db")?.status).toBe("done");
});

it("恢复播放位置只执行一次，加载元数据不会自动完成媒体", async () => {
  states.set("a.db", { position: 45000, status: "watching" });
  Object.defineProperty(element, "readyState", { value: 1 });
  await act(async () => root.render(<Probe playing resumeMs={45000} />));
  expect(element.currentTime).toBe(45);
  await act(async () => element.dispatchEvent(new Event("loadedmetadata")));
  expect(states.get("a.db")).toEqual({ position: 45000, status: "watching" });
  element.currentTime = 60;
  await act(async () => root.render(<Probe playing resumeMs={45000} />));
  expect(element.currentTime).toBe(60);
  await act(async () => element.dispatchEvent(new Event("seeked")));
  expect(states.get("a.db")).toEqual({ position: 60000, status: "watching" });
});

it("旧库的草稿标签重命名不会修改新库同名草稿", async () => {
  queries.useMediaDraftTagsStore.setState({ drafts: {} });
  await act(async () => root.render(<Probe />));
  const first = tags;
  first.addDraft("course/backend");
  await act(async () => {
    settings.setState({ setting: { database: { active: "b.db" } } } as never);
    context.rememberDatabaseConnection({ databaseName: "b.db", connectionId: "b.db-1" });
  });
  tags.addDraft("course/backend");
  await first.rename("course", "series");
  expect(queries.useMediaDraftTagsStore.getState().drafts).toEqual({
    "a:a.db-1": ["series/backend"],
    "b:b.db-1": ["course/backend"],
  });
});

it("进度广播仅更新同库同连接条目，不失效完整列表", async () => {
  const shared = await import("../libraryQueries");
  shared.ensureChangedListener();
  const original = {
    kind: "video",
    id: 7,
    title: "asset",
    lastPositionMs: 0,
    watchStatus: "watching",
  } as MediaNoteEntry;
  const current = context.databaseQueryKey(["media-notes", "a.db", "list"], "a.db-1");
  const replaced = context.databaseQueryKey(["media-notes", "a.db", "list"], "replacement");
  queryClient.setQueryData(current, { items: [original], projects: [] });
  queryClient.setQueryData(replaced, { items: [original], projects: [] });
  const notify = listeners.get("media-note:progress");
  if (!notify) throw new Error("Missing media progress listener");
  notify(null, {
    databaseName: "a.db",
    connectionId: "a.db-1",
    progress: {
      kind: "video",
      id: 7,
      lastPositionMs: 42000,
      watchStatus: "watching",
      durationMs: 100000,
      lastOpenTime: 5,
    },
  });
  expect(queryClient.getQueryData(current)).toMatchObject({
    items: [{ title: "asset", lastPositionMs: 42000 }],
  });
  expect(queryClient.getQueryData(replaced)).toMatchObject({ items: [{ lastPositionMs: 0 }] });
  expect(queryClient.getQueryState(current)?.isInvalidated).toBe(false);
});

it("元数据尚未加载就离页时保留原有续播位置", async () => {
  states.set("a.db", { position: 95000, status: "watching" });
  element.currentTime = 0;
  Object.defineProperty(element, "readyState", { value: 0, configurable: true });
  Object.defineProperty(element, "duration", { value: NaN, configurable: true });
  await act(async () => root.render(<Probe playing resumeMs={95000} />));
  await act(async () => root.render(<Probe resumeMs={95000} />));
  expect(states.get("a.db")).toEqual({ position: 95000, status: "watching" });
});

it("只加载元数据但没有播放或定位时，离页不把原有进度归零", async () => {
  states.set("a.db", { position: 95000, status: "watching" });
  element.currentTime = 0;
  await act(async () => root.render(<Probe playing />));
  await act(async () => element.dispatchEvent(new Event("loadedmetadata")));
  await act(async () => root.render(<Probe />));
  expect(states.get("a.db")).toEqual({ position: 95000, status: "watching" });
});

it("播放器换源后不把旧来源的播放标记带入新元数据上报", async () => {
  await act(async () => root.render(<Probe playing />));
  await act(async () => {
    element.dispatchEvent(new Event("playing"));
    element.dispatchEvent(new Event("timeupdate"));
  });
  const undo = feedback.undo;
  if (!undo) throw new Error("缺少完播撤回动作");
  await act(async () => undo());
  element.currentTime = 0;
  await act(async () => {
    element.dispatchEvent(new Event("emptied"));
    element.dispatchEvent(new Event("loadedmetadata"));
  });
  expect(states.get("a.db")).toEqual({ position: 95000, status: "watching" });
});
