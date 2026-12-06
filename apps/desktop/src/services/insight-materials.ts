import { insightActionText as actionText } from "@/services/insight-actions.i18n";
/**
 * 在全局右栏 AssistDock 打开「洞见材料」伴写视图。
 */

import { captureInsightScope } from "./insight-scope";
import { useShellStore } from "@/app/shellStore";
import type { KnowledgeMark } from "@/types/knowledge-insights";
import { isMainWindow } from "@/utils/window-role";

export const INSIGHT_MATERIALS_ASSIST_ID = "insight-materials";

export interface InsightMaterialsParams {
  databaseName: string;
  connectionId: string;
  cardId: number;
  nodeId: number;
  mark: KnowledgeMark;
}

export function openInsightMaterials(
  params: Omit<InsightMaterialsParams, "databaseName" | "connectionId">
): void {
  if (!isMainWindow()) return;
  useShellStore.getState().showAssist(INSIGHT_MATERIALS_ASSIST_ID, {
    view: INSIGHT_MATERIALS_ASSIST_ID,
    label: actionText("materialsTitle"),
    params: {
      ...params,
      databaseName: captureInsightScope().databaseName,
      connectionId: captureInsightScope().connectionId,
    },
  });
}

export function closeInsightMaterialsForCard(cardId: number): void {
  useShellStore.getState().removeAssist(entry => {
    if (entry.view !== INSIGHT_MATERIALS_ASSIST_ID) return false;
    const params = entry.params as Partial<InsightMaterialsParams> | undefined;
    return params?.cardId === cardId;
  });
}
