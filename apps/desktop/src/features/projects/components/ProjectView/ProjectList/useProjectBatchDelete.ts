import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { usePage } from "@/page/PageProvider";
import { useDatabaseCommands } from "@/hooks/useDatabaseCommands";
import { getProjectItemRemovalImpact, removeProjectItemsBatch } from "@/commands/project";
import { getVideoDeleteImpact } from "@/commands/video-source";
import { getContentDeleteSafety } from "@/commands/content";
import { getPublicShareContentStatus } from "@/commands/public-share";
import { loadDeleteSafety } from "@/features/shared/list/deleteSafety";
import type { BatchDeleteDialogProps } from "@/features/shared/list/BatchControls";
import type { BatchSelectionController } from "@/features/shared/list/useBatchSelection";
import { useListI18n } from "@/features/shared/list/i18n";
import { useProjectsI18n } from "@/features/projects/i18n";
import { videoNoteShareTranslator } from "@/features/video-note-share/i18n";
import { withBatchDeleteProgress } from "@/services/batch-delete-progress";
import { toast } from "@tau/ui";
import { EProjectItemType, type Project, type ProjectItemRemovalImpact } from "@/types/project";
import { findFallbackProjectItemId, type ProjectTreeBatchAnalysis } from "./projectBatchModel";
import {
  isProjectRefAsset,
  projectItemPlacementKey,
} from "../../../../../../shared/project-item-removal";

const deleteCommands = {
  getProjectItemRemovalImpact,
  removeProjectItemsBatch,
  getVideoDeleteImpact,
  getContentDeleteSafety,
  getPublicShareContentStatus,
};

export function useProjectBatchDelete({
  databaseName,
  project,
  activeItemId,
  analysis,
  selection,
  reloadTree,
}: {
  databaseName: string;
  project: Project | null;
  activeItemId?: number;
  analysis: ProjectTreeBatchAnalysis;
  selection: BatchSelectionController<string>;
  reloadTree: () => Promise<void>;
}) {
  const { commands } = useDatabaseCommands(deleteCommands, databaseName);
  const { navigator } = usePage();
  const queryClient = useQueryClient();
  const { t } = useProjectsI18n();
  const { t: tList } = useListI18n();
  const [open, setOpen] = useState(false);
  const [request, setRequest] = useState<BatchDeleteDialogProps | null>(null);

  const requestDelete = () => {
    if (!project || analysis.roots.length === 0) return;
    const targets = analysis.roots.map(node => ({
      parentId: node.isRoot ? 0 : node.parentId,
      itemId: node.item.id,
    }));
    const context = {
      databaseName,
      projectId: project.id,
      count: targets.length,
      targetIds: targets.slice(0, 20).map(projectItemPlacementKey),
    };
    console.info("[project-item-delete] batch.request", context);
    let checked: ProjectItemRemovalImpact | null = null;
    let hasDanger = true;
    let fallbackItemId: number | undefined;
    let needsFallback = false;
    setRequest({
      open: true,
      onOpenChange: next => {
        console.info("[project-item-delete] batch.confirmation.changed", {
          ...context,
          open: next,
        });
        setOpen(next);
      },
      title: t("batch.dialogTitleMixed", { count: analysis.affectedNodeIds.size }),
      context: project.title,
      previewTitles: analysis.roots.map(root => root.item.title),
      totalCount: targets.length,
      loadImpact: async () => {
        const startedAt = Date.now();
        console.info("[project-item-delete] batch.check.start", context);
        try {
          checked = await commands.getProjectItemRemovalImpact(project.id, targets);
          const permanent = checked.removedItems.filter(item => !isProjectRefAsset(item));
          const docs = permanent.filter(item => item.projectItemType === EProjectItemType.Document);
          const references = checked.removedItems.filter(isProjectRefAsset);
          const safety = await loadDeleteSafety(
            commands,
            checked.removedItems.map(item => ({
              kind: "project-item",
              id: item.id,
              contentId: item.contentId,
            }))
          );
          const video = await Promise.all(
            [...new Set(checked.removedItems.map(item => item.contentId).filter(id => id > 0))].map(
              id => commands.getVideoDeleteImpact({ kind: "content", id })
            )
          );
          const dangerPoints: string[] = [];
          if (docs.length > 0)
            dangerPoints.push(t("batch.impactPermanentDocs", { count: docs.length }));
          if (permanent.length > docs.length)
            dangerPoints.push(
              t("batch.impactPermanentOther", { count: permanent.length - docs.length })
            );
          const others = checked.affectedProjectIds.filter(id => id !== project.id);
          if (others.length > 0)
            dangerPoints.push(tList("batch.otherProjectsAffected", { count: others.length }));
          const safePoints = [...safety.safePoints];
          const shared = checked.retainedItems.filter(item =>
            item.projects.some(id => id !== project.id)
          );
          if (shared.length > 0)
            safePoints.push(t("batch.impactSharedProjects", { count: shared.length }));
          if (checked.retainedItems.length > shared.length)
            safePoints.push(
              t("batch.impactMultiMount", { count: checked.retainedItems.length - shared.length })
            );
          if (references.length > 0)
            safePoints.push(t("batch.impactRefAssets", { count: references.length }));
          if (video.some(item => item.retainedContents > 0))
            safePoints.push(videoNoteShareTranslator.t("delete.videoKeepsBody"));
          hasDanger = permanent.length > 0 || others.length > 0;
          console.info("[project-item-delete] batch.check.done", {
            ...context,
            removedCount: checked.removedItems.length,
            retainedCount: checked.retainedItems.length,
            blocked: Boolean(safety.blockingReason),
            elapsedMs: Date.now() - startedAt,
          });
          return {
            dangerPoints,
            safePoints,
            blockingReason: safety.blockingReason,
            isDanger: hasDanger,
            title: t(hasDanger ? "batch.dialogTitleMixed" : "batch.dialogTitleUnlink", {
              count: analysis.affectedNodeIds.size,
            }),
          };
        } catch (error) {
          console.error("[project-item-delete] batch.check.failed", context, error);
          throw error;
        }
      },
      onExecute: async (onProgress, retryIds) => {
        const startedAt = Date.now();
        let stage = "check-plan";
        let operationId: string | undefined;
        console.info("[project-item-delete] batch.execute.start", {
          ...context,
          retry: retryIds !== undefined,
        });
        try {
          if (!checked) throw new Error(tList("batch.checkFailed"));
          const remaining = retryIds
            ? targets.filter(target => retryIds.includes(projectItemPlacementKey(target)))
            : targets;
          let plan = checked;
          if (retryIds) {
            plan = await commands.getProjectItemRemovalImpact(project.id, remaining);
            if (
              plan.removedItems.some(
                item =>
                  !checked?.removedItems.some(
                    original =>
                      original.id === item.id &&
                      original.contentId === item.contentId &&
                      original.projectItemType === item.projectItemType &&
                      original.refType === item.refType &&
                      original.refId === item.refId
                  )
              )
            ) {
              throw new Error(tList("batch.scopeChanged"));
            }
          }
          stage = "remove-items";
          const result = await withBatchDeleteProgress(id => {
            operationId = id;
            console.info("[project-item-delete] batch.ipc.start", {
              ...context,
              operationId,
              count: remaining.length,
            });
            return commands.removeProjectItemsBatch(project.id, remaining, plan.revision, id);
          }, onProgress);
          console.info("[project-item-delete] batch.mutation.done", {
            ...context,
            operationId,
            succeededCount: result.succeededCount,
            failedCount: result.failed.length,
          });
          stage = "refresh-tree";
          queryClient.setQueryData(["projects", "detail", project.id], result.project);
          await reloadTree();
          needsFallback = activeItemId != null && !result.remainingItemIds.includes(activeItemId);
          fallbackItemId = needsFallback
            ? findFallbackProjectItemId(result.project, result.remainingItemIds, activeItemId)
            : undefined;
          if (result.failed.length > 0)
            selection.replaceSelected(
              result.failed.map(item => String(item.id)),
              true
            );
          else selection.clear();
          console.info("[project-item-delete] batch.completed", {
            ...context,
            operationId,
            succeededCount: result.succeededCount,
            failedIds: result.failed.slice(0, 20).map(item => item.id),
            elapsedMs: Date.now() - startedAt,
          });
          return result;
        } catch (error) {
          console.error(
            "[project-item-delete] batch.failed",
            { ...context, operationId, stage, elapsedMs: Date.now() - startedAt },
            error
          );
          throw error;
        }
      },
      onExecuted: () => {
        if (needsFallback)
          navigator.push("project-detail", { id: project.id, itemId: fallbackItemId });
      },
      onCompleted: count =>
        toast.success(t(hasDanger ? "batch.deleted" : "batch.removedUnlinkOnly", { count })),
    });
    setOpen(true);
  };
  return { open, request, requestDelete };
}
