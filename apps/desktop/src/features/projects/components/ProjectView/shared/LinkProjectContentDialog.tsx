import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@tau/ui";
import { EntityPicker } from "@/components/EntityPicker";
import { mutateProjectDocument, getProjectItemById } from "@/commands/project";
import { useDatabaseCommands } from "@/hooks/useDatabaseCommands";
import { defaultProjectItemEventBus } from "@/utils";
import { collectAncestorItemIds, type ProjectTreeData } from "@/utils/projectTree";
import { getDatabaseConnection } from "@/services/command-context";
import { useProjectsI18n } from "@/features/projects/i18n";
import type { EntityCandidate, EntityKind, ProjectLinkSourceType } from "@/types";

const commands = { mutateProjectDocument, getProjectItemById };
const LINKABLE_KINDS: EntityKind[] = ["card", "article", "project_item"];

function toLinkSourceType(kind: EntityKind): ProjectLinkSourceType | null {
  if (kind === "card") return "card";
  if (kind === "article") return "article";
  if (kind === "project_item") return "document";
  return null;
}

function linkCandidateKey({
  kind,
  id,
  contentId,
}: Pick<EntityCandidate, "kind" | "id" | "contentId">): string {
  return kind === "project_item" ? `${kind}:${id}` : `${kind}:${id}:${contentId}`;
}

interface Props {
  databaseName: string;
  projectId: number;
  parentId: number;
  treeData?: ProjectTreeData;
  onClose(): void;
  onLinked(linkedDocumentIds: number[]): void;
  onPartialLinked?(): void;
}

export function LinkProjectContentDialog({
  databaseName,
  projectId,
  parentId,
  treeData,
  onClose,
  onLinked,
  onPartialLinked,
}: Props) {
  const { t } = useProjectsI18n();
  const client = useQueryClient();
  const { commands: bound, connectionId } = useDatabaseCommands(commands, databaseName);
  const originalConnectionId = useRef(connectionId);
  const [linkedDocuments, setLinkedDocuments] = useState(() => new Map<string, number>());
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const isCurrent = () =>
    active.current &&
    getDatabaseConnection(databaseName)?.connectionId === originalConnectionId.current;

  const excluded = useMemo(() => {
    const keys = new Set<string>();
    const excludeDocument = (id: number) =>
      keys.add(linkCandidateKey({ kind: "project_item", id, contentId: null }));

    if (parentId > 0) {
      excludeDocument(parentId);
      if (treeData) {
        for (const ancestorId of collectAncestorItemIds(treeData, parentId)) {
          excludeDocument(ancestorId);
        }
      }
    }

    if (treeData) {
      const directChildren =
        parentId === 0
          ? treeData.nodes.map(node => node.item)
          : (treeData.itemMap.get(parentId)?.children ?? [])
              .map(childId => treeData.itemMap.get(childId))
              .filter(item => item !== undefined);

      for (const child of directChildren) {
        excludeDocument(child.id);
        if ((child.refType === "card" || child.refType === "article") && child.refId > 0) {
          keys.add(
            linkCandidateKey({ kind: child.refType, id: child.refId, contentId: child.contentId })
          );
        }
      }
    }

    return keys;
  }, [treeData, parentId]);

  const isLinked = (candidate: EntityCandidate) => {
    const key = linkCandidateKey(candidate);
    return excluded.has(key) || linkedDocuments.has(key);
  };

  const syncAfterLink = async () => {
    if (!isCurrent()) return false;
    if (parentId) {
      try {
        const parent = await bound.getProjectItemById(parentId);
        if (!isCurrent()) return false;
        if (parent)
          defaultProjectItemEventBus
            .createEditor()
            .publishProjectItemEvent("project-item:updated", parent);
      } catch (error) {
        console.warn("刷新关联文档父节点失败", error);
      }
    }
    if (!isCurrent()) return false;
    try {
      await client.invalidateQueries({ queryKey: ["projects"] });
    } catch (error) {
      console.error("刷新项目目录失败", error);
      if (isCurrent())
        toast.error(
          t("link.refreshFailed", {
            message: error instanceof Error ? error.message : String(error),
          })
        );
    }
    return isCurrent();
  };

  const confirm = async (picked: EntityCandidate[]) => {
    if (!picked.length) return;
    const completed = new Map(linkedDocuments);
    const linkedIds: number[] = [];
    try {
      for (const candidate of picked) {
        const sourceType = toLinkSourceType(candidate.kind);
        if (!sourceType) continue;
        if (completed.has(linkCandidateKey(candidate))) continue;
        if (!isCurrent()) {
          const error = new Error(t("link.connectionChanged"));
          if (active.current) toast.error(error.message);
          throw error;
        }
        const result = await bound.mutateProjectDocument({
          action: "link",
          position: { projectId, parentId },
          sourceType,
          sourceId: candidate.id,
        });
        linkedIds.push(result.documentId);
        if (!isCurrent()) return;
        // 搜索结果可能滞后于写入回执，两个正文身份都记住，避免重试旧候选。
        completed.set(linkCandidateKey(candidate), result.documentId);
        completed.set(
          linkCandidateKey({ ...candidate, contentId: result.contentId }),
          result.documentId
        );
        setLinkedDocuments(new Map(completed));
      }
      if (await syncAfterLink()) onLinked([...new Set(completed.values())]);
    } catch (error) {
      console.error("关联项目内容失败", error);
      if (linkedIds.length > 0 && (await syncAfterLink())) {
        onPartialLinked?.();
      }
      if (isCurrent())
        toast.error(
          t("link.failed", { message: error instanceof Error ? error.message : String(error) })
        );
      throw error;
    }
  };

  return (
    <EntityPicker
      open
      onClose={onClose}
      title={t("select.document")}
      kinds={LINKABLE_KINDS}
      multiple
      isLinked={isLinked}
      onConfirm={confirm}
    />
  );
}
