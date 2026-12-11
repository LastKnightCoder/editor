import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useSuggestionFocus } from "../actions";
import { openSuggestionTarget } from "../target";

const mocks = vi.hoisted(() => ({
  getProjectItemById: vi.fn(),
  getVideoNoteItemById: vi.fn(),
  getAudioNoteItemById: vi.fn(),
  openPage: vi.fn(),
  error: vi.fn(),
  currentPage: { key: "project-detail", params: { id: 7, itemId: 88 } } as {
    key: string;
    params: Record<string, unknown>;
  },
}));
vi.mock("@tau/ui", () => ({ toast: { info: vi.fn(), error: mocks.error } }));
vi.mock("@/commands/project", () => ({ getProjectItemById: mocks.getProjectItemById }));
vi.mock("@/commands/video-note-item", () => ({ getVideoNoteItemById: mocks.getVideoNoteItemById }));
vi.mock("@/commands/audio-notes", () => ({ getAudioNoteItemById: mocks.getAudioNoteItemById }));
vi.mock("@/services/page-navigation", () => ({
  openPage: mocks.openPage,
  getPageNavigation: () => ({ navigator: { current: () => mocks.currentPage } }),
}));
vi.mock("@/stores/useSettingStore", () => ({
  default: { getState: () => ({ setting: { database: { active: "main" } } }) },
}));
vi.mock("@/services/content-editing/follow-up", () => ({}));

const video = { kind: "video-note-item" as const, id: 42, videoNoteId: 9 };
const audio = { kind: "audio-note-item" as const, id: 55, audioNoteId: 12 };
const projectItem = { projectItemType: "video-note", refId: 9 };

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  useSuggestionFocus.getState().clear();
  mocks.currentPage = { key: "project-detail", params: { id: 7, itemId: 88 } };
  mocks.openPage.mockImplementation((key: string, params: Record<string, unknown>) => {
    mocks.currentPage = { key, params };
  });
});
afterEach(() => {
  useSuggestionFocus.getState().clear();
  vi.clearAllTimers();
  vi.useRealTimers();
});

it.each(["first", "second"])(
  "连续点击媒体建议时，只提交最后一次导航和焦点（%s 先返回）",
  async order => {
    let first!: (item: typeof projectItem) => void;
    let second!: (item: typeof projectItem) => void;
    mocks.getProjectItemById
      .mockReturnValueOnce(new Promise(resolve => (first = resolve)))
      .mockReturnValueOnce(new Promise(resolve => (second = resolve)));
    const pendingFirst = openSuggestionTarget(video, "suggestion-a");
    const pendingSecond = openSuggestionTarget(audio, "suggestion-b");
    if (order === "first") {
      first(projectItem);
      await pendingFirst;
      second(projectItem);
    } else {
      second(projectItem);
      await pendingSecond;
      first(projectItem);
    }
    await Promise.all([pendingFirst, pendingSecond]);
    expect(mocks.openPage.mock.calls.map(([key]) => key)).toEqual(["audio-note-detail"]);
    expect(mocks.currentPage.params.audioNoteItemId).toBe(55);
    expect(useSuggestionFocus.getState().focused?.id).toBe("suggestion-b");
  }
);

it("较早的媒体建议返回时不会覆盖后点的文章建议", async () => {
  let resolve!: (item: typeof projectItem) => void;
  mocks.getProjectItemById.mockReturnValueOnce(new Promise(done => (resolve = done)));
  const pending = openSuggestionTarget(video, "suggestion-a");
  openSuggestionTarget({ kind: "article", id: 3 }, "suggestion-b");
  resolve(projectItem);
  await pending;
  expect(mocks.currentPage).toEqual({ key: "article-detail", params: { id: 3 } });
  expect(useSuggestionFocus.getState().focused?.id).toBe("suggestion-b");
});

it("过期请求失败时不向新建议显示旧错误", async () => {
  let reject!: (error: Error) => void;
  mocks.getProjectItemById.mockReturnValueOnce(new Promise((_, fail) => (reject = fail)));
  const pending = openSuggestionTarget(video, "suggestion-a");
  openSuggestionTarget({ kind: "article", id: 3 }, "suggestion-b");
  reject(new Error("旧查询失败"));
  await pending;
  expect(mocks.error).not.toHaveBeenCalled();
  expect(useSuggestionFocus.getState().focused?.id).toBe("suggestion-b");
});
