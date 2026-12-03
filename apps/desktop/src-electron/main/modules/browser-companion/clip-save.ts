import { fallbackCommandContext } from "@tau/rpc";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { join } from "node:path";
import type { IContent } from "@/types";
import { EProjectItemType } from "@/types/project";
import { assertContentNodes } from "@tau/plugins/content-input";
import { toLibraryResourceReference } from "@tau/shared/resource-path";
import { libraryRegistry } from "../../services/library-storage/host";
import { contentExecutor } from "../../services/content-execution";
import ContentTable from "../tables/content";
import { replaceContent } from "../tables/content-replacement";
import ArticleTable from "../tables/article";
import CardTable from "../tables/card";
import ProjectTable from "../tables/project";
import WebLinkTable from "../tables/web-link";
import WebNoteTable from "../tables/web-note";
import WebClipTable from "../tables/web-clip";
import EntityLineageTable from "../tables/entity-lineage";
import { WEB_EXCERPT_SYNCED_EVENT } from "../tables/excerpt";
import ResourceTable from "../tables/vibe-learning-resource";
import indexQueue from "../vibe-learning-index-queue";
import databaseModule from "../database";
import { assertClipTarget, taskDatabase, type ClipTask } from "./clip";
import { recordClipArchive, listArchivesForUrls } from "./clip-archives";

const requiredId = (id: number | undefined): number => {
  if (!id) throw new Error("剪藏目标编号无效");
  return id;
};

const prepare = async (nodes: unknown) => {
  assertContentNodes(nodes);
  if (JSON.stringify(nodes).length > 8 * 1024 * 1024) throw new Error("剪藏正文过大");
  return (await contentExecutor.execute({
    operation: "prepare-content",
    input: { nodes: nodes as never },
  })) as Pick<IContent, "content" | "contracts">;
};

const existingContentId = (task: ClipTask): number | undefined => {
  const db = taskDatabase(task),
    p = task.params;
  if (p.target === "project") {
    const id = task.projectItemId ?? p.updateEntityId;
    if (!id) return undefined;
    const clip = EntityLineageTable.findDst(
      db,
      { kind: "project-item", id },
      "clipped_from",
      "web-clip"
    )[0];
    return clip ? WebClipTable.getById(db, Number(clip.id))?.contentId : undefined;
  }
  if (!p.updateEntityId || p.target === "notebook") return undefined;
  return p.target === "article"
    ? ArticleTable.getArticleById(db, p.updateEntityId).contentId
    : CardTable.getCardById(db, p.updateEntityId)?.contentId;
};

/** 校验和笔记准备先于创建；项目网页立即可见，解析产物稍后独立提交。 */
export async function prepareClipTask(task: ClipTask, noteNodes: unknown, noteTitle?: string) {
  if (task.prepared) return { projectItemId: task.projectItemId };
  const note =
    task.params.target === "project" && Array.isArray(noteNodes) && noteNodes.length
      ? await prepare(noteNodes)
      : undefined;
  const db = taskDatabase(task);
  assertClipTarget(db, task.params);
  if (task.event?.type === "error") throw new Error("剪藏任务已结束");
  db.transaction(() => {
    const p = task.params;
    if (p.target === "project") {
      let id = p.updateEntityId;
      if (!id) {
        const link = WebLinkTable.create(db, {
          title: p.title || p.url,
          url: p.url,
          sourceType: "remote",
        });
        const item = {
          title: p.title || p.url,
          content: [],
          children: [],
          refType: "web-link",
          refId: link.id,
          projectItemType: EProjectItemType.WebView,
          count: 0,
          whiteboardContentId: 0,
        };
        const created = p.parentProjectItemId
          ? ProjectTable.addChildProjectItem(db, p.parentProjectItemId, item)?.[1]
          : ProjectTable.addRootProjectItem(db, requiredId(p.projectId), item)[1];
        if (!created) throw new Error("创建项目网页失败");
        id = created.id;
      }
      task.projectItemId = id;
      if (note) {
        const contentId = ContentTable.createContent(db, note);
        WebNoteTable.create(db, {
          projectItemId: id,
          contentId,
          title: noteTitle?.trim().slice(0, 512) || task.params.title,
        });
      }
    }
    if (task.params.target === "notebook" && task.params.updateEntityId)
      task.originalResourcePath = ResourceTable.getResourceById(
        db,
        task.params.updateEntityId
      )?.originalPath;
    task.contentId = existingContentId(task);
    if (task.contentId) {
      const current = ContentTable.getContentById(db, task.contentId);
      if (!current) throw new Error("归档正文已删除");
      task.revision = current.revision ?? `u:${current.updateTime}`;
    }
    task.prepared = true;
  })();
  databaseModule.notifyExternalWrite("add-root-project-item", task.context.databaseName);
  return { projectItemId: task.projectItemId };
}

export async function saveClipTask(task: ClipTask, nodes: unknown, markdown: unknown) {
  if (!task.prepared || task.committing) throw new Error("剪藏任务提交状态无效");
  task.committing = true;
  try {
    const document = await prepare(nodes);
    const db = taskDatabase(task),
      p = task.params;
    const check = () => {
      taskDatabase(task);
      libraryRegistry.location(task.context.databaseName, task.context.locationId);
      if (task.event?.type === "error") throw new Error("剪藏任务已结束");
      assertClipTarget(db, {
        ...p,
        updateEntityId: p.target === "project" ? task.projectItemId : p.updateEntityId,
      });
      if (task.contentId !== existingContentId(task))
        throw new Error("归档正文归属已变化，请刷新后重试");
      if (
        p.target === "notebook" &&
        p.updateEntityId &&
        ResourceTable.getResourceById(db, p.updateEntityId)?.originalPath !==
          task.originalResourcePath
      )
        throw new Error("资料已更新，请刷新后重试");
    };
    check();
    if (task.contentId) {
      const current = ContentTable.getContentById(db, task.contentId);
      if (!current) throw new Error("归档正文已删除");
      await replaceContent(
        db,
        task.contentId,
        { ...document, expectedRevision: task.revision },
        fallbackCommandContext,
        { check }
      );
      check();
    }
    let entityId = p.updateEntityId;
    if (p.target === "notebook") {
      if (typeof markdown !== "string" || !markdown.trim() || markdown.length > 8 * 1024 * 1024)
        throw new Error("Notebook 正文无效");
      const relativePath = `resources/clip-${randomUUID()}.md`;
      const filename = join(task.context.directory, relativePath);
      await fs.mkdir(join(task.context.directory, "resources"), { recursive: true });
      await fs.writeFile(filename, markdown, "utf8");
      try {
        check();
        db.transaction(() => {
          const originalPath = toLibraryResourceReference(filename, task.context.directory);
          if (!entityId)
            entityId = ResourceTable.createResource(db, {
              projectId: requiredId(p.notebookId),
              name: `${p.title || "Web"}.md`,
              originalPath,
              resourceType: "md",
              fileSize: Buffer.byteLength(markdown),
              sourceType: "remote",
              sourceMetaInfo: JSON.stringify({ url: p.url }),
            }).id;
          ResourceTable.updateResource(db, {
            id: entityId,
            name: `${p.title || "Web"}.md`,
            originalPath,
            markdownPath: relativePath,
            fileSize: Buffer.byteLength(markdown),
          });
          recordClipArchive(db, {
            url: p.url,
            pageTitle: p.title,
            target: p.target,
            entityId,
            containerId: p.notebookId,
            engine: p.engine,
            translated: p.translateToChinese,
          });
        })();
      } catch (error) {
        await fs.unlink(filename).catch(() => undefined);
        throw error;
      }
      const queued = indexQueue.addTask({
        resourceId: requiredId(entityId),
        projectId: requiredId(p.notebookId),
        mainDbName: task.context.databaseName,
        connectionId: task.context.connectionId,
        originalPath: toLibraryResourceReference(filename, task.context.directory),
        resourceName: `${p.title || "Web"}.md`,
        markdownPath: relativePath,
        type: "index_only",
        replaceRunning: true,
      });
      if (!queued.accepted) throw new Error("资料已保存，索引未能入队，请在 Notebook 中重试索引");
    } else {
      db.transaction(() => {
        check();
        if (p.target === "article") {
          if (!entityId)
            entityId = ArticleTable.createArticle(db, {
              ...document,
              title: p.title,
              tags: p.tags ?? [],
              links: [],
              author: "",
              bannerBg: "",
              isTop: false,
              isDelete: false,
              count: 0,
            }).id;
          else
            ArticleTable.writeArticleMetadata(
              db,
              {
                ...ArticleTable.getArticleById(db, entityId),
                title: p.title,
                tags: p.tags ?? ArticleTable.getArticleById(db, entityId).tags,
              },
              fallbackCommandContext,
              p.title
            );
        } else if (p.target === "card") {
          if (!entityId)
            entityId = CardTable.createCard(db, {
              ...document,
              tags: p.tags ?? [],
              isTop: false,
              count: 0,
            }).id;
          else {
            const card = CardTable.getCardById(db, entityId);
            if (!card) throw new Error("卡片已删除");
            CardTable.updateCard(db, { ...card, tags: p.tags ?? card.tags });
          }
        } else {
          entityId = task.projectItemId;
          if (!entityId) throw new Error("项目网页已删除");
          ProjectTable.updateProjectItemMetadata(db, { id: entityId, title: p.title });
          const clipRef = EntityLineageTable.findDst(
            db,
            { kind: "project-item", id: entityId },
            "clipped_from",
            "web-clip"
          )[0];
          const existingClip = clipRef ? WebClipTable.getById(db, Number(clipRef.id)) : null;
          if (existingClip) task.webClipId = existingClip.id;
          if (existingClip)
            WebClipTable.update(db, { id: existingClip.id, title: p.title, url: p.url });
          if (!task.contentId) {
            const contentId = ContentTable.createContent(db, document);
            const clip = WebClipTable.create(db, { contentId, url: p.url, title: p.title });
            task.contentId = contentId;
            task.webClipId = clip.id;
            EntityLineageTable.record(db, {
              src: { kind: "project-item", id: entityId },
              dst: { kind: "web-clip", id: clip.id },
              relation: "clipped_from",
            });
          }
        }
        recordClipArchive(db, {
          url: p.url,
          pageTitle: p.title,
          target: p.target,
          entityId: requiredId(entityId),
          containerId: p.target === "project" ? p.projectId : undefined,
          engine: p.engine,
          translated: p.translateToChinese,
        });
      })();
    }
    databaseModule.notifyExternalWrite(WEB_EXCERPT_SYNCED_EVENT, task.context.databaseName);
    databaseModule.notifyExternalWrite(
      p.target === "article"
        ? "create-article"
        : p.target === "card"
          ? "create-card"
          : p.target === "project"
            ? "web-clip:create"
            : "vl-update-resource",
      task.context.databaseName
    );
    const archive = listArchivesForUrls(db, [p.url])
      .get(p.url)
      ?.find(
        item =>
          item.target === p.target &&
          item.entityId === entityId &&
          (p.target !== "project" || item.containerId === p.projectId)
      );
    if (!archive) throw new Error("归档目标已删除");
    return archive;
  } finally {
    task.committing = false;
  }
}
