INSERT OR IGNORE INTO content_history_retirements(version_id,document_id,version_key)
SELECT json_array(d.document_id,b.version_key),d.document_id,b.version_key
FROM temp.history_documents d JOIN history_cache.library_history_retirement_backup b USING(cache_id);
