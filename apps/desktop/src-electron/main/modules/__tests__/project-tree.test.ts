import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import MAIN_SCHEMA_SQL from "../../../../../../packages/db-schema/schema/main.sql?raw";
import { fallbackCommandContext } from "@tau/rpc";

vi.mock("electron", () => ({
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: vi.fn() },
}));
vi.mock("../video-note-index-queue");
import ProjectTable from "../tables/project";

let db: Database.Database;
beforeEach(() => {
  db = new Database(":memory:");
  db.exec(MAIN_SCHEMA_SQL);
});
afterEach(() => db.close());
function seed(size: number, text = "正文") {
  const children = Array.from({ length: size - 1 }, (_, i) => i + 2);
  db.prepare(
    "INSERT INTO project(id,create_time,update_time,title,desc,children) VALUES(7,1,1,'项目','[]','[1]')"
  ).run();
  const content = db.prepare(
    "INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES(?,1,1,?,1,1)"
  );
  const item = db.prepare(
    "INSERT INTO project_item(id,create_time,update_time,title,children,parents,projects,ref_type,ref_id,project_item_type,content_id,tags) VALUES(?,1,1,?,?,?,'[7]','',0,'document',?,'[]')"
  );
  const body = JSON.stringify([{ type: "paragraph", children: [{ type: "formatted", text }] }]);
  db.transaction(() => {
    for (let id = 1; id <= size; id++) {
      content.run(id, body);
      item.run(
        id,
        `文档 ${id}`,
        JSON.stringify(id === 1 ? children : []),
        id === 1 ? "[]" : "[1]",
        id
      );
    }
  })();
}

it("目录读取保留共享与循环引用的条目身份，不重复返回或包含不可达条目", () => {
  seed(4);
  db.prepare("UPDATE project SET children='[1,2,999]' WHERE id=7").run();
  db.prepare(
    "UPDATE project_item SET children=CASE id WHEN 1 THEN '[3]' WHEN 2 THEN '[3]' WHEN 3 THEN '[1]' ELSE '[]' END"
  ).run();
  const items = ProjectTable.getProjectTree(db, 7);
  expect(items.map(item => item.id).sort()).toEqual([1, 2, 3]);
  expect(items.find(item => item.id === 3)?.children).toEqual([1]);
  expect(items.every(item => !("content" in item) && !("count" in item))).toBe(true);
});

it("目录查询不求值正文快照，正文不可读取时仍能打开目录", () => {
  seed(2);
  let bodyReads = 0;
  db.function("blocked_body", () => {
    bodyReads++;
    throw new Error("正文暂不可读取");
  });
  db.exec(
    "DROP VIEW content_snapshots; CREATE VIEW content_snapshots AS SELECT id,create_time,update_time,blocked_body() AS content,count,ref_count FROM contents"
  );
  expect(ProjectTable.getProjectTree(db, 7).map(item => item.title)).toEqual(["文档 1", "文档 2"]);
  expect(bodyReads).toBe(0);
});

it("重复提交相同元数据不会改更新时间、增加操作或再次广播", () => {
  seed(2);
  const current = ProjectTable.getProjectItemsByIds(db, [2])[0];
  const context = { ...fallbackCommandContext, broadcastOthers: vi.fn() };
  const before = db.prepare("SELECT count(*) AS n FROM operation").get();
  const bodyOnly = { ...current, count: 100, content: [] };
  const unchanged = ProjectTable.updateProjectItem(db, bodyOnly, context);
  expect(unchanged?.title).toBe(current.title);
  expect(unchanged?.updateTime).toBe(current.updateTime);
  expect(unchanged?.content).toEqual(current.content);
  expect(db.prepare("SELECT count(*) AS n FROM operation").get()).toEqual(before);
  expect(context.broadcastOthers).not.toHaveBeenCalled();
  const renamed = ProjectTable.updateProjectItem(db, { ...current, title: "改名" }, context);
  expect(renamed?.title).toBe("改名");
  expect(context.broadcastOthers).toHaveBeenCalledTimes(1);
  ProjectTable.updateProjectItem(db, { ...current, title: "改名" }, context);
  expect(context.broadcastOthers).toHaveBeenCalledTimes(1);
});

it("标题补丁不会把并发移动后的父子关系回写为编辑器旧快照", () => {
  seed(2);
  const stale = ProjectTable.getProjectItemsByIds(db, [2])[0];
  db.prepare("UPDATE project SET children='[1,2]' WHERE id=7").run();
  db.prepare("UPDATE project_item SET children='[]' WHERE id=1").run();
  db.prepare("UPDATE project_item SET parents='[]' WHERE id=2").run();
  const saved = ProjectTable.updateProjectItemMetadata(db, { id: stale.id, title: "新标题" });
  expect(saved?.title).toBe("新标题");
  expect(saved?.parents).toEqual([]);
  expect(ProjectTable.getProjectTree(db, 7).find(item => item.id === 1)?.children).toEqual([]);
});

it("只保存标签保留服务器当前标题，相同补丁不会重复广播", () => {
  seed(2);
  db.prepare("UPDATE project_item SET title='服务器当前标题' WHERE id=2").run();
  const context = { ...fallbackCommandContext, broadcastOthers: vi.fn() };
  const saved = ProjectTable.updateProjectItemMetadata(
    db,
    { id: 2, title: undefined, tags: ["标签"] },
    context
  );
  expect(saved).toMatchObject({ title: "服务器当前标题", tags: ["标签"] });
  expect(context.broadcastOthers).toHaveBeenCalledTimes(1);
  ProjectTable.updateProjectItemMetadata(db, { id: 2, tags: ["标签"] }, context);
  expect(context.broadcastOthers).toHaveBeenCalledTimes(1);
});

it("完整条目分别携带元数据与正文时间，目录只使用元数据时间", () => {
  seed(2);
  db.prepare("UPDATE contents SET update_time=100 WHERE id=2").run();
  db.prepare("UPDATE project_item SET update_time=3 WHERE id=2").run();
  const full = ProjectTable.getProjectItemsByIds(db, [2])[0];
  expect(full).toMatchObject({ updateTime: 100, metadataUpdateTime: 3, contentUpdateTime: 100 });
  expect(ProjectTable.getProjectTree(db, 7).find(item => item.id === 2)?.updateTime).toBe(3);
});

it.runIf(process.env.TAU_PROJECT_TREE_STRESS === "1")(
  "大目录只传输元数据，可见正文批次与全量正文保持相同结果",
  async () => {
    const results = [];
    for (const size of [500, 5000, 10000]) {
      if (size !== 500) {
        db.close();
        db = new Database(":memory:");
        db.exec(MAIN_SCHEMA_SQL);
      }
      // 本基准验证读取；投影写入由正文协议回归覆盖，造数不运行全库写触发器。
      const triggers = db.prepare("SELECT name FROM sqlite_master WHERE type='trigger'").all() as {
        name: string;
      }[];
      for (const { name } of triggers) db.exec(`DROP TRIGGER "${name.replaceAll('"', '""')}"`);
      seed(size, "word ".repeat(1000));
      const started = performance.now();
      const metadata = ProjectTable.getProjectTree(db, 7);
      const metadataMs = performance.now() - started;
      const reading = performance.now();
      const full = ProjectTable.getProjectItemsByIds(
        db,
        metadata.map(item => item.id)
      );
      const fullMs = performance.now() - reading;
      const visibleIds = metadata.slice(-40).map(item => item.id);
      const visible = ProjectTable.getProjectItemsByIds(db, visibleIds);
      expect(new Set(metadata.map(item => item.id)).size).toBe(size);
      expect(visible).toEqual(full.filter(item => visibleIds.includes(item.id)));
      expect(metadata.every(item => !("content" in item))).toBe(true);
      results.push({
        size,
        metadataMs,
        fullMs,
        metadataBytes: Buffer.byteLength(JSON.stringify(metadata)),
        fullBytes: Buffer.byteLength(JSON.stringify(full)),
        visibleBytes: Buffer.byteLength(JSON.stringify(visible)),
      });
    }
    const { writeFile } = await import("node:fs/promises");
    await writeFile(
      "output/project-tree-performance/sqlite-tree-stress.json",
      JSON.stringify(
        {
          runtime: process.version,
          sqlite: db.prepare("SELECT sqlite_version() AS version").get(),
          results,
        },
        null,
        2
      )
    );
  },
  120000
);

it.each(["video", "audio"] as const)(
  "批量添加 %s 中途失败会回滚笔记与父文档，重试只写入一次",
  kind => {
    seed(1);
    const before = ProjectTable.getProjectTree(db, 7).map(item => item.id);
    const noteTable = kind === "video" ? "video_notes" : "audio_note_sources";
    db.exec(`CREATE TRIGGER reject_second BEFORE INSERT ON ${noteTable}
    WHEN json_extract(NEW.meta_info, '$.id') = 'b' BEGIN SELECT RAISE(ABORT, 'media rejected'); END;`);
    const input = {
      projectId: 7,
      parentId: 1,
      kind,
      group: { title: "合集", content: [] },
      items: ["a", "b"].map(id => ({ title: id, metaInfo: { type: "cloud.media", id } })),
    };
    expect(() => ProjectTable.addOnlineMedia(db, input)).toThrow("media rejected");
    expect(ProjectTable.getProjectTree(db, 7).map(item => item.id)).toEqual(before);
    expect(db.prepare(`SELECT id FROM ${noteTable}`).all()).toEqual([]);
    db.exec("DROP TRIGGER reject_second");
    const created = ProjectTable.addOnlineMedia(db, input);
    expect(created.items.map(item => item.title)).toEqual(["a", "b"]);
    expect(ProjectTable.getProjectItem(db, created.group!.id)?.children).toEqual(
      created.items.map(item => item.id)
    );
    expect(ProjectTable.getProjectItem(db, 1)?.children).toEqual([created.group!.id]);
  }
);
