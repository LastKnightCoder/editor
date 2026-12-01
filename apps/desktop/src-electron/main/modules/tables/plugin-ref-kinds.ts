/**
 * 以数字 ID 寻址的插件引用类型：所在表的创建时间查询与标题解析用的检索类型。
 * 只依赖类型，供引用定位（plugin-refs）与脉络（entity-context）共用。
 */
import type { EntityKind } from "@/types";

/** 以数字 ID 寻址的插件引用类型：所在表、附加条件与标题解析用的检索类型 */
export const NUMERIC_KINDS: Record<string, { sql: string; search: EntityKind }> = {
  card: { sql: "SELECT create_time FROM cards WHERE id = ?", search: "card" },
  article: {
    sql: "SELECT create_time FROM articles WHERE id = ? AND is_delete = 0",
    search: "article",
  },
  document: { sql: "SELECT create_time FROM project_item WHERE id = ?", search: "project_item" },
  diary: { sql: "SELECT create_time FROM diary_segments WHERE id = ?", search: "diary-moment" },
  whiteboard: { sql: "SELECT create_time FROM white_boards WHERE id = ?", search: "white_board" },
  project: { sql: "SELECT create_time FROM project WHERE id = ?", search: "project" },
  notebook: {
    sql: "SELECT create_time FROM vibe_learning_project WHERE id = ?",
    search: "notebook",
  },
  "plugin-entity": {
    sql: "SELECT create_time FROM plugin_entities WHERE id = ?",
    search: "plugin-entity",
  },
};

/**
 * 非实体引用型项目文档的 SQL 判定：普通文档以及历史写入 ref_type='content' 的共享正文文档均视为正规项目文档，
 * 仅排除指向卡片 / 文章 / 白板 / 数据表等其它顶层实体的引用入口。
 */
export const NON_ENTITY_REF_PROJECT_ITEM_SQL = (alias?: string) => {
  const column = alias ? `${alias}.ref_type` : "ref_type";
  return `(${column} IS NULL OR ${column} IN ('', 'content'))`;
};

/** 外部材料（引用 ID 为「类型:ID」）各自的创建时间查询 */
export const MATERIAL_SQL: Record<string, string> = {
  excerpt: "SELECT create_time FROM excerpt WHERE id = ? AND is_deleted = 0",
  "pdf-annotation": "SELECT create_time FROM pdf_annotations WHERE id = ?",
  "web-clip": "SELECT create_time FROM web_clip WHERE id = ?",
};
