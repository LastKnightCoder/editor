import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import mainSchema from "@tau/db-schema/schema/main.sql?raw";
import PathUtil from "../../../utils/PathUtil";
import { LibraryMemorySources } from "../sources";
import OperationTable from "../../tables/operation";
import { onOperationRecorded } from "../../operation-events";

function present<T>(value: T | null | undefined): T {
  if (value == null) throw new Error("缺少测试资料");
  return value;
}

vi.mock("electron");
vi.mock("../../video-note-index-queue");
vi.mock("../../database", () => ({ default: {} }));
vi.mock("../../user-setting", () => ({ default: {} }));

afterEach(() => vi.restoreAllMocks());

describe("个人记忆的真实资料来源", () => {
  it("活动按已核验目标读取，旧原地址不连接到当前同号正文", () => {
    const db = new Database(":memory:");
    try {
      db.exec(mainSchema);
      db.exec(
        "INSERT INTO contents(id,create_time,update_time,content,count,ref_count)VALUES(1,1,2,'[]',0,1),(9,1,2,'[]',0,1)"
      );
      const at = Date.now() - 1000;
      const insert = db.prepare(
        "INSERT INTO operation(operation_time,operation_id,operation_content_type,operation_action,subject)VALUES(?,1,'content','update',?)"
      );
      insert.run(at, JSON.stringify({ v: 1, kind: "entity", table: "contents", target: "9" }));
      insert.run(
        at,
        JSON.stringify({
          v: 1,
          kind: "legacy",
          source: "old",
          key: ["text", "636F6E74656E74", "integer", "31"],
        })
      );
      const sources = new LibraryMemorySources(db),
        rows = sources.list("activity", "", 10);
      expect(rows).toHaveLength(1);
      expect(rows[0].id).toMatch(/^9:/);
      expect(sources.head({ kind: "activity", id: rows[0].id.replace(/^9:/, "1:") })).toBeNull();
    } finally {
      db.close();
    }
  });
  it("只把真实更新流水按日聚合为编辑活动，不把新建和卡片知识当作用户经历", () => {
    const db = new Database(":memory:");
    const recorded: string[] = [];
    const unsubscribe = onOperationRecorded(event => recorded.push(event.action));
    try {
      db.exec(mainSchema);
      db.prepare(
        "INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES(1,1,2,?,30,1)"
      ).run(
        JSON.stringify([
          { children: [{ text: "Rust 学习资料" }] },
          { children: [{ text: "不可写入个人记忆的知识点定义" }] },
        ])
      );
      db.exec("INSERT INTO cards(id,create_time,update_time,content_id) VALUES(2,1,2,1)");
      const sources = new LibraryMemorySources(db);
      const at = Date.now() - 10_000;
      OperationTable.insertOperation(db, "content", "insert", 1, at);
      expect(sources.list("activity", "", 10)).toEqual([]);
      OperationTable.insertOperation(db, "content", "update", 1, at + 1000);
      OperationTable.insertOperation(db, "content", "update", 1, at + 2000);
      const rows = sources.list("activity", "", 10);
      expect(rows).toHaveLength(1);
      expect(recorded).toEqual(["insert", "update", "update"]);
      expect(sources.read(present(sources.head(rows[0]))).parts).toEqual([]);
      OperationTable.insertOperation(db, "content", "update", 1, at + 3000);
      const snapshot = sources.read(present(sources.head(rows[0])));
      expect(snapshot.parts[0].text).toContain("编辑了资料《Rust 学习资料》");
      expect(snapshot.parts[0].text).not.toContain("知识点定义");
      expect(snapshot.parts[0].observedAt).toBe(at + 3000);
      expect(snapshot.parts[0].role).toBe("activity");
    } finally {
      unsubscribe();
      db.close();
    }
  });

  it("按正文块定位已提交的引文，并用本地日期和分钟还原当前日程", () => {
    const db = new Database(":memory:");
    try {
      db.exec(mainSchema);
      const start = new Date(2026, 10, 10).getTime();
      const blocks = [
        { children: [{ text: "评审草稿" }] },
        { children: [{ text: "" }] },
        { children: [{ text: "决定从现有记忆重新整理" }] },
      ];
      db.prepare(
        "INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES(1,1,2,?,30,1)"
      ).run(JSON.stringify(blocks));
      db.exec("INSERT INTO cards(id,create_time,update_time,content_id) VALUES(2,1,2,1)");
      db.exec(
        "INSERT INTO calendar(id,create_time,update_time,title,color) VALUES(1,1,2,'工作','')"
      );
      db.prepare(`INSERT INTO calendar_event(id,create_time,update_time,calendar_id,title,start_date,start_time,end_date,end_time)
        VALUES(2,1,2,1,'评审',?,810,?,870)`).run(start, start);
      const sources = new LibraryMemorySources(db);
      const content = sources.read(present(sources.head({ kind: "content", id: "1" })));
      expect(
        content.validate({
          kind: "content",
          id: "1",
          anchor: content.parts[0].anchor,
          quote: "从现有记忆重新整理",
        })
      ).toMatchObject({ block: 2, target: { kind: "card", id: 2 } });
      const calendar = sources.read(present(sources.head({ kind: "calendar", id: "2" })));
      const expectedStart = new Date(start);
      expectedStart.setMinutes(810);
      const expectedEnd = new Date(start);
      expectedEnd.setMinutes(870);
      expect(calendar.parts[0].text).toContain(
        expectedStart.toLocaleString("zh-CN", { dateStyle: "medium", timeStyle: "short" })
      );
      expect(calendar.parts[0].expiresAt).toBe(expectedEnd.getTime());
    } finally {
      db.close();
    }
  });

  it("读取真实 pi 会话的当前分支，保留可打开的消息标识", () => {
    const temp = mkdtempSync(join(tmpdir(), "tau-memory-sources-"));
    vi.spyOn(PathUtil, "getAppDir").mockReturnValue(temp);
    const db = new Database(join(temp, "work.db"));
    try {
      db.exec(mainSchema);
      const file = "test.jsonl";
      db.prepare(`INSERT INTO chat_session(id,scope,session_file,title,create_time,update_time)
        VALUES('source','main-chat',?,'评审对话',1,2)`).run(file);
      const directory = join(temp, "sessions", "work");
      mkdirSync(directory, { recursive: true });
      const timestamp = "2026-11-06T08:00:00.000Z";
      writeFileSync(
        join(directory, file),
        [
          { type: "session", version: 3, id: "source", timestamp, cwd: temp },
          {
            type: "message",
            id: "first",
            parentId: null,
            timestamp,
            message: { role: "user", content: "评审先看方案对比" },
          },
        ]
          .map(entry => JSON.stringify(entry))
          .join("\n") + "\n"
      );
      const sources = new LibraryMemorySources(db);
      const source = { kind: "chat", id: "source" } as const;
      const head = present(sources.head(source));
      expect(sources.list("chat", "", 4)[0]?.modifiedAt).toBe(head.modifiedAt);
      const snapshot = sources.read(head);
      expect(snapshot.parts[0]).toMatchObject({
        messageId: "first",
        role: "user",
        text: "评审先看方案对比",
      });
      expect(
        snapshot.validate({ ...source, anchor: "first:0", quote: "先看方案对比" })
      ).toMatchObject({ messageId: "first", title: "评审对话" });
    } finally {
      db.close();
      rmSync(temp, { recursive: true, force: true });
    }
  });

  it("日记独立准入，补写与修订保持归属日期，改期、删文和删除片段使旧证据失效", () => {
    const db = new Database(":memory:");
    try {
      db.exec(mainSchema);
      const created = new Date(2026, 10, 7, 10).getTime();
      const quote = "我一直更重视自主安排时间";
      const blocks = [{ children: [{ text: quote }] }];
      db.prepare(
        "INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES(1,?,?,?,30,1)"
      ).run(created, created, JSON.stringify(blocks));
      db.prepare(
        "INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES(2,?,?,?,30,1)"
      ).run(created, created, JSON.stringify(blocks));
      db.exec("INSERT INTO cards(id,create_time,update_time,content_id) VALUES(2,1,2,2)");
      db.prepare(
        "INSERT INTO diary_entries(id,type,date,create_time,update_time) VALUES(1,'daily','2026-10-01',?,?)"
      ).run(created, created);
      db.prepare(
        "INSERT INTO diary_segments(id,diary_id,content_id,create_time,update_time) VALUES(3,1,1,?,?)"
      ).run(created, created);
      const sources = new LibraryMemorySources(db);
      const source = { kind: "diary", id: "3" } as const;
      expect(sources.list("diary", "", 10)).toEqual([{ ...source, modifiedAt: created }]);
      expect(sources.list("diary", "3", 10)).toEqual([]);
      expect(sources.recent("diary", 1)).toEqual([{ ...source, modifiedAt: created }]);
      const snapshot = sources.read(present(sources.head(source)));
      expect(snapshot.parts[0]).toMatchObject({
        role: "diary",
        title: "日记 · 2026-10-01",
        observedAt: new Date(2026, 9, 1).getTime(),
        target: { kind: "diary-moment", id: 3 },
      });
      const evidence = { ...source, anchor: snapshot.parts[0].anchor, quote };
      db.prepare("UPDATE contents SET content=?,update_time=? WHERE id=1").run(
        JSON.stringify([{ children: [{ text: "新增段落".repeat(1000) }] }, ...blocks]),
        created + 1
      );
      const edited = sources.read(present(sources.head(source)));
      expect(edited.validate(evidence)).toMatchObject({
        block: 1,
        observedAt: new Date(2026, 9, 1).getTime(),
      });
      db.prepare("UPDATE diary_entries SET date='2026-10-02',update_time=? WHERE id=1").run(
        created + 2
      );
      const moved = sources.read(present(sources.head(source)));
      expect(moved.validate(evidence)).toBeNull();
      const movedEvidence = {
        ...evidence,
        anchor: present(moved.parts.find(part => part.text.includes(quote))).anchor,
      };
      expect(moved.validate(movedEvidence)).toMatchObject({
        observedAt: new Date(2026, 9, 2).getTime(),
      });
      db.prepare("UPDATE contents SET content='[]',update_time=? WHERE id=1").run(created + 3);
      expect(sources.read(present(sources.head(source))).validate(movedEvidence)).toBeNull();
      db.exec("DELETE FROM diary_segments WHERE id=3");
      expect(sources.head(source)).toBeNull();
    } finally {
      db.close();
    }
  });
});
