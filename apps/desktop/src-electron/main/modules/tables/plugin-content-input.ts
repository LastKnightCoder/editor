import type Database from "better-sqlite3";
import type { Descendant } from "slate";
import { assertContentNodes } from "@tau/plugins/content-input";
import { contentExecutor } from "../../services/content-execution";
import type { PluginContentSource } from "@/types/plugin-data";
import ContentTable from "./content";
import EntitySearchTable from "./entity-search";
import { prepareReplicaContentInput } from "../content-runtime/resource-input";

const ADDRESSABLE_KINDS = new Set(["card", "article", "project-item"]);

/** 插件可寻址的正文：卡片、文章、项目文档，或任一插件实体的正文（与 plugin-data:content 一致） */
function isAddressable(db: Database.Database, contentId: number): boolean {
  if (db.prepare("SELECT 1 FROM todo_item WHERE description_content_id=?").get(contentId))
    return true;
  if (db.prepare("SELECT 1 FROM calendar_event WHERE detail_content_id=?").get(contentId))
    return true;
  if (db.prepare("SELECT 1 FROM plugin_entities WHERE content_id = ?").get(contentId)) return true;
  return (EntitySearchTable.locateAll(db, [contentId]).get(contentId) ?? []).some(ref =>
    ADDRESSABLE_KINDS.has(ref.kind)
  );
}

/** copyOf 核对创建时间和可寻址性后深拷贝当前快照，活跃会话优先。 */
function copyContent(
  db: Database.Database,
  source: { contentId: number; createdAt: number }
): Pick<import("@/types/content").IContent, "content" | "contracts"> {
  const exists = db
    .prepare("SELECT 1 FROM content_snapshots WHERE id = ? AND create_time = ?")
    .get(source.contentId, source.createdAt);
  const content =
    exists && isAddressable(db, source.contentId)
      ? ContentTable.getContentById(db, source.contentId)
      : null;
  if (!content) throw new Error("要复制的正文不存在");
  return structuredClone({ content: content.content, contracts: content.contracts });
}

/**
 * shareOf 的来源：必须是这个插件自己的内容的正文（未被孤儿回收）。返回正文 ID，
 * 调用方让新内容引用同一份正文并增加引用计数。
 */
export function sharedContentId(
  db: Database.Database,
  pluginId: string,
  source: { contentId: number; createdAt: number }
): number {
  const owned = db
    .prepare(
      `SELECT 1 FROM plugin_entities e JOIN content_snapshots c ON c.id = e.content_id
       WHERE e.plugin_id = ? AND e.content_id = ? AND e.orphaned_time IS NULL AND c.create_time = ?`
    )
    .get(pluginId, source.contentId, source.createdAt);
  if (!owned) throw new Error("只能共用本插件内容的正文");
  return source.contentId;
}

/**
 * 插件正文输入解析为节点：Markdown 经内容转换，nodes 复核结构后原样使用，copyOf 复制来源正文；
 * shareOf 不产生节点，由新建卡片、文章、项目文档的入口单独处理。
 * 结果为空时返回 fallback 的副本；Markdown 转换是异步的，调用方返回后须重新确认数据库仍有效。
 */
export async function resolvePluginContent(
  db: Database.Database,
  source: PluginContentSource | undefined,
  fallback: readonly Descendant[]
): Promise<Pick<import("@/types/content").IContent, "content" | "contracts">> {
  let input:
    | { markdown: string }
    | {
        nodes: Descendant[];
        contracts?: import("@tau/db-schema/content-contracts").ContentContractDictionary;
      } = { nodes: structuredClone(fallback as Descendant[]) };
  if (source && "markdown" in source) {
    if (source.markdown.trim()) input = { markdown: source.markdown };
  } else if (source && "nodes" in source) {
    assertContentNodes(source.nodes);
    input = {
      nodes: source.nodes.length
        ? structuredClone(source.nodes)
        : structuredClone(fallback as Descendant[]),
      contracts: source.contracts,
    };
  } else if (source && "copyOf" in source) {
    const original = copyContent(db, source.copyOf);
    input = { nodes: original.content, contracts: original.contracts };
  } else if (source && "shareOf" in source)
    throw new Error("shareOf 只能用于新建卡片、文章、项目文档与插入到项目");
  else if (source) throw new Error("正文输入无效");
  const prepared = await contentExecutor.execute<
    Pick<import("@/types/content").IContent, "content" | "contracts">
  >({ operation: "prepare-content", input });
  return prepareReplicaContentInput(db, prepared);
}
