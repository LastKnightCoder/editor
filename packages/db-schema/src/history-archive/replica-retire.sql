WITH kept AS MATERIALIZED (
  SELECT v.id FROM content_history_versions v
  WHERE v.document_id=@document AND v.retired=0 AND json_extract(v.metadata,'$.kind')!='baseline'
    AND NOT EXISTS(SELECT 1 FROM content_history_retirements r WHERE r.version_id=v.id)
  ORDER BY json_extract(v.metadata,'$.time') DESC,v.version_key DESC LIMIT @keep
), overflow AS MATERIALIZED (
  SELECT 1 FROM content_history_versions v WHERE v.document_id=@document
    AND (v.retired=1 OR EXISTS(SELECT 1 FROM content_history_retirements r WHERE r.version_id=v.id)
      OR (json_extract(v.metadata,'$.kind')!='baseline' AND v.id NOT IN kept)) LIMIT 1
)
INSERT OR IGNORE INTO content_history_retirements(version_id,document_id,version_key)
SELECT v.id,v.document_id,v.version_key FROM content_history_versions v
WHERE v.document_id=@document AND EXISTS(SELECT 1 FROM overflow) AND v.id NOT IN kept;
