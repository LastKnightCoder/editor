import type { ContentContractDictionary } from "@tau/db-schema/content-contracts";
import { Descendant } from "slate";
import type { AudioMetaInfo } from "./audio-note";
import type { VideoMetaInfo } from "./video-note";

export interface Project {
  id: number;
  createTime: number;
  updateTime: number;
  title: string;
  children: number[];
  desc: Descendant[];
  archived: boolean;
  pinned: boolean;
}

export type CreateProject = Omit<Project, "id" | "createTime" | "updateTime">;
export type UpdateProject = Omit<Project, "createTime" | "updateTime">;

/** 项目打开记录（独立于 Project 实体：写入不改 update_time、不记 operation） */
export interface ProjectOpenState {
  openedAt: number;
  /** 上次停留的文档；从未定位过、已删除或已移出项目时为 null */
  itemId: number | null;
  itemTitle: string | null;
}

export enum EProjectItemType {
  Document = "document",
  Whiteboard = "white-board",
  VideoNote = "video-note",
  AudioNote = "audio-note",
  WebView = "web-view",
  TableView = "table-view",
  Pdf = "pdf",
}

export interface ProjectItem {
  metadataUpdateTime?: number;
  contentUpdateTime?: number;
  contracts?: ContentContractDictionary;
  id: number;
  createTime: number;
  updateTime: number;
  title: string;
  content: Descendant[];
  children: number[];
  parents: number[];
  projects: number[];
  refType: string;
  refId: number;
  projectItemType: EProjectItemType;
  count: number;
  contentId: number;
  whiteboardContentId: number;
  tags?: string[];
}

export type CreateProjectItem = Omit<
  ProjectItem,
  "id" | "createTime" | "updateTime" | "contentId" | "projects" | "parents"
> & {
  contentId?: number;
};

export interface CreateOnlineProjectMedia {
  projectId: number;
  parentId?: number;
  kind: "video" | "audio";
  items: readonly { title: string; metaInfo: VideoMetaInfo | AudioMetaInfo }[];
  group?: Pick<CreateProjectItem, "title" | "content" | "contracts">;
}

export interface OnlineProjectMediaResult {
  project: Project;
  parent: ProjectItem | null;
  group: ProjectItem | null;
  items: ProjectItem[];
}
export type UpdateProjectItem = Omit<
  ProjectItem,
  "createTime" | "updateTime" | "content" | "count"
>;

export type ProjectTreeItem = Omit<
  ProjectItem,
  "content" | "count" | "contracts" | "metadataUpdateTime" | "contentUpdateTime"
>;

export interface ProjectItemMetadataPatch {
  id: number;
  title?: string;
  tags?: string[];
}

export interface ProjectItemRemovalTarget {
  /** 0 表示当前项目根目录，其他值表示真实父条目。 */
  parentId: number;
  itemId: number;
}

export type ProjectRemovalItem = Pick<
  ProjectTreeItem,
  "id" | "title" | "contentId" | "projectItemType" | "refType" | "refId" | "projects"
>;

export interface ProjectItemRemovalImpact {
  targets: ProjectItemRemovalTarget[];
  revision: string;
  removedItems: ProjectRemovalItem[];
  retainedItems: ProjectRemovalItem[];
  affectedProjectIds: number[];
}

export interface ProjectDocumentPosition {
  projectId: number;
  /** 0 表示项目根目录。 */
  parentId: number;
}

export type ProjectLinkSourceType = "card" | "article" | "document";

export interface ProjectDocumentMoveTarget {
  projectId: number;
  /** 0 表示项目根目录，仅支持 inside。 */
  documentId: number;
  placement: "before" | "after" | "inside";
  /** before/after 的目标有多处挂载时，指定其中一处的父文档。 */
  parentId?: number;
}

export type ProjectDocumentMutation =
  | {
      action: "link";
      position: ProjectDocumentPosition;
      sourceType: ProjectLinkSourceType;
      sourceId: number;
    }
  | {
      action: "create";
      position: ProjectDocumentPosition;
      item: Pick<CreateProjectItem, "title" | "tags" | "content" | "contracts" | "count">;
    }
  | { action: "remove"; position: ProjectDocumentPosition; documentId: number }
  | {
      action: "move";
      position: ProjectDocumentPosition;
      documentId: number;
      documentTitle: string;
      target: ProjectDocumentMoveTarget;
    };

export interface ProjectDocumentMutationResult extends ProjectDocumentPosition {
  documentId: number;
  contentId: number;
  index: number;
  stillMounted: boolean;
  /** 关联到项目时，区分新增挂载与已在该目录。 */
  changed?: boolean;
}
