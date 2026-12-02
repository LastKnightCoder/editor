// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  QueryClient,
  InfiniteQueryObserver,
  QueryClientProvider,
  QueryObserver,
  notifyManager,
} from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import "../../../src/test-setup";
import {
  executeDatabaseCommand,
  executeDatabaseCommandWithReads,
  asynchronousDatabaseCommand,
} from "../../main/modules/database-command";
import {
  databaseQueryOptions,
  databaseQueryFunction,
  refreshDatabaseQueries,
} from "../../../src/services/database-query";
import {
  invokingCommandScope,
  rememberDatabaseConnection,
} from "../../../src/services/command-context";
import { invoke } from "../../../src/electron";
import type { DatabaseConnection } from "../../../src/types/database-connection";
import { connectReplicaQueryNotifications } from "../../main/modules/database-replication/live";
import { peer, exchange } from "./fixture";
import type { ReplicaStore } from "@tau/database-replication/store";
import { ensureMainSchema } from "../../main/modules/main-schema";
import CalendarTable from "../../main/modules/tables/calendar";
import CalendarGroupTable from "../../main/modules/tables/calendar-group";
import CalendarEventTable from "../../main/modules/tables/calendar-event";
import { useCalendarCatalog, useTodoSchedules } from "../../../src/features/schedule/queries";

vi.mock("electron");
vi.mock("../../main/modules/video-note-index-queue");
vi.mock("@/hooks/useDatabaseConnected", () => ({ default: () => true }));
vi.mock("@/stores/useSettingStore", async () => {
  const { create } = await import("zustand");
  return { default: create(() => ({ setting: { database: { active: "a.db" } } })) };
});
const ipc = vi.hoisted(() => {
  const value = {
    invoke: vi.fn(),
    listeners: new Map<string, Set<(...args: unknown[]) => void>>(),
  };
  Object.assign(window, {
    electron: {
      platform: "win32",
      invoke: value.invoke,
      on: (channel: string, listener: (...args: unknown[]) => void) => {
        const listeners = value.listeners.get(channel) ?? new Set();
        listeners.add(listener);
        value.listeners.set(channel, listeners);
      },
    },
  });
  return value;
});

type Handler = (database: Database.Database, ...args: unknown[]) => unknown;
const databases = new Map<string, { db: Database.Database; connection: DatabaseConnection }>();
const handlers = new Map<string, Handler>();
const clients: QueryClient[] = [],
  roots: Root[] = [],
  stores: ReplicaStore[] = [],
  cleanup: (() => void)[] = [];
const holds = new Map<
  string,
  { ready: PromiseWithResolvers<void>; release: PromiseWithResolvers<void> }
>();
const connection = (name = "a.db"): DatabaseConnection => ({
  databaseName: name,
  connectionId: `connection-${name}`,
});
notifyManager.setScheduler(queueMicrotask);

beforeEach(() => {
  ipc.invoke.mockReset();
  ipc.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
    const scope = args.pop() as {
      toolDatabaseName: string;
      toolDatabaseConnection: string;
      databaseReadTracking?: number;
    };
    const source = databases.get(scope.toolDatabaseName),
      handler = handlers.get(channel);
    if (!source || source.connection.connectionId !== scope.toolDatabaseConnection)
      throw new Error("DATABASE_CONNECTION_CHANGED");
    if (!handler) throw new Error(`unknown test command: ${channel}`);
    const result =
      scope.databaseReadTracking === 1
        ? await executeDatabaseCommandWithReads(
            source.db,
            source.connection,
            handler,
            source.db,
            ...args
          )
        : await executeDatabaseCommand(source.db, handler, source.db, ...args);
    const hold = holds.get(channel);
    if (hold) {
      holds.delete(channel);
      hold.ready.resolve();
      await hold.release.promise;
    }
    return result;
  });
});
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  for (const stop of cleanup.splice(0)) stop();
  for (const client of clients.splice(0)) client.clear();
  for (const store of stores.splice(0)) if (store.driver.db.open) store.close();
  for (const { db } of databases.values()) if (db.open) db.close();
  databases.clear();
  handlers.clear();
  holds.clear();
  document.body.replaceChildren();
});
function client() {
  const value = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: Infinity } },
  });
  clients.push(value);
  return value;
}
function source(name = "a.db", db = new Database(":memory:")) {
  const scope = connection(name);
  databases.set(name, { db, connection: scope });
  return { db, scope };
}
function observe<C extends object, T>(
  queryClient: QueryClient,
  scope: DatabaseConnection,
  key: string,
  commands: C,
  queryFn: (commands: C) => T | Promise<T>
) {
  const observer = new QueryObserver(
    queryClient,
    databaseQueryOptions(queryClient, scope, commands, {
      queryKey: [key, { connectionId: scope.connectionId }],
      queryFn,
    })
  );
  cleanup.push(observer.subscribe(() => undefined));
  return observer;
}
const commands = {
  notes: () => invoke<{ title: string }[]>("read-notes"),
  folders: () => invoke<{ title: string }[]>("read-folders"),
};
const notice = (scope: DatabaseConnection, tables: string[]) => ({
  ...scope,
  tables,
  revision: "1",
});

it("并行资料库与 await 后的连续查询分别采集真实依赖，只后台更新相关查询", async () => {
  const first = source(),
    second = source("b.db");
  for (const { db } of [first, second])
    db.exec("CREATE TABLE notes(title TEXT); CREATE TABLE folders(title TEXT)");
  handlers.set("read-notes", db => db.prepare("SELECT title FROM notes").all());
  handlers.set("read-folders", db => db.prepare("SELECT title FROM folders").all());
  const cache = client();
  let firstReads = 0,
    secondReads = 0;
  const left = observe(cache, first.scope, "left", commands, async api => {
    firstReads++;
    const notes = await api.notes();
    return [...notes, ...(await api.folders())];
  });
  const right = observe(cache, second.scope, "right", commands, api => {
    secondReads++;
    return api.notes();
  });
  await Promise.all([left.refetch(), right.refetch()]);
  expect(invokingCommandScope()).toBeUndefined();
  const before = { first: firstReads, second: secondReads };
  await refreshDatabaseQueries(cache, notice(first.scope, ["unrelated"]));
  expect(firstReads).toBe(before.first);
  expect(secondReads).toBe(before.second);
  first.db.prepare("INSERT INTO folders VALUES(?)").run("await 后读取的分组");
  await refreshDatabaseQueries(cache, notice(first.scope, ["folders"]));
  expect(left.getCurrentResult().data).toEqual([{ title: "await 后读取的分组" }]);
  expect(secondReads).toBe(before.second);
  await refreshDatabaseQueries(cache, {
    ...notice(first.scope, ["notes"]),
    connectionId: "retired-connection",
  });
  expect(firstReads).toBe(before.first + 1);
});

it("分页查询从空结果收到新事实后自动重查，分页参数不被读取依赖包装丢弃", async () => {
  const { db, scope } = source();
  db.exec("CREATE TABLE notes(title TEXT)");
  handlers.set("read-notes", db => db.prepare("SELECT title FROM notes ORDER BY title").all());
  const cache = client(),
    queryKey = ["infinite", scope.connectionId] as const;
  const observer = new InfiniteQueryObserver(cache, {
    queryKey,
    initialPageParam: 0,
    queryFn: databaseQueryFunction(
      cache,
      scope,
      commands,
      { queryKey },
      async (
        api,
        context: import("@tanstack/react-query").QueryFunctionContext<typeof queryKey, number>
      ) => {
        const rows = await api.notes();
        return { offset: context.pageParam, rows };
      }
    ),
    getNextPageParam: () => undefined,
  });
  cleanup.push(observer.subscribe(() => undefined));
  await observer.refetch();
  expect(observer.getCurrentResult().data?.pages).toEqual([{ offset: 0, rows: [] }]);
  db.exec("INSERT INTO notes VALUES('接收后的新文章')");
  await refreshDatabaseQueries(cache, notice(scope, ["notes"]));
  expect(observer.getCurrentResult().data?.pages).toEqual([
    { offset: 0, rows: [{ title: "接收后的新文章" }] },
  ]);
});

it("命令契约对象的 call 与普通函数一样携带读取依赖，空列表收到远端新增后原位刷新", async () => {
  const { db, scope } = source();
  db.exec("CREATE TABLE notes(title TEXT)");
  handlers.set("read-notes", db => db.prepare("SELECT title FROM notes ORDER BY title").all());
  const cache = client(),
    contracts = { notes: { channel: "read-notes", call: commands.notes } };
  const observer = observe(cache, scope, "contract-object", contracts, api => api.notes.call());
  await observer.refetch();
  expect(observer.getCurrentResult().data).toEqual([]);
  db.exec("INSERT INTO notes VALUES('文章新增')");
  await refreshDatabaseQueries(cache, notice(scope, ["notes"]));
  expect(observer.getCurrentResult().data).toEqual([{ title: "文章新增" }]);
});

it("查询的旧响应仍在途中时收到提交，结束后继续补读而不漏掉新数据", async () => {
  const { db, scope } = source();
  db.exec("CREATE TABLE notes(title TEXT); INSERT INTO notes VALUES('原记录')");
  handlers.set("read-notes", db => db.prepare("SELECT title FROM notes ORDER BY title").all());
  const cache = client(),
    observer = observe(cache, scope, "race", commands, api => api.notes());
  await observer.refetch();
  const held = { ready: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() };
  holds.set("read-notes", held);
  const loading = observer.refetch();
  await held.ready.promise;
  db.exec("INSERT INTO notes VALUES('新记录')");
  await refreshDatabaseQueries(cache, notice(scope, ["notes"]));
  expect(observer.getCurrentResult().isPending).toBe(false);
  held.release.resolve();
  await loading;
  await vi.waitFor(() =>
    expect(observer.getCurrentResult().data).toEqual([{ title: "原记录" }, { title: "新记录" }])
  );
  expect(observer.getCurrentResult().isPending).toBe(false);
});

it("异步业务命令不跨 await 开原生读取作用域，未知依赖只刷新所属连接", async () => {
  const { db, scope } = source();
  db.exec("CREATE TABLE notes(title TEXT)");
  handlers.set(
    "read-notes",
    asynchronousDatabaseCommand(async (db: Database.Database) => {
      await Promise.resolve();
      return db.prepare("SELECT title FROM notes").all();
    })
  );
  const cache = client(),
    observer = observe(cache, scope, "async", commands, api => api.notes());
  await observer.refetch();
  db.exec("INSERT INTO notes VALUES('异步读取')");
  await refreshDatabaseQueries(cache, notice(scope, ["any-changed-table"]));
  expect(observer.getCurrentResult().data).toEqual([{ title: "异步读取" }]);
  const response = await executeDatabaseCommandWithReads(db, scope, () =>
    db.prepare("SELECT title FROM notes").all()
  );
  expect(response.receipt.tables).toContain("main.notes");
  expect(db.inTransaction).toBe(false);
});

it("回执缺失或属于其他连接时拒绝结果，后续合法读取可恢复", async () => {
  const { db, scope } = source();
  db.exec("CREATE TABLE notes(title TEXT); INSERT INTO notes VALUES('合法记录')");
  handlers.set("read-notes", db => db.prepare("SELECT title FROM notes").all());
  const cache = client();
  for (const invalid of [
    [],
    {
      databaseReadTracking: 1,
      receipt: { ...scope, connectionId: "other", tables: ["main.notes"] },
      value: [{ title: "错误来源" }],
    },
  ]) {
    ipc.invoke.mockImplementationOnce(async () => invalid);
    const observer = observe(cache, scope, `invalid-${JSON.stringify(invalid)}`, commands, api =>
      api.notes()
    );
    const failed = await observer.refetch();
    expect(failed.isError).toBe(true);
    expect(failed.data).toBeUndefined();
    const recovered = await observer.refetch();
    expect(recovered.data).toEqual([{ title: "合法记录" }]);
  }
});

it("采集中的业务事务失败会回滚，释放作用域且不污染下一次读取", async () => {
  const { db, scope } = source();
  db.exec("CREATE TABLE notes(title TEXT); CREATE TABLE folders(title TEXT)");
  await expect(
    executeDatabaseCommandWithReads(db, scope, () => {
      db.prepare("INSERT INTO notes VALUES('必须回滚')").run();
      db.prepare("SELECT title FROM notes").all();
      throw new Error("业务失败");
    })
  ).rejects.toThrow("业务失败");
  expect(db.inTransaction).toBe(false);
  expect(db.prepare("SELECT title FROM notes").all()).toEqual([]);
  const next = await executeDatabaseCommandWithReads(db, scope, () =>
    db.prepare("SELECT title FROM folders").all()
  );
  expect(next.receipt.tables).toContain("main.folders");
  expect(next.receipt.tables).not.toContain("main.notes");
});

it("查询移除重建后旧响应不能污染新依赖，自定义查询摘要仍能正确刷新", async () => {
  const { db, scope } = source();
  db.exec(
    "CREATE TABLE notes(title TEXT); CREATE TABLE folders(title TEXT); INSERT INTO folders VALUES('新来源')"
  );
  handlers.set("read-notes", db => db.prepare("SELECT title FROM notes").all());
  handlers.set("read-folders", db => db.prepare("SELECT title FROM folders").all());
  const cache = client();
  cache.setQueryDefaults(["reused"], { queryKeyHashFn: key => JSON.stringify(["custom", key]) });
  const first = observe(cache, scope, "reused", commands, api => api.notes());
  await first.refetch();
  const held = { ready: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() };
  holds.set("read-notes", held);
  const pending = first.refetch();
  await held.ready.promise;
  first.destroy();
  cache.removeQueries({ queryKey: ["reused", { connectionId: scope.connectionId }], exact: true });
  let reads = 0;
  const second = observe(cache, scope, "reused", commands, api => {
    reads++;
    return api.folders();
  });
  await second.refetch();
  held.release.resolve();
  await pending;
  expect(second.getCurrentResult().data).toEqual([{ title: "新来源" }]);
  const before = reads;
  await refreshDatabaseQueries(cache, notice(scope, ["notes"]));
  expect(reads).toBe(before);
  db.exec("INSERT INTO folders VALUES('又一条')");
  await refreshDatabaseQueries(cache, notice(scope, ["folders"]));
  expect(second.getCurrentResult().data).toEqual([{ title: "新来源" }, { title: "又一条" }]);
});

it("真实增量接收自动通知依赖查询，原输入、焦点、选区和节点实例保留", async () => {
  const left = await peer(),
    right = await peer(left.checkpoint());
  stores.push(left, right);
  left.write(db => db.prepare("INSERT INTO notes(title,body)VALUES('原待办','')").run());
  await exchange(left, right);
  const { scope } = source("a.db", right.driver.db),
    cache = client();
  const statement = right.driver.db.prepare("SELECT title FROM notes ORDER BY title");
  handlers.set("read-notes", () => statement.all());
  cleanup.push(
    connectReplicaQueryNotifications(right, scope, change => {
      void refreshDatabaseQueries(cache, change);
    })
  );
  const rootElement = document.createElement("div");
  document.body.append(rootElement);
  const root = createRoot(rootElement);
  roots.push(root);
  const { useDatabaseQuery } = await import("../../../src/hooks/useDatabaseQuery");
  function Screen() {
    const result = useDatabaseQuery(commands, scope, {
      queryKey: ["screen", scope.connectionId],
      queryFn: api => api.notes(),
    });
    if (result.isPending) return <output role="status" />;
    return (
      <section>
        <input aria-label="draft" />
        <div>
          {result.data?.map(row => (
            <p key={row.title}>{row.title}</p>
          ))}
        </div>
      </section>
    );
  }
  await act(async () =>
    root.render(
      <QueryClientProvider client={cache}>
        <Screen />
      </QueryClientProvider>
    )
  );
  await act(async () => vi.waitFor(() => expect(rootElement.textContent).toContain("原待办")));
  const input = rootElement.querySelector("input");
  if (!input) throw new Error("draft input missing");
  input.value = "本机未提交草稿";
  input.focus();
  input.setSelectionRange(1, 4);
  left.write(db => db.prepare("INSERT INTO notes(title,body)VALUES('远端新待办','')").run());
  await act(async () => {
    await exchange(left, right);
  });
  await act(async () => vi.waitFor(() => expect(rootElement.textContent).toContain("远端新待办")));
  expect(rootElement.querySelector("input")).toBe(input);
  expect(rootElement.querySelector("[role=status]")).toBeNull();
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe("本机未提交草稿");
  expect([input.selectionStart, input.selectionEnd]).toEqual([1, 4]);
});

it("现有日历目录和待办安排 hook 由真实 SQL 依赖原位更新", async () => {
  const { db, scope } = source();
  ensureMainSchema(db);
  rememberDatabaseConnection(scope);
  const registrations = {
    ...CalendarTable.getListenEvents(),
    ...CalendarGroupTable.getListenEvents(),
    ...CalendarEventTable.getListenEvents(),
  };
  for (const [channel, handler] of Object.entries(registrations))
    handlers.set(channel, handler as Handler);
  const cache = client(),
    rootElement = document.createElement("div");
  document.body.append(rootElement);
  const root = createRoot(rootElement);
  roots.push(root);
  function Screen() {
    const catalog = useCalendarCatalog(),
      schedules = useTodoSchedules([42]);
    if (catalog.loading) return <output role="status" />;
    return (
      <section>
        <input aria-label="draft" />
        <output>
          {catalog.calendars.map(item => item.title).join("/")}|{schedules[42]?.count ?? 0}
        </output>
      </section>
    );
  }
  await act(async () =>
    root.render(
      <QueryClientProvider client={cache}>
        <Screen />
      </QueryClientProvider>
    )
  );
  await act(async () =>
    vi.waitFor(() => expect(rootElement.querySelector("input")).not.toBeNull())
  );
  const input = rootElement.querySelector("input");
  if (!input) throw new Error("draft input missing");
  input.value = "未保存输入";
  db.prepare(
    "INSERT INTO calendar(title,color,create_time,update_time)VALUES('远端日历','blue',1,1)"
  ).run();
  const calendarId = db
    .prepare("SELECT id FROM calendar WHERE title='远端日历'")
    .pluck()
    .get() as number;
  db.prepare(
    "INSERT INTO calendar_event(calendar_id,title,start_date,all_day,todo_item_id,create_time,update_time)VALUES(?,'远端安排',1,1,42,1,1)"
  ).run(calendarId);
  await act(async () => {
    await refreshDatabaseQueries(cache, notice(scope, ["calendar", "calendar_event"]));
  });
  await act(async () => vi.waitFor(() => expect(rootElement.textContent).toContain("远端日历|1")));
  expect(rootElement.querySelector("input")).toBe(input);
  expect(input.value).toBe("未保存输入");
});
