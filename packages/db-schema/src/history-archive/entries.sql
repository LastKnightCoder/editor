CREATE TEMP VIEW history_version_entries AS
SELECT v.document_id, v.sequence, v.version_key, p.sequence AS previous_sequence,
  json_set(v.metadata,'$.sequence',v.sequence,'$.versionKey',v.version_key,'$.target',t.sequence) AS metadata,
  EXISTS(SELECT 1 FROM content_history_versions u WHERE u.target_id=v.id AND json_extract(u.metadata,'$.kind')='undo') AS undone
FROM content_history_versions v
LEFT JOIN content_history_versions p ON p.id=v.previous_id
LEFT JOIN content_history_versions t ON t.id=v.target_id AND t.retired=0
  AND NOT EXISTS(SELECT 1 FROM content_history_retirements r WHERE r.version_id=t.id)
WHERE v.sequence>=0 AND v.retired=0
  AND NOT EXISTS(SELECT 1 FROM content_history_retirements r WHERE r.version_id=v.id);
