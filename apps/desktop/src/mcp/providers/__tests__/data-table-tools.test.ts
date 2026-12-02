import { beforeEach, expect, it, vi } from "vitest";
import type { DataTable } from "@/types";
const transport = vi.hoisted(() => {
  const invoke = vi.fn();
  window.electron = { platform: "darwin", invoke } as unknown as ElectronAPI;
  return { invoke };
});
import { dataTableToolsProvider } from "../data-table-tools";
import { rememberDatabaseConnection } from "@/services/command-context";

const context = {
  databaseName: "review.db",
  connectionId: "connection",
  toolCallId: "call",
  toolName: "read_data_table",
  source: "test",
};
let tables: Map<number, DataTable>;
beforeEach(() => {
  rememberDatabaseConnection({
    databaseName: context.databaseName,
    connectionId: context.connectionId,
  });
  tables = new Map();
  transport.invoke.mockImplementation(async (channel: string, id: number) => {
    if (channel === "data-table:get-detail") return { table: tables.get(id) ?? null, views: [] };
    if (channel === "database-item:list" || channel === "project:get-all-items") return [];
    return [];
  });
});
const table = (id: number, data: Pick<DataTable, "columns" | "rows">): DataTable => ({
  id,
  ...data,
  activeViewId: null,
  createTime: 0,
  updateTime: 0,
  refCount: 1,
});
async function read() {
  const tool = dataTableToolsProvider.tools().find(tool => tool.name === "read_data_table");
  if (!tool) throw new Error("读取工具未注册");
  const result = await tool.executor({ tableId: 1 }, context);
  if (!result || typeof result === "string") throw new Error("读取工具没有返回结构化结果");
  return JSON.parse(result.content) as { columns: { type: string }[]; markdown: string };
}

it("关联导出按目标字段格式给出标题，省略引用并保留既有公式结果", async () => {
  tables.set(
    2,
    table(2, {
      columns: [{ id: "number", title: "编号", type: "number", isPrimary: true }],
      rows: [{ id: "target", number: 42 }],
    })
  );
  tables.set(
    1,
    table(1, {
      columns: [
        { id: "relation", title: "关联", type: "relation", config: { targetTableId: 2 } },
        {
          id: "lookup",
          title: "引用",
          type: "lookup",
          config: { relationColumnId: "relation", targetColumnId: "number", op: "sum" },
        },
        {
          id: "formula",
          title: "公式",
          type: "formula",
          config: { output: "number", expr: { kind: "literal", value: 17 } },
        },
      ],
      rows: [{ id: "source", relation: ["target"] }],
    })
  );
  const result = await read();
  expect(result.columns.some(column => column.type === "lookup")).toBe(false);
  expect(result.columns.some(column => column.type === "formula")).toBe(true);
  expect(result.markdown).toContain("42");
  expect(result.markdown).toContain("17");
  expect(result.markdown).not.toContain("target");
});

it("关联目标无法读取时仍保留原行标识供诊断", async () => {
  tables.set(
    1,
    table(1, {
      columns: [{ id: "relation", title: "关联", type: "relation", config: { targetTableId: 2 } }],
      rows: [{ id: "source", relation: ["target-id"] }],
    })
  );
  expect((await read()).markdown).toContain("target-id");
});
