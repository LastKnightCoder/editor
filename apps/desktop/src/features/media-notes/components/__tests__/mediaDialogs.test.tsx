import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { MediaNoteEntry } from "@/types/media-note";
import { mediaNoteT } from "@/components/MediaNote/binding";

vi.mock("@/stores/useSettingStore", async () => {
  const { create } = await import("zustand");
  return { default: create(() => ({ setting: { database: { active: "dialogs.db" } } })) };
});
let Info: (typeof import("../MediaInfoDialog"))["MediaInfoDialog"];
let Delete: (typeof import("../MediaDeleteDialog"))["MediaDeleteDialog"];
let root: Root;
let host: HTMLDivElement;
let entry: MediaNoteEntry;
let stored: MediaNoteEntry;
let impactFails: boolean;
let deleted: boolean;

beforeAll(async () => {
  window.electron = {
    platform: "darwin",
    on: () => undefined,
    invoke: async (channel: string, payload: { patch?: object }) => {
      if (channel === "media-note:patch-meta") {
        stored = { ...stored, ...payload.patch };
        return stored;
      }
      if (channel === "media-note:delete-impact") {
        if (impactFails) throw new Error("query unavailable");
        return { linkedProjects: [], noteCount: 0, sharedNotes: 0, references: 0 };
      }
      if (channel === "media-note:delete-batch") {
        deleted = true;
        return { deleted: 1 };
      }
      return undefined;
    },
  } as unknown as ElectronAPI;
  const { rememberDatabaseConnection } = await import("@/services/command-context");
  rememberDatabaseConnection({ databaseName: "dialogs.db", connectionId: "dialogs-1" });
  Info = (await import("../MediaInfoDialog")).MediaInfoDialog;
  Delete = (await import("../MediaDeleteDialog")).MediaDeleteDialog;
});
beforeEach(() => {
  entry = {
    key: "video:1",
    kind: "video",
    id: 1,
    title: "Original",
    author: "",
    venue: "",
    memo: "",
    tags: [],
    watchStatus: "watching",
    prevWatchStatus: "watching",
    durationMs: 100000,
    lastPositionMs: 0,
    lastOpenTime: null,
    createTime: 1,
    updateTime: 1,
    sourceKind: "remote",
    sourceLabel: "",
    sourcePath: "https://example.com/a.mp4",
    sourceMissing: false,
    coverPath: "",
    contentHash: "",
    transcriptStatus: "none",
    noteCount: 0,
    speakers: [],
    linkedProjects: [],
    metaInfo: { type: "remote", url: "https://example.com/a.mp4" },
  };
  stored = entry;
  impactFails = false;
  deleted = false;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});
const button = (label: string) => {
  const found = [...document.querySelectorAll("button")].find(
    item => item.textContent?.trim() === label
  );
  if (!found) throw new Error("Missing dialog action");
  return found;
};

it("后台进度和状态更新不覆盖信息草稿，保存仅修改用户编辑过的字段", async () => {
  await act(async () =>
    root.render(<Info entry={entry} open tree={[]} onOpenChange={() => undefined} />)
  );
  const input = document.querySelector<HTMLInputElement>("input");
  if (!input) throw new Error("Missing title field");
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  if (!setValue) throw new Error("Missing native input setter");
  await act(async () => {
    setValue.call(input, "My draft");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  stored = { ...entry, watchStatus: "done", lastPositionMs: 95000 };
  await act(async () =>
    root.render(<Info entry={stored} open tree={[]} onOpenChange={() => undefined} />)
  );
  expect(input.value).toBe("My draft");
  await act(async () => button(mediaNoteT("library.info.save")).click());
  expect(stored).toMatchObject({ title: "My draft", watchStatus: "done", lastPositionMs: 95000 });
});

it("删除影响查询失败时禁止确认，重试成功后才允许删除", async () => {
  impactFails = true;
  await act(async () =>
    root.render(<Delete entries={[entry]} open onOpenChange={() => undefined} />)
  );
  await act(async () => {
    await vi.waitFor(() =>
      expect(button(mediaNoteT("library.delete.confirm")).disabled).toBe(true)
    );
  });
  button(mediaNoteT("library.delete.confirm")).click();
  expect(deleted).toBe(false);
  impactFails = false;
  await act(async () => button(mediaNoteT("library.retry")).click());
  await act(async () => {
    await vi.waitFor(() =>
      expect(button(mediaNoteT("library.delete.confirm")).disabled).toBe(false)
    );
  });
  await act(async () => button(mediaNoteT("library.delete.confirm")).click());
  expect(deleted).toBe(true);
});
