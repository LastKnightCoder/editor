/**
 * 检查页的派生模型：为两万篇级别的目录树预先算好每个节点的子树文档，
 * 勾选与筛选只做集合运算，不在渲染中递归。
 */

import type { ImportPlan, PlanDoc, PlanNode } from "@tau/content-import";
import { docIssueCount } from "./issues";

export interface TreeEntry {
  /** 行身份：文档用 doc key，纯文件夹用节点 key（两者在计划里不冲突） */
  id: number;
  node: PlanNode;
  depth: number;
  parent?: number;
  /** 子树内（含自身）的文档 key */
  docs: number[];
  hasChildren: boolean;
}

export interface ReviewModel {
  entries: Map<number, TreeEntry>;
  roots: number[];
  children: Map<number, number[]>;
  docsByKey: Map<number, PlanDoc>;
  issueDocs: PlanDoc[];
}

export function buildReviewModel(plan: ImportPlan): ReviewModel {
  const entries = new Map<number, TreeEntry>();
  const children = new Map<number, number[]>();
  const roots: number[] = [];
  const walk = (nodes: PlanNode[], depth: number, parent?: number): number[] => {
    const collected: number[] = [];
    for (const node of nodes) {
      const id = node.doc ? node.doc.key : node.key;
      const childIds = node.children.map(child => (child.doc ? child.doc.key : child.key));
      const docs = walk(node.children, depth + 1, id);
      if (node.doc) docs.unshift(node.doc.key);
      entries.set(id, { id, node, depth, parent, docs, hasChildren: childIds.length > 0 });
      children.set(id, childIds);
      if (parent === undefined) roots.push(id);
      for (const key of docs) collected.push(key);
    }
    return collected;
  };
  walk(plan.tree, 0);
  const docsByKey = new Map(plan.docs.map(doc => [doc.key, doc]));
  return {
    entries,
    roots,
    children,
    docsByKey,
    issueDocs: plan.docs.filter(doc => docIssueCount(doc) > 0),
  };
}

/** 默认只展开第一层，避免两万行首屏全部展开 */
export const initialExpanded = (model: ReviewModel) =>
  new Set(model.roots.filter(id => model.entries.get(id)?.hasChildren));

export function visibleRows(model: ReviewModel, expanded: ReadonlySet<number>): TreeEntry[] {
  const rows: TreeEntry[] = [];
  const stack = [...model.roots].reverse();
  while (stack.length) {
    const id = stack.pop()!;
    const entry = model.entries.get(id);
    if (!entry) continue;
    rows.push(entry);
    if (entry.hasChildren && expanded.has(id)) {
      const kids = model.children.get(id) ?? [];
      for (let index = kids.length - 1; index >= 0; index--) stack.push(kids[index]);
    }
  }
  return rows;
}

export type CheckState = "on" | "off" | "mixed";

export function checkState(entry: TreeEntry, selected: ReadonlySet<number>): CheckState {
  let hit = 0;
  for (const key of entry.docs) if (selected.has(key)) hit++;
  return hit === 0 ? "off" : hit === entry.docs.length ? "on" : "mixed";
}

export function toggleDocs(
  selected: ReadonlySet<number>,
  keys: readonly number[],
  next: boolean
): Set<number> {
  const result = new Set(selected);
  for (const key of keys) {
    if (next) result.add(key);
    else result.delete(key);
  }
  return result;
}

/** 按标题或路径过滤文档（扁平结果，显示完整路径） */
export function searchDocs(docs: readonly PlanDoc[], query: string): PlanDoc[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [];
  const result: PlanDoc[] = [];
  for (const doc of docs) {
    if (
      doc.title.toLocaleLowerCase().includes(needle) ||
      doc.path.toLocaleLowerCase().includes(needle)
    ) {
      result.push(doc);
    }
  }
  return result;
}

export const parentPath = (doc: PlanDoc) => (doc.folder.length ? `${doc.folder.join("/")}/` : "");
