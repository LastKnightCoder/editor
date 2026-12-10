/**
 * 音视频删除确认弹窗：基于共享 BatchDeleteDialog，异步查询关联项目、共享笔记与跨文档引用，
 * 以双桶清晰区分永久删除项与本地源文件保留边界，并支持逐条删除进度与部分失败重试。
 */

import { useMediaNoteI18n } from "@/components/MediaNote/i18n";
import { mediaNoteT } from "@/components/MediaNote/binding";
import { toast } from "@tau/ui";
import { withBatchDeleteProgress } from "@/services/batch-delete-progress";
import { useListI18n } from "@/features/shared/list/i18n";
import { BatchDeleteDialog } from "@/features/shared/list/BatchControls";
import type { MediaNoteEntry } from "@/types/media-note";
import { useMediaNoteMutations } from "../queries";

export function MediaDeleteDialog({
  entries,
  open,
  context,
  onOpenChange,
  onDeleted,
  onPartialFailure,
}: {
  entries: MediaNoteEntry[];
  open: boolean;
  context?: string;
  onOpenChange: (open: boolean) => void;
  onDeleted?: () => void;
  onPartialFailure?: (failedKeys: string[]) => void;
}) {
  useMediaNoteI18n();
  const { t: tList } = useListI18n();
  const mutations = useMediaNoteMutations();

  return (
    <BatchDeleteDialog
      open={open && entries.length > 0}
      onOpenChange={onOpenChange}
      title={
        entries.length > 1
          ? mediaNoteT("library.delete.batchTitle", { count: entries.length })
          : mediaNoteT("library.delete.title")
      }
      context={context}
      previewTitles={entries.map(entry => entry.title)}
      totalCount={entries.length}
      confirmLabel={mediaNoteT("library.delete.confirm")}
      retryLabel={mediaNoteT("library.retry")}
      loadImpact={async () => {
        const impact = await mutations.commands.getMediaNoteDeleteImpact(
          entries.map(e => ({ kind: e.kind, id: e.id }))
        );
        const dangerPoints: string[] = [
          mediaNoteT("library.delete.impactRecords", { count: entries.length }),
        ];
        if (impact.linkedProjects.length > 0) {
          dangerPoints.push(
            `${mediaNoteT("library.delete.linkedStart")}${impact.linkedProjects.length} ${mediaNoteT("library.delete.linkedProjects")}${impact.linkedProjects
              .slice(0, 3)
              .map(p => p.title)
              .join("、")}${mediaNoteT("library.delete.linkedEnd")}`
          );
        }
        if (impact.noteCount > 0) {
          dangerPoints.push(
            `${mediaNoteT("library.delete.notesStart")}${impact.noteCount} ${mediaNoteT("library.delete.notes")}${
              impact.sharedNotes > 0
                ? mediaNoteT("library.delete.sharedNotes", { value1: impact.sharedNotes })
                : mediaNoteT("library.delete.unsharedNotes")
            }`
          );
        }
        if (impact.references > 0) {
          dangerPoints.push(
            `${mediaNoteT("library.delete.referencesStart")}${impact.references}${mediaNoteT("library.delete.referencesEnd")}`
          );
        }
        return {
          dangerPoints,
          safeTitle: mediaNoteT("library.delete.safeTitle"),
          safePoints: [
            mediaNoteT("library.delete.safeLocalFiles"),
            mediaNoteT("library.delete.unlinkHint"),
          ],
          isDanger: true,
          blockingReason:
            impact.collaborativeNotes > 0
              ? tList("batch.collaborationBlocked", { count: impact.collaborativeNotes })
              : undefined,
        };
      }}
      onExecute={async (onProgress, retryIds) => {
        const targets = retryIds ? entries.filter(entry => retryIds.includes(entry.key)) : entries;
        const result = await withBatchDeleteProgress(
          operationId =>
            mutations.commands.deleteSelectedMediaNotes(
              targets.map(entry => ({ kind: entry.kind, id: entry.id })),
              operationId
            ),
          onProgress
        );
        if (result.failed.length > 0)
          onPartialFailure?.(result.failed.map(item => String(item.id)));
        return result;
      }}
      onCompleted={succeededCount => {
        toast.success(mediaNoteT("library.delete.done", { value1: succeededCount }));
        onDeleted?.();
      }}
    />
  );
}
