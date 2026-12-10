import {
  EProjectItemType,
  type CreateProjectItem,
  type Project,
  type ProjectItem,
  type ProjectItemRemovalTarget,
  type ProjectItemRemovalImpact,
  type ProjectRemovalItem,
} from "@/types/project";
import { createHash } from "node:crypto";
import { projectItemPlacementKey } from "../../../../shared/project-item-removal";

type ProjectItemContentReference = "content" | "card" | "article";
type ReleaseMode = "immediate" | "deferred";
type ItemPlacement = { parents: number[]; projects: number[] };
type ReadItem = (id: number) => ProjectItem | null;

interface ProjectItemStore {
  transaction<T>(apply: () => T): T;
  readProject(id: number): Project;
  readProjectOrNull(id: number): Project | null;
  readItem: ReadItem;
  writeProject(project: Project): void;
  writeDirectoryItem(item: ProjectItem): ProjectItem | null;
  insertItem(item: CreateProjectItem, contentId: number, placement: ItemPlacement): number;
  removeItemRow(id: number): boolean;
  cleanupDeletedItem(item: ProjectItem): void;
  recordMount(id: number): void;
  findReferencedContent(type: ProjectItemContentReference, id: number): number | undefined;
  createContent(item: CreateProjectItem): number;
  addReference(contentId: number): void;
  releaseReference(contentId: number, mode: ReleaseMode): void;
}

export function collectProjectItemSubtreeIds(rootId: number, readItem: ReadItem): number[] {
  const ids: number[] = [];
  const visited = new Set<number>();
  const pending = [rootId];
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    if (visited.has(id)) continue;
    visited.add(id);
    const item = readItem(id);
    if (!item) continue;
    ids.push(id);
    for (let i = item.children.length - 1; i >= 0; i--) pending.push(item.children[i]);
  }
  return ids;
}

export class ProjectItemOwnership {
  constructor(private readonly store: ProjectItemStore) {}

  /** 在影子目录上执行相同的所有权释放，只读取真实存储，不写正文或发通知。 */
  previewRemoval(
    projectId: number,
    requested: readonly ProjectItemRemovalTarget[]
  ): ProjectItemRemovalImpact {
    const originalItems = new Map<number, ProjectItem | null>();
    const originalProjects = new Map<number, Project | null>();
    const items = new Map<number, ProjectItem | null>();
    const projects = new Map<number, Project | null>();
    const readItem = (id: number): ProjectItem | null => {
      if (!originalItems.has(id)) originalItems.set(id, this.store.readItem(id));
      if (!items.has(id)) items.set(id, structuredClone(originalItems.get(id) ?? null));
      return items.get(id) ?? null;
    };
    const readProjectOrNull = (id: number): Project | null => {
      if (!originalProjects.has(id)) originalProjects.set(id, this.store.readProjectOrNull(id));
      if (!projects.has(id)) projects.set(id, structuredClone(originalProjects.get(id) ?? null));
      return projects.get(id) ?? null;
    };
    const readProject = (id: number): Project => {
      readProjectOrNull(id);
      const project = projects.get(id);
      if (!project) throw new Error("项目已不存在");
      return project;
    };
    const affected = new Set<number>();
    const affectedProjects = new Set<number>([projectId]);
    const unique = [
      ...new Map(requested.map(target => [projectItemPlacementKey(target), target])).values(),
    ];
    const project = readProject(projectId);
    for (const target of unique) {
      if (
        !Number.isSafeInteger(target.itemId) ||
        target.itemId <= 0 ||
        !Number.isSafeInteger(target.parentId) ||
        target.parentId < 0
      )
        throw new Error("移除位置无效");
      const item = readItem(target.itemId);
      const parent = target.parentId === 0 ? null : readItem(target.parentId);
      if (
        !item ||
        !item.projects.includes(projectId) ||
        (target.parentId === 0
          ? !project.children.includes(item.id)
          : !parent?.projects.includes(projectId) || !parent.children.includes(item.id))
      ) {
        throw new Error("项目目录已变化，请重新选择");
      }
      for (const id of collectProjectItemSubtreeIds(item.id, readItem)) affected.add(id);
      for (const id of parent?.projects ?? [projectId]) affectedProjects.add(id);
    }
    const shadow = new ProjectItemOwnership({
      ...this.store,
      transaction: apply => apply(),
      readItem,
      readProject,
      readProjectOrNull,
      writeProject: next => {
        projects.set(next.id, structuredClone(next));
      },
      writeDirectoryItem: next => {
        items.set(next.id, structuredClone(next));
        return next;
      },
      removeItemRow: id => {
        const exists = readItem(id) !== null;
        items.set(id, null);
        return exists;
      },
      cleanupDeletedItem: () => undefined,
      releaseReference: () => undefined,
    });
    const targets: ProjectItemRemovalTarget[] = [];
    for (const target of unique) {
      const item = readItem(target.itemId);
      const children =
        target.parentId === 0
          ? readProject(projectId).children
          : readItem(target.parentId)?.children;
      if (!item || !children?.includes(item.id)) continue;
      targets.push(target);
      if (target.parentId === 0) shadow.removeRoot(projectId, target.itemId);
      else shadow.removeChild(projectId, target.parentId, target.itemId);
    }
    const summary = (item: ProjectItem): ProjectRemovalItem => ({
      id: item.id,
      title: item.title,
      contentId: item.contentId,
      projectItemType: item.projectItemType,
      refType: item.refType,
      refId: item.refId,
      projects: item.projects,
    });
    const removedItems: ProjectRemovalItem[] = [];
    const retainedItems: ProjectRemovalItem[] = [];
    for (const id of affected) {
      const original = originalItems.get(id);
      if (!original) continue;
      (readItem(id) ? retainedItems : removedItems).push(summary(original));
    }
    const revision = createHash("sha256")
      .update(
        JSON.stringify({
          targets: unique,
          projects: [...originalProjects]
            .sort(([a], [b]) => a - b)
            .map(([id, p]) => [id, p?.children ?? null]),
          items: [...originalItems]
            .sort(([a], [b]) => a - b)
            .map(([id, item]) =>
              item
                ? [
                    id,
                    item.createTime,
                    item.contentId,
                    item.projectItemType,
                    item.whiteboardContentId,
                    item.children,
                    item.parents,
                    item.projects,
                    item.refType,
                    item.refId,
                  ]
                : [id, null]
            ),
        })
      )
      .digest("hex");
    return {
      targets,
      revision,
      removedItems,
      retainedItems,
      affectedProjectIds: [...affectedProjects],
    };
  }

  addRoot(projectId: number, input: CreateProjectItem): [Project, ProjectItem | null] {
    return this.store.transaction(() => {
      const contentId = this.acquireContent(input);
      const itemId = this.store.insertItem(this.normalizePersistedRef(input), contentId, {
        parents: [],
        projects: [projectId],
      });
      const project = this.store.readProject(projectId);
      project.children.push(itemId);
      this.store.writeProject(project);
      return [project, this.store.readItem(itemId)];
    });
  }

  addChild(
    parentId: number,
    input: CreateProjectItem,
    beforeId?: number
  ): [ProjectItem | null, ProjectItem | null] | null {
    return this.store.transaction(() => {
      const parent = this.store.readItem(parentId);
      if (!parent) return null;
      const index =
        beforeId === undefined ? parent.children.length : parent.children.indexOf(beforeId);
      if (index < 0) throw new Error("子项插入位置已变化");
      const contentId = this.acquireContent(input);
      const itemId = this.store.insertItem(this.normalizePersistedRef(input), contentId, {
        parents: [parentId],
        projects: parent.projects,
      });
      parent.children.splice(index, 0, itemId);
      const updatedParent = this.store.writeDirectoryItem(parent);
      if (!updatedParent) throw new Error("父项目条目已变化");
      return [updatedParent, this.store.readItem(itemId)];
    });
  }

  mountRoot(projectId: number, itemId: number): [Project, ProjectItem] | null {
    return this.store.transaction(() => {
      const project = this.store.readProject(projectId);
      const item = this.store.readItem(itemId);
      if (!item) return null;
      project.children.push(itemId);
      this.store.writeProject(project);
      item.projects = [...new Set([...item.projects, projectId])];
      this.store.writeDirectoryItem(item);
      this.updateSubtreeMembership(itemId, [], [projectId]);
      this.store.recordMount(itemId);
      return [project, item];
    });
  }

  mountChild(parentId: number, itemId: number): [ProjectItem, ProjectItem] | null {
    return this.store.transaction(() => {
      const parent = this.store.readItem(parentId);
      if (!parent) return null;
      const item = this.store.readItem(itemId);
      if (!item) return null;
      parent.children = [...new Set([...parent.children, itemId])];
      this.store.writeDirectoryItem(parent);
      item.parents = [...new Set([...item.parents, parentId])];
      item.projects = [...new Set([...item.projects, ...parent.projects])];
      this.store.writeDirectoryItem(item);
      this.updateSubtreeMembership(itemId, [], item.projects);
      this.store.recordMount(itemId);
      return [parent, item];
    });
  }

  removeRoot(projectId: number, itemId: number, keepItem?: boolean): [Project, ProjectItem] | null {
    return this.store.transaction(() => {
      const project = this.store.readProject(projectId);
      const item = this.store.readItem(itemId);
      if (!item) return null;
      project.children = project.children.filter(id => id !== itemId);
      this.store.writeProject(project);
      if (!keepItem) this.releasePlacement(itemId, [projectId]);
      return [project, item];
    });
  }

  removeChild(
    projectId: number,
    parentId: number,
    itemId: number,
    keepItem?: boolean
  ): [ProjectItem, ProjectItem] | null {
    return this.store.transaction(() => {
      const parent = this.store.readItem(parentId);
      if (!parent) return null;
      const item = this.store.readItem(itemId);
      if (!item) return null;
      parent.children = parent.children.filter(id => id !== itemId);
      this.store.writeDirectoryItem(parent);
      if (!keepItem) {
        item.parents = item.parents.filter(id => id !== parentId);
        this.store.writeDirectoryItem(item);
        // 父子边随父条目共用，解绑时需重算该父条目所在的所有项目。
        this.releasePlacement(itemId, [...new Set([projectId, ...parent.projects])]);
      }
      return [parent, item];
    });
  }

  deleteItem(id: number, mode: ReleaseMode): boolean {
    return this.store.transaction(() => {
      const item = this.store.readItem(id);
      return item ? this.removeOwner(item, mode) : false;
    });
  }

  /** 仅共享正文的挂载按普通项目文档落库，避免把 ref_type='content' 误判为实体引用入口 */
  private normalizePersistedRef(input: CreateProjectItem): CreateProjectItem {
    return input.refType === "content" ? { ...input, refType: "", refId: 0 } : input;
  }

  private acquireContent(input: CreateProjectItem): number {
    if (input.contentId) {
      const contentId = this.store.findReferencedContent("content", input.contentId);
      if (contentId === undefined) return 0;
      this.store.addReference(contentId);
      return contentId;
    }
    const { refType, refId } = input;
    if (refId && (refType === "content" || refType === "card" || refType === "article")) {
      const contentId = this.store.findReferencedContent(refType, refId);
      if (contentId === undefined) return 0;
      this.store.addReference(contentId);
      return contentId;
    }
    return input.projectItemType === EProjectItemType.Document && input.content
      ? this.store.createContent(input)
      : 0;
  }

  private removeOwner(item: ProjectItem, mode: ReleaseMode): boolean {
    if (!this.store.removeItemRow(item.id)) return false;
    if (item.contentId) this.store.releaseReference(item.contentId, mode);
    this.store.cleanupDeletedItem(item);
    return true;
  }

  updateSubtreeMembership(rootItemId: number, sourceProjects: number[], targetProjects: number[]) {
    const subtreeIds = collectProjectItemSubtreeIds(rootItemId, id => this.store.readItem(id));
    const subtreeIdSet = new Set(subtreeIds);
    const retainedSourceByItem = new Map<number, Set<number>>(
      subtreeIds.map(id => [id, new Set<number>()])
    );

    subtreeIds.forEach(projectItemId => {
      const projectItem = this.store.readItem(projectItemId);
      if (!projectItem) return;
      projectItem.parents
        .filter(parentId => !subtreeIdSet.has(parentId))
        .forEach(parentId => {
          const parent = this.store.readItem(parentId);
          if (!parent?.children.includes(projectItemId)) return;
          parent.projects.forEach(projectId => {
            retainedSourceByItem.get(projectItemId)?.add(projectId);
          });
        });
      sourceProjects.forEach(sourceProjectId => {
        const sourceProject = this.store.readProjectOrNull(sourceProjectId);
        if (sourceProject?.children.includes(projectItemId)) {
          retainedSourceByItem.get(projectItemId)?.add(sourceProjectId);
        }
      });
    });

    let changed = true;
    while (changed) {
      changed = false;
      subtreeIds.forEach(projectItemId => {
        const projectItem = this.store.readItem(projectItemId);
        const parentRetainedProjects = retainedSourceByItem.get(projectItemId);
        if (!projectItem || !parentRetainedProjects) return;
        projectItem.children
          .filter(childId => subtreeIdSet.has(childId))
          .forEach(childId => {
            const childRetainedProjects = retainedSourceByItem.get(childId);
            if (!childRetainedProjects) return;
            parentRetainedProjects.forEach(projectId => {
              if (childRetainedProjects.has(projectId)) return;
              childRetainedProjects.add(projectId);
              changed = true;
            });
          });
      });
    }

    subtreeIds.forEach(projectItemId => {
      const projectItem = this.store.readItem(projectItemId);
      if (!projectItem) return;
      const retained = retainedSourceByItem.get(projectItemId) ?? new Set<number>();
      const nextProjects = [
        ...new Set([
          ...projectItem.projects.filter(id => !sourceProjects.includes(id) || retained.has(id)),
          ...targetProjects,
        ]),
      ];
      if (JSON.stringify(nextProjects) === JSON.stringify(projectItem.projects)) {
        return;
      }
      this.store.writeDirectoryItem({
        ...projectItem,
        projects: nextProjects,
      });
    });
  }

  private releasePlacement(itemId: number, sourceProjects: number[]) {
    this.updateSubtreeMembership(itemId, sourceProjects, []);
    const subtreeIds = collectProjectItemSubtreeIds(itemId, this.store.readItem);
    const deleted = new Set<number>();
    for (const id of [...subtreeIds].reverse()) {
      const item = this.store.readItem(id);
      if (item && !item.projects.length && this.removeOwner(item, "immediate")) deleted.add(id);
    }
    if (!deleted.size) return;
    for (const id of subtreeIds) {
      if (deleted.has(id)) continue;
      const item = this.store.readItem(id);
      if (!item) continue;
      const parents = item.parents.filter(parent => !deleted.has(parent));
      const children = item.children.filter(child => !deleted.has(child));
      if (parents.length === item.parents.length && children.length === item.children.length) {
        continue;
      }
      this.store.writeDirectoryItem({ ...item, parents, children });
    }
  }
}
