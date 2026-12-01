import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron");

import { readTableFile, workbookBuffer } from "../data-table-io";

describe("表格文件读写", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "tau-table-io-"));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("导出的 Excel 读回时保留数字、布尔、本地日期与文本", async () => {
    const day = new Date(2026, 2, 1).getTime();
    const withTime = new Date(2026, 2, 1, 14, 30).getTime();
    const path = join(dir, "书单.xlsx");
    await writeFile(
      path,
      await workbookBuffer({
        format: "xlsx",
        fileName: "书单",
        headers: ["书名", "页数", "读完", "日期", "时间"],
        rows: [["挪威的森林", 384, true, { date: day }, { date: withTime }]],
      })
    );
    const file = await readTableFile(path);
    expect(file.sheets[0].rows).toEqual([
      ["书名", "页数", "读完", "日期", "时间"],
      ["挪威的森林", 384, true, { date: day }, { date: withTime }],
    ]);
  });

  it("CSV 去掉 BOM，引号里的逗号与换行保持在同一格", async () => {
    const path = join(dir, "notes.csv");
    await writeFile(path, '﻿书名,备注\r\n"三体","长篇, 科幻\n第一部"\r\n');
    const file = await readTableFile(path);
    expect(file.sheets).toEqual([
      { name: "notes", rows: [["书名", "备注"], ["三体", "长篇, 科幻\n第一部"]] },
    ]);
  });

  it("不支持的扩展名直接拒绝", async () => {
    const path = join(dir, "a.xls");
    await writeFile(path, "x");
    await expect(readTableFile(path)).rejects.toThrow("只能导入");
  });
});
