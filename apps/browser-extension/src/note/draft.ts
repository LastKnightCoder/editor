/**
 * 笔记页的草稿读写：草稿只接受编辑器原生节点，不转换旧格式。
 * 待追加队列里的 Markdown 片段在这里转换后接到草稿末尾，并清空队列。
 */
import type { Descendant } from "slate";
import { noteDraftKey, notePendingKey, type PendingExcerpt } from "../shared/note-storage";
import type { KeyValueStore } from "../background/connection";

export const EMPTY_NOTE: Descendant[] = [
  { type: "paragraph", children: [{ type: "formatted", text: "" }] } as unknown as Descendant,
];

const nodeText = (node: unknown): string => {
  const value = node as { text?: unknown; children?: unknown[] };
  if (typeof value.text === "string") return value.text;
  return Array.isArray(value.children) ? value.children.map(nodeText).join("") : "";
};

/** 全是空段落即为空（分割线、代码块等没有文字也是内容） */
export const isEmptyNote = (nodes: readonly Descendant[]) =>
  nodes.every(node => (node as { type?: string }).type === "paragraph" && !nodeText(node).trim());

/** 已保存卡片列表里的预览：第一段有文字的内容 */
export const notePreview = (nodes: readonly Descendant[]) =>
  nodes
    .map(nodeText)
    .find(text => text.trim())
    ?.trim()
    .slice(0, 80) ?? "";

export async function loadDraft(
  storage: Pick<KeyValueStore, "get">,
  url: string
): Promise<Descendant[]> {
  const stored = await storage.get<unknown>(noteDraftKey(url));
  if (stored !== undefined && stored !== null && !Array.isArray(stored))
    throw Object.assign(new Error("笔记草稿格式不受支持，原始数据未改动"), {
      code: "NOTE_DRAFT_UNSUPPORTED",
    });
  return Array.isArray(stored) && stored.length ? (stored as Descendant[]) : EMPTY_NOTE;
}

/** 交接只复制当前快照，不消费浏览器里尚未汇总的摘录。 */
export async function loadNoteSnapshot(
  storage: Pick<KeyValueStore, "get">,
  url: string,
  toNodes: (markdown: string) => Descendant[]
): Promise<Descendant[]> {
  const [draft, pending] = await Promise.all([
    loadDraft(storage, url),
    storage.get<PendingExcerpt[]>(notePendingKey(url)),
  ]);
  return appendPending(draft, pending ?? [], toNodes);
}

/** 兼容已有字符串队列；解析成功后由后台原子提交草稿与剩余队列。 */
export function appendPending(
  draft: Descendant[],
  pending: PendingExcerpt[],
  toNodes: (markdown: string) => Descendant[]
): Descendant[] {
  const nodes = pending.flatMap(item => toNodes(typeof item === "string" ? item : item.markdown));
  return isEmptyNote(draft) ? nodes : [...draft, ...nodes];
}
