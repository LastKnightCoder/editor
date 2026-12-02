import { describe, expect, it } from "vitest";
import { collectQueryData, executeQuery, parseQuery } from "../dsl";
import { validateQueryResult } from "../result";
import { readQueryDetailTarget } from "../detail";
import type { QueryContext, QueryDetailTarget, QueryResult } from "../types";

const context: QueryContext = {
  now: 1,
  today: "2026-11-29",
  timeZone: "Asia/Shanghai",
  params: {},
};
const target: QueryDetailTarget = {
  kind: "entity",
  ref: { kind: "card", id: "7", createdAt: 100 },
};
const columns: QueryResult["columns"] = [{ key: "title", title: "标题", type: "text" }];

describe("查询详情契约", () => {
  it("未选择来源字段也保留正文归属，分页与排序不会串行", async () => {
    const result = await executeQuery(
      parseQuery("TABLE title FROM cards SORT title ASC"),
      async request =>
        request.cursor
          ? {
              items: [{ id: "card:8", title: "A" }],
              details: { "card:8": { kind: "content", ref: { contentId: 9, createdAt: 101 } } },
            }
          : {
              items: [{ id: "card:7", title: "B" }],
              cursor: "next",
              details: { "card:7": target },
            },
      context
    );
    expect(result.rows.map(row => [row.id, row.detail])).toEqual([
      ["card:8", { kind: "content", ref: { contentId: 9, createdAt: 101 } }],
      ["card:7", target],
    ]);
    expect(validateQueryResult(JSON.parse(JSON.stringify(validateQueryResult(result))))).toEqual(
      result
    );
  });

  it("分组结果即使包含实体字段也不会继承第一条正文", async () => {
    const source = { kind: "card", id: "7" };
    const result = await executeQuery(
      parseQuery("TABLE source, count() AS 数量 FROM cards GROUP BY source"),
      async () => ({
        items: [{ id: "card:7", source }],
        details: { "card:7": target },
      }),
      context
    );
    expect(result.rows[0].detail).toBeNull();
    expect(result.rows[0].values.数量).toBe(1);
  });

  it("来源元数据不占用普通表中同名的用户字段", async () => {
    const page = await collectQueryData(
      async () => ({
        items: [{ id: "r1", detail: "用户正文说明" }],
        details: { r1: { kind: "entity", ref: { kind: "table-row", tableId: 4, rowId: "r1" } } },
        fields: [{ key: "detail", title: "说明", type: "text" }],
      }),
      "tables"
    );
    const result = await executeQuery(
      parseQuery('TABLE field("detail") AS 正文 FROM tables'),
      async () => page,
      context
    );
    expect(result.rows[0].values.正文).toBe("用户正文说明");
    expect(result.rows[0].detail).toEqual({
      kind: "entity",
      ref: { kind: "table-row", tableId: 4, rowId: "r1" },
    });
  });

  it("旧脚本仅有唯一实体来源时恢复详情，歧义与显式关闭不猜测", () => {
    const entityColumns: QueryResult["columns"] = [
      { key: "source", title: "来源", type: "entity" },
      { key: "other", title: "关联", type: "entity" },
    ];
    const result = validateQueryResult({
      columns: entityColumns,
      rows: [
        { id: "one", values: { source: { kind: "article", id: 9 } } },
        {
          id: "two",
          values: { source: { kind: "article", id: 9 }, other: { kind: "card", id: 7 } },
        },
        { id: "off", values: { source: { kind: "article", id: 9 } }, detail: null },
        { id: "explicit", values: { source: { kind: "article", id: 9 } }, detail: target },
      ],
    });
    expect(result.rows.map(row => row.detail)).toEqual([
      { kind: "entity", ref: { kind: "article", id: "9" } },
      null,
      null,
      target,
    ]);
  });

  it.each([
    { kind: "content", ref: { contentId: 1 } },
    { kind: "content", ref: { contentId: 1, createdAt: Infinity } },
    { kind: "entity", ref: { kind: "card", id: "1e3" } },
    { kind: "entity", ref: { kind: "table-row", tableId: -1, rowId: "r" } },
    { kind: "component", ref: { kind: "card", id: "7" } },
  ])("非法显式目标在结果边界报出所属行：%j", detail => {
    expect(() =>
      validateQueryResult({ columns, rows: [{ id: "broken-row", values: {}, detail }] })
    ).toThrow("broken-row");
  });

  // 任务详情直接按身份打开可写抽屉：脚本给出的 key 必须是可解析的任务身份，周期任务保留发生日期
  it("任务详情目标只接受可解析的任务身份，并保留周期发生日期", () => {
    const occurrence = "todo:12:1700000000000@2026-11-29";
    expect(readQueryDetailTarget({ kind: "task", ref: { key: occurrence } })).toEqual({
      kind: "task",
      ref: { key: occurrence },
    });
    expect(() => readQueryDetailTarget({ kind: "task", ref: { key: "我的待办" } })).toThrow();
    expect(() => readQueryDetailTarget({ kind: "task", ref: { key: 12 } })).toThrow();
  });
});
