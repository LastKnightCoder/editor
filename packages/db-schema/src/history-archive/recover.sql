CREATE TABLE IF NOT EXISTS history_cache.library_history_backup (
  cache_id TEXT NOT NULL, sequence INTEGER NOT NULL, version_key TEXT NOT NULL,
  previous_key TEXT,target_key TEXT,checkpoint INTEGER NOT NULL,metadata TEXT NOT NULL,state BLOB,
  retired INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(cache_id,version_key)
);
WITH missing AS (
  SELECT d.document_id,b.rowid AS backup_row,ROW_NUMBER() OVER(PARTITION BY d.document_id ORDER BY b.rowid) ordinal
  FROM temp.history_documents d JOIN history_cache.library_history_backup b USING(cache_id)
  WHERE NOT EXISTS(SELECT 1 FROM content_history_versions v WHERE v.document_id=d.document_id AND v.version_key=b.version_key)
), heads AS MATERIALIZED (
  SELECT d.document_id,(SELECT MAX(v.sequence) FROM content_history_versions v WHERE v.document_id=d.document_id) AS seq FROM temp.history_documents d
)
INSERT INTO content_history_versions(id,document_id,sequence,version_key,previous_id,target_id,checkpoint,metadata,state,retired)
SELECT json_array(m.document_id,b.version_key),m.document_id,coalesce(h.seq,-1)+m.ordinal,b.version_key,
  CASE WHEN b.previous_key IS NOT NULL THEN json_array(m.document_id,b.previous_key) END,
  CASE WHEN b.target_key IS NOT NULL THEN json_array(m.document_id,b.target_key) END,b.checkpoint,b.metadata,b.state,b.retired
FROM missing m JOIN history_cache.library_history_backup b ON b.rowid=m.backup_row JOIN heads h USING(document_id);
