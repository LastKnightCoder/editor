-- 不可解释的旧记录按原始存储值保全，来源地址不能当作接收方地址。
CREATE TABLE IF NOT EXISTS recovery_records (
  id TEXT PRIMARY KEY NOT NULL,
  source_id TEXT NOT NULL,
  component_id TEXT NOT NULL,
  reason_code TEXT NOT NULL,
  table_name TEXT NOT NULL,
  byte_length INTEGER NOT NULL CHECK(byte_length>0),
  part_count INTEGER NOT NULL CHECK(part_count>0)
);
CREATE INDEX IF NOT EXISTS idx_recovery_records_component
  ON recovery_records(source_id,component_id,id);
CREATE TABLE IF NOT EXISTS recovery_record_parts (
  record_id TEXT NOT NULL REFERENCES recovery_records(id) ON DELETE RESTRICT,
  part_index INTEGER NOT NULL CHECK(part_index>=0),
  data BLOB NOT NULL,
  PRIMARY KEY(record_id,part_index)
);
