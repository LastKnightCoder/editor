import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../database", () => ({ default: {} }));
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
import WhiteboardContentTable from "../tables/white-board-content";

function createTestDatabase() {
  const db = new Database(":memory:");
  db.exec(MAIN_SCHEMA_SQL);
  return db;
}

describe("WhiteboardContentTable content ref counting", () => {
  let db: Database.Database;

  beforeEach(() => {
    db = createTestDatabase();
  });

  afterEach(() => {
    db.close();
  });

  it("无资源索引表时释放媒体正文仍保留原文，白板页回收照常", () => {
    const contentId = ContentTable.createContent(db, {
      content: [
        { type: "image", url: "/saved.png", children: [{ text: "" }] },
        { type: "audio", src: "/saved.mp3", children: [{ text: "" }] },
      ] as any,
      count: 0,
    });
    ContentTable.deleteContent(db, contentId);
    expect(ContentTable.getContentById(db, contentId)?.content).toMatchObject([
      { type: "image", url: "/saved.png" },
      { type: "audio", src: "/saved.mp3" },
    ]);
    const board = WhiteboardContentTable.createWhiteboardContent(db, {
      name: "媒体白板",
      imgUrl: "",
      data: {
        children: [{ id: "image", type: "image", src: "/saved.png" }],
      } as any,
    });
    WhiteboardContentTable.deleteWhiteboard(db, board.id);
    WhiteboardContentTable.collectPendingReleases(db, { now: Date.now(), graceMs: 0 });
    expect(
      db.prepare("SELECT id FROM white_board_contents WHERE id=?").get(board.id)
    ).toBeUndefined();
  });

  it("同一白板中新增重复 contentId 时应增加引用，删除重复项时应只释放差量", () => {
    const contentId = ContentTable.createContent(db, {
      content: [{ type: "paragraph", children: [{ text: "白板笔记" }] }] as any,
      count: 1,
    });

    const whiteboardContent = WhiteboardContentTable.createWhiteboardContent(db, {
      name: "测试白板",
      imgUrl: "",
      data: {
        children: [
          {
            id: "richtext-1",
            type: "richtext",
            contentId,
            content: [],
          },
        ],
      } as any,
    });

    WhiteboardContentTable.updateWhiteboard(db, {
      id: whiteboardContent.id,
      name: whiteboardContent.name,
      imgUrl: whiteboardContent.imgUrl,
      data: {
        children: [
          {
            id: "richtext-1",
            type: "richtext",
            contentId,
            content: [],
          },
          {
            id: "richtext-2",
            type: "richtext",
            contentId,
            content: [],
          },
        ],
      } as any,
    });

    expect(ContentTable.getContentById(db, contentId)?.refCount).toBe(2);

    WhiteboardContentTable.updateWhiteboard(db, {
      id: whiteboardContent.id,
      name: whiteboardContent.name,
      imgUrl: whiteboardContent.imgUrl,
      data: {
        children: [
          {
            id: "richtext-1",
            type: "richtext",
            contentId,
            content: [],
          },
        ],
      } as any,
    });

    expect(ContentTable.getContentById(db, contentId)?.refCount).toBe(1);
  });
});

describe("白板页延迟回收", () => {
  let db: Database.Database;
  beforeEach(() => {
    db = new Database(":memory:");
    db.exec(MAIN_SCHEMA_SQL);
  });
  afterEach(() => db.close());

  const page = () =>
    Number(
      db
        .prepare(
          "INSERT INTO white_board_contents(create_time,update_time,data,ref_count) VALUES(1,1,?,1)"
        )
        .run(JSON.stringify({ children: [] })).lastInsertRowid
    );
  const exists = (id: number) =>
    Boolean(db.prepare("SELECT 1 FROM white_board_contents WHERE id = ?").get(id));
  const DAY = 24 * 60 * 60 * 1000;

  it("引用归零只登记，超过宽限期才删除；期间重新引用即撤销登记", () => {
    const released = page();
    const revived = page();
    WhiteboardContentTable.deleteWhiteboard(db, released);
    WhiteboardContentTable.deleteWhiteboard(db, revived);
    WhiteboardContentTable.incrementRefCount(db, revived);
    expect(
      WhiteboardContentTable.collectPendingReleases(db, { now: Date.now(), graceMs: DAY })
    ).toBe(0);
    expect(exists(released)).toBe(true);
    expect(
      WhiteboardContentTable.collectPendingReleases(db, { now: Date.now() + 2 * DAY, graceMs: DAY })
    ).toBe(1);
    expect(exists(released)).toBe(false);
    expect(exists(revived)).toBe(true);
  });

  it("登记机制出现前遗留的零引用页先补登记，等满宽限期再删", () => {
    const legacy = page();
    db.prepare("UPDATE white_board_contents SET ref_count = 0 WHERE id = ?").run(legacy);
    const now = Date.now();
    expect(WhiteboardContentTable.collectPendingReleases(db, { now, graceMs: DAY })).toBe(0);
    expect(exists(legacy)).toBe(true);
    expect(
      WhiteboardContentTable.collectPendingReleases(db, { now: now + DAY, graceMs: DAY })
    ).toBe(1);
    expect(exists(legacy)).toBe(false);
  });
});
