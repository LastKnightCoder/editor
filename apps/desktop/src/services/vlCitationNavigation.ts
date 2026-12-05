import { toast } from "@tau/ui";
import useSettingStore from "@/stores/useSettingStore";
import { notebookTranslator } from "@/features/vibe-learning/i18n";
import { useVLTaskStore } from "@/features/vibe-learning/views/VibeLearningView/tasks/store";
import { openPage } from "@/services/page-navigation";
import { isViewingPage } from "@/services/notifications/aiNotify";
import type { VLCitationTarget } from "@/utils/vlCitation";

/**
 * 从任意页面（Notebook 笔记、FSRS 闪卡背面等）跳转到对应 Notebook 资料原文位置。
 * 校验当前活跃数据库一致后，通过 VLTaskStore 发送 citation 打开请求并切到目标 Notebook 页。
 */
export function openVLCitationTarget(target: VLCitationTarget): boolean {
  const t = notebookTranslator.t;
  const activeDb = useSettingStore.getState().setting.database.active;
  if (
    target.databaseName &&
    activeDb &&
    target.databaseName.replace(/\.db$/, "") !== activeDb.replace(/\.db$/, "")
  ) {
    toast.warning(t("citation.scopeMismatch"));
    return false;
  }

  if (!target.projectId || target.projectId <= 0 || !target.resourceId || target.resourceId <= 0) {
    toast.info(t("citation.missing"));
    return false;
  }

  const citation: VLCitationTarget = {
    ...target,
    databaseName: target.databaseName || activeDb,
  };

  useVLTaskStore.getState().requestOpen(target.projectId, {
    kind: "citation",
    citation,
  });

  if (!isViewingPage("vibe-learning-detail", params => Number(params.id) === target.projectId)) {
    openPage("vibe-learning-detail", { id: target.projectId });
  }
  return true;
}
