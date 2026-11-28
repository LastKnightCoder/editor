SELECT document_id,sequence,version_key,metadata,payload,
  json_extract(metadata,'$.time') AS time,
  COALESCE((SELECT json_array(source_id,baseline_id) FROM library_identity WHERE id=1),'null') AS library_identity
FROM content_history_versions
WHERE payload_codec='raw' AND payload IS NOT NULL AND length(payload)>=64
  AND json_extract(metadata,'$.time') < @cutoff
  AND (json_extract(metadata,'$.kind') IN ('baseline','undo','restore') OR json_extract(metadata,'$.sealed')=1)
  AND (json_extract(metadata,'$.time'),document_id,sequence) > (COALESCE(@after_time,-9007199254740991),COALESCE(@after_document,''),COALESCE(@after_sequence,-1))
ORDER BY json_extract(metadata,'$.time'),document_id,sequence LIMIT 1;
