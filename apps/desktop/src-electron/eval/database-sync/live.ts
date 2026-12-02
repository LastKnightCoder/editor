import type { QueryClient } from "@tanstack/react-query";
import * as Y from "yjs";
import { databaseQueryKey } from "@/services/command-context";
import type { Replica } from "./replica";

export const replicaQueryKey = (replica: Replica) =>
  databaseQueryKey(["replica-live", replica.library], replica.connectionId);

/** 实验先按库失效活跃查询；数据保留，未建立精细的 SQL 依赖追踪。 */
export function connectLiveQueries(replica: Replica, client: QueryClient) {
  return replica.subscribe(() => {
    void client.invalidateQueries({ queryKey: replicaQueryKey(replica) });
  });
}

/** 特殊协同类型的宿主接线；不属于传输插件，也不覆盖已落库的并发 BLOB 冲突。 */
export function connectYjsCell(replica: Replica, doc: Y.Doc, read: () => Uint8Array) {
  return replica.subscribe(change => {
    if (change.origin === "remote") Y.applyUpdate(doc, read(), "database-replica");
  });
}
