CREATE TEMP VIEW history_input AS
SELECT n.document_id,n.sequence,n.checkpoint,n.metadata,n.native_id,
  CASE WHEN (saved.retired=1 OR json_extract(saved.metadata,'$.sealed')=1
    OR EXISTS(SELECT 1 FROM content_history_retirements r WHERE r.version_id=saved.id))
    AND json_extract(saved.metadata,'$.operationId')!=json_extract(n.metadata,'$.operationId')
    AND json_extract(n.metadata,'$.kind')!='baseline'
    THEN 'revision:'||json_extract(n.metadata,'$.operationId')
    ELSE COALESCE((SELECT v.version_key FROM content_history_versions v
      WHERE v.document_id=n.document_id AND v.version_key=n.legacy_key AND v.metadata=n.metadata),n.native_key) END AS version_key
FROM temp.history_raw n LEFT JOIN main.content_history_versions saved
  ON saved.document_id=n.document_id AND saved.version_key=n.native_key;
