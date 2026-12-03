import { describe, expect, it } from "vitest";
import { migrateStorageUrls, type LocalStorageAreaLike } from "../background/url-migration";
import { URL_MIGRATION_KEY } from "../shared/note-storage";

function memoryStorage(initial: Record<string, unknown>): {
  data: Record<string, unknown>;
  area: LocalStorageAreaLike;
} {
  const data = { ...initial };
  const area: LocalStorageAreaLike = {
    async get(keys) {
      if (keys == null) return { ...data };
      const list = Array.isArray(keys) ? keys : [keys];
      return Object.fromEntries(list.filter(k => k in data).map(k => [k, data[k]]));
    },
    async set(items) {
      Object.assign(data, items);
    },
    async remove(keys) {
      for (const k of Array.isArray(keys) ? keys : [keys]) delete data[k];
    },
  };
  return { data, area };
}

describe("migrateStorageUrls", () => {
  it("合并含追踪参数的旧标注、草稿、待追加队列、已存卡片与 dirty 列表，且幂等", async () => {
    const clean = "https://example.com/post";
    const tracked = "https://example.com/post?utm_source=x&fbclid=123";
    const { data, area } = memoryStorage({
      [`ann:${clean}`]: {
        title: "干净标题",
        items: [
          { id: "a1", color: "yellow", text: "原文1", note: "", anchor: null, createdAt: 10 },
        ],
      },
      [`ann:${tracked}`]: {
        title: "旧标题",
        items: [
          {
            id: "a1",
            color: "yellow",
            text: "原文1",
            note: "补充批注",
            anchor: null,
            createdAt: 20,
          },
          { id: "a2", color: "blue", text: "原文2", note: "", anchor: null, createdAt: 30 },
        ],
      },
      "ann.dirty": [tracked, clean],
      [`note:${tracked}`]: [{ type: "paragraph", children: [{ text: "旧草稿内容" }] }],
      [`note-pending:${tracked}`]: [{ id: "p1", markdown: "> 摘录" }],
      [`notes-saved:${clean}`]: [{ cardId: 1, savedAt: 100, preview: "卡1" }],
      [`notes-saved:${tracked}`]: [
        { cardId: 1, savedAt: 120, preview: "卡1", tags: ["设计"] },
        { cardId: 2, savedAt: 200, preview: "卡2" },
      ],
      [`note-meta:${tracked}`]: { title: "文章", updatedAt: 500, draftTags: ["标签A"] },
    });

    const first = await migrateStorageUrls(area);
    expect(first.mergedPages).toBe(1);
    expect(data[URL_MIGRATION_KEY]).toEqual(first);
    expect(data[`ann:${tracked}`]).toBeUndefined();
    expect(data[`note:${tracked}`]).toBeUndefined();
    expect(data[`notes-saved:${tracked}`]).toBeUndefined();

    const ann = data[`ann:${clean}`] as {
      title: string;
      items: Array<{ id: string; note: string }>;
    };
    expect(ann.title).toBe("干净标题");
    expect(ann.items.map(i => i.id)).toEqual(["a1", "a2"]);
    expect(ann.items.find(i => i.id === "a1")?.note).toBe("补充批注");
    expect(data["ann.dirty"]).toEqual([clean]);
    expect(data[`note:${clean}`]).toEqual([
      { type: "paragraph", children: [{ text: "旧草稿内容" }] },
    ]);
    expect(data[`note-pending:${clean}`]).toEqual([{ id: "p1", markdown: "> 摘录" }]);
    expect(data[`notes-saved:${clean}`]).toEqual([
      { cardId: 2, savedAt: 200, preview: "卡2" },
      { cardId: 1, savedAt: 120, preview: "卡1", tags: ["设计"] },
    ]);
    expect(data[`note-meta:${clean}`]).toMatchObject({
      title: "文章",
      updatedAt: 500,
      draftTags: ["标签A"],
    });

    // 幂等：二次执行直接返回原结果
    const second = await migrateStorageUrls(area);
    expect(second).toEqual(first);
  });
});
