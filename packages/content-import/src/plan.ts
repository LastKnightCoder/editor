import type { Descendant } from "slate";
import type { ContentContractDictionary } from "@tau/db-schema/content-contracts";
import type { ImportFile, ImportDiagnostic } from "./types.ts";

export interface ImportPlanSource {
  session: string;
  kind: "files" | "folder" | "zip";
  name: string;
  rootPath: string;
  files: string[];
  entries?: ImportFile[];
  paths?: readonly string[];
  markers: string[];
  has(path: string): boolean;
  readText(path: string): Promise<string>;
  close(): Promise<void>;
  snapshots: { save(key: string, body: string): Promise<void>; load(key: string): Promise<string> };
}

export interface ImportTableData {
  headers: string[];
  rows: string[][];
}

export type ImportTarget = "project" | "article" | "card";

export type AssetLocation = { kind: "source"; path: string } | { kind: "disk"; path: string };

export interface PlanAsset {
  version?: string;
  key: string;
  location: AssetLocation;
  fileName: string;
}

export interface PlanDoc {
  parentSourceId?: string;
  snapshotKey?: string;
  folderName?: string;
  key: number;
  /** 来源内相对路径 */
  path: string;
  title: string;
  /** 项目树里的结构目录（方言可改写，如 Logseq 的 pages/ 摊平） */
  folder: string[];

  /** frontmatter tags 与方言标签（#tag、tags::） */
  sourceTags: string[];
  assetKeys: string[];
  /** 来源里找不到的资源地址 */
  missingAssets: string[];
  linkCount: number;
  /** 形似本地 .md 但不在本批的链接，以及名称解析不到的 [[维基链接]] */
  unresolvedLinks: string[];
  /** 方言无法保留的写法（块引用等） */
  notes: string[];
}

export interface PlanNode {
  key: number;
  title: string;
  /** 缺省为纯文件夹 */
  doc?: PlanDoc;
  children: PlanNode[];
}

/** 来源里的 CSV（Notion 数据库导出），可导入为「数据库」模块的表格 */
export interface PlanTable {
  snapshotKey?: string;
  path: string;
  title: string;
  headers: string[];
  rowCount: number;
  pageCount: number;
}

export interface ImportPlan {
  source: ImportPlanSource;
  dialect: string;
  diagnostics?: ImportDiagnostic[];
  docs: PlanDoc[];
  /** 文件夹树（folder note：同级同名的 X.md 与 X/ 合并为一个节点） */
  tree: PlanNode[];
  assets: Map<string, PlanAsset>;
  tables: PlanTable[];
  /** 来源中既不是 Markdown / CSV、也未被正文引用的文件数 */
  otherFileCount: number;
}

interface DocumentSnapshot {
  metadata?: import("./types.ts").ImportMetadata;
  content: Descendant[];
  contracts?: ContentContractDictionary;
  assets: [string, string][];
  links: [string, number][];
}

export async function readPlanDocument(plan: ImportPlan, doc: PlanDoc) {
  const data: DocumentSnapshot = JSON.parse(
    await plan.source.snapshots.load(doc.snapshotKey ?? doc.path)
  );
  return { ...data, assets: new Map(data.assets), links: new Map(data.links) };
}

export const readPlanTable = async (
  plan: ImportPlan,
  table: PlanTable
): Promise<ImportTableData> => {
  const rows: string[][] = [];
  let size = 0;
  for (let page = 0; page < table.pageCount; page++) {
    const body = await plan.source.snapshots.load(
      `${table.snapshotKey ?? table.path}:rows:${page}`
    );
    size += body.length;
    if (size > 16 * 1024 * 1024) throw new Error("表格超过单表处理预算");
    rows.push(...JSON.parse(body));
  }
  return { headers: table.headers, rows };
};

export async function* readPlanTableRows(plan: ImportPlan, table: PlanTable, signal?: AbortSignal) {
  for (let page = 0; page < table.pageCount; page++) {
    signal?.throwIfAborted();
    const rows: string[][] = JSON.parse(
      await plan.source.snapshots.load(`${table.snapshotKey ?? table.path}:rows:${page}`)
    );
    yield rows;
  }
}
