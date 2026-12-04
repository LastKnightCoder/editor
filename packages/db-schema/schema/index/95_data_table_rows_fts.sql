-- 数据表行级全文索引：覆盖主列标题、非主列纯文本与行内正文（detailContentId）。
-- 可由主库 data_tables + content_snapshots 全量重算，丢失后连库自动对账重建。
CREATE VIRTUAL TABLE IF NOT EXISTS data_table_rows_fts USING fts5(
        table_id UNINDEXED,
        row_id UNINDEXED,
        title,
        cells,
        body,
        tokenize='porter unicode61'
      );
-- 每张数据表上次建立行级 FTS 时的 data_tables.update_time、行正文最大 update_time 与外部关联依赖签名
CREATE TABLE IF NOT EXISTS data_table_fts_sources (
        table_id INTEGER PRIMARY KEY,
        update_time INTEGER NOT NULL,
        body_max_update_time INTEGER NOT NULL DEFAULT 0,
        deps_signature TEXT NOT NULL DEFAULT ''
      );
