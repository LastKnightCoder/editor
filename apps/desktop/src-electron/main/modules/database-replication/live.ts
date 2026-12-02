import type { QueryClient, QueryKey } from "@tanstack/react-query";
import * as Y from "yjs";
import type { ReplicaCommitted } from "@tau/database-replication/store";
import type { DatabaseReplicaNotice } from "../../../../shared/database-reads";

interface ReplicaCommitSource {
  onCommitted(listener: (change: ReplicaCommitted) => void): () => void;
}

export function connectReplicaQueryNotifications(
  source: ReplicaCommitSource,
  connection: { databaseName: string; connectionId: string },
  notify: (notice: DatabaseReplicaNotice) => void
): () => void {
  return source.onCommitted(change =>
    notify({ ...connection, tables: change.tables, revision: change.revision })
  );
}

/** 查询键与编辑实例不随复制修订变化；刷新由正常后台查询承担。 */
export function connectReplicaQueries(
  source: ReplicaCommitSource,
  client: QueryClient,
  key: QueryKey,
  tables: readonly string[]
): () => void {
  return source.onCommitted(change => {
    if (change.tables.some(table => tables.includes(table)))
      void client.invalidateQueries({ queryKey: key });
  });
}

export function connectReplicaDocument(
  source: ReplicaCommitSource,
  document: Y.Doc,
  table: string,
  read: () => Uint8Array
): () => void {
  return source.onCommitted(change => {
    if (change.origin === "remote" && change.tables.includes(table))
      Y.applyUpdate(document, read(), "database-replication");
  });
}
