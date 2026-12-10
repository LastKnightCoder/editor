import {
  EProjectItemType,
  type ProjectRemovalItem,
  type ProjectItemRemovalTarget,
} from "@/types/project";

export const projectItemPlacementKey = (target: ProjectItemRemovalTarget): string =>
  `${target.parentId}:${target.itemId}`;

export function isProjectRefAsset(
  item: Pick<ProjectRemovalItem, "projectItemType" | "refType">
): boolean {
  return (
    item.projectItemType === EProjectItemType.Pdf ||
    item.projectItemType === EProjectItemType.VideoNote ||
    item.projectItemType === EProjectItemType.AudioNote ||
    (item.projectItemType === EProjectItemType.Whiteboard && item.refType === "white-board") ||
    (item.projectItemType === EProjectItemType.Document &&
      (item.refType === "card" || item.refType === "article"))
  );
}
