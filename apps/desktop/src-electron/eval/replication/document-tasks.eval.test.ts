// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
vi.mock("electron");
vi.mock("../../main/modules/video-note-index-queue");
import Database from "better-sqlite3";
import mainSchema from "@tau/db-schema/schema/main.sql?raw";
import indexSchema from "@tau/db-schema/schema/index.sql?raw";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import { ReplicaStore } from "@tau/database-replication/store";
import { managedReplicaDatabase } from "../../main/modules/database-replication/managed";
import { promoteDocTask } from "../../main/modules/doc-tasks/settings";
import { documentTaskPolicies } from "./document-tasks-fixture";
import { canonicalJson } from "@tau/db-schema/replication";
import { standardReplicaCodecs } from "@tau/collaboration/replication";
import { desktopReplicaCodecs } from "../../main/modules/database-replication/codecs";
import { contentReplicaProjection } from "../../main/modules/database-replication/content-projection";
import CalendarTable from "../../main/modules/tables/calendar";

it("正文复制投影保留本机撤销材料的准确出生持有，不把另一个生命期的旧pin算到新正文", async () => {
  const driver = new ReplicaDriver();
  driver.db.exec(mainSchema);
  const store = await ReplicaStore.open(
    driver,
    { source: "library", epoch: "local-pins", actor: "actor" },
    documentTaskPolicies(driver.db),
    undefined,
    undefined,
    desktopReplicaCodecs,
    { projector: contentReplicaProjection }
  );
  owned.push(() => store.close());
  store.write(db =>
    db.exec(
      "INSERT INTO contents(id,create_time,update_time,content,count,ref_count)VALUES(991,7,7,'[]',0,1);INSERT INTO task_assistant_content_pin VALUES('retained',991,7),('old-birth',991,6)"
    )
  );
  expect(driver.db.prepare("SELECT ref_count FROM contents WHERE id=991").pluck().get()).toBe(1n);
  store.refreshProjections();
  expect(driver.db.prepare("SELECT ref_count FROM contents WHERE id=991").pluck().get()).toBe(1n);
  store.write(db =>
    db.exec(
      "DELETE FROM task_assistant_content_pin WHERE operation_id='retained';UPDATE contents SET update_time=8 WHERE id=991"
    )
  );
  expect(driver.db.prepare("SELECT ref_count FROM contents WHERE id=991").pluck().get()).toBe(0n);
});

it("正文投影跳过声明为空的日历正文地址，复合出生引用只按正文编号读取", async () => {
  const driver = new ReplicaDriver();
  driver.db.exec(mainSchema);
  const store = await ReplicaStore.open(
    driver,
    { source: "library", epoch: "empty-body", actor: "actor" },
    documentTaskPolicies(driver.db, true),
    undefined,
    undefined,
    desktopReplicaCodecs,
    { projector: contentReplicaProjection }
  );
  owned.push(() => store.close());
  const managed = managedReplicaDatabase(store);
  const calendar = managed.transaction(() =>
    CalendarTable.createDirectory(managed, { title: "without body" })
  )();
  expect(calendar).toBeGreaterThan(0);
  store.write(db =>
    db.exec(
      `INSERT INTO contents(id,create_time,update_time,content,count,ref_count)VALUES(991,-5,1,'[]',0,1);INSERT INTO calendar_event(id,create_time,update_time,calendar_id,title,start_date,all_day)VALUES(992,1,1,${calendar},'schedule',1893456000000,1);INSERT INTO doc_task_calendar_link VALUES(992,991,-5,'task',NULL,NULL,1)`
    )
  );
  expect(() =>
    store.write(db => db.exec("UPDATE doc_task_calendar_link SET content_created_at=-4"))
  ).toThrow("doc_task_calendar_link");
  expect(
    store.driver.db
      .prepare("SELECT content_id,content_created_at FROM doc_task_calendar_link")
      .get()
  ).toEqual({ content_id: 991n, content_created_at: -5n });
});

const owned: (() => void)[] = [];
afterEach(() => {
  for (const close of owned.splice(0).reverse()) close();
});

it("两端离线转出同一正文任务只产生一份待办树和原文关联，普通用户新建的同名待办保持独立", async () => {
  const source = new ReplicaDriver();
  source.db.exec(mainSchema);
  const paragraph = (text: string) => ({
    type: "paragraph",
    children: [{ type: "formatted", text }],
  });
  const child = {
    type: "check-list-item",
    taskId: "child",
    checked: false,
    children: [paragraph("child task")],
  };
  const root = {
    type: "check-list-item",
    taskId: "root",
    checked: false,
    children: [paragraph("root task"), { type: "check-list", children: [child] }],
  };
  const content = [{ type: "check-list", children: [root] }];
  source.db.prepare("INSERT INTO contents VALUES(41,1,1,?,0,1)").run(JSON.stringify(content));
  source.db.exec(
    "INSERT INTO todo_group(id,title,create_time,update_time)VALUES(7,'group',1,1);INSERT INTO content_documents(content_id,document_id,format_version,contract_ids,revision)VALUES(41,'shared-document',4,'[]','original')"
  );
  const policies = documentTaskPolicies(source.db);
  for (const name of Object.keys(policies))
    if (
      ![
        "contents",
        "todo_group",
        "todo_item",
        "todo_note_link",
        "doc_task_settings",
        "doc_task_group_names",
      ].includes(name)
    )
      policies[name] = { scope: "local" };
  policies.contents = { ...policies.contents, columnScopes: {} };
  const left = await ReplicaStore.open(
    source,
    { source: "library", epoch: "document-tasks", actor: "left" },
    policies,
    undefined,
    undefined,
    standardReplicaCodecs
  );
  owned.push(() => left.close());
  const rightDriver = new ReplicaDriver();
  rightDriver.db.exec(mainSchema);
  const right = await ReplicaStore.open(
    rightDriver,
    { source: "library", epoch: "document-tasks", actor: "right" },
    policies,
    left.checkpoint(),
    undefined,
    standardReplicaCodecs
  );
  owned.push(() => right.close());
  const contentId = Number(right.driver.db.prepare("SELECT id FROM contents").pluck().get());
  right.driver.db
    .prepare(
      "INSERT INTO content_documents(content_id,document_id,format_version,contract_ids,revision)VALUES(?,'shared-document',4,'[]','original')"
    )
    .run(contentId);
  const promote = (store: ReplicaStore) => {
    const index = new Database(":memory:");
    index.exec(indexSchema);
    owned.push(() => index.close());
    const managed = managedReplicaDatabase(store);
    const id = Number(store.driver.db.prepare("SELECT id FROM contents").pluck().get());
    const group = Number(store.driver.db.prepare("SELECT id FROM todo_group").pluck().get());
    return managed.transaction(() => promoteDocTask(managed, index, id, "root", group))();
  };
  expect(promote(left).ok).toBe(true);
  expect(promote(right).ok).toBe(true);
  for (const frame of right.frames()) await left.receive(frame);
  left.reconcile();
  for (const frame of left.frames()) await right.receive(frame);
  right.reconcile();
  for (const store of [left, right]) {
    expect(store.driver.db.prepare("SELECT title FROM todo_item ORDER BY title").all()).toEqual([
      { title: "child task" },
      { title: "root task" },
    ]);
    expect(store.driver.db.prepare("SELECT count(*) FROM todo_note_link").pluck().get()).toBe(1n);
    expect(
      store.driver.db
        .prepare(
          "SELECT child.title FROM todo_item child JOIN todo_item root ON root.id=child.parent_id WHERE root.title='root task'"
        )
        .all()
    ).toEqual([{ title: "child task" }]);
    expect(promote(store).ok).toBe(true);
    store.write(db =>
      db
        .prepare(
          "INSERT INTO todo_item(group_id,title,create_time,update_time)VALUES((SELECT id FROM todo_group),'root task',9,9)"
        )
        .run()
    );
  }
  for (const frame of right.frames()) await left.receive(frame);
  left.reconcile();
  for (const frame of left.frames()) await right.receive(frame);
  right.reconcile();
  expect(canonicalJson(left.logicalRows())).toBe(canonicalJson(right.logicalRows()));
  expect(
    left.driver.db.prepare("SELECT count(*) FROM todo_item WHERE title='root task'").pluck().get()
  ).toBe(3n);
});
