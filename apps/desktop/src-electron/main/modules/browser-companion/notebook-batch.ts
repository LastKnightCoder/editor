/**
 * 多页面调研批量送入 Notebook（主进程）：
 * - 列出当前知识库中未归档的 Notebook；
 * - 将多张网页（实时正文或已同步标注摘要）批量写入指定或新建 Notebook，触发索引入队并在 Tau 中打开。
 */
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { basename, join } from "node:path";
import type Database from "better-sqlite3";
import type {
  ClipNotebookOption,
  NotebookBatchImportParams,
  NotebookBatchImportResult,
  NotebookListResult,
} from "@tau/shared/browser-companion";
import { toLibraryResourceReference } from "@tau/shared/resource-path";
import { normalizeWebPageUrl } from "@/entity/excerpt/web";
import type { SqliteRow } from "../../types/table";
import { libraryExecution, libraryRegistry } from "../../services/library-storage/host";
import databaseModule from "../database";
import { broadcastDatabaseChange } from "../database-notifications";
import ExcerptTable, { WEB_EXCERPT_SYNCED_EVENT } from "../tables/excerpt";
import VibeLearningProjectTable from "../tables/vibe-learning-project";
import ResourceTable from "../tables/vibe-learning-resource";
import indexQueue from "../vibe-learning-index-queue";
import { recordClipArchive } from "./clip-archives";
import { enqueueHandoff } from "./handoff-navigation";

const MAX_BATCH_PAGES = 20;
const MAX_PAGE_MARKDOWN_CHARS = 512_000;
const MAX_TITLE_CHARS = 160;

function currentDatabase(): Database.Database {
  const db = databaseModule.getCurrentDatabase();
  if (!db?.open) throw new Error("Tau 还没有打开知识库");
  return db;
}

const connectionIdOf = (db: Database.Database) =>
  databaseModule.commandConnection(basename(db.name)).connectionId;

function assertConnection(db: Database.Database, expected: unknown): void {
  if (
    !db.open ||
    databaseModule.getCurrentDatabase() !== db ||
    (expected !== undefined && (typeof expected !== "string" || expected !== connectionIdOf(db)))
  ) {
    throw new Error("资料库已切换，请刷新页面后重试");
  }
}

const sanitizeTitle = (raw: unknown, fallback: string): string => {
  const value =
    typeof raw === "string" ? raw.replace(/\s+/g, " ").trim().slice(0, MAX_TITLE_CHARS) : "";
  return value || fallback;
};

const safeFileBase = (title: string): string =>
  title
    .replace(/[\\/:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120) || "Web";

function buildPageMarkdown(
  db: Database.Database,
  url: string,
  title: string,
  suppliedMarkdown?: string
): string {
  const trimmed =
    typeof suppliedMarkdown === "string"
      ? suppliedMarkdown.trim().slice(0, MAX_PAGE_MARKDOWN_CHARS)
      : "";
  if (trimmed) {
    const hasHeading = /^#\s+/.test(trimmed);
    return hasHeading
      ? `${trimmed}\n\n---\n来源：${url}\n`
      : `# ${title}\n\n来源：${url}\n\n${trimmed}\n`;
  }
  const excerpts = ExcerptTable.listWebPage(db, url);
  const lines: string[] = [`# ${title}`, "", `来源：${url}`, ""];
  if (excerpts.length > 0) {
    lines.push(`## 网页标注（${excerpts.length}）`, "");
    for (const item of excerpts) {
      const quoteLines = item.quote
        .trim()
        .split(/\r?\n/)
        .map(line => `> ${line}`)
        .join("\n");
      lines.push(quoteLines);
      if (item.note.trim()) {
        lines.push("", item.note.trim());
      }
      lines.push("");
    }
  } else {
    lines.push("（从浏览器伴读库批量收录的网页链接）", "");
  }
  return lines.join("\n");
}

export function listNotebooks(): NotebookListResult {
  const db = currentDatabase();
  const connectionId = connectionIdOf(db);
  const rows = db
    .prepare(
      `SELECT vlp.id, vlp.title, vlp.update_time,
              (SELECT COUNT(*) FROM vibe_learning_resources vlr WHERE vlr.project_id = vlp.id) AS resource_count
         FROM vibe_learning_project vlp
        WHERE COALESCE(vlp.archived, 0) = 0
        ORDER BY COALESCE(vlp.last_open_time, 0) DESC, vlp.update_time DESC
        LIMIT 80`
    )
    .all() as SqliteRow[];
  const notebooks: ClipNotebookOption[] = rows.map(row => ({
    id: Number(row.id),
    title: String(row.title ?? ""),
    resourceCount: Number(row.resource_count ?? 0),
    updateTime: Number(row.update_time ?? 0),
  }));
  return { connectionId, notebooks };
}

export async function batchImportToNotebook(raw: unknown): Promise<NotebookBatchImportResult> {
  const params = (raw ?? {}) as Partial<NotebookBatchImportParams>;
  const db = currentDatabase();
  const dbName = basename(db.name);
  const connectionId = connectionIdOf(db);
  assertConnection(db, params.connectionId);

  if (!Array.isArray(params.pages) || params.pages.length === 0) {
    throw new Error("请先选择至少一个网页");
  }
  const pages: Array<{ url: string; title: string; markdown?: string }> = [];
  const seen = new Set<string>();
  for (const item of params.pages) {
    if (!item || typeof item !== "object") continue;
    const url = normalizeWebPageUrl((item as { url?: unknown }).url as string);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    let fallbackTitle = url;
    try {
      fallbackTitle = new URL(url).hostname || url;
    } catch {
      fallbackTitle = url;
    }
    const title = sanitizeTitle((item as { title?: unknown }).title, fallbackTitle);
    const markdown =
      typeof (item as { markdown?: unknown }).markdown === "string"
        ? (item as { markdown: string }).markdown
        : undefined;
    pages.push({ url, title, markdown });
    if (pages.length >= MAX_BATCH_PAGES) break;
  }
  if (pages.length === 0) {
    throw new Error("没有可导入的有效网页地址");
  }

  const newTitle =
    typeof params.newNotebookTitle === "string"
      ? params.newNotebookTitle.replace(/\s+/g, " ").trim().slice(0, MAX_TITLE_CHARS)
      : "";
  const targetId =
    typeof params.notebookId === "number" &&
    Number.isSafeInteger(params.notebookId) &&
    params.notebookId > 0
      ? params.notebookId
      : null;

  if (!targetId && !newTitle) {
    throw new Error("请选择目标 Notebook 或输入新建标题");
  }

  let existingNotebook = targetId ? VibeLearningProjectTable.getById(db, targetId) : null;
  if (targetId && (!existingNotebook || existingNotebook.archived)) {
    throw new Error("目标 Notebook 不存在或已归档");
  }

  const location = libraryRegistry.location(dbName);
  const preparedPages = pages.map(page => ({
    ...page,
    content: buildPageMarkdown(db, page.url, page.title, page.markdown),
    relativePath: `resources/clip-${randomUUID()}.md`,
  }));

  const committed = await libraryExecution.run(dbName, location.locationId, async () => {
    const writtenPaths: string[] = [];
    try {
      const resourceDir = join(location.root, "resources");
      await fs.mkdir(resourceDir, { recursive: true });
      for (const page of preparedPages) {
        const absPath = join(location.root, page.relativePath);
        writtenPaths.push(absPath);
        await fs.writeFile(absPath, page.content, "utf8");
      }

      assertConnection(db, connectionId);
      libraryRegistry.location(dbName, location.locationId);

      const createdResources: Array<{
        resourceId: number;
        originalPath: string;
        resourceName: string;
        markdownPath: string;
      }> = [];
      let notebookId = existingNotebook?.id ?? 0;
      let notebookTitle = existingNotebook?.title ?? "";
      let createdNotebook = false;

      db.transaction(() => {
        if (!existingNotebook) {
          const created = VibeLearningProjectTable.create(db, {
            title: newTitle,
            desc: [],
            archived: false,
            pinned: false,
          });
          notebookId = created.id;
          notebookTitle = created.title;
          createdNotebook = true;
          existingNotebook = created;
        }
        for (const page of preparedPages) {
          const absPath = join(location.root, page.relativePath);
          const originalPath = toLibraryResourceReference(absPath, location.root);
          const resourceName = `${safeFileBase(page.title)}.md`;
          const fileSize = Buffer.byteLength(page.content);
          const resource = ResourceTable.createResource(db, {
            projectId: notebookId,
            name: resourceName,
            originalPath,
            resourceType: "md",
            fileSize,
            sourceType: "remote",
            sourceMetaInfo: JSON.stringify({ url: page.url }),
          });
          ResourceTable.updateResource(db, {
            id: resource.id,
            name: resourceName,
            originalPath,
            markdownPath: page.relativePath,
            fileSize,
          });
          recordClipArchive(db, {
            url: page.url,
            pageTitle: page.title,
            target: "notebook",
            entityId: resource.id,
            containerId: notebookId,
            engine: "smart",
            translated: false,
          });
          createdResources.push({
            resourceId: resource.id,
            originalPath,
            resourceName,
            markdownPath: page.relativePath,
          });
        }
      })();

      return { notebookId, notebookTitle, createdNotebook, createdResources };
    } catch (error) {
      await Promise.all(writtenPaths.map(file => fs.unlink(file).catch(() => undefined)));
      throw error;
    }
  });

  for (const resource of committed.createdResources) {
    indexQueue.addTask({
      resourceId: resource.resourceId,
      projectId: committed.notebookId,
      mainDbName: dbName,
      connectionId,
      originalPath: resource.originalPath,
      resourceName: resource.resourceName,
      markdownPath: resource.markdownPath,
      type: "index_only",
      replaceRunning: true,
    });
  }

  databaseModule.notifyExternalWrite(WEB_EXCERPT_SYNCED_EVENT, dbName);
  databaseModule.notifyExternalWrite("vl-update-resource", dbName);
  if (committed.createdNotebook) {
    databaseModule.notifyExternalWrite("vibe-learning-project:create", dbName);
  }
  broadcastDatabaseChange("vibe-learning:updated", dbName, { projectId: committed.notebookId });

  if (params.openInTau !== false) {
    enqueueHandoff({ kind: "notebook", notebookId: committed.notebookId, connectionId });
  }

  return {
    notebookId: committed.notebookId,
    connectionId,
    title: committed.notebookTitle,
    importedCount: committed.createdResources.length,
    created: committed.createdNotebook,
  };
}
