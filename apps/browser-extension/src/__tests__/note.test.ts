import { describe, expect, it, vi } from "vitest";
import type { Descendant } from "slate";
import {
  EMPTY_NOTE,
  isEmptyNote,
  loadDraft,
  loadNoteSnapshot,
  notePreview,
  appendPending,
} from "../note/draft";
import { NoteQueue } from "../background/note-queue";
import { annotationsToMarkdown } from "../shared/annotations-export";
import type { PendingExcerpt } from "../shared/note-storage";
import { markdownToNodes } from "../note/markdown";
import { extensionPageOf } from "../background/hub";
import type { KeyValueStore } from "../background/connection";

const memory = (
  initial: Record<string, unknown> = {}
): KeyValueStore & { data: Record<string, unknown> } => {
  const data = { ...initial };
  return {
    data,
    get: async <T>(key: string) => data[key] as T | undefined,
    set: async (key, value) => void (data[key] = value),
    remove: async key => void delete data[key],
  };
};

const types = (nodes: readonly Descendant[]) => nodes.map(node => (node as { type: string }).type);

describe("笔记页的 Markdown 转换（基础组件）", () => {
  it("标题、列表、引用、代码块、分割线转成编辑器节点", () => {
    const nodes = markdownToNodes(
      "## 要点\n\n- 一\n- 二\n\n> 引文\n\n```ts\nconst a = 1;\n```\n\n---\n\n正文 **加粗**"
    );
    expect(types(nodes)).toEqual([
      "header",
      "bulleted-list",
      "blockquote",
      "code-block",
      "divide-line",
      "paragraph",
    ]);
  });
});

describe("草稿", () => {
  it("旧 Markdown 草稿拒绝读取，不转换或改写原数据", async () => {
    const storage = memory({ "note:https://a.com/x": "## 旧草稿" });
    await expect(loadDraft(storage, "https://a.com/x#h")).rejects.toThrow("格式不受支持");
    expect(storage.data["note:https://a.com/x"]).toBe("## 旧草稿");
  });
  it("当前节点草稿正常读取，不改动节点结构", async () => {
    const nodes = markdownToNodes("## 当前草稿");
    const storage = memory({ "note:https://a.com/x": nodes });
    expect(await loadDraft(storage, "https://a.com/x#h")).toEqual(nodes);
  });

  it("两个入口同时追加时保留两份，消费旧批次只确认一次", async () => {
    const url = "https://a.com/x";
    const key = "note-pending:" + url;
    const storage = memory({ [key]: ["> 旧摘录"] });
    vi.stubGlobal("chrome", {
      storage: {
        local: {
          get: async (k: string) => ({ [k]: storage.data[k] }),
          set: async (entries: Record<string, unknown>) => Object.assign(storage.data, entries),
        },
      },
    });
    try {
      const queue = new NoteQueue();
      const initial = await loadDraft(storage, url);
      expect(initial).toEqual(EMPTY_NOTE);
      await Promise.all([queue.append(url + "#a", "第一条"), queue.append(url + "#b", "第二条")]);
      const batch = (storage.data[key] as PendingExcerpt[]).slice(0, 2);
      const merged = appendPending(initial, batch, markdownToNodes);
      expect(types(merged)).toEqual(["blockquote", "paragraph"]);
      expect(
        await Promise.all([
          queue.commit(url, batch, merged, "网页"),
          queue.commit(url, batch, merged, "网页"),
        ])
      ).toEqual([true, false]);
      expect(await loadDraft(storage, url)).toEqual(merged);
      expect(storage.data[key]).toEqual([expect.objectContaining({ markdown: "第二条" })]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("来源标题和目的地址含 Markdown 标点时，导入仍得到原链接", () => {
    const url = "https://example.com/a)b?q=a b&v=1";
    const md = annotationsToMarkdown({ title: "[A] B]\nC", url }, [], "来源：");
    const nodes = markdownToNodes(md);
    expect(JSON.stringify(nodes)).toContain(JSON.stringify(new URL(url).href));
    expect(JSON.stringify(nodes)).toContain("[A] B] C");
  });

  it("空笔记判断与预览", () => {
    expect(isEmptyNote(EMPTY_NOTE)).toBe(true);
    expect(isEmptyNote(markdownToNodes("---"))).toBe(false);
    expect(notePreview(markdownToNodes("\n\n## 标题\n\n正文"))).toBe("标题");
  });
});

describe("extensionPageOf", () => {
  it("只认本扩展的笔记页与伴读库，不认内容脚本和别的扩展页面", () => {
    expect(extensionPageOf({ id: "me", url: "chrome-extension://dyn/note.html?url=x" }, "me")).toBe(
      "note"
    );
    expect(
      extensionPageOf({ id: "me", url: "moz-extension://dyn/library.html?page=x" }, "me")
    ).toBe("library");
    expect(extensionPageOf({ id: "me", url: "https://evil.com/note.html" }, "me")).toBe(null);
    expect(extensionPageOf({ id: "other", url: "chrome-extension://dyn/note.html" }, "me")).toBe(
      null
    );
    expect(extensionPageOf({ id: "me", url: "chrome-extension://dyn/options.html" }, "me")).toBe(
      null
    );
  });
});

it("交接快照合并草稿与待追加摘录，但不清空或改写任一来源", async () => {
  const url = "https://a.com/video";
  const draft = markdownToNodes("已有正文");
  const pending = [{ id: "excerpt", markdown: "> 待追加摘录" }];
  const storage = memory({ ["note:" + url]: draft, ["note-pending:" + url]: pending });
  const snapshot = await loadNoteSnapshot(storage, url, markdownToNodes);
  expect(notePreview(snapshot)).toBe("已有正文");
  expect(JSON.stringify(snapshot)).toContain("待追加摘录");
  expect(storage.data["note:" + url]).toEqual(draft);
  expect(storage.data["note-pending:" + url]).toEqual(pending);
  const onlyPending = await loadNoteSnapshot(
    memory({ ["note-pending:" + url]: pending }),
    url,
    markdownToNodes
  );
  expect(notePreview(onlyPending)).toContain("待追加摘录");
});

it("卡片保存只清除与提交快照相同的草稿，其他窗口的新编辑仍保留", async () => {
  const url = "https://a.com/video";
  const saved = markdownToNodes("提交快照"),
    newer = markdownToNodes("其他窗口的新编辑");
  const storage = memory({ ["note:" + url]: newer });
  vi.stubGlobal("chrome", {
    storage: {
      local: {
        get: async (key: string) => ({ [key]: storage.data[key] }),
        set: async (values: Record<string, unknown>) => Object.assign(storage.data, values),
      },
    },
  });
  try {
    const queue = new NoteQueue();
    expect(await queue.clearSavedDraft(url, saved)).toBe(false);
    expect(storage.data["note:" + url]).toEqual(newer);
    expect(await queue.clearSavedDraft(url, newer)).toBe(true);
    expect(isEmptyNote(storage.data["note:" + url] as Descendant[])).toBe(true);
  } finally {
    vi.unstubAllGlobals();
  }
});
