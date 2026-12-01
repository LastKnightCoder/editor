import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  BrowserWindow: {
    getAllWindows: () => [],
  },
  ipcMain: {
    handle: vi.fn(),
  },
  app: {
    getPath: () => "/tmp",
  },
}));

vi.mock("../video-note-index-queue");

import MAIN_SCHEMA_SQL from "../../../../../../packages/db-schema/schema/main.sql?raw";
import ContentTable from "../tables/content";
import ProjectTable from "../tables/project";
import { EProjectItemType } from "../../../../src/types/project";

function createTestDatabase() {
  const db = new Database(":memory:");
  db.exec(MAIN_SCHEMA_SQL);
  return db;
}

describe("共享 contentId 挂载", () => {
  let db: Database.Database;

  beforeEach(() => {
    db = createTestDatabase();
  });

  afterEach(() => {
    db.close();
  });

  it("项目文档共享挂载应复用原 contentId、增加引用计数，并按普通文档归一化 ref_type", () => {
    const project = ProjectTable.createProject(db, {
      title: "共享项目",
      desc: [],
      children: [],
      archived: false,
      pinned: false,
    });
    const contentId = ContentTable.createContent(db, {
      content: [{ type: "paragraph", children: [{ text: "共享答案正文" }] }] as any,
      count: 1,
    });

    const [, item] = ProjectTable.addRootProjectItem(db, project.id, {
      title: "共享答案文档",
      content: [],
      count: 0,
      children: [],
      refType: "content",
      refId: contentId,
      whiteboardContentId: 0,
      projectItemType: EProjectItemType.Document,
    });

    expect(item).not.toBeNull();
    expect(item?.contentId).toBe(contentId);
    expect(item?.refType).toBe("");
    expect(item?.refId).toBe(0);

    const content = ContentTable.getContentById(db, contentId);
    expect(content?.refCount).toBe(2);

    const [, directItem] = ProjectTable.addRootProjectItem(db, project.id, {
      title: "直接传 contentId 共享文档",
      content: [],
      contentId,
      count: 0,
      children: [],
      refType: "",
      refId: 0,
      whiteboardContentId: 0,
      projectItemType: EProjectItemType.Document,
    });

    expect(directItem?.contentId).toBe(contentId);
    expect(directItem?.refType).toBe("");
    expect(directItem?.refId).toBe(0);
    expect(ContentTable.getContentById(db, contentId)?.refCount).toBe(3);
  });
});
