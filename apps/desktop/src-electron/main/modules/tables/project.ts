import { fallbackCommandContext, type CommandContext } from "@tau/rpc";
import Database from "better-sqlite3";
import { asynchronousDatabaseCommand } from "../database-command";
import { getNextModuleEntityId } from "./module-entity-id";
import {
  Project,
  ProjectItem,
  ProjectTreeItem,
  ProjectItemMetadataPatch,
  ProjectOpenState,
  ProjectDocumentPosition,
  ProjectDocumentMoveTarget,
  ProjectDocumentMutation,
  ProjectDocumentMutationResult,
  CreateProject,
  UpdateProject,
  CreateProjectItem,
  UpdateProjectItem,
  EProjectItemType,
  CreateOnlineProjectMedia,
  OnlineProjectMediaResult,
  ProjectItemRemovalTarget,
  ProjectItemRemovalImpact,
} from "@/types/project";
import { projectItemPlacementKey } from "../../../../shared/project-item-removal";
import { executeBatchDeletion } from "../batch-deletion";
import { assertContentIsLocal } from "../collaboration-guard";
import AudioNoteTable from "./audio-note";
import VideoNoteTable from "./video-note";
import { isOnlineVideoType } from "@/types/online-video";
import { isOnlineAudioType } from "@/types/online-audio";
import Operation from "./operation";
import { Descendant } from "slate";
import { getContentLength } from "@/utils/helper";
import { getMarkdownText, mapContentSnapshots } from "../../services/content-conversion";
import { basename } from "node:path";
import type { SqliteRow } from "../../types/table";
import FTSTable from "./fts";
import VecDocumentTable from "./vec-document";
import ContentTable from "./content";
import { contentTitle } from "./content-ai-meta";
import { ContentIdentityTable } from "./content-identity";
import type { ContentEntityTarget } from "@tau/db-schema/content-identities";
import {
  prepareCanonicalContentTitle,
  projectContentTitle,
} from "../collaboration/content-sessions";
import CardTable from "./card";
import ArticleTable from "./article";
import WhiteboardContentTable from "./white-board-content";
import {
  collectProjectItemSubtreeIds,
  ProjectItemOwnership,
} from "../content-ownership/project-item-content";

import log from "electron-log";

type TreeMovePosition = "top" | "bottom" | "inside";

interface MoveProjectTreeItemParams {
  dragItem: {
    itemId: number;
    parentId: number;
    isRoot: boolean;
    parentChildren: number[];
  };
  dropTargetId: number;
  dropTargetParentId: number;
  dropTargetIsRoot: boolean;
  dragPosition: TreeMovePosition;
  childInsertIndex?: number;
  insertParentId?: number;
  insertParentIsRoot?: boolean;
  insertIndex?: number;
}

const uniqueNumbers = (values: number[]) => Array.from(new Set(values));

const getAdjustedInsertIndex = ({
  children,
  dragId,
  insertIndex,
}: {
  children: number[];
  dragId: number;
  insertIndex: number;
}) => {
  const previousIndex = children.findIndex(id => id === dragId);
  const adjustedIndex =
    previousIndex >= 0 && previousIndex < insertIndex ? insertIndex - 1 : insertIndex;
  return Math.max(0, Math.min(adjustedIndex, children.length));
};

const getProjectTargetParentId = ({
  dragPosition,
  dropTargetId,
  dropTargetParentId,
  dropTargetIsRoot,
  insertParentId,
  insertParentIsRoot,
}: {
  dragPosition: TreeMovePosition;
  dropTargetId: number;
  dropTargetParentId: number;
  dropTargetIsRoot: boolean;
  insertParentId?: number;
  insertParentIsRoot?: boolean;
}) => {
  if (typeof insertParentId === "number") {
    return insertParentIsRoot ? null : insertParentId;
  }
  if (dragPosition === "inside") return dropTargetId;
  return dropTargetIsRoot ? null : dropTargetParentId;
};

export default class ProjectTable {
  static getListenEvents() {
    return {
      "create-project": this.createProject.bind(this),
      "update-project": this.updateProject.bind(this),
      "delete-project": this.deleteProject.bind(this),
      "get-project": this.getProject.bind(this),
      "get-all-projects": this.getAllProjects.bind(this),
      "update-project-item": asynchronousDatabaseCommand(
        async (db: Database.Database, item: UpdateProjectItem, ctx: CommandContext) =>
          this.updateProjectItem(db, item, ctx)
      ),
      "delete-project-item": (db: Database.Database, id: number) => this.deleteProjectItem(db, id),
      "get-project-item": this.getProjectItem.bind(this),
      "project-item:reference": this.reference.bind(this),
      "project-item:children": this.getChildren.bind(this),
      "get-project-items-by-ids": this.getProjectItemsByIds.bind(this),
      "project:tree": this.getProjectTree.bind(this),
      "project:remove-impact": this.previewItemRemoval.bind(this),
      "project:remove-batch": asynchronousDatabaseCommand(
        async (
          db: Database.Database,
          projectId: number,
          targets: ProjectItemRemovalTarget[],
          revision: string,
          operationId: string,
          ctx: CommandContext
        ) => this.removeItemsBatch(db, projectId, targets, revision, operationId, ctx)
      ),
      "project-item:update-metadata": asynchronousDatabaseCommand(
        async (db: Database.Database, patch: ProjectItemMetadataPatch, ctx: CommandContext) =>
          this.updateProjectItemMetadata(db, patch, ctx)
      ),
      "get-project-item-by-ref": this.getProjectItemByRef.bind(this),
      "get-project-item-count-in-project": this.getProjectItemCountInProject.bind(this),
      "get-project-item-counts": this.getProjectItemCounts.bind(this),
      "project:record-open": this.recordOpen.bind(this),
      "project:open-states": this.getOpenStates.bind(this),
      "get-all-project-items-not-in-project": this.getAllProjectItemsNotInProject.bind(this),
      "is-project-item-not-in-any-project": this.isProjectItemNotInAnyProject.bind(this),
      "get-project-items-not-in-any-project": this.getProjectItemsNotInAnyProject.bind(this),
      "delete-project-items-not-in-any-project": this.deleteProjectItemsNotInAnyProject.bind(this),
      "get-all-project-items": this.getAllProjectItems.bind(this),
      "get-project-items-by-content-id": this.getProjectItemsByContentId.bind(this),
      "add-root-project-item": this.addRootProjectItem.bind(this),
      "project:add-online-media": this.addOnlineMedia.bind(this),
      "add-child-project-item": (
        db: Database.Database,
        parentId: number,
        item: CreateProjectItem,
        beforeId?: unknown
      ) =>
        this.addChildProjectItem(
          db,
          parentId,
          item,
          typeof beforeId === "number" ? beforeId : undefined
        ),
      "add-ref-root-project-item": this.addRefRootProjectItem.bind(this),
      "add-ref-child-project-item": this.addRefChildProjectItem.bind(this),
      "remove-root-project-item": (
        db: Database.Database,
        projectId: number,
        itemId: number,
        notDelete?: unknown
      ) => this.removeRootProjectItem(db, projectId, itemId, notDelete === true),
      "remove-child-project-item": (
        db: Database.Database,
        projectId: number,
        parentId: number,
        itemId: number,
        notDelete?: unknown
      ) => this.removeChildProjectItem(db, projectId, parentId, itemId, notDelete === true),
      "project:mutate-document": this.mutateDocument.bind(this),
      "move-project-tree-item": this.moveProjectTreeItem.bind(this),
      "get-project-items-by-dates": this.getProjectItemsByDates.bind(this),
      "get-project-items-by-date-range": this.getProjectItemsByDateRange.bind(this),
      "get-project-items-content-by-ids": asynchronousDatabaseCommand(
        this.getProjectItemsContentByIds.bind(this)
      ),
    };
  }

  static parseProject(project: SqliteRow): Project {
    return {
      id: project.id as number,
      createTime: project.create_time as number,
      updateTime: project.update_time as number,
      title: project.title as string,
      desc: JSON.parse((project.desc as string) || "[]"),
      children: JSON.parse((project.children as string) || "[]"),
      archived: Boolean(project.archived),
      pinned: Boolean(project.pinned),
    };
  }

  static parseProjectTreeItem(item: SqliteRow): ProjectTreeItem {
    return {
      id: item.id as number,
      createTime: item.create_time as number,
      updateTime: item.update_time as number,
      title: item.title as string,
      children: JSON.parse((item.children as string) || "[]"),
      parents: JSON.parse((item.parents as string) || "[]"),
      projects: JSON.parse((item.projects as string) || "[]"),
      refType: (item.ref_type as string) || "",
      refId: (item.ref_id as number) || 0,
      projectItemType: ((item.project_item_type as string) || "document") as EProjectItemType,
      contentId: item.content_id as number,
      whiteboardContentId: (item.white_board_content_id as number) || 0,
      tags: JSON.parse((item.tags as string) || "[]"),
    };
  }

  static parseProjectItem(item: SqliteRow): ProjectItem {
    let content: Descendant[] = [];
    let count = 0;

    if (item.content) {
      try {
        content = JSON.parse(item.content as string);
        count = (item.count as number) || 0;
      } catch (error) {
        console.error("Error parsing content:", error);
      }
    }

    // 使用项目条目和内容表中最大的更新时间
    const updateTime = item.content_update_time
      ? Math.max(item.update_time as number, item.content_update_time as number)
      : (item.update_time as number);

    return {
      ...this.parseProjectTreeItem(item),
      updateTime,
      metadataUpdateTime: item.update_time as number,
      contentUpdateTime: (item.content_update_time as number) || 0,
      content,
      count,
    };
  }

  static createProject(db: Database.Database, project: CreateProject): Project {
    const tx = db.transaction((createProjectPayload: CreateProject) => {
      const now = Date.now();
      const projectId = getNextModuleEntityId(db);
      const stmt = db.prepare(`
        INSERT INTO project
        (id, create_time, update_time, title, desc, children, archived, pinned)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      stmt.run(
        projectId,
        now,
        now,
        createProjectPayload.title,
        JSON.stringify(createProjectPayload.desc || []),
        JSON.stringify(createProjectPayload.children || []),
        Number(createProjectPayload.archived || false),
        Number(createProjectPayload.pinned || false)
      );

      Operation.insertOperation(db, "project", "insert", projectId, now);
      return projectId;
    });

    const projectId = tx(project);
    return this.getProject(db, projectId);
  }

  static updateProject(db: Database.Database, project: UpdateProject): Project {
    const stmt = db.prepare(`
      UPDATE project SET
        update_time = ?,
        title = ?,
        desc = ?,
        children = ?,
        archived = ?,
        pinned = ?
      WHERE id = ?
    `);
    const now = Date.now();
    stmt.run(
      now,
      project.title,
      JSON.stringify(project.desc || []),
      JSON.stringify(project.children || []),
      Number(project.archived || false),
      Number(project.pinned || false),
      project.id
    );

    Operation.insertOperation(db, "project", "update", project.id, now);

    return this.getProject(db, project.id);
  }

  static deleteProject(db: Database.Database, id: number): number {
    return db.transaction(() => {
      if (!db.prepare("SELECT 1 FROM project WHERE id = ?").get(id)) return 0;
      const members = this.getProjectItemsByProjectId(db, id);
      const affected = new Map(members.map(item => [item.id, item]));
      const deleted = new Set<number>();
      for (const item of members) {
        if (item.projects.some(projectId => projectId !== id)) continue;
        if (!this.deleteProjectItem(db, item.id)) continue;
        deleted.add(item.id);
        for (const neighborId of [...item.parents, ...item.children]) {
          if (affected.has(neighborId)) continue;
          const neighbor = this.getProjectItem(db, neighborId);
          if (neighbor) affected.set(neighbor.id, neighbor);
        }
      }
      for (const item of affected.values()) {
        if (deleted.has(item.id)) continue;
        const projects = item.projects.filter(projectId => projectId !== id);
        const parents = item.parents.filter(parentId => !deleted.has(parentId));
        const children = item.children.filter(childId => !deleted.has(childId));
        if (
          projects.length === item.projects.length &&
          parents.length === item.parents.length &&
          children.length === item.children.length
        ) {
          continue;
        }
        this.updateProjectItemDirectory(db, { ...item, projects, parents, children });
      }

      Operation.insertOperation(db, "project", "delete", id, Date.now());
      return db.prepare("DELETE FROM project WHERE id = ?").run(id).changes;
    })();
  }

  static getProject(db: Database.Database, id: number): Project {
    const project = this.getProjectOrNull(db, id);
    if (!project) throw new Error(`项目 ${id} 不存在`);
    return project;
  }

  static getProjectOrNull(db: Database.Database, id: number): Project | null {
    const stmt = db.prepare("SELECT * FROM project WHERE id = ?");
    const project = stmt.get(id) as SqliteRow | undefined;
    return project ? this.parseProject(project) : null;
  }

  static getAllProjects(db: Database.Database): Project[] {
    const stmt = db.prepare("SELECT * FROM project ORDER BY create_time DESC");
    const projects = stmt.all() as SqliteRow[];
    return projects.map(p => this.parseProject(p));
  }

  static updateProjectItem(
    db: Database.Database,
    item: UpdateProjectItem,
    ctx: CommandContext = fallbackCommandContext
  ): ProjectItem | null {
    const { saved, publishTitle } = db.transaction(() =>
      this.writeProjectItemMetadata(db, item, ctx, item.title)
    )();
    publishTitle?.();
    return saved;
  }

  static updateProjectItemMetadata(
    db: Database.Database,
    patch: ProjectItemMetadataPatch,
    ctx: CommandContext = fallbackCommandContext
  ): ProjectItem | null {
    if (patch.title === undefined && patch.tags === undefined)
      return this.getProjectItem(db, patch.id);
    const { saved, publishTitle } = db.transaction(() => {
      const id = ContentIdentityTable.requireTarget(db, "project-item", patch.id);
      const row = db.prepare("SELECT * FROM project_item WHERE id=?").get(id) as
        | SqliteRow
        | undefined;
      if (!row) return { saved: null };
      const current = this.parseProjectTreeItem(row);
      return this.writeProjectItemMetadata(
        db,
        {
          ...current,
          ...(patch.title === undefined ? {} : { title: patch.title }),
          tags: patch.tags,
          id,
        },
        ctx,
        patch.title
      );
    })();
    publishTitle?.();
    return saved;
  }

  static writeProjectItemMetadata(
    db: Database.Database,
    item: UpdateProjectItem,
    ctx: CommandContext,
    requestedTitle: string | undefined
  ): { saved: ProjectItem | null; publishTitle?: () => void } {
    const title = prepareCanonicalContentTitle(db, item.contentId, requestedTitle);

    const stmt = db.prepare(`
      UPDATE project_item SET
        update_time = @now,
        title = @title,
        children = @children,
        parents = @parents,
        projects = @projects,
        ref_type = @refType,
        ref_id = @refId,
        project_item_type = @itemType,
        tags = COALESCE(@tags, tags)
      WHERE id = @id AND (
        title IS NOT @title OR children IS NOT @children OR parents IS NOT @parents
        OR projects IS NOT @projects OR ref_type IS NOT @refType OR ref_id IS NOT @refId
        OR project_item_type IS NOT @itemType OR tags IS NOT COALESCE(@tags, tags)
      )
    `);
    const now = Date.now();
    const changed = stmt.run({
      now,
      title: title.title ?? item.title,
      children: JSON.stringify(item.children ?? []),
      parents: JSON.stringify(item.parents ?? []),
      projects: JSON.stringify(item.projects ?? []),
      refType: item.refType,
      refId: item.refId,
      itemType: item.projectItemType,
      tags: item.tags === undefined ? null : JSON.stringify(item.tags),
      id: item.id,
    }).changes;

    if (changed) {
      Operation.insertOperation(db, "project-item", "update", item.id, now);
    }
    const related =
      requestedTitle !== undefined && item.contentId > 0
        ? projectContentTitle(db, item.contentId, title.title ?? item.title)
        : [];
    return {
      saved: this.getProjectItem(db, item.id),
      publishTitle: () => {
        title.publish?.();
        if (changed) this.broadcastProjectItemUpdated(db, item, ctx);
        for (const entry of related)
          ctx.broadcastAll(entry.channel, {
            databaseName: basename(db.name),
            [entry.field]: entry.id,
          });
      },
    };
  }

  static updateProjectItemDirectory(
    db: Database.Database,
    item: ProjectItem,
    ctx: CommandContext = fallbackCommandContext
  ): ProjectItem | null {
    const now = Date.now();
    db.prepare(
      "UPDATE project_item SET update_time = ?, children = ?, parents = ?, projects = ? WHERE id = ?"
    ).run(
      now,
      JSON.stringify(item.children),
      JSON.stringify(item.parents),
      JSON.stringify(item.projects),
      item.id
    );
    Operation.insertOperation(db, "project-item", "update", item.id, now);
    this.broadcastProjectItemUpdated(db, item, ctx);
    return this.getProjectItem(db, item.id);
  }

  private static broadcastProjectItemUpdated(
    db: Database.Database,
    item: UpdateProjectItem,
    ctx: CommandContext
  ): void {
    ctx.broadcastOthers("project-item:updated", {
      databaseName: basename(db.name),
      projectItemId: item.id,
    });

    if (item.refType === "card" && item.refId) {
      ctx.broadcastOthers("card:updated", { databaseName: basename(db.name), cardId: item.refId });
    }

    if (item.refType === "article" && item.refId) {
      ctx.broadcastOthers("article:updated", {
        databaseName: basename(db.name),
        articleId: item.refId,
      });
    }
  }

  /** deferContent：正文只延迟释放（插件删除，宽限期内可恢复） */
  static deleteProjectItem(
    db: Database.Database,
    id: number,
    options: { deferContent?: boolean } = {}
  ): boolean {
    return this.itemOwnership(db).deleteItem(id, options.deferContent ? "deferred" : "immediate");
  }

  /** 删除库内媒体的项目入口，子文档提升到原挂载位置，保留其正文与其他挂载。 */
  static removeMediaNoteItem(
    db: Database.Database,
    id: number,
    ctx: CommandContext = fallbackCommandContext
  ): void {
    db.transaction(() => {
      const item = this.getProjectItem(db, id);
      if (!item) return;
      const children = item.children.filter(
        child => child !== id && this.getProjectItem(db, child)
      );
      const replace = (ids: number[]) => [
        ...new Set(ids.flatMap(child => (child === id ? children : [child]))),
      ];
      const parentIds: number[] = [];
      for (const project of this.getAllProjects(db)) {
        if (!project.children.includes(id)) continue;
        this.updateProject(db, { ...project, children: replace(project.children) });
      }
      for (const parent of this.getAllProjectItems(db)) {
        if (parent.id === id || !parent.children.includes(id)) continue;
        parentIds.push(parent.id);
        this.updateProjectItemDirectory(db, { ...parent, children: replace(parent.children) }, ctx);
      }
      for (const childId of children) {
        const child = this.getProjectItem(db, childId);
        if (!child) continue;
        this.updateProjectItemDirectory(
          db,
          {
            ...child,
            parents: [...new Set([...child.parents.filter(parent => parent !== id), ...parentIds])],
          },
          ctx
        );
      }
      this.deleteProjectItem(db, id);
    })();
  }

  private static removeProjectItemRow(db: Database.Database, id: number): boolean {
    const deleted = db.prepare("DELETE FROM project_item WHERE id = ?").run(id).changes > 0;
    if (deleted) ContentIdentityTable.retire(db, "project-item", id);
    return deleted;
  }

  private static cleanupDeletedItem(db: Database.Database, item: ProjectItem): void {
    // 音视频已独立为一级库，项目内删除只解绑 project_item 引用，不级联删除底层音视频与笔记
    if (item.projectItemType === EProjectItemType.Whiteboard && item.whiteboardContentId) {
      WhiteboardContentTable.deleteWhiteboard(db, item.whiteboardContentId);
    }
    FTSTable.removeIndexByIdAndType(db, item.id, "project-item");
    VecDocumentTable.removeIndexByIdAndType(db, item.id, "project-item");
    Operation.insertOperation(db, "project-item", "delete", item.id, Date.now());
  }

  static reference(db: Database.Database, id: number) {
    return ContentIdentityTable.reference(db, "project-item", id);
  }

  static getChildren(db: Database.Database, target: ContentEntityTarget) {
    return db.transaction(() => {
      const parent = this.getProjectItem(db, target);
      if (!parent) return [];
      return parent.children.flatMap(id => {
        const item = this.getProjectItem(db, id);
        return item ? [{ item, reference: this.reference(db, id) }] : [];
      });
    })();
  }

  static getProjectItem(db: Database.Database, target: ContentEntityTarget): ProjectItem | null {
    const id = ContentIdentityTable.requireTarget(db, "project-item", target);
    const stmt = db.prepare(`
      SELECT pi.*, c.content, c.count, c.update_time as content_update_time
      FROM project_item pi
      LEFT JOIN content_snapshots c ON pi.content_id = c.id
      WHERE pi.id = ?
    `);
    const item = stmt.get(id) as SqliteRow | undefined;
    if (!item) {
      return null;
    }
    return this.parseProjectItem(item);
  }

  static getProjectItemsByProjectId(db: Database.Database, projectId: number): ProjectItem[] {
    const stmt = db.prepare(`
      SELECT pi.*, c.content, c.count, c.update_time as content_update_time
      FROM project_item pi
      LEFT JOIN content_snapshots c ON pi.content_id = c.id
      WHERE 1=1 AND EXISTS (
        SELECT 1 FROM json_each(pi.projects)
        WHERE value = ?
      )
    `);
    const items = stmt.all(projectId) as SqliteRow[];
    return items.map(item => this.parseProjectItem(item));
  }

  static getProjectItemsByIds(db: Database.Database, ids: number[]): ProjectItem[] {
    const placeholders = ids.map(() => "?").join(",");
    const stmt = db.prepare(
      `SELECT pi.*, c.content, c.count, c.update_time as content_update_time
       FROM project_item pi
       LEFT JOIN content_snapshots c ON pi.content_id = c.id
       WHERE pi.id IN (${placeholders})`
    );
    const items = stmt.all(ids) as SqliteRow[];
    return items.map(item => this.parseProjectItem(item));
  }

  static getProjectTree(db: Database.Database, projectId: number): ProjectTreeItem[] {
    const rows = db
      .prepare(`
      WITH RECURSIVE reachable(id) AS (
        SELECT value FROM json_each((SELECT children FROM project WHERE id = ?))
        UNION
        SELECT child.value FROM reachable r
        JOIN project_item parent ON parent.id = r.id
        JOIN json_each(parent.children) child
      )
      SELECT pi.* FROM project_item pi JOIN reachable r ON pi.id = r.id
    `)
      .all(projectId) as SqliteRow[];
    return rows.map(item => this.parseProjectTreeItem(item));
  }

  static getProjectItemByRef(db: Database.Database, refType: string, refId: number): ProjectItem[] {
    const stmt = db.prepare(`
      SELECT pi.*, c.content, c.count, c.update_time as content_update_time
      FROM project_item pi
      LEFT JOIN content_snapshots c ON pi.content_id = c.id
      WHERE pi.ref_type = ? AND pi.ref_id = ?
    `);
    const items = stmt.all(refType, refId) as SqliteRow[];
    return items.map(item => this.parseProjectItem(item));
  }

  static getProjectItemCountInProject(db: Database.Database, projectId: number): number {
    const stmt = db.prepare(`
      SELECT COUNT(*) FROM project_item
      WHERE EXISTS (
        SELECT 1 FROM json_each(projects)
        WHERE value = ?
      )
    `);
    const result = stmt.get(projectId) as { "COUNT(*)": number };
    return result["COUNT(*)"];
  }

  /** 全部项目的条目计数（含文档树深层节点——projects 数组逐层登记）：一条聚合供列表页消费 */
  static getProjectItemCounts(db: Database.Database): Record<number, number> {
    const stmt = db.prepare(`
      SELECT je.value AS projectId, COUNT(*) AS count
      FROM project_item pi, json_each(pi.projects) je
      GROUP BY je.value
    `);
    const rows = stmt.all() as { projectId: number; count: number }[];
    return Object.fromEntries(rows.map(row => [row.projectId, row.count]));
  }

  // 打开记录不是内容修改：不动 update_time（列表「最近更新」口径），也不记 operation。
  // itemId 缺省（从列表进入、未定位文档）时保留上次停留的文档
  static recordOpen(db: Database.Database, projectId: number, itemId?: number | null): void {
    db.prepare(
      "UPDATE project SET last_open_time = ?, last_open_item_id = COALESCE(?, last_open_item_id) WHERE id = ?"
    ).run(Date.now(), itemId ?? null, projectId);
  }

  /** 打开过的项目：projectId → 打开时间 + 上次停留的文档（文档已删除或移出项目时为 null） */
  static getOpenStates(db: Database.Database): Record<number, ProjectOpenState> {
    const rows = db
      .prepare(
        `SELECT p.id AS projectId, p.last_open_time AS openedAt, pi.id AS itemId, pi.title AS itemTitle
         FROM project p
         LEFT JOIN project_item pi ON pi.id = p.last_open_item_id
           AND EXISTS (SELECT 1 FROM json_each(pi.projects) je WHERE je.value = p.id)
         WHERE p.last_open_time IS NOT NULL`
      )
      .all() as Array<{
      projectId: number;
      openedAt: number;
      itemId: number | null;
      itemTitle: string | null;
    }>;
    return Object.fromEntries(rows.map(({ projectId, ...state }) => [projectId, state]));
  }

  static getAllProjectItemsNotInProject(db: Database.Database, projectId: number): ProjectItem[] {
    const stmt = db.prepare(`
      SELECT pi.*, c.content, c.count, c.update_time as content_update_time
      FROM project_item pi
      LEFT JOIN content_snapshots c ON pi.content_id = c.id
      WHERE json_array_length(pi.projects) = 0
      OR NOT EXISTS (
        SELECT 1 FROM json_each(pi.projects)
        WHERE value = ?
      )
    `);
    const items = stmt.all(projectId) as SqliteRow[];
    return items.map(item => this.parseProjectItem(item));
  }

  static getProjectItemsNotInAnyProject(db: Database.Database): ProjectItem[] {
    const stmt = db.prepare(`
      SELECT pi.*, c.content, c.count, c.update_time as content_update_time
      FROM project_item pi
      LEFT JOIN content_snapshots c ON pi.content_id = c.id
      WHERE pi.projects = '[]'
    `);
    const items = stmt.all() as SqliteRow[];
    log.info(`获取不在任何项目中的条目: count=${items.length}`);
    return items.map(item => this.parseProjectItem(item));
  }

  static isProjectItemNotInAnyProject(db: Database.Database, id: number): boolean {
    const stmt = db.prepare("SELECT projects FROM project_item WHERE id = ?");
    const result = stmt.get(id) as { projects: string };
    return result.projects === "[]";
  }

  static deleteProjectItemsNotInAnyProject(db: Database.Database): number {
    const toDeleteItems = this.getProjectItemsNotInAnyProject(db);
    for (const deleteItem of toDeleteItems) {
      this.deleteProjectItem(db, deleteItem.id);
    }
    log.info(`删除不在任何项目中的条目: ${toDeleteItems.map(item => item.id)}`);
    return toDeleteItems.length;
  }

  static async deleteProjectItemByRef(
    db: Database.Database,
    refType: string,
    refId: number
  ): Promise<void> {
    // 获取refType为refType，refId为refId的project_item信息
    const itemInfo = this.getProjectItemByRef(db, refType, refId);
    if (itemInfo && itemInfo.length > 0) {
      for (const item of itemInfo) {
        this.deleteProjectItem(db, item.id);
      }
    }
  }

  static resetProjectItemRef(db: Database.Database, refType: string, refId: number) {
    const stmt = db.prepare(`
      UPDATE project_item
      SET ref_type = '', ref_id = 0 
      WHERE ref_type = ? AND ref_id = ?
    `);
    stmt.run(refType, refId);
  }

  static getAllProjectItems(db: Database.Database): ProjectItem[] {
    const stmt = db.prepare(`
      SELECT pi.*, c.content, c.count, c.update_time as content_update_time
      FROM project_item pi
      LEFT JOIN content_snapshots c ON pi.content_id = c.id
    `);
    const items = stmt.all() as SqliteRow[];
    return items.map(item => this.parseProjectItem(item));
  }

  static getProjectItemsByContentId(db: Database.Database, contentId: number): ProjectItem[] {
    const stmt = db.prepare(`
      SELECT pi.*, c.content, c.count, c.update_time as content_update_time
      FROM project_item pi
      LEFT JOIN content_snapshots c ON pi.content_id = c.id
      WHERE pi.content_id = ?
      ORDER BY pi.update_time DESC, pi.id DESC
    `);
    const items = stmt.all(contentId) as SqliteRow[];
    return items.map(item => this.parseProjectItem(item));
  }

  static addRootProjectItem(
    db: Database.Database,
    projectId: number,
    projectItem: CreateProjectItem
  ): [Project, ProjectItem | null] {
    return this.itemOwnership(db).addRoot(projectId, projectItem);
  }

  static addOnlineMedia(
    db: Database.Database,
    input: CreateOnlineProjectMedia
  ): OnlineProjectMediaResult {
    if (!Array.isArray(input.items) || !input.items.length || input.items.length > 500)
      throw new Error("请选择有效的音视频条目");
    if (input.kind !== "video" && input.kind !== "audio") throw new Error("媒体类型无效");
    return db.transaction(() => {
      this.getProject(db, input.projectId);
      if (
        input.parentId &&
        !this.getProjectItem(db, input.parentId)?.projects.includes(input.projectId)
      )
        throw new Error("添加位置已不在当前项目中");
      const mount = (item: CreateProjectItem, parentId = input.parentId) => {
        const result = parentId
          ? this.addChildProjectItem(db, parentId, item)
          : this.addRootProjectItem(db, input.projectId, item);
        const created = result?.[1];
        if (!created) throw new Error("添加音视频条目失败");
        return created;
      };
      const base = { children: [], count: 0, whiteboardContentId: 0 };
      const group =
        input.group && input.items.length > 1
          ? mount({
              ...base,
              ...input.group,
              refType: "",
              refId: 0,
              projectItemType: EProjectItemType.Document,
            })
          : null;
      const items = input.items.map(item => {
        const online = input.kind === "video" ? isOnlineVideoType : isOnlineAudioType;
        if (!online(item.metaInfo?.type)) throw new Error("在线媒体来源无效");
        const refId =
          input.kind === "video"
            ? VideoNoteTable.createEmptyVideoNote(db, { ...item.metaInfo }).id
            : AudioNoteTable.create(db, item.metaInfo).id;
        return mount(
          {
            ...base,
            title: item.title,
            content: [],
            refId,
            refType: input.kind === "video" ? "video-note" : "audio-note",
            projectItemType:
              input.kind === "video" ? EProjectItemType.VideoNote : EProjectItemType.AudioNote,
          },
          group?.id ?? input.parentId
        );
      });
      return {
        project: this.getProject(db, input.projectId),
        parent: input.parentId ? this.getProjectItem(db, input.parentId) : null,
        group: group ? this.getProjectItem(db, group.id) : null,
        items,
      };
    })();
  }

  static addChildProjectItem(
    db: Database.Database,
    parentProjectItemId: number,
    projectItem: CreateProjectItem,
    beforeId?: number
  ): [ProjectItem | null, ProjectItem | null] | null {
    return this.itemOwnership(db).addChild(parentProjectItemId, projectItem, beforeId);
  }

  static addRefRootProjectItem(
    db: Database.Database,
    projectId: number,
    projectItemId: number
  ): [Project, ProjectItem | null] | null {
    return this.itemOwnership(db).mountRoot(projectId, projectItemId);
  }

  static addRefChildProjectItem(
    db: Database.Database,
    parentProjectItemId: number,
    projectItemId: number
  ): [ProjectItem | null, ProjectItem | null] | null {
    return this.itemOwnership(db).mountChild(parentProjectItemId, projectItemId);
  }

  static removeRootProjectItem(
    db: Database.Database,
    projectId: number,
    projectItemId: number,
    notDelete?: boolean
  ): [Project, ProjectItem | null] | null {
    const startedAt = Date.now();
    const context = {
      databaseName: basename(db.name),
      projectId,
      parentId: 0,
      itemId: projectItemId,
    };
    log.info("[project-item-delete] database.start", context);
    try {
      const result = this.itemOwnership(db).removeRoot(projectId, projectItemId, notDelete);
      if (!result) log.warn("[project-item-delete] database.noop", context);
      else
        log.info("[project-item-delete] database.done", {
          ...context,
          elapsedMs: Date.now() - startedAt,
        });
      return result;
    } catch (error) {
      log.error(
        "[project-item-delete] database.failed",
        { ...context, elapsedMs: Date.now() - startedAt },
        error
      );
      throw error;
    }
  }

  static removeChildProjectItem(
    db: Database.Database,
    projectId: number,
    parentProjectItemId: number,
    projectItemId: number,
    notDelete?: boolean
  ): [ProjectItem | null, ProjectItem | null] | null {
    const startedAt = Date.now();
    const context = {
      databaseName: basename(db.name),
      projectId,
      parentId: parentProjectItemId,
      itemId: projectItemId,
    };
    log.info("[project-item-delete] database.start", context);
    try {
      const result = this.itemOwnership(db).removeChild(
        projectId,
        parentProjectItemId,
        projectItemId,
        notDelete
      );
      if (!result) log.warn("[project-item-delete] database.noop", context);
      else
        log.info("[project-item-delete] database.done", {
          ...context,
          elapsedMs: Date.now() - startedAt,
        });
      return result;
    } catch (error) {
      log.error(
        "[project-item-delete] database.failed",
        { ...context, elapsedMs: Date.now() - startedAt },
        error
      );
      throw error;
    }
  }

  static previewItemRemoval(
    db: Database.Database,
    projectId: number,
    targets: ProjectItemRemovalTarget[]
  ): ProjectItemRemovalImpact {
    if (!Array.isArray(targets) || targets.length === 0 || targets.length > 50_000)
      throw new Error("移除范围无效");
    return this.itemOwnership(db, id => {
      const row = db.prepare("SELECT * FROM project_item WHERE id=?").get(id) as
        | SqliteRow
        | undefined;
      return row ? { ...this.parseProjectTreeItem(row), content: [], count: 0 } : null;
    }).previewRemoval(projectId, targets);
  }

  static removeItemsBatch(
    db: Database.Database,
    projectId: number,
    targets: ProjectItemRemovalTarget[],
    revision: string,
    operationId: string,
    ctx: CommandContext = fallbackCommandContext
  ) {
    const startedAt = Date.now();
    const context = {
      databaseName: basename(db.name),
      projectId,
      operationId,
      count: Array.isArray(targets) ? targets.length : 0,
    };
    let stage = "check-impact";
    log.info("[project-item-delete] batch.database.start", context);
    try {
      const impact = this.previewItemRemoval(db, projectId, targets);
      if (impact.revision !== revision) throw new Error("项目目录已变化，请关闭后重新检查删除影响");
      for (const item of impact.removedItems)
        if (item.contentId) assertContentIsLocal(db, item.contentId);
      stage = "remove-items";
      const result = executeBatchDeletion(
        impact.targets,
        operationId,
        ctx,
        target => ({
          id: projectItemPlacementKey(target),
          title: this.getProjectItem(db, target.itemId)?.title ?? String(target.itemId),
        }),
        target => {
          const removed =
            target.parentId === 0
              ? this.removeRootProjectItem(db, projectId, target.itemId)
              : this.removeChildProjectItem(db, projectId, target.parentId, target.itemId);
          if (!removed) throw new Error("项目条目已变化");
        }
      );
      stage = "read-result";
      const response = {
        ...result,
        project: this.getProject(db, projectId),
        remainingItemIds: this.getProjectTree(db, projectId).map(item => item.id),
      };
      log.info("[project-item-delete] batch.database.done", {
        ...context,
        succeededCount: result.succeededCount,
        failedCount: result.failed.length,
        failedIds: result.failed.slice(0, 20).map(item => item.id),
        elapsedMs: Date.now() - startedAt,
      });
      return response;
    } catch (error) {
      log.error(
        "[project-item-delete] batch.database.failed",
        { ...context, stage, elapsedMs: Date.now() - startedAt },
        error
      );
      throw error;
    }
  }

  private static itemOwnership(
    db: Database.Database,
    readItem: (id: number) => ProjectItem | null = id => this.getProjectItem(db, id)
  ): ProjectItemOwnership {
    return new ProjectItemOwnership({
      transaction: apply => db.transaction(apply)(),
      readProject: id => this.getProject(db, id),
      readProjectOrNull: id => this.getProjectOrNull(db, id),
      readItem,
      writeProject: project => this.updateProject(db, project),
      writeDirectoryItem: item => this.updateProjectItemDirectory(db, item),
      insertItem: (item, contentId, placement) =>
        this.insertProjectItem(db, item, contentId, placement),
      removeItemRow: id => this.removeProjectItemRow(db, id),
      cleanupDeletedItem: item => this.cleanupDeletedItem(db, item),
      recordMount: id => Operation.insertOperation(db, "project-item", "insert", id, Date.now()),
      findReferencedContent: (type, id) => {
        if (type === "content") return ContentTable.getContentById(db, id)?.id;
        if (type === "card") return CardTable.getCardById(db, id)?.contentId;
        return ArticleTable.getArticleById(db, id)?.contentId;
      },
      createContent: item =>
        ContentTable.createContent(db, {
          content: item.content,
          contracts: item.contracts,
          count: item.count ?? getContentLength(item.content),
        }),
      addReference: id => ContentTable.incrementRefCount(db, id),
      releaseReference: (id, mode) => {
        if (mode === "deferred") ContentTable.releaseDeferred(db, id);
        else ContentTable.deleteContent(db, id);
      },
    });
  }

  private static insertProjectItem(
    db: Database.Database,
    projectItem: CreateProjectItem,
    contentId: number,
    placement: { parents: number[]; projects: number[] }
  ): number {
    if (
      projectItem.refType === "white-board" &&
      projectItem.whiteboardContentId &&
      projectItem.projectItemType === EProjectItemType.Whiteboard
    ) {
      WhiteboardContentTable.incrementRefCount(db, projectItem.whiteboardContentId);
    }
    const now = Date.now();
    const stmt = db.prepare(`
      INSERT INTO project_item
      (create_time, update_time, title, content_id, children, parents, projects, ref_type, ref_id, white_board_content_id, project_item_type, tags)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const result = stmt.run(
      now,
      now,
      projectItem.title,
      contentId,
      JSON.stringify(projectItem.children || []),
      JSON.stringify(placement.parents),
      JSON.stringify(placement.projects),
      projectItem.refType,
      projectItem.refId || 0,
      projectItem.whiteboardContentId || 0,
      projectItem.projectItemType || EProjectItemType.Document,
      JSON.stringify(projectItem.tags ?? [])
    );
    const id = Number(result.lastInsertRowid);
    Operation.insertOperation(db, "project-item", "insert", id, now);
    return id;
  }

  private static childrenAt(
    db: Database.Database,
    { projectId, parentId }: ProjectDocumentPosition
  ) {
    const project = this.getProject(db, projectId);
    if (parentId === 0) return project.children;
    const parent = this.getProjectItem(db, parentId);
    if (!parent?.projects.includes(projectId)) throw new Error("父文档不在指定项目中");
    return parent.children;
  }

  private static appendDocumentAt(
    db: Database.Database,
    position: ProjectDocumentPosition,
    item: Extract<ProjectDocumentMutation, { action: "create" }>["item"],
    reference?: { type: "card" | "article"; id: number; contentId: number }
  ): ProjectItem {
    const { title, tags, content, contracts, count } = item;
    const input: CreateProjectItem = {
      title,
      tags,
      content,
      contracts,
      count,
      children: [],
      refType: reference?.type ?? "",
      refId: reference?.id ?? 0,
      contentId: reference?.contentId,
      projectItemType: EProjectItemType.Document,
      whiteboardContentId: 0,
    };
    const result =
      position.parentId === 0
        ? this.addRootProjectItem(db, position.projectId, input)
        : this.addChildProjectItem(db, position.parentId, input);
    const created = result?.[1];
    if (!created) throw new Error("新建项目文档失败");
    return created;
  }

  private static linkToProject(
    db: Database.Database,
    { sourceType, sourceId, position }: Extract<ProjectDocumentMutation, { action: "link" }>,
    children: number[]
  ): ProjectDocumentMutationResult {
    const { projectId, parentId } = position;
    if (sourceType === "document") {
      const item = this.getProjectItem(db, sourceId);
      if (!item || item.projectItemType !== EProjectItemType.Document)
        throw new Error("来源项目文档不存在");
      const index = children.indexOf(sourceId);
      const result = {
        ...position,
        documentId: sourceId,
        contentId: item.contentId,
        stillMounted: true,
      };
      if (index >= 0) return { ...result, index, changed: false };
      if (
        parentId === sourceId ||
        (parentId !== 0 && this.isProjectItemDescendant(db, sourceId, parentId))
      )
        throw new Error("不能将文档关联到自身或子文档下");
      const mounted =
        parentId === 0
          ? this.addRefRootProjectItem(db, projectId, sourceId)
          : this.addRefChildProjectItem(db, parentId, sourceId);
      if (!mounted) throw new Error("关联项目文档失败");
      return { ...result, index: children.length, changed: true };
    }

    if (sourceType !== "card" && sourceType !== "article") throw new Error("无效的关联来源");
    const source = db
      .prepare(
        sourceType === "card"
          ? "SELECT c.id AS contentId, '' AS title FROM cards e JOIN contents c ON c.id=e.content_id WHERE e.id=?"
          : "SELECT c.id AS contentId, e.title FROM articles e JOIN contents c ON c.id=e.content_id WHERE e.id=? AND e.is_delete=0"
      )
      .get(sourceId) as { contentId: number; title: string } | undefined;
    if (!source)
      throw new Error(sourceType === "card" ? "来源卡片或正文不存在" : "来源文章或正文不存在");
    const { contentId } = source;
    const existing = db
      .prepare(`
      SELECT i.id AS documentId, edge.key AS position FROM json_each(?) edge
      JOIN project_item i ON i.id=edge.value
      WHERE i.ref_type=? AND i.ref_id=? AND i.content_id=?
      ORDER BY edge.key LIMIT 1
    `)
      .get(JSON.stringify(children), sourceType, sourceId, contentId) as
      | { documentId: number; position: number }
      | undefined;
    if (existing)
      return {
        ...position,
        documentId: existing.documentId,
        index: existing.position,
        contentId,
        stillMounted: true,
        changed: false,
      };

    const title =
      source.title ||
      contentTitle(db, contentId, 30) ||
      (sourceType === "card" ? "未命名卡片" : "未命名文章");
    const item = this.appendDocumentAt(
      db,
      position,
      { title, content: [], count: 0 },
      { type: sourceType, id: sourceId, contentId }
    );
    return {
      ...position,
      documentId: item.id,
      index: children.length,
      contentId,
      stillMounted: true,
      changed: true,
    };
  }

  private static resolveDocumentMoveTarget(
    db: Database.Database,
    documentId: number,
    target: ProjectDocumentMoveTarget
  ): { position: ProjectDocumentPosition; index: number } {
    const { projectId, placement } = target;
    if (target.documentId === documentId) throw new Error("不能相对于文档自身移动");
    if (placement === "inside") {
      if (target.parentId !== undefined)
        throw new Error("inside 不接受 targetParentId，请直接指定要移入的 targetDocumentId");
      const position = { projectId, parentId: target.documentId };
      return {
        position,
        index: this.childrenAt(db, position).filter(id => id !== documentId).length,
      };
    }
    if (placement !== "before" && placement !== "after")
      throw new Error("placement 必须是 before、after 或 inside");
    if (target.documentId === 0) throw new Error("项目根目录只支持 inside");
    const project = this.getProject(db, projectId);
    const anchor = this.getProjectItem(db, target.documentId);
    if (!anchor) throw new Error("目标文档不存在，请重新读取目录");
    let parentId = target.parentId;
    if (parentId === undefined) {
      const parents = anchor.parents.filter(id => {
        const parent = this.getProjectItem(db, id);
        return parent?.projects.includes(projectId) && parent.children.includes(anchor.id);
      });
      if (project.children.includes(anchor.id)) parents.push(0);
      if (parents.length === 0) throw new Error("目标文档不在指定项目中，请重新读取目录");
      if (parents.length > 1)
        throw new Error("目标文档在该项目有多处挂载，请用 targetParentId 指定目标挂载的父文档");
      parentId = parents[0];
    }
    const position = { projectId, parentId };
    const children = this.childrenAt(db, position).filter(id => id !== documentId);
    const anchorIndex = children.indexOf(anchor.id);
    if (anchorIndex < 0) throw new Error("目标文档已不在指定父目录，请重新读取目录");
    return { position, index: anchorIndex + (placement === "after" ? 1 : 0) };
  }

  static mutateDocument(
    db: Database.Database,
    request: ProjectDocumentMutation
  ): ProjectDocumentMutationResult {
    return db.transaction(() => {
      const position = request.position;
      const source = this.childrenAt(db, position);
      if (request.action === "link") return this.linkToProject(db, request, source);
      if (request.action === "create") {
        const item = this.appendDocumentAt(db, position, request.item);
        return {
          ...position,
          documentId: item.id,
          contentId: item.contentId,
          index: source.length,
          stillMounted: true,
        };
      }

      const { documentId } = request;
      const sourceIndex = source.indexOf(documentId);
      const item = this.getProjectItem(db, documentId);
      if (sourceIndex < 0 || !item) throw new Error("文档已不在指定位置，请重新读取目录");
      const contentId = item.contentId ?? 0;
      if (request.action === "remove") {
        if (item.projectItemType !== EProjectItemType.Document)
          throw new Error("指定条目不是项目文档");
        if (position.parentId === 0) this.removeRootProjectItem(db, position.projectId, documentId);
        else this.removeChildProjectItem(db, position.projectId, position.parentId, documentId);
        return {
          ...position,
          documentId,
          contentId,
          index: sourceIndex,
          stillMounted: !!this.getProjectItem(db, documentId),
        };
      }

      if (item.title !== request.documentTitle)
        throw new Error("源文档 ID 与标题不匹配，请重新核对要移动的文档及其当前标题");
      const { position: target, index } = this.resolveDocumentMoveTarget(
        db,
        documentId,
        request.target
      );
      const children = this.childrenAt(db, target);
      // 共享父文档在不同项目下展示的是同一份子列表。
      const same =
        position.parentId === target.parentId &&
        (target.parentId !== 0 || position.projectId === target.projectId);
      if (!same && children.includes(documentId)) throw new Error("目标位置已挂载此文档");
      if (!same || index !== sourceIndex) {
        const moved = this.moveBetweenProjects(db, position.projectId, target.projectId, {
          dragItem: {
            itemId: documentId,
            parentId: position.parentId,
            isRoot: position.parentId === 0,
            parentChildren: source,
          },
          dropTargetId: 0,
          dropTargetParentId: 0,
          dropTargetIsRoot: target.parentId === 0,
          dragPosition: "inside",
          insertParentId: target.parentId,
          insertParentIsRoot: target.parentId === 0,
          insertIndex: same && sourceIndex < index ? index + 1 : index,
        });
        if (!moved) throw new Error("不能移动到该位置，请核对目标是否为自己或后代");
      }
      return { ...target, documentId, contentId, index, stillMounted: true };
    })();
  }

  private static isProjectItemDescendant(
    db: Database.Database,
    ancestorId: number,
    maybeDescendantId: number
  ) {
    return collectProjectItemSubtreeIds(ancestorId, id => this.getProjectItem(db, id))
      .slice(1)
      .includes(maybeDescendantId);
  }

  private static getProjectMoveParentChildren(
    db: Database.Database,
    projectId: number,
    parentId: number | null
  ) {
    if (parentId === null) {
      return this.getProject(db, projectId).children;
    }
    return this.getProjectItem(db, parentId)?.children;
  }

  private static canMoveProjectTreeItem(
    db: Database.Database,
    projectId: number,
    targetProjectId: number,
    params: MoveProjectTreeItemParams
  ) {
    const { dragItem, dropTargetId, dragPosition } = params;
    const { itemId: dragId, parentId: dragParentId, isRoot: dragIsRoot } = dragItem;

    if (dragId === dropTargetId) return false;

    const dragProjectItem = this.getProjectItem(db, dragId);
    if (!dragProjectItem) return false;

    const sourceChildren = this.getProjectMoveParentChildren(
      db,
      projectId,
      dragIsRoot ? null : dragParentId
    );
    if (!sourceChildren?.includes(dragId)) return false;

    const targetParentId = getProjectTargetParentId(params);
    if (targetParentId === dragId) return false;
    if (
      typeof targetParentId === "number" &&
      this.isProjectItemDescendant(db, dragId, targetParentId)
    ) {
      return false;
    }
    if (
      targetParentId === null &&
      dragPosition !== "inside" &&
      this.isProjectItemDescendant(db, dragId, dropTargetId)
    ) {
      return false;
    }

    const targetChildren = this.getProjectMoveParentChildren(db, targetProjectId, targetParentId);
    if (!targetChildren) return false;

    const sameDirectory =
      targetParentId === (dragIsRoot ? null : dragParentId) &&
      (targetParentId !== null || projectId === targetProjectId);
    if (!sameDirectory && targetChildren.includes(dragId)) {
      return false;
    }

    if (
      dragPosition !== "inside" &&
      typeof params.insertParentId !== "number" &&
      !targetChildren.includes(dropTargetId)
    ) {
      return false;
    }

    return true;
  }

  private static updateProjectSubtreeMembership(
    db: Database.Database,
    rootProjectItemId: number,
    sourceProjects: number[],
    targetProjects: number[]
  ) {
    this.itemOwnership(db).updateSubtreeMembership(
      rootProjectItemId,
      sourceProjects,
      targetProjects
    );
  }

  static moveProjectTreeItem(
    db: Database.Database,
    projectId: number,
    params: MoveProjectTreeItemParams
  ) {
    return this.moveBetweenProjects(db, projectId, projectId, params);
  }

  private static moveBetweenProjects(
    db: Database.Database,
    projectId: number,
    targetProjectId: number,
    params: MoveProjectTreeItemParams
  ) {
    const {
      dragItem,
      dropTargetId,
      dropTargetParentId,
      dropTargetIsRoot,
      dragPosition,
      childInsertIndex,
      insertParentId,
      insertParentIsRoot,
      insertIndex,
    } = params;
    const { itemId: dragId, parentId: dragParentId, isRoot: dragIsRoot } = dragItem;
    const dragProjectItem = this.getProjectItem(db, dragId);
    if (!dragProjectItem) return null;
    if (!this.canMoveProjectTreeItem(db, projectId, targetProjectId, params)) return null;

    const tx = db.transaction(() => {
      const sourceProjectIds = dragIsRoot
        ? [projectId]
        : this.getProjectItem(db, dragParentId)?.projects || [];
      const targetProjectIds =
        typeof insertParentId === "number"
          ? insertParentIsRoot
            ? [targetProjectId]
            : this.getProjectItem(db, insertParentId)?.projects || []
          : dragPosition === "inside"
            ? this.getProjectItem(db, dropTargetId)?.projects || []
            : dropTargetIsRoot
              ? [targetProjectId]
              : this.getProjectItem(db, dropTargetParentId)?.projects || [];
      if (targetProjectIds.length === 0) return null;

      if (dragIsRoot) {
        const project = this.getProject(db, projectId);
        if (!project.children.includes(dragId)) return null;
        project.children = project.children.filter(id => id !== dragId);
        this.updateProject(db, project);
      } else {
        const sourceParent = this.getProjectItem(db, dragParentId);
        if (!sourceParent?.children.includes(dragId)) return null;
        sourceParent.children = sourceParent.children.filter(id => id !== dragId);
        this.updateProjectItemDirectory(db, sourceParent);
      }

      const nextDragProjectItem = this.getProjectItem(db, dragId);
      if (!nextDragProjectItem) return null;
      nextDragProjectItem.parents = nextDragProjectItem.parents.filter(
        parentId => dragIsRoot || parentId !== dragParentId
      );

      if (typeof insertParentId === "number" && typeof insertIndex === "number") {
        if (insertParentIsRoot) {
          const project = this.getProject(db, targetProjectId);
          const sourceChildren =
            dragIsRoot && projectId === targetProjectId
              ? dragItem.parentChildren
              : project.children;
          project.children = project.children.filter(id => id !== dragId);
          project.children.splice(
            getAdjustedInsertIndex({
              children: sourceChildren,
              dragId,
              insertIndex,
            }),
            0,
            dragId
          );
          this.updateProject(db, project);
        } else {
          const targetParent = this.getProjectItem(db, insertParentId);
          if (!targetParent) {
            throw new Error("Project tree move target parent no longer exists");
          }
          const sourceChildren =
            dragParentId === insertParentId ? dragItem.parentChildren : targetParent.children;
          targetParent.children = targetParent.children.filter(id => id !== dragId);
          targetParent.children.splice(
            getAdjustedInsertIndex({
              children: sourceChildren,
              dragId,
              insertIndex,
            }),
            0,
            dragId
          );
          this.updateProjectItemDirectory(db, targetParent);
          if (!nextDragProjectItem.parents.includes(insertParentId)) {
            nextDragProjectItem.parents.push(insertParentId);
          }
        }
      } else if (dragPosition === "inside") {
        const targetItem = this.getProjectItem(db, dropTargetId);
        if (!targetItem) {
          throw new Error("Project tree move target no longer exists");
        }
        const sourceChildren =
          dragParentId === dropTargetId ? dragItem.parentChildren : targetItem.children;
        targetItem.children = targetItem.children.filter(id => id !== dragId);
        if (typeof childInsertIndex === "number") {
          targetItem.children.splice(
            getAdjustedInsertIndex({
              children: sourceChildren,
              dragId,
              insertIndex: childInsertIndex,
            }),
            0,
            dragId
          );
        } else {
          targetItem.children.push(dragId);
        }
        this.updateProjectItemDirectory(db, targetItem);
        if (!nextDragProjectItem.parents.includes(dropTargetId)) {
          nextDragProjectItem.parents.push(dropTargetId);
        }
      } else if (dropTargetIsRoot) {
        const project = this.getProject(db, targetProjectId);
        project.children = project.children.filter(id => id !== dragId);
        const targetIndex = project.children.findIndex(id => id === dropTargetId);
        if (targetIndex === -1) {
          throw new Error("Project tree move target no longer exists");
        }
        project.children.splice(dragPosition === "top" ? targetIndex : targetIndex + 1, 0, dragId);
        this.updateProject(db, project);
      } else {
        const targetParent = this.getProjectItem(db, dropTargetParentId);
        if (!targetParent?.children.includes(dropTargetId)) {
          throw new Error("Project tree move target parent no longer contains target");
        }
        targetParent.children = targetParent.children.filter(id => id !== dragId);
        const targetIndex = targetParent.children.findIndex(id => id === dropTargetId);
        if (targetIndex === -1) {
          throw new Error("Project tree move target no longer exists");
        }
        targetParent.children.splice(
          dragPosition === "top" ? targetIndex : targetIndex + 1,
          0,
          dragId
        );
        this.updateProjectItemDirectory(db, targetParent);
        if (!nextDragProjectItem.parents.includes(dropTargetParentId)) {
          nextDragProjectItem.parents.push(dropTargetParentId);
        }
      }

      this.updateProjectItemDirectory(db, nextDragProjectItem);
      this.updateProjectSubtreeMembership(db, dragId, sourceProjectIds, targetProjectIds);

      return {
        movedItemId: dragId,
        refreshItemIds: uniqueNumbers([
          dragId,
          dragParentId,
          dropTargetId,
          dropTargetParentId,
          insertParentId ?? 0,
        ]).filter(id => id > 0),
      };
    });

    return tx();
  }

  // 批量日期查询项目条目
  static getProjectItemsByDates(
    db: Database.Database,
    dates: string[]
  ): Record<string, ProjectItem[]> {
    if (dates.length === 0) return {};

    const placeholders = dates.map(() => "?").join(",");
    const stmt = db.prepare(`
      SELECT pi.*, ct.content, ct.count
      FROM project_item pi
      LEFT JOIN content_snapshots ct ON pi.content_id = ct.id
      WHERE date(pi.update_time/1000, 'unixepoch') IN (${placeholders})
      ORDER BY pi.update_time DESC
    `);

    const items = (stmt.all(...dates) as SqliteRow[]).map(item => this.parseProjectItem(item));
    const result: Record<string, ProjectItem[]> = {};

    items.forEach(item => {
      const date = new Date(item.updateTime).toISOString().split("T")[0];
      if (!result[date]) {
        result[date] = [];
      }
      result[date].push(item);
    });

    return result;
  }

  // 日期范围查询项目条目
  static getProjectItemsByDateRange(
    db: Database.Database,
    startDate: string,
    endDate: string
  ): Record<string, ProjectItem[]> {
    const startTimestamp = new Date(startDate).getTime();
    const endTimestamp = new Date(endDate + " 23:59:59").getTime();

    const stmt = db.prepare(`
      SELECT pi.*, ct.content, ct.count
      FROM project_item pi
      LEFT JOIN content_snapshots ct ON pi.content_id = ct.id
      WHERE pi.update_time >= ? AND pi.update_time <= ?
      ORDER BY pi.update_time DESC
    `);

    const items = (stmt.all(startTimestamp, endTimestamp) as SqliteRow[]).map(item =>
      this.parseProjectItem(item)
    );
    const result: Record<string, ProjectItem[]> = {};

    items.forEach(item => {
      const date = new Date(item.updateTime).toISOString().split("T")[0];
      if (!result[date]) {
        result[date] = [];
      }
      result[date].push(item);
    });

    return result;
  }

  // 获取项目条目内容（转换为 Markdown）
  static async getProjectItemsContentByIds(
    db: Database.Database,
    ids: number[],
    maxLength?: number
  ): Promise<
    Array<{
      id: number;
      markdown: string;
      truncated: boolean;
      originalLength: number;
      metadata: Record<string, unknown>;
    }>
  > {
    if (ids.length === 0) return [];

    const items = this.getProjectItemsByIds(db, ids);

    return mapContentSnapshots(items, async item => {
      const snapshot = ContentTable.getContentById(db, item.contentId);
      const markdown = snapshot ? await getMarkdownText(snapshot.content, snapshot.contracts) : "";
      const originalLength = markdown.length;

      let finalMarkdown = markdown;
      let truncated = false;

      if (maxLength && markdown.length > maxLength) {
        let truncatedMd = markdown.substring(0, maxLength);
        const breakPoints = ["\n\n", "\n", "。", "！", "？", ".", "!", "?"];
        let bestBreak = -1;

        for (const bp of breakPoints) {
          const idx = truncatedMd.lastIndexOf(bp);
          if (idx > maxLength * 0.8) {
            bestBreak = idx + bp.length;
            break;
          }
        }

        if (bestBreak > 0) {
          truncatedMd = truncatedMd.substring(0, bestBreak);
        }

        finalMarkdown = truncatedMd + "\n\n[内容已截断...]";
        truncated = true;
      }

      return {
        id: item.id,
        markdown: finalMarkdown,
        truncated,
        originalLength,
        metadata: {
          title: item.title,
          projects: item.projects,
          createTime: item.createTime,
          updateTime: item.updateTime,
          wordCount: item.count || 0,
        },
      };
    });
  }
}
