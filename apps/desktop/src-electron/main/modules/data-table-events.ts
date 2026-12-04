/**
 * 数据表引用持有关系变更事件：
 * 正文协作或文档块增删内嵌表节点时，applyContentEntityRelations 直接调用表引用增减，
 * 不经过 IPC 写事件白名单；通过本总线通知脉络索引与行级 FTS 调度对账。
 */

import { basename } from "node:path";
import type Database from "better-sqlite3";

export interface DataTableRefChangedEvent {
  dbName: string;
  tableId: number;
}

type Listener = (event: DataTableRefChangedEvent) => void;
const listeners = new Set<Listener>();

export function emitDataTableRefChanged(
  db: Pick<Database.Database, "name" | "memory">,
  tableId: number
): void {
  if (listeners.size === 0) return;
  const event: DataTableRefChangedEvent = {
    dbName: db.memory ? db.name : basename(db.name),
    tableId,
  };
  for (const listener of listeners) {
    try {
      listener(event);
    } catch (error) {
      console.error("[data-table-events] 监听器出错", error);
    }
  }
}

export function onDataTableRefChanged(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
