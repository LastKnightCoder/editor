import { act, createRef, forwardRef, useEffect, type Ref } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { I18nRuntimeProvider } from "@tau/i18n/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "@/queryClient";
import { desktopI18n, desktopLocaleSource } from "@/app/i18n/runtime";
import { VideoController } from "@/components/VideoNotePanel/VideoController";
import type { VideoNoteItem } from "@/types";
import type { NoteMarker } from "@/components/MediaNote/noteMarkers";
import { readShimoBinding, readShimoMode, saveShimoBinding } from "../shimoBinding";
import { NotesStage, type NotesStageHandle } from "../NotesStage";

const db = vi.hoisted(() => ({
  items: vi.fn(),
  content: vi.fn(),
  createContent: vi.fn(),
  createItem: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  editorMount: vi.fn(),
  editorUnmount: vi.fn(),
}));

vi.mock("@/commands", () => ({
  getVideoNoteItemsByVideoNoteId: db.items,
  getContentById: db.content,
  createContent: db.createContent,
  createVideoNoteItem: db.createItem,
  updateVideoNoteItem: db.update,
  deleteVideoNoteItem: db.remove,
}));

vi.mock("@/components/ContentEditor", () => ({
  default: forwardRef(function Editor() {
    useEffect(() => {
      db.editorMount();
      return () => {
        db.editorUnmount();
      };
    }, []);
    return <textarea defaultValue="本地笔记" />;
  }),
}));

vi.mock("@/components/EmbeddedWebView", () => ({
  default: forwardRef(function EmbeddedWebView(
    {
      initialSrc,
      onFailure,
    }: {
      initialSrc: string;
      onFailure?: (failure: { message: string; url: string; errorCode: number }) => void;
    },
    ref
  ) {
    void ref;
    return (
      <div data-webview-src={initialSrc}>
        <button
          type="button"
          data-fail-webview
          onClick={() => onFailure?.({ message: "failed", url: initialSrc, errorCode: -105 })}
        >
          fail
        </button>
      </div>
    );
  }),
}));

let root: Root | undefined;
let host: HTMLDivElement;

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  desktopLocaleSource.setLocale("zh-CN");
});

afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
  queryClient.clear();
});

async function mount(ref?: Ref<NotesStageHandle>) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root?.render(
      <QueryClientProvider client={queryClient}>
        <I18nRuntimeProvider runtime={desktopI18n}>
          <NotesStage
            ref={ref}
            videoNoteId={7}
            databaseName="test.db"
            videoController={new VideoController(() => null)}
            onMarkersChange={markers}
          />
        </I18nRuntimeProvider>
      </QueryClientProvider>
    )
  );
}

const markers = vi.fn<(value: NoteMarker[]) => void>();

it("石墨与本地模式在同一右栏切换，保留原生编辑器和绑定", async () => {
  const item: VideoNoteItem = {
    id: 31,
    videoNoteId: 7,
    contentId: 81,
    title: "视频笔记",
    createTime: 0,
    updateTime: 0,
  };
  db.items.mockResolvedValue([item]);
  db.content.mockResolvedValue({
    content: [
      {
        type: "paragraph",
        children: [{ type: "video-timestamp", time: 12, children: [{ text: "" }] }],
      },
    ],
  });
  saveShimoBinding("test.db", item.id, "https://shimo.im/docs/example");
  const ref = createRef<NotesStageHandle>();
  await mount(ref);

  expect(host.querySelector("[data-webview-src='https://shimo.im/docs/example']")).not.toBeNull();
  const hiddenEditor = host.querySelector("textarea");
  expect(hiddenEditor).not.toBeNull();
  expect(hiddenEditor?.parentElement?.style.display).toBe("none");
  expect(host.querySelector("input[type='text']")).toBeNull();
  expect(db.editorMount).toHaveBeenCalledTimes(1);
  expect(markers.mock.calls.at(-1)?.[0]).toEqual([]);

  await act(async () => {
    ref.current?.insertQuotes([{ text: "不应写入本地笔记", timeSec: 20 }]);
  });
  expect(db.createContent).not.toHaveBeenCalled();
  expect(db.createItem).not.toHaveBeenCalled();

  const local = Array.from(host.querySelectorAll("button")).find(
    button => button.textContent === "本地笔记"
  );
  if (!local) throw new Error("missing local mode action");
  await act(async () => local.click());

  expect(host.querySelector("[data-webview-src]")).toBeNull();
  expect(host.querySelector("textarea")?.parentElement?.style.display).toBe("contents");
  expect(host.querySelector("input[type='text']")).not.toBeNull();
  expect(db.editorMount).toHaveBeenCalledTimes(1);
  expect(readShimoBinding("test.db", item.id)).toBe("https://shimo.im/docs/example");
  expect(readShimoMode("test.db", item.id)).toBe("native");
  expect(markers.mock.calls.at(-1)?.[0]?.[0]).toMatchObject({ id: "31:0.0", time: 12 });

  const shimo = Array.from(host.querySelectorAll("button")).find(
    button => button.textContent === "石墨文档"
  );
  if (!shimo) throw new Error("missing Shimo mode action");
  await act(async () => shimo.click());
  expect(host.querySelector("[data-webview-src='https://shimo.im/docs/example']")).not.toBeNull();
  expect(host.querySelector("input[type='text']")).toBeNull();
  expect(readShimoMode("test.db", item.id)).toBe("external");

  const change = host.querySelector<HTMLButtonElement>("button[aria-label='更换石墨文档']");
  if (!change) throw new Error("missing Shimo binding action");
  await act(async () => change.click());
  const unbind = Array.from(document.querySelectorAll("button")).find(
    button => button.textContent === "解除绑定"
  );
  if (!unbind) throw new Error("missing unbind action");
  await act(async () => unbind.click());

  expect(host.querySelector("[data-webview-src]")).toBeNull();
  expect(host.querySelector("textarea")?.parentElement?.style.display).toBe("contents");
  expect(readShimoBinding("test.db", item.id)).toBeNull();
  expect(readShimoMode("test.db", item.id)).toBe("external");
  expect(db.editorMount).toHaveBeenCalledTimes(1);
});

it("石墨加载失败时切回本地模式但保留绑定", async () => {
  const item: VideoNoteItem = {
    id: 32,
    videoNoteId: 7,
    contentId: 82,
    title: "视频笔记",
    createTime: 0,
    updateTime: 0,
  };
  db.items.mockResolvedValue([item]);
  db.content.mockResolvedValue({
    content: [{ type: "paragraph", children: [{ text: "本地笔记" }] }],
  });
  saveShimoBinding("test.db", item.id, "https://shimo.im/docs/example");
  await mount();

  const fail = host.querySelector<HTMLButtonElement>("[data-fail-webview]");
  if (!fail) throw new Error("missing webview failure action");
  await act(async () => fail.click());
  const back = Array.from(document.querySelectorAll("button")).find(
    button => button.textContent === "切回本地笔记"
  );
  if (!back) throw new Error("missing return-to-local action");
  await act(async () => back.click());

  expect(host.querySelector("[data-webview-src]")).toBeNull();
  expect(host.querySelector("textarea")?.parentElement?.style.display).toBe("contents");
  expect(readShimoBinding("test.db", item.id)).toBe("https://shimo.im/docs/example");
  expect(readShimoMode("test.db", item.id)).toBe("native");
});
