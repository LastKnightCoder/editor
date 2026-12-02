import type Database from "better-sqlite3";
import type { ReplicationProfile } from "@tau/db-schema/replication";
import { contentReplicaProjection as createProjection } from "@tau/database-replication/main/content-projection";
import { ContentDocumentTable } from "../tables/content-document";
import { getContentLength } from "@/utils/helper";

export function contentReplicaProjection(db: Database.Database, profile: ReplicationProfile) {
  return createProjection(db, profile, {
    documents: ContentDocumentTable,
    count: content => getContentLength(content as import("slate").Descendant[]),
  });
}
