// @vitest-environment node
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import schema from "@tau/db-schema/schema/main.sql?raw";
import ProjectTable from "../project";
import ContentTable from "../content";
import { BATCH_DELETE_PROGRESS } from "../../../../../shared/batch-deletion";
import type { ProjectItemRemovalTarget } from "@/types/project";

vi.mock("electron");
vi.mock("../../video-note-index-queue");

let db: Database.Database;
beforeEach(() => {
  db = new Database(":memory:");
  db.exec(schema);
});
afterEach(() => db.close());

function project(id: number, children: number[]) {
  db.prepare(
    "INSERT INTO project(id,create_time,update_time,title,desc,children) VALUES(?,1,1,?,'[]',?)"
  ).run(id, `项目 ${id}`, JSON.stringify(children));
}
function item(id: number, children: number[], parents: number[], projects: number[]) {
  db.prepare(
    "INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES(?,1,1,'[]',0,1)"
  ).run(id);
  db.prepare(
    "INSERT INTO project_item(id,create_time,update_time,title,children,parents,projects,ref_type,ref_id,project_item_type,content_id,tags) VALUES(?,1,1,?,?,?,?,'',0,'document',?,'[]')"
  ).run(
    id,
    `文档 ${id}`,
    JSON.stringify(children),
    JSON.stringify(parents),
    JSON.stringify(projects),
    id
  );
}
const exists = (id: number) => Boolean(db.prepare("SELECT 1 FROM project_item WHERE id=?").get(id));
const remove = (targets: ProjectItemRemovalTarget[]) => {
  const impact = ProjectTable.previewItemRemoval(db, 10, targets);
  return ProjectTable.removeItemsBatch(db, 10, targets, impact.revision, "test-operation");
};

// 回归：共用父目录内的子节点曾被视为安全解绑，但实际释放了两个项目共用的边。
it("共用父子边的预检与真实删除一致，预检本身不改变任何记录", () => {
  project(10, [1]);
  project(20, [1]);
  item(1, [2], [], [10, 20]);
  item(2, [], [1], [10, 20]);
  const targets = [{ parentId: 1, itemId: 2 }];
  const operations = db.prepare("SELECT count(*) AS n FROM operation").get();
  const impact = ProjectTable.previewItemRemoval(db, 10, targets);
  expect(impact.removedItems.map(row => row.id)).toEqual([2]);
  expect(impact.affectedProjectIds.sort()).toEqual([10, 20]);
  expect(exists(2)).toBe(true);
  expect(db.prepare("SELECT count(*) AS n FROM operation").get()).toEqual(operations);
  const result = ProjectTable.removeItemsBatch(db, 10, targets, impact.revision, "shared-edge");
  expect(result.failed).toEqual([]);
  expect(exists(2)).toBe(false);
  expect(ProjectTable.getProjectTree(db, 20).map(row => row.id)).toEqual([1]);
});

it("仅移除共用根挂载时，其他项目的整棵子树保持完整", () => {
  project(10, [1]);
  project(20, [1]);
  item(1, [2], [], [10, 20]);
  item(2, [], [1], [10, 20]);
  const targets = [{ parentId: 0, itemId: 1 }];
  const impact = ProjectTable.previewItemRemoval(db, 10, targets);
  expect(impact.removedItems).toEqual([]);
  expect(impact.retainedItems.map(row => row.id)).toEqual([1, 2]);
  expect(remove(targets).remainingItemIds).toEqual([]);
  expect(ProjectTable.getProjectTree(db, 20).map(row => row.id)).toEqual([1, 2]);
});

it("确认期间新增子文档会阻断整批删除，保留已展示项与新增项", () => {
  project(10, [1]);
  item(1, [], [], [10]);
  const targets = [{ parentId: 0, itemId: 1 }];
  const impact = ProjectTable.previewItemRemoval(db, 10, targets);
  item(2, [], [1], [10]);
  db.prepare("UPDATE project_item SET children='[2]' WHERE id=1").run();
  expect(() =>
    ProjectTable.removeItemsBatch(db, 10, targets, impact.revision, "stale-plan")
  ).toThrow("项目目录已变化");
  expect(exists(1)).toBe(true);
  expect(exists(2)).toBe(true);
});

it("预检只读取目录元数据，不打开正文快照", () => {
  project(10, [1]);
  item(1, [2], [], [10]);
  item(2, [], [1], [10]);
  db.function("blocked_body", () => {
    throw new Error("正文尚不可读");
  });
  db.exec(
    "DROP VIEW content_snapshots; CREATE VIEW content_snapshots AS SELECT id,blocked_body() AS content FROM contents"
  );
  const impact = ProjectTable.previewItemRemoval(db, 10, [{ parentId: 0, itemId: 1 }]);
  expect(impact.removedItems.map(row => row.id)).toEqual([1, 2]);
});

it("单项事务失败保留该项，其他项提交并按真实身份重试", () => {
  project(10, [1, 2]);
  item(1, [], [], [10]);
  item(2, [], [], [10]);
  db.exec(
    "CREATE TRIGGER refuse_second BEFORE DELETE ON project_item WHEN old.id=2 BEGIN SELECT RAISE(ABORT,'暂不可用'); END"
  );
  const targets = [
    { parentId: 0, itemId: 1 },
    { parentId: 0, itemId: 2 },
  ];
  const impact = ProjectTable.previewItemRemoval(db, 10, targets);
  const progress: Array<[number, number]> = [];
  const ctx = {
    broadcastOthers: () => undefined,
    broadcastAll: (channel: string, value: unknown) => {
      if (channel === BATCH_DELETE_PROGRESS) {
        const step = value as { done: number; total: number };
        progress.push([step.done, step.total]);
      }
    },
  };
  const result = ProjectTable.removeItemsBatch(db, 10, targets, impact.revision, "partial", ctx);
  expect(result).toMatchObject({ succeededCount: 1, failed: [{ id: "0:2", reason: "暂不可用" }] });
  expect(exists(1)).toBe(false);
  expect(exists(2)).toBe(true);
  expect(progress).toEqual([
    [1, 2],
    [2, 2],
  ]);
  db.exec("DROP TRIGGER refuse_second");
  expect(remove([{ parentId: 0, itemId: 2 }])).toMatchObject({ succeededCount: 1, failed: [] });
  expect(exists(2)).toBe(false);
});

it("协作预检在删除任何普通文档前阻断整批操作", () => {
  project(10, [1, 2]);
  item(1, [], [], [10]);
  item(2, [], [], [10]);
  db.prepare(
    "INSERT INTO collaboration_bindings(content_id,content_created_at,server_url,document_id) VALUES(2,1,'https://example.invalid','shared')"
  ).run();
  expect(ContentTable.deleteSafety(db, [1, 2, 2]).collaborativeContentIds).toEqual([2]);
  expect(() =>
    remove([
      { parentId: 0, itemId: 1 },
      { parentId: 0, itemId: 2 },
    ])
  ).toThrow("COLLABORATION_WRITE_REQUIRED");
  expect(ProjectTable.getProject(db, 10).children).toEqual([1, 2]);
  expect(exists(1)).toBe(true);
  expect(exists(2)).toBe(true);
});
