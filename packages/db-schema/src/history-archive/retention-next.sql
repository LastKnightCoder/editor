SELECT v.document_id FROM content_history_versions v
WHERE v.retired=0 AND json_extract(v.metadata,'$.kind')!='baseline'
  AND NOT EXISTS(SELECT 1 FROM content_history_retirements r WHERE r.version_id=v.id)
GROUP BY v.document_id HAVING count(*)>@keep LIMIT 1;
