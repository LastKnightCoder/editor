WITH RECURSIVE needed(version_key,previous_key,checkpoint) AS (
  SELECT version_key,previous_key,checkpoint FROM content_history_versions
  WHERE document_id=@document AND (retired=0 OR version_key IN (
    SELECT previous_key FROM content_history_versions WHERE document_id=@document AND retired=0
  ))
  UNION
  SELECT p.version_key,p.previous_key,p.checkpoint FROM content_history_versions p JOIN needed c ON p.version_key=c.previous_key
  WHERE p.document_id=@document AND c.checkpoint=0
)
