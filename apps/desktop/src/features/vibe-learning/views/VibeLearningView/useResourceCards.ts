import { useEffect, useState } from "react";
import { getVLResourceCards } from "@/commands/vibe-learning";
import { on, off } from "@/electron";
import type { VLResourceCardSummary } from "@/types/vibe-learning";

export function useResourceCards(
  mainDbName: string,
  projectId: number,
  readyIdsKey: string,
  connected: boolean
): Map<number, VLResourceCardSummary> | undefined {
  const database = mainDbName.replace(/\.db$/, "");
  const key = JSON.stringify([database, projectId, readyIdsKey]);
  const enabled = connected && Boolean(database && readyIdsKey);
  const [snapshot, setSnapshot] = useState<{
    key: string;
    cards: Map<number, VLResourceCardSummary>;
  }>();

  useEffect(() => {
    if (!enabled) {
      setSnapshot(undefined);
      return;
    }
    let cancelled = false;
    let loading = false;
    let dirty = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      if (cancelled || timer !== undefined) return;
      timer = setTimeout(() => {
        timer = undefined;
        void load();
      }, 50);
    };
    const load = async () => {
      if (cancelled) return;
      if (loading) {
        dirty = true;
        return;
      }
      loading = true;
      dirty = false;
      try {
        const result = await getVLResourceCards({
          mainDbName: database,
          projectId,
          resourceIds: readyIdsKey.split(",").map(Number),
        });
        if (cancelled || dirty) return;
        if (!result.success) {
          console.warn("[Notebook] 获取资料名片失败", result.error);
          return;
        }
        setSnapshot({ key, cards: new Map(result.cards.map(card => [card.resourceId, card])) });
      } catch (error) {
        if (!cancelled) console.warn("[Notebook] 获取资料名片失败", error);
      } finally {
        loading = false;
        if (dirty) schedule();
      }
    };
    const updated = (_event: unknown, payload?: { mainDbName?: string; projectId?: number }) => {
      if (
        payload?.projectId !== projectId ||
        (payload.mainDbName && payload.mainDbName.replace(/\.db$/, "") !== database)
      )
        return;
      setSnapshot(current => (current?.key === key ? undefined : current));
      dirty = true;
      schedule();
    };
    on("vibe-learning-resource-updated", updated);
    void load();
    return () => {
      cancelled = true;
      clearTimeout(timer);
      off("vibe-learning-resource-updated", updated);
    };
  }, [database, projectId, readyIdsKey, enabled, key]);

  return enabled && snapshot?.key === key ? snapshot.cards : undefined;
}
