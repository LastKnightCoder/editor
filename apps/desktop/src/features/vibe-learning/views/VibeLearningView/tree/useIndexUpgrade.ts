import { useEffect, useRef, useState } from "react";
import { useMemoizedFn } from "ahooks";
import { toast } from "@tau/ui";
import { on, off } from "@/electron";
import { cancelVLProjectUpgrade, getVLProjectUpgradeStatus } from "@/commands/vibe-learning";
import { notebookTranslator } from "@/features/vibe-learning/i18n";
import type {
  VLProjectUpgradeBatch,
  VLProjectUpgradeStatus,
  VLResource,
} from "@/types/vibe-learning";

export function useIndexUpgrade(
  mainDbName: string,
  projectId: number,
  resources: Array<Pick<VLResource, "id" | "name" | "markdownPath">>
) {
  const scope = JSON.stringify([mainDbName.replace(/\.db$/, ""), projectId]);
  const scopeRef = useRef(scope);
  const requestRef = useRef(0);
  if (scopeRef.current !== scope) {
    scopeRef.current = scope;
    requestRef.current += 1;
  }
  const [snapshot, setSnapshot] = useState<{
    scope: string;
    status: VLProjectUpgradeStatus | null;
    error: boolean;
  }>({ scope, status: null, error: false });
  const status = snapshot.scope === scope ? snapshot.status : null;
  const statusError = snapshot.scope === scope && snapshot.error;
  const signature = JSON.stringify(
    resources
      .map(resource => [resource.id, resource.name, resource.markdownPath])
      .sort((a, b) => Number(a[0]) - Number(b[0]))
  );

  const refreshStatus = useMemoizedFn(async () => {
    const request = ++requestRef.current;
    if (!mainDbName || resources.length === 0) {
      setSnapshot({ scope, status: null, error: false });
      return;
    }
    try {
      const next = await getVLProjectUpgradeStatus({ mainDbName, projectId });
      if (request !== requestRef.current || scopeRef.current !== scope) return;
      setSnapshot(previous => ({
        scope,
        status:
          previous.scope === scope &&
          previous.status?.batch?.id === next.batch?.id &&
          previous.status?.batch &&
          next.batch &&
          previous.status.batch.revision > next.batch.revision
            ? { ...next, batch: previous.status.batch }
            : next,
        error: false,
      }));
    } catch (error) {
      if (request !== requestRef.current || scopeRef.current !== scope) return;
      console.warn("[Notebook] 升级状态查询失败", { projectId, mainDbName }, error);
      setSnapshot(previous => ({
        scope,
        status: previous.scope === scope ? previous.status : null,
        error: true,
      }));
    }
  });

  useEffect(() => {
    void refreshStatus();
    return () => {
      requestRef.current += 1;
    };
  }, [scope, signature, refreshStatus]);

  useEffect(() => {
    const handler = (_event: unknown, payload?: { projectId?: number; mainDbName?: string }) => {
      if (payload?.projectId !== undefined && payload.projectId !== projectId) return;
      if (
        payload?.mainDbName &&
        payload.mainDbName.replace(/\.db$/, "") !== mainDbName.replace(/\.db$/, "")
      )
        return;
      void refreshStatus();
    };
    const events = [
      "vibe-learning-resource-updated",
      "vibe-learning-status-change",
      "vibe-learning-upgrade-status-change",
    ];
    for (const event of events) on(event, handler);
    return () => {
      for (const event of events) off(event, handler);
    };
  }, [scope, mainDbName, projectId, refreshStatus]);

  const onBatchStarted = useMemoizedFn((batch: VLProjectUpgradeBatch) => {
    if (
      JSON.stringify([batch.mainDbName.replace(/\.db$/, ""), batch.projectId]) !== scopeRef.current
    )
      return;
    requestRef.current += 1;
    setSnapshot(previous =>
      previous.scope === scope && previous.status
        ? {
            ...previous,
            status: {
              ...previous.status,
              batch:
                previous.status.batch?.id === batch.id &&
                previous.status.batch.revision > batch.revision
                  ? previous.status.batch
                  : batch,
            },
          }
        : previous
    );
  });

  const stop = useMemoizedFn(async () => {
    const batch = status?.batch;
    if (!batch) return;
    try {
      await cancelVLProjectUpgrade({ mainDbName, projectId, batchId: batch.id });
      if (scopeRef.current !== scope) return;
      toast.info(notebookTranslator.t("upgrade.stoppedToast"));
      await refreshStatus();
    } catch (error) {
      if (scopeRef.current !== scope) return;
      console.error("[Notebook] 停止升级失败", { projectId, mainDbName }, error);
      toast.error(notebookTranslator.t("upgrade.stopFailedToast"));
    }
  });

  return { status, statusError, refreshStatus, onBatchStarted, stop };
}
