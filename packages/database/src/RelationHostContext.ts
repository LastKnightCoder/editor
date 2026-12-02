import { createContext, useContext } from "react";
import type { RelatedTables } from "./core/relations";
import type PluginManager from "./PluginManager";

/** 可作为关联目标的数据表 */
export interface RelationTarget {
  id: number;
  title: string;
  rowCount: number;
}

/**
 * 关联字段的宿主能力：目标表快照与跨表动作由宿主提供，包内不读取其他表。
 * related 变化即触发重新投影；其余成员缺省时对应入口不出现。
 */
export interface DatabaseRelationHost {
  related: RelatedTables;
  /** 建关联列时可选的目标表（含本表） */
  listTargets(): Promise<RelationTarget[]>;
  /** 打开目标表某一行的详情 */
  openRow?(targetId: number, rowId: string): void;
  /** 打开目标数据库 */
  openTable?(targetId: number): void;
  /** 在目标表新增一行，首列填入 title；返回新行 id，失败返回 null */
  createRow?(targetId: number, title: string): Promise<string | null>;
  /** 改写目标表一行的字段；expected 为改前的值，目标已变化时返回 false */
  patchRow?(
    targetId: number,
    rowId: string,
    patch: Record<string, unknown>,
    expected: Record<string, unknown>
  ): Promise<boolean>;
}

/** 实例内的关联上下文：宿主能力（可缺省）与本实例的插件管理器 */
export interface RelationContextValue {
  host: DatabaseRelationHost | null;
  pluginManager: PluginManager;
}

export const RelationContext = createContext<RelationContextValue | null>(null);

export function useRelationContext(): RelationContextValue {
  const value = useContext(RelationContext);
  if (!value) throw new Error("关联字段必须在 Database 内使用");
  return value;
}
