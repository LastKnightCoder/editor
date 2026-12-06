import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MediaNoteEntry } from "@/types/media-note";

const io = vi.hoisted(() => ({
  audio: vi.fn(),
  convert: vi.fn(),
  context: vi.fn(),
  save: vi.fn(),
}));
vi.mock("@/commands/audio-peaks", () => ({ getAudioPeaks: io.audio }));
vi.mock("@/commands/file", () => ({ convertFileSrc: io.convert }));
vi.mock("@/commands/media-note", () => ({ saveMediaNoteCover: io.save }));
vi.mock("@/commands/library-storage", () => ({ readLibraryFileContext: io.context }));
vi.mock("@/components/MediaNote/libraryQueries", () => ({ invalidateMediaNotes: () => undefined }));
vi.mock("@/stores/useSettingStore", async () => {
  const { create } = await import("zustand");
  return { default: create(() => ({ setting: { database: { active: "A" } } })) };
});
import settings from "@/stores/useSettingStore";
import { rememberDatabaseConnection, updateDatabaseConnection } from "@/services/command-context";
import { requestVideoCoverExtraction, useAudioCardPeaks, useCoverImageUrl } from "../mediaCovers";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => {
    resolve = done;
  });
  return { promise, resolve };
}
let root: Root;
let host: HTMLDivElement;
let entry: MediaNoteEntry;
let peaks: number[] | null;
let cover: string;
function Audio({ item }: { item: MediaNoteEntry }) {
  const result = useAudioCardPeaks(item);
  peaks = result.peaks;
  return <div ref={result.ref} />;
}
function Cover({ revision }: { revision: string }) {
  cover = useCoverImageUrl("/cached/1.webp", revision);
  return null;
}
function activate(databaseName: string) {
  rememberDatabaseConnection({ databaseName, connectionId: `${databaseName}-1` });
  settings.setState(state => ({
    setting: { ...state.setting, database: { ...state.setting.database, active: databaseName } },
  }));
}
beforeEach(() => {
  activate("A");
  io.audio.mockReset();
  io.convert.mockReset();
  io.save.mockReset();
  io.context.mockReset().mockImplementation(async scope => ({
    ...scope,
    directory: `/library/${scope.databaseName}`,
    home: "/home",
    locationId: scope.connectionId,
  }));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  peaks = null;
  cover = "";
  entry = {
    key: "audio:1",
    kind: "audio",
    id: 1,
    title: "recording",
    author: "",
    venue: "",
    memo: "",
    tags: [],
    watchStatus: "unwatched",
    prevWatchStatus: "watching",
    durationMs: null,
    lastPositionMs: 0,
    lastOpenTime: null,
    createTime: 1,
    updateTime: 1,
    sourceKind: "recording",
    sourceLabel: "",
    sourcePath: "~/.editor/resources/take.webm",
    sourceMissing: false,
    coverPath: "",
    contentHash: "",
    transcriptStatus: "none",
    noteCount: 0,
    speakers: [],
    linkedProjects: [],
    metaInfo: { type: "recording", resourcePath: "~/.editor/resources/take.webm" },
  };
});
afterEach(async () => {
  await act(async () => {
    activate("cleanup");
    root.unmount();
  });
  host.remove();
  vi.restoreAllMocks();
});

it("两库同号同资源引用分别读取原库文件，迟到结果不覆盖新库波形", async () => {
  const a = deferred<{ peaks: number[] }>(),
    b = deferred<{ peaks: number[] }>();
  io.audio.mockImplementation(path => (path.includes("/A/") ? a.promise : b.promise));
  await act(async () => root.render(<Audio item={entry} />));
  await vi.waitFor(() => expect(io.audio).toHaveBeenCalledWith("/library/A/resources/take.webm"));
  await act(async () => activate("B"));
  await vi.waitFor(() => expect(io.audio).toHaveBeenCalledWith("/library/B/resources/take.webm"));
  await act(async () => {
    a.resolve({ peaks: [0.1, 0.2] });
  });
  expect(peaks).toBeNull();
  await act(async () => {
    b.resolve({ peaks: [0.8, 0.9] });
  });
  expect(peaks).toEqual([0.8, 0.9]);
});

it("换源后峰值读取失败时清空旧波形", async () => {
  io.audio.mockResolvedValueOnce({ peaks: [0.2, 0.8] }).mockResolvedValueOnce(null);
  await act(async () => root.render(<Audio item={entry} />));
  expect(peaks).toEqual([0.2, 0.8]);
  const changed = {
    ...entry,
    sourcePath: "/missing.wav",
    sourceKind: "local" as const,
    metaInfo: { type: "local" as const, filePath: "/missing.wav" },
  };
  await act(async () => root.render(<Audio item={changed} />));
  expect(peaks).toBeNull();
});

it("连接换代丢弃迟到 URL，原路径封面重抽后使用新的请求地址", async () => {
  const old = deferred<string>(),
    current = deferred<string>();
  io.convert
    .mockReturnValueOnce(old.promise)
    .mockReturnValueOnce(current.promise)
    .mockResolvedValue("https://resource.test/1.webp");
  await act(async () => root.render(<Cover revision="one" />));
  await act(async () => updateDatabaseConnection({ databaseName: "A", connectionId: "A-2" }));
  await act(async () => {
    old.resolve("https://old.test/1.webp");
  });
  expect(cover).toBe("");
  await act(async () => {
    current.resolve("https://resource.test/1.webp");
  });
  const previous = cover;
  expect(new URL(previous).hostname).toBe("resource.test");
  await act(async () => root.render(<Cover revision="two" />));
  expect(cover).not.toBe(previous);
  expect(new URL(cover).pathname).toBe(new URL(previous).pathname);
});

it("切库中止正在抽帧的视频并释放媒体资源，旧库不保存封面", async () => {
  const videos: HTMLVideoElement[] = [];
  const create = document.createElement.bind(document);
  vi.spyOn(document, "createElement").mockImplementation(((tag: string) => {
    const element = create(tag);
    if (tag === "video") videos.push(element as HTMLVideoElement);
    return element;
  }) as typeof document.createElement);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
  io.convert.mockResolvedValue("https://resource.test/source.mp4");
  const video = {
    ...entry,
    kind: "video" as const,
    key: "video:1",
    sourceKind: "local" as const,
    sourcePath: "/source.mp4",
    metaInfo: { type: "local" as const, filePath: "/source.mp4" },
  };
  expect(requestVideoCoverExtraction(video)).toBe(true);
  await vi.waitFor(() => expect(videos).toHaveLength(1));
  activate("B");
  await vi.waitFor(() => expect(videos[0].getAttribute("src")).toBeNull());
  expect(videos[0].onseeked).toBeNull();
  expect(videos[0].onloadedmetadata).toBeNull();
  expect(io.save).not.toHaveBeenCalled();
});
