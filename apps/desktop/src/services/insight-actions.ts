import { queryClient } from "@/queryClient";
import { insightActionText as actionText } from "@/services/insight-actions.i18n";
/**
 * 洞见通用行动：就地建立文档级双向关联（带幂等撤销）、加入待办暂缓（带撤销）。
 * 供知识地图、首页洞见卡、单篇内容洞见复用。
 */

import { toast } from "@tau/ui";
import { addContentLink, removeContentLink } from "@/commands/content-link";
import type { EntityRef } from "@/entity/ref";
import type { InsightIdentity } from "@/types/insight-actions";
import { captureInsightScope } from "./insight-scope";
import { openPage } from "./page-navigation";
import type { KnowledgeEndpoint, KnowledgeMark } from "@/types/knowledge-insights";
import { deferInsightToTodo, undoDeferInsightTodo, type DeferInsightNote } from "./insight-todo";

const UNDO_DURATION_MS = 5000;

export interface LinkTargetBrief {
  ref: EntityRef;
  title: string;
}

/**
 * 在两篇实体之间建立文档级双向关联并弹出可撤销提示。
 * 撤销保持严格幂等：若原本就已关联（added === false），撤销仅回退洞见状态，不误删用户原有连接。
 */
export async function linkEntitiesWithUndo(
  from: LinkTargetBrief,
  to: LinkTargetBrief,
  options: {
    onApplied(): void;
    onReverted(): void;
  }
): Promise<boolean> {
  const scope = captureInsightScope();
  const commands = scope.bind({ addContentLink, removeContentLink });
  const added = await commands.addContentLink(from.ref, to.ref);
  if (!scope.isCurrent()) return added;
  options.onApplied();
  const label = () =>
    added
      ? actionText("linkAdded", { from: from.title, to: to.title })
      : actionText("linkExisted", { from: from.title, to: to.title });
  toast.success(label, {
    duration: UNDO_DURATION_MS,
    action: {
      get label() {
        return actionText("undo");
      },
      onClick: () => {
        const revert = async () => {
          if (!scope.isCurrent()) return;
          if (added) await commands.removeContentLink(from.ref, to.ref);
          if (scope.isCurrent()) options.onReverted();
        };
        void revert().catch(error =>
          toast.error(error instanceof Error ? error.message : actionText("unlinkFailed"))
        );
      },
    },
  });
  return added;
}

/** 将一条洞见加入收件箱待办并挂载涉及笔记，支持单步撤销 */
export async function deferInsightWithUndo(input: {
  identity: InsightIdentity;
  title: string;
  description?: string;
  notes?: DeferInsightNote[];
}): Promise<void> {
  const scope = captureInsightScope();
  const result = await deferInsightToTodo(
    {
      identity: input.identity,
      title: input.title,
      description: input.description,
      notes: input.notes,
    },
    scope
  );
  if (!scope.isCurrent()) return;
  void queryClient.invalidateQueries({
    queryKey: [
      input.identity.source === "knowledge" ? "knowledge-insights" : "content-insights",
      scope.databaseName.replace(/\.db$/, ""),
    ],
  });
  if (!result.created) {
    openPage("todos", { selectedId: result.item.id });
    return;
  }
  const noteCount = input.notes?.length ?? 0;
  toast.success(
    () => (noteCount > 0 ? actionText("todoNotes", { count: noteCount }) : actionText("todoAdded")),
    {
      duration: UNDO_DURATION_MS,
      action: {
        get label() {
          return actionText("undo");
        },
        onClick: () => {
          if (!scope.isCurrent()) return;
          void undoDeferInsightTodo(
            {
              identity: input.identity,
              todoId: result.item.id,
              previousStatus: result.previousStatus,
            },
            scope
          )
            .then(reverted => {
              if (reverted)
                void queryClient.invalidateQueries({
                  queryKey: [
                    input.identity.source === "knowledge"
                      ? "knowledge-insights"
                      : "content-insights",
                    scope.databaseName.replace(/\.db$/, ""),
                  ],
                });
            })
            .catch(error =>
              toast.error(error instanceof Error ? error.message : actionText("undoTodoFailed"))
            );
        },
      },
    }
  );
}

/** 从知识地图标记提取用于待办挂载的笔记列表 */
export function notesOfKnowledgeMark(mark: Pick<KnowledgeMark, "ends">): DeferInsightNote[] {
  return mark.ends.map((end: KnowledgeEndpoint) => ({
    contentId: end.contentId,
    title: end.title,
    type: end.ref.kind,
  }));
}
