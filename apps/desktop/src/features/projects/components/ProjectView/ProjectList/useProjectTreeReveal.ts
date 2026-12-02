import { useEffect, useMemo, useRef } from "react";
import { useMemoizedFn } from "ahooks";
import { useProjectTreeExpandedStore } from "@/features/projects/projectTreeExpandedStore";
import { collectAncestorItemIds, isSameNumberSet, type ProjectTreeData } from "@/utils/projectTree";

export function useProjectTreeReveal(
  databaseName: string,
  itemId: number | undefined,
  treeData: ProjectTreeData
) {
  const batchReveal = useProjectTreeExpandedStore(state => state.batchReveal);
  const computedRevealIds = useMemo(
    () => (itemId == null ? undefined : collectAncestorItemIds(treeData, itemId)),
    [itemId, treeData]
  );
  const revealRef = useRef<Set<number> | undefined>(undefined);
  // 普通刷新不重复定位，保留用户在当前文档下的手动折叠。
  const revealAncestorIds =
    computedRevealIds && revealRef.current && isSameNumberSet(computedRevealIds, revealRef.current)
      ? revealRef.current
      : computedRevealIds;
  revealRef.current = revealAncestorIds;
  useEffect(() => {
    if (revealAncestorIds && revealAncestorIds.size > 0 && itemId != null) {
      batchReveal(databaseName, [...revealAncestorIds, itemId]);
    }
  }, [revealAncestorIds, itemId, databaseName, batchReveal]);

  const revealLinkedItem = useMemoizedFn((parentId: number, linkedItemId: number) => {
    const ancestors = parentId > 0 ? [...collectAncestorItemIds(treeData, parentId), parentId] : [];
    batchReveal(databaseName, [...ancestors, linkedItemId]);
  });

  return { revealAncestorIds, revealLinkedItem };
}
