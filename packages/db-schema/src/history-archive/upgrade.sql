INSERT INTO _tau_history_versions(rowid,id,document_id,sequence,version_key,previous_id,target_id,checkpoint,metadata,state)
SELECT rowid,json_array(document_id,version_key),document_id,sequence,version_key,
  CASE WHEN previous_key IS NOT NULL THEN json_array(document_id,previous_key) END,
  CASE WHEN target_key IS NOT NULL THEN json_array(document_id,target_key) END,
  checkpoint,metadata,state FROM content_history_versions;
DROP TABLE content_history_versions;
ALTER TABLE _tau_history_versions RENAME TO content_history_versions;
