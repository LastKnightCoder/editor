import { act, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { VLResource, VLResourceOutlineSection, VLResourceStatus } from "@/types/vibe-learning";
import { notebookTranslator } from "@/features/vibe-learning/i18n";
import type { ReadingExcerptPayload, ExcerptTargetOption } from "../readingExcerpt";
import type { CitationJumpRequest } from "../MarkdownReader";
import { ResourceStage } from "../ResourceStage";

const boundary = vi.hoisted(() => ({
  outline: vi.fn(),
  readRange: vi.fn(),
  upgrade: vi.fn(),
  status: "completed" as VLResourceStatus,
}));
vi.mock("@/commands/vibe-learning", async importOriginal => ({
  ...(await importOriginal<typeof import("@/commands/vibe-learning")>()),
  getVLResourceOutlines: boundary.outline,
  readVLResourceRange: boundary.readRange,
  readVLResourceLines: boundary.readRange,
}));
vi.mock("@/hooks/useVibeLearningStatus", () => ({
  useResourceStatus: () => ({ status: boundary.status, refresh: () => undefined }),
}));
vi.mock("@/components/LocalAudio", async () => {
  const { forwardRef } = await import("react");
  return { default: forwardRef<HTMLAudioElement>((_props, ref) => <audio ref={ref} />) };
});
vi.mock("@/components/LocalVideo", async () => {
  const { forwardRef } = await import("react");
  return { default: forwardRef<HTMLVideoElement>((_props, ref) => <video ref={ref} />) };
});

const resource: VLResource = {
  id: 7,
  projectId: 1,
  name: "Lecture",
  resourceType: "audio",
  originalPath: "lecture.mp3",
  markdownPath: "lecture.md",
  createTime: 0,
  updateTime: 0,
  sortIndex: 0,
  fileSize: null,
  duration: 100,
  sourceType: null,
  sourceMetaInfo: null,
};
function section(title: string, timeMs?: number): VLResourceOutlineSection {
  return {
    title,
    timeMs,
    level: 1,
    headingPath: title,
    startLine: 1,
    endLine: 2,
    startOffset: 0,
    endOffset: 20,
    charCount: 20,
  };
}
function Harness({
  type = "audio",
  cardsReady = true,
  markdownPath = "lecture.md",
}: {
  type?: "audio" | "video";
  cardsReady?: boolean;
  markdownPath?: string;
}) {
  const [jump, setJump] = useState<CitationJumpRequest | null>(null);
  const seq = useRef(0);
  return (
    <ResourceStage
      resource={{ ...resource, resourceType: type, markdownPath }}
      projectId={1}
      mainDbName="main.db"
      chatOpen={false}
      onToggleChat={() => undefined}
      onClose={() => undefined}
      onGenerate={() => undefined}
      onGenerateOutput={() => undefined}
      jumpTarget={jump}
      cardsReady={cardsReady}
      onOpenUpgrade={boundary.upgrade}
      onJumpSection={target => setJump({ ...target, seq: ++seq.current })}
    />
  );
}
let host: HTMLDivElement;
let root: Root;
const frames = new Map<number, FrameRequestCallback>();
let frameId = 0;
async function flushFrames() {
  for (let turn = 0; turn < 3; turn++)
    await act(async () => {
      for (const [id, callback] of [...frames]) {
        frames.delete(id);
        callback(0);
      }
    });
}
function respond(sections: VLResourceOutlineSection[]) {
  boundary.outline.mockResolvedValue({
    success: true,
    totalChars: 100,
    resources: [{ resourceId: 7, totalChars: 100, totalLines: 10, mode: "transcript", sections }],
  });
}
async function openTimeline() {
  const trigger = host.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]');
  if (!trigger) throw new Error("时间轴入口未显示");
  await act(async () => trigger.click());
  await flushFrames();
  return [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')];
}
beforeEach(() => {
  boundary.status = "completed";
  boundary.outline.mockReset();
  boundary.readRange.mockReset();
  boundary.upgrade.mockReset();
  respond([]);
  frames.clear();
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++frameId, callback);
    return frameId;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = vi.fn();
      disconnect = vi.fn();
    }
  );
  vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockReturnValue(1);
  vi.spyOn(HTMLMediaElement.prototype, "duration", "get").mockReturnValue(100);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("空目录或没有有效时间戳时隐藏时间轴入口", async () => {
  await act(async () => root.render(<Harness />));
  expect(host.querySelector('[aria-haspopup="dialog"]')).toBeNull();
  respond([section("No timestamp"), section("Negative", -1), section("Invalid", NaN)]);
  await act(async () => root.render(<Harness key="reopened" />));
  expect(host.querySelector('[aria-haspopup="dialog"]')).toBeNull();
});

it.each(["audio", "video"] as const)(
  "%s 只显示有效章节，零时间戳、重复点击和连续 seek 都直接生效",
  async type => {
    respond([
      section("No timestamp"),
      section("Beginning", 0),
      section("Later", 30000),
      section("Invalid", Infinity),
    ]);
    await act(async () => root.render(<Harness type={type} />));
    const media = host.querySelector<HTMLMediaElement>(type);
    if (!media) throw new Error("播放器未挂载");
    const chapters = await openTimeline();
    expect(chapters.map(button => button.textContent)).toEqual([
      expect.stringContaining("Beginning"),
      expect.stringContaining("Later"),
    ]);
    media.currentTime = 12;
    await act(async () => chapters[0].click());
    expect(media.currentTime).toBe(0);
    media.currentTime = 12;
    const replay = await openTimeline();
    await act(async () => replay[0].click());
    expect(media.currentTime).toBe(0);
    const next = await openTimeline();
    await act(async () => next[1].click());
    expect(media.currentTime).toBe(30);
    expect(boundary.readRange).not.toHaveBeenCalled();
  }
);

it("只有已确认无名片且资料就绪时才提供补齐入口", async () => {
  const action = () =>
    [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      button => button.textContent === notebookTranslator.t("brief.generateAction")
    );
  await act(async () => root.render(<Harness cardsReady={false} />));
  expect(action()).toBeUndefined();
  for (const status of ["transcribing", "failed", "need_convert", "need_index"] as const) {
    boundary.status = status;
    await act(async () => root.render(<Harness />));
    expect(action()).toBeUndefined();
  }
  boundary.status = "completed";
  await act(async () => root.render(<Harness markdownPath="" />));
  expect(action()).toBeUndefined();
  await act(async () => root.render(<Harness />));
  const generate = action();
  if (!generate) throw new Error("就绪资料未提供补齐入口");
  await act(async () => generate.click());
  expect(boundary.upgrade).toHaveBeenCalledTimes(1);
});

it("完整摘录写入失败保留选区，菜单内点击和滚动不收起，成功后才清理", async () => {
  const text = "long selected excerpt ".repeat(100).trim();
  const save = vi
    .fn<(excerpt: ReadingExcerptPayload, target: ExcerptTargetOption) => Promise<boolean>>()
    .mockResolvedValue(false);
  await act(async () =>
    root.render(
      <ResourceStage
        resource={{ ...resource, transcriptSegments: [{ start: 0, end: 1000, text }] }}
        projectId={1}
        mainDbName="main.db"
        chatOpen={false}
        onToggleChat={() => undefined}
        onClose={() => undefined}
        onGenerate={() => undefined}
        onGenerateOutput={() => undefined}
        notes={[
          {
            id: 42,
            projectId: 1,
            contentId: 77,
            title: "Target",
            type: "note",
            createTime: 0,
            updateTime: 0,
          },
        ]}
        onExcerptQuote={save}
      />
    )
  );
  const selected = host.querySelector("[data-transcript-text]");
  const node = selected?.firstChild;
  const selection = window.getSelection();
  if (!node || !selected || !selection) throw new Error("missing transcript selection");
  selection.setBaseAndExtent(node, 0, node, text.length);
  selection.getRangeAt(0).getBoundingClientRect = () => new DOMRect(100, 100, 200, 20);
  await act(async () => selected.dispatchEvent(new MouseEvent("mouseup", { bubbles: true })));
  const primary = host.querySelector<HTMLButtonElement>("[data-vl-selection-pill] button");
  if (!primary) throw new Error("missing excerpt action");
  await act(async () => primary.click());
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ text }), { kind: "default" });
  expect(selection.toString()).toBe(text);
  expect(primary.isConnected).toBe(true);

  const trigger = host.querySelector<HTMLButtonElement>(
    "[data-vl-selection-pill] [aria-haspopup='dialog']"
  );
  if (!trigger) throw new Error("missing target chooser");
  await act(async () => trigger.click());
  await flushFrames();
  const menu = document.querySelector("[data-vl-excerpt-menu]");
  if (!menu) throw new Error("missing target menu");
  await act(async () => {
    menu.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    menu.dispatchEvent(new Event("scroll", { bubbles: true }));
  });
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  const target = [...menu.querySelectorAll("button")].find(
    button => button.textContent?.trim() === "Target"
  );
  if (!target) throw new Error("missing target note");
  save.mockResolvedValue(true);
  await act(async () => target.click());
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ text }), {
    kind: "note",
    noteId: 42,
  });
  expect(host.querySelector("[data-vl-selection-pill]")).toBeNull();
  expect(selection.isCollapsed).toBe(true);
});
