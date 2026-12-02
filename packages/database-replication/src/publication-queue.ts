import { createHash } from "./crypto";
import type Database from "better-sqlite3";
import {
  canonicalJson,
  referenceKey,
  valueReferences,
  type LogicalRow,
  type ReplicaEvent,
  type ReplicaPublicationGroup,
  type RowReference,
} from "@tau/db-schema/replication";

export interface ReplicaPublicationPolicy {
  scopes(
    event: ReplicaEvent,
    current: (ref: RowReference) => LogicalRow | undefined
  ): readonly string[];
  ready(scope: string): boolean;
  receivable?(scope: string): boolean;
}

/** 引用由复制声明归一化，新业务只需沿用同一种存储引用。 */
export function referencedPublicationScopes(
  event: ReplicaEvent,
  current: (ref: RowReference) => LogicalRow | undefined,
  table: string
): string[] {
  const queue = event.mutations.map(mutation => mutation.row),
    seen = new Set<string>(),
    scopes = new Set<string>();
  for (const mutation of event.mutations)
    if (mutation.kind !== "delete")
      for (const value of Object.values(mutation.fields))
        for (const reference of valueReferences(value)) queue.push(reference.target);
  for (let at = 0; at < queue.length; at++) {
    const ref = queue[at];
    if (!ref || seen.has(referenceKey(ref))) continue;
    seen.add(referenceKey(ref));
    if (ref.table === table) {
      scopes.add(referenceKey(ref));
      continue;
    }
    const row = current(ref);
    if (row)
      for (const field of Object.values(row.fields))
        for (const reference of valueReferences(field.value)) queue.push(reference.target);
  }
  return [...scopes].sort();
}

export interface PublicationFlushResult {
  readonly pending: boolean;
  readonly sealed: readonly string[];
  readonly waiting: readonly string[];
  readonly failed: readonly { event: string; error: string }[];
  readonly hasMore: boolean;
}

/** 等待、依赖和范围与原事件同事务保存；内存仅保留公平轮询位置。 */
export class ReplicaPublicationQueue {
  private after = "";
  constructor(
    private readonly db: Database.Database,
    private readonly policy: ReplicaPublicationPolicy,
    private readonly seal: (group: ReplicaPublicationGroup) => void
  ) {}

  capture(event: ReplicaEvent, current: (ref: RowReference) => LogicalRow | undefined) {
    if (!this.db.inTransaction) throw new Error("待发布事件必须与业务修改同事务保存");
    const scopes = [...new Set(this.policy.scopes(event, current))];
    if (
      scopes.some(
        scope => typeof scope !== "string" || !scope || scope.length > 16384 || scope.includes("\0")
      )
    )
      throw new Error("复制准备范围无效");
    this.db.prepare("INSERT INTO replica_publication_pending(event_id) VALUES(?)").run(event.id);
    const insert = this.db.prepare(
      "INSERT INTO replica_publication_links(event_id,kind,link_key) VALUES(?,?,?)"
    );
    for (const scope of scopes) insert.run(event.id, "scope", scope);
    for (const dependency of event.dependencies) insert.run(event.id, "dependency", dependency);
  }

  private component(seed: string) {
    const queue = [seed],
      enqueued = new Set([seed]),
      members = new Set<string>(),
      scopes = new Set<string>();
    const enqueue = (event: string) => {
      if (!enqueued.has(event)) {
        enqueued.add(event);
        queue.push(event);
      }
    };
    const pending = this.db.prepare("SELECT 1 FROM replica_publication_pending WHERE event_id=?");
    const links = this.db.prepare(
      "SELECT kind,link_key FROM replica_publication_links WHERE event_id=?"
    );
    const reverse = this.db.prepare(
      "SELECT event_id FROM replica_publication_links WHERE kind=? AND link_key=?"
    );
    for (let at = 0; at < queue.length; at++) {
      const event = queue[at];
      if (!event || members.has(event) || !pending.get(event)) continue;
      members.add(event);
      for (const link of links.all(event) as { kind: string; link_key: string }[]) {
        if (link.kind === "scope") {
          if (!scopes.has(link.link_key)) {
            scopes.add(link.link_key);
            for (const row of reverse.all("scope", link.link_key) as { event_id: string }[])
              enqueue(row.event_id);
          }
        } else enqueue(link.link_key);
      }
      for (const row of reverse.all("dependency", event) as { event_id: string }[])
        enqueue(row.event_id);
    }
    return { members: [...members].sort(), scopes: [...scopes].sort() };
  }

  flush(limit = 16): PublicationFlushResult {
    if (!this.db.inTransaction) throw new Error("复制发布封存必须在原事务中执行");
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 64)
      throw new Error("复制封存批次超过预算");
    const page = this.db
      .prepare(
        "SELECT event_id FROM replica_publication_pending WHERE event_id>? ORDER BY event_id LIMIT ?"
      )
      .all(this.after, limit + 1) as { event_id: string }[];
    const sealed: string[] = [],
      waiting: string[] = [],
      failed: { event: string; error: string }[] = [],
      seen = new Set<string>();
    for (const seed of page.slice(0, limit)) {
      if (seen.has(seed.event_id)) continue;
      const component = this.component(seed.event_id);
      for (const member of component.members) seen.add(member);
      if (!component.members.length) continue;
      try {
        if (!component.scopes.every(scope => this.policy.ready(scope))) {
          waiting.push(...component.members);
          continue;
        }
        const group: ReplicaPublicationGroup = {
          id: `publication:${createHash("sha256").update(canonicalJson(component.members)).digest("hex")}`,
          events: component.members,
        };
        this.db.transaction(() => {
          this.seal(group);
          const remove = this.db.prepare(
            "DELETE FROM replica_publication_pending WHERE event_id=?"
          );
          for (const member of component.members) remove.run(member);
        })();
        sealed.push(group.id);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        const record = this.db.prepare(
          "UPDATE replica_publication_pending SET detail=? WHERE event_id=?"
        );
        for (const member of component.members) record.run(detail, member);
        failed.push({ event: seed.event_id, error: detail });
      }
    }
    const hasMore = page.length > limit;
    this.after = hasMore ? (page[limit - 1]?.event_id ?? "") : "";
    const pending = Boolean(
      this.db.prepare("SELECT 1 FROM replica_publication_pending LIMIT 1").get()
    );
    return { sealed, waiting, failed, hasMore, pending };
  }
}
