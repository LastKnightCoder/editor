import type { ContentImportOrigin } from "@tau/db-schema/content-import";
import type { Descendant } from "slate";
import type { ContentContractDictionary } from "@tau/db-schema/content-contracts";
import { readPlanDocument, readPlanTableRows } from "./plan.ts";
import { readImportReference } from "./stream.ts";
import { isSkippedImportDiagnostic } from "./diagnostics.ts";
import type { ImportTarget, PlanDoc, PlanNode, ImportPlan, PlanAsset } from "./plan.ts";
const collator = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });

type SlateNode = Record<string, unknown> & { children?: unknown[] };

/** 遍历 link 元素，按 mapper 结果替换（返回 undefined 保持原样） */
const mapLinks = (
  content: Descendant[],
  mapper: (node: SlateNode) => SlateNode | undefined
): Descendant[] => {
  const visit = (node: unknown): unknown => {
    if (!node || typeof node !== "object") return node;
    const record = node as SlateNode;
    if (record.type === "link") {
      const next = mapper(record);
      if (next) return next;
    }
    if (!Array.isArray(record.children)) return record;
    return { ...record, children: record.children.map(visit) };
  };
  return content.map(node => visit(node) as Descendant);
};

export const buildPlanTree = (
  docs: PlanDoc[],
  displayName: (segment: string) => string = segment => segment
): PlanNode[] => {
  let nextKey = docs.length;
  const root: PlanNode = { key: -1, title: "", children: [] };
  const folders = new Map<string, PlanNode>([["", root]]);
  const documentNodes = new Map<string, PlanNode>();
  const parents = new Map<PlanNode, PlanNode>();
  const folderNode = (segments: string[]): PlanNode => {
    const id = segments.join("/");
    const existing = folders.get(id);
    if (existing) return existing;
    const parent = folderNode(segments.slice(0, -1));
    const node: PlanNode = {
      key: nextKey++,
      title: displayName(segments[segments.length - 1]),
      children: [],
    };
    parent.children.push(node);
    parents.set(node, parent);
    folders.set(id, node);
    return node;
  };
  const folderPaths = new Set(
    docs.flatMap(doc => doc.folder.map((_, index) => doc.folder.slice(0, index + 1).join("/")))
  );
  for (const doc of docs) {
    const ownFolder = [
      ...doc.folder,
      doc.folderName ??
        doc.path
          .split("/")
          .pop()
          ?.replace(/\.[^.]+$/, "") ??
        doc.title,
    ];
    if (folderPaths.has(ownFolder.join("/"))) {
      // 文档本身充当同名文件夹节点
      const node = folderNode(ownFolder);
      node.doc = doc;
      node.title = doc.title;
      documentNodes.set(doc.path, node);
    } else {
      const parent = folderNode(doc.folder),
        node = { key: doc.key, title: doc.title, doc, children: [] };
      parent.children.push(node);
      parents.set(node, parent);
      documentNodes.set(doc.path, node);
    }
  }
  for (const doc of docs) {
    if (!doc.parentSourceId) continue;
    const node = documentNodes.get(doc.path),
      parent = documentNodes.get(doc.parentSourceId);
    if (!node || !parent) throw new Error("来源父文档不存在");
    let depth = 0;
    for (let ancestor: PlanNode | undefined = parent; ancestor; ancestor = parents.get(ancestor)) {
      if (ancestor === node) throw new Error("来源文档层级存在循环");
      if (++depth > 128) throw new Error("来源文档层级过深");
    }
    const previous = parents.get(node);
    if (previous) previous.children = previous.children.filter(child => child !== node);
    parent.children.push(node);
    parents.set(node, parent);
  }
  const pending = root.children.map(node => ({ node, depth: 1 }));
  while (pending.length) {
    const current = pending.pop();
    if (!current) break;
    if (current.depth > 128) throw new Error("来源文档层级过深");
    pending.push(...current.node.children.map(node => ({ node, depth: current.depth + 1 })));
  }
  const sort = (nodes: PlanNode[]): PlanNode[] =>
    nodes
      .map(node => ({ ...node, children: sort(node.children) }))
      .sort((a, b) => {
        // 同级先文件夹后文档，各自按名称自然排序
        const folderFirst = Number(b.children.length > 0) - Number(a.children.length > 0);
        return folderFirst || collator.compare(a.title, b.title);
      });
  return sort(root.children);
};

/* ---------- 执行 ---------- */

export interface ImportOptions {
  projectId?: number;
  parentItemId?: number;
  target: ImportTarget;
  /** target = project 时的新项目名 */
  projectTitle: string;
  /** 选中的文档 key */
  selected: Set<number>;
  /** 来源自带的标签（frontmatter tags、#tag、tags::）写进标签（文章 / 卡片） */
  useSourceTags: boolean;
  /** CSV 表格导入为「数据库」模块的表格 */
  importTables: boolean;
  selectedTables?: ReadonlySet<string>;
}

export interface CreatedEntity {
  id: number;
  contentId: number;
  revision?: string;
}

export interface ImportDeps {
  createDatabaseStream: (
    input: { title: string; headers: string[]; pages: AsyncIterable<string[][]> },
    signal?: AbortSignal
  ) => Promise<number>;
  mapAssets: (
    content: Descendant[],
    mapper: (url: string) => string | undefined,
    contracts?: ContentContractDictionary
  ) => Descendant[];
  upload: (asset: PlanAsset, signal?: AbortSignal) => Promise<string | null>;
  createProject: (title: string) => Promise<number>;
  /** parentItemId 缺省为项目根 */
  addProjectItem: (input: {
    projectId: number;
    parentItemId?: number;
    title: string;
    content: Descendant[];
    contracts?: ContentContractDictionary;
    origin?: ContentImportOrigin;
  }) => Promise<CreatedEntity>;
  createArticle: (input: {
    title: string;
    content: Descendant[];
    contracts?: ContentContractDictionary;
    origin?: ContentImportOrigin;
    tags: string[];
  }) => Promise<CreatedEntity>;
  createCard: (input: {
    content: Descendant[];
    contracts?: ContentContractDictionary;
    origin?: ContentImportOrigin;
    tags: string[];
  }) => Promise<CreatedEntity>;
  /** 整篇替换已有正文（回填链接）；实现须绑定契约与身份，不能裸写节点 */
  replaceContent: (
    contentId: number,
    content: Descendant[],
    expectedRevision?: string
  ) => Promise<unknown>;
}

export type ImportPhase = "assets" | "docs" | "links" | "tables";

export interface ImportHooks {
  onCommit?: (result: Readonly<ImportResult>) => void | Promise<void>;
  onProgress?: (phase: ImportPhase, done: number, total: number, label?: string) => void;
  signal?: AbortSignal;
  /** 每次写库前调用；抛错即中止（如切换了数据库） */
  beforeWrite?: () => void;
}

/** 结构化提醒：界面按 kind 分组说明影响，path 为来源内路径或身份 */
export interface ImportIssue {
  kind:
    | "missing-asset"
    | "asset-failed"
    | "unresolved-link"
    | "conversion"
    | "skipped"
    | "modified"
    | "other";
  path: string;
  detail: string;
}

export interface ImportResult {
  target: ImportTarget;
  projectId?: number;
  /** 文章或卡片 id（项目导入为空，撤销删除项目即可） */
  entityIds: number[];
  /** CSV 建出的数据库 id */
  databaseIds: number[];
  docCount: number;
  assetCount: number;
  linkCount: number;
  warnings: string[];
  issues: ImportIssue[];
  /** 用户停止或出错中断；已写入的部分仍记在结果里，可整批撤销 */
  stopped?: "canceled" | "failed";
  error?: string;
}

const executedPlans = new WeakSet<ImportPlan>();

const CONTENT_TYPE: Record<ImportTarget, string> = {
  project: "project-item",
  article: "article",
  card: "card",
};

/** 文章取顶层文件夹名为标签，卡片取完整文件夹路径为层级标签（a/b） */
const folderTags = (doc: PlanDoc, target: ImportTarget) => {
  const folder = doc.folder;
  if (folder.length === 0) return [];
  return target === "card" ? [folder.join("/")] : [folder[0]];
};

/** 选中文档及其祖先构成的子树（祖先只作为分组保留层级） */
const pruneTree = (nodes: PlanNode[], selected: Set<number>): PlanNode[] =>
  nodes.flatMap(node => {
    const children = pruneTree(node.children, selected);
    const self = !!node.doc && selected.has(node.doc.key);
    return self || children.length > 0
      ? [{ ...node, doc: self ? node.doc : undefined, children }]
      : [];
  });

export const runImport = async (
  plan: ImportPlan,
  options: ImportOptions,
  deps: ImportDeps,
  hooks: ImportHooks = {}
): Promise<ImportResult> => {
  if (executedPlans.has(plan)) throw new Error("这份导入计划已开始执行，请重新扫描后再导入");
  executedPlans.add(plan);
  const result: ImportResult = {
    target: options.target,
    entityIds: [],
    databaseIds: [],
    docCount: 0,
    assetCount: 0,
    linkCount: 0,
    warnings: [],
    issues: [],
  };
  const report = (kind: ImportIssue["kind"], path: string, detail: string, text: string) => {
    result.issues.push({ kind, path, detail });
    result.warnings.push(text);
  };
  const docs = plan.docs.filter(doc => options.selected.has(doc.key));
  for (const diagnostic of plan.diagnostics ?? [])
    report(
      isSkippedImportDiagnostic(diagnostic) ? "skipped" : "conversion",
      diagnostic.sourceId,
      diagnostic.message,
      `${diagnostic.sourceId}：${diagnostic.message}`
    );
  const checkpoint = () => {
    if (hooks.signal?.aborted) throw new DOMException("已停止", "AbortError");
  };
  const write = <T>(fn: () => Promise<T>) => {
    checkpoint();
    hooks.beforeWrite?.();
    return fn();
  };

  try {
    // ① 资源：本批选中文档引用到的才上传，同一来源只传一次
    const assetKeys = [...new Set(docs.flatMap(doc => doc.assetKeys))];
    const uploaded = new Map<string, string>();
    for (const [index, key] of assetKeys.entries()) {
      checkpoint();
      hooks.beforeWrite?.();
      const asset = plan.assets.get(key);
      if (!asset) continue;
      try {
        const target = await deps.upload(asset, hooks.signal);
        if (!target) throw new Error("上传失败");
        uploaded.set(key, target);
      } catch (error) {
        checkpoint();
        report(
          "asset-failed",
          asset.location.path,
          errorMessage(error),
          `资源未导入（${asset.location.path}）：${errorMessage(error)}`
        );
      }
      hooks.onProgress?.("assets", index + 1, assetKeys.length, asset.fileName);
    }
    result.assetCount = uploaded.size;
    for (const doc of docs) {
      for (const url of doc.missingAssets)
        report("missing-asset", doc.path, url, `${doc.path}：找不到资源 ${url}`);
      for (const url of doc.unresolvedLinks)
        report("unresolved-link", doc.path, url, `${doc.path}：链接未解析 ${url}`);
      for (const note of doc.notes) report("conversion", doc.path, note, `${doc.path}：${note}`);
    }

    const localized = async (doc: PlanDoc, keepPendingLinks = false) => {
      checkpoint();
      const { content, contracts, assets, links, metadata } = await readPlanDocument(plan, doc);
      let localizedContent = deps.mapAssets(
        content,
        url => {
          const key = assets.get(url);
          return (
            (key ? uploaded.get(key) : undefined) ??
            (readImportReference(url, "resource") !== undefined ? "" : undefined)
          );
        },
        contracts
      );
      if (options.target === "card" && doc.title.trim()) {
        const textOf = (value: unknown): string => {
          if (!value || typeof value !== "object") return "";
          if (Array.isArray(value)) return value.map(textOf).join("");
          const node = value as Record<string, unknown>;
          return typeof node.text === "string" ? node.text : textOf(node.children);
        };
        const first = localizedContent.find(node => textOf(node).trim());
        if (
          !first ||
          !("type" in first) ||
          first.type !== "header" ||
          textOf(first).trim() !== doc.title.trim()
        ) {
          const title = {
            type: "header" as const,
            level: 1 as const,
            children: [{ type: "formatted" as const, text: doc.title }],
          };
          localizedContent = [title, ...localizedContent];
        }
      }
      return {
        links,
        contracts,
        origin: metadata
          ? { importerId: plan.dialect, sourceId: doc.path, ...metadata }
          : undefined,
        content: keepPendingLinks
          ? localizedContent
          : mapLinks(localizedContent, node => {
              if (
                typeof node.url !== "string" ||
                readImportReference(node.url, "document") === undefined
              )
                return undefined;
              return {
                type: "formatted",
                text: (node.children ?? [])
                  .map(child =>
                    child && typeof child === "object" && "text" in child ? String(child.text) : ""
                  )
                  .join(""),
              };
            }),
      };
    };

    // ② 建文档
    const created = new Map<number, CreatedEntity & { title: string }>();
    const tagsOf = (doc: PlanDoc) => [
      ...new Set([
        ...folderTags(doc, options.target),
        ...(options.useSourceTags ? doc.sourceTags : []),
      ]),
    ];
    let done = 0;
    const reportDoc = async (title: string) => {
      hooks.onProgress?.("docs", ++done, docs.length, title);
      await hooks.onCommit?.(result);
    };

    if (options.target === "project" && docs.length) {
      const projectId =
        options.projectId ?? (await write(() => deps.createProject(options.projectTitle)));
      if (options.projectId === undefined) result.projectId = projectId;
      await hooks.onCommit?.(result);
      const walk = async (nodes: PlanNode[], parentItemId?: number) => {
        for (const node of nodes) {
          const body = node.doc
            ? await localized(node.doc)
            : { content: [], contracts: undefined, origin: undefined };
          const item = await write(() =>
            deps.addProjectItem({
              projectId,
              parentItemId,
              title: node.title,
              content: body.content,
              contracts: body.contracts,
              ...(body.origin ? { origin: body.origin } : {}),
            })
          );
          if (options.projectId !== undefined && parentItemId === options.parentItemId)
            result.entityIds.push(item.id);
          if (node.doc) {
            created.set(node.doc.key, {
              id: item.id,
              contentId: item.contentId,
              revision: item.revision,
              title: node.title,
            });
            result.docCount += 1;
            await reportDoc(node.title);
          }
          await hooks.onCommit?.(result);
          await walk(node.children, item.id);
        }
      };
      await walk(pruneTree(plan.tree, options.selected), options.parentItemId);
    } else {
      for (const doc of docs) {
        const { content, contracts, origin } = await localized(doc);
        const input = {
          content,
          contracts,
          tags: tagsOf(doc),
          ...(origin ? { origin } : {}),
        };
        const entity = await write(() =>
          options.target === "article"
            ? deps.createArticle({ title: doc.title, ...input })
            : deps.createCard(input)
        );
        result.entityIds.push(entity.id);
        created.set(doc.key, {
          id: entity.id,
          contentId: entity.contentId,
          revision: entity.revision,
          title: doc.title,
        });
        result.docCount += 1;
        await reportDoc(doc.title);
      }
    }

    // ③ 回填链接：指向本批已建文档的 link 换成 content-link，保留原链接文字
    const linking = docs.filter(doc => doc.linkCount > 0 && created.has(doc.key));
    for (const [index, doc] of linking.entries()) {
      const self = created.get(doc.key);
      if (!self) continue;
      const { content, links } = await localized(doc, true);
      let replaced = 0;
      const next = mapLinks(content, node => {
        const targetKey = typeof node.url === "string" ? links.get(node.url) : undefined;
        const target = targetKey === undefined ? undefined : created.get(targetKey);
        if (!target) {
          if (
            typeof node.url === "string" &&
            readImportReference(node.url, "document") !== undefined
          ) {
            report(
              "unresolved-link",
              doc.path,
              "引用目标未导入，已保留引用文字",
              `${doc.path}：引用目标未导入，已保留引用文字`
            );
            return {
              type: "formatted",
              text: (node.children ?? [])
                .map(child =>
                  child && typeof child === "object" && "text" in child ? String(child.text) : ""
                )
                .join(""),
            };
          }
          return undefined;
        }
        replaced += 1;
        return {
          type: "content-link",
          refId: target.id,
          contentId: target.contentId,
          contentType: CONTENT_TYPE[options.target],
          contentTitle: target.title,
          children: node.children?.length
            ? node.children
            : [{ type: "formatted", text: target.title }],
        };
      });
      if (replaced > 0) {
        try {
          await write(() => deps.replaceContent(self.contentId, next, self.revision));
          result.linkCount += replaced;
        } catch (error) {
          checkpoint();
          if (!/CONTENT_VERSION_CONFLICT|正文修订冲突/.test(errorMessage(error))) throw error;
          report(
            "modified",
            doc.path,
            "正文在导入期间已修改，已保留修改，未回填内部链接",
            `${doc.path}：正文在导入期间已修改，已保留修改，未回填内部链接`
          );
        }
      }
      hooks.onProgress?.("links", index + 1, linking.length, doc.title);
    }

    // ④ 表格：CSV 各建一个数据库
    const tables = options.importTables
      ? plan.tables.filter(
          table => !options.selectedTables || options.selectedTables.has(table.path)
        )
      : [];
    for (const [index, table] of tables.entries()) {
      const id = await write(() =>
        deps.createDatabaseStream(
          {
            title: table.title,
            headers: table.headers,
            pages: readPlanTableRows(plan, table, hooks.signal),
          },
          hooks.signal
        )
      );
      result.databaseIds.push(id);
      await hooks.onCommit?.(result);
      hooks.onProgress?.("tables", index + 1, tables.length, table.title);
    }
  } catch (error) {
    const canceled =
      hooks.signal?.aborted || (error instanceof DOMException && error.name === "AbortError");
    result.stopped = canceled ? "canceled" : "failed";
    if (!canceled) result.error = errorMessage(error);
  }
  // 「导入后少了几篇」先看这一行：计划数、实际写入数与停止原因
  console.info("[transfer] 批量导入结束", {
    target: options.target,
    planned: docs.length,
    docs: result.docCount,
    assets: result.assetCount,
    links: result.linkCount,
    databases: result.databaseIds.length,
    warnings: result.warnings.length,
    stopped: result.stopped,
    ...(result.error ? { error: result.error.slice(0, 300) } : {}),
  });
  return result;
};

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** 计划概况：选中文档的资源、链接与问题数（预览右栏与按钮文案） */
export const summarizePlan = (plan: ImportPlan, selected: Set<number>) => {
  const docs = plan.docs.filter(doc => selected.has(doc.key));
  const assetKeys = new Set(docs.flatMap(doc => doc.assetKeys));
  return {
    docCount: docs.length,
    assetCount: assetKeys.size,
    missingAssetCount: docs.reduce((sum, doc) => sum + doc.missingAssets.length, 0),
    linkCount: docs.reduce((sum, doc) => sum + doc.linkCount, 0),
    unresolvedLinkCount: docs.reduce((sum, doc) => sum + doc.unresolvedLinks.length, 0),
    issueDocCount: docs.filter(doc => doc.missingAssets.length + doc.unresolvedLinks.length > 0)
      .length,
  };
};
