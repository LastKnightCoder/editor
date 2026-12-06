import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import schema from "@tau/db-schema/schema/main.sql?raw";

vi.mock("../../database", () => ({ default: {} }));
vi.mock("electron");
vi.mock("../../video-note-index-queue");

import ComposeBoardTable from "../compose-board";
import ContentTable from "../content";
import { must } from "../../../test-support";

const refCount = (db: Database.Database, pageId: number) =>
  (
    db.prepare(`SELECT ref_count FROM white_board_contents WHERE id = ?`).get(pageId) as {
      ref_count: number;
    }
  ).ref_count;

describe("compose_boards", () => {
  let db: Database.Database;
  let contentId: number;

  beforeEach(() => {
    db = new Database(":memory:");
    db.exec(schema);
    contentId = ContentTable.createContent(db, { content: [] });
  });
  afterEach(() => db.close());

  it("懒创建一页画布且不建白板行；重复 ensure 返回同一块、不覆盖意图", () => {
    expect(ComposeBoardTable.get(db, contentId)).toBeNull();
    const board = ComposeBoardTable.ensure(db, contentId, "  写间隔重复  ");
    expect(board).toMatchObject({ contentId, intent: "写间隔重复", dismissed: [] });
    expect(refCount(db, board.pageId)).toBe(1);
    expect(db.prepare(`SELECT COUNT(*) AS n FROM white_boards`).get()).toEqual({ n: 0 });

    const again = ComposeBoardTable.ensure(db, contentId, "别的");
    expect(again.pageId).toBe(board.pageId);
    expect(again.intent).toBe("写间隔重复");
    expect(
      must(
        ComposeBoardTable.setIntent(db, contentId, "新意图"),
        "ComposeBoardTable.setIntent(db, contentId, '新..."
      ).intent
    ).toBe("新意图");
  });

  it("正文不存在时拒绝建板", () => {
    expect(() => ComposeBoardTable.ensure(db, 999)).toThrow();
  });

  it("移走的资料去重累积", () => {
    ComposeBoardTable.ensure(db, contentId);
    ComposeBoardTable.dismiss(db, contentId, ["card:1", "article:2"]);
    const board = ComposeBoardTable.dismiss(db, contentId, ["card:1", "card:3"]);
    expect(must(board, "board").dismissed).toEqual(["card:1", "article:2", "card:3"]);
  });

  it("摘要按实体去重数文档卡，含 frame 里的", () => {
    expect(ComposeBoardTable.summary(db, contentId)).toBeNull();
    const { pageId } = ComposeBoardTable.ensure(db, contentId);
    expect(ComposeBoardTable.summary(db, contentId)).toEqual({ documents: 0 });
    const doc = (kind: string, id: number) => ({ type: "document", entityRef: { kind, id } });
    const data = {
      children: [
        doc("card", 1),
        { type: "frame", children: [doc("card", 1), doc("article", 2)] },
        { type: "text" },
      ],
    };
    db.prepare(`UPDATE white_board_contents SET data = ? WHERE id = ?`).run(
      JSON.stringify(data),
      pageId
    );
    expect(ComposeBoardTable.summary(db, contentId)).toEqual({ documents: 2 });

    // v3 托管投影使用稳定 entity（含 recovery），按去重统计
    const v3Data = {
      version: 3,
      children: [
        { type: "document", entity: { sourceId: "lib", kind: "card", entityId: "u1" } },
        {
          type: "frame",
          children: [
            { type: "document", entity: { sourceId: "lib", kind: "card", entityId: "u1" } },
          ],
        },
      ],
      recovery: [
        { type: "document", entity: { sourceId: "lib", kind: "article", entityId: "u2" } },
      ],
    };
    db.prepare(`UPDATE white_board_contents SET data = ? WHERE id = ?`).run(
      JSON.stringify(v3Data),
      pageId
    );
    expect(ComposeBoardTable.summary(db, contentId)).toEqual({ documents: 2 });
  });

  it("正文释放后保留素材板；对账只清理正文已不存在的孤儿", () => {
    const { pageId } = ComposeBoardTable.ensure(db, contentId);
    expect(ComposeBoardTable.contentIdsOfPages(db, [pageId]).get(pageId)).toBe(contentId);
    ContentTable.deleteContent(db, contentId);
    expect(ComposeBoardTable.get(db, contentId)).toMatchObject({ contentId, pageId });
    expect(refCount(db, pageId)).toBe(1);

    const other = ContentTable.createContent(db, { content: [] });
    const orphan = ComposeBoardTable.ensure(db, other);
    db.prepare(`DELETE FROM contents WHERE id = ?`).run(other);
    expect(ComposeBoardTable.removeOrphans(db)).toBe(1);
    expect(refCount(db, orphan.pageId)).toBe(0);
  });
});
