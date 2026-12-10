// @vitest-environment node
import Database from "better-sqlite3";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  unlinkSync,
  existsSync,
  readFileSync,
  readdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import schema from "@tau/db-schema/schema/main.sql?raw";
import { ensureMainSchema } from "../../main-schema";
import { ContentIdentityTable } from "../content-identity";
import MediaNoteLibraryTable, {
  mediaRestoredStatus,
  mediaStatusAfterOpen,
  mediaStatusAfterProgress,
} from "../media-note-library";
import ProjectTable from "../project";
import VideoNoteTable from "../video-note";
import AudioNoteTable from "../audio-note";
import VideoNoteItemTable from "../video-note-item";
import AudioNoteItemTable from "../audio-note-item";
import ContentTable from "../content";
import * as mediaFiles from "../../media-note-files";
import videoQueue, { audioNoteIndexQueue as audioQueue } from "../../video-note-index-queue";
import { EProjectItemType } from "@/types";
import sharp from "sharp";
import { executeDatabaseCommand } from "../../database-command";
import { mediaSourceFingerprint } from "@/utils/mediaNoteSource";
import { BATCH_DELETE_PROGRESS } from "../../../../../shared/batch-deletion";

vi.mock("electron");
vi.mock("../../video-note-index-queue");
vi.mock("../../content-ai-queue");

describe("音视频笔记库核心契约", () => {
  let db: Database.Database;
  let tempDir: string | null = null;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(videoQueue.cleanupVideoNoteArtifacts).mockReset();
    vi.mocked(audioQueue.cleanupVideoNoteArtifacts).mockReset();
    db = new Database(":memory:");
    db.exec(schema);
    ContentIdentityTable.establishBaseline(db);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    db.close();
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = null;
    }
  });

  it("逐项删除在一个命令内提交独立事务，失败项可重试且进度覆盖成功与失败", async () => {
    const first = await MediaNoteLibraryTable.createItem(db, {
      kind: "video",
      metaInfo: { type: "remote", url: "https://example.invalid/a.mp4" },
      title: "A",
      tags: [],
    });
    const second = await MediaNoteLibraryTable.createItem(db, {
      kind: "video",
      metaInfo: { type: "remote", url: "https://example.invalid/b.mp4" },
      title: "B",
      tags: [],
    });
    db.exec(
      `CREATE TRIGGER refuse_media BEFORE DELETE ON video_notes WHEN old.id=${second.id} BEGIN SELECT RAISE(ABORT,'暂不可用'); END`
    );
    const progress: Array<[number, number]> = [];
    const ctx = {
      broadcastOthers: () => undefined,
      broadcastAll: (channel: string, payload: unknown) => {
        if (channel === BATCH_DELETE_PROGRESS) {
          const step = payload as { done: number; total: number };
          progress.push([step.done, step.total]);
        }
      },
    };
    const handler = MediaNoteLibraryTable.getListenEvents()["media-note:delete-selected"];
    const result = await executeDatabaseCommand(
      db,
      handler,
      db,
      [
        { kind: "video", id: first.id },
        { kind: "video", id: second.id },
      ],
      "media-operation",
      ctx
    );
    expect(result).toMatchObject({
      succeededCount: 1,
      failed: [{ id: `video:${second.id}`, reason: "暂不可用" }],
    });
    expect(MediaNoteLibraryTable.getOne(db, { kind: "video", id: first.id })).toBeNull();
    expect(MediaNoteLibraryTable.getOne(db, { kind: "video", id: second.id })?.id).toBe(second.id);
    expect(progress).toEqual([
      [1, 2],
      [2, 2],
    ]);
    db.exec("DROP TRIGGER refuse_media");
    expect(
      await executeDatabaseCommand(
        db,
        handler,
        db,
        [{ kind: "video", id: second.id }],
        "media-retry",
        ctx
      )
    ).toMatchObject({ succeededCount: 1, failed: [] });
  });

  it("旧库升级幂等补列并从项目条目回填标题，有笔记条目回填为在看/在听", () => {
    const legacy = new Database(":memory:");
    try {
      legacy.exec(`
        CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
        INSERT INTO schema_meta VALUES ('main_schema_version', '25', 1), ('main_schema_hash', 'old', 1);
        CREATE TABLE project_item (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          create_time INTEGER NOT NULL,
          update_time INTEGER NOT NULL,
          title TEXT NOT NULL,
          children TEXT,
          parents TEXT,
          projects TEXT,
          ref_type TEXT,
          ref_id INTEGER,
          project_item_type TEXT DEFAULT 'document',
          content_id INTEGER,
          white_board_content_id INTEGER,
          tags TEXT NOT NULL DEFAULT '[]'
        );
        CREATE TABLE video_notes (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          create_time INTEGER NOT NULL,
          update_time INTEGER NOT NULL,
          meta_info TEXT NOT NULL,
          description TEXT DEFAULT '',
          transcript TEXT DEFAULT '',
          transcript_segments TEXT DEFAULT '',
          transcript_word_segments TEXT DEFAULT '',
          summary TEXT DEFAULT '',
          highlights TEXT DEFAULT '[]',
          insights TEXT DEFAULT '',
          speakers TEXT DEFAULT ''
        );
        CREATE TABLE video_note_item (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          create_time INTEGER NOT NULL,
          update_time INTEGER NOT NULL,
          video_note_id INTEGER NOT NULL,
          content_id INTEGER NOT NULL,
          title TEXT NOT NULL DEFAULT ''
        );
        CREATE TABLE audio_note_sources (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          create_time INTEGER NOT NULL,
          update_time INTEGER NOT NULL,
          meta_info TEXT NOT NULL,
          duration_ms INTEGER,
          transcript TEXT DEFAULT '',
          transcript_segments TEXT DEFAULT '',
          transcript_word_segments TEXT DEFAULT '',
          speakers TEXT DEFAULT '',
          insights TEXT DEFAULT ''
        );
        CREATE TABLE audio_note_entries (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          create_time INTEGER NOT NULL,
          update_time INTEGER NOT NULL,
          source_id INTEGER NOT NULL,
          content_id INTEGER NOT NULL,
          title TEXT NOT NULL DEFAULT ''
        );
      `);
      legacy
        .prepare(
          "INSERT INTO video_notes (id, create_time, update_time, meta_info) VALUES (1, 100, 200, ?)"
        )
        .run(JSON.stringify({ type: "local", filePath: "/tmp/demo.mp4" }));
      legacy
        .prepare(
          "INSERT INTO video_note_item (create_time, update_time, video_note_id, content_id, title) VALUES (100, 200, 1, 9, '笔记')"
        )
        .run();
      legacy
        .prepare(
          "INSERT INTO project_item (create_time, update_time, title, ref_type, ref_id, project_item_type) VALUES (100, 300, '来自项目的视频名', 'video-note', 1, 'video-note')"
        )
        .run();
      legacy
        .prepare(
          "INSERT INTO audio_note_sources (id, create_time, update_time, meta_info) VALUES (2, 100, 250, ?)"
        )
        .run(
          JSON.stringify({ type: "local", filePath: "/tmp/podcast.m4a", title: "元信息音频标题" })
        );

      ensureMainSchema(legacy);
      // 再次执行应保持幂等
      ensureMainSchema(legacy);

      const vRow = legacy
        .prepare("SELECT title, watch_status, update_time FROM video_notes WHERE id = 1")
        .get() as { title: string; watch_status: string; update_time: number };
      expect(vRow).toEqual({
        title: "来自项目的视频名",
        watch_status: "watching",
        update_time: 200,
      });

      const aRow = legacy
        .prepare("SELECT title, watch_status, update_time FROM audio_note_sources WHERE id = 2")
        .get() as { title: string; watch_status: string; update_time: number };
      expect(aRow).toEqual({
        title: "元信息音频标题",
        watch_status: "unwatched",
        update_time: 250,
      });
    } finally {
      legacy.close();
    }
  });

  it("半自动状态机推进正确，且元数据、标签、状态与进度写入绝不触碰 update_time", () => {
    expect(mediaStatusAfterOpen("unwatched")).toBe("watching");
    expect(mediaStatusAfterOpen("done")).toBe("done");
    expect(mediaStatusAfterOpen("archived")).toBe("archived");
    expect(mediaStatusAfterProgress("watching", 92_000, 100_000)).toEqual({
      status: "done",
      autoCompleted: true,
    });
    expect(mediaStatusAfterProgress("done", 10_000, 100_000)).toEqual({
      status: "done",
      autoCompleted: false,
    });
    expect(mediaRestoredStatus("done", 100)).toBe("done");
    expect(mediaRestoredStatus(null, null)).toBe("unwatched");

    const video = VideoNoteTable.createEmptyVideoNote(db, {
      type: "local",
      filePath: "/tmp/a.mp4",
    });
    const audio = AudioNoteTable.create(db, { type: "local", filePath: "/tmp/b.m4a" });
    const vOrigUpdate = video.updateTime;
    const aOrigUpdate = audio.updateTime;

    MediaNoteLibraryTable.patchMeta(db, {
      ref: { kind: "video", id: video.id },
      patch: { title: "架构课", author: "周明远", tags: ["技术/后端"], memo: "重点看第四节" },
    });
    MediaNoteLibraryTable.batchUpdate(db, {
      refs: [
        { kind: "video", id: video.id },
        { kind: "audio", id: audio.id },
      ],
      addTags: ["课程/系统"],
      watchStatus: "watching",
    });
    const prog = MediaNoteLibraryTable.recordProgress(db, {
      kind: "video",
      id: video.id,
      positionMs: 95_000,
      durationMs: 100_000,
      allowAutoComplete: true,
    });
    expect(prog.autoCompleted).toBe(true);
    expect(prog.watchStatus).toBe("done");

    // 归档后取消归档应回到归档前的 done
    MediaNoteLibraryTable.batchUpdate(db, {
      refs: [{ kind: "video", id: video.id }],
      watchStatus: "archived",
    });
    MediaNoteLibraryTable.batchUpdate(db, {
      refs: [{ kind: "video", id: video.id }],
      watchStatus: "unarchive",
    });
    expect(MediaNoteLibraryTable.getOne(db, { kind: "video", id: video.id })?.watchStatus).toBe(
      "done"
    );

    // 层级标签双表重命名与删除级联
    expect(MediaNoteLibraryTable.renameTag(db, { from: "课程", to: "系列" }).affected).toBe(2);
    expect(MediaNoteLibraryTable.getOne(db, { kind: "audio", id: audio.id })?.tags).toEqual([
      "系列/系统",
    ]);
    expect(MediaNoteLibraryTable.deleteTag(db, { tag: "系列" }).affected).toBe(2);

    // 关键不变式：字幕乐观并发键 update_time 全程不变
    const vAfter = db.prepare("SELECT update_time FROM video_notes WHERE id = ?").get(video.id) as {
      update_time: number;
    };
    const aAfter = db
      .prepare("SELECT update_time FROM audio_note_sources WHERE id = ?")
      .get(audio.id) as { update_time: number };
    expect(vAfter.update_time).toBe(vOrigUpdate);
    expect(aAfter.update_time).toBe(aOrigUpdate);
  });

  it("从项目移除音视频只解绑引用、保留库内资产与笔记；库内删除前汇总影响并清理关联项目引用", async () => {
    const project = ProjectTable.createProject(db, {
      title: "同步设计项目",
      desc: [],
      children: [],
      archived: false,
      pinned: false,
    });
    const created = await MediaNoteLibraryTable.createItem(db, {
      kind: "video",
      metaInfo: { type: "remote", url: "https://example.com/demo.mp4" },
      title: "CRDT 实战",
      tags: ["技术/架构"],
    });
    const noteContentId = ContentTable.createContent(db, {
      content: [{ type: "paragraph", children: [{ type: "formatted", text: "要点" }] }] as never,
    });
    VideoNoteItemTable.create(db, {
      videoNoteId: created.id,
      contentId: noteContentId,
      title: "核心摘要",
    });

    const linkRes = MediaNoteLibraryTable.linkToProject(db, {
      refs: [{ kind: "video", id: created.id }],
      projectId: project.id,
    });
    expect(linkRes).toEqual({ linked: 1, skipped: 0 });

    const impact = MediaNoteLibraryTable.deleteImpact(db, [{ kind: "video", id: created.id }]);
    expect(impact.linkedProjects).toEqual([{ id: project.id, title: "同步设计项目" }]);
    expect(impact.noteCount).toBe(1);

    // 项目内删除条目：只删 project_item，库内音视频与笔记仍完整保留
    const piRow = db
      .prepare("SELECT id FROM project_item WHERE project_item_type = ? AND ref_id = ?")
      .get(EProjectItemType.VideoNote, created.id) as { id: number };
    ProjectTable.removeRootProjectItem(db, project.id, piRow.id);
    expect(MediaNoteLibraryTable.getOne(db, { kind: "video", id: created.id })).not.toBeNull();
    expect(VideoNoteItemTable.listByVideoNoteId(db, created.id)).toHaveLength(1);

    // 重新关联后再从库内彻底删除：项目条目与底层音视频一起清理
    MediaNoteLibraryTable.linkToProject(db, {
      refs: [{ kind: "video", id: created.id }],
      projectId: project.id,
    });
    MediaNoteLibraryTable.deleteBatch(db, [{ kind: "video", id: created.id }]);
    expect(MediaNoteLibraryTable.getOne(db, { kind: "video", id: created.id })).toBeNull();
    const remainPi = db
      .prepare("SELECT id FROM project_item WHERE project_item_type = ? AND ref_id = ?")
      .all(EProjectItemType.VideoNote, created.id);
    expect(remainPi).toEqual([]);
  });

  it("目录扫描按完整内容去重并按子目录层级映射标签", async () => {
    tempDir = mkdtempSync(join(tmpdir(), "tau-media-scan-"));
    const subDir = join(tempDir, "课程", "数据库");
    mkdirSync(subDir, { recursive: true });
    const f1 = join(subDir, "01-lsm.mp4");
    const f2 = join(subDir, "01-lsm-copy.mp4");
    const f3 = join(subDir, "notes.m4a");
    writeFileSync(f1, "same-video-payload-1234567890");
    writeFileSync(f2, "same-video-payload-1234567890");
    writeFileSync(f3, "distinct-audio-payload-abcdef");

    const { items: scanned } = await MediaNoteLibraryTable.scanFolder(db, { dirPath: tempDir });
    expect(scanned).toHaveLength(3);
    expect(scanned.filter(s => s.duplicate)).toHaveLength(1);
    expect(scanned.find(s => s.fileName === "notes.m4a")?.mappedTags).toEqual(["课程/数据库"]);

    const firstImport = await MediaNoteLibraryTable.importFolderItems(db, {
      items: scanned,
      mapSubdirs: true,
      extraTags: ["2026"],
    });
    expect(firstImport).toEqual({ imported: 2, skipped: 1 });

    // 二次扫描同一目录：库内已存在相同哈希，全部标为重复
    const { items: secondScan } = await MediaNoteLibraryTable.scanFolder(db, { dirPath: tempDir });
    expect(secondScan.every(s => s.duplicate)).toBe(true);
  });
  it("库内删除清理根挂载和目录挂载，并将子文档保留在原位置", async () => {
    const project = () =>
      ProjectTable.createProject(db, {
        title: "项目",
        desc: [],
        children: [],
        archived: false,
        pinned: false,
      });
    const first = project(),
      second = project();
    const media = await MediaNoteLibraryTable.createItem(db, {
      kind: "video",
      metaInfo: { type: "remote", url: "https://example.com/a.mp4" },
    });
    MediaNoteLibraryTable.linkToProject(db, {
      refs: [{ kind: "video", id: media.id }],
      projectId: first.id,
    });
    const itemId = ProjectTable.getProject(db, first.id).children[0];
    const document = (title: string) => ({
      title,
      content: [],
      children: [],
      refType: "",
      refId: 0,
      projectItemType: EProjectItemType.Document,
      count: 0,
      whiteboardContentId: 0,
    });
    const [, folder] = ProjectTable.addRootProjectItem(db, second.id, document("目录"));
    if (!folder) throw new Error("缺少目录夹具");
    ProjectTable.addRefChildProjectItem(db, folder.id, itemId);
    const childResult = ProjectTable.addChildProjectItem(db, itemId, document("子文档"));
    const child = childResult?.[1];
    if (!child) throw new Error("缺少子文档夹具");
    MediaNoteLibraryTable.deleteBatch(db, [{ kind: "video", id: media.id }]);
    expect(ProjectTable.getProject(db, first.id).children).toEqual([child.id]);
    expect(ProjectTable.getProjectItem(db, folder.id)?.children).toEqual([child.id]);
    expect(ProjectTable.getProjectItem(db, child.id)?.parents).toEqual([folder.id]);
    expect(ProjectTable.getProjectItem(db, child.id)?.projects).toEqual(
      expect.arrayContaining([first.id, second.id])
    );
    expect(ProjectTable.getProjectItem(db, itemId)).toBeNull();
  });

  it("完播撤回跨上报保留，退回完成区间之外后才允许再次自动完成", () => {
    const video = VideoNoteTable.createEmptyVideoNote(db, {
      type: "remote",
      url: "https://example.com/v.mp4",
    });
    const report = (positionMs: number, durationMs = 100000, allowAutoComplete = true) =>
      MediaNoteLibraryTable.recordProgress(db, {
        kind: "video",
        id: video.id,
        positionMs,
        durationMs,
        allowAutoComplete,
      });
    MediaNoteLibraryTable.recordOpen(db, { kind: "video", id: video.id });
    expect(report(0, 20000).autoCompleted).toBe(false);
    expect(report(95000, 100000, false).watchStatus).toBe("watching");
    expect(report(95000).autoCompleted).toBe(true);
    MediaNoteLibraryTable.batchUpdate(db, {
      refs: [{ kind: "video", id: video.id }],
      watchStatus: "watching",
    });
    expect(report(96000).watchStatus).toBe("watching");
    expect(report(0).watchStatus).toBe("watching");
    expect(report(95000).autoCompleted).toBe(true);
    expect(db.prepare("SELECT update_time FROM video_notes WHERE id=?").get(video.id)).toEqual({
      update_time: video.updateTime,
    });
  });

  it("重复提交旧扫描与并发添加只创建一条，不把首尾相同的不同内容误去重", async () => {
    tempDir = mkdtempSync(join(tmpdir(), "tau-media-content-"));
    const first = Buffer.alloc(3 * 65536, 1),
      different = Buffer.from(first);
    different[65536] = 2;
    writeFileSync(join(tempDir, "a.wav"), first);
    writeFileSync(join(tempDir, "b.wav"), different);
    const scanned = await MediaNoteLibraryTable.scanFolder(db, { dirPath: tempDir });
    expect(scanned.items.every(item => !item.duplicate)).toBe(true);
    const request = { items: scanned.items, mapSubdirs: false };
    expect(await MediaNoteLibraryTable.importFolderItems(db, request)).toEqual({
      imported: 2,
      skipped: 0,
    });
    expect(await MediaNoteLibraryTable.importFolderItems(db, request)).toEqual({
      imported: 0,
      skipped: 2,
    });
    const firstPath = join(tempDir, "c.wav");
    writeFileSync(firstPath, "new concurrent media");
    const results = await Promise.all(
      [1, 2].map(() =>
        MediaNoteLibraryTable.createItem(db, {
          kind: "audio",
          metaInfo: { type: "local", filePath: firstPath },
        })
      )
    );
    expect(results[0].id).toBe(results[1].id);
    expect(results.map(result => result.created).sort()).toEqual([false, true]);
    expect(
      MediaNoteLibraryTable.list(db)
        .items.map(item => item.sourcePath)
        .sort()
    ).toEqual([join(tempDir, "a.wav"), join(tempDir, "b.wav"), firstPath]);
  });

  it("扫描达到分页边界后可继续取到剩余文件", async () => {
    tempDir = mkdtempSync(join(tmpdir(), "tau-media-page-"));
    for (const name of ["a.mp4", "b.mp4", "c.mp4"]) writeFileSync(join(tempDir, name), name);
    const found: string[] = [];
    let cursor: string | undefined;
    do {
      const result = await MediaNoteLibraryTable.scanFolder(db, {
        dirPath: tempDir,
        cursor,
        maxFiles: 2,
      });
      found.push(...result.items.map(item => item.fileName));
      cursor = result.cursor;
    } while (cursor);
    expect(found.sort()).toEqual(["a.mp4", "b.mp4", "c.mp4"]);
  });
  it("目录内符号链接循环不被跟随，取消后旧续扫游标不可继续使用", async () => {
    tempDir = mkdtempSync(join(tmpdir(), "tau-media-links-"));
    writeFileSync(join(tempDir, "a.mp4"), "video");
    symlinkSync(tempDir, join(tempDir, "loop"), "junction");
    const complete = await MediaNoteLibraryTable.scanFolder(db, { dirPath: tempDir });
    expect(complete.items.map(item => item.fileName)).toEqual(["a.mp4"]);
    const page = await MediaNoteLibraryTable.scanFolder(db, { dirPath: tempDir, maxFiles: 1 });
    if (!page.cursor) throw new Error("缺少续扫游标夹具");
    await MediaNoteLibraryTable.getListenEvents()["media-note:cancel-folder-scan"](db, page.cursor);
    await expect(
      MediaNoteLibraryTable.scanFolder(db, { dirPath: tempDir, cursor: page.cursor })
    ).rejects.toThrow();
  });

  it("首次扫描返回前也可以通过请求身份取消读取", async () => {
    tempDir = mkdtempSync(join(tmpdir(), "tau-media-cancel-"));
    writeFileSync(join(tempDir, "a.mp4"), "video");
    const scanId = "cancel-before-first-page";
    const pending = MediaNoteLibraryTable.scanFolder(db, { dirPath: tempDir, scanId });
    const rejected = expect(pending).rejects.toThrow();
    await MediaNoteLibraryTable.getListenEvents()["media-note:cancel-folder-scan"](db, scanId);
    await rejected;
    await expect(
      MediaNoteLibraryTable.scanFolder(db, { dirPath: tempDir, cursor: scanId })
    ).rejects.toThrow();
  });
  it("从 v26 升级保留管理状态与并发时间，并持久保存撤回保护", () => {
    const old = new Database(":memory:");
    try {
      old.exec(
        schema.replaceAll(
          /\s*auto_complete_suppressed INTEGER NOT NULL DEFAULT 0 CHECK\(auto_complete_suppressed IN \(0,1\)\),/g,
          ""
        )
      );
      const source = VideoNoteTable.createEmptyVideoNote(old, {
        type: "remote",
        url: "https://example.com/v",
      });
      old
        .prepare(
          "UPDATE video_notes SET title='保留标题', watch_status='done', update_time=123 WHERE id=?"
        )
        .run(source.id);
      old
        .prepare(
          "INSERT INTO schema_meta (key,value,updated_at) VALUES ('main_schema_version','26',1)"
        )
        .run();
      ensureMainSchema(old);
      MediaNoteLibraryTable.patchMeta(old, {
        ref: { kind: "video", id: source.id },
        patch: { watchStatus: "watching" },
      });
      ensureMainSchema(old);
      expect(
        old
          .prepare(
            "SELECT title, watch_status, update_time, auto_complete_suppressed FROM video_notes WHERE id=?"
          )
          .get(source.id)
      ).toEqual({
        title: "保留标题",
        watch_status: "watching",
        update_time: 123,
        auto_complete_suppressed: 1,
      });
      expect(() =>
        old.prepare("UPDATE video_notes SET auto_complete_suppressed=2 WHERE id=?").run(source.id)
      ).toThrow();
      expect(
        old
          .prepare(
            "SELECT name FROM pragma_table_info('audio_note_sources') WHERE name='auto_complete_suppressed'"
          )
          .get()
      ).toEqual({ name: "auto_complete_suppressed" });
    } finally {
      old.close();
    }
  });

  it.each(["video", "audio"] as const)(
    "%s 完播撤回不被其他窗口的元数据上报解除，重开原库后仍生效",
    async kind => {
      const entry = await MediaNoteLibraryTable.createItem(db, {
        kind,
        metaInfo: { type: "remote", url: "https://example.com/media" },
      });
      const ref = { kind, id: entry.id };
      const report = (positionMs: number, allowAutoComplete: boolean) =>
        MediaNoteLibraryTable.recordProgress(db, {
          ...ref,
          positionMs,
          durationMs: 100000,
          allowAutoComplete,
        });
      MediaNoteLibraryTable.recordOpen(db, ref);
      expect(report(95000, true).autoCompleted).toBe(true);
      MediaNoteLibraryTable.batchUpdate(db, { refs: [ref], watchStatus: "watching" });
      report(0, false);
      expect(report(96000, true).watchStatus).toBe("watching");
      const saved = db.serialize();
      db.close();
      db = new Database(saved);
      expect(report(97000, true).watchStatus).toBe("watching");
      report(1000, true);
      expect(report(95000, true).autoCompleted).toBe(true);
      expect(MediaNoteLibraryTable.getOne(db, ref)?.updateTime).toBe(entry.updateTime);
    }
  );

  it("重新定位等待期间来源被更新时拒绝旧请求，不覆盖新路径", async () => {
    tempDir = mkdtempSync(join(tmpdir(), "tau-media-relink-"));
    const a = join(tempDir, "a.mp4"),
      b = join(tempDir, "b.mp4"),
      c = join(tempDir, "c.mp4");
    for (const path of [a, b, c]) writeFileSync(path, path);
    const entry = await MediaNoteLibraryTable.createItem(db, {
      kind: "video",
      metaInfo: { type: "local", filePath: a },
    });
    let finishHash!: (hash: string) => void;
    vi.spyOn(mediaFiles, "mediaFileHash").mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finishHash = resolve;
        })
    );
    const older = MediaNoteLibraryTable.relinkLocal(db, {
      ref: { kind: "video", id: entry.id },
      filePath: b,
    });
    const rejected = expect(older).rejects.toThrow("来源已变更");
    await MediaNoteLibraryTable.relinkLocal(db, {
      ref: { kind: "video", id: entry.id },
      filePath: c,
    });
    finishHash("sha256:older");
    await rejected;
    expect(MediaNoteLibraryTable.getOne(db, { kind: "video", id: entry.id })).toMatchObject({
      sourcePath: c,
      updateTime: entry.updateTime,
    });
  });

  it.each(["video", "audio"] as const)(
    "%s 批量删除失败回滚正文、目录及撤回标记，并保留索引文件",
    async kind => {
      tempDir = mkdtempSync(join(tmpdir(), "tau-media-delete-"));
      const first = await MediaNoteLibraryTable.createItem(db, {
        kind,
        metaInfo: { type: "remote", url: "https://example.com/first" },
      });
      const second = await MediaNoteLibraryTable.createItem(db, {
        kind,
        metaInfo: { type: "remote", url: "https://example.com/second" },
      });
      const firstRef = { kind, id: first.id };
      MediaNoteLibraryTable.patchMeta(db, { ref: firstRef, patch: { watchStatus: "done" } });
      MediaNoteLibraryTable.patchMeta(db, { ref: firstRef, patch: { watchStatus: "watching" } });
      const project = ProjectTable.createProject(db, {
        title: "保留项目",
        desc: [],
        children: [],
        archived: false,
        pinned: false,
      });
      MediaNoteLibraryTable.linkToProject(db, { refs: [firstRef], projectId: project.id });
      const roots = ProjectTable.getProject(db, project.id).children;
      const child = ProjectTable.addChildProjectItem(db, roots[0], {
        title: "保留子文档",
        content: [],
        children: [],
        refType: "",
        refId: 0,
        projectItemType: EProjectItemType.Document,
        count: 0,
        whiteboardContentId: 0,
      })?.[1];
      if (!child) throw new Error("子文档夹具缺失");
      const body = ContentTable.createContent(db, { content: [] });
      if (kind === "video")
        VideoNoteItemTable.create(db, { videoNoteId: first.id, contentId: body });
      else AudioNoteItemTable.create(db, { audioNoteId: first.id, contentId: body });
      const notifications: string[] = [];
      const ctx = {
        broadcastAll: (channel: string) => {
          notifications.push(channel);
        },
        broadcastOthers: (channel: string) => {
          notifications.push(channel);
        },
      };
      const artifact = join(tempDir, "index.sqlite");
      writeFileSync(artifact, "index-data");
      const queue = kind === "video" ? videoQueue : audioQueue;
      vi.mocked(queue.cleanupVideoNoteArtifacts).mockImplementation((_name, id) => {
        if (id === first.id) unlinkSync(artifact);
      });
      const table = kind === "video" ? "video_notes" : "audio_note_sources";
      db.exec(
        `CREATE TRIGGER reject_second_delete BEFORE DELETE ON ${table} WHEN old.id=${second.id} BEGIN SELECT RAISE(ABORT,'injected deletion failure'); END`
      );
      expect(() =>
        MediaNoteLibraryTable.deleteBatch(db, [firstRef, { kind, id: second.id }], ctx)
      ).toThrow("injected deletion failure");
      expect(MediaNoteLibraryTable.getOne(db, firstRef)).not.toBeNull();
      expect(ProjectTable.getProject(db, project.id).children).toEqual(roots);
      expect(ProjectTable.getProjectItem(db, child.id)?.parents).toEqual([roots[0]]);
      expect(db.prepare("SELECT ref_count FROM contents WHERE id=?").get(body)).toEqual({
        ref_count: 1,
      });
      expect(notifications).toEqual([]);
      expect(existsSync(artifact)).toBe(true);
      expect(
        MediaNoteLibraryTable.recordProgress(db, {
          ...firstRef,
          positionMs: 95000,
          durationMs: 100000,
          allowAutoComplete: true,
        }).watchStatus
      ).toBe("watching");
      db.exec("DROP TRIGGER reject_second_delete");
      MediaNoteLibraryTable.deleteBatch(db, [firstRef], ctx);
      expect(MediaNoteLibraryTable.getOne(db, firstRef)).toBeNull();
      expect(ProjectTable.getProject(db, project.id).children).toEqual([child.id]);
      expect(db.prepare("SELECT ref_count FROM contents WHERE id=?").get(body)).toEqual({
        ref_count: 0,
      });
      expect(notifications).toContain(`${kind}-note:deleted`);
      expect(notifications).toContain("project-item:updated");
      expect(existsSync(artifact)).toBe(false);
    }
  );

  it("取消扫描会中断库内文件的指纹核对，不返回已失效的续扫游标", async () => {
    tempDir = mkdtempSync(join(tmpdir(), "tau-media-cancel-dedup-"));
    const existing = join(tempDir, "existing.mp4"),
      folder = join(tempDir, "incoming");
    writeFileSync(existing, "existing large media");
    mkdirSync(folder);
    writeFileSync(join(folder, "incoming.mp4"), "different incoming media");
    await MediaNoteLibraryTable.createItem(db, {
      kind: "video",
      metaInfo: { type: "local", filePath: existing },
    });
    const hash = mediaFiles.mediaFileHash;
    let began!: () => void;
    const entered = new Promise<void>(resolve => {
      began = resolve;
    });
    vi.spyOn(mediaFiles, "mediaFileHash").mockImplementation((path, options) => {
      if (path !== existing) return hash(path, options);
      began();
      const signal = options?.signal;
      if (!signal) throw new Error("库内指纹核对缺少取消信号");
      return new Promise((_resolve, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), { once: true })
      );
    });
    const pending = MediaNoteLibraryTable.scanFolder(db, {
      dirPath: folder,
      scanId: "dedup-phase",
      maxFiles: 1,
    });
    const rejected = expect(pending).rejects.toThrow("abort");
    await entered;
    await MediaNoteLibraryTable.getListenEvents()["media-note:cancel-folder-scan"](
      db,
      "dedup-phase"
    );
    await rejected;
    await expect(
      MediaNoteLibraryTable.scanFolder(db, { dirPath: folder, cursor: "dedup-phase" })
    ).rejects.toThrow("扫描已结束");
  });

  it("取消发生在去重等待末尾时也拒绝本批结果", async () => {
    tempDir = mkdtempSync(join(tmpdir(), "tau-media-cancel-page-"));
    writeFileSync(join(tempDir, "a.mp4"), "media");
    const owner = {};
    let finish!: (exists: boolean) => void, began!: () => void;
    const entered = new Promise<void>(resolve => {
      began = resolve;
    });
    const pending = mediaFiles.scanMediaFolder(
      owner,
      { dirPath: tempDir, scanId: "last-entry", maxFiles: 1 },
      () => {
        began();
        return new Promise(resolve => {
          finish = resolve;
        });
      }
    );
    const rejected = expect(pending).rejects.toThrow("abort");
    await entered;
    await mediaFiles.cancelMediaFolderScan(owner, "last-entry");
    finish(false);
    await rejected;
  });

  it("清理过期扫描期间，新扫描也能在首次返回前取消", async () => {
    tempDir = mkdtempSync(join(tmpdir(), "tau-media-expired-scan-"));
    writeFileSync(join(tempDir, "a.mp4"), "media");
    await MediaNoteLibraryTable.scanFolder(db, {
      dirPath: tempDir,
      scanId: "expired",
      maxFiles: 1,
    });
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 5 * 60_000 + 1);
    const pending = MediaNoteLibraryTable.scanFolder(db, { dirPath: tempDir, scanId: "new-scan" });
    const rejected = expect(pending).rejects.toThrow("abort");
    await MediaNoteLibraryTable.getListenEvents()["media-note:cancel-folder-scan"](db, "new-scan");
    await rejected;
  });

  it("封面补齐时长不改变转写并发哨兵，重抽不覆盖有效时长，失败与回滚保留原缓存", async () => {
    tempDir = mkdtempSync(join(tmpdir(), "tau-media-cover-"));
    const fileDb = new Database(join(tempDir, "library.db"));
    const source = join(tempDir, "source.mp4");
    writeFileSync(source, "video");
    const image = await sharp({ create: { width: 4, height: 4, channels: 3, background: "red" } })
      .webp()
      .toBuffer();
    try {
      fileDb.exec(schema);
      const entry = await MediaNoteLibraryTable.createItem(fileDb, {
        kind: "video",
        metaInfo: { type: "local", filePath: source },
      });
      const payload = {
        id: entry.id,
        image,
        expectedSourcePath: source,
        expectedContentHash: entry.contentHash,
        durationMs: 123456,
      };
      const saved = await MediaNoteLibraryTable.saveCover(fileDb, payload);
      expect((await sharp(saved.coverPath).metadata()).format).toBe("webp");
      await MediaNoteLibraryTable.saveCover(fileDb, { ...payload, durationMs: 999999 });
      expect(MediaNoteLibraryTable.getOne(fileDb, entry)).toMatchObject({
        durationMs: 123456,
        updateTime: entry.updateTime,
      });
      const previous = readFileSync(saved.coverPath);
      fileDb.exec(
        "CREATE TRIGGER reject_cover BEFORE UPDATE ON video_notes BEGIN SELECT RAISE(ABORT,'cover update failed'); END"
      );
      await expect(MediaNoteLibraryTable.saveCover(fileDb, payload)).rejects.toThrow(
        "cover update failed"
      );
      expect(readFileSync(saved.coverPath)).toEqual(previous);
      expect(readdirSync(join(tempDir, "media-covers", "library"))).toEqual([`${entry.id}.webp`]);
      fileDb.exec("DROP TRIGGER reject_cover");
      expect(() =>
        fileDb.transaction(() => MediaNoteLibraryTable.deleteBatch(fileDb, [entry]))()
      ).toThrow();
      expect(MediaNoteLibraryTable.getOne(fileDb, entry)).not.toBeNull();
      expect(readFileSync(saved.coverPath)).toEqual(previous);
      const second = await MediaNoteLibraryTable.createItem(fileDb, {
        kind: "video",
        metaInfo: { type: "remote", url: "https://example.com/second" },
      });
      fileDb.exec(`CREATE TRIGGER reject_delete BEFORE DELETE ON video_notes WHEN OLD.id=${second.id}
        BEGIN SELECT RAISE(ABORT,'delete failed'); END`);
      expect(() => MediaNoteLibraryTable.deleteBatch(fileDb, [entry, second])).toThrow(
        "delete failed"
      );
      expect(MediaNoteLibraryTable.getOne(fileDb, entry)).not.toBeNull();
      expect(readFileSync(saved.coverPath)).toEqual(previous);
      fileDb.exec("DROP TRIGGER reject_delete");
      await executeDatabaseCommand(
        fileDb,
        MediaNoteLibraryTable.getListenEvents()["media-note:delete-batch"],
        fileDb,
        [entry],
        {
          broadcastAll: () => undefined,
          broadcastOthers: () => undefined,
        }
      );
      expect(existsSync(saved.coverPath)).toBe(false);
      expect(MediaNoteLibraryTable.getOne(fileDb, entry)).toBeNull();
    } finally {
      fileDb.close();
    }
  });

  it("无效图像与过期来源不能创建封面文件", async () => {
    tempDir = mkdtempSync(join(tmpdir(), "tau-media-cover-input-"));
    const fileDb = new Database(join(tempDir, "library.db"));
    try {
      fileDb.exec(schema);
      const note = VideoNoteTable.createEmptyVideoNote(fileDb, {
        type: "local",
        filePath: "/old.mp4",
      });
      const base = { id: note.id, expectedSourcePath: "/old.mp4", expectedContentHash: "" };
      for (const image of [
        new Uint8Array(),
        new Uint8Array([1, 2, 3]),
        new Uint8Array(2 * 1024 * 1024 + 1),
        Buffer.from("RIFF0000WEBPbroken"),
      ]) {
        await expect(MediaNoteLibraryTable.saveCover(fileDb, { ...base, image })).rejects.toThrow();
      }
      const image = await sharp({
        create: { width: 2, height: 2, channels: 3, background: "blue" },
      })
        .webp()
        .toBuffer();
      const pending = MediaNoteLibraryTable.saveCover(fileDb, { ...base, image });
      VideoNoteTable.updateVideoNote(fileDb, {
        id: note.id,
        metaInfo: { type: "local", filePath: "/new.mp4" },
      });
      await expect(pending).rejects.toThrow();
      expect(existsSync(MediaNoteLibraryTable.getCoverFilePath(fileDb, note.id))).toBe(false);
    } finally {
      fileDb.close();
    }
  });

  it.each(["video", "audio"] as const)(
    "%s 批量转写只提交一次，拒绝覆盖并发字幕与换源后的记录",
    async kind => {
      const entry = await MediaNoteLibraryTable.createItem(db, {
        kind,
        metaInfo: { type: "remote", url: "https://example.com/original" },
      });
      const payload = {
        kind,
        id: entry.id,
        expectedUpdateTime: entry.updateTime,
        expectedSource: mediaSourceFingerprint(kind, entry.metaInfo),
        expectedContentHash: entry.contentHash,
        transcript: "识别结果",
        transcriptSegments: [{ start: 1000, end: 2000, text: "识别结果" }],
        transcriptWordSegments: [{ start: 1000, end: 2000, text: "识别结果" }],
      };
      const table = kind === "video" ? "video_notes" : "audio_note_sources";
      db.prepare(`UPDATE ${table} SET transcript='用户导入的字幕' WHERE id=?`).run(entry.id);
      expect(MediaNoteLibraryTable.saveTranscriptIfEmpty(db, payload)).toBeNull();
      expect(db.prepare(`SELECT transcript FROM ${table} WHERE id=?`).get(entry.id)).toEqual({
        transcript: "用户导入的字幕",
      });
      db.prepare(`UPDATE ${table} SET transcript='', meta_info=? WHERE id=?`).run(
        '{"type":"remote","url":"https://example.com/replaced"}',
        entry.id
      );
      expect(MediaNoteLibraryTable.saveTranscriptIfEmpty(db, payload)).toBeNull();
      db.prepare(`UPDATE ${table} SET meta_info=?, update_time=? WHERE id=?`).run(
        JSON.stringify(entry.metaInfo),
        entry.updateTime + 1,
        entry.id
      );
      expect(MediaNoteLibraryTable.saveTranscriptIfEmpty(db, payload)).toBeNull();
      db.prepare(`UPDATE ${table} SET update_time=? WHERE id=?`).run(entry.updateTime, entry.id);
      db.prepare(`UPDATE ${table} SET content_hash='changed' WHERE id=?`).run(entry.id);
      expect(MediaNoteLibraryTable.saveTranscriptIfEmpty(db, payload)).toBeNull();
      db.prepare(`UPDATE ${table} SET content_hash=? WHERE id=?`).run(entry.contentHash, entry.id);
      expect(MediaNoteLibraryTable.saveTranscriptIfEmpty(db, payload)?.transcriptStatus).toBe(
        "ready"
      );
      expect(MediaNoteLibraryTable.saveTranscriptIfEmpty(db, payload)).toBeNull();
      const saved =
        kind === "video"
          ? VideoNoteTable.getVideoNoteById(db, entry.id)
          : AudioNoteTable.getById(db, entry.id);
      expect(saved.transcriptSegments).toEqual(payload.transcriptSegments);
      expect(saved.transcriptWordSegments).toEqual(payload.transcriptWordSegments);
      expect(kind === "video" ? videoQueue.enqueueTask : audioQueue.enqueueTask).toHaveBeenCalled();
    }
  );

  it.each(["video", "audio"] as const)(
    "%s 在线来源原子去重忽略展示元数据与嵌套键顺序，保留不同分集",
    async kind => {
      const first = {
        type: "provider",
        episode: { series: "s", id: "one" },
        title: "old",
        thumbnail: "old.jpg",
        cover: "old.jpg",
      };
      if (kind === "video") delete (first as Partial<typeof first>).cover;
      else delete (first as Partial<typeof first>).thumbnail;
      const next = {
        ...first,
        episode: { id: "one", series: "s" },
        title: "new",
        [kind === "video" ? "thumbnail" : "cover"]: "new.jpg",
      };
      const [a, b] = await Promise.all(
        [first, next].map(metaInfo => MediaNoteLibraryTable.createItem(db, { kind, metaInfo }))
      );
      expect(a.id).toBe(b.id);
      expect([a.created, b.created]).toEqual([true, false]);
      const different = await MediaNoteLibraryTable.createItem(db, {
        kind,
        metaInfo: { ...next, episode: { id: "two", series: "s" } },
      });
      expect(different.id).not.toBe(a.id);
      if (kind === "video") expect(a.coverPath).toBe("old.jpg");
    }
  );

  it("项目子节点关联在事务内去重，重复提交与多项目关联保留正确归属", async () => {
    const makeProject = () =>
      ProjectTable.createProject(db, {
        title: "项目",
        desc: [],
        children: [],
        archived: false,
        pinned: false,
      });
    const first = makeProject(),
      second = makeProject();
    const [withParent, parent] = ProjectTable.addRootProjectItem(db, first.id, {
      title: "父节点",
      content: [],
      children: [],
      refType: "",
      refId: 0,
      projectItemType: EProjectItemType.Document,
      count: 0,
      whiteboardContentId: 0,
    });
    if (!parent) throw new Error("parent missing");
    expect(withParent.children).toContain(parent.id);
    const entry = await MediaNoteLibraryTable.createItem(db, {
      kind: "audio",
      metaInfo: { type: "remote", url: "https://example.com/a" },
    });
    const request = { refs: [entry, entry], projectId: first.id, parentItemId: parent.id };
    expect(MediaNoteLibraryTable.linkToProject(db, request)).toEqual({ linked: 1, skipped: 1 });
    expect(MediaNoteLibraryTable.linkToProject(db, request)).toEqual({ linked: 0, skipped: 2 });
    expect(ProjectTable.getProjectItem(db, parent.id)?.children).toHaveLength(1);
    expect(() =>
      MediaNoteLibraryTable.linkToProject(db, { ...request, projectId: second.id })
    ).toThrow();
    expect(
      MediaNoteLibraryTable.linkToProject(db, { refs: [entry], projectId: second.id })
    ).toEqual({ linked: 1, skipped: 0 });
    expect(
      MediaNoteLibraryTable.getOne(db, entry)
        ?.linkedProjects.map(project => project.id)
        .sort()
    ).toEqual([first.id, second.id].sort());
  });

  it("项目批量关联中途失败时整批回滚，修复后重试不产生重复引用", async () => {
    const project = ProjectTable.createProject(db, {
      title: "项目",
      desc: [],
      children: [],
      archived: false,
      pinned: false,
    });
    const first = await MediaNoteLibraryTable.createItem(db, {
      kind: "video",
      metaInfo: { type: "remote", url: "https://example.com/one" },
    });
    const second = await MediaNoteLibraryTable.createItem(db, {
      kind: "video",
      metaInfo: { type: "remote", url: "https://example.com/two" },
    });
    db.exec(`CREATE TRIGGER reject_link BEFORE INSERT ON project_item WHEN NEW.ref_id=${second.id}
      BEGIN SELECT RAISE(ABORT,'link failed'); END`);
    const request = { refs: [first, second], projectId: project.id };
    expect(() => MediaNoteLibraryTable.linkToProject(db, request)).toThrow("link failed");
    expect(ProjectTable.getProject(db, project.id).children).toEqual([]);
    expect(MediaNoteLibraryTable.getOne(db, first)?.linkedProjects).toEqual([]);
    db.exec("DROP TRIGGER reject_link");
    expect(MediaNoteLibraryTable.linkToProject(db, request)).toEqual({ linked: 2, skipped: 0 });
    expect(MediaNoteLibraryTable.linkToProject(db, request)).toEqual({ linked: 0, skipped: 2 });
    expect(ProjectTable.getProject(db, project.id).children).toHaveLength(2);
  });

  it("在线批量导入部分失败后重送，已落库条目跳过且失败条目可以重新写入", async () => {
    const first = { kind: "video" as const, metaInfo: { type: "provider", episode: "one" } };
    const second = { kind: "video" as const, metaInfo: { type: "provider", episode: "two" } };
    await MediaNoteLibraryTable.createItem(db, first);
    db.exec(`CREATE TRIGGER reject_online BEFORE INSERT ON video_notes
      WHEN json_extract(NEW.meta_info,'$.episode')='two' BEGIN SELECT RAISE(ABORT,'import failed'); END`);
    await expect(MediaNoteLibraryTable.createItem(db, second)).rejects.toThrow("import failed");
    db.exec("DROP TRIGGER reject_online");
    expect((await MediaNoteLibraryTable.createItem(db, first)).created).toBe(false);
    expect((await MediaNoteLibraryTable.createItem(db, second)).created).toBe(true);
    expect(MediaNoteLibraryTable.list(db).items.map(item => item.metaInfo)).toEqual(
      expect.arrayContaining([first.metaInfo, second.metaInfo])
    );
  });
});
