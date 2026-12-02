import { prepareContentContract } from "@tau/db-schema/content-contracts";
import DailyNoteTable from "../tables/daily-note";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Descendant } from "slate";

vi.mock("electron", () => ({
  app: {
    getPath: () => "/tmp",
  },
  BrowserWindow: {
    getAllWindows: () => [],
  },
  ipcMain: {
    handle: vi.fn(),
  },
}));

vi.mock("../video-note-index-queue");

import MAIN_SCHEMA_SQL from "../../../../../../packages/db-schema/schema/main.sql?raw";
import ContentTable from "../tables/content";
import DiaryTable from "../tables/diary";
import {
  registerContentSession,
  unregisterContentSession,
} from "../collaboration/content-sessions";
import type { RuntimeSession } from "../collaboration/types";
import { must } from "../../test-support";

const paragraph = (text: string): Descendant[] => [
  { type: "paragraph", children: [{ text }] } as Descendant,
];

function createTestDatabase() {
  const db = new Database(":memory:");
  db.exec(MAIN_SCHEMA_SQL);
  return db;
}

describe("DiaryTable", () => {
  let db: Database.Database;

  beforeEach(() => {
    db = createTestDatabase();
  });

  afterEach(() => {
    db?.close();
  });

  it("建段失败时整篇创建回滚，不留下日期分组、正文或操作记录", () => {
    const before = ["contents", "diary_entries", "diary_segments", "operation"].map(table =>
      db.prepare(`SELECT * FROM ${table}`).all()
    );
    db.exec(
      "CREATE TEMP TRIGGER reject_diary_segment BEFORE INSERT ON diary_segments BEGIN SELECT RAISE(ABORT,'diary-segment-failure');END"
    );
    expect(() =>
      DiaryTable.createDiaryEntry(db, {
        type: "daily",
        date: "2026-12-02",
        weather: null,
        mood: null,
        segments: [paragraph("原文")],
      })
    ).toThrow("diary-segment-failure");
    expect(
      ["contents", "diary_entries", "diary_segments", "operation"].map(table =>
        db.prepare(`SELECT * FROM ${table}`).all()
      )
    ).toEqual(before);
  });

  it("提交阶段的外键失败不广播成功，也不留下正文与片段", async () => {
    const broadcastAll = vi.fn(),
      events = DiaryTable.getListenEvents();
    db.pragma("defer_foreign_keys=ON");
    await expect(
      events["create-diary-segment"](db, { diaryId: 999, content: paragraph("原文") }, {
        broadcastAll,
      } as unknown as Parameters<typeof DiaryTable.updateDiarySegment>[2])
    ).rejects.toThrow("FOREIGN KEY");
    expect(broadcastAll).not.toHaveBeenCalled();
    expect(db.prepare("SELECT * FROM contents").all()).toEqual([]);
    expect(db.prepare("SELECT * FROM diary_segments").all()).toEqual([]);
  });

  it("没有资源准备要求的普通创建命令不凭空加入空契约", async () => {
    const entry = await DiaryTable.getListenEvents()["create-diary-entry"](db, {
      type: "daily",
      date: "2026-12-02",
      weather: null,
      mood: null,
      content: paragraph("原文"),
    });
    expect(ContentTable.getContentById(db, entry.segments[0].contentId)?.content[0]).toMatchObject({
      children: [{ text: "原文" }],
    });
  });

  it("删除后段失败时前段与原正文仍完整保留，重试能一次删除", () => {
    const entry = DiaryTable.createDiaryEntry(db, {
      type: "daily",
      date: "2026-12-02",
      weather: null,
      mood: null,
      segments: [paragraph("甲"), paragraph("乙")],
    });
    const tables = ["contents", "diary_entries", "diary_segments", "operation"],
      before = tables.map(table => db.prepare(`SELECT * FROM ${table} ORDER BY id`).all());
    db.exec(
      `CREATE TEMP TRIGGER reject_diary_delete BEFORE DELETE ON diary_segments WHEN OLD.id=${entry.segments[1].id} BEGIN SELECT RAISE(ABORT,'diary-delete-failure');END`
    );
    expect(() => DiaryTable.deleteDiaryEntry(db, entry.id)).toThrow("diary-delete-failure");
    expect(tables.map(table => db.prepare(`SELECT * FROM ${table} ORDER BY id`).all())).toEqual(
      before
    );
    db.exec("DROP TRIGGER reject_diary_delete");
    expect(DiaryTable.deleteDiaryEntry(db, entry.id)).toBe(1);
    expect(DiaryTable.getAllDiaryEntries(db)).toEqual([]);
  });

  it("最后片段移除后列表和热力数据为空，日期身份留给后续追加", () => {
    const entry = DiaryTable.createDiaryMoment(db, {
      date: "2026-12-02",
      content: paragraph("原片段"),
    });
    DiaryTable.deleteDiarySegment(db, entry.id);
    expect(DiaryTable.getAllDiaryEntries(db)).toEqual([]);
    expect(DiaryTable.getDiaryHeatmapData(db, 2026, 12)).toEqual([]);
    expect(DiaryTable.getDiaryEntryByDate(db, "2026-12-02")?.id).toBe(entry.diaryId);
    const next = DiaryTable.createDiaryMoment(db, {
      date: "2026-12-02",
      content: paragraph("后续片段"),
    });
    expect(next.diaryId).toBe(entry.diaryId);
    expect(DiaryTable.getDiaryHeatmapData(db, 2026, 12).map(row => row.date)).toEqual([
      "2026-12-02",
    ]);
  });

  it("新建日记、碎碎念及每日笔记保留原版本契约和未知字段", async () => {
    const { id, contract } = await prepareContentContract("plugin.fixture", {
      type: "fixture-source",
      kind: "block",
      isVoid: true,
      dataVersion: 1,
      collaboration: { textFields: ["source"] },
    });
    const content = [
      {
        type: "fixture-source",
        tauContract: id,
        source: "v1 源码",
        unknown: { keep: true },
        children: [{ type: "formatted", text: "" }],
      },
    ] as unknown as Descendant[];
    const contracts = { [id]: contract };
    const entry = DiaryTable.createDiaryEntry(db, {
      type: "daily",
      date: "2026-10-25",
      weather: null,
      mood: null,
      segments: [content, content],
      contracts,
    });
    const segment = DiaryTable.createDiarySegment(db, { diaryId: entry.id, content, contracts });
    const moment = DiaryTable.createDiaryMoment(db, { date: "2026-10-25", content, contracts });
    const daily = DailyNoteTable.createDailyNote(db, {
      date: "2026-10-25",
      content,
      contracts,
      contentId: 0,
    });
    const documents = [...entry.segments, segment, moment, daily].map(value =>
      must(
        ContentTable.getContentById(db, value.contentId),
        "ContentTable.getContentById(db, value.contentId)"
      )
    );
    for (const document of documents) {
      expect(document.contracts).toEqual(contracts);
      expect(document.content[0]).toMatchObject({
        tauContract: id,
        source: "v1 源码",
        unknown: { keep: true },
      });
    }
    expect(
      new Set(
        documents.map(document => (document.content[0] as unknown as { collabId: string }).collabId)
      ).size
    ).toBe(documents.length);
  });

  it("整体更新 content 时只覆盖首个 segment 并同步 word_count", () => {
    const entry = DiaryTable.createDiaryEntry(db, {
      type: "daily",
      date: "2026-06-21",
      weather: null,
      mood: null,
      tags: "[]",
      content: paragraph("旧"),
    });

    DiaryTable.updateDiaryEntry(
      db,
      {
        id: entry.id,
        content: paragraph("更新后"),
      },
      { broadcastOthers: vi.fn() } as never
    );

    const refreshed = DiaryTable.getDiaryEntryById(db, entry.id);
    const dbRow = db.prepare("SELECT word_count FROM diary_entries WHERE id = ?").get(entry.id) as {
      word_count: number;
    };
    const contentCounts = refreshed.segments.map(segment => {
      const content = ContentTable.getContentById(db, segment.contentId);
      return content?.count ?? 0;
    });

    expect(refreshed.segments).toHaveLength(1);
    expect(refreshed.content).toEqual(paragraph("更新后"));
    expect(dbRow.word_count).toBe(contentCounts.reduce((sum, count) => sum + count, 0));
    expect(refreshed.wordCount).toBe(dbRow.word_count);
  });

  it("content 挂协作会话时更新 segment 跳过内容替换并维护元数据", () => {
    const entry = DiaryTable.createDiaryEntry(db, {
      type: "daily",
      date: "2026-09-13",
      weather: null,
      mood: null,
      tags: "[]",
      segments: [paragraph("旧内容")],
    });
    const [segment] = entry.segments;
    const { create_time: contentCreatedAt } = db
      .prepare("SELECT create_time FROM contents WHERE id = ?")
      .get(segment.contentId) as { create_time: number };
    const session = {
      info: { mode: "local", source: { contentCreatedAt } },
    } as unknown as RuntimeSession;
    registerContentSession(db, segment.contentId, session);

    // 协作模式下内容由会话投影负责，修复前这里必抛 CONTENT_VERSION_CONFLICT
    const updated = DiaryTable.updateDiarySegment(
      db,
      { segmentId: segment.id, content: paragraph("新内容") },
      {} as never
    );

    const rawContent = db
      .prepare("SELECT content FROM contents WHERE id = ?")
      .get(segment.contentId) as { content: string };
    expect(JSON.parse(rawContent.content)).toEqual(paragraph("旧内容"));
    expect(updated?.id).toBe(segment.id);
    const operationCount = db
      .prepare(
        "SELECT COUNT(*) as count FROM operation WHERE operation_content_type = 'diary-entry' AND operation_action = 'update' AND operation_id = ?"
      )
      .get(entry.id) as { count: number };
    expect(operationCount.count).toBe(1);

    unregisterContentSession(session);
  });

  it("删除单个 segment 时先解除 diary_segments 外键再删除 content", () => {
    const entry = DiaryTable.createDiaryEntry(db, {
      type: "daily",
      date: "2026-06-22",
      weather: null,
      mood: null,
      tags: "[]",
      segments: [paragraph("第一段"), paragraph("第二段")],
    });
    const [firstSegment] = entry.segments;

    expect(() => DiaryTable.deleteDiarySegment(db, firstSegment.id)).not.toThrow();

    const deletedSegment = db
      .prepare("SELECT id FROM diary_segments WHERE id = ?")
      .get(firstSegment.id);
    const deletedContent = ContentTable.getContentById(db, firstSegment.contentId);

    expect(deletedSegment).toBeUndefined();
    expect(deletedContent).toBeNull();
  });

  it("删除旧数据迁移出的 segment 时会清理 diary_entries.content_id 残留引用", () => {
    const entry = DiaryTable.createDiaryEntry(db, {
      type: "daily",
      date: "2026-06-24",
      weather: null,
      mood: null,
      tags: "[]",
      segments: [paragraph("旧模型残留引用")],
    });
    const [segment] = entry.segments;
    db.prepare("UPDATE diary_entries SET content_id = ? WHERE id = ?").run(
      segment.contentId,
      entry.id
    );

    expect(() => DiaryTable.deleteDiarySegment(db, segment.id)).not.toThrow();

    const entryRow = db
      .prepare("SELECT content_id FROM diary_entries WHERE id = ?")
      .get(entry.id) as { content_id: number | null };

    expect(entryRow.content_id).toBeNull();
    expect(ContentTable.getContentById(db, segment.contentId)).toBeNull();
  });

  it("删除 diary entry 时逐段解除外键再删除 content", () => {
    const entry = DiaryTable.createDiaryEntry(db, {
      type: "daily",
      date: "2026-06-23",
      weather: null,
      mood: null,
      tags: "[]",
      segments: [paragraph("第一段"), paragraph("第二段")],
    });
    const contentIds = entry.segments.map(segment => segment.contentId);

    expect(() => DiaryTable.deleteDiaryEntry(db, entry.id)).not.toThrow();

    const remainingSegments = db
      .prepare("SELECT COUNT(*) as count FROM diary_segments WHERE diary_id = ?")
      .get(entry.id) as { count: number };
    const remainingContents = contentIds
      .map(contentId => ContentTable.getContentById(db, contentId))
      .filter(Boolean);

    expect(remainingSegments.count).toBe(0);
    expect(remainingContents).toHaveLength(0);
  });

  // 产品设计：标签与具体 segment 绑定，同一天多条日记各自独立打标签
  it("同一天的多个 segment 标签相互独立，更新互不影响", () => {
    const entry = DiaryTable.createDiaryEntry(db, {
      type: "daily",
      date: "2026-09-13",
      weather: null,
      mood: null,
      tags: "[]",
      segments: [paragraph("第一条"), paragraph("第二条")],
    });

    const first = entry.segments[0];

    const updatedFirst = DiaryTable.updateDiarySegment(db, {
      segmentId: first.id,
      tags: ["日常"],
    });
    expect(JSON.parse(must(updatedFirst, "updatedFirst").tags)).toEqual(["日常"]);

    const reloaded = DiaryTable.getDiarySegments(db, entry.id);
    expect(reloaded.map(segment => JSON.parse(segment.tags))).toEqual([["日常"], []]);
  });

  it("删除标签库中的标签会级联摘除所有 segment 上的该标签", () => {
    db.prepare(
      `INSERT INTO diary_tag_settings (name, color, sort, create_time, update_time)
       VALUES ('日常', '#1890ff', 0, 1, 1)`
    ).run();
    const entry = DiaryTable.createDiaryEntry(db, {
      type: "daily",
      date: "2026-09-14",
      weather: null,
      mood: null,
      tags: "[]",
      segments: [paragraph("a"), paragraph("b")],
    });
    DiaryTable.updateDiarySegment(db, { segmentId: entry.segments[0].id, tags: ["日常", "读书"] });
    DiaryTable.updateDiarySegment(db, { segmentId: entry.segments[1].id, tags: ["日常"] });

    DiaryTable.deleteDiaryTagSetting(db, "日常");

    const rows = db.prepare(`SELECT tags FROM diary_segments ORDER BY id`).all() as Array<{
      tags: string;
    }>;
    expect(JSON.parse(rows[0].tags)).toEqual(["读书"]);
    expect(JSON.parse(rows[1].tags)).toEqual([]);
  });

  it("create-diary-moment 当天无 entry 时建 entry，再次发布复用同一 entry 并写段级标签", () => {
    const first = DiaryTable.createDiaryMoment(db, {
      date: "2026-09-25",
      content: paragraph("第一条"),
      tags: ["工作", " 工作 ", ""],
    });
    const second = DiaryTable.createDiaryMoment(db, {
      date: "2026-09-25",
      content: paragraph("第二条"),
    });

    expect(first.entryDate).toBe("2026-09-25");
    expect(first.tags).toBe(JSON.stringify(["工作"]));
    expect(second.diaryId).toBe(first.diaryId);
    expect(second.tags).toBe("[]");
    expect(DiaryTable.getAllDiaryEntries(db)).toHaveLength(1);
    expect(DiaryTable.getDiaryEntryById(db, first.diaryId).segments).toHaveLength(2);
  });

  it("日记写命令通知全部窗口，读命令与无 ctx 调用不广播", async () => {
    const broadcastAll = vi.fn();
    const ctx = { broadcastAll } as unknown as Parameters<typeof DiaryTable.updateDiarySegment>[2];
    const events = DiaryTable.getListenEvents() as Record<string, (...args: unknown[]) => unknown>;

    await events["create-diary-moment"](db, { date: "2026-09-25", content: paragraph("x") }, ctx);
    events["get-all-diary-segments-flat"](db, ctx);
    await events["create-diary-moment"](db, { date: "2026-09-25", content: paragraph("y") });

    expect(broadcastAll).toHaveBeenCalledTimes(1);
    expect(broadcastAll).toHaveBeenCalledWith("diary:changed", { databaseName: ":memory:" });
  });
});

it("正文创建与更新以扩展统计为准，不接受调用方的过时计数", async () => {
  const { installDesktopPluginMetrics } = await import("../../../../shared/content-metrics");
  const db = createTestDatabase();
  try {
    installDesktopPluginMetrics([{ type: "example.source", textFields: ["source"] }]);
    const content = [
      { type: "example.source", source: "你好世界", children: [{ text: "" }] },
    ] as unknown as Descendant[];
    const id = ContentTable.createContent(db, { content, count: 999 });
    expect(ContentTable.getContentById(db, id)?.count).toBe(4);
    ContentTable.updateContent(db, id, { content: paragraph("hello world"), count: 999 });
    expect(ContentTable.getContentById(db, id)?.count).toBe(2);
    ContentTable.updateContent(db, id, {
      content: [
        { type: "image", url: "image.png", children: [{ text: "" }] },
      ] as unknown as Descendant[],
      count: 999,
    });
    expect(ContentTable.getContentById(db, id)?.count).toBe(0);
  } finally {
    installDesktopPluginMetrics([]);
    db.close();
  }
});
