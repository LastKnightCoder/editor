import { expect, it } from "vitest";
import type { TableViewConfig } from "@tau/database";
import { pruneMissingChartFields, queryViewReferences } from "../presentation";

it("查询改列后识别并清理图表的字段引用，保留其余配置", () => {
  const config: TableViewConfig = {
    columnOrder: [],
    rowOrder: [],
    filters: null,
    sorts: [],
    groupBy: null,
    viewOptions: {
      chart: {
        kind: "scatter",
        dimensionColumnId: "q:category",
        scatterXColumnId: "q:x",
        scatterYColumnId: "q:y",
        sizeColumnId: "q:size",
        valueColumnId: "q:v",
        secondaryValueColumnId: "q:second",
        splitColumnId: "q:split",
        heatmapDateColumnId: "q:date",
        sort: "desc",
      },
    },
  };
  expect([...queryViewReferences(config)].sort()).toEqual([
    "q:category",
    "q:date",
    "q:second",
    "q:size",
    "q:split",
    "q:v",
    "q:x",
    "q:y",
  ]);
  const next = pruneMissingChartFields(config, new Set(["q:x", "q:v"]));
  expect(queryViewReferences(next).has("q:x")).toBe(false);
  expect(queryViewReferences(next).has("q:v")).toBe(false);
  expect(next.viewOptions?.chart).toMatchObject({ scatterYColumnId: "q:y", sort: "desc" });
  expect(queryViewReferences(config).has("q:x")).toBe(true);
});
