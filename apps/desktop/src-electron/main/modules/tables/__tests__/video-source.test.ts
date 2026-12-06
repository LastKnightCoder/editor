// @vitest-environment node
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import schema from "@tau/db-schema/schema/main.sql?raw";
import { prepareContentContract } from "@tau/db-schema/content-contracts";
import { ContentIdentityTable } from "../content-identity";
import { inspectStoredContent } from "../content-document";
import ContentTable from "../content";
import ArticleTable from "../article";
import VideoNoteItemTable from "../video-note-item";
import VideoSourceTable from "../video-source";
import VideoNoteTable from "../video-note";
import { ContentDocumentTable } from "../content-document";

vi.mock("electron");

// 切断 tables → database 模块的循环依赖链
vi.mock("../../video-note-index-queue");

const doc = (text: string) =>
  [{ type: "paragraph", children: [{ type: "formatted", text }] }] as never;

describe("视频来源", () => {
  let db: Database.Database;

  const video = () =>
    Number(
      db
        .prepare("INSERT INTO video_notes (create_time, update_time, meta_info) VALUES (1, 1, ?)")
        .run(JSON.stringify({ type: "local", filePath: "D:/videos/a.mp4" })).lastInsertRowid
    );
  const content = () => ContentTable.createContent(db, { content: doc("笔记") });
  const hold = (videoNoteId: number, contentId: number) =>
    db
      .prepare(
        "INSERT INTO video_note_item (create_time, update_time, video_note_id, content_id, title) VALUES (1, 1, ?, ?, '')"
      )
      .run(videoNoteId, contentId);
  const contentExists = (contentId: number) =>
    db.prepare("SELECT id FROM contents WHERE id=?").get(contentId) !== undefined;
  const expectReleased = (contentId: number) => {
    expect(db.prepare("SELECT ref_count FROM contents WHERE id=?").get(contentId)).toEqual({
      ref_count: 0,
    });
    expect(
      db
        .prepare("SELECT content_id FROM content_pending_releases WHERE content_id=?")
        .get(contentId)
    ).toEqual({ content_id: contentId });
  };

  beforeEach(() => {
    db = new Database(":memory:");
    db.exec(schema);
    ContentIdentityTable.establishBaseline(db);
  });

  afterEach(() => db.close());

  it("视频引用节点有来源时登记 videoSource 关系，缺来源时不登记也不报错", async () => {
    const source = VideoSourceTable.reference(db, video());
    const { id, contract } = await prepareContentContract("host.video-timestamp", {
      type: "video-timestamp",
      dataVersion: 1,
      kind: "inline",
      isVoid: true,
    });
    const node = (collabId: string, extra: object) => ({
      type: "video-timestamp",
      collabId,
      tauContract: id,
      time: 3,
      ...extra,
      children: [{ text: "" }],
    });
    const { relations } = inspectStoredContent(
      [node("with", { source }), node("without", {}), node("broken", { source: { kind: "x" } })],
      { [id]: contract }
    );

    expect(relations).toEqual([{ nodeId: "with", slot: "videoSource", target: source }]);
  });

  it("旧节点推断来源：正文只被一个视频持有时返回该视频身份", () => {
    const videoNoteId = video();
    const contentId = content();
    hold(videoNoteId, contentId);

    expect(VideoSourceTable.infer(db, contentId)).toEqual(
      VideoSourceTable.reference(db, videoNoteId)
    );
  });

  it("旧节点推断来源：正文被两个视频持有或无视频持有时返回 null", () => {
    const shared = content();
    hold(video(), shared);
    hold(video(), shared);

    expect(VideoSourceTable.infer(db, shared)).toBeNull();
    expect(VideoSourceTable.infer(db, content())).toBeNull();
  });

  it("重新关联只更新同一来源，提交后向全部窗口广播可重新读取的元信息", () => {
    const id = video();
    const other = video();
    const source = VideoSourceTable.reference(db, id);
    const broadcasts: unknown[] = [];
    VideoSourceTable.relinkLocal(
      db,
      { source, filePath: __filename },
      {
        broadcastOthers: () => {
          throw new Error("应通知所有窗口");
        },
        broadcastAll: (channel, payload) => {
          expect(VideoNoteTable.getVideoNoteById(db, id).metaInfo).toMatchObject({
            filePath: __filename,
          });
          broadcasts.push({ channel, payload });
        },
      }
    );
    expect(VideoNoteTable.getVideoNoteById(db, other).metaInfo).toMatchObject({
      filePath: "D:/videos/a.mp4",
    });
    expect(broadcasts).toEqual([
      {
        channel: "video-source:updated",
        payload: expect.objectContaining({
          videoNoteId: id,
          source,
          metaInfo: { type: "local", filePath: __filename },
        }),
      },
    ]);
    expect(() =>
      VideoSourceTable.relinkLocal(db, { source, filePath: "does-not-exist.mp4" })
    ).toThrow();
    expect(VideoNoteTable.getVideoNoteById(db, id).metaInfo).toMatchObject({
      filePath: __filename,
    });
  });

  it("同一文档重复或同时引用多个视频不重复计数，删除来源保留被其他入口持有的正文", async () => {
    const first = video(),
      second = video();
    const source = VideoSourceTable.reference(db, first),
      other = VideoSourceTable.reference(db, second);
    const own = content(),
      only = content();
    VideoNoteItemTable.create(db, { videoNoteId: first, contentId: own, title: "共享" });
    VideoNoteItemTable.create(db, { videoNoteId: first, contentId: only, title: "独有" });
    const article = ArticleTable.buildArticleFromContent(db, own, "共享");
    const prepared = await prepareContentContract("host.video-screenshot", {
      type: "video-screenshot",
      dataVersion: 1,
      kind: "block",
      isVoid: true,
    });
    const body = [source, source, other].map((source, index) => ({
      type: "video-screenshot" as const,
      collabId: `ref-${index}`,
      tauContract: prepared.id,
      source,
      url: "image.png",
      time: index,
      caption: "",
      children: [{ type: "formatted" as const, text: "" }],
    }));
    const referenced = content();
    ContentDocumentTable.commit(
      db,
      referenced,
      { documentId: "references", contracts: { [prepared.id]: prepared.contract }, content: body },
      { count: 0, installDocument: true }
    );
    expect(VideoSourceTable.usage(db, first)).toEqual({ sharedNotes: 1, references: 1 });
    expect(VideoSourceTable.deleteImpact(db, { kind: "content", id: own }).retainedContents).toBe(
      1
    );
    db.exec(
      `INSERT INTO project_item(id,create_time,update_time,title,project_item_type,children) VALUES(10,1,1,'folder','document','[11,12]'); INSERT INTO project_item(id,create_time,update_time,title,project_item_type,ref_id) VALUES(11,1,1,'a','video-note',${first}); INSERT INTO project_item(id,create_time,update_time,title,project_item_type,ref_id) VALUES(12,1,1,'b','video-note',${second});`
    );
    expect(VideoSourceTable.deleteImpact(db, { kind: "project-item", id: 10 })).toMatchObject({
      sharedNotes: 1,
      references: 1,
    });
    VideoNoteTable.deleteVideoNote(db, first);
    expect(contentExists(own)).toBe(true);
    expectReleased(only);
    expect(VideoSourceTable.status(db, [source])).toEqual([{ state: "deleted" }]);
    expect(ContentDocumentTable.read(db, referenced)?.content).toEqual(body);
    ArticleTable.deleteArticleById(db, article.id);
    expectReleased(own);
  });

  it.skipIf(process.env.TAU_VIDEO_NOTE_STRESS !== "1")(
    "大量分享与交错删除后，每份正文只在最后一个持有者退出时释放",
    () => {
      const videoNoteId = video();
      const rows = Array.from({ length: 1000 }, (_, index) => {
        const contentId = content();
        const item = VideoNoteItemTable.create(db, {
          videoNoteId,
          contentId,
          title: String(index),
        });
        const article = ArticleTable.buildArticleFromContent(db, contentId, String(index));
        return { contentId, item, article };
      });
      for (const [index, row] of rows.entries()) {
        if (index % 2) ArticleTable.deleteArticleById(db, row.article.id);
        else VideoNoteItemTable.remove(db, row.item.id);
        expect(contentExists(row.contentId)).toBe(true);
      }
      for (const [index, row] of rows.entries()) {
        if (index % 2) VideoNoteItemTable.remove(db, row.item.id);
        else ArticleTable.deleteArticleById(db, row.article.id);
        expectReleased(row.contentId);
      }
      expect(db.prepare("SELECT id FROM contents WHERE ref_count<0").all()).toEqual([]);
      expect(VideoNoteItemTable.listByVideoNoteId(db, videoNoteId)).toEqual([]);
      console.info("[video sharing stress] bodies=1000, shareAndReleaseCycles=1000");
    },
    60_000
  );

  it("视频侧删除笔记条目只释放一份持有，正文仍被文章持有时保留，最后一份持有释放后保留正文并登记待释放", () => {
    const videoNoteId = video();
    const contentId = content();
    const item = VideoNoteItemTable.create(db, { videoNoteId, contentId, title: "笔记" });
    const article = ArticleTable.buildArticleFromContent(db, contentId, "标题");

    expect(VideoSourceTable.usage(db, videoNoteId).sharedNotes).toBe(1);

    VideoNoteItemTable.remove(db, item.id);

    expect(contentExists(contentId)).toBe(true);
    expect(VideoSourceTable.noteSharing(db, contentId).holders).toEqual([
      { ref: { kind: "article", id: article.id }, title: "标题", meta: "" },
    ]);
    expect(VideoSourceTable.usage(db, videoNoteId).sharedNotes).toBe(0);

    ArticleTable.deleteArticleById(db, article.id);

    expectReleased(contentId);
  });
});
