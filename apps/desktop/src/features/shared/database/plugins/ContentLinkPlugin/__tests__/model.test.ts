import { describe, expect, it } from "vitest";
import {
  CONTENT_LINK_TYPE,
  contentLinkFieldModel,
  mergeContentLinkItems,
  normalizeContentLinkItems,
} from "../model";

describe("ContentLinkPlugin 纯数据模型", () => {
  it("归一化时按 kind:id 去重、过滤非法项并遵守仅一项限制", () => {
    const input = [
      { kind: "card", id: 1, title: "卡片1" },
      { kind: "card", id: 1, title: "重复卡片1" },
      { kind: "unknown", id: 2, title: "非法类型" },
      { kind: "article", id: 0, title: "非法 id" },
      { kind: "article", id: 5, title: "书评" },
    ];
    expect(normalizeContentLinkItems(input)).toEqual([
      { kind: "card", id: 1, title: "卡片1" },
      { kind: "article", id: 5, title: "书评" },
    ]);
    expect(normalizeContentLinkItems(input, "one")).toEqual([
      { kind: "card", id: 1, title: "卡片1" },
    ]);
  });

  it("批量追加自动去重，批量移除仅删匹配项", () => {
    const current = [
      { kind: "card", id: 1, title: "卡片1" },
      { kind: "article", id: 2, title: "文章2" },
    ];
    expect(
      mergeContentLinkItems(
        current,
        [
          { kind: "article", id: 2, title: "文章2" },
          { kind: "pdf", id: 3, title: "原书" },
        ],
        "append"
      )
    ).toEqual([
      { kind: "card", id: 1, title: "卡片1" },
      { kind: "article", id: 2, title: "文章2" },
      { kind: "pdf", id: 3, title: "原书" },
    ]);

    expect(mergeContentLinkItems(current, [{ kind: "card", id: 1 }], "remove")).toEqual([
      { kind: "article", id: 2, title: "文章2" },
    ]);
  });

  it("toText 输出可读标题列表供导出与纯文本检索使用", () => {
    expect(contentLinkFieldModel.type).toBe(CONTENT_LINK_TYPE);
    expect(
      contentLinkFieldModel.toText(
        [
          { kind: "article", id: 7, title: "深度工作 · 读后感" },
          { kind: "card", id: 9, title: "注意力残余" },
        ],
        { id: "c1", title: "相关笔记", type: CONTENT_LINK_TYPE }
      )
    ).toBe("深度工作 · 读后感、注意力残余");
  });
});
