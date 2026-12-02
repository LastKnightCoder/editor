import { createContentDocumentTable } from "@tau/database-replication/main/content-document";
import { contentReplicaProjection } from "@tau/database-replication/main/content-projection";
import type { ReplicaProjectorFactory } from "@tau/database-replication/projections";
import { createContentMetrics } from "@tau/db-schema/content-metrics";
import { editorMetricRules } from "@tau/editor/content-metrics";

const documents = createContentDocumentTable({
  assertResources() {
    throw new Error("REPLICA_PROJECTION_ONLY: 工作线程不执行来源资源准备");
  },
  applyRelations() {
    throw new Error("REPLICA_PROJECTION_ONLY: 工作线程不执行来源引用增减");
  },
  recordClosed() {
    throw new Error("REPLICA_PROJECTION_ONLY: 工作线程不创建来源历史");
  },
});
const metrics = createContentMetrics(editorMetricRules);
export const mobileContentReplicaProjection: ReplicaProjectorFactory = (db, profile) =>
  contentReplicaProjection(db, profile, { documents, count: content => metrics.count(content) });
