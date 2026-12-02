import { listen } from "@tauri-apps/api/event";
import type { QueryClient } from "@tanstack/react-query";
import { getQueryClient } from "../router/query/PageQueryProvider";
import { publishReminderChange } from "../features/reminders/changes";
import { assertContentWriteContext, type ContentWriteContext } from "./content-write-context";

export async function subscribeReplicaCommits(
  context: ContentWriteContext,
  changed: () => void
): Promise<() => void> {
  let closed = false;
  const stop = await listen<unknown>("database:replica-committed", ({ payload }) => {
    if (closed || !payload || typeof payload !== "object") return;
    const tables = Reflect.get(payload, "tables");
    if (
      Reflect.get(payload, "database") !== context.database ||
      Reflect.get(payload, "generation") !== context.generation ||
      !Array.isArray(tables) ||
      !tables.length ||
      tables.length > 256 ||
      tables.some(table => typeof table !== "string")
    )
      return;
    try {
      assertContentWriteContext(context);
    } catch {
      return;
    }
    changed();
  });
  return () => {
    closed = true;
    stop();
  };
}

/** 提交通知只在当前资料库后台刷新，进行中的查询完成后再补追一次较新的提交。 */
export async function subscribeReplicaNotices(
  context: ContentWriteContext,
  client: QueryClient = getQueryClient()
): Promise<() => void> {
  let closed = false,
    dirty = false;
  let task: Promise<void> | undefined;
  const active = () => {
    if (closed) return false;
    try {
      assertContentWriteContext(context);
      return true;
    } catch {
      return false;
    }
  };
  const refresh = () => {
    if (!active()) return;
    dirty = true;
    task ??= Promise.resolve()
      .then(async () => {
        while (dirty && active()) {
          dirty = false;
          await client.invalidateQueries({ refetchType: "active" }, { cancelRefetch: false });
          if (active()) publishReminderChange();
        }
      })
      .catch(error => console.warn("[replica] 增量已提交，查询刷新暂未完成", error))
      .finally(() => {
        task = undefined;
        if (dirty && active()) refresh();
      });
  };
  const stop = await subscribeReplicaCommits(context, refresh);
  refresh();
  return () => {
    closed = true;
    dirty = false;
    stop();
  };
}
