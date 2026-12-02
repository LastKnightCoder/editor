WITH RECURSIVE needed(version_key,previous_key,checkpoint) AS (
  SELECT version_key,json_extract(previous_id,'$[1]') AS previous_key,checkpoint FROM content_history_versions
  WHERE document_id=@document AND (retired=0 OR version_key IN (
    SELECT json_extract(previous_id,'$[1]') FROM content_history_versions WHERE document_id=@document AND retired=0
  ))
  UNION
  SELECT p.version_key,json_extract(p.previous_id,'$[1]'),p.checkpoint FROM content_history_versions p JOIN needed c ON p.version_key=c.previous_key
  WHERE p.document_id=@document AND c.checkpoint=0
)
