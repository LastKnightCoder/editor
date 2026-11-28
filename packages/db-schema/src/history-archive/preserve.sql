INSERT INTO history_cache.library_history_backup(cache_id,sequence,version_key,previous_key,target_key,checkpoint,metadata,state,payload_codec,retired)
SELECT d.cache_id,v.sequence,v.version_key,v.previous_key,v.target_key,v.checkpoint,v.metadata,v.payload,v.payload_codec,v.retired
FROM temp.history_documents d JOIN content_history_versions v USING(document_id)
WHERE true ORDER BY d.cache_id,v.sequence
ON CONFLICT(cache_id,version_key) DO UPDATE SET sequence=excluded.sequence,previous_key=excluded.previous_key,
  target_key=excluded.target_key,checkpoint=excluded.checkpoint,metadata=excluded.metadata,state=excluded.state,
  payload_codec=excluded.payload_codec,retired=MAX(retired,excluded.retired);
