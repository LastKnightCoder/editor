import { act, createRef, forwardRef, useImperativeHandle, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Descendant } from "slate";
import type { EditorRef } from "@tau/editor";
import type ContentEditor from "@/components/ContentEditor";
import { MediaNotesStage, type MediaNotesStageHandle } from "../MediaNotesStage";

const mocks = vi.hoisted(() => ({
  getContentById: vi.fn(),
  editorProps: undefined as ComponentProps<typeof ContentEditor> | undefined,
}));
vi.mock("@/commands", () => ({ getContentById: mocks.getContentById }));
vi.mock("@/services/editorKit", () => ({}));
vi.mock("@/components/VideoNotePanel/extensions/VideoTimestamp", () => ({}));
vi.mock("@/components/VideoNotePanel/extensions/insertion", () => ({}));
vi.mock("@/features/video-note-share/components/ShareMenuItems", () => ({
  useShareMenu: () => ({ items: null, dialogs: null }),
}));
vi.mock("@/features/video-note-share/useNoteSharing", () => ({
  useNoteSharing: () => ({}),
  sharedHoldersText: () => null,
}));
vi.mock("@/components/EditorBottomSpace", () => ({ EditorBottomSpace: () => null }));
vi.mock("@/components/ContentEditor", () => ({
  default: forwardRef<EditorRef, ComponentProps<typeof ContentEditor>>((props, ref) => {
    mocks.editorProps = props;
    useImperativeHandle(ref, () => ({
      getEditor: () => {
        throw new Error("本用例不操作正文");
      },
      focus: () => undefined,
      isFocus: () => false,
      deselect: () => undefined,
      getEditableElement: () => null,
    }));
    return null;
  }),
}));

const items = [
  { id: 42, contentId: 100, title: "笔记 A" },
  { id: 43, contentId: 101, title: "笔记 B" },
];
const content: Descendant[] = [
  { type: "paragraph", children: [{ type: "formatted", text: "要点" }] },
];
const api = {
  list: vi.fn(async () => items),
  create: vi.fn(),
  rename: vi.fn(),
  remove: vi.fn(),
  useUpdates: () => undefined,
};
const props = {
  media: "video" as const,
  ownerId: 9,
  api,
  storageKey: "media-note-review-active",
  extensions: [],
  tools: () => null,
  noteItemId: 42,
  noteItemRequestId: "first",
  at: '{"block":1}',
};
let host: HTMLDivElement;
let root: Root;
const ref = createRef<MediaNotesStageHandle>();
const render = async (override: Partial<typeof props> = {}) => {
  await act(async () => root.render(<MediaNotesStage {...props} {...override} ref={ref} />));
};
beforeEach(() => {
  localStorage.clear();
  mocks.editorProps = undefined;
  mocks.getContentById.mockReset().mockResolvedValue({ content });
  api.list.mockReset().mockResolvedValue(items);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  localStorage.clear();
});

it("目标列表和正文延迟返回时仍覆盖本地选择，并以条目身份提供定位", async () => {
  localStorage.setItem(props.storageKey, "43");
  let resolveList!: (value: typeof items) => void;
  let resolveContent!: (value: { content: Descendant[] }) => void;
  api.list.mockReturnValueOnce(new Promise(resolve => (resolveList = resolve)));
  const pendingContent = new Promise<{ content: Descendant[] }>(
    resolve => (resolveContent = resolve)
  );
  mocks.getContentById.mockImplementation((id: number) =>
    id === 100 ? pendingContent : Promise.resolve({ content })
  );
  await render();
  await act(async () => resolveList(items));
  expect(mocks.editorProps).toBeUndefined();
  await act(async () => resolveContent({ content }));
  expect(mocks.editorProps).toMatchObject({
    contentId: 100,
    editingContext: { entityType: "video-note-item", entityId: 42 },
    at: props.at,
  });
});

it("手动切走后，同笔记的新块定位和相同参数的新请求都能切回目标", async () => {
  await render();
  await act(async () => ref.current?.selectNote(43));
  expect(mocks.editorProps).toMatchObject({ contentId: 101, at: undefined });
  await render({ at: '{"block":3}' });
  expect(mocks.editorProps).toMatchObject({ contentId: 100, at: '{"block":3}' });
  await act(async () => ref.current?.selectNote(43));
  await render({ at: '{"block":3}', noteItemRequestId: "second" });
  expect(mocks.editorProps).toMatchObject({
    contentId: 100,
    at: '{"block":3}',
    locationRequestId: "second",
  });
});
