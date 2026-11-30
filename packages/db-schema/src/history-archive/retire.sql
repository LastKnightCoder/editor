WITH kept AS MATERIALIZED (
  SELECT version_key FROM content_history_versions
  WHERE document_id=@document AND retired=0 AND json_extract(metadata,'$.kind')!='baseline'
  ORDER BY json_extract(metadata,'$.time') DESC,version_key DESC LIMIT @keep
), overflow AS MATERIALIZED (
  SELECT 1 FROM content_history_versions
  WHERE document_id=@document AND (retired=1 OR (json_extract(metadata,'$.kind')!='baseline' AND version_key NOT IN kept)) LIMIT 1
)
UPDATE content_history_versions SET retired=1,metadata=json_set(metadata,'$.sealed',json('true'))
WHERE document_id=@document AND retired=0 AND EXISTS(SELECT 1 FROM overflow)
  AND version_key NOT IN kept;
