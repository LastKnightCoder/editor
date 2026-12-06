import Database from "better-sqlite3";
import MAIN_SCHEMA_SQL from "../../../../../../packages/db-schema/schema/main.sql?raw";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  BrowserWindow: {
    getAllWindows: () => [],
  },
  ipcMain: {
    handle: vi.fn(),
  },
}));

vi.mock("../tables/operation", () => ({
  default: {
    insertOperation: vi.fn(),
  },
}));

import VibeLearningResourceTable from "../tables/vibe-learning-resource";

describe("VibeLearningResourceTable.ensureNoteResource", () => {
  const dummyDb = {} as never;

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("命中同项目同 contentId 时应直接复用已有资源", () => {
    const existingResource = {
      id: 1,
      projectId: 101,
      sortIndex: 2048,
      createTime: 1,
      updateTime: 1,
      name: "学习大纲.md",
      originalPath: "note://9001",
      markdownPath: null,
      resourceType: "md",
      fileSize: null,
      duration: null,
      sourceType: "note",
      sourceMetaInfo: null,
      transcriptSegments: null,
    } as const;

    const getSpy = vi
      .spyOn(VibeLearningResourceTable, "getNoteResourceByContentId")
      .mockReturnValue(existingResource);
    const createSpy = vi.spyOn(VibeLearningResourceTable, "createResource");

    const result = VibeLearningResourceTable.ensureNoteResource(dummyDb, {
      projectId: 101,
      contentId: 9001,
      title: "学习大纲",
      noteType: "outline",
      originalId: 11,
    });

    expect(result).toEqual({
      resource: existingResource,
      created: false,
    });
    expect(getSpy).toHaveBeenCalledWith(dummyDb, 101, 9001);
    expect(createSpy).not.toHaveBeenCalled();
  });

  it("未命中时应创建 note 资源并写入 note://contentId", () => {
    const createdResource = {
      id: 2,
      projectId: 202,
      sortIndex: 2048,
      createTime: 1,
      updateTime: 1,
      name: "重点提炼.md",
      originalPath: "note://9002",
      markdownPath: null,
      resourceType: "md",
      fileSize: null,
      duration: null,
      sourceType: "note",
      sourceMetaInfo: null,
      transcriptSegments: null,
    } as const;

    vi.spyOn(VibeLearningResourceTable, "getNoteResourceByContentId").mockReturnValue(null);
    const createSpy = vi
      .spyOn(VibeLearningResourceTable, "createResource")
      .mockReturnValue(createdResource);

    const result = VibeLearningResourceTable.ensureNoteResource(dummyDb, {
      projectId: 202,
      contentId: 9002,
      title: "重点提炼",
      noteType: "highlights",
      originalId: 22,
    });

    expect(result).toEqual({
      resource: createdResource,
      created: true,
    });
    expect(createSpy).toHaveBeenCalledWith(
      dummyDb,
      expect.objectContaining({
        projectId: 202,
        name: "重点提炼.md",
        originalPath: "note://9002",
        resourceType: "md",
        sourceType: "note",
      })
    );
    expect(createSpy.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({
        sourceMetaInfo: JSON.stringify({
          contentId: 9002,
          type: "highlights",
          title: "重点提炼",
          originalId: 22,
        }),
      })
    );
  });
});

it("在线视频批量写入可回滚，按私有引用复用空 URL 资料并保持选中顺序", () => {
  const db = new Database(":memory:");
  db.exec(MAIN_SCHEMA_SQL);
  db.prepare(
    "INSERT INTO vibe_learning_project (id,create_time,update_time,title,desc) VALUES (1,1,1,'Notebook','[]')"
  ).run();
  try {
    const inputs = ["a", "b"].map(id => ({
      projectId: 1,
      name: `${id}.mp4`,
      originalPath: "",
      resourceType: "video" as const,
      sourceType: "cloud",
      sourceMetaInfo: JSON.stringify({ type: "cloud", id, title: id }),
    }));
    db.exec(
      "CREATE TRIGGER reject_second BEFORE INSERT ON vibe_learning_resources WHEN NEW.name='b.mp4' BEGIN SELECT RAISE(ABORT, 'resource rejected'); END;"
    );
    expect(() => VibeLearningResourceTable.ensureOnlineVideoResources(db, inputs)).toThrow(
      "resource rejected"
    );
    expect(VibeLearningResourceTable.getResourcesByProjectId(db, 1)).toEqual([]);
    db.exec("DROP TRIGGER reject_second");
    const first = VibeLearningResourceTable.ensureOnlineVideoResources(db, inputs);
    const retry = VibeLearningResourceTable.ensureOnlineVideoResources(
      db,
      inputs.map(input => ({
        ...input,
        sourceMetaInfo: input.sourceMetaInfo.replace('"title":"a"', '"title":"new title"'),
      }))
    );
    expect(retry.map(item => item.id)).toEqual(first.map(item => item.id));
    expect(VibeLearningResourceTable.getResourcesByProjectId(db, 1).map(item => item.id)).toEqual(
      first.map(item => item.id)
    );
    expect(first[0].id).not.toBe(first[1].id);
  } finally {
    db.close();
  }
});
