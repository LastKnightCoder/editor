import { act, StrictMode, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Node, type Descendant } from "slate";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MindMapNodeData } from "@/components/MindMap/types";
import type { IContent } from "@/types/content";
import type { VLNote } from "@/types/vibe-learning";
import { importFromMarkdown } from "@/utils/markdown";

const boundary = vi.hoisted(() => ({
  read: vi.fn<() => Promise<IContent | null>>(),
  createContent: vi.fn(),
  createNote: vi.fn(),
}));
vi.mock("@/commands", async importOriginal => ({
  ...(await importOriginal<typeof import("@/commands")>()),
  getContentById: boundary.read,
  createContent: boundary.createContent,
}));
vi.mock("@/commands/vibe-learning", async importOriginal => ({
  ...(await importOriginal<typeof import("@/commands/vibe-learning")>()),
  createVLNote: boundary.createNote,
}));
vi.mock("@/commands/article", () => ({ isContentIsArticle: async () => false }));
vi.mock("@/commands/card", () => ({ isContentIsCard: async () => false }));
vi.mock("@/page/PageProvider", async importOriginal => ({
  ...(await importOriginal<typeof import("@/page/PageProvider")>()),
  usePage: () => ({ navigator: { push: vi.fn() } }),
}));
vi.mock("@/components/InsertNoteToTreeModal", () => ({ default: () => null }));
vi.mock("@/components/MindMap", () => ({
  default: function MindMap({ data }: { data: MindMapNodeData }) {
    return (
      <ul>
        <li>
          {data.text.map(Node.string).join("")}
          {data.children?.map(child => (
            <MindMap key={child.id} data={child} />
          ))}
        </li>
      </ul>
    );
  },
}));
vi.mock("../outputs/DocumentNoteStage", () => ({
  DocumentNoteStage: ({
    content,
    onChange,
    onBlur,
  }: {
    content: Descendant[];
    onChange: (content: Descendant[]) => void;
    onBlur: () => void;
  }) => (
    <div>
      <output>{content.map(Node.string).join("")}</output>
      <button
        onClick={() => {
          onChange([
            { type: "paragraph", children: [{ type: "formatted", text: "未重置的草稿" }] },
          ]);
          onBlur();
        }}
      >
        edit
      </button>
    </div>
  ),
}));

import NoteEditorView from "../NoteEditorView";

const note: VLNote = {
  id: 7,
  projectId: 1,
  contentId: 11,
  title: "思维导图",
  type: "mindmap",
  createTime: 0,
  updateTime: 0,
};
const stored: IContent = {
  id: note.contentId,
  content: importFromMarkdown("- 机器学习\n  - 监督学习\n  - 无监督学习"),
  count: 0,
  refCount: 1,
  createTime: 0,
  updateTime: 0,
};
const props = {
  projectId: 1,
  mainDbName: "main.db",
  onBack: () => undefined,
  onNoteSaved: () => undefined,
  onResourcesChange: () => undefined,
  chatOpen: false,
  onToggleChat: () => undefined,
};
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  boundary.read.mockReset().mockResolvedValue(stored);
  boundary.createContent.mockReset().mockResolvedValue(11);
  boundary.createNote.mockReset().mockResolvedValue({ ...note, type: "note" });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

// 用户反馈导图永久停在等待解析：首次传入的笔记身份被误当成已加载的正文。
it.each([false, true])("首次打开已有导图会读取正文并解析分支（StrictMode=%s）", async strict => {
  const view = <NoteEditorView {...props} note={note} />;
  await act(async () => root.render(strict ? <StrictMode>{view}</StrictMode> : view));
  await act(async () => {
    await vi.waitFor(() => {
      const nodes = [...host.querySelectorAll("li")].map(node => node.firstChild?.textContent);
      expect(nodes).toEqual(["机器学习", "监督学习", "无监督学习"]);
    });
  });
});

it("正文未读完时刷新同一笔记仍能加载，已取消的旧响应不能覆盖结果", async () => {
  let complete: ((content: IContent) => void) | undefined;
  boundary.read.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        complete = resolve;
      })
  );
  await act(async () => root.render(<NoteEditorView {...props} note={note} />));
  await act(async () => root.render(<NoteEditorView {...props} note={{ ...note }} />));
  await act(async () => {
    await vi.waitFor(() => expect(host.querySelectorAll("li")).toHaveLength(3));
  });
  if (!complete) throw new Error("首次正文读取未启动");
  await act(async () => complete?.({ ...stored, content: importFromMarkdown("- 过期正文") }));
  expect(host.querySelector("li")?.firstChild?.textContent).toBe("机器学习");
});

it("新建笔记保存后父组件回传同一笔记时保留正在编辑的正文", async () => {
  function Harness() {
    const [saved, setSaved] = useState<VLNote | null>(null);
    return <NoteEditorView {...props} note={saved} onNoteSaved={setSaved} />;
  }
  boundary.read.mockRejectedValue(new Error("已有草稿不应重新读取正文"));
  await act(async () => root.render(<Harness />));
  const edit = [...host.querySelectorAll("button")].find(button => button.textContent === "edit");
  if (!edit) throw new Error("编辑器未就绪");
  await act(async () => edit.click());
  expect(host.querySelector("output")?.value).toBe("未重置的草稿");
  expect(boundary.createNote).toHaveBeenCalledOnce();
  expect(boundary.read).not.toHaveBeenCalled();
});
