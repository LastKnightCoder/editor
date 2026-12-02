import { createContext, useContext } from "react";

/** 行详情里叠开关联行：push 后同一个详情换成目标行，返回逐层退回 */
export interface RelationStack {
  push(targetId: number, rowId: string): void;
}

export const RelationStackContext = createContext<RelationStack | null>(null);

export const useRelationStack = () => useContext(RelationStackContext);
