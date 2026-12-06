import Database from "better-sqlite3";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: { getPath: () => "/tmp" },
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
import VibeLearningProjectTable from "../tables/vibe-learning-project";
import ChatSessionTable from "../tables/chat-session";
import VibeLearningResourceTable from "../tables/vibe-learning-resource";
import VLNoteTable from "../tables/vl-note";
import VLQuizTable from "../tables/vl-quiz";
import vibeLearningDBManager from "../vibe-learning-db";

function createTestDatabase() {
  const db = new Database(":memory:");
  db.exec(MAIN_SCHEMA_SQL);
  return db;
}

function countByProjectId(db: Database.Database, tableName: string, projectId: number): number {
  const row = db
    .prepare(`SELECT COUNT(*) as count FROM ${tableName} WHERE project_id = ?`)
    .get(projectId) as { count: number };
  return row.count;
}

describe("VibeLearningProjectTable.remove", () => {
  let db: Database.Database;

  beforeEach(() => {
    db = createTestDatabase();
  });

  afterEach(() => {
    db.close();
  });

  it("删除学习项目时清理资源、聊天、笔记与测验条目并保留笔记正文", () => {
    const project = VibeLearningProjectTable.create(db, {
      title: "VL 项目 A",
      desc: [],
    });

    const noteContentId = ContentTable.createContent(db, {
      content: [
        {
          type: "paragraph",
          children: [{ type: "formatted", text: "测试笔记" }],
        },
      ] as any,
      count: 1,
    });
    VLNoteTable.create(db, {
      projectId: project.id,
      contentId: noteContentId,
      title: "测试笔记",
      type: "note",
    });

    const quizSet = VLQuizTable.createQuizSet(db, {
      projectId: project.id,
      name: "测试测验",
      description: "desc",
      resourceIds: [],
    });
    const quizItem = VLQuizTable.createQuizItem(db, {
      quizSetId: quizSet.id,
      type: "single-choice",
      prompt: [
        {
          type: "paragraph",
          children: [{ type: "formatted", text: "问题1" }],
        },
      ],
      detail: [],
      data: { options: ["A", "B"], answer: "A" },
      tags: [],
      difficulty: "standard",
      sortOrder: 0,
    });
    VLQuizTable.createQuizRecord(db, {
      quizSetId: quizSet.id,
      projectId: project.id,
      score: 100,
      correctCount: 1,
      totalCount: 1,
      answers: [
        {
          itemId: quizItem.id,
          userAnswer: "A",
          isCorrect: true,
          score: 100,
          duration: 1200,
        },
      ],
      duration: 1200,
    });

    VibeLearningResourceTable.createResource(db, {
      projectId: project.id,
      name: "res.pdf",
      originalPath: "/tmp/res.pdf",
      resourceType: "pdf",
    });
    ChatSessionTable.create(db, {
      id: "vl-chat",
      scope: "vibe-learning-chat",
      domainRef: String(project.id),
      sessionFile: "vl-chat.jsonl",
    });

    expect(countByProjectId(db, "vibe_learning_resources", project.id)).toBe(1);
    expect(ChatSessionTable.getById(db, "vl-chat")).not.toBeNull();
    expect(countByProjectId(db, "vl_note", project.id)).toBe(1);
    expect(countByProjectId(db, "vl_quiz_set", project.id)).toBe(1);
    expect(countByProjectId(db, "vl_quiz_record", project.id)).toBe(1);

    const deleteChanges = VibeLearningProjectTable.remove(db, project.id);

    expect(deleteChanges).toBe(1);
    expect(
      db
        .prepare("SELECT COUNT(*) as count FROM vibe_learning_project WHERE id = ?")
        .get(project.id) as {
        count: number;
      }
    ).toEqual({ count: 0 });
    expect(countByProjectId(db, "vibe_learning_resources", project.id)).toBe(0);
    expect(ChatSessionTable.getById(db, "vl-chat")).toBeNull();
    expect(countByProjectId(db, "vl_note", project.id)).toBe(0);
    expect(countByProjectId(db, "vl_quiz_set", project.id)).toBe(0);
    expect(countByProjectId(db, "vl_quiz_record", project.id)).toBe(0);
    expect(
      db
        .prepare("SELECT COUNT(*) as count FROM vl_quiz_item WHERE quiz_set_id = ?")
        .get(quizSet.id) as { count: number }
    ).toEqual({ count: 0 });
    expect(db.prepare("SELECT ref_count FROM contents WHERE id = ?").get(noteContentId)).toEqual({
      ref_count: 0,
    });
  });

  it("删除后新建学习项目应使用新 ID，且不会读取到旧项目残留", () => {
    const projectA = VibeLearningProjectTable.create(db, {
      title: "VL 项目 A",
      desc: [],
    });

    const contentId = ContentTable.createContent(db, {
      content: [],
      count: 0,
    });
    VLNoteTable.create(db, {
      projectId: projectA.id,
      contentId,
      title: "旧笔记",
      type: "note",
    });
    VLQuizTable.createQuizSet(db, {
      projectId: projectA.id,
      name: "旧测验",
    });
    VibeLearningResourceTable.createResource(db, {
      projectId: projectA.id,
      name: "old.txt",
      originalPath: "/tmp/old.txt",
      resourceType: "txt",
    });

    VibeLearningProjectTable.remove(db, projectA.id);

    const projectB = VibeLearningProjectTable.create(db, {
      title: "VL 项目 B",
      desc: [],
    });

    expect(projectB.id).toBeGreaterThan(projectA.id);
    expect(projectB.id).not.toBe(projectA.id);
    expect(VLNoteTable.listByProjectId(db, projectB.id)).toHaveLength(0);
    expect(VLQuizTable.listQuizSets(db, projectB.id)).toHaveLength(0);
    expect(VibeLearningResourceTable.getResourcesByProjectId(db, projectB.id)).toHaveLength(0);
  });

  // 回归：删除项目时应清理仅属于该项目的浏览器剪藏文件，但不能误删其他项目仍在引用的剪藏。
  it("删除项目时清理独有剪藏文件并保留其他项目引用的剪藏文件", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "vl-project-delete-"));
    const diskDb = new Database(join(tempDir, "main.db"));
    const deleteDbSpy = vi
      .spyOn(vibeLearningDBManager, "deleteDatabase")
      .mockImplementation(() => undefined);
    try {
      diskDb.exec(MAIN_SCHEMA_SQL);
      const resourcesDir = join(tempDir, "resources");
      mkdirSync(resourcesDir, { recursive: true });
      const exclusiveRel = "resources/clip-exclusive.md";
      const sharedRel = "resources/clip-shared.md";
      writeFileSync(join(tempDir, exclusiveRel), "# exclusive");
      writeFileSync(join(tempDir, sharedRel), "# shared");

      const projectA = VibeLearningProjectTable.create(diskDb, { title: "A", desc: [] });
      const projectB = VibeLearningProjectTable.create(diskDb, { title: "B", desc: [] });
      const resAExclusive = VibeLearningResourceTable.createResource(diskDb, {
        projectId: projectA.id,
        name: "clip-a.md",
        originalPath: "~/.editor/resources/clip-exclusive.md",
        resourceType: "md",
      });
      VibeLearningResourceTable.updateMarkdownPath(diskDb, resAExclusive.id, exclusiveRel);
      const resAShared = VibeLearningResourceTable.createResource(diskDb, {
        projectId: projectA.id,
        name: "clip-shared.md",
        originalPath: "~/.editor/resources/clip-shared.md",
        resourceType: "md",
      });
      VibeLearningResourceTable.updateMarkdownPath(diskDb, resAShared.id, sharedRel);
      const resBShared = VibeLearningResourceTable.createResource(diskDb, {
        projectId: projectB.id,
        name: "clip-shared.md",
        originalPath: "~/.editor/resources/clip-shared.md",
        resourceType: "md",
      });
      VibeLearningResourceTable.updateMarkdownPath(diskDb, resBShared.id, sharedRel);

      VibeLearningProjectTable.remove(diskDb, projectA.id);

      expect(deleteDbSpy).toHaveBeenCalledWith("main.db", projectA.id);
      expect(existsSync(join(tempDir, exclusiveRel))).toBe(false);
      expect(existsSync(join(tempDir, sharedRel))).toBe(true);
    } finally {
      deleteDbSpy.mockRestore();
      diskDb.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
