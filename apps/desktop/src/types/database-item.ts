import { Descendant } from "slate";

/**
 * 「数据库」模块的列表实体。
 * 原先是 project 表里 project_type = 'data-table' 的一行，现已独立为 database_item 表。
 * 明细数据仍存在 data_tables / data_table_views 中，由 dataTableId 指向。
 */
export interface DatabaseItem {
  id: number;
  createTime: number;
  updateTime: number;
  title: string;
  desc: Descendant[];
  archived: boolean;
  pinned: boolean;
  dataTableId: number;
}

/** 列表条目：附带行数（驾驶舱卡片大数字）与打开时间（从未打开为 null），由主进程聚合 */
export type DatabaseItemSummary = DatabaseItem & {
  rowCount: number | null;
  openedAt: number | null;
};

export type CreateDatabaseItem = Pick<DatabaseItem, "title"> &
  Partial<Pick<DatabaseItem, "desc" | "archived" | "pinned">> & {
    query?: import("@tau/shared/query-database").QueryDefinition;
    initialTable?: { headers: string[]; rows: string[][]; columnIds?: string[] };
    /** 从文件导入的新数据库：已按类型转换好的列与行 */
    initialData?: {
      columns: import("@tau/shared/database-types").ColumnDef[];
      rows: import("@tau/shared/database-types").RowData[];
    };
  };

export type UpdateDatabaseItem = Pick<DatabaseItem, "id" | "title"> &
  Partial<Pick<DatabaseItem, "desc" | "archived" | "pinned">>;
