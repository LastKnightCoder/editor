import type Database from "better-sqlite3";
import { isSafeResource } from "@tau/collaboration";
import {
  NODE_CONTRACT_PROPERTY,
  type ContentContractDictionary,
} from "@tau/db-schema/content-contracts";
import { contentResourceSlots, contentResourceValues } from "@tau/db-schema/content-resources";
import { RESOURCE_REFERENCE_PREFIX, resourceReferenceId } from "@tau/db-schema/replication";
import { replicaDatabaseProfile } from "../database-replication/managed";

export function hasReplicaResources(db: Database.Database): boolean {
  return replicaDatabaseProfile(db)?.tables.some(table => table.name === "resource_blobs") === true;
}

/** 同步入口只接纳已保全的引用；文件读取交给事务外的准备阶段。 */
export function assertReplicaContentResources(
  db: Database.Database,
  value: { content?: readonly unknown[]; contracts?: ContentContractDictionary }
): void {
  if (!hasReplicaResources(db)) return;
  const walk = (input: unknown) => {
    if (!input || typeof input !== "object") return;
    const node = input as Record<string, unknown>,
      id = node[NODE_CONTRACT_PROPERTY];
    const contract = typeof id === "string" ? value.contracts?.[id] : undefined;
    if (
      Array.isArray(node.children) &&
      (!contract || contract.type !== node.type || contract.domain !== "editor-node")
    )
      throw new Error("正文附件契约尚未准备，请通过资源准备入口重试");
    const specs = contract?.resources;
    for (const slot of contentResourceSlots(node, specs))
      for (const reference of contentResourceValues(slot)) {
        if (reference.startsWith(RESOURCE_REFERENCE_PREFIX)) {
          if (
            !db
              .prepare("SELECT 1 FROM resource_blobs WHERE id=?")
              .get(resourceReferenceId(reference))
          )
            throw new Error("资源清单尚未准备，原正文保留");
        } else if (reference.startsWith("tau-collab") || !isSafeResource(reference))
          throw new Error("正文附件尚未保全，请通过资源准备入口重试");
      }
    if (Array.isArray(node.children)) for (const child of node.children) walk(child);
  };
  for (const node of value.content ?? []) walk(node);
}
