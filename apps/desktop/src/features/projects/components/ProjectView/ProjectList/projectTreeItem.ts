import type { ProjectItem, ProjectTreeItem } from "@/types/project";

export const projectTreeItem = (item: ProjectTreeItem | ProjectItem): ProjectTreeItem => ({
  id: item.id,
  title: item.title,
  createTime: item.createTime,
  updateTime:
    "metadataUpdateTime" in item && typeof item.metadataUpdateTime === "number"
      ? item.metadataUpdateTime
      : item.updateTime,
  contentId: item.contentId,
  projectItemType: item.projectItemType,
  refType: item.refType,
  refId: item.refId,
  whiteboardContentId: item.whiteboardContentId,
  children: item.children,
  parents: item.parents,
  projects: item.projects,
  tags: item.tags,
});

export function preparedProjectTreeItem(
  metadata: ProjectTreeItem,
  prepared: ProjectItem
): ProjectItem {
  if (metadata.updateTime < (prepared.metadataUpdateTime ?? prepared.updateTime)) return prepared;
  return {
    ...prepared,
    ...metadata,
    metadataUpdateTime: metadata.updateTime,
    updateTime: Math.max(prepared.updateTime, metadata.updateTime),
  };
}

const sameList = <T>(left: readonly T[] = [], right: readonly T[] = []) =>
  left === right ||
  (left.length === right.length && left.every((value, index) => value === right[index]));

export function sameProjectTreeItem(left: ProjectTreeItem, right: ProjectTreeItem) {
  return (
    left.id === right.id &&
    left.title === right.title &&
    left.contentId === right.contentId &&
    left.projectItemType === right.projectItemType &&
    left.refType === right.refType &&
    left.refId === right.refId &&
    left.whiteboardContentId === right.whiteboardContentId &&
    sameList(left.children, right.children) &&
    sameList(left.parents, right.parents) &&
    sameList(left.projects, right.projects) &&
    sameList(left.tags, right.tags)
  );
}
