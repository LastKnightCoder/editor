/**
 * pi 会话目录表：按场景过滤、置顶排序、分支子树级联删除、部分更新。
 */
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import ChatSessionTable from "../tables/chat-session";
import EntityLineageTable from "../tables/entity-lineage";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, resolve, sep } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { adoptPiSessionCatalog } from "../pi-session-adoption";

let nativeAvailable = true;
try {
  const probe = new Database(":memory:");
  probe.close();
} catch {
  nativeAvailable = false;
}

describe.skipIf(!nativeAvailable)("ChatSessionTable", () => {
  let db: Database.Database;
  const directories: string[] = [];
  const native = (id: string, directory?: string, parentSession?: string) => {
    if (!directory) {
      directory = mkdtempSync(resolve(tmpdir(), "tau-session-adoption-"));
      directories.push(directory);
    }
    const manager = SessionManager.create(directory, directory, { id, parentSession });
    manager.appendMessage({ role: "user", content: "native question", timestamp: 1 });
    const sessionFile = manager.getSessionFile();
    if (!sessionFile) throw new Error("Native test session is missing its file");
    return { sessionId: manager.getSessionId(), sessionFile, sessionManager: manager };
  };

  beforeEach(() => {
    db = new Database(":memory:");
    db.exec(`
      CREATE TABLE chat_session (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL,
        domain_ref TEXT,
        session_file TEXT NOT NULL,
        cwd TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL DEFAULT '',
        title_dirty INTEGER NOT NULL DEFAULT 0,
        group_id INTEGER,
        order_num INTEGER,
        archived INTEGER NOT NULL DEFAULT 0,
        source TEXT NOT NULL DEFAULT 'desktop',
        message_count INTEGER NOT NULL DEFAULT 0,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL
      )
    `);
  });

  afterEach(() => {
    db.close();
    for (const directory of directories.splice(0)) {
      if (!resolve(directory).startsWith(resolve(tmpdir()) + sep))
        throw new Error("Test cleanup escaped temporary directory");
      rmSync(directory, { recursive: true, force: true });
    }
  });

  const create = (id: string, extra: Record<string, unknown> = {}) =>
    ChatSessionTable.create(db, {
      id,
      scope: "main-chat",
      sessionFile: `${id}.jsonl`,
      title: id,
      ...extra,
    });

  it("采用已有原生文件时保留目标目录的用户元数据，并按真实投影更新消息数", () => {
    const session = native("existing-native");
    const original = create(session.sessionId, {
      sessionFile:
        process.platform === "win32"
          ? basename(session.sessionFile).toUpperCase()
          : basename(session.sessionFile),
      scope: "pdf-chat",
      domainRef: "pdf-target",
      title: "用户保留的标题",
      titleDirty: true,
      groupId: 7,
      orderNum: 3,
      archived: true,
      source: "mobile",
    });
    session.sessionManager.appendSessionInfo("native file title");
    const result = adoptPiSessionCatalog(db, "target.db", session);
    expect(result.row).toMatchObject({
      id: original.id,
      sessionFile: original.sessionFile,
      title: original.title,
      titleDirty: original.titleDirty,
      scope: original.scope,
      domainRef: original.domainRef,
      source: original.source,
      groupId: original.groupId,
      orderNum: original.orderNum,
      archived: original.archived,
      cwd: session.sessionManager.getCwd(),
      messageCount: 1,
    });
    expect(result.conversationKey).toBe(`target\u0000pdf-chat:${original.id}`);
    expect(adoptPiSessionCatalog(db, "target", session).changed).toBe(false);
  });

  it("原生分叉只继承同库父文件的所属对象，跨库同名文件不能误认父会话", () => {
    const parent = native("parent-native");
    const original = create(parent.sessionId, {
      sessionFile: basename(parent.sessionFile),
      scope: "video-note-chat",
      domainRef: "video-target",
    });
    const child = native("child-native", parent.sessionManager.getCwd(), parent.sessionFile);
    expect(adoptPiSessionCatalog(db, "target", child).row).toMatchObject({
      scope: original.scope,
      domainRef: original.domainRef,
    });
    const foreign = native("foreign-native", undefined, parent.sessionFile);
    expect(adoptPiSessionCatalog(db, "target", foreign).row).toMatchObject({
      scope: "main-chat",
      domainRef: null,
    });
    expect(ChatSessionTable.getById(db, original.id)).toEqual(original);
  });

  it("同身份指向不同原生文件时回滚采用，原目录不能被静默覆盖", () => {
    const session = native("duplicate-native");
    const original = create(session.sessionId, {
      sessionFile: "original-file.jsonl",
      title: "保留",
    });
    expect(() => adoptPiSessionCatalog(db, "target", session)).toThrow("不同会话文件");
    expect(ChatSessionTable.getById(db, original.id)).toEqual(original);
  });

  it("手机创建的会话保留来源，不伪装为桌面会话", () => {
    create("mobile-session", { source: "mobile" });
    expect(ChatSessionTable.getById(db, "mobile-session")?.source).toBe("mobile");
    expect(ChatSessionTable.list(db, { scope: "main-chat" })[0].source).toBe("mobile");
  });

  it("按场景与所属对象过滤，主聊天与 PDF 对话互不串", () => {
    create("main-1");
    create("pdf-a-1", { scope: "pdf-chat", domainRef: "7" });
    create("pdf-b-1", { scope: "pdf-chat", domainRef: "8" });

    expect(ChatSessionTable.list(db, { scope: "main-chat" }).map(row => row.id)).toEqual([
      "main-1",
    ]);
    expect(
      ChatSessionTable.list(db, { scope: "pdf-chat", domainRef: "7" }).map(row => row.id)
    ).toEqual(["pdf-a-1"]);
    expect(
      ChatSessionTable.list(db, { scope: "main-chat", domainRef: null }).map(row => row.id)
    ).toEqual(["main-1"]);
  });

  it("置顶在前（按置顶顺序），其余按最近更新降序；归档默认不出现", () => {
    create("old", { updateTime: 1, createTime: 1 });
    create("new", { updateTime: 3, createTime: 3 });
    create("pinned", { updateTime: 2, createTime: 2 });
    create("archived", { archived: true, updateTime: 9, createTime: 9 });
    ChatSessionTable.pin(db, "pinned");

    expect(ChatSessionTable.list(db, { scope: "main-chat" }).map(row => row.id)).toEqual([
      "pinned",
      "new",
      "old",
    ]);
    expect(
      ChatSessionTable.list(db, { scope: "main-chat", includeArchived: true }).map(row => row.id)
    ).toContain("archived");
  });

  it("置顶序号在同场景同对象内递增，取消置顶清空", () => {
    create("a");
    create("b");
    create("pdf", { scope: "pdf-chat", domainRef: "7" });
    expect(ChatSessionTable.pin(db, "a")?.orderNum).toBe(1);
    expect(ChatSessionTable.pin(db, "b")?.orderNum).toBe(2);
    // 另一个场景的置顶序号独立
    expect(ChatSessionTable.pin(db, "pdf")?.orderNum).toBe(1);
    expect(ChatSessionTable.unpin(db, "a")?.orderNum).toBeNull();
  });

  it("部分更新只写传入字段", () => {
    create("s", { groupId: 3, title: "原标题" });
    const updated = ChatSessionTable.update(db, "s", { title: "新标题", titleDirty: true });
    expect(updated).toMatchObject({ title: "新标题", titleDirty: true, groupId: 3 });
  });

  it("删除只删这一行（分支都在会话文件内部），其它对话不受影响", () => {
    create("a");
    create("b");
    ChatSessionTable.remove(db, "a");
    expect(ChatSessionTable.getById(db, "a")).toBeNull();
    expect(ChatSessionTable.getById(db, "b")).not.toBeNull();
  });

  it("幂等归并旧阅读页分桶至 main-chat，保留 sessionFile 并写入 discussed_in 血缘", () => {
    db.exec(`
      CREATE TABLE entity_lineage (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        src_kind TEXT NOT NULL,
        src_id TEXT NOT NULL,
        src_anchor TEXT,
        dst_kind TEXT NOT NULL,
        dst_id TEXT NOT NULL,
        relation TEXT NOT NULL,
        create_time INTEGER NOT NULL,
        UNIQUE(src_kind, src_id, dst_kind, dst_id, relation)
      )
    `);
    const original = native("pdf-s1");
    const originalBytes = readFileSync(original.sessionFile);
    create("pdf-s1", {
      scope: "pdf-chat",
      domainRef: "42",
      sessionFile: basename(original.sessionFile),
    });
    create("vid-s1", { scope: "video-note-chat", domainRef: "7", sessionFile: "101_vid-s1.jsonl" });
    create("aud-s1", { scope: "audio-note-chat", domainRef: "9", sessionFile: "102_aud-s1.jsonl" });
    create("nb-s1", {
      scope: "vibe-learning-chat",
      domainRef: "3",
      sessionFile: "103_nb-s1.jsonl",
    });
    create("main-s1", { scope: "main-chat", sessionFile: "104_main-s1.jsonl" });

    // 第一次归并迁移 3 条阅读页历史会话
    expect(ChatSessionTable.mergeLegacyReadingScopes(db)).toBe(3);

    expect(ChatSessionTable.getById(db, "pdf-s1")).toMatchObject({
      scope: "main-chat",
      domainRef: null,
      sessionFile: basename(original.sessionFile),
    });
    expect(ChatSessionTable.getById(db, "vid-s1")).toMatchObject({
      scope: "main-chat",
      domainRef: null,
      sessionFile: "101_vid-s1.jsonl",
    });
    expect(ChatSessionTable.getById(db, "aud-s1")).toMatchObject({
      scope: "main-chat",
      domainRef: null,
      sessionFile: "102_aud-s1.jsonl",
    });
    // Notebook 与原 main-chat 均不受影响
    expect(ChatSessionTable.getById(db, "nb-s1")).toMatchObject({
      scope: "vibe-learning-chat",
      domainRef: "3",
    });
    expect(ChatSessionTable.getById(db, "main-s1")).toMatchObject({
      scope: "main-chat",
      domainRef: null,
    });

    // 血缘可反查各文档对应的历史对话
    expect(
      EntityLineageTable.findDst(db, { kind: "pdf", id: 42 }, "discussed_in", "chat-session")
    ).toEqual([{ kind: "chat-session", id: "pdf-s1" }]);
    expect(
      EntityLineageTable.findDst(db, { kind: "video-note", id: 7 }, "discussed_in", "chat-session")
    ).toEqual([{ kind: "chat-session", id: "vid-s1" }]);
    expect(
      EntityLineageTable.findDst(db, { kind: "audio-note", id: 9 }, "discussed_in", "chat-session")
    ).toEqual([{ kind: "chat-session", id: "aud-s1" }]);

    // 重复执行幂等无副作用
    expect(ChatSessionTable.mergeLegacyReadingScopes(db)).toBe(0);
    expect(readFileSync(original.sessionFile)).toEqual(originalBytes);
    expect(
      EntityLineageTable.findSrc(db, { kind: "chat-session", id: "pdf-s1" }, "discussed_in")
    ).toEqual([{ kind: "pdf", id: 42 }]);
  });

  const createLineage = () =>
    db.exec(
      `CREATE TABLE entity_lineage(id INTEGER PRIMARY KEY,src_kind TEXT NOT NULL,src_id TEXT NOT NULL,src_anchor TEXT,dst_kind TEXT NOT NULL,dst_id TEXT NOT NULL,relation TEXT NOT NULL,create_time INTEGER NOT NULL,UNIQUE(src_kind,src_id,dst_kind,dst_id,relation))`
    );

  it.each([null, "", "pdf-target", "0x2", "1e3", "9007199254740993", "-1", "1.5"])(
    "归属 %s 非法时拒绝整批迁移并保全原始数据",
    domainRef => {
      createLineage();
      create("valid", { scope: "pdf-chat", domainRef: "42" });
      create("invalid", { scope: "audio-note-chat", domainRef });
      const before = db.prepare("SELECT * FROM chat_session ORDER BY id").all();
      expect(() => ChatSessionTable.mergeLegacyReadingScopes(db)).toThrow("归属无效");
      expect(db.prepare("SELECT * FROM chat_session ORDER BY id").all()).toEqual(before);
      expect(db.prepare("SELECT count(*) AS count FROM entity_lineage").get()).toEqual({
        count: 0,
      });
    }
  );
  it("迁移中途写入失败时回滚先前行与血缘，不触碰会话文件", () => {
    createLineage();
    const session = native("rollback-reading");
    const bytes = readFileSync(session.sessionFile);
    create("rollback-reading", {
      scope: "pdf-chat",
      domainRef: "42",
      sessionFile: basename(session.sessionFile),
    });
    create("second", { scope: "video-note-chat", domainRef: "43" });
    db.exec(
      `CREATE TRIGGER fail_second BEFORE INSERT ON entity_lineage WHEN NEW.dst_id='second' BEGIN SELECT RAISE(ABORT,'lineage unavailable'); END`
    );
    const before = db.prepare("SELECT * FROM chat_session ORDER BY id").all();
    expect(() => ChatSessionTable.mergeLegacyReadingScopes(db)).toThrow("lineage unavailable");
    expect(db.prepare("SELECT * FROM chat_session ORDER BY id").all()).toEqual(before);
    expect(db.prepare("SELECT count(*) AS count FROM entity_lineage").get()).toEqual({ count: 0 });
    expect(readFileSync(session.sessionFile)).toEqual(bytes);
  });
  it("缺少或损坏血缘表时明确失败并保留旧作用域供修复重试", () => {
    create("legacy", { scope: "video-note-chat", domainRef: "7" });
    expect(() => ChatSessionTable.mergeLegacyReadingScopes(db)).toThrow("no such table");
    expect(ChatSessionTable.getById(db, "legacy")).toMatchObject({
      scope: "video-note-chat",
      domainRef: "7",
    });
    db.exec("CREATE TABLE entity_lineage(id INTEGER PRIMARY KEY)");
    expect(() => ChatSessionTable.mergeLegacyReadingScopes(db)).toThrow();
    expect(ChatSessionTable.getById(db, "legacy")).toMatchObject({
      scope: "video-note-chat",
      domainRef: "7",
    });
    db.exec("DROP TABLE entity_lineage");
    createLineage();
    expect(ChatSessionTable.mergeLegacyReadingScopes(db)).toBe(1);
  });
});
