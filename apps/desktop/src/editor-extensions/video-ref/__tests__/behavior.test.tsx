import { act } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createEditor, Editor, Transforms, type Descendant } from "slate";
import { ReactEditor, Slate, withReact } from "slate-react";
import { afterEach, expect, it, vi } from "vitest";
import { videoRefExtension } from "../index";
import { VideoRefEditorContext, withVideoRefCopy } from "../editorContext";
import { VideoRefHostContext } from "../context";
import { documentVideoSources } from "../documentSources";
import {
  findVisibleVideoPlayer,
  locateVideo,
  registerVideoPlayer,
  registerVideoRefMount,
  requestSeekOnOpen,
  setVideoPreviewHandler,
  videoRefMountsOf,
  requestVideoNoteOpen,
  takeVideoNoteOpen,
  subscribeVideoNoteOpen,
} from "../locator";

const state = vi.hoisted(() => ({
  inferred: { sourceId: "library", kind: "video-note" as const, entityId: "video-a" } as {
    sourceId: string;
    kind: "video-note";
    entityId: string;
  } | null,
}));
vi.mock("../queries", () => ({
  useInferredVideoSource: () => state.inferred,
  useVideoSourceStatus: () => ({}),
}));
const source = { sourceId: "library", kind: "video-note" as const, entityId: "video-a" };
let root: Root | undefined;
let host: HTMLDivElement | undefined;
const cleanup: (() => void)[] = [];
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  host?.remove();
  host = undefined;
  cleanup
    .splice(0)
    .reverse()
    .forEach(dispose => dispose());
  setVideoPreviewHandler(null);
  vi.restoreAllMocks();
  state.inferred = source;
});
const stamp = (linked = true) => ({
  type: "video-timestamp" as const,
  time: 12,
  ...(linked ? { source } : {}),
  children: [{ type: "formatted" as const, text: "" }],
});
function setup(linked = true) {
  const editor = withVideoRefCopy(withReact(createEditor()));
  editor.isInline = node => node.type === "video-timestamp";
  editor.isVoid = node => node.type === "video-timestamp";
  editor.children = [
    {
      type: "paragraph",
      children: [
        { type: "formatted", text: "before" },
        stamp(linked),
        { type: "formatted", text: "after" },
      ],
    },
  ];
  return editor;
}

it("选中时间戳按 Enter 只定位并消费按键，跨节点文本选区仍走普通编辑", () => {
  const editor = setup();
  const opened: number[] = [];
  setVideoPreviewHandler((_source, time) => {
    opened.push(time);
  });
  const element = document.createElement("span");
  element.innerHTML = "<span data-video-ref></span>";
  vi.spyOn(ReactEditor, "toDOMNode").mockReturnValue(element);
  const command = videoRefExtension.commands?.find(command => command.id === "host.video-ref.open");
  if (!command) throw new Error("缺少打开命令");
  Transforms.select(editor, { path: [0, 1, 0], offset: 0 });
  const original = JSON.stringify(editor.children);
  const native = new KeyboardEvent("keydown", { key: "Enter", cancelable: true });
  command.run(editor, {
    event: { preventDefault: () => native.preventDefault() } as ReactKeyboardEvent<HTMLDivElement>,
  });
  expect(native.defaultPrevented).toBe(true);
  expect(opened).toEqual([12]);
  expect(JSON.stringify(editor.children)).toBe(original);
  Transforms.select(editor, {
    anchor: { path: [0, 0], offset: 0 },
    focus: { path: [0, 2], offset: 5 },
  });
  expect(command.when?.(editor)).toBe(false);
});

it("复制旧时间戳将推断来源写入片段，原正文与显式来源保持不变", async () => {
  const editor = setup(false);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const render = () =>
    act(async () =>
      root?.render(
        <Slate editor={editor} initialValue={editor.children}>
          <VideoRefHostContext.Provider value={{ contentId: 42 }}>
            <VideoRefEditorContext />
          </VideoRefHostContext.Provider>
        </Slate>
      )
    );
  await render();
  Transforms.select(editor, Editor.range(editor, []));
  const original = JSON.stringify(editor.children);
  expect(editor.getFragment()).toMatchObject([{ children: [{}, { source }, {}] }]);
  expect(JSON.stringify(editor.children)).toBe(original);
  state.inferred = null;
  await render();
  expect(JSON.stringify(editor.getFragment())).not.toContain("sourceId");
});

it("历史定位只由视频页消费，隐藏播放器不接管，重复请求仍每次执行", () => {
  const preview = vi.fn(),
    page = vi.fn(),
    select = vi.fn(),
    hidden = vi.fn();
  requestSeekOnOpen(source, 37, 9);
  cleanup.push(
    registerVideoPlayer(source, { kind: "preview", isVisible: () => true, seekTo: preview })
  );
  expect(preview).not.toHaveBeenCalled();
  cleanup.push(
    registerVideoPlayer(source, { kind: "page", isVisible: () => false, seekTo: hidden })
  );
  expect(hidden).toHaveBeenCalledWith(37);
  cleanup.push(
    registerVideoPlayer(source, {
      kind: "page",
      isVisible: () => true,
      seekTo: page,
      selectNote: select,
    })
  );
  requestSeekOnOpen(source, 12, 9);
  expect(select).toHaveBeenCalledWith(9);
  locateVideo(source, 12);
  locateVideo(source, 12);
  expect(page.mock.calls.map(([time]) => time)).toEqual([12, 12, 12]);
  expect(findVisibleVideoPlayer(source)?.kind).toBe("page");
});

it("来源集合按文档去重，正文换源后更新，不把普通节点上的同名字段算作引用", () => {
  const first = [
    { type: "paragraph", children: [stamp(), stamp(), { type: "formatted", text: "body" }] },
    {
      type: "paragraph",
      source: { ...source, entityId: "not-a-video-ref" },
      children: [{ type: "formatted", text: "" }],
    },
  ] as Descendant[];
  expect(documentVideoSources(first)).toEqual({ keys: "library:video-a", unlinked: false });
  const second = [
    ...first,
    {
      type: "paragraph",
      children: [stamp(false), { ...stamp(), source: { ...source, entityId: "video-b" } }],
    },
  ] as Descendant[];
  expect(documentVideoSources(second)).toEqual({
    keys: "library:video-a|library:video-b",
    unlinked: true,
  });
});

it("白板视频打开请求可重复触发，只由匹配宿主消费，过期请求作废", () => {
  const received: string[] = [];
  const dispose = subscribeVideoNoteOpen(() => {
    const id = takeVideoNoteOpen(id => id === "video-node");
    if (id) received.push(id);
  });
  requestVideoNoteOpen("video-node");
  requestVideoNoteOpen("video-node");
  expect(received).toEqual(["video-node", "video-node"]);
  requestVideoNoteOpen("other-node");
  expect(takeVideoNoteOpen(id => id === "video-node")).toBeUndefined();
  expect(takeVideoNoteOpen(id => id === "other-node")).toBe("other-node");
  dispose();
  const now = Date.now();
  requestVideoNoteOpen("video-node");
  vi.spyOn(Date, "now").mockReturnValue(now + 30_001);
  expect(takeVideoNoteOpen(() => true)).toBeUndefined();
});

it.skipIf(process.env.TAU_VIDEO_NOTE_STRESS !== "1")(
  "长文引用查询与播放器、引用挂载反复切换后仍准确且释放完整",
  () => {
    const content = Array.from({ length: 10_000 }, (_, index) => ({
      type: "paragraph",
      children: index % 10 === 0 ? [stamp()] : [{ type: "formatted", text: `paragraph ${index}` }],
    })) as Descendant[];
    for (let index = 0; index < 1000; index++)
      expect(documentVideoSources(content).keys).toBe("library:video-a");
    const element = document.createElement("span");
    document.body.append(element);
    try {
      for (let index = 0; index < 5000; index++) {
        let time = -1;
        const unmount = registerVideoRefMount(42, {
          sourceKey: "library:video-a",
          time: index,
          element,
        });
        const unregister = registerVideoPlayer(source, {
          isVisible: () => true,
          seekTo: next => {
            time = next;
          },
        });
        locateVideo(source, index);
        expect(time).toBe(index);
        expect(videoRefMountsOf(42, source).map(ref => ref.time)).toEqual([index]);
        unmount();
        unregister();
        expect(videoRefMountsOf(42, source)).toEqual([]);
        expect(findVisibleVideoPlayer(source)).toBeUndefined();
      }
    } finally {
      element.remove();
    }
    console.info("[video reference stress] paragraphs=10000, refs=1000, mountCycles=5000");
  },
  60_000
);
