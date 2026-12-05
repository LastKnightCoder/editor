// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type PiAiRuntimeModule from "../../pi-ai-runtime";

type ModelResult = Awaited<ReturnType<typeof PiAiRuntimeModule.complete>>;
const boundary = vi.hoisted(() => ({
  dir: "",
  mainDb: { open: true },
  resources: [] as Array<{ id: number; projectId: number; markdownPath: string | null }>,
  shots: [] as Array<{
    request: Parameters<typeof PiAiRuntimeModule.complete>[0];
    signal?: AbortSignal;
    resolve: (result: ModelResult) => void;
  }>,
  closing: undefined as ((name: string) => void) | undefined,
  quitting: undefined as (() => void) | undefined,
  setting: {
    llmProviders: [{ id: "provider", models: [{ id: "light" }, { id: "chat" }] }],
    llmUsageSettings: {
      contentMetadata: { providerId: "provider", modelId: "light" },
      chat: { providerId: "provider", modelId: "chat" },
    },
  } as {
    llmProviders: Array<{ id: string; models: Array<{ id: string }> }>;
    llmUsageSettings: Record<string, { providerId: string; modelId: string } | null>;
  },
  events: [] as unknown[][],
}));
vi.mock("electron", () => ({
  app: {
    on: (_event: string, listener: () => void) => {
      boundary.quitting = listener;
    },
  },
  ipcMain: { handle: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] },
}));
vi.mock("../../ppt-workspace", () => ({ registerPPTWorkspace: vi.fn() }));
vi.mock("../../../utils/PathUtil", () => ({ default: {} }));
vi.mock("../../utils/index-db-storage", () => ({
  ensureIndexDbDir: () => undefined,
  getIndexDbDir: () => boundary.dir,
  normalizeMainDbBase: (name: string) => name.replace(/\.db$/, ""),
}));
vi.mock("../../../utils/sqlite-vec-loader", async () => ({
  loadSqliteVecExtension: (await import("sqlite-vec")).load,
}));
vi.mock("../../database", () => ({
  default: {
    getDatabase: () => boundary.mainDb,
    onDatabaseClosing: (listener: (name: string) => void) => {
      boundary.closing = listener;
    },
  },
}));
vi.mock("../../tables/vibe-learning-resource", () => ({
  default: {
    getResourceById: (_db: unknown, id: number) => boundary.resources.find(r => r.id === id),
  },
}));
vi.mock("../../user-setting", () => ({
  default: { getSettingSnapshot: async () => boundary.setting },
}));
vi.mock("../../pi-ai-runtime", () => ({
  default: {
    complete: (request: Parameters<typeof PiAiRuntimeModule.complete>[0], signal?: AbortSignal) =>
      new Promise<ModelResult>(resolve => boundary.shots.push({ request, signal, resolve })),
  },
}));
vi.mock("../broadcast", () => ({
  sendToAllWindows: (...args: unknown[]) => boundary.events.push(args),
}));

import { extractMarkdownOutline } from "../../../utils/markdown-outline";
import manager, { computeResourceContentHash } from "../../vibe-learning-db";
import {
  buildDocumentCardUserPrompt,
  parseDocumentCardOutput,
  scheduleResourceCardGeneration,
  cancelResourceCardGeneration,
} from "../resource-card";

beforeEach(async () => {
  boundary.dir = await mkdtemp(join(tmpdir(), "resource-card-"));
  boundary.mainDb = { open: true };
  boundary.resources = [];
  boundary.shots = [];
  boundary.events = [];
  boundary.setting.llmUsageSettings.contentMetadata = { providerId: "provider", modelId: "light" };
  boundary.setting.llmUsageSettings.chat = { providerId: "provider", modelId: "chat" };
  vi.useFakeTimers();
});
afterEach(async () => {
  cancelResourceCardGeneration();
  for (const shot of boundary.shots) shot.resolve({ ok: false, text: "", message: null });
  await vi.runAllTimersAsync();
  manager.closeDatabase("main", 1);
  vi.useRealTimers();
  await rm(boundary.dir, { recursive: true, force: true });
});

function indexResource(id: number, content: string) {
  if (!boundary.resources.some(r => r.id === id))
    boundary.resources.push({ id, projectId: 1, markdownPath: `${id}.md` });
  expect(
    manager.createIndex(
      "main",
      1,
      id,
      content,
      [{ text: content }],
      0,
      extractMarkdownOutline(content)
    )
  ).toBe(true);
}
function schedule(id: number, content: string, mainDbName = "main", isCurrent = () => true) {
  scheduleResourceCardGeneration({
    mainDbName,
    projectId: 1,
    resourceId: id,
    resourceName: `${id}.md`,
    content,
    isCurrent,
  });
}
async function finish(index: number, summary: string | null) {
  const shot = boundary.shots[index];
  if (!shot) throw new Error("模型请求未开始");
  shot.resolve({
    ok: summary !== null,
    text: summary === null ? "" : JSON.stringify({ summary, keywords: ["topic"] }),
    message: null,
    error: summary === null ? "unavailable" : undefined,
  });
  await vi.runAllTimersAsync();
}

const publishedCards = () =>
  boundary.events.filter(
    ([channel, payload]) =>
      channel === "vibe-learning-resource-updated" &&
      typeof payload === "object" &&
      payload !== null &&
      !("cardInvalidated" in payload)
  );

describe("vibe-learning Document Card 纯函数边界", () => {
  it("短文档传入完整正文，长文档裁剪为目录大纲与首尾摘录", () => {
    const shortContent = "# 简介\n\nRaft 是一种易理解的分布式共识算法。";
    const shortPrompt = buildDocumentCardUserPrompt(
      "Raft简介.md",
      shortContent,
      extractMarkdownOutline(shortContent)
    );
    expect(shortPrompt).toContain(shortContent);
    expect(shortPrompt).not.toContain("结尾摘录");

    const headMark = "HEAD_MARKER_UNIQUE";
    const midMark = "MIDDLE_SHOULD_NOT_APPEAR";
    const tailMark = "TAIL_MARKER_UNIQUE";
    const longContent = [
      "# 第一章 架构",
      `${headMark} ${"前文内容说明。".repeat(260)}`,
      "## 第二章 细节",
      `${midMark} ${"中段详细推导。".repeat(320)}`,
      "## 第三章 结论",
      `${"后文总结描述。".repeat(160)} ${tailMark}`,
    ].join("\n\n");

    const longPrompt = buildDocumentCardUserPrompt(
      "长论文.pdf",
      longContent,
      extractMarkdownOutline(longContent)
    );
    expect(longPrompt).toContain("目录大纲");
    expect(longPrompt).toContain("第二章 细节");
    expect(longPrompt).toContain(headMark);
    expect(longPrompt).toContain(tailMark);
    expect(longPrompt).not.toContain(midMark);
  });

  it("解析带围栏 JSON、去重裁剪关键词并在无效输出时返回 null", () => {
    const fenced = [
      "```json",
      JSON.stringify({
        summary: `  Raft 论文拆解了   Leader 选举与日志复制安全证明。${"补充".repeat(90)}`,
        keywords: ["Raft", "raft", "Leader选举", "日志复制", "安全性", "脑裂", "快照", "超出上限"],
      }),
      "```",
    ].join("\n");

    const parsed = parseDocumentCardOutput(fenced);
    expect(parsed).not.toBeNull();
    expect(parsed?.summary.length).toBeLessThanOrEqual(160);
    expect(parsed?.summary).not.toContain("   ");
    expect(parsed?.keywords).toEqual(["Raft", "Leader选举", "日志复制", "安全性", "脑裂", "快照"]);

    expect(parseDocumentCardOutput("不是 JSON 文本")).toBeNull();
    expect(parseDocumentCardOutput('{"summary":"   ","keywords":["a"]}')).toBeNull();
  });

  it("多个代码块与对象中提取有效名片，字符串中的引号和花括号不改变边界", () => {
    const card = { summary: '嵌套 {value} 与 "引号"', keywords: ["topic"] };
    expect(
      parseDocumentCardOutput(
        `\`\`\`text\n示例 {invalid}\n\`\`\`\n{"other":{}}\n\`\`\`json\n${JSON.stringify(card)}\n\`\`\``
      )
    ).toEqual(card);
  });
});

describe("Document Card 后台任务与索引版本契约", () => {
  it("强制刷新同内容时旧请求不能覆盖新名片，取消不记失败日志", async () => {
    indexResource(1, "same source");
    schedule(1, "same source");
    await vi.runAllTimersAsync();
    const warn = vi.spyOn((await import("electron-log")).default, "warn");
    scheduleResourceCardGeneration({
      mainDbName: "main.db",
      projectId: 1,
      resourceId: 1,
      resourceName: "one",
      content: "same source",
      force: true,
      isCurrent: () => true,
    });
    expect(boundary.shots[0].signal?.aborted).toBe(true);
    await finish(0, "obsolete");
    await finish(1, "fresh");
    expect(manager.getResourceCards("main", 1).get(1)?.summary).toBe("fresh");
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("库名别名合并同一资源，内容未变时不重复请求模型", async () => {
    indexResource(1, "original");
    schedule(1, "original");
    schedule(1, "original", "main.db");
    await vi.runAllTimersAsync();
    expect(boundary.shots).toHaveLength(1);
    await finish(0, "summary");
    schedule(1, "original", "main.db");
    await vi.runAllTimersAsync();
    expect(boundary.shots).toHaveLength(1);
    expect(manager.getResourceCards("main", 1, [1]).get(1)?.summary).toBe("summary");
    expect(boundary.events).toContainEqual([
      "vibe-learning-resource-updated",
      { mainDbName: "main", projectId: 1, resourceId: 1 },
    ]);
  });

  it("正文连续更新时取消旧任务并合并最新版本，失败不恢复旧名片", async () => {
    indexResource(1, "old");
    schedule(1, "old");
    await vi.runAllTimersAsync();
    indexResource(1, "middle");
    schedule(1, "middle");
    indexResource(1, "latest");
    schedule(1, "latest", "main.db");
    expect(boundary.shots[0]?.signal?.aborted).toBe(true);
    await finish(0, "old summary");
    expect(boundary.shots).toHaveLength(2);
    expect(boundary.shots[1]?.request.messages).toEqual([
      expect.objectContaining({ content: expect.stringContaining("latest") }),
    ]);
    await finish(1, null);
    expect(manager.getResourceCards("main", 1).size).toBe(0);
    expect(publishedCards()).toEqual([]);
    expect(
      manager.upsertResourceCard("main", 1, 1, {
        summary: "late",
        keywords: [],
        model: "test",
        contentHash: computeResourceContentHash("old"),
      })
    ).toBe(false);
  });

  it("删除索引后即使主记录尚未删除，迟到结果也不能写回孤儿名片", async () => {
    indexResource(1, "source");
    schedule(1, "source");
    await vi.runAllTimersAsync();
    manager.removeIndex("main.db", 1, 1);
    await finish(0, "late summary");
    expect(manager.getDatabase("main", 1).prepare("SELECT * FROM vl_resource_card").all()).toEqual(
      []
    );
    expect(publishedCards()).toEqual([]);
  });

  it("删除项目会取消运行和排队任务，迟到任务不能重建索引库", async () => {
    for (const id of [1, 2, 3]) {
      indexResource(id, `source${id}`);
      schedule(id, `source${id}`);
    }
    await vi.runAllTimersAsync();
    expect(boundary.shots).toHaveLength(2);
    manager.deleteDatabase("main.db", 1);
    await finish(0, "late1");
    await finish(1, "late2");
    expect(boundary.shots).toHaveLength(2);
    expect(existsSync(join(boundary.dir, "main-project-1.db"))).toBe(false);
    expect(publishedCards()).toEqual([]);
  });

  it.each(["index", "main", "quit", "generation", "replacement"])(
    "%s 生命周期失效后不能提交模型结果",
    async reason => {
      let current = true;
      indexResource(1, "source");
      schedule(1, "source", "main", () => current);
      await vi.runAllTimersAsync();
      if (reason === "index") manager.closeDatabase("main", 1);
      if (reason === "main") boundary.closing?.("main.db");
      if (reason === "quit") boundary.quitting?.();
      if (reason === "generation") current = false;
      if (reason === "replacement") boundary.mainDb = { open: true };
      await finish(0, "late");
      expect(manager.getResourceCards("main", 1).size).toBe(0);
      expect(publishedCards()).toEqual([]);
    }
  );

  it("正文清空使旧名片失效，未配置模型时不发请求", async () => {
    indexResource(1, "source");
    schedule(1, "source");
    await vi.runAllTimersAsync();
    await finish(0, "summary");
    boundary.events = [];
    schedule(1, "   ");
    expect(manager.getResourceCards("main", 1).size).toBe(0);
    expect(boundary.events).toContainEqual([
      "vibe-learning-resource-updated",
      {
        mainDbName: "main",
        projectId: 1,
        resourceId: 1,
        cardInvalidated: true,
      },
    ]);
    indexResource(1, "updated");
    boundary.setting.llmUsageSettings = {};
    schedule(1, "updated");
    await vi.runAllTimersAsync();
    expect(boundary.shots).toHaveLength(1);
  });

  it("元数据槽优先，未分配时使用 chat 槽", async () => {
    indexResource(1, "source");
    schedule(1, "source");
    await vi.runAllTimersAsync();
    expect(boundary.shots[0]?.request.modelId).toBe("light");
    await finish(0, null);
    boundary.setting.llmUsageSettings.contentMetadata = null;
    schedule(1, "source");
    await vi.runAllTimersAsync();
    expect(boundary.shots[1]?.request.modelId).toBe("chat");
  });

  it("缓存读取不建库，非法 ID 不能生成记录，损坏关键词不丢失摘要", () => {
    expect(manager.getResourceCards("main", 1).size).toBe(0);
    expect(manager.getResourceOutlines("main", 1).size).toBe(0);
    expect(existsSync(join(boundary.dir, "main-project-1.db"))).toBe(false);
    indexResource(1, "source");
    const card = {
      summary: "summary",
      keywords: ["topic"],
      model: "test",
      contentHash: computeResourceContentHash("source"),
    };
    for (const id of [NaN, Infinity, -1, 0, 1.5])
      expect(manager.upsertResourceCard("main", 1, id, card)).toBe(false);
    expect(manager.upsertResourceCard("main", 1, 1, card)).toBe(true);
    manager
      .getDatabase("main", 1)
      .prepare("UPDATE vl_resource_card SET keywords_json = ?")
      .run("{broken");
    expect(manager.getResourceCards("main", 1, [1]).get(1)).toMatchObject({
      summary: "summary",
      keywords: [],
    });
    expect([...manager.getResourceCards("main", 1).keys()]).toEqual([1]);
  });
});
