-- 数据表「关联内容」列的反向引用：脉络的「被使用 · 数据库」从这里查。
-- 可从主库 data_tables 全量重算的派生数据，丢失后连接数据库时自动对账重建，因此放在索引库。
-- dst_kind：card / article / project_item / white_board / pdf / diary-moment
CREATE TABLE IF NOT EXISTS data_table_entity_refs (
        table_id INTEGER NOT NULL,
        row_id TEXT NOT NULL,
        column_id TEXT NOT NULL,
        dst_kind TEXT NOT NULL,
        dst_id INTEGER NOT NULL,
        PRIMARY KEY (table_id, row_id, column_id, dst_kind, dst_id)
      );
CREATE INDEX IF NOT EXISTS idx_data_table_entity_refs_dst
  ON data_table_entity_refs(dst_kind, dst_id);
-- 每张数据表最后一次解析时的 data_tables.update_time，对账时与主库比较
CREATE TABLE IF NOT EXISTS data_table_ref_sources (
        table_id INTEGER PRIMARY KEY,
        update_time INTEGER NOT NULL
      );
