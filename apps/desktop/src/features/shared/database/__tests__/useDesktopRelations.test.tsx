import { act, Activity, useCallback } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDatabaseStore, type DatabaseRef, type DatabaseRelationHost } from "@tau/database";
import type { ColumnDef, DataTable } from "@tau/shared/database-types";
import { useDesktopRelations } from "../useDesktopRelations";
import { useDatabaseConnectionId } from "@/hooks/useDatabaseCommands";
import {
  getDatabaseConnection,
  invokingCommandScope,
  rememberDatabaseConnection,
} from "@/services/command-context";

const transport = vi.hoisted(() => ({
  read: vi.fn(),
  patch: vi.fn(),
  update: vi.fn(),
  list: vi.fn(),
  changed: new Set<(event: unknown, message: { databaseName: string; tableId: number }) => void>(),
}));
vi.mock("@/commands/data-table", () => ({
  getDataTableById: transport.read,
  patchDataTableRow: transport.patch,
  updateDataTableChanges: transport.update,
}));
vi.mock("@/commands/database-item", () => ({ listDatabaseItems: transport.list }));
vi.mock("@/electron", () => ({
  on: (
    _: string,
    listener: (event: unknown, message: { databaseName: string; tableId: number }) => void
  ) => transport.changed.add(listener),
  off: (
    _: string,
    listener: (event: unknown, message: { databaseName: string; tableId: number }) => void
  ) => transport.changed.delete(listener),
}));
vi.mock("@/queryClient", () => ({
  queryClient: { fetchQuery: ({ queryFn }: { queryFn(): Promise<unknown> }) => queryFn() },
}));
vi.mock("@/page/PageProvider", () => ({ usePageOptional: () => null }));

const title: ColumnDef = { id: "title", title: "名称", type: "text", isPrimary: true };
const relation: ColumnDef = {
  id: "relation",
  title: "关联",
  type: "relation",
  config: { targetTableId: 2 },
};
const columns = [title, relation];
const writes = { current: { pending: 0, epoch: 0 } };
let store: ReturnType<typeof createDatabaseStore>;
let instance: { current: DatabaseRef | null };
let root: Root;
let element: HTMLDivElement;
let latest: DatabaseRelationHost | undefined;
let tables: Map<number, DataTable>;
const table = (id: number, name: string, fields: ColumnDef[] = [title]): DataTable => ({
  id,
  createTime: 0,
  updateTime: 0,
  activeViewId: null,
  refCount: 1,
  columns: fields,
  rows: [{ id: `r${id}`, title: name }],
});
function Probe() {
  const connectionId = useDatabaseConnectionId("a.db");
  const isCurrent = useCallback(
    () => getDatabaseConnection("a.db")?.connectionId === connectionId,
    [connectionId]
  );
  latest = useDesktopRelations(1, columns, "a.db", instance, isCurrent, writes, 0);
  return null;
}
async function render(mode: "visible" | "hidden" = "visible") {
  await act(async () =>
    root.render(
      <Activity mode={mode}>
        <Probe />
      </Activity>
    )
  );
}
async function changed(id: number) {
  await act(async () => {
    for (const listener of transport.changed) listener(null, { databaseName: "a.db", tableId: id });
  });
}
beforeEach(() => {
  transport.read.mockReset();
  transport.patch.mockReset();
  transport.update.mockReset();
  transport.changed.clear();
  rememberDatabaseConnection({ databaseName: "a.db", connectionId: "before" });
  writes.current = { pending: 0, epoch: 0 };
  tables = new Map([
    [1, table(1, "本表", columns)],
    [2, table(2, "旧标题")],
  ]);
  transport.read.mockImplementation(async (id: number) => tables.get(id) ?? null);
  transport.list.mockResolvedValue([{ dataTableId: 2, title: "目标", rowCount: 1 }]);
  store = createDatabaseStore(columns, tables.get(1)?.rows);
  instance = {
    current: {
      getColumns: () => store.getState().columns,
      getRows: () => store.getState().rows,
      dispatch: (command, source) => store.getState().dispatch(command, source),
      subscribeData: listener =>
        store.subscribe((state, previous) => {
          if (state.columns !== previous.columns || state.rows !== previous.rows) listener(state);
        }),
      addRow: row => store.getState().addRow(row),
      deleteRow: id => store.getState().deleteRow(id),
      updateRow: () => undefined,
      openRowDetail: () => undefined,
      setQuery: () => undefined,
    },
  };
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
});
afterEach(async () => {
  await act(async () => root.unmount());
  element.remove();
});

it("Activity 恢复后重新接收目标快照，隐藏期间的旧读取不能盖回新数据", async () => {
  await render();
  let complete: ((table: DataTable) => void) | undefined;
  transport.read.mockImplementationOnce(
    () =>
      new Promise<DataTable>(resolve => {
        complete = resolve;
      })
  );
  act(() => {
    for (const listener of transport.changed) listener(null, { databaseName: "a.db", tableId: 2 });
  });
  await act(async () => {
    await Promise.resolve();
  });
  await render("hidden");
  tables.set(2, table(2, "新标题"));
  await render();
  await act(async () => complete?.(table(2, "迟到旧标题")));
  expect(latest?.related.tables.get(2)?.rows[0].title).toBe("新标题");
});

it("连接换代重读目标，旧宿主的补丁回调不能进入新连接", async () => {
  await render();
  const old = latest;
  tables.set(2, table(2, "替换后的库"));
  await act(async () =>
    rememberDatabaseConnection({ databaseName: "a.db", connectionId: "after" })
  );
  expect(latest?.related.tables.get(2)?.rows[0].title).toBe("替换后的库");
  expect(await old?.patchRow?.(2, "r2", { title: "旧草稿" }, { title: "旧标题" })).toBe(false);
  let scope: ReturnType<typeof invokingCommandScope>;
  transport.patch.mockImplementation(async () => {
    scope = invokingCommandScope();
    return true;
  });
  await latest?.patchRow?.(2, "r2", { title: "改名" }, { title: "替换后的库" });
  expect(scope).toMatchObject({ databaseName: "a.db", connectionId: "after" });
});

it("外部新增反向列进入实例后加载目标及继续叠开所需的依赖", async () => {
  tables.set(2, table(2, "二级", [title, { ...relation, config: { targetTableId: 3 } }]));
  tables.set(3, table(3, "三级"));
  await render();
  const newRelation = { ...relation, id: "external", config: { targetTableId: 4 } };
  tables.set(4, table(4, "新反向目标"));
  tables.set(1, table(1, "本表", [...columns, newRelation]));
  await changed(1);
  expect(latest?.related.tables.get(3)?.rows[0].title).toBe("三级");
  expect(latest?.related.tables.get(4)?.rows[0].title).toBe("新反向目标");
});

it("刷新读取期间启动保存时丢弃旧读取，保留本地列和行修改", async () => {
  await render();
  let complete: ((table: DataTable) => void) | undefined;
  transport.read.mockImplementationOnce(
    () =>
      new Promise<DataTable>(resolve => {
        complete = resolve;
      })
  );
  act(() => {
    for (const listener of transport.changed) listener(null, { databaseName: "a.db", tableId: 1 });
  });
  writes.current.epoch++;
  store.getState().addColumn({ id: "local", title: "本地", type: "text" });
  store.getState().updateCellValue("r1", "title", "草稿");
  await act(async () => complete?.(table(1, "旧结果", columns)));
  expect(store.getState().columns.map(column => column.id)).toContain("local");
  expect(store.getState().rows[0].title).toBe("草稿");
});

it("关联行已创建后刷新失败仍返回创建结果，避免重试重复创建", async () => {
  await render();
  const report = vi.spyOn(console, "error").mockImplementation(() => undefined);
  transport.update.mockImplementation(async input => {
    const target = tables.get(2);
    if (!target) throw new Error("目标表不存在");
    const updated = { ...target, rows: [...target.rows, ...input.rows.upsert] };
    tables.set(2, updated);
    transport.read.mockRejectedValue(new Error("refresh unavailable"));
    return updated;
  });
  let created: string | null | undefined;
  await act(async () => {
    created = await latest?.createRow?.(2, "新增");
  });
  const result = latest?.related.tables.get(2)?.rows.find(row => row.id === created);
  expect(result?.title).toBe("新增");
  expect(tables.get(2)?.rows.filter(row => row.title === "新增")).toEqual([result]);
  report.mockRestore();
});

it("目标表退役通知会移除旧快照，并把关联目标标为缺失", async () => {
  await render();
  expect(latest?.related.tables.has(2)).toBe(true);
  const target = tables.get(2);
  if (!target) throw new Error("目标表不存在");
  tables.set(2, { ...target, refCount: 0 });
  await changed(2);
  expect(latest?.related.tables.has(2)).toBe(false);
  expect(latest?.related.missing.has(2)).toBe(true);
});
