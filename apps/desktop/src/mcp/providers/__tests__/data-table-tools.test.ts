import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DataTable, DatabaseItemSummary } from "@/types";

const transport = vi.hoisted(() => {
  const invoke = vi.fn();
  window.electron = { platform: "darwin", invoke } as unknown as ElectronAPI;
  return { invoke };
});

const sandbox = vi.hoisted(() => ({
  startQuery: vi.fn(),
  retainQueryRuntime: vi.fn(() => vi.fn()),
}));

vi.mock("@tau/shared/query-database/client", () => ({
  retainQueryRuntime: sandbox.retainQueryRuntime,
  startQuery: sandbox.startQuery,
}));

import { dataTableToolsProvider } from "../data-table-tools";
import { getDatabaseConnection, rememberDatabaseConnection } from "@/services/command-context";

const context = {
  databaseName: "review.db",
  connectionId: "connection",
  toolCallId: "call",
  toolName: "read_data_table",
  source: "test",
};

let tables: Map<number, DataTable>;
let dbItems: DatabaseItemSummary[];

beforeEach(() => {
  rememberDatabaseConnection({
    databaseName: context.databaseName,
    connectionId: context.connectionId,
  });
  tables = new Map();
  dbItems = [];
  sandbox.startQuery.mockReset();
  sandbox.retainQueryRuntime.mockClear();
  transport.invoke.mockReset();

  transport.invoke.mockImplementation(async (channel: string, arg1?: unknown) => {
    if (channel === "data-table:get-detail") {
      return { table: tables.get(arg1 as number) ?? null, views: [] };
    }
    if (channel === "database-item:list") return dbItems;
    if (channel === "project:get-all-items") return [];
    if (channel === "database-item:create") {
      const payload = arg1 as { title: string; initialData?: unknown; query?: unknown };
      return { id: 101, dataTableId: 501, title: payload.title };
    }
    if (channel === "database-item:delete") return 1;
    if (channel === "data-table:apply-changes") {
      return tables.get((arg1 as { id: number }).id) ?? null;
    }
    if (channel === "data-table-query:update") {
      const req = arg1 as { tableId: number; definition: unknown; expectedRevision: number };
      return { definition: req.definition, revision: req.expectedRevision + 1 };
    }
    return [];
  });
});

const makeTable = (
  id: number,
  data: Pick<DataTable, "columns" | "rows"> & { query?: DataTable["query"] }
): DataTable => ({
  id,
  ...data,
  activeViewId: null,
  createTime: 0,
  updateTime: 0,
  refCount: 1,
});

async function executeTool(name: string, args: Record<string, unknown>) {
  const tool = dataTableToolsProvider.tools().find(item => item.name === name);
  if (!tool) throw new Error(`工具未注册：${name}`);
  const result = await tool.executor(args, context);
  if (!result || typeof result === "string") throw new Error("工具没有返回结构化结果");
  return result;
}

async function runTool(name: string, args: Record<string, unknown>) {
  return JSON.parse((await executeTool(name, args)).content);
}

describe("data-table-tools 读取与写入契约", () => {
  it("关联导出按目标字段格式给出标题，省略引用并保留既有公式结果", async () => {
    tables.set(
      2,
      makeTable(2, {
        columns: [{ id: "number", title: "编号", type: "number", isPrimary: true }],
        rows: [{ id: "target", number: 42 }],
      })
    );
    tables.set(
      1,
      makeTable(1, {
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
    const result = await runTool("read_data_table", { tableId: 1 });
    expect(result.columns.some((column: { type: string }) => column.type === "lookup")).toBe(false);
    expect(result.columns.some((column: { type: string }) => column.type === "formula")).toBe(true);
    expect(result.markdown).toContain("42");
    expect(result.markdown).toContain("17");
    expect(result.markdown).not.toContain("target");
  });

  it("关联目标无法读取时仍保留原行标识供诊断", async () => {
    tables.set(
      1,
      makeTable(1, {
        columns: [
          { id: "relation", title: "关联", type: "relation", config: { targetTableId: 2 } },
        ],
        rows: [{ id: "source", relation: ["target-id"] }],
      })
    );
    expect((await runTool("read_data_table", { tableId: 1 })).markdown).toContain("target-id");
  });

  it("list_data_tables 区分普通表与实时查询表，read_data_table 返回查询源码与 revision", async () => {
    tables.set(
      10,
      makeTable(10, {
        columns: [],
        rows: [],
        query: {
          definition: { version: 1, language: "dsl", code: "TABLE title FROM cards" },
          revision: 3,
        },
      })
    );
    dbItems = [
      {
        id: 7,
        title: "卡片查询",
        dataTableId: 10,
        desc: [],
        archived: false,
        pinned: false,
        createTime: 0,
        updateTime: 0,
        rowCount: null,
        openedAt: null,
      },
    ];
    const listed = await runTool("list_data_tables", {});
    expect(listed.databaseItems[0]).toMatchObject({
      kind: "query",
      queryLanguage: "dsl",
      queryRevision: 3,
    });
    const detail = await runTool("read_data_table", { tableId: 10 });
    expect(detail).toMatchObject({
      kind: "query",
      query: { language: "dsl", code: "TABLE title FROM cards", revision: 3 },
    });
  });

  it("upsert_data_table_rows 归一化日期与自动新建单选选项，拒绝写入公式列", async () => {
    tables.set(
      1,
      makeTable(1, {
        columns: [
          { id: "title", title: "书名", type: "text", isPrimary: true },
          {
            id: "status",
            title: "状态",
            type: "select",
            config: { options: [{ id: "opt-1", name: "在读", color: "blue" }] },
          },
          { id: "due", title: "截止日期", type: "date" },
          {
            id: "days",
            title: "剩余天数",
            type: "formula",
            config: { output: "number", expr: { kind: "literal", value: 1 } },
          },
        ],
        rows: [{ id: "r1", title: "旧书", status: "opt-1", due: null }],
      })
    );

    const okRes = await runTool("upsert_data_table_rows", {
      tableId: 1,
      rows: [
        { rowId: "r1", cells: { 状态: "重读中", 截止日期: "2026-12-15" } },
        { cells: { 书名: "新书", 状态: "在读" } },
      ],
    });
    expect(okRes).toMatchObject({
      ok: true,
      kind: "table-upsert-rows",
      addedCount: 1,
      updatedCount: 1,
      createdOptions: [{ columnId: "status", columnTitle: "状态", optionName: "重读中" }],
    });

    const applyCall = transport.invoke.mock.calls.find(c => c[0] === "data-table:apply-changes");
    expect(applyCall).toBeDefined();
    const payload = applyCall![1] as {
      columns?: Array<{ id: string; config?: { options?: Array<{ name: string }> } }>;
      rows: { upsert: Array<Record<string, unknown>> };
    };
    expect(
      payload.columns?.find(c => c.id === "status")?.config?.options?.map(o => o.name)
    ).toEqual(["在读", "重读中"]);
    expect(payload.rows.upsert[0].due).toEqual({
      start: new Date(2026, 11, 15, 0, 0, 0, 0).getTime(),
      end: null,
    });

    await expect(
      runTool("upsert_data_table_rows", {
        tableId: 1,
        rows: [{ rowId: "r1", cells: { 剩余天数: 5 } }],
      })
    ).rejects.toThrow("公式");
  });

  it("add_data_table_columns 编译校验公式列；delete_data_table_columns 保护主列", async () => {
    tables.set(
      1,
      makeTable(1, {
        columns: [
          { id: "title", title: "任务", type: "text", isPrimary: true },
          { id: "due", title: "截止日期", type: "date" },
          { id: "note", title: "备注", type: "text" },
        ],
        rows: [],
      })
    );

    const added = await runTool("add_data_table_columns", {
      tableId: 1,
      columns: [
        { title: "剩余天数", type: "formula", formula: 'dateDiff(today(), [截止日期], "day")' },
      ],
    });
    expect(added).toMatchObject({
      ok: true,
      kind: "table-add-columns",
      added: [{ title: "剩余天数", type: "formula", output: "number" }],
    });

    await expect(
      runTool("add_data_table_columns", {
        tableId: 1,
        columns: [{ title: "坏公式", type: "formula", formula: "unknownFn([任务])" }],
      })
    ).rejects.toThrow("校验失败");

    await expect(
      runTool("delete_data_table_columns", { tableId: 1, columnIds: ["任务"] })
    ).rejects.toThrow("主列");

    const delCol = await runTool("delete_data_table_columns", {
      tableId: 1,
      columnIds: ["备注"],
    });
    expect(delCol).toMatchObject({
      ok: true,
      kind: "table-delete-columns",
      deletedColumns: [{ id: "note", title: "备注" }],
    });
  });

  it("run / create / update_query_database 形成沙箱试跑校验闭环", async () => {
    // 1. 试跑失败时 create_query_database 拒绝落库
    sandbox.startQuery.mockReturnValueOnce({
      result: Promise.reject(new Error("第 2 行未知字段 deadline")),
      cancel: vi.fn(),
    });
    const failedCreate = await runTool("create_query_database", {
      title: "待办汇总",
      definition: { language: "dsl", code: "TABLE deadline FROM todos" },
    });
    expect(failedCreate).toMatchObject({
      ok: false,
      kind: "query-create",
    });
    expect(failedCreate.error).toContain("deadline");
    expect(transport.invoke).not.toHaveBeenCalledWith("database-item:create", expect.anything());

    // 2. 试跑通过后落库并返回验证结果
    sandbox.startQuery.mockReturnValueOnce({
      result: Promise.resolve({
        columns: [{ key: "title", title: "事项", type: "text" }],
        rows: [{ id: "t1", values: { title: "写测试" } }],
      }),
      cancel: vi.fn(),
    });
    const created = await runTool("create_query_database", {
      title: "待办汇总",
      definition: { language: "dsl", code: 'TABLE title AS "事项" FROM todos' },
    });
    expect(created).toMatchObject({
      ok: true,
      kind: "query-create",
      itemId: 101,
      tableId: 501,
      verified: true,
      totalRows: 1,
      previewRows: [{ title: "写测试" }],
    });

    // 3. update_query_database 携带 expectedRevision 更新
    tables.set(
      501,
      makeTable(501, {
        columns: [],
        rows: [],
        query: {
          definition: { version: 1, language: "dsl", code: 'TABLE title AS "事项" FROM todos' },
          revision: 2,
        },
      })
    );
    sandbox.startQuery.mockReturnValueOnce({
      result: Promise.resolve({
        columns: [{ key: "title", title: "事项", type: "text" }],
        rows: [{ id: "t1", values: { title: "写测试" } }],
      }),
      cancel: vi.fn(),
    });
    const updated = await runTool("update_query_database", {
      tableId: 501,
      definition: { language: "dsl", code: 'TABLE title AS "事项" FROM todos LIMIT 10' },
    });
    expect(updated).toMatchObject({
      ok: true,
      kind: "query-update",
      revision: 3,
      verified: true,
    });
  });

  it("delete_data_table_rows 与 delete_data_table 正常执行并拒绝非独立表", async () => {
    tables.set(
      1,
      makeTable(1, {
        columns: [{ id: "title", title: "任务", type: "text", isPrimary: true }],
        rows: [
          { id: "r1", title: "保留" },
          { id: "r2", title: "删除我" },
        ],
      })
    );
    dbItems = [
      {
        id: 22,
        title: "临时表",
        dataTableId: 1,
        desc: [],
        archived: false,
        pinned: false,
        createTime: 0,
        updateTime: 0,
        rowCount: 2,
        openedAt: null,
      },
    ];

    const delRows = await runTool("delete_data_table_rows", {
      tableId: 1,
      rowIds: ["r2"],
    });
    expect(delRows).toMatchObject({
      ok: true,
      kind: "table-delete-rows",
      deletedCount: 1,
      items: [{ rowId: "r2", title: "删除我" }],
    });

    const delTable = await runTool("delete_data_table", { tableId: 1 });
    expect(delTable).toMatchObject({
      ok: true,
      kind: "table-delete",
      itemId: 22,
      tableId: 1,
      title: "临时表",
    });
  });
});

it("试跑失败保留错误详情并提供上层可识别的失败标记", async () => {
  sandbox.startQuery.mockReturnValue({
    result: Promise.reject(new Error("query invalid")),
    cancel: vi.fn(),
  });
  const result = await executeTool("create_query_database", {
    title: "查询",
    definition: { language: "dsl", code: "bad" },
  });
  expect(result.metadata).toMatchObject({ isError: true });
  expect(JSON.parse(result.content)).toMatchObject({
    ok: false,
    databaseName: context.databaseName,
  });
  expect(JSON.parse(result.content).error).toContain("query invalid");
});

it.each([
  ["upsert_data_table_rows", { rows: [{ rowId: "r", cells: { 名称: "新值" } }] }],
  ["add_data_table_columns", { columns: [{ title: "新列", type: "text" }] }],
  ["delete_data_table_rows", { rowIds: ["r"] }],
  ["delete_data_table_columns", { columnIds: ["extra"] }],
])("%s 在提交时目标已删除则明确失败", async (name, args) => {
  tables.set(
    1,
    makeTable(1, {
      columns: [
        { id: "title", title: "名称", type: "text", isPrimary: true },
        { id: "extra", title: "其他", type: "text" },
      ],
      rows: [{ id: "r", title: "原值" }],
    })
  );
  const invoke = transport.invoke.getMockImplementation();
  if (!invoke) throw new Error("传输尚未初始化");
  transport.invoke.mockImplementation((channel, ...rest) =>
    channel === "data-table:apply-changes" ? Promise.resolve(null) : invoke(channel, ...rest)
  );
  await expect(executeTool(name, { tableId: 1, ...args })).rejects.toThrow("尚未保存");
});

it("普通写行始终携带列基线，且不会覆盖未触及的行字段", async () => {
  const columns = [
    { id: "title", title: "名称", type: "text" },
    { id: "n", title: "数量", type: "number" },
  ];
  tables.set(1, makeTable(1, { columns, rows: [{ id: "r", title: "保留" }] }));
  await executeTool("upsert_data_table_rows", {
    tableId: 1,
    rows: [{ rowId: "r", cells: { 数量: 2 } }],
  });
  const applied = transport.invoke.mock.calls.find(
    call => call[0] === "data-table:apply-changes"
  )?.[1];
  expect(applied).toMatchObject({
    expectedColumns: columns,
    rows: { upsert: [{ id: "r", n: 2 }], expected: [{ id: "r", n: null }] },
  });
  expect(applied.rows.upsert[0]).not.toHaveProperty("title");
});

it("整表删除没有命中时不报告成功", async () => {
  dbItems = [
    {
      id: 22,
      dataTableId: 1,
      title: "待删除",
      desc: [],
      archived: false,
      pinned: false,
      createTime: 0,
      updateTime: 0,
      rowCount: 0,
      openedAt: null,
    },
  ];
  const invoke = transport.invoke.getMockImplementation();
  if (!invoke) throw new Error("传输尚未初始化");
  transport.invoke.mockImplementation((channel, ...rest) =>
    channel === "database-item:delete" ? Promise.resolve(0) : invoke(channel, ...rest)
  );
  await expect(executeTool("delete_data_table", { itemId: 22 })).rejects.toThrow("重新读取");
});

it("失效关联目标不阻止修改其他字段或清空关联值", async () => {
  tables.set(
    1,
    makeTable(1, {
      columns: [
        { id: "title", title: "名称", type: "text" },
        { id: "rel", title: "关联", type: "relation", config: { targetTableId: 999 } },
      ],
      rows: [{ id: "r", title: "原值", rel: ["missing"] }],
    })
  );
  expect(
    (
      await runTool("upsert_data_table_rows", {
        tableId: 1,
        rows: [{ rowId: "r", cells: { 名称: "新值", 关联: [] } }],
      })
    ).ok
  ).toBe(true);
  await expect(
    executeTool("upsert_data_table_rows", {
      tableId: 1,
      rows: [{ rowId: "r", cells: { 关联: ["missing"] } }],
    })
  ).rejects.toThrow("不可写");
});

it("按标题写关联时，提交同时要求目标行在事务内仍存在", async () => {
  tables.set(
    2,
    makeTable(2, {
      columns: [{ id: "title", title: "名称", type: "text", isPrimary: true }],
      rows: [{ id: "target", title: "目标" }],
    })
  );
  tables.set(
    1,
    makeTable(1, {
      columns: [
        { id: "title", title: "名称", type: "text" },
        { id: "rel", title: "关联", type: "relation", config: { targetTableId: 2 } },
      ],
      rows: [{ id: "r", title: "原值" }],
    })
  );
  await executeTool("upsert_data_table_rows", {
    tableId: 1,
    rows: [{ rowId: "r", cells: { 关联: "目标" } }],
  });
  const applied = transport.invoke.mock.calls.find(
    call => call[0] === "data-table:apply-changes"
  )?.[1];
  expect(applied).toMatchObject({
    requiredRelationTargets: [{ tableId: 2, rowIds: ["target"] }],
    rows: { upsert: [{ id: "r", rel: ["target"] }] },
  });
});

it("创建查询在试跑前固定连接代次，试跑期间换库连接后拒绝迟到写入", async () => {
  const tool = dataTableToolsProvider.tools().find(tool => tool.name === "create_query_database");
  if (!tool) throw new Error("缺少创建查询工具");
  const executionContext = {
    databaseName: context.databaseName,
    toolCallId: "late-create",
    toolName: tool.name,
    source: "test",
  };
  let complete: (value: { columns: []; rows: [] }) => void = () => {
    throw new Error("试跑尚未开始");
  };
  sandbox.startQuery.mockReturnValue({
    result: new Promise(resolve => {
      complete = resolve;
    }),
    cancel: vi.fn(),
  });
  const invoke = transport.invoke.getMockImplementation();
  if (!invoke) throw new Error("传输尚未初始化");
  transport.invoke.mockImplementation((channel, ...args) => {
    if (channel === "database-item:create") {
      const metadata = args.at(-1) as { toolDatabaseConnection?: string };
      if (
        metadata.toolDatabaseConnection !==
        getDatabaseConnection(context.databaseName)?.connectionId
      ) {
        return Promise.reject(new Error("DATABASE_CONNECTION_CHANGED"));
      }
    }
    return invoke(channel, ...args);
  });
  const pending = tool.executor(
    { title: "旧连接试跑的查询", definition: { language: "dsl", code: "TABLE title FROM cards" } },
    executionContext
  );
  const rejected = expect(pending).rejects.toThrow("DATABASE_CONNECTION_CHANGED");
  rememberDatabaseConnection({ databaseName: context.databaseName, connectionId: "replacement" });
  complete({ columns: [], rows: [] });
  await rejected;
});
