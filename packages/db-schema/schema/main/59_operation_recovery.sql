-- 活动原件在通用恢复包内；这里只保留时间与统计主体，不把原地址当成本机实体。
CREATE TABLE IF NOT EXISTS operation_recovery (
  record_id TEXT PRIMARY KEY NOT NULL REFERENCES recovery_records(id) ON DELETE RESTRICT,
  operation_time INTEGER,
  subject TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_operation_recovery_time ON operation_recovery(operation_time);
CREATE TRIGGER IF NOT EXISTS trg_operation_recovery_daily_insert
AFTER INSERT ON operation_recovery
WHEN (SELECT active FROM replica_install_context WHERE id='main')=0
BEGIN
  DELETE FROM operation_daily_counts WHERE end_ms>NEW.operation_time AND start_ms<=NEW.operation_time;
END;
